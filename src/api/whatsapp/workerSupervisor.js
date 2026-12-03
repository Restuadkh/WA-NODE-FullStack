const path = require("path");
const { fork } = require("child_process");
const { Op } = require("sequelize");
const config = require("../../config/config");
const logger = require("../services/logger");
const { Device } = require("../models");
const { WorkerClient } = require("./workerClient");
const { attachHandlers } = require("./instanceBridge");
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

/** @type {Map<string, {client: WorkerClient, child: import('child_process').ChildProcess, restarts: number, stopping: boolean}>} */
const entries = new Map();
let shuttingDown = false;

function spawnClient(entry) {
  const child = fork(WORKER_ENTRY, [], {
    // "advanced" memakai serializer V8: Buffer/Long/objek kompleks lolos tanpa stringify.
    serialization: "advanced",
    env: {
      ...process.env,
      WA_WORKER_KEY: entry.client.key,
      // Worker tidak perlu membuka server HTTP/socket.io/DB.
      WA_WORKER: "1",
    },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });

  entry.child = child;
  entry.client.setChild(child);
  entry.restarts += 1;
  entry.startedAt = Date.now();

  child.on("message", (message) => entry.client.handleMessage(message));
  child.on("error", (err) => logger.error({ err, key: entry.client.key }, "Worker error"));
  child.on("exit", (code, signal) => {
    entry.child = null;
    if (shuttingDown || entry.stopping) {
      logger.info({ key: entry.client.key, code }, "Worker berhenti");
      return;
    }
    logger.warn({ key: entry.client.key, code, signal }, "Worker keluar tak terduga");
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

function create(device) {
  const entry = { client: null, child: null, restarts: 0, stopping: false };
  const client = new WorkerClient({ device, child: null, key: device.instance_key });
  entry.client = client;
  attachHandlers(client);
  entries.set(device.instance_key, entry);
  spawnClient(entry);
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
    const client = create(device);
    await client.start(opts);
    return client;
  }

  entry.client.device = device;
  // Worker hidup kembali (tanpa menghapus entri): tunggu siap lalu start.
  if (!entry.child || !entry.child.connected) {
    entry.client.setChild(entry.child);
    spawnClient(entry);
  }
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
  return new Promise((resolve) => {
    const child = entry.child;
    entry.client.close();
    entries.delete(key);
    if (!child) return resolve();
    const done = () => resolve();
    child.once("exit", done);
    try {
      child.send({ t: "shutdown" });
    } catch {
      /* channel sudah tertutup */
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
    pid: entry.child?.pid ?? null,
    connected: !!entry.child?.connected,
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
