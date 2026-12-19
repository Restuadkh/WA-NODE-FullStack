'use strict';

const crypto = require('crypto');
const express = require('express');

const config = require('./config');
const session = require('./session');

const router = express.Router();

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Endpoint operasional hanya untuk controller (X-Device-Token). */
function requireDeviceToken(req, res, next) {
  const token = req.headers['x-device-token'];
  if (!safeEqual(token, config.token)) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Device token tidak valid.' } });
  }
  return next();
}

router.get('/health', (req, res) => {
  res.json({ ok: true, deviceId: config.deviceId, status: session.snapshot().status });
});

router.get('/status', requireDeviceToken, (req, res) => {
  res.json({ wa: session.snapshot() });
});

router.post('/qr', requireDeviceToken, async (req, res, next) => {
  try {
    res.json(await session.requestQr());
  } catch (e) {
    next(e);
  }
});

router.post('/pairing', requireDeviceToken, async (req, res, next) => {
  try {
    const number = String((req.body || {}).number || '').trim();
    if (!number) {
      return res.status(400).json({ error: { code: 'INVALID_NUMBER', message: 'Nomor WA wajib diisi.' } });
    }
    res.json(await session.requestPairingCode(number));
  } catch (e) {
    next(e);
  }
});

router.post('/logout', requireDeviceToken, async (req, res, next) => {
  try {
    res.json(await session.logout());
  } catch (e) {
    next(e);
  }
});

router.post('/send', requireDeviceToken, async (req, res, next) => {
  try {
    const body = req.body || {};
    const number = String(body.number || '').trim();
    const chatId = String(body.chatId || body.jid || body.to || '').trim();
    if (!number && !chatId) {
      return res.status(400).json({ error: { code: 'INVALID_NUMBER', message: 'Nomor atau chatId tujuan wajib diisi.' } });
    }
    console.log(`[wa-device] send message to ${chatId || number} (type: ${body.type || 'text'})`);
    const result = await session.sendMessage({
      number,
      chatId: chatId || undefined,
      type: body.type || 'text',
      body: body.body || '',
      caption: body.caption || '',
      mediaPath: body.mediaPath || null,
      mediaBase64: body.mediaBase64 || null,
      mediaMime: body.mediaMime || null,
      mediaSize: body.mediaSize || null,
      fileName: body.fileName || null,
      quote: body.quote || null,
    });
    res.json({ ok: true, ...result });
  } catch (e) {
    next(e);
  }
});

module.exports = router;
