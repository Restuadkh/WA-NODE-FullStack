const crypto = require("crypto");
const config = require("../../config/config");
const logger = require("./logger");
const cache = require("./cache");

let WebhookLog;
function getWebhookLogModel() {
  WebhookLog ??= require("../models").WebhookLog;
  return WebhookLog;
}

const MAX_LOG_TEXT = 4000;
const LOG_CACHE_TTL_MS = Math.max(5_000, Number(process.env.WEBHOOK_LOG_CACHE_MS) || 15_000);

function clip(text, max = MAX_LOG_TEXT) {
  const s = String(text ?? "");
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function logCacheKey(deviceId, options = {}) {
  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 200);
  const before = options.before ? String(options.before) : "";
  const status = String(options.status || "all");
  return `webhook-logs:${deviceId}:${limit}:${before}:${status}`;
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
  if (!url) return;

  // WEBHOOK_ALLOWED_EVENTS hanya membatasi webhook global (fallback), bukan webhook per device.
  if (!deviceUrl && !config.webhook.events.includes("all") && !config.webhook.events.includes(event)) {
    return;
  }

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
  logger.debug({ url, event, device_id: device.id, body, headers }, "Mengirim webhook");

  const startedAt = Date.now();
  fetch(url, {
    method: "POST",
    headers,
    body,
    signal: AbortSignal.timeout(config.webhook.timeoutMs),
  })
    .then(async (res) => {
      const responseBody = clip(await res.text().catch(() => ""));
      const entry = {
        device_id: device.id,
        event,
        url,
        request_id: id,
        success: res.ok,
        status_code: res.status,
        duration_ms: Date.now() - startedAt,
        error: res.ok ? null : `HTTP ${res.status}`,
        payload: clip(body),
        response_body: responseBody || null,
      };
      if (!res.ok) logger.warn({ status: res.status, event, device_id: device.id }, "Webhook ditolak penerima");
      else logger.info({ event, status: res.status, device_id: device.id }, "Webhook terkirim");
      await persistLog(entry);
    })
    .catch(async (err) => {
      logger.warn({ err: err.message, event, device_id: device.id }, "Webhook gagal terkirim");
      await persistLog({
        device_id: device.id,
        event,
        url,
        request_id: id,
        success: false,
        status_code: null,
        duration_ms: Date.now() - startedAt,
        error: clip(err.message || "Webhook gagal terkirim", 1000),
        payload: clip(body),
        response_body: null,
      });
    });
}

async function listLogs(deviceId, options = {}) {
  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 200);
  const before = options.before ? new Date(options.before) : null;
  const status = String(options.status || "all");
  const where = { device_id: deviceId };
  if (before && !Number.isNaN(before.getTime())) where.createdAt = { [require("sequelize").Op.lt]: before };
  if (status === "success") where.success = true;
  if (status === "failed") where.success = false;

  const cacheKey = logCacheKey(deviceId, { limit, before: where.createdAt ? before.toISOString() : "", status });
  return cache.wrap(cacheKey, LOG_CACHE_TTL_MS, async () => {
    const rows = await getWebhookLogModel().findAll({
      where,
      order: [["createdAt", "DESC"]],
      limit,
    });
    return rows.map((r) => r.toJSON());
  });
}

module.exports = { notify, sign, listLogs, invalidateWebhookLogCache };
