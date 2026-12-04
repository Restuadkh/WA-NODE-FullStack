const path = require("path");
const crypto = require("crypto");
const { fork } = require("child_process");
const { Op } = require("sequelize");
const config = require("../../config/config");
const logger = require("../services/logger");
const { Device } = require("../models");
const { WorkerClient } = require("./workerClient");
const { attachHandlers } = require("./instanceBridge");
const { createClientTransport } = require("../../worker/transport");
const { sanitizeWorkerEnv } = require("../../worker/env");
const { listStoredKeys, removeAuthState } = require("./authStore");
const { normalizePhoneDigits } = require("./jid");

/**
 * Manajer mode TERPISAH (`WA_ARCH=separated`).
 *
 * Satu device = satu proses worker (child_process.fork). Main menyimpan peta
 * instance_key -> { client, child, ... }. `client` adalah WorkerClient stabil yang
 * bertahan saat worker di-restart, jadi handler aplikasi cukup dipasang sekali.
 *
 * Alasan fork per device (bukan cluster/pool): koneksi Baileys & state auth hidup di
 * memori, dan satu nomor WhatsApp hanya boleh dibuka oleh satu proses
 * (menghindari connectionReplaced/440). Lihat ROADMAP-WORKER.md.
 */

const WORKER_ENTRY =
  config.whatsapp.workerEntry || path.join(__dirname, "..", "..", "worker", "whatsappWorker.js");

const RESTART_DELAY_MS = config.whatsapp.workerRestartDelayMs;
const RESTART_MAX = config.whatsapp.workerRestartMax; // 0 = tanpa batas

/** @type {Map<string, {client: WorkerClient, child: import('child_process').ChildProcess|null, transport: object|null, token: string, port: number|null, restarts: number, stopping: boolean, startedAt: number}>} */
const entries = new Map();
let shuttingDown = false;

// Token handshake per worker. Bila `WA_WORKER_TOKEN` diisi, semua worker memakai token
// yang sama (memudahkan operasi). Bila kosong, token diturunkan secara DETERMINISTIK
// dari instance_key + JWT_SECRET: worker mandiri (PM2/ws) tetap hidup saat main
// di-restart, jadi token harus bisa dihitung ulang (bukan acak).
function resolveToken(entry) {
  if (!entry.token) {
    entry.token =
      config.whatsapp.workerToken ||
      crypto
        .createHmac("sha256", config.jwt.secret || "wa-worker-secret")
        .update(String(entry.client.key))
        .digest("hex");
  }
  return entry.token;
}

function baseWorkerEnv(entry) {
  return {
    ...sanitizeWorkerEnv(process.env),
    WA_WORKER: "1",
    WA_WORKER_KEY: entry.client.key,
    WA_WORKER_TOKEN: resolveToken(entry),
    WA_WORKER_TRANSPORT: config.whatsapp.workerTransport,
  };
}

// Fork proses worker lalu bungkus channel IPC-nya sebagai transport.
function spawnIpcWorker(entry) {
  const child = fork(WORKER_ENTRY, [], {
    // "advanced" memakai serializer V8: Buffer/Long/objek kompleks lolos tanpa stringify.
    serialization: "advanced",
    env: baseWorkerEnv(entry),
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const transport = createClientTransport({ kind: "ipc", child, token: entry.token });
  return { child, transport };
}

// Jalankan/ sambungkan satu worker. Dipanggil saat entri baru dibuat maupun saat restart.
async function spawnClient(entry) {
  resolveToken(entry);
  const { child, transport } =
    config.whatsapp.workerTransport === "ws"
      ? await require("./workerLauncher").spawn(entry, config, logger)
      : spawnIpcWorker(entry);

  entry.child = child || null;
  entry.transport = transport;
  entry.client.setTransport(transport);
  entry.restarts += 1;
  entry.startedAt = Date.now();

  transport.on("message", (message) => {
    try {
      entry.client.handleMessage(message);
    } finally {
      // WS: konfirmasi event agar worker berhenti mengirim ulang. Tanpa ini, event
      // yang sudah tersimpan akan terus dikirim ulang setiap reconnect (dan event
      // yang belum sempat terkirim akan hilang saat main putus).
      if (config.whatsapp.workerTransport === "ws" && message?.t === "event" && message.seq != null) {
        try {
          transport.send({ t: "event:ack", seq: message.seq });
        } catch {
          /* worker sudah putus; akan dikirim ulang saat reconnect */
        }
      }
    }
  });
  transport.on("close", (why) => {
    entry.child = null;
    entry.transport = null;
    if (shuttingDown || entry.stopping) {
      logger.info({ key: entry.client.key, why }, "Worker berhenti");
      return;
    }
    logger.warn({ key: entry.client.key, why }, "Worker keluar tak terduga");
    // Pertahankan entry + client agar handler aplikasi tetap terpasang & penghitung
    // restart berlanjut. RPC yang menggantung ditolak sampai worker baru siap.
    entry.client.failPending("Worker keluar tak terduga");
    scheduleRestart(entry);
  });
}

function scheduleRestart(entry) {
  const key = entry.client.key;
  if (RESTART_MAX > 0 && entry.restarts >= RESTART_MAX) {
    logger.error({ key, restarts: entry.restarts }, "Worker mencapai batas restart, menyerah");
    entry.client.close();
    entries.delete(key);
    return;
  }
  const delay = RESTART_DELAY_MS * Math.min(entry.restarts, 5);
  setTimeout(async () => {
    if (shuttingDown || entry.stopping) return;
    const device = await Device.findOne({ where: { instance_key: key } }).catch(() => null);
    if (!device) {
      // Device sudah dihapus: bersihkan entri.
      entry.client.close();
      entries.delete(key);
      return;
    }
    logger.info({ key, delay }, "Menghidupkan ulang worker");
    try {
      await ensure(device);
    } catch (err) {
      logger.error({ err, key }, "Gagal menghidupkan ulang worker");
    }
  }, Math.max(0, delay)).unref?.();
}

async function create(device) {
  const entry = { client: null, child: null, transport: null, token: "", port: null, pm2Name: null, restarts: 0, stopping: false, startedAt: 0 };
  const client = new WorkerClient({ device, key: device.instance_key });
  entry.client = client;
  attachHandlers(client);
  entries.set(device.instance_key, entry);
  await spawnClient(entry);
  return client;
}

function refreshDevice(device) {
  const entry = entries.get(device.instance_key);
  if (entry) {
    entry.client.device = device;
    // Propagasi link_mode/nama terbaru ke worker (abaikan bila worker sedang mati).
    entry.client.configure().catch(() => {});
  }
  return entry?.client || null;
}

async function ensure(device, opts = {}) {
  if (shuttingDown) return entries.get(device.instance_key)?.client || null;
  // WhatsApp dimatikan (dev/test): jangan fork worker sama sekali.
  if (!config.whatsapp.enabled) return null;

  let entry = entries.get(device.instance_key);
  if (!entry) {
    const client = await create(device);
    await client.start(opts);
    return client;
  }

  entry.client.device = device;
  // Worker hidup kembali (tanpa menghapus entri): tunggu siap lalu start.
  // Hanya spawn bila belum ada transport (worker mati); transport jaringan yang
  // sedang menyambung ulang tidak boleh memicu spawn ganda.
  if (!entry.transport || entry.transport.closed) await spawnClient(entry);
  await entry.client.start(opts);
  return entry.client;
}

const get = (key) => entries.get(key)?.client || null;

async function redial(device) {
  const entry = entries.get(device.instance_key);
  if (!entry) return ensure(device);
  entry.client.device = device;
  return entry.client.redial();
}

async function remove(device) {
  const entry = entries.get(device.instance_key);
  if (!entry) {
    // Belum ada worker: pastikan kredensial sesi ikut dibersihkan (paritas dengan embedded).
    await removeAuthState(device.instance_key).catch(() => {});
    return;
  }
  entry.stopping = true;
  try {
    await entry.client.logout();
  } catch (err) {
    logger.warn({ err, key: device.instance_key }, "Logout worker gagal, worker tetap dimatikan");
  }
  await killEntry(entry, device.instance_key);
}

// Matikan proses worker dengan sopan, lalu paksa bila lama.
function killEntry(entry, key) {
  entry.client.close();
  entries.delete(key);

  // Transport jaringan: worker adalah aplikasi PM2 mandiri -> hentikan lewat launcher.
  if (config.whatsapp.workerTransport === "ws") {
    return Promise.resolve(require("./workerLauncher").stop(entry)).catch((err) => {
      logger.warn({ err, key }, "Gagal menghentikan worker PM2");
    });
  }

  return new Promise((resolve) => {
    const transport = entry.transport;
    const child = entry.child;
    if (!child) {
      try {
        transport?.close();
      } catch {
        /* sudah tertutup */
      }
      return resolve();
    }
    const done = () => resolve();
    child.once("exit", done);
    try {
      transport?.send({ t: "shutdown" });
    } catch {
      try {
        child.kill();
      } catch {
        /* sudah mati */
      }
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* sudah mati */
      }
      resolve();
    }, 8000);
    timer.unref?.();
  });
}

async function adoptLegacySessions() {
  const known = new Set(
    (await Device.findAll({ attributes: ["instance_key"] })).map((d) => d.instance_key),
  );
  for (const key of listStoredKeys()) {
    if (known.has(key)) continue;
    await Device.create({ name: `Sesi lama ${key.slice(0, 8)}`, instance_key: key, status: "disconnected" });
    logger.info({ key }, "Sesi lama diadopsi sebagai device");
  }
}

async function restoreAll() {
  if (shuttingDown) return 0;
  await adoptLegacySessions();
  const devices = await Device.findAll({
    where: { status: { [Op.in]: ["connected", "disconnected"] } },
    order: [
      ["status", "ASC"],
      ["last_connected_at", "DESC"],
    ],
  });

  const seenPhones = new Set();
  const active = [];
  for (const device of devices) {
    const phone = normalizePhoneDigits(device.phone_number);
    if (phone && seenPhones.has(phone)) {
      logger.warn(
        { device: device.id, name: device.name, phone },
        "Device dengan nomor ganda dilewati saat restore; hapus/ubah nomor device duplikat",
      );
      await device.update({ status: "disconnected" }).catch(() => {});
      continue;
    }
    if (phone) seenPhones.add(phone);
    active.push(device);
  }

  logger.info(`Memulihkan ${active.length} sesi WhatsApp (mode terpisah)`);

  const results = await Promise.allSettled(
    active.map(
      (device, index) =>
        new Promise((resolve) => setTimeout(resolve, index * 150)).then(() =>
          shuttingDown ? null : ensure(device),
        ),
    ),
  );
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      logger.error({ err: result.reason, device: active[index].id }, "Gagal memulihkan sesi WhatsApp");
    }
  });
  return active.length;
}

async function stopAll() {
  shuttingDown = true;
  await Promise.allSettled([...entries.entries()].map(([key, entry]) => killEntry(entry, key)));
}

// Snapshot proses worker untuk monitoring (endpoint /api/workers).
// TIDAK menyertakan instance_key (kredensial API kirim) — hanya id device.
function stats() {
  const workers = [...entries.entries()].map(([, entry]) => ({
    device_id: entry.client.device?.id || null,
    name: entry.client.device?.name || null,
    status: entry.client.status,
    online: entry.client.online,
    has_qr: !!entry.client.qr,
    registered: entry.client.registered,
    pid: entry.transport?.pid ?? null,
    port: entry.port ?? null,
    connected: !!entry.transport?.connected,
    restarts: entry.restarts,
    uptime_ms: entry.startedAt ? Date.now() - entry.startedAt : null,
    stopping: !!entry.stopping,
  }));
  return {
    arch: "separated",
    enabled: config.whatsapp.enabled,
    pid: process.pid,
    uptime_ms: Math.round(process.uptime() * 1000),
    memory_rss: process.memoryUsage().rss,
    workers_total: workers.length,
    workers_online: workers.filter((w) => w.online).length,
    workers,
  };
}

module.exports = { ensure, get, redial, remove, refreshDevice, restoreAll, stopAll, stats };
