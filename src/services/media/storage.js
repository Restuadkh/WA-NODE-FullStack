'use strict';

const path = require('path');
const fs = require('fs/promises');
const crypto = require('crypto');
const { ApiError } = require('../../utils/errors');
const { STORAGE_ROOT } = require('../../config/paths');

const MEDIA_ROOT = path.join(STORAGE_ROOT, 'media');
const MAX_SIZE = Number(process.env.MEDIA_MAX_SIZE || 25 * 1024 * 1024);

const ALLOWED_MIME = {
  image: [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
  ],
  video: [
    'video/mp4',
    'video/webm',
    'video/quicktime',
  ],
  audio: [
    'audio/ogg',
    'audio/mpeg',
    'audio/mp4',
    'audio/wav',
  ],
  document: [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
    'application/octet-stream',
    'text/plain',
    'text/csv',
  ],
};

function sanitizeFileName(name) {
  const base = path.basename(String(name || 'file'));
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'file';
}

async function saveMedia({ deviceId, type, file }) {
  if (!file) {
    throw new ApiError(400, 'MEDIA_REQUIRED', 'File media wajib diupload.');
  }
  if (!ALLOWED_MIME[type]) {
    throw new ApiError(400, 'INVALID_TYPE', 'Tipe media tidak dikenal.');
  }
  if (!ALLOWED_MIME[type].includes(file.mimetype)) {
    throw new ApiError(400, 'INVALID_MIME', `MIME ${file.mimetype} tidak diizinkan untuk tipe ${type}.`);
  }
  if (file.size > MAX_SIZE) {
    throw new ApiError(413, 'MEDIA_TOO_LARGE', `Ukuran media melebihi ${MAX_SIZE} byte.`);
  }

  const deviceDir = path.join(MEDIA_ROOT, deviceId);
  await fs.mkdir(deviceDir, { recursive: true });

  const ext = path.extname(file.originalname || '').toLowerCase();
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  const dest = path.join(deviceDir, name);
  await fs.writeFile(dest, file.buffer);

  return {
    mediaPath: dest,
    mediaMime: file.mimetype,
    mediaSize: file.size,
    fileName: sanitizeFileName(file.originalname),
  };
}

module.exports = {
  MEDIA_ROOT,
  MAX_SIZE,
  ALLOWED_MIME,
  saveMedia,
  sanitizeFileName,
};
