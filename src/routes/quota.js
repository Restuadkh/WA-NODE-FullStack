'use strict';

const express = require('express');
const { db, NOW_SQL } = require('../db');
const { requireAuthOrToken, requireAdmin } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { newId } = require('../utils/crypto');
const { logAudit } = require('../services/logs/logger');
const quotaService = require('../services/quota/quotaService');

const router = express.Router();

/** Ringkasan kuota user yang sedang login. */
router.get(
  '/me',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    const summary = await quotaService.getSummary(req.user.id);
    res.json({ item: summary });
  })
);

/** Riwayat ledger kuota user yang sedang login. */
router.get(
  '/me/history',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const items = await quotaService.listLedger(req.user.id, limit);
    res.json({ items });
  })
);

/** Daftar kuota semua user (admin). */
router.get(
  '/',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    await quotaService.ensureQuotaSchema();
    const rows = await db
      .prepare('SELECT id, name, email, role, status, quota_balance, quota_daily FROM users ORDER BY name ASC')
      .all();
    res.json({ items: rows });
  })
);

/** Top-up kuota user (admin). */
router.post(
  '/:userId/grant',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const userId = String(req.params.userId || '');
    const amount = Math.round(Number((req.body || {}).amount) || 0);
    const note = (req.body || {}).note ? String((req.body || {}).note).slice(0, 255) : null;
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'amount harus angka lebih besar dari 0.');
    }
    const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'User tidak ditemukan.');
    const balance = await quotaService.addQuota(userId, amount, 'admin_grant', null, note);
    await logAudit({
      userId: req.user.id,
      action: 'quota.grant',
      detail: { targetUserId: userId, amount, note },
      ip: req.ip,
    });
    res.json({ balance });
  })
);

/** Koreksi (kurangi) kuota user (admin). */
router.post(
  '/:userId/deduct',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const userId = String(req.params.userId || '');
    const amount = Math.round(Number((req.body || {}).amount) || 0);
    const note = (req.body || {}).note ? String((req.body || {}).note).slice(0, 255) : null;
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'amount harus angka lebih besar dari 0.');
    }
    const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'User tidak ditemukan.');
    const balance = await quotaService.deductQuota(userId, amount, 'admin_deduct', null, note);
    await logAudit({
      userId: req.user.id,
      action: 'quota.deduct',
      detail: { targetUserId: userId, amount, note },
      ip: req.ip,
    });
    res.json({ balance });
  })
);

/** Set kuota harian user (admin). 0 = tanpa reset harian (model top-up). */
router.post(
  '/:userId/daily',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const userId = String(req.params.userId || '');
    const daily = Math.round(Number((req.body || {}).daily) || 0);
    if (!Number.isFinite(daily) || daily < 0 || daily > 100000) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'daily harus angka 0-100000.');
    }
    const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'User tidak ditemukan.');
    await db.prepare(`UPDATE users SET quota_daily = ?, updated_at = ${NOW_SQL} WHERE id = ?`).run(daily, userId);
    await logAudit({
      userId: req.user.id,
      action: 'quota.set_daily',
      detail: { targetUserId: userId, daily },
      ip: req.ip,
    });
    res.json({ daily });
  })
);

/** Riwayat ledger user tertentu (admin). */
router.get(
  '/:userId/history',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const items = await quotaService.listLedger(req.params.userId, limit);
    res.json({ items });
  })
);

module.exports = router;
