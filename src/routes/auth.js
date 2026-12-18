'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { loginLimiter } = require('../middleware/security');
const { ApiError, asyncHandler } = require('../utils/errors');
const { newId } = require('../utils/crypto');
const { logAudit } = require('../services/logs/logger');

const router = express.Router();

router.post(
  '/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Email dan password wajib diisi.');
    }
    const user = await db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).toLowerCase().trim());
    if (!user || !bcrypt.compareSync(String(password), user.password_hash)) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Email atau password salah.');
    }
    if (user.status === 'pending') {
      throw new ApiError(403, 'PENDING_APPROVAL', 'Akun menunggu persetujuan admin.');
    }
    if (user.status !== 'active') {
      throw new ApiError(403, 'FORBIDDEN', 'Akun tidak aktif. Hubungi admin.');
    }
    const token = jwt.sign({ sub: user.id, role: user.role }, process.env.APP_SECRET, { // untuk JWT stateless, simpan user id dan role di payload
      expiresIn: process.env.SESSION_TTL || '12h',
    });
    res.json({
      token,
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
    });
  })
);

router.post(
  '/register',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    const email = String(body.email || '').toLowerCase().trim();
    const password = String(body.password || '');

    if (!name || !email || password.length < 6) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Nama, email, dan password (min 6 karakter) wajib diisi.');
    }

    const exists = await db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (exists) throw new ApiError(409, 'EMAIL_CONFLICT', 'Email sudah terdaftar.');

    const id = newId('u');
    const hash = bcrypt.hashSync(password, 10);
    // Self-registration selalu member + pending. Admin yang menyetujui & mengubah role.
    await db
      .prepare(
        "INSERT INTO users (id, name, email, password_hash, role, status) VALUES (?, ?, ?, ?, 'member', 'pending')"
      )
      .run(id, name, email, hash);

    await logAudit({
      userId: null,
      action: 'user.register',
      detail: { newUserId: id, email },
      ip: req.ip,
    });

    res.status(201).json({
      ok: true,
      message: 'Pendaftaran berhasil. Akun menunggu persetujuan admin sebelum bisa login.',
    });
  })
);

router.post('/logout', requireAuth, (req, res) => {
  // MVP: JWT stateless. Kalau pakai session table, hapus row di sini.
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
