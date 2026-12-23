'use strict';

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs/promises');
const { db } = require('../db');
const { requireAuthOrToken, requireAdmin } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { logAudit } = require('../services/logs/logger');
const topupService = require('../services/quota/topupService');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

/** Konfigurasi paket + QRIS (untuk UI member). */
router.get(
  '/config',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    res.json({ item: await topupService.getConfig() });
  })
);

/** Gambar QRIS statis (hanya untuk user yang login). */
router.get(
  '/qris-image',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    const p = process.env.QRIS_IMAGE_PATH;
    if (!p) throw new ApiError(404, 'QRIS_NOT_SET', 'QRIS belum dikonfigurasi admin.');
    try {
      await fs.access(p);
    } catch {
      throw new ApiError(404, 'QRIS_NOT_FOUND', 'File QRIS tidak ditemukan di server.');
    }
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(path.resolve(p));
  })
);

/** Ringkasan: paket tersedia + daftar topup user yang sedang login. */
router.get(
  '/me',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    const items = await db
      .prepare('SELECT * FROM quota_topups WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50')
      .all(req.user.id);
    res.json({ items, config: await topupService.getConfig() });
  })
);

/** Buat permintaan top-up (pilih paket). */
router.post(
  '/',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const item = await topupService.createRequest(req.user.id, body.packageQuota ?? body.quota, body.note);
    res.status(201).json({ item });
  })
);

/** Upload screenshot bukti bayar (multipart form-data, field `proof`). */
router.post(
  '/:id/proof',
  requireAuthOrToken,
  upload.single('proof'),
  asyncHandler(async (req, res) => {
    const item = await topupService.uploadProof(req.user.id, req.params.id, req.file);
    res.json({ item });
  })
);

/** Member membatalkan top-up miliknya sendiri (belum diproses admin). */
router.post(
  '/:id/cancel',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    const item = await topupService.cancel(req.user.id, req.params.id);
    res.json({ item });
  })
);

// ---- Admin ----

/** Lihat screenshot bukti bayar (admin). */
router.get(
  '/:id/proof-image',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const row = await topupService.getById(req.params.id);
    if (!row || !row.proof_path) throw new ApiError(404, 'NOT_FOUND', 'Bukti tidak ditemukan.');
    try {
      await fs.access(row.proof_path);
    } catch {
      throw new ApiError(404, 'NOT_FOUND', 'File bukti tidak ada di server.');
    }
    res.setHeader('Content-Type', row.proof_mime || 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.sendFile(path.resolve(row.proof_path));
  })
);

/** Daftar semua permintaan top-up (opsional filter ?status=). */
router.get(
  '/',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const status = String(req.query.status || '').trim();
    const items = status
      ? await db.prepare('SELECT * FROM quota_topups WHERE status = ? ORDER BY created_at DESC LIMIT 200').all(status)
      : await db.prepare('SELECT * FROM quota_topups ORDER BY created_at DESC LIMIT 200').all();
    res.json({ items });
  })
);

/** Setujui top-up -> kuota user bertambah. */
router.post(
  '/:id/approve',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const item = await topupService.approve(req.params.id, req.user.id, (req.body || {}).note);
    await logAudit({
      userId: req.user.id,
      action: 'topup.approve',
      detail: { topupId: req.params.id, userId: item.user_id, quota: item.package_quota },
      ip: req.ip,
    });
    res.json({ item });
  })
);

/** Tolak top-up. */
router.post(
  '/:id/reject',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const item = await topupService.reject(req.params.id, req.user.id, (req.body || {}).note);
    await logAudit({
      userId: req.user.id,
      action: 'topup.reject',
      detail: { topupId: req.params.id, userId: item.user_id },
      ip: req.ip,
    });
    res.json({ item });
  })
);

module.exports = router;
