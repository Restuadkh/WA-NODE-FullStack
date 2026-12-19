'use strict';

const crypto = require('crypto');
const { logEvent } = require('../logs/logger');

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_ATTEMPTS = 3;

function signPayload(payload, token) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return crypto.createHmac('sha256', String(token || '')).update(raw).digest('hex');
}

/** Host tujuan webhook saja (tanpa path/query) untuk keterangan log. */
function webhookHost(url) {
  try {
    return new URL(String(url)).host || null;
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Nama event internal -> nama event webhook sesuai dokumentasi gateway. */
function mapEventName(event) {
  switch (event) {
    case 'messages.upsert':
      return 'messages';
    case 'message.status':
      return 'message.update';
    case 'connection.open':
    case 'connection.close':
      return 'connection';
    default:
      return event;
  }
}

/**
 * Bentuk `data` webhook yang kompatibel dengan dokumentasi gateway:
 *   messages       : { id, jid, from_me, push_name, type, body, ... }
 *   message.update : { id, jid, from_me, status, previous_status }
 *   connection     : { status, phone }
 *
 * Field lama tetap dipertahankan (chat_id, wa_message_id, dst.) supaya
 * penerima lama tidak langsung rusak. `id` pada event `messages`/
 * `message.update` adalah ID pesan WhatsApp (contoh 3EB0BD877FF4157C8AB89F),
 * juga tersedia sebagai alias `chatid`.
 */
function mapEventPayload(event, payload, device) {
  const src = payload && typeof payload === 'object' ? payload : {};
  if (event === 'messages.upsert') {
    const waId = src.wa_message_id || src.id || null;
    return {
      ...src,
      id: waId,
      chatid: waId,
      internal_id: src.id || null,
      wa_message_id: src.wa_message_id || null,
      jid: src.chat_id || src.jid || null,
      from_me: src.direction ? src.direction === 'out' : Boolean(src.from_me),
      push_name: src.sender_name ?? src.push_name ?? null,
      type: src.type || 'text',
      body: src.body || src.caption || '',
    };
  }
  if (event === 'message.status') {
    const waId = src.waMessageId || src.wa_message_id || src.id || null;
    return {
      ...src,
      id: waId,
      chatid: waId,
      wa_message_id: src.wa_message_id || src.waMessageId || null,
      jid: src.jid || null,
      from_me: Boolean(src.fromMe ?? src.from_me),
      status: src.status || null,
      previous_status: src.previousStatus ?? src.previous_status ?? null,
    };
  }
  if (event === 'connection.open') {
    return {
      status: 'connected',
      phone: src.phone || src.number || device?.number || null,
    };
  }
  if (event === 'connection.close') {
    return {
      status: 'disconnected',
      phone: src.phone || device?.number || null,
    };
  }
  return payload;
}

/**
 * Kirim event ke satu webhook device.
 * Retry + backoff sederhana. Log attempt ke tabel logs.
 *
 * Format body (kompatibel dokumen gateway):
 * {
 *   "id": "evt_...", "version": "1", "event": "messages|message.update|connection|...",
 *   "device_id": "...", "device_name": "...", "timestamp": <unix detik>,
 *   "data": { ... }
 * }
 * Header: X-Webhook-Event, X-Webhook-Id, X-Signature: sha256=<hmac>,
 *         plus X-WA-Signature (hex tanpa prefix) untuk kompatibilitas lama.
 */
async function deliverWebhook({ device, event, payload, webhookKey = 'webhook1', attempts = DEFAULT_ATTEMPTS, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const url = device[webhookKey];
  const token = device[webhookKey === 'webhook1' ? 'wbtoken1' : 'wbtoken2'];
  if (!url) {
    throw new Error(`Webhook ${webhookKey} belum dikonfigurasi untuk device ini.`);
  }

  const eventId = `evt_${Date.now().toString(36)}${crypto.randomBytes(6).toString('hex')}`;
  const webhookEvent = mapEventName(event);
  const rawBody = JSON.stringify({
    id: eventId,
    version: '1',
    event: webhookEvent,
    device_id: device.id,
    device_name: device.name || null,
    timestamp: Math.floor(Date.now() / 1000),
    data: mapEventPayload(event, payload, device),
    // Alias lama (tetap dikirim supaya kompatibel dengan integrasi sebelumnya).
    deviceId: device.id,
  });
  const signature = crypto.createHmac('sha256', String(token || '')).update(rawBody).digest('hex');

  const attemptLogs = [];
  let lastError = null;
  const targetHost = webhookHost(url);

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Event': webhookEvent,
          'X-Webhook-Id': eventId,
          'X-Signature': `sha256=${signature}`,
          'X-WA-Signature': signature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(timeoutMs),
      });

      const ok = res.status >= 200 && res.status < 300;
      attemptLogs.push({
        attempt,
        ok,
        status: res.status,
        statusText: res.statusText,
      });

      logEvent({
        deviceId: device.id,
        level: ok ? 'INFO' : 'WARN',
        source: 'webhook',
        category: 'webhook',
        message: `${webhookKey} attempt ${attempt}/${attempts} -> ${res.status}`,
        detail: {
          event: webhookEvent,
          eventId,
          webhook: webhookKey,
          host: targetHost,
          attempt,
          attempts,
          status: res.status,
          statusText: res.statusText,
          ok,
        },
      });

      if (ok) {
        return { ok: true, attempt, attempts: attemptLogs, signature, eventId, event: webhookEvent };
      }
    } catch (e) {
      lastError = e;
      attemptLogs.push({
        attempt,
        ok: false,
        error: e.message || String(e),
      });
      logEvent({
        deviceId: device.id,
        level: attempt === attempts ? 'ERROR' : 'WARN',
        source: 'webhook',
        category: 'webhook',
        message: `${webhookKey} attempt ${attempt}/${attempts} gagal`,
        detail: {
          event: webhookEvent,
          eventId,
          webhook: webhookKey,
          host: targetHost,
          attempt,
          attempts,
          error: e.message || String(e),
        },
      });
    }

    if (attempt < attempts) {
      await sleep(300 * attempt);
    }
  }

  return {
    ok: false,
    attempts: attemptLogs,
    signature,
    eventId,
    event: webhookEvent,
    error: lastError ? lastError.message : 'Semua attempt gagal',
  };
}

/**
 * Kirim event ke semua webhook yang dikonfigurasi pada device (webhook1 &
 * webhook2) tanpa melempar error ke pemanggil. Dipakai oleh worker antrean
 * untuk memberi tahu pesan keluar REST API yang berhasil/gagal terkirim.
 */
async function notifyDeviceWebhooks(device, event, payload) {
  if (!device) return;
  const jobs = [];
  for (const key of ['webhook1', 'webhook2']) {
    if (device[key]) {
      jobs.push(
        deliverWebhook({ device, event, payload, webhookKey: key }).catch(() => null)
      );
    }
  }
  await Promise.allSettled(jobs);
}

module.exports = {
  deliverWebhook,
  notifyDeviceWebhooks,
  signPayload,
  mapEventName,
  mapEventPayload,
};
