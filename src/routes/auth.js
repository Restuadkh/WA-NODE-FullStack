'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { db, NOW_SQL } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { loginLimiter } = require('../middleware/security');
const { ApiError, asyncHandler } = require('../utils/errors');
const { newId } = require('../utils/crypto');
const { logAudit } = require('../services/logs/logger');

const router = express.Router();

function signUser(user) {
  return jwt.sign({ sub: user.id, role: user.role }, process.env.APP_SECRET, {
    expiresIn: process.env.SESSION_TTL || '12h',
  });
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

function googleConfig() {
  const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const redirectUri = String(
    process.env.GOOGLE_REDIRECT_URI || 'http://localhost:5173'
  ).trim();
  const frontendUrl = String(process.env.FRONTEND_URL || 'http://localhost:5173').trim();
  const autoApprove = String(process.env.GOOGLE_AUTO_APPROVE ?? '1') !== '0';
  return {
    enabled: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    redirectUri,
    frontendUrl,
    autoApprove,
  };
}

function buildGoogleAuthUrl(cfg, state) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'select_account');
  if (state) url.searchParams.set('state', state);
  return url.toString();
}

function makeState(payload = {}) {
  const data = { ...payload, ts: Date.now(), nonce: newId('gs') };
  return Buffer.from(JSON.stringify(data)).toString('base64url');
}

function readState(state) {
  try {
    const raw = Buffer.from(String(state || ''), 'base64url').toString('utf8');
    const data = JSON.parse(raw);
    // kedaluwarsa 10 menit
    if (!data?.ts || Date.now() - Number(data.ts) > 10 * 60 * 1000) return null;
    return data;
  } catch {
    return null;
  }
}

async function exchangeGoogleCode(cfg, code, redirectUri) {
  const body = new URLSearchParams({
    code: String(code),
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: redirectUri || cfg.redirectUri,
    grant_type: 'authorization_code',
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error_description || data?.error || `Google token exchange gagal (${res.status})`;
    throw new ApiError(400, 'GOOGLE_OAUTH_FAILED', msg);
  }
  return data;
}

async function fetchGoogleProfile(accessToken) {
  const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(400, 'GOOGLE_PROFILE_FAILED', 'Gagal mengambil profil Google.');
  }
  return data;
}

router.post(
  '/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Email dan password wajib diisi.');
    }
    const user = await db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).toLowerCase().trim());
    if (!user || !user.password_hash || !bcrypt.compareSync(String(password), user.password_hash)) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Email atau password salah.');
    }
    if (user.status === 'pending') {
      throw new ApiError(403, 'PENDING_APPROVAL', 'Akun menunggu persetujuan admin.');
    }
    if (user.status !== 'active') {
      throw new ApiError(403, 'FORBIDDEN', 'Akun tidak aktif. Hubungi admin.');
    }
    const token = signUser(user);
    res.json({
      token,
      user: publicUser(user),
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

/**
 * Google OAuth: info konfigurasi + URL direct untuk login.
 * Tempel GOOGLE_REDIRECT_URI ini di Google Auth Platform (Authorized redirect URI).
 */
router.get(
  '/google/url',
  asyncHandler(async (req, res) => {
    const cfg = googleConfig();
    if (!cfg.enabled) {
      throw new ApiError(400, 'GOOGLE_NOT_CONFIGURED', 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET belum diisi di .env.');
    }
    const state = makeState({ returnTo: String(req.query.returnTo || '/app') });
    res.json({
      enabled: true,
      url: buildGoogleAuthUrl(cfg, state),
      redirectUri: cfg.redirectUri,
      note: 'Paste redirectUri ini ke Google Auth Platform > Authorized redirect URIs.',
    });
  })
);

/** Redirect browser langsung ke Google (URL direct). */
router.get(
  '/google/start',
  asyncHandler(async (req, res) => {
    const cfg = googleConfig();
    if (!cfg.enabled) {
      throw new ApiError(400, 'GOOGLE_NOT_CONFIGURED', 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET belum diisi di .env.');
    }
    const state = makeState({ returnTo: String(req.query.returnTo || '/app') });
    res.redirect(buildGoogleAuthUrl(cfg, state));
  })
);

async function upsertGoogleUser(profile, cfg, req) {
  const email = String(profile?.email || '').toLowerCase().trim();
  const emailVerified = profile?.email_verified === true || profile?.email_verified === 'true';
  const name = String(profile?.name || profile?.given_name || email.split('@')[0] || 'User').trim().slice(0, 100);
  if (!email) throw new ApiError(400, 'GOOGLE_NO_EMAIL', 'Email Google tidak tersedia.');
  if (!emailVerified) throw new ApiError(403, 'GOOGLE_EMAIL_NOT_VERIFIED', 'Email Google belum terverifikasi.');

  let user = await db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  let created = false;
  if (!user) {
    const id = newId('u');
    const status = cfg.autoApprove ? 'active' : 'pending';
    // password_hash kosong = hanya bisa login via Google (kecuali admin set password manual)
    await db
      .prepare(
        "INSERT INTO users (id, name, email, password_hash, role, status) VALUES (?, ?, ?, '', 'member', ?)"
      )
      .run(id, name, email, status);
    user = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    created = true;
    await logAudit({
      userId: null,
      action: 'user.register_google',
      detail: { newUserId: id, email, status },
      ip: req?.ip,
    });
  } else {
    // isi nama jika kosong
    if (!user.name && name) {
      await db.prepare('UPDATE users SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(name, user.id);
      user.name = name;
    }
  }

  if (user.status === 'pending') {
    throw new ApiError(403, 'PENDING_APPROVAL', 'Akun menunggu persetujuan admin.');
  }
  if (user.status !== 'active') {
    throw new ApiError(403, 'FORBIDDEN', 'Akun tidak aktif. Hubungi admin.');
  }

  await logAudit({
    userId: user.id,
    action: created ? 'user.login_google_new' : 'user.login_google',
    detail: { email },
    ip: req?.ip,
  });

  return { user, created };
}

/**
 * Callback redirect dari Google (browser flow).
 * Redirect URI yang dipasang di Google Auth Platform.
 * Setelah sukses, redirect ke frontend dengan token di hash (#token=...).
 */
router.get(
  '/google/callback',
  asyncHandler(async (req, res) => {
    const cfg = googleConfig();
    const frontend = cfg.frontendUrl.replace(/\/$/, '');
    const fail = (msg) =>
      res.redirect(`${frontend}/login?google_error=${encodeURIComponent(String(msg || 'Login Google gagal'))}`);

    if (!cfg.enabled) return fail('Google login belum dikonfigurasi.');
    const { code, state, error, error_description } = req.query || {};
    if (error) return fail(error_description || error);
    if (!code) return fail('Kode otorisasi Google tidak ada.');

    const st = readState(state);
    const returnTo = typeof st?.returnTo === 'string' && st.returnTo.startsWith('/') ? st.returnTo : '/app';

    let tokenData;
    try {
      tokenData = await exchangeGoogleCode(cfg, String(code), cfg.redirectUri);
    } catch (e) {
      return fail(e.message || 'Gagal menukar kode Google.');
    }
    if (!tokenData.access_token) return fail('Token akses Google tidak diterima.');

    let profile;
    try {
      profile = await fetchGoogleProfile(tokenData.access_token);
    } catch (e) {
      return fail(e.message || 'Gagal mengambil profil Google.');
    }

    let result;
    try {
      result = await upsertGoogleUser(profile, cfg, req);
    } catch (e) {
      return fail(e.message || 'Gagal memproses akun Google.');
    }

    const token = signUser(result.user);
    // kirim token via hash agar tidak masuk server log/referrer
    const target = `${frontend}/login#token=${encodeURIComponent(token)}&next=${encodeURIComponent(returnTo)}`;
    res.redirect(target);
  })
);

/**
 * Exchange code -> JWT (SPA flow). Frontend kirim code dari redirect URI SPA.
 * Body: { code, redirectUri? }
 */
router.post(
  '/google/exchange',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const cfg = googleConfig();
    if (!cfg.enabled) {
      throw new ApiError(400, 'GOOGLE_NOT_CONFIGURED', 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET belum diisi di .env.');
    }
    const code = String(req.body?.code || '').trim();
    const redirectUri = String(req.body?.redirectUri || cfg.redirectUri).trim();
    if (!code) throw new ApiError(400, 'INVALID_PAYLOAD', 'code wajib diisi.');

    const tokenData = await exchangeGoogleCode(cfg, code, redirectUri);
    if (!tokenData.access_token) throw new ApiError(400, 'GOOGLE_OAUTH_FAILED', 'Token akses Google tidak diterima.');
    const profile = await fetchGoogleProfile(tokenData.access_token);
    const { user, created } = await upsertGoogleUser(profile, cfg, req);
    const token = signUser(user);
    res.json({ token, user: publicUser(user), created });
  })
);

router.post('/logout', requireAuth, (req, res) => {
  // MVP: JWT stateless. Kalau pakai session table, hapus row di sini.
  res.json({ ok: true });
});

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = await db
      .prepare('SELECT id, name, email, role, status, password_hash FROM users WHERE id = ?')
      .get(req.user.id);
    if (!row) throw new ApiError(404, 'USER_NOT_FOUND', 'User tidak ditemukan.');
    res.json({
      user: {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        status: row.status,
        hasPassword: Boolean(row.password_hash && String(row.password_hash).trim()),
      },
    });
  })
);

/** Update profil sendiri (nama/email). Email tidak bisa diubah untuk akun Google-only. */
router.put(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!row) throw new ApiError(404, 'USER_NOT_FOUND', 'User tidak ditemukan.');

    const name = String(req.body?.name ?? row.name).trim();
    const requestedEmail = String(req.body?.email ?? row.email).toLowerCase().trim();
    const hasPassword = Boolean(row.password_hash && String(row.password_hash).trim());

    if (!name || !requestedEmail) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Nama dan email wajib diisi.');
    }

    // Akun Google-only (tanpa password lokal) tidak boleh ganti email agar tidak terkunci.
    let email = row.email;
    if (requestedEmail !== String(row.email).toLowerCase()) {
      if (!hasPassword) {
        throw new ApiError(
          400,
          'EMAIL_LOCKED',
          'Akun yang login dengan Google tidak bisa mengubah email. Setel password dulu jika perlu.'
        );
      }
      const exists = await db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(requestedEmail, row.id);
      if (exists) throw new ApiError(409, 'EMAIL_CONFLICT', 'Email sudah dipakai akun lain.');
      email = requestedEmail;
    }

    await db
      .prepare(`UPDATE users SET name = ?, email = ?, updated_at = ${NOW_SQL} WHERE id = ?`)
      .run(name, email, row.id);

    await logAudit({
      userId: row.id,
      action: 'user.self_update',
      detail: { name, emailChanged: email !== row.email },
      ip: req.ip,
    });

    const fresh = await db
      .prepare('SELECT id, name, email, role, status, password_hash FROM users WHERE id = ?')
      .get(row.id);
    res.json({
      item: {
        id: fresh.id,
        name: fresh.name,
        email: fresh.email,
        role: fresh.role,
        status: fresh.status,
        hasPassword: Boolean(fresh.password_hash && String(fresh.password_hash).trim()),
      },
    });
  })
);

/** Ganti/set password sendiri. Akun Google-only boleh set password tanpa password lama. */
router.put(
  '/me/password',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!row) throw new ApiError(404, 'USER_NOT_FOUND', 'User tidak ditemukan.');

    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    const hasPassword = Boolean(row.password_hash && String(row.password_hash).trim());

    if (newPassword.length < 6) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Password baru minimal 6 karakter.');
    }
    if (hasPassword) {
      if (!currentPassword) {
        throw new ApiError(400, 'INVALID_PAYLOAD', 'Password saat ini wajib diisi.');
      }
      if (!bcrypt.compareSync(currentPassword, row.password_hash)) {
        throw new ApiError(400, 'INVALID_PASSWORD', 'Password saat ini salah.');
      }
    }

    const hash = bcrypt.hashSync(newPassword, 10);
    await db.prepare(`UPDATE users SET password_hash = ?, updated_at = ${NOW_SQL} WHERE id = ?`).run(hash, row.id);

    await logAudit({
      userId: row.id,
      action: hasPassword ? 'user.password_change' : 'user.password_set',
      detail: { via: hasPassword ? 'change' : 'set_initial' },
      ip: req.ip,
    });

    res.json({ ok: true, message: hasPassword ? 'Password berhasil diubah.' : 'Password berhasil disetel. Sekarang Anda bisa login dengan email & password.' });
  })
);

module.exports = router;
