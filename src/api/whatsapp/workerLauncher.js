"use strict";

const path = require("path");
const config = require("../../config/config");
const logger = require("../services/logger");
const { createClientTransport } = require("../../worker/transport");
const { sanitizeWorkerEnv } = require("../../worker/env");

/**
 * Peluncur worker mandiri (F6c) untuk transport jaringan (`WA_WORKER_TRANSPORT=ws`).
 *
 * Mode ini menjadikan setiap device sebagai **aplikasi PM2 sendiri**
 * (`wa-worker-<instance_key>`) alih-alih proses anak (`child_process.fork`). Main:
 *   1. memilih port unik per worker (stabil saat restart/main restart),
 *   2. menjalankan/menggunakan ulang aplikasi PM2 lewat API programatik `pm2`,
 *   3. menyambung sebagai client WebSocket ke worker tersebut.
 *
 * PM2 (bukan main) yang bertanggung jawab me-restart worker yang crash; WebSocket
 * client menyambung ulang otomatis (lihat `src/worker/transport/ws.js`). Lihat
 * ROADMAP-WORKER.md §5 F6c.
 */

const DEFAULT_ENTRY = path.join(__dirname, "..", "..", "worker", "whatsappWorker.js");

// Port yang sedang dipakai worker di proses main ini. Port disimpan di `entry.port`
// agar stabil saat worker di-restart.
const usedPorts = new Set();

function appName(key) {
  const prefix = config.whatsapp.workerPm2Prefix || "wa-worker-";
  const safe = String(key || "unknown")
    .replace(/[^a-zA-Z0-9_.-]/g, "_")
    .slice(0, 60);
  return `${prefix}${safe}`;
}

function resolvePort(entry) {
  if (entry.port) return entry.port;
  const base = config.whatsapp.workerPortBase;
  const range = Math.max(1, config.whatsapp.workerPortRange);
  for (let i = 0; i < range; i++) {
    const port = base + i;
    if (!usedPorts.has(port)) {
      usedPorts.add(port);
      entry.port = port;
      return port;
    }
  }
  throw new Error("Tidak ada port worker bebas (perbesar WA_WORKER_PORT_RANGE)");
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

// Port yang sudah dipakai aplikasi PM2 bernama `name` (untuk reuse saat main restart).
async function existingPort(api, name) {
  const list = await call(api, "describe", name).catch(() => null);
  const app = Array.isArray(list) ? list[0] : null;
  const port = Number(app?.pm2_env?.WA_WORKER_PORT);
  return Number.isFinite(port) && port > 0 ? port : null;
}

// Apakah aplikasi PM2 lama sudah menunjuk script + port yang benar?
function appMatches(app, script, port) {
  const currentScript = app?.pm2_env?.pm_exec_path;
  if (!currentScript) return false;
  if (path.resolve(currentScript) !== path.resolve(script)) return false;
  const currentPort = Number(app?.pm2_env?.WA_WORKER_PORT);
  return Number.isFinite(currentPort) ? currentPort === Number(port) : true;
}

// Jalankan bila belum ada, restart bila berhenti, reuse bila sudah online.
// Aplikasi lama yang salah arah (mis. masih menunjuk `src/server.js`) dihapus dan
// dibuat ulang agar worker tidak pernah menjalankan server HTTP.
async function ensureApp({ name, script, key, token, host, port }) {
  return withPm2(async (api) => {
    const list = await call(api, "describe", name).catch(() => null);
    const app = Array.isArray(list) ? list[0] : null;

    if (app && !appMatches(app, script, port)) {
      logger.warn(
        { name, current: app?.pm2_env?.pm_exec_path, expected: script },
        "Aplikasi PM2 worker salah arah; dibuat ulang",
      );
      await call(api, "delete", name).catch(() => null);
    } else if (app?.pm2_env?.status === "online") {
      return "reuse";
    } else if (app) {
      await call(api, "restart", name);
      return "restart";
    }

    await new Promise((resolve, reject) => {
      api.start(
        {
          name,
          script,
          cwd: process.cwd(),
          exec_mode: "fork",
          instances: 1,
          autorestart: true,
          max_restarts: 20,
          kill_timeout: 5000,
          env: workerEnv({ key, token, host, port }),
        },
        (err) => (err ? reject(err) : resolve()),
      );
    });
    return "start";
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

  // Bila aplikasi PM2 sudah ada (mis. main di-restart), pakai port lamanya agar
  // worker yang masih hidup tidak perlu pindah port.
  let port = entry.port;
  if (!port) {
    port = await withPm2((api) => existingPort(api, name)).catch(() => null);
    if (port) {
      usedPorts.add(port);
      entry.port = port;
    } else {
      port = resolvePort(entry);
    }
  }

  // Jalankan/menyehatkan aplikasi PM2 dulu (gagal = lempar, agar `ensure()` gagal cepat).
  const action = await ensureApp({ name, script, key, token: entry.token, host, port });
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

// Hentikan worker: tutup koneksi lalu hapus aplikasi PM2.
async function stop(entry) {
  const name = entry?.pm2Name;
  try {
    entry?.transport?.close();
  } catch {
    /* abaikan */
  }
  if (!name) {
    releasePort(entry);
    return;
  }
  await withPm2((api) => call(api, "delete", name).catch(() => null))
    .catch((err) => logger.warn({ err, name }, "Gagal menghapus aplikasi PM2 worker"))
    .finally(() => releasePort(entry));
}

module.exports = {
  spawn,
  stop,
  appName,
  // Diekspor untuk tes unit tanpa daemon PM2.
  _internal: { resolvePort, releasePort, usedPorts, appMatches, DEFAULT_ENTRY },
};
