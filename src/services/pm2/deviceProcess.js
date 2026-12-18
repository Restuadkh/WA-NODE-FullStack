'use strict';

const pm2 = require('pm2');
const fs = require('fs');
const path = require('path');
const { ApiError } = require('../../utils/errors');
const { decrypt } = require('../../utils/crypto');
const { ROOT, resolveFromController, STORAGE_ROOT } = require('../../config/paths');

const p = (fn) => (...args) =>
  new Promise((resolve, reject) => {
    fn(...args, (err, result) => (err ? reject(err) : resolve(result)));
  });

const pm2Connect = p(pm2.connect.bind(pm2));
const pm2List = p(pm2.list.bind(pm2));
const pm2Start = p(pm2.start.bind(pm2));
const pm2Stop = p(pm2.stop.bind(pm2));
const pm2Restart = p(pm2.restart.bind(pm2));
const pm2Delete = p(pm2.delete.bind(pm2));

async function connect() {
  await pm2Connect();
}

/**
 * Token WA disimpan terenkripsi. Kalau `APP_SECRET` berubah setelah device
 * dibuat, ciphertext lama tidak bisa dibaca lagi. Beri pesan yang jelas
 * supaya user tahu harus mengisi ulang token lewat Edit Device.
 */
function decryptDeviceToken(device) {
  if (!device.token_encrypted) return '';
  try {
    return decrypt(device.token_encrypted, process.env.APP_SECRET);
  } catch (e) {
    throw new ApiError(
      422,
      'TOKEN_DECRYPT_FAILED',
      'Token device tidak bisa dibaca (APP_SECRET berubah). Edit device lalu isi ulang token WA.'
    );
  }
}

async function describeByName(name) {
  const list = await pm2List();
  return list.find((p2) => p2.name === name) || null;
}

function normalize(proc) {
  if (!proc) return { status: 'stopped', pid: null, pmId: null, cpu: 0, ram: 0, uptime: null };
  const status = proc.pm2_env?.status || 'stopped';
  return {
    status,
    pid: proc.pid || null,
    pmId: proc.pm_id,
    cpu: proc.monit?.cpu ?? 0,
    ram: proc.monit?.memory ?? 0,
    uptime: proc.pm2_env?.pm_uptime ? Date.now() - proc.pm2_env.pm_uptime : null,
  };
}

async function startDevice(device) {
  await connect();
  const existing = await describeByName(device.pm_name);
  if (existing) {
    const norm = normalize(existing);
    if (norm.status === 'online') return norm;
    await pm2Restart(device.pm_name);
    return normalize(await describeByName(device.pm_name));
  }
  const env = {
    PORT: String(device.port),
    TOKEN: decryptDeviceToken(device),
    NAMADEVICE: device.name,
    NO_WA: device.number,
    DEVICE_ID: device.id,
    SESSION_DIR: path.join(STORAGE_ROOT, 'sessions', device.id),
    MEDIA_ROOT: path.join(STORAGE_ROOT, 'media'),
    CONTROLLER_URL: process.env.INTERNAL_BASE_URL || `http://127.0.0.1:${process.env.PORT || 3000}`,
    CONTROLLER_TOKEN: decryptDeviceToken(device),
    LOG_LEVEL: process.env.WA_LOG_LEVEL || 'warn',
    WEBHOOK1: device.webhook1 || '',
    WBTOKEN1: device.wbtoken1 || '',
    WEBHOOK2: device.webhook2 || '',
    WBTOKEN2: device.wbtoken2 || '',
  };

  // Proses WhatsApp ada di root backend (`src/device/server.js`) dan berbagi
  // node_modules dengan controller. WA_PROJECT_PATH / WA_SCRIPT_PATH tetap bisa
  // di-override lewat .env kalau perlu.
  const projectPath = process.env.WA_PROJECT_PATH
    ? resolveFromController(process.env.WA_PROJECT_PATH)
    : ROOT;
  const scriptPath = process.env.WA_SCRIPT_PATH || 'src/device/server.js';
  if (!projectPath || !fs.existsSync(projectPath)) {
    throw new ApiError(
      500,
      'WA_PROJECT_MISSING',
      `Project WhatsApp tidak ditemukan di "${projectPath}". ` +
        'Periksa WA_PROJECT_PATH di .env (default: root repo).'
    );
  }
  if (!fs.existsSync(path.join(projectPath, scriptPath))) {
    throw new ApiError(
      500,
      'WA_SCRIPT_MISSING',
      `Entry point proses WhatsApp tidak ditemukan: "${scriptPath}" di "${projectPath}". ` +
        'Periksa WA_SCRIPT_PATH di .env (default: src/device/server.js).'
    );
  }

  try {
    await pm2Start({
      name: device.pm_name,
      cwd: projectPath,
      script: scriptPath,
      env,
      autorestart: true,
      max_restarts: 5,
      min_uptime: '30s',
    });
  } catch (e) {
    throw new ApiError(500, 'PM2_START_FAILED', e.message || 'Gagal start proses PM2.');
  }
  return normalize(await describeByName(device.pm_name));
}

async function stopDevice(device) {
  await connect();
  const existing = await describeByName(device.pm_name);
  if (!existing) return normalize(null);
  await pm2Stop(device.pm_name);
  return normalize(await describeByName(device.pm_name));
}

async function restartDevice(device) {
  await connect();
  await pm2Restart(device.pm_name);
  return normalize(await describeByName(device.pm_name));
}

async function statusDevice(device) {
  await connect();
  return normalize(await describeByName(device.pm_name));
}

async function removeDevice(device) {
  await connect();
  const existing = await describeByName(device.pm_name);
  if (existing) await pm2Delete(device.pm_name);
}

/**
 * Restore semua device yang ditandai `auto_start` saat controller boot.
 * Error per device di-log dan tidak menghentikan restore device lain.
 */
async function restoreAutoStart() {
  // eslint-disable-next-line global-require
  const { db } = require('../../db');
  const devices = await db.prepare('SELECT * FROM devices WHERE auto_start = 1').all();
  const results = [];
  for (const device of devices) {
    try {
      const status = await startDevice(device);
      results.push({ id: device.id, name: device.name, ok: true, status });
    } catch (e) {
      results.push({ id: device.id, name: device.name, ok: false, error: e.message });
    }
  }
  return results;
}

module.exports = {
  startDevice,
  stopDevice,
  restartDevice,
  statusDevice,
  removeDevice,
  connect,
  normalize,
  decryptDeviceToken,
  restoreAutoStart,
};
