'use strict';

/**
 * Konfigurasi proses WhatsApp per-device.
 *
 * Semua nilai dikirim oleh controller lewat `pm2.start({ env })`
 * (lihat src/services/pm2/deviceProcess.js), jadi file ini
 * tidak membaca `.env` sendiri kecuali saat dijalankan manual untuk dev.
 */

const path = require('path');

function required(name) {
  const value = process.env[name];
  if (!value) {
    // eslint-disable-next-line no-console
    console.error(
      `[wa-device] Env ${name} wajib diisi. Proses ini dijalankan oleh controller; ` +
        'jangan start manual tanpa env yang lengkap.'
    );
    process.exit(1);
  }
  return String(value).trim();
}

const config = {
  port: Number(required('PORT')),
  token: required('TOKEN'),
  deviceId: required('DEVICE_ID'),
  name: process.env.NAMADEVICE || 'device',
  number: process.env.NO_WA || '',

  // Folder session Baileys per device (di-share dengan controller).
  sessionDir: process.env.SESSION_DIR
    ? path.resolve(process.env.SESSION_DIR)
    : path.resolve(process.cwd(), 'sessions', process.env.DEVICE_ID || 'device'),

  // Folder media bersama (controller yang menyajikan file-nya).
  mediaRoot: process.env.MEDIA_ROOT ? path.resolve(process.env.MEDIA_ROOT) : null,

  // Cara device melaporkan pesan masuk / event ke controller.
  controllerUrl: process.env.CONTROLLER_URL || 'http://127.0.0.1:3000',
  controllerToken: process.env.CONTROLLER_TOKEN || process.env.TOKEN || '',

  // Webhook tidak dikirim langsung oleh device; device melaporkan event ke
  // controller dan controller yang menangani retry + signature + audit.
  webhook1: process.env.WEBHOOK1 || null,
  webhook2: process.env.WEBHOOK2 || null,

  logLevel: process.env.LOG_LEVEL || 'warn',
};

if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
  // eslint-disable-next-line no-console
  console.error(`[wa-device] PORT tidak valid: ${process.env.PORT}`);
  process.exit(1);
}

module.exports = config;
