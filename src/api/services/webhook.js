const crypto = require("crypto");
const config = require("../../config/config");
const logger = require("./logger");
const cache = require("./cache");
const { normalizePhoneDigits } = require("../whatsapp/jid");

let WebhookLog;
function getWebhookLogModel() {
  WebhookLog ??= require("../models").WebhookLog;
  return WebhookLog;
}

const MAX_LOG_TEXT = 4000;
const LOG_CACHE_TTL_MS = Math.max(5_000, Number(process.env.WEBHOOK_LOG_CACHE_MS) || 15_000);

// Peringatkan sekali per device bila ada event yang mestinya dikirim webhook
// tetapi URL-nya kosong (device tanpa webhook_url dan WEBHOOK_URL global kosong).
// Tanpa ini, webhook yang "senyap" sulit dilacak karena notify() hanya return diam-diam.
const warnedNoUrl = new Set();

function clip(text, max = MAX_LOG_TEXT) {
  const s = String(text ?? "");
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function logCacheKey(deviceId, options = {}) {
  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 200);
  const before = options.before ? String(options.before) : "";
  const status = String(options.status || "all");
  const event = String(options.event || "all");
  return `webhook-logs:${deviceId}:${limit}:${before}:${status}:${event}`;
}

function invalidateWebhookLogCache(deviceId) {
  cache.invalidatePrefix(`webhook-logs:${deviceId}:`);
}

async function persistLog(entry) {
  try {
    await getWebhookLogModel().create(entry);
    invalidateWebhookLogCache(entry.device_id);
  } catch (err) {
    logger.warn({ err: err.message, device_id: entry.device_id, event: entry.event }, "Gagal menyimpan log webhook");
  }
}

// Tanda tangan HMAC-SHA256 dari body mentah, format "sha256=<hex>"
const sign = (secret, body) => `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;

/**
 * Webhook keluar (opsional) untuk aplikasi lain.
 *
 * Tujuan (urutan prioritas):
 *   1. device.webhook_url  -> webhook khusus device (menerima semua event)
 *   2. WEBHOOK_URL global  -> fallback; disaring oleh WEBHOOK_ALLOWED_EVENTS
 *
 * Secret signature: device.webhook_secret, lalu WEBHOOK_SECRET.
 *
 * Payload standar:
 *   {
 *     id, version, event: "messages" | "message.update" | "connection",
 *     device_id, device_name, timestamp, data: {...}
 *   }
 * instance_key (kredensial API) TIDAK disertakan, kecuali WEBHOOK_INCLUDE_KEY=true.
 *
 * Pengiriman fire-and-forget dengan timeout singkat; kegagalan hanya dicatat di log
 * (tidak ada retry otomatis). Lihat WebHook.md untuk format lengkap dan cara verifikasi.
 */
function notify(event, device, data) {
  const deviceUrl = String(device?.webhook_url || "").trim();
  const url = deviceUrl || config.webhook.url;
  if (!url) {
    const key = device?.id || device?.name || "unknown";
    if (!warnedNoUrl.has(key)) {
      warnedNoUrl.add(key);
      logger.warn(
        { event, device_id: device?.id, device_name: device?.name },
        "Webhook dilewati: device tidak punya webhook_url dan WEBHOOK_URL global kosong",
      );
    }
    return;
  }

  // WEBHOOK_ALLOWED_EVENTS hanya membatasi webhook global (fallback), bukan webhook per device.
  if (!deviceUrl && !config.webhook.events.includes("all") && !config.webhook.events.includes(event)) {
    return;
  }

  const { id, body, headers } = buildRequest(event, device, data);
  logger.debug({ url, event, device_id: device.id, body, headers }, "Mengirim webhook");

  deliver(url, body, headers)
    .then(async ({ entry }) => {
      if (!entry.success) logger.warn({ status: entry.status_code, event, device_id: device.id }, "Webhook ditolak penerima");
      else logger.info({ event, status: entry.status_code, device_id: device.id }, "Webhook terkirim");
      await persistLog({ ...entry, device_id: device.id, event, url, request_id: id });
    })
    .catch((err) => logger.warn({ err: err.message, event, device_id: device.id }, "Webhook gagal terkirim"));
}

// Susun payload + header sesuai format standar (dipakai notify & sendTest).
function buildRequest(event, device, data) {
  const secret = device?.webhook_secret || config.webhook.secret;
  const id = crypto.randomUUID();
  const payload = {
    id,
    version: "1.0",
    event,
    device_id: device.id,
    device_name: device.name,
    timestamp: Date.now(),
    data,
  };
  if (config.webhook.includeKey) payload.key = device.instance_key;

  const body = JSON.stringify(payload);
  const headers = {
    "Content-Type": "application/json",
    "User-Agent": "WA-Dashboard-Webhook/1.0",
    "X-Webhook-Event": event,
    "X-Webhook-Id": id,
  };
  if (secret) headers["X-Signature"] = sign(secret, body);
  return { id, body, headers };
}

// Kirim dan tunggu hasilnya. Selalu resolve dengan entry log (tidak melempar).
async function deliver(url, body, headers) {
  const startedAt = Date.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(config.webhook.timeoutMs),
    });
    const responseBody = clip(await res.text().catch(() => ""));
    return {
      entry: {
        success: res.ok,
        status_code: res.status,
        duration_ms: Date.now() - startedAt,
        error: res.ok ? null : `HTTP ${res.status}`,
        payload: clip(body),
        response_body: responseBody || null,
      },
      status: res.status,
      ok: res.ok,
    };
  } catch (err) {
    return {
      entry: {
        success: false,
        status_code: null,
        duration_ms: Date.now() - startedAt,
        error: clip(err.message || "Webhook gagal terkirim", 1000),
        payload: clip(body),
        response_body: null,
      },
      status: null,
      ok: false,
    };
  }
}

// Contoh data per event untuk tombol "kirim event uji" di dashboard.
function testData(event, device) {
  const nowSec = Math.floor(Date.now() / 1000);
  const demoDigits = normalizePhoneDigits(device.phone_number) || "6281234567890";
  const demoJid = `${demoDigits}@s.whatsapp.net`;
  if (event === "message.update") {
    return {
      id: `TEST-${nowSec}`,
      jid: demoJid,
      phone_number: demoDigits,
      lid: null,
      from_me: true,
      status: "delivered",
      previous_status: "sent",
    };
  }
  if (event === "connection") {
    return { status: "connected", phone: device.phone_number || "6281234567890" };
  }
  return {
    id: `TEST-${nowSec}`,
    jid: demoJid,
    phone_number: demoDigits,
    lid: null,
    from_me: false,
    push_name: "Uji Coba",
    type: "text",
    body: "Pesan uji webhook dari Fokus Gateway. Bila Anda menerima ini, webhook sudah benar.",
    media_url: null,
    media_mimetype: null,
    media_filename: null,
    media_ptt: false,
    timestamp: nowSec,
  };
}

/**
 * Kirim satu event uji ke webhook device (dipakai tombol "Test" di halaman Devices).
 * URL yang dipakai sama dengan notify(): device.webhook_url, fallback WEBHOOK_URL global.
 * Mengembalikan null bila tidak ada URL yang dikonfigurasi.
 */
async function sendTest(event, device) {
  const deviceUrl = String(device?.webhook_url || "").trim();
  const url = deviceUrl || config.webhook.url;
  if (!url) return null;

  const { id, body, headers } = buildRequest(event, device, testData(event, device));
  const { entry } = await deliver(url, body, headers);
  await persistLog({ ...entry, device_id: device.id, event, url, request_id: id });
  return { event, url, request_id: id, ...entry };
}

async function listLogs(deviceId, options = {}) {
  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 200);
  const before = options.before ? new Date(options.before) : null;
  const status = String(options.status || "all");
  const event = String(options.event || "all");
  const where = { device_id: deviceId };
  if (before && !Number.isNaN(before.getTime())) where.createdAt = { [require("sequelize").Op.lt]: before };
  if (status === "success") where.success = true;
  if (status === "failed") where.success = false;
  if (event !== "all") where.event = event;

  const cacheKey = logCacheKey(deviceId, { limit, before: where.createdAt ? before.toISOString() : "", status, event });
  return cache.wrap(cacheKey, LOG_CACHE_TTL_MS, async () => {
    const rows = await getWebhookLogModel().findAll({
      where,
      order: [["createdAt", "DESC"]],
      limit,
    });
    return rows.map((r) => r.toJSON());
  });
}

module.exports = { notify, sendTest, sign, listLogs, invalidateWebhookLogCache };
