'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs/promises');
const { db } = require('../db');
const { requireAuthOrToken, requireScope, canAccessDevice } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { MEDIA_ROOT } = require('../services/media/storage');

const router = express.Router();

router.get(
  '/:messageId',
  requireAuthOrToken,
  requireScope('messages:read'),
  asyncHandler(async (req, res) => {
    const message = await db
      .prepare('SELECT * FROM messages WHERE id = ? OR wa_message_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(req.params.messageId, req.params.messageId);
    if (!message) throw new ApiError(404, 'MEDIA_NOT_FOUND', 'Media tidak ditemukan.');
    const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(message.device_id);
    if (!canAccessDevice(device, req.user, req.apiToken)) {
      throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke media ini.');
    }

    const absPath = path.resolve(message.media_path || '');
    if (!absPath.startsWith(path.resolve(MEDIA_ROOT))) {
      throw new ApiError(403, 'MEDIA_FORBIDDEN', 'Path media tidak valid.');
    }
    try {
      await fs.access(absPath);
    } catch (e) {
      throw new ApiError(404, 'MEDIA_FILE_MISSING', 'File media tidak ada di storage.');
    }

    res.sendFile(absPath);
  })
);

module.exports = router;
