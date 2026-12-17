'use strict';

/**
 * Client HTTP controller -> proses WhatsApp per-device.
 *
 * Setiap device adalah proses PM2 terpisah yang membuka port HTTP lokal
 * (127.0.0.1:<port>) dan diautentikasi dengan header X-Device-Token.
 */

const { ApiError } = require('../utils/errors');
const { decryptDeviceToken } = require('./pm2/deviceProcess');

const TIMEOUT_MS = Number(process.env.DEVICE_HTTP_TIMEOUT || 45000);
const SEND_TIMEOUT_MS = Number(process.env.DEVICE_SEND_TIMEOUT || 180000);

async function call(device, method, pathname, body, { timeoutMs = TIMEOUT_MS } = {}) {
  const url = `http://127.0.0.1:${device.port}${pathname}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Token': decryptDeviceToken(device),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new ApiError(
      503,
      'DEVICE_OFFLINE',
      `Proses device tidak bisa dihubungi di port ${device.port}. Start device dulu.`
    );
  }

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const code = json?.error?.code || 'DEVICE_ERROR';
    const message = json?.error?.message || `Proses device mengembalikan HTTP ${res.status}.`;
    throw new ApiError(res.status >= 500 ? 502 : res.status, code, message);
  }
  return json;
}

function requestQr(device) {
  return call(device, 'POST', '/qr', {}, { timeoutMs: 30000 });
}

function requestPairing(device, number) {
  return call(device, 'POST', '/pairing', { number }, { timeoutMs: 40000 });
}

function logout(device) {
  return call(device, 'POST', '/logout', {}, { timeoutMs: 30000 });
}

function send(device, payload) {
  // Upload media (video/file besar) ke WhatsApp bisa lebih lama dari request biasa.
  const timeoutMs =
    payload && payload.type && payload.type !== 'text' ? SEND_TIMEOUT_MS : TIMEOUT_MS;
  return call(device, 'POST', '/send', payload, { timeoutMs });
}

/**
 * Status WA tidak boleh bikin UI error kalau proses device sedang mati.
 * Kembalikan state `disconnected` yang aman.
 */
async function statusSafe(device) {
  try {
    const res = await call(device, 'GET', '/status', undefined, { timeoutMs: 8000 });
    return res.wa;
  } catch (e) {
    if (e.code === 'DEVICE_OFFLINE') {
      return {
        deviceId: device.id,
        status: 'disconnected',
        qr: null,
        pairingCode: null,
        number: null,
        note: null,
        updatedAt: null,
      };
    }
    throw e;
  }
}

module.exports = { requestQr, requestPairing, logout, send, statusSafe, call };
