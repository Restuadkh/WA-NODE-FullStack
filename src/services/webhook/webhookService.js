'use strict';

const crypto = require('crypto');
const { logEvent } = require('../logs/logger');

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_ATTEMPTS = 3;

function signPayload(payload, token) {
  return crypto.createHmac('sha256', String(token || '')).update(JSON.stringify(payload)).digest('hex');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Kirim event ke satu webhook device.
 * retry + backoff sederhana. Log attempt ke tabel logs.
 */
async function deliverWebhook({ device, event, payload, webhookKey = 'webhook1', attempts = DEFAULT_ATTEMPTS, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const url = device[webhookKey];
  const token = device[webhookKey === 'webhook1' ? 'wbtoken1' : 'wbtoken2'];
  if (!url) {
    throw new Error(`Webhook ${webhookKey} belum dikonfigurasi untuk device ini.`);
  }

  const body = {
    event,
    timestamp: new Date().toISOString(),
    deviceId: device.id,
    data: payload,
  };
  const signature = signPayload(body, token);

  const attemptLogs = [];
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-WA-Signature': signature,
        },
        body: JSON.stringify(body),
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
        detail: { event, attempt, status: res.status, ok },
      });

      if (ok) {
        return { ok: true, attempt, attempts: attemptLogs, signature };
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
        detail: { event, attempt, error: e.message || String(e) },
      });
    }

    if (attempt < attempts) {
      await sleep(300 * attempt);
    }
  }

  return { ok: false, attempts: attemptLogs, error: lastError ? lastError.message : 'Semua attempt gagal' };
}

module.exports = { deliverWebhook, signPayload };
