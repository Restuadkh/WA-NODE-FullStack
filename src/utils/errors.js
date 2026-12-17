'use strict';

class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function notFound(req, res) {
  return res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} tidak ditemukan.`,
      details: {},
    },
  });
}

function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  const status = err.status || 500;
  const code = err.code || (status === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR');
  const payload = {
    error: {
      code,
      message: err.message || 'Terjadi kesalahan.',
      details: err.details || {},
    },
  };
  if (status >= 500) {
    console.error('[error]', err);
  }
  res.status(status).json(payload);
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next); // eslint-disable-line no-unused-vars
}

module.exports = { ApiError, notFound, errorHandler, asyncHandler };
