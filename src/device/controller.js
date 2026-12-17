'use strict';

/**
 * Pelaporan event dari proses device ke controller.
 *
 * Device tidak menulis ke DB controller secara langsung (beda proses). Semua
 * pesan masuk, perubahan status, dan event koneksi dikirim lewat HTTP ke
 * endpoint internal controller yang diautentikasi dengan token device.
 */

const config = require('./config');

async function post(pathname, body, { retries = 1 } = {}) {
  const url = `${config.controllerUrl}${pathname}`;
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Token': config.controllerToken,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return true;
      lastError = new Error(`HTTP ${res.status}`);
      // 4xx berarti payload/auth salah; retry tidak akan menolong.
      if (res.status >= 400 && res.status < 500) break;
    } catch (e) {
      lastError = e;
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 500));
  }

  console.error(`[wa-device] gagal lapor ${pathname}: ${lastError?.message || lastError}`);
  return false;
}

function reportIncoming(payload) {
  return post('/api/v1/internal/messages/incoming', payload);
}

function reportStatus(payload) {
  return post('/api/v1/internal/messages/status', payload);
}

function reportEvent(event, payload = {}) {
  return post('/api/v1/internal/events', { deviceId: config.deviceId, event, payload });
}

/** Kirim mapping LID <-> nomor ke controller: { lid, number } atau { mappings: [...] }. */
function reportLidMapping(payload) {
  return post('/api/v1/internal/lid-mapping', { deviceId: config.deviceId, ...payload });
}

/** Kirim kontak (nama dari HP / notify) ke controller: { contacts: [...] }. */
function reportContacts(payload) {
  return post('/api/v1/internal/contacts', { deviceId: config.deviceId, ...payload });
}

/** Kirim nama/subjek grup ke controller: { groups: [{ id, subject }] }. */
function reportGroups(payload) {
  return post('/api/v1/internal/groups', { deviceId: config.deviceId, ...payload });
}

module.exports = {
  reportIncoming,
  reportStatus,
  reportEvent,
  reportLidMapping,
  reportContacts,
  reportGroups,
  post,
};
