'use strict';

const express = require('express');
const { db, NOW_SQL } = require('../db');
const { requireAuth, canAccessDevice, DEVICE_SCOPE_ALL } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { randomToken, sha256, encrypt, decrypt } = require('../utils/crypto');
const { logAudit } = require('../services/logs/logger');

const router = express.Router();

const ALLOWED_SCOPES = [
  'messages:send',
  'messages:read',
  'devices:read',
  'devices:control',
  'logs:read',
  'webhook:test',
];

// Kolom yang aman dikirim ke frontend. token_hash dan token_encrypted tidak
// pernah ikut di daftar; raw token hanya lewat endpoint /reveal.
const PUBLIC_COLUMNS = `
  id, user_id, name, token_hint, scopes, device_scope,
  expires_at, last_used_at, revoked_at, created_at,
  CASE WHEN token_encrypted IS NOT NULL AND token_encrypted <> '' THEN 1 ELSE 0 END AS has_key
`;

function publicToken(row) {
  if (!row) return row;
  const out = { ...row, has_key: Boolean(Number(row.has_key)) };
  return out;
}

function canManageToken(row, user) {
  return user.role === 'admin' || row.user_id === user.id;
}

router.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const onlyOwn = req.user.role !== 'admin';
    // `owner_name` lewat subquery supaya kolom PUBLIC_COLUMNS tidak ambigu saat JOIN.
    const withOwner = `SELECT ${PUBLIC_COLUMNS},
      (SELECT u.name FROM users u WHERE u.id = api_tokens.user_id) AS owner_name
      FROM api_tokens`;
    const rows = onlyOwn
      ? await db
          .prepare(`${withOwner} WHERE user_id = ? ORDER BY created_at DESC`)
          .all(req.user.id)
      : await db.prepare(`${withOwner} ORDER BY created_at DESC`).all();
    res.json({ items: rows.map(publicToken), total: rows.length });
  })
);

router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    const scopes = Array.isArray(body.scopes) ? body.scopes : [];
    const rawDeviceScope = body.deviceScope === undefined ? null : body.deviceScope;
    const expiresInDays = body.expiresInDays || 90;
    const isAdmin = req.user.role === 'admin';

    // Admin boleh membuat token atas nama user lain; user biasa hanya miliknya.
    const ownerUserId = isAdmin && body.ownerUserId ? String(body.ownerUserId) : req.user.id;

    if (!name) throw new ApiError(400, 'INVALID_PAYLOAD', 'Nama token wajib diisi.');
    if (!scopes.length) throw new ApiError(400, 'INVALID_SCOPE', 'Pilih minimal satu scope.');
    const invalid = scopes.filter((s) => !ALLOWED_SCOPES.includes(s));
    if (invalid.length) throw new ApiError(400, 'INVALID_SCOPE', `Scope tidak dikenal: ${invalid.join(', ')}`);

    if (ownerUserId !== req.user.id) {
      const owner = await db.prepare('SELECT id, role, status FROM users WHERE id = ?').get(ownerUserId);
      if (!owner) throw new ApiError(400, 'INVALID_OWNER', 'User pemilik token tidak ditemukan.');
      if (owner.status !== 'active') {
        throw new ApiError(400, 'INVALID_OWNER', 'User pemilik token tidak aktif.');
      }
    }

    // deviceScope: null/'all'/'' = semua device milik owner, selain itu harus ID
    // device yang valid dan bisa diakses owner token.
    let deviceScope = null;
    if (rawDeviceScope !== null && rawDeviceScope !== undefined) {
      const value = String(rawDeviceScope).trim();
      if (value && value !== DEVICE_SCOPE_ALL) {
        const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(value);
        if (!device) throw new ApiError(400, 'INVALID_DEVICE_SCOPE', 'Device untuk deviceScope tidak ditemukan.');
        const owner = await db.prepare('SELECT id, role, status FROM users WHERE id = ?').get(ownerUserId);
        if (!canAccessDevice(device, owner)) {
          throw new ApiError(400, 'INVALID_DEVICE_SCOPE', 'Device tidak bisa diakses oleh owner token.');
        }
        deviceScope = device.id;
      }
    }

    const raw = randomToken();
    const expiresAt = expiresInDays
      ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString()
      : null;
    const id = `tok_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const hint = `${raw.slice(0, 8)}••••${raw.slice(-4)}`;

    await db.prepare(
      `INSERT INTO api_tokens
       (id, user_id, name, token_hint, token_hash, token_encrypted, scopes, device_scope, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      ownerUserId,
      name,
      hint,
      sha256(raw),
      encrypt(raw, process.env.APP_SECRET),
      JSON.stringify(scopes),
      deviceScope,
      expiresAt
    );

    await logAudit({
      userId: req.user.id,
      action: 'api_token.create',
      detail: { tokenId: id, name, ownerUserId, scopes, deviceScope },
      ip: req.ip,
    });

    const item = await db
      .prepare(`SELECT ${PUBLIC_COLUMNS} FROM api_tokens WHERE id = ?`)
      .get(id);

    res.status(201).json({
      item: publicToken(item),
      rawToken: raw,
      note: 'Token bisa dilihat lagi dari daftar token selama belum di-revoke.',
    });
  })
);

// Tampilkan raw token yang sudah ada (didekripsi dengan APP_SECRET).
// Hanya pemilik token atau admin yang boleh.
router.get(
  '/:id/reveal',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = await db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(req.params.id);
    if (!row) throw new ApiError(404, 'TOKEN_NOT_FOUND', 'Token tidak ditemukan.');
    if (!canManageToken(row, req.user)) {
      throw new ApiError(403, 'FORBIDDEN', 'Tidak boleh melihat token milik user lain.');
    }
    if (row.revoked_at) {
      throw new ApiError(409, 'TOKEN_REVOKED', 'Token sudah di-revoke dan tidak bisa ditampilkan.');
    }
    if (!row.token_encrypted) {
      throw new ApiError(
        409,
        'TOKEN_NOT_RECOVERABLE',
        'Token lama ini dibuat sebelum fitur tampilkan token ada, jadi key aslinya tidak bisa dipulihkan. Revoke lalu buat token baru.'
      );
    }

    let raw;
    try {
      raw = decrypt(row.token_encrypted, process.env.APP_SECRET);
    } catch (e) {
      throw new ApiError(
        500,
        'TOKEN_DECRYPT_FAILED',
        'Gagal mendekripsi token. APP_SECRET kemungkinan berubah sejak token dibuat.'
      );
    }
    if (sha256(raw) !== row.token_hash) {
      throw new ApiError(
        500,
        'TOKEN_DECRYPT_FAILED',
        'Token terdekripsi tidak cocok dengan hash tersimpan. Buat token baru.'
      );
    }

    res.set('Cache-Control', 'no-store');
    res.json({ id: row.id, token: raw });
  })
);

router.delete(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = await db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(req.params.id);
    if (!row) throw new ApiError(404, 'TOKEN_NOT_FOUND', 'Token tidak ditemukan.');
    if (!canManageToken(row, req.user)) {
      throw new ApiError(403, 'FORBIDDEN', 'Tidak boleh revoke token milik user lain.');
    }
    await db.prepare(`UPDATE api_tokens SET revoked_at = ${NOW_SQL} WHERE id = ?`).run(row.id);
    res.json({ ok: true });
  })
);

module.exports = router;
