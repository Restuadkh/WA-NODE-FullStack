"use strict";

const net = require("net");
const path = require("path");
const config = require("../../config/config");
const logger = require("../services/logger");
const { createClientTransport } = require("../../worker/transport");
const { sanitizeWorkerEnv } = require("../../worker/env");
const { killOrphanWorkers } = require("./orphans");

/**
 * Peluncur worker mandiri (F6c) untuk transport jaringan (`WA_WORKER_TRANSPORT=ws`).
 *
 * Mode ini menjadikan setiap device sebagai **aplikasi PM2 sendiri**
 * (`wa-worker-<instance_key>`) alih-alih proses anak (`child_process.fork`). Main:
 *   1. memilih port unik per worker (stabil saat restart/main restart),
 *   2. menjalankan/menggunakan ulang aplikasi PM2 lewat API programmatik `pm2`,
 *   3. menyambung sebagai client WebSocket ke worker tersebut.
 *
 * PM2 (bukan main) yang bertanggung jawab me-restart worker yang crash; WebSocket
 * client menyambung ulang otomatis (lihat `src/worker/transport/ws.js`). Lihat
 * ROADMAP-WORKER.md §5 F6c.
 */

const DEFAULT_ENTRY = path.join(__dirname, "..", "..", "worker", "whatsappWorker.js");

// Aplikasi PM2 hanya dipakai ulang bila sudah online cukup lama. Worker yang baru
// restart / crash-loop (uptime pendek) tidak dipakai ulang: portnya mungkin masih
// dipegang proses lama/zombie sehingga worker baru akan kena EADDRINUSE.
const MIN_REUSE_UPTIME_MS = 10_000;

// Port yang sedang dipakai worker di proses main ini. Port disimpan di `entry.port`
// agar stabil dalam satu lifetime main.
const usedPorts = new Set();

function appName(key) {
  const prefix = config.whatsapp.workerPm2Prefix || "wa-worker-";
  const safe = String(key || "unknown")
    .replace(/[^a-zA-Z0-9_.-]/g, "_")
    .slice(0, 60);
  return `${prefix}${safe}`;
}

// Coba bind port; resolve `false` bila gagal (dipakai proses lain), atau nomor port
// aktual bila berhasil. Bind ke host yang sama dengan server worker.
function probePort(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref?.();
    srv.once("error", () => resolve(false));
    srv.listen({ port, host, exclusive: true }, () => {
      const address = srv.address();
      srv.close(() => resolve(address?.port ?? port));
    });
  });
}

// true bila port benar-benar bisa di-bind (tidak dipegang proses lain).
async function isPortFree(port, host) {
  return (await probePort(port, host)) !== false;
}

// Ambil port ephemeral dari OS; dipakai bila seluruh rentang WA_WORKER_PORT_RANGE
// sudah terpakai. Hindari port yang sudah kita catat di `used`.
function ephemeralPort(host, used) {
  return new Promise((resolve, reject) => {
    const attempt = (left) => {
      const srv = net.createServer();
      srv.unref?.();
      srv.once("error", reject);
      srv.listen({ port: 0, host, exclusive: true }, () => {
        const { port } = srv.address();
        srv.close(() => {
          if (used.has(port) && left > 1) return attempt(left - 1);
          resolve(port);
        });
      });
    };
    attempt(20);
  });
}

async function resolvePort(entry, host = config.whatsapp.workerHost) {
  // Stabil dalam lifetime main: port yang sudah kita pegang untuk entri ini.
  if (entry.port && usedPorts.has(entry.port)) return entry.port;

  const base = config.whatsapp.workerPortBase;
  const range = Math.max(1, config.whatsapp.workerPortRange);
  for (let i = 0; i < range; i++) {
    const port = base + i;
    if (usedPorts.has(port)) continue;
    // Jangan hanya percaya catatan di memori: port bisa dipegang proses yatim
    // (mis. worker lama yang tidak lagi dikelola PM2) sehingga harus di-probe ke OS.
    if (!(await isPortFree(port, host))) continue;
    usedPorts.add(port);
    entry.port = port;
    return port;
  }

  const port = await ephemeralPort(host, usedPorts);
  usedPorts.add(port);
  entry.port = port;
  return port;
}

function releasePort(entry) {
  if (entry?.port) {
    usedPorts.delete(entry.port);
    entry.port = null;
  }
}

// ---- PM2 programmatic API ---------------------------------------------------
// `pm2` di-load malas agar tidak dijalankan pada mode `ipc`/`embedded`.
let pm2Api = null;
function pm2() {
  if (!pm2Api) pm2Api = require("pm2");
  return pm2Api;
}

// Serialisasi pemakaian daemon PM2: connect -> operasi -> disconnect. Dipanggil
// berurutan agar connect/disconnect global tidak saling mengganggu (restoreAll
// menjalankan banyak worker hampir bersamaan).
let pm2Chain = Promise.resolve();
function withPm2(fn) {
  const run = async () => {
    const api = pm2();
    await new Promise((resolve, reject) => api.connect((err) => (err ? reject(err) : resolve())));
    try {
      return await fn(api);
    } finally {
      try {
        api.disconnect();
      } catch {
        /* abaikan */
      }
    }
  };
  const result = pm2Chain.then(run, run);
  pm2Chain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function call(api, method, ...args) {
  return new Promise((resolve, reject) => {
    api[method](...args, (err, result) => (err ? reject(err) : resolve(result)));
  });
}

function describeApp(api, name) {
  return call(api, "describe", name)
    .then((list) => (Array.isArray(list) ? list[0] : null))
    .catch(() => null);
}

function workerEnv({ key, token, host, port }) {
  // Buang metadata PM2 yang diwarisi main; kalau tidak, aplikasi worker bisa
  // dibuat dengan `script` milik main (src/server.js) dan bentrok port.
  return {
    ...sanitizeWorkerEnv(process.env),
    WA_WORKER: "1",
    WA_WORKER_KEY: key,
    WA_WORKER_TOKEN: token,
    WA_WORKER_TRANSPORT: "ws",
    WA_WORKER_HOST: host,
    WA_WORKER_PORT: String(port),
  };
}

// Apakah aplikasi PM2 lama menunjuk script + port yang benar dan tidak memakai watch?
// `watch` aktif membuat PM2 me-restart worker setiap ada perubahan file (termasuk
// state auth WhatsApp) -> restart-loop + EADDRINUSE. Aplikasi seperti itu dibuat ulang.
function appMatches(app, script, port) {
  const env = app?.pm2_env;
  if (!env) return false;
  const currentScript = env.pm_exec_path;
  if (!currentScript) return false;
  if (path.resolve(currentScript) !== path.resolve(script)) return false;
  if (env.watch) return false;
  const currentPort = Number(env.WA_WORKER_PORT);
  return Number.isFinite(currentPort) ? currentPort === Number(port) : true;
}

// Aplikasi lama boleh dipakai ulang hanya bila: online cukup lama, konfigurasi cocok,
// dan port benar-benar sedang listening (bukan proses zombie yang gagal bind).
async function canReuse(app, script, port, host) {
  if (!app || app.pm2_env?.status !== "online") return false;
  if (!appMatches(app, script, port)) return false;
  const uptime = Date.now() - Number(app.pm2_env?.pm_uptime || 0);
  if (!Number.isFinite(uptime) || uptime < MIN_REUSE_UPTIME_MS) return false;
  return !(await isPortFree(port, host)); // port terpakai => worker sedang listen
}

function startApp(api, { name, script, key, token, host, port }) {
  return new Promise((resolve, reject) => {
    api.start(
      {
        name,
        script,
        cwd: process.cwd(),
        exec_mode: "fork",
        instances: 1,
        autorestart: true,
        // Jangan pernah watch folder repo: state auth WhatsApp berubah terus dan
        // akan memicu restart-loop (penyebab EADDRINUSE/worker yatim).
        watch: false,
        max_restarts: 20,
        restart_delay: 2000,
        kill_timeout: 5000,
        time: true,
        env: workerEnv({ key, token, host, port }),
      },
      (err) => (err ? reject(err) : resolve()),
    );
  });
}

// Dijalankan supervisor saat worker (ws) perlu hidup. Mengembalikan transport client;
// proses PM2 dinyalakan asinkron (client WS akan menyambung ulang sampai siap).
async function spawn(entry, cfg = config, log = logger) {
  const key = entry.client.key;
  const name = appName(key);
  const host = cfg.whatsapp.workerHost;
  const script = path.resolve(cfg.whatsapp.workerEntry || DEFAULT_ENTRY);
  entry.pm2Name = name;

  const { port, action } = await withPm2(async (api) => {
    const app = await describeApp(api, name);
    const appPort = Number(app?.pm2_env?.WA_WORKER_PORT);

    // Prioritaskan port yang dipegang entri ini, lalu port app PM2 yang masih sehat
    // (mis. main baru restart sementara worker masih hidup). Reuse hanya bila port
    // benar-benar listening.
    const candidates = [];
    if (entry.port) candidates.push(entry.port);
    if (Number.isFinite(appPort) && appPort > 0 && appPort !== entry.port) candidates.push(appPort);

    for (const candidate of candidates) {
      if (await canReuse(app, script, candidate, host)) {
        // Buang duplikat proses yatim untuk device yang sama (mis. worker lama yang
        // tidak lagi dikelola PM2) tanpa menyentuh proses PM2 yang sedang dipakai.
        const managedPid = Number(app?.pid ?? app?.pm2_env?.pid) || null;
        if (managedPid) {
          const duplicates = await killOrphanWorkers(key, { keepPid: managedPid }).catch(() => []);
          if (duplicates.length) log.warn({ key, pids: duplicates }, "Proses worker duplikat dimatikan");
        }
        usedPorts.add(candidate);
        entry.port = candidate;
        return { port: candidate, action: "reuse" };
      }
    }

    // Tidak bisa dipakai ulang: hentikan aplikasi lama (lepas port yang masih
    // dilacak PM2), lalu pilih port yang benar-benar bebas di OS.
    if (app) {
      log.warn(
        {
          name,
          status: app.pm2_env?.status,
          current: app.pm2_env?.pm_exec_path,
          expected: script,
          watch: !!app.pm2_env?.watch,
        },
        "Aplikasi PM2 worker tidak sehat/tidak cocok; dibuat ulang",
      );
      await call(api, "delete", name).catch(() => null);
    }

    // Setelah aplikasi dihapus, proses lama bisa tetap hidup di latar belakang
    // (orphan) dan memegang port + sesi WhatsApp. Matikan berdasarkan instance_key
    // agar port lamanya benar-benar bebas dan bisa dipakai ulang (tanpa port creep).
    const reclaimed = await killOrphanWorkers(key).catch(() => []);
    if (reclaimed.length) log.warn({ key, pids: reclaimed }, "Proses worker yatim dimatikan, port dibebaskan");

    releasePort(entry);
    const freshPort = await resolvePort(entry, host);
    await startApp(api, { name, script, key, token: entry.token, host, port: freshPort });
    return { port: freshPort, action: "start" };
  });

  log.info({ key, name, port, action }, "Worker PM2 siap");

  // Transport dibuat setelah aplikasi dijalankan; client WS menyambung ulang sampai
  // worker benar-benar listening.
  const transport = createClientTransport({
    kind: "ws",
    host,
    port,
    token: entry.token,
  });

  return { child: null, transport };
}

// Hentikan worker: tutup koneksi lalu hapus aplikasi PM2 (+ reklamasi proses yatim).
async function stop(entry) {
  const name = entry?.pm2Name;
  const key = entry?.client?.key;
  try {
    entry?.transport?.close();
  } catch {
    /* abaikan */
  }
  if (!name) {
    if (key) await killOrphanWorkers(key).catch(() => []);
    releasePort(entry);
    return;
  }
  await withPm2((api) => call(api, "delete", name).catch(() => null))
    .catch((err) => logger.warn({ err, name }, "Gagal menghapus aplikasi PM2 worker"))
    .finally(async () => {
      if (key) await killOrphanWorkers(key).catch(() => []);
      releasePort(entry);
    });
}

module.exports = {
  spawn,
  stop,
  appName,
  // Diekspor untuk tes unit tanpa daemon PM2.
  _internal: {
    resolvePort,
    releasePort,
    usedPorts,
    appMatches,
    canReuse,
    isPortFree,
    probePort,
    DEFAULT_ENTRY,
  },
};
