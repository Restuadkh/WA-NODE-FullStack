'use strict';

/**
 * Entry point proses WhatsApp per-device (dijalankan oleh PM2 dari controller).
 *
 * Endpoint lokal (auth: header X-Device-Token):
 *   GET  /health
 *   GET  /status
 *   POST /qr
 *   POST /pairing   { number }
 *   POST /logout
 *   POST /send      { number, type, body, caption, mediaPath|mediaBase64, mediaMime, fileName }
 */

const express = require('express');

const config = require('./config');
const routes = require('./routes');
const session = require('./session');
const controller = require('./controller');

const app = express();
app.use(express.json({ limit: '40mb' }));
app.use(routes);

// Error handler: kembalikan JSON rapi, jangan matikan proses.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // Baileys melempar Boom: status aslinya ada di err.output.statusCode.
  const status = err.status || err.output?.statusCode || 500;
  const code =
    err.code ||
    (err.output?.statusCode === 408 ? 'DEVICE_TIMEOUT' : err.isBoom ? 'DEVICE_ERROR' : 'DEVICE_ERROR');
  console.error(`[wa-device] ${req.method} ${req.path} -> ${status} (${code}): ${err.message}`);
  res.status(status).json({
    error: { code, message: err.message || 'Terjadi kesalahan di proses device.' },
  });
});

process.on('unhandledRejection', (reason) => {
  console.error('[wa-device] unhandledRejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[wa-device] uncaughtException:', err);
});

const server = app.listen(config.port, '127.0.0.1', async () => {
  console.log(`[wa-device] ${config.name} (${config.deviceId}) listening on 127.0.0.1:${config.port}`);
  // Restore koneksi kalau session lama masih ada (device di-restart controller/PM2).
  try {
    await session.restoreIfSessionExists();
  } catch (e) {
    console.error('[wa-device] restore session gagal:', e.message);
    controller.reportEvent('device.error', { error: `restore: ${e.message}` });
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[wa-device] Port ${config.port} sudah dipakai proses lain.`);
  } else {
    console.error('[wa-device] gagal listen:', err);
  }
  process.exit(1);
});

module.exports = { app };
