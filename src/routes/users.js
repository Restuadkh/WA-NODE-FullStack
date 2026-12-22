'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { db, NOW_SQL } = require('../db');
const { requireAuthOrToken, requireAdmin } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { newId } = require('../utils/crypto');
const { logAudit } = require('../services/logs/logger');

const router = express.Router();

function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    status: row.status,
    quotaBalance: row.quota_balance !== undefined ? Number(row.quota_balance || 0) : undefined,
    quotaDaily: row.quota_daily !== undefined ? Number(row.quota_daily || 0) : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

router.get(
  '/',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const rows = await db.prepare('SELECT * FROM users ORDER BY created_at ASC').all();
    res.json({ items: rows.map(sanitizeUser), total: rows.length });
  })
);

router.get(
  '/shareable',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    // Untuk sharing device: hanya user aktif selain user yang sedang login.
    const rows = await db
      .prepare(
        `SELECT id, name, email, role, status
         FROM users
         WHERE status = 'active' AND id != ?
         ORDER BY name ASC`
      )
      .all(req.user.id);
    res.json({
      items: rows.map((r) => ({ id: r.id, name: r.name, email: r.email, role: r.role })),
      total: rows.length,
    });
  })
);

router.post(
  '/',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    const email = String(body.email || '').toLowerCase().trim();
    const role = body.role === 'admin' ? 'admin' : 'member';
    const password = String(body.password || '');

    if (!name || !email || password.length < 6) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Nama, email, dan password (min 6 karakter) wajib diisi.');
    }

    const exists = await db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (exists) throw new ApiError(409, 'EMAIL_CONFLICT', 'Email sudah dipakai user lain.');

    const id = newId('u');
    const hash = bcrypt.hashSync(password, 10);
    await db.prepare('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)').run(
      id,
      name,
      email,
      hash,
      role
    );

    await logAudit({
      userId: req.user.id,
      action: 'user.create',
      detail: { newUserId: id, name, email, role },
      ip: req.ip,
    });

    res.status(201).json({
      item: sanitizeUser(await db.prepare('SELECT * FROM users WHERE id = ?').get(id)),
    });
  })
);

router.patch(
  '/:id',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!row) throw new ApiError(404, 'USER_NOT_FOUND', 'User tidak ditemukan.');

    const body = req.body || {};
    const name = body.name !== undefined ? String(body.name).trim() : row.name;
    const email = body.email !== undefined ? String(body.email).toLowerCase().trim() : row.email;
    const role = body.role !== undefined ? (body.role === 'admin' ? 'admin' : 'member') : row.role;
    const allowedStatus = ['active', 'inactive', 'pending'];
    const status =
      body.status !== undefined && allowedStatus.includes(body.status) ? body.status : row.status;
    const password = body.password !== undefined && body.password ? String(body.password) : null;

    if (!name || !email) throw new ApiError(400, 'INVALID_PAYLOAD', 'Nama dan email wajib diisi.');
    if (password && password.length < 6) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Password minimal 6 karakter.');
    }
    if (email !== row.email) {
      const exists = await db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, row.id);
      if (exists) throw new ApiError(409, 'EMAIL_CONFLICT', 'Email sudah dipakai user lain.');
    }

    await db
      .prepare(
        `UPDATE users
         SET name = ?, email = ?, role = ?, status = ?,
             password_hash = CASE WHEN ? THEN ? ELSE password_hash END,
             updated_at = ${NOW_SQL}
         WHERE id = ?`
      )
      .run(name, email, role, status, password ? 1 : 0, password ? bcrypt.hashSync(password, 10) : '', row.id);

    await logAudit({
      userId: req.user.id,
      action: 'user.update',
      detail: { targetUserId: row.id, name, email, role, status, passwordChanged: Boolean(password) },
      ip: req.ip,
    });

    res.json({
      item: sanitizeUser(await db.prepare('SELECT * FROM users WHERE id = ?').get(row.id)),
    });
  })
);

/** Setujui pendaftaran user -> status active. */
router.post(
  '/:id/approve',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!row) throw new ApiError(404, 'USER_NOT_FOUND', 'User tidak ditemukan.');

    await db.prepare(`UPDATE users SET status = 'active', updated_at = ${NOW_SQL} WHERE id = ?`).run(row.id);
    await logAudit({
      userId: req.user.id,
      action: 'user.approve',
      detail: { targetUserId: row.id, email: row.email },
      ip: req.ip,
    });
    res.json({ item: sanitizeUser(await db.prepare('SELECT * FROM users WHERE id = ?').get(row.id)) });
  })
);

/** Tolak pendaftaran user -> status inactive. */
router.post(
  '/:id/reject',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!row) throw new ApiError(404, 'USER_NOT_FOUND', 'User tidak ditemukan.');

    await db.prepare(`UPDATE users SET status = 'inactive', updated_at = ${NOW_SQL} WHERE id = ?`).run(row.id);
    await logAudit({
      userId: req.user.id,
      action: 'user.reject',
      detail: { targetUserId: row.id, email: row.email },
      ip: req.ip,
    });
    res.json({ item: sanitizeUser(await db.prepare('SELECT * FROM users WHERE id = ?').get(row.id)) });
  })
);

module.exports = router;
