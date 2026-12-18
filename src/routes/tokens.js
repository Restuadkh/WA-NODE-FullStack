'use strict';

const express = require('express');
const { db, NOW_SQL } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { randomToken, sha256 } = require('../utils/crypto');

const router = express.Router();

const ALLOWED_SCOPES = [
  'messages:send',
  'messages:read',
  'devices:read',
  'devices:control',
  'logs:read',
  'webhook:test',
];

router.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const onlyOwn = req.user.role !== 'admin';
    const rows = onlyOwn
      ? await db.prepare('SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id)
      : await db.prepare('SELECT * FROM api_tokens ORDER BY created_at DESC').all();
    res.json({ items: rows, total: rows.length });
  })
);

router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    const scopes = Array.isArray(body.scopes) ? body.scopes : [];
    const deviceScope = body.deviceScope || null;
    const expiresInDays = body.expiresInDays || 90;

    if (!name) throw new ApiError(400, 'INVALID_PAYLOAD', 'Nama token wajib diisi.');
    if (!scopes.length) throw new ApiError(400, 'INVALID_SCOPE', 'Pilih minimal satu scope.');
    const invalid = scopes.filter((s) => !ALLOWED_SCOPES.includes(s));
    if (invalid.length) throw new ApiError(400, 'INVALID_SCOPE', `Scope tidak dikenal: ${invalid.join(', ')}`);

    const raw = randomToken();
    const expiresAt = expiresInDays
      ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString()
      : null;
    const id = `tok_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const hint = `${raw.slice(0, 8)}••••${raw.slice(-4)}`;

    await db.prepare(
      `INSERT INTO api_tokens
       (id, user_id, name, token_hint, token_hash, scopes, device_scope, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, req.user.id, name, hint, sha256(raw), JSON.stringify(scopes), deviceScope, expiresAt);

    res.status(201).json({
      item: await db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id),
      rawToken: raw,
      note: 'Token hanya ditampilkan sekali. Simpan di backend pihak ke-3.',
    });
  })
);

router.delete(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = await db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(req.params.id);
    if (!row) throw new ApiError(404, 'TOKEN_NOT_FOUND', 'Token tidak ditemukan.');
    if (req.user.role !== 'admin' && row.user_id !== req.user.id) {
      throw new ApiError(403, 'FORBIDDEN', 'Tidak boleh revoke token milik user lain.');
    }
    await db.prepare(`UPDATE api_tokens SET revoked_at = ${NOW_SQL} WHERE id = ?`).run(row.id);
    res.json({ ok: true });
  })
);

module.exports = router;
