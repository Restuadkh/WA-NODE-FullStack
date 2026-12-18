'use strict';

const jwt = require('jsonwebtoken');
const { db, NOW_SQL } = require('../db');
const { sha256 } = require('../utils/crypto');
const { ApiError } = require('../utils/errors');

function bearerToken(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return req.query?.token || null;
  return header.slice(7).trim() || null;
}

async function requireAuth(req, res, next) {
  const token = bearerToken(req);
  if (!token) {
    return next(new ApiError(401, 'UNAUTHORIZED', 'Token login tidak ada.'));
  }
  try {
    const payload = jwt.verify(token, process.env.APP_SECRET);
    const user = await db
      .prepare('SELECT id, name, email, role, status FROM users WHERE id = ?')
      .get(payload.sub);
    if (!user || user.status !== 'active') {
      return next(new ApiError(401, 'UNAUTHORIZED', 'User tidak aktif atau tidak ditemukan.'));
    }
    req.user = user;
    return next();
  } catch (e) {
    return next(new ApiError(401, 'UNAUTHORIZED', 'Token login tidak valid atau kedaluwarsa.'));
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return next(new ApiError(403, 'FORBIDDEN', 'Akses khusus admin.'));
  }
  return next();
}

async function requireAuthOrToken(req, res, next) {
  const token = bearerToken(req);
  if (!token) {
    return next(new ApiError(401, 'UNAUTHORIZED', 'Authorization token tidak ada.'));
  }
  // Coba JWT session dulu
  try {
    const payload = jwt.verify(token, process.env.APP_SECRET);
    const user = await db
      .prepare('SELECT id, name, email, role, status FROM users WHERE id = ?')
      .get(payload.sub);
    if (user && user.status === 'active') {
      req.user = user;
      return next();
    }
  } catch (e) {
    // lanjut ke API token
  }
  return requireApiToken(req, res, next);
}

async function requireApiToken(req, res, next) {
  const raw = bearerToken(req);
  if (!raw) {
    return next(new ApiError(401, 'UNAUTHORIZED', 'API token tidak ada.'));
  }
  try {
    const row = await db
      .prepare(
        `SELECT t.*, u.id AS user_id_ref, u.name AS user_name, u.status AS user_status
         FROM api_tokens t
         JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ?`
      )
      .get(sha256(raw));
    if (!row || row.revoked_at) {
      return next(new ApiError(401, 'UNAUTHORIZED', 'API token tidak valid.'));
    }
    if (row.expires_at && new Date(row.expires_at) < new Date()) {
      return next(new ApiError(401, 'UNAUTHORIZED', 'API token kedaluwarsa.'));
    }
    if (row.user_status !== 'active') {
      return next(new ApiError(401, 'UNAUTHORIZED', 'Owner token tidak aktif.'));
    }
    req.user = { id: row.user_id_ref, name: row.user_name, email: null, role: 'member' };
    req.apiToken = row;
    await db
      .prepare(`UPDATE api_tokens SET last_used_at = ${NOW_SQL} WHERE id = ?`)
      .run(row.id);
    return next();
  } catch (e) {
    return next(e);
  }
}

function requireScope(scope) {
  return (req, res, next) => {
    if (!req.apiToken) return next();
    const scopes = JSON.parse(req.apiToken.scopes || '[]');
    if (!scopes.includes(scope)) {
      return next(new ApiError(403, 'FORBIDDEN', `Token tidak punya scope ${scope}.`));
    }
    return next();
  };
}

function canAccessDevice(device, user) {
  if (!device || !user) return false;
  if (user.role === 'admin') return true;
  return device.owner_user_id === user.id || device.shared_with_user_id === user.id;
}

function deviceGuard(getDevice) {
  return async (req, res, next) => {
    try {
      const device = await getDevice(req);
      if (!device) return next(new ApiError(404, 'DEVICE_NOT_FOUND', 'Device tidak ditemukan.'));
      if (!canAccessDevice(device, req.user)) {
        return next(new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke device ini.'));
      }
      req.device = device;
      return next();
    } catch (e) {
      return next(e);
    }
  };
}

module.exports = { requireAuth, requireAdmin, requireApiToken, requireAuthOrToken, requireScope, deviceGuard, canAccessDevice };
