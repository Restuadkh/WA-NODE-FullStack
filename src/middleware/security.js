'use strict';

const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

/**
 * Header keamanan dasar. CSP dimatikan karena frontend disajikan terpisah
 * (Vite dev server / static host), bukan dari controller ini.
 */
function securityHeaders() {
  return helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });
}

function disabled() {
  return process.env.DISABLE_RATE_LIMIT === '1';
}

/** Limiter umum untuk seluruh API. */
const apiLimiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60_000),
  max: Number(process.env.RATE_LIMIT_MAX || 300),
  standardHeaders: true,
  legacyHeaders: false,
  skip: disabled,
  message: { error: { code: 'RATE_LIMITED', message: 'Terlalu banyak permintaan. Coba lagi nanti.' } },
});

/** Limiter lebih ketat untuk login (anti brute force). */
const loginLimiter = rateLimit({
  windowMs: Number(process.env.LOGIN_RATE_WINDOW_MS || 15 * 60_000),
  max: Number(process.env.LOGIN_RATE_MAX || 20),
  standardHeaders: true,
  legacyHeaders: false,
  skip: disabled,
  message: { error: { code: 'RATE_LIMITED', message: 'Terlalu banyak percobaan login. Coba lagi nanti.' } },
});

module.exports = { securityHeaders, apiLimiter, loginLimiter };
