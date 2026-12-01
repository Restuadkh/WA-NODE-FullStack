const { randomUUID } = require("crypto");
const sequelize = require("../../config/database");
const { Op } = require("sequelize");
const config = require("../../config/config");
const { Device, Chat, Message, ContactName } = require("../models");
const manager = require("../whatsapp/manager");
const mediaStore = require("../services/mediaStore");
const logger = require("../services/logger");
const { assertDeviceAccess } = require("../services/deviceAccess");
const webhook = require("../services/webhook");
const { normalizePhoneDigits } = require("../whatsapp/jid");

const httpError = require("../services/httpError");

const WEBHOOK_URL_MAX = 500;
const WEBHOOK_SECRET_MAX = 255;

// instance_key adalah kunci API kirim pesan, webhook_secret adalah kredensial integrasi:
// hanya admin yang boleh melihatnya.
function serialize(device, user) {
  const data = device.toJSON();
  data.webhook_configured = !!device.webhook_url;
  if (user?.role !== "admin") {
    delete data.instance_key;
    delete data.webhook_url;
    delete data.webhook_secret;
  }
  return data;
}

// Normalisasi URL webhook: kosong/null = matikan webhook. Wajib http(s) dan <= 500 karakter.
function parseWebhookUrl(value) {
  const url = String(value ?? "").trim();
  if (!url) return null;
  if (url.length > WEBHOOK_URL_MAX) throw httpError(`URL webhook maksimal ${WEBHOOK_URL_MAX} karakter`, 400);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw httpError("URL webhook tidak valid", 400);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw httpError("URL webhook harus diawali http:// atau https://", 400);
  }
  return url;
}

function parseWebhookSecret(value) {
  const secret = String(value ?? "");
  if (!secret) return null;
  if (secret.length > WEBHOOK_SECRET_MAX) {
    throw httpError(`Secret webhook maksimal ${WEBHOOK_SECRET_MAX} karakter`, 400);
  }
  return secret;
}

function parseLinkMode(value) {
  const mode = String(value ?? "").trim().toLowerCase();
  if (!["qr", "code"].includes(mode)) throw httpError("Mode tautan harus qr atau code", 400);
  return mode;
}

// Hanya ubah field yang dikirim (undefined = biarkan seperti sebelumnya).
function webhookPatch(body) {
  const patch = {};
  if (body?.webhook_url !== undefined) patch.webhook_url = parseWebhookUrl(body.webhook_url);
  if (body?.webhook_secret !== undefined) patch.webhook_secret = parseWebhookSecret(body.webhook_secret);
  return patch;
}

// Terima UUID device (id) atau instance_key agar endpoint device bisa dipanggil
// dengan kunci yang terlihat di dashboard/API.
async function findDevice(idOrKey) {
  const value = String(idOrKey || "").trim();
  if (!value) throw httpError("Device tidak ditemukan", 404);
  let device = await Device.findByPk(value);
  if (!device) device = await Device.findOne({ where: { instance_key: value } });
  if (!device) throw httpError("Device tidak ditemukan", 404);
  return device;
}

// Jalankan instance di latar belakang; hasilnya dipantau lewat status/QR.
// Bila percobaan koneksi gagal berulang, diulang otomatis maksimal
// DEVICE_QR_START_ATTEMPTS kali (default 3), lalu berhenti sampai pengguna mencoba lagi.
function startInBackground(device, opts = {}) {
  const maxAttempts = opts.maxAttempts ?? config.whatsapp.qrStartMaxAttempts;
  manager
    .ensure(device, maxAttempts > 0 ? { maxAttempts } : {})
    .catch((err) => logger.error({ err, device: device.id }, "Gagal menjalankan instance"));
}

async function listDevices(req, res) {
  const devices = await Device.findAll({ order: [["createdAt", "DESC"]] });
  res.json({ error: false, data: devices.map((d) => serialize(d, req.user)) });
}

async function createDevice(req, res) {
  const name = String(req.body?.name || "").trim();
  const phone = normalizePhoneDigits(req.body?.phone_number || "");
  if (!name) throw httpError("Nama device wajib diisi", 400);
  if (name.length > 100) throw httpError("Nama device terlalu panjang", 400);

  if (phone) {
    const duplicate = await Device.findOne({
      where: { phone_number: phone, status: { [Op.in]: ["connected", "pending_qr"] } },
    });
    if (duplicate) {
      throw httpError(`Nomor ${phone} sudah dipakai device "${duplicate.name}"`, 409);
    }
  }

  const device = await Device.create({
    name,
    instance_key: randomUUID(),
    phone_number: phone || null,
    link_mode: parseLinkMode(req.body?.link_mode || "qr"),
    status: "pending_qr",
    ...webhookPatch(req.body || {}),
  });
  startInBackground(device);
  res.status(201).json({ error: false, data: serialize(device, req.user) });
}

// Ubah nama device dan/atau webhook per device. Kirim webhook_url: "" untuk mematikan,
// webhook_secret: "" untuk menghapus secret.
async function updateDevice(req, res) {
  const device = await findDevice(req.params.id);
  await assertDeviceAccess(req.user, device.id);
  const body = req.body || {};
  const patch = webhookPatch(body);

  if (body.name !== undefined) {
    const name = String(body.name ?? "").trim();
    if (!name) throw httpError("Nama device wajib diisi", 400);
    if (name.length > 100) throw httpError("Nama device terlalu panjang", 400);
    patch.name = name;
  }

  if (body.phone_number !== undefined) {
    const phone = normalizePhoneDigits(body.phone_number || "");
    patch.phone_number = phone || null;
  }

  if (body.link_mode !== undefined) {
    patch.link_mode = parseLinkMode(body.link_mode);
  }

  await device.update(patch);
  // Instance yang sedang berjalan harus memakai nama/webhook terbaru.
  manager.refreshDevice(device);
  res.json({ error: false, data: serialize(device, req.user) });
}

async function getDeviceLinkInfo(req, res) {
  const device = await findDevice(req.params.id);
  await assertDeviceAccess(req.user, device.id);
  const method = String(req.query?.method || device.link_mode || "qr").toLowerCase() === "code" ? "code" : "qr";
  const phone = normalizePhoneDigits(req.query?.phone || device.phone_number || "");

  let instance = manager.get(device.instance_key);
  // start() aman dipanggil berulang (tidak melakukan apa pun bila socket sudah ada). Dipanggil juga
  // untuk instance yang terputus / logout / QR-nya kedaluwarsa, supaya QR baru dibuat tanpa restart server.
  if (!instance?.online) {
    startInBackground(device, { maxAttempts: config.whatsapp.qrStartMaxAttempts });
    instance = manager.get(device.instance_key);
  }

  let pairingCode = instance?.pairingCode || null;
  if (method === "code" && !pairingCode && !instance?.online) {
    if (!phone) {
      throw httpError("Nomor WhatsApp wajib diisi untuk pairing code", 400);
    }
    // requestPairingCode butuh socket sudah ada. Saat instance baru start, tunggu sebentar.
    for (let i = 0; i < 20 && instance && !instance.sock && !instance.online; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (instance?.sock && !instance.online && !instance.authState?.creds?.registered) {
      try {
        pairingCode = await instance.requestPairingCode(phone);
      } catch (err) {
        // Jangan gagalkan polling QR bila pairing code gagal sementara.
        logger.warn({ err: err.message, device: device.id }, "Gagal meminta pairing code");
      }
    }
  }

  res.json({
    error: false,
    data: {
      status: instance?.status || device.status,
      qr: method === "qr" ? instance?.qr || null : null,
      pairing_code: method === "code" ? pairingCode : null,
      // Sesi retry terbatas (null = tidak sedang mencoba / sudah berhenti)
      attempts: instance?.info().bounded ?? null,
      cooldown_ms: instance?.info().cooldown_ms ?? null,
      method,
    },
  });
}

// Backward-compatible alias.
async function getDeviceQr(req, res) {
  req.query = { ...(req.query || {}), method: "qr" };
  return getDeviceLinkInfo(req, res);
}

async function getDeviceStatus(req, res) {
  const device = await findDevice(req.params.id);
  await assertDeviceAccess(req.user, device.id);
  res.json({
    error: false,
    data: { status: device.status, phone_number: device.phone_number },
  });
}

// Logout dari WhatsApp lalu hapus device beserta chat dan rule-nya.
// Semua penghapusan DB dalam satu transaksi agar tidak ada data yang setengah terhapus.
// Redial paksa satu device (dashboard, admin): putus koneksi lalu mulai ulang dari nol.
// Memulihkan kondisi yang tidak bisa di-heal watchdog (connectionReplaced, sesi start
// terbatas yang habis percobaannya, timer reconnect yang hilang).
async function redialDevice(req, res) {
  const device = await findDevice(req.params.id);
  await assertDeviceAccess(req.user, device.id);
  await manager.redial(device);
  res.json({ error: false, message: "Redial dijalankan untuk device ini", data: { device_id: device.id, status: "disconnected" } });
}

async function removeDevice(req, res) {
  const device = await findDevice(req.params.id);
  await assertDeviceAccess(req.user, device.id);
  await manager.remove(device);

  await sequelize.transaction(async (t) => {
    const chatIds = (
      await Chat.findAll({ where: { device_id: device.id }, attributes: ["id"], transaction: t })
    ).map((c) => c.id);
    if (chatIds.length) await Message.destroy({ where: { chat_id: chatIds }, transaction: t });
    await Chat.destroy({ where: { device_id: device.id }, transaction: t });
    await ContactName.destroy({ where: { device_id: device.id }, transaction: t });
    await require("../models").WebhookLog.destroy({ where: { device_id: device.id }, transaction: t });
    await device.destroy({ transaction: t });
  });
  // File media di disk dihapus setelah DB berhasil (gagal hapus file tidak fatal).
  await mediaStore.removeDeviceMedia(device.id);

  res.json({ error: false, message: "Device dihapus" });
}

async function getDeviceWebhookLogs(req, res) {
  const device = await findDevice(req.params.id);
  await assertDeviceAccess(req.user, device.id);
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const before = req.query.before ? String(req.query.before) : "";
  const status = ["all", "success", "failed"].includes(String(req.query.status)) ? String(req.query.status) : "all";
  const event = ["all", "messages", "message.update", "connection"].includes(String(req.query.event))
    ? String(req.query.event)
    : "all";
  const data = await webhook.listLogs(device.id, { limit, before, status, event });
  res.json({ error: false, data });
}

// Kirim satu event uji ke webhook device. Bila `event` tidak valid, memakai "messages".
// Mengembalikan hasil pengiriman (status HTTP, durasi, response body) agar admin langsung
// tahu webhook-nya bekerja atau tidak.
async function testDeviceWebhook(req, res) {
  const device = await findDevice(req.params.id);
  await assertDeviceAccess(req.user, device.id);
  const event = ["messages", "message.update", "connection"].includes(String(req.body?.event))
    ? String(req.body.event)
    : "messages";
  const result = await webhook.sendTest(event, device);
  if (!result) {
    throw httpError(
      "Webhook belum diatur untuk device ini. Isi Webhook URL lewat tombol Edit (atau WEBHOOK_URL global).",
      400,
    );
  }
  res.json({ error: false, message: "Event uji terkirim", data: result });
}

module.exports = {
  listDevices,
  createDevice,
  updateDevice,
  getDeviceQr,
  getDeviceLinkInfo,
  getDeviceStatus,
  getDeviceWebhookLogs,
  testDeviceWebhook,
  removeDevice,
  redialDevice,
  findDevice,
  httpError,
};
