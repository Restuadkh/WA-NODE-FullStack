const { Op } = require("sequelize");
const config = require("../../config/config");
const { Device } = require("../models");
const logger = require("../services/logger");
const { WhatsAppInstance } = require("./instance");
const { attachHandlers } = require("./instanceBridge");
const { listStoredKeys } = require("./authStore");
const { normalizePhoneDigits } = require("./jid");

// Mode embedded: instance_key -> WhatsAppInstance hidup di memori proses ini.
// Karena itu mode ini harus berjalan sebagai SATU proses (PM2 fork mode, bukan cluster).
const instances = new Map();
let shuttingDown = false;

function create(device) {
  const instance = new WhatsAppInstance({ key: device.instance_key });
  instance.device = device;
  attachHandlers(instance);
  instances.set(device.instance_key, instance);
  return instance;
}

// Ganti referensi device pada instance yang sedang berjalan (dipanggil setelah update device),
// agar event berikutnya memakai nama/webhook terbaru tanpa perlu reconnect.
function refreshDevice(device) {
  const instance = instances.get(device.instance_key);
  if (instance) instance.device = device;
  return instance;
}

// Ambil instance milik device (dibuat bila belum ada) dan pastikan sudah berjalan.
async function ensure(device, opts = {}) {
  if (shuttingDown) return instances.get(device.instance_key) || null;
  const existing = instances.get(device.instance_key);
  if (existing) {
    existing.device = device;
    await existing.start(opts);
    return existing;
  }
  const instance = create(device);
  await instance.start(opts);
  return instance;
}

const get = (key) => instances.get(key);

// Redial paksa: pastikan instance ada (buat bila belum), lalu mulai ulang koneksinya.
async function redial(device) {
  const existing = instances.get(device.instance_key);
  if (!existing) return ensure(device);
  existing.device = device;
  return existing.redial();
}

async function remove(device) {
  const instance = instances.get(device.instance_key) || create(device);
  await instance.logout();
  instance.removeAllListeners();
  instances.delete(device.instance_key);
}

// Sesi lama (folder auth tanpa baris Device) dijadikan Device agar tetap bisa dipakai
async function adoptLegacySessions() {
  const known = new Set((await Device.findAll({ attributes: ["instance_key"] })).map((d) => d.instance_key));
  for (const key of listStoredKeys()) {
    if (known.has(key)) continue;
    await Device.create({ name: `Sesi lama ${key.slice(0, 8)}`, instance_key: key, status: "disconnected" });
    logger.info({ key }, "Sesi lama diadopsi sebagai device");
  }
}

// Jalankan ulang semua device yang pernah tertaut. Setiap instance dijalankan dengan jeda
// kecil dan TIDAK saling menunggu.
async function restoreAll() {
  if (shuttingDown) return 0;
  await adoptLegacySessions();
  const devices = await Device.findAll({
    where: { status: { [Op.in]: ["connected", "disconnected"] } },
    order: [
      ["status", "ASC"], // "connected" lebih dulu daripada "disconnected"
      ["last_connected_at", "DESC"],
    ],
  });

  // Satu nomor WhatsApp hanya boleh dibuka oleh satu sesi.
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

  logger.info(`Memulihkan ${active.length} sesi WhatsApp`);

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
  await Promise.allSettled([...instances.values()].map((i) => i.stop()));
}

// Snapshot instance untuk monitoring (endpoint /api/workers), bentuk sama dengan
// mode terpisah agar controller tidak perlu tahu mode. Tanpa kredensial.
function stats() {
  const workers = [...instances.values()].map((instance) => ({
    device_id: instance.device?.id || null,
    name: instance.device?.name || null,
    status: instance.status,
    online: instance.online,
    has_qr: !!instance.qr,
    registered: instance.registered,
    pid: process.pid,
    connected: true,
    restarts: 0,
    uptime_ms: null,
    stopping: false,
  }));
  return {
    arch: "embedded",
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
