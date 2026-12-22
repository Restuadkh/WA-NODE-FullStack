'use strict';

const express = require('express');
const { db, NOW_SQL } = require('../db');
const { requireAuth, requireAuthOrToken, requireScope, deviceGuard, apiTokenDeviceScope, canAccessDevice, effectiveRole } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { encrypt, decrypt, randomToken } = require('../utils/crypto');
const deviceProcess = require('../services/pm2/deviceProcess');
const { logAudit, logEvent } = require('../services/logs/logger');

const router = express.Router();

async function listDevices(req) {
  const scope = apiTokenDeviceScope(req.apiToken);
  if (scope) {
    // Token berbatas device: hanya boleh melihat device itu (kalau user punya akses).
    const scoped = await db.prepare('SELECT * FROM devices WHERE id = ?').all(scope);
    return scoped.filter((d) => canAccessDevice(d, req.user, req.apiToken));
  }
  if (effectiveRole(req.user, req.apiToken) === 'admin') {
    return db.prepare('SELECT * FROM devices ORDER BY created_at DESC').all();
  }
  return db
    .prepare(
      `SELECT * FROM devices
       WHERE owner_user_id = ? OR shared_with_user_id = ?
       ORDER BY created_at DESC`
    )
    .all(req.user.id, req.user.id);
}

function findDevice(id) {
  return db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
}

/**
 * Bentuk device untuk response API: ciphertext token tidak pernah dikirim.
 * Token asli (hasil decrypt) hanya diberikan ke admin/owner supaya form Edit
 * bisa menampilkan token tersimpan tanpa perlu input ulang. User shared tidak
 * menerima token sama sekali.
 */
function presentDevice(device, req) {
  if (!device) return device;
  const { token_encrypted, ...rest } = device;
  // API token integrasi tidak pernah menerima token device, walaupun owner-nya
  // punya hak melihat lewat sesi login.
  const canSeeToken =
    !req?.apiToken &&
    req?.user &&
    (effectiveRole(req.user, req.apiToken) === 'admin' || device.owner_user_id === req.user.id);
  if (canSeeToken) {
    try {
      rest.token = token_encrypted ? decrypt(token_encrypted, process.env.APP_SECRET) : '';
    } catch (e) {
      rest.token = '';
      rest.token_error = 'TOKEN_DECRYPT_FAILED';
    }
  }
  return rest;
}

async function assertUnique({ name, port, pmName, id }) {
  const nameDup = await db
    .prepare('SELECT id FROM devices WHERE lower(name) = lower(?) AND id != ?')
    .get(name, id || '');
  if (nameDup) throw new ApiError(409, 'NAME_CONFLICT', 'Nama device sudah dipakai.');
  const portDup = await db
    .prepare('SELECT id FROM devices WHERE port = ? AND id != ?')
    .get(port, id || '');
  if (portDup) throw new ApiError(409, 'PORT_CONFLICT', 'Port sudah dipakai device lain.');
  const pmDup = await db
    .prepare('SELECT id FROM devices WHERE pm_name = ? AND id != ?')
    .get(pmName, id || '');
  if (pmDup) throw new ApiError(409, 'PM_NAME_CONFLICT', 'Nama proses PM2 sudah dipakai.');
}

router.get(
  '/',
  requireAuthOrToken,
  requireScope('devices:read'),
  asyncHandler(async (req, res) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));
    const devices = await listDevices(req);
    const total = devices.length;
    const items = devices
      .slice((page - 1) * limit, page * limit)
      .map((d) => presentDevice(d, req));
    res.json({ items, total, page, limit });
  })
);

router.get(
  '/:id',
  requireAuthOrToken,
  requireScope('devices:read'),
  deviceGuard((req) => findDevice(req.params.id)),
  (req, res) => {
    res.json({ item: presentDevice(req.device, req) });
  }
);

router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    const number = String(body.number || '').trim();
    // Token device opsional saat create: kalau kosong dibuat otomatis dan
    // disimpan terenkripsi, jadi user tidak perlu mengetik token sendiri.
    const token = String(body.token || '').trim() || randomToken();
    const port = Number(body.port);
    const webhook1 = body.webhook1 || null;
    const webhook2 = body.webhook2 || null;
    const autoStart = body.autoStart ? 1 : 0;
    const sharedWithUserId = body.sharedWithUserId || null;
    const ownerUserId = req.user.role === 'admin' && body.ownerUserId ? body.ownerUserId : req.user.id;

    if (!name || !number || !Number.isInteger(port)) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'name, number, dan port wajib valid.');
    }
    if (port < 1024 || port > 65535) {
      throw new ApiError(400, 'INVALID_PORT', 'Port harus 1024-65535.');
    }
    const pmName = body.pmName ? String(body.pmName).trim() : `wa-${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
    await assertUnique({ name, port, pmName });

    if (sharedWithUserId) {
      if (sharedWithUserId === ownerUserId) {
        throw new ApiError(400, 'INVALID_SHARE', 'Shared user tidak boleh sama dengan owner.');
      }
      const user = await db.prepare('SELECT id FROM users WHERE id = ?').get(sharedWithUserId);
      if (!user) throw new ApiError(400, 'INVALID_SHARE', 'Shared user tidak ditemukan.');
    }

    const id = `d_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    await db
      .prepare(
        `INSERT INTO devices
         (id, name, pm_name, number, token_encrypted, port, webhook1, wbtoken1, webhook2, wbtoken2, auto_start, owner_user_id, shared_with_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        name,
        pmName,
        number,
        encrypt(token, process.env.APP_SECRET),
        port,
        webhook1,
        body.wbtoken1 || null,
        webhook2,
        body.wbtoken2 || null,
        autoStart,
        ownerUserId,
        sharedWithUserId
      );

    const created = await findDevice(id);
    await logAudit({
      userId: req.user.id,
      deviceId: id,
      action: 'device.create',
      detail: { name: created.name, pmName: created.pm_name, port: created.port, ownerUserId: created.owner_user_id, sharedWithUserId: created.shared_with_user_id },
      ip: req.ip,
    });
    await logEvent({
      deviceId: id,
      source: 'controller',
      category: 'audit',
      message: `Device ${created.name} dibuat oleh ${req.user.name || req.user.id}`,
      detail: { action: 'device.create', userId: req.user.id },
    });

    res.status(201).json({ item: presentDevice(created, req) });
  })
);

router.patch(
  '/:id',
  requireAuth,
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    const device = req.device;
    if (req.user.role !== 'admin' && device.owner_user_id !== req.user.id) {
      throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Hanya owner yang boleh edit device.');
    }
    const body = req.body || {};
    const name = body.name ? String(body.name).trim() : device.name;
    const port = body.port ? Number(body.port) : device.port;
    const pmName = body.pmName ? String(body.pmName).trim() : device.pm_name;
    const number = body.number ? String(body.number).trim() : device.number;
    const token = body.token ? String(body.token).trim() : null;
    const sharedWithUserId = body.sharedWithUserId !== undefined ? body.sharedWithUserId : device.shared_with_user_id;

    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new ApiError(400, 'INVALID_PORT', 'Port harus 1024-65535.');
    }
    await assertUnique({ name, port, pmName, id: device.id });
    if (sharedWithUserId) {
      if (sharedWithUserId === device.owner_user_id) {
        throw new ApiError(400, 'INVALID_SHARE', 'Shared user tidak boleh sama dengan owner.');
      }
      const user = await db.prepare('SELECT id FROM users WHERE id = ?').get(sharedWithUserId);
      if (!user) throw new ApiError(400, 'INVALID_SHARE', 'Shared user tidak ditemukan.');
    }

    await db
      .prepare(
        `UPDATE devices SET
          name = ?, pm_name = ?, number = ?, port = ?,
          token_encrypted = CASE WHEN ? THEN ? ELSE token_encrypted END,
          webhook1 = ?, wbtoken1 = ?, webhook2 = ?, wbtoken2 = ?,
          auto_start = ?, shared_with_user_id = ?,
          updated_at = ${NOW_SQL}
         WHERE id = ?`
      )
      .run(
        name,
        pmName,
        number,
        port,
        token ? 1 : 0,
        token ? encrypt(token, process.env.APP_SECRET) : '',
        body.webhook1 !== undefined ? body.webhook1 : device.webhook1,
        body.wbtoken1 !== undefined ? body.wbtoken1 : device.wbtoken1,
        body.webhook2 !== undefined ? body.webhook2 : device.webhook2,
        body.wbtoken2 !== undefined ? body.wbtoken2 : device.wbtoken2,
        body.autoStart !== undefined ? (body.autoStart ? 1 : 0) : device.auto_start,
        sharedWithUserId,
        device.id
      );

    const updated = await findDevice(device.id);
    await logAudit({
      userId: req.user.id,
      deviceId: device.id,
      action: 'device.update',
      detail: { name: updated.name, pmName: updated.pm_name, port: updated.port, sharedWithUserId: updated.shared_with_user_id },
      ip: req.ip,
    });
    await logEvent({
      deviceId: device.id,
      source: 'controller',
      category: 'audit',
      message: `Device ${updated.name} diubah oleh ${req.user.name || req.user.id}`,
      detail: { action: 'device.update', userId: req.user.id },
    });

    res.json({ item: presentDevice(updated, req) });
  })
);

router.delete(
  '/:id',
  requireAuth,
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    const device = req.device;
    if (req.user.role !== 'admin' && device.owner_user_id !== req.user.id) {
      throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Hanya owner yang boleh hapus device.');
    }
    await deviceProcess.removeDevice(device);
    // Hapus data turunan dulu supaya tidak melanggar foreign key.
    await db
      .prepare(
        'DELETE FROM blast_recipients WHERE campaign_id IN (SELECT id FROM blast_campaigns WHERE device_id = ?)'
      )
      .run(device.id);
    await db.prepare('DELETE FROM blast_campaigns WHERE device_id = ?').run(device.id);
    await db.prepare('DELETE FROM message_jobs WHERE device_id = ?').run(device.id);
    await db.prepare('DELETE FROM messages WHERE device_id = ?').run(device.id);
    await db.prepare('DELETE FROM devices WHERE id = ?').run(device.id);
    await logAudit({
      userId: req.user.id,
      deviceId: device.id,
      action: 'device.delete',
      detail: { name: device.name, pmName: device.pm_name, port: device.port },
      ip: req.ip,
    });
    await logEvent({
      deviceId: null,
      source: 'controller',
      category: 'audit',
      message: `Device ${device.name} dihapus oleh ${req.user.name || req.user.id}`,
      detail: { action: 'device.delete', userId: req.user.id },
    });
    res.json({ ok: true });
  })
);

router.post(
  '/:id/start',
  requireAuthOrToken,
  requireScope('devices:control'),
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    const status = await deviceProcess.startDevice(req.device);
    await logAudit({
      userId: req.user.id,
      deviceId: req.device.id,
      action: 'device.start',
      detail: { name: req.device.name, status },
      ip: req.ip,
    });
    await logEvent({
      deviceId: req.device.id,
      source: 'pm2',
      category: 'audit',
      message: `Device ${req.device.name} di-start oleh ${req.user.name || req.user.id}`,
      detail: { action: 'device.start', userId: req.user.id },
    });
    res.json({ ok: true, status });
  })
);

router.post(
  '/:id/stop',
  requireAuthOrToken,
  requireScope('devices:control'),
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    const status = await deviceProcess.stopDevice(req.device);
    await logAudit({
      userId: req.user.id,
      deviceId: req.device.id,
      action: 'device.stop',
      detail: { name: req.device.name, status },
      ip: req.ip,
    });
    await logEvent({
      deviceId: req.device.id,
      source: 'pm2',
      category: 'audit',
      message: `Device ${req.device.name} di-stop oleh ${req.user.name || req.user.id}`,
      detail: { action: 'device.stop', userId: req.user.id },
    });
    res.json({ ok: true, status });
  })
);

router.post(
  '/:id/restart',
  requireAuthOrToken,
  requireScope('devices:control'),
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    const status = await deviceProcess.restartDevice(req.device);
    await logAudit({
      userId: req.user.id,
      deviceId: req.device.id,
      action: 'device.restart',
      detail: { name: req.device.name, status },
      ip: req.ip,
    });
    await logEvent({
      deviceId: req.device.id,
      source: 'pm2',
      category: 'audit',
      message: `Device ${req.device.name} di-restart oleh ${req.user.name || req.user.id}`,
      detail: { action: 'device.restart', userId: req.user.id },
    });
    res.json({ ok: true, status });
  })
);

router.get(
  '/:id/process',
  requireAuthOrToken,
  requireScope('devices:read'),
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    const status = await deviceProcess.statusDevice(req.device);
    res.json({ status });
  })
);

module.exports = router;
