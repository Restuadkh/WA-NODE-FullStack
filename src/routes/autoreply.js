'use strict';

/**
 * Kelola aturan auto-reply keyword per device.
 *
 * Semua endpoint memakai sesi login (requireAuthOrToken) + cek akses device
 * sama seperti pesan: admin boleh semua, member hanya device miliknya/dishare.
 */

const express = require('express');
const { requireAuthOrToken, canAccessDevice } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { db } = require('../db');
const autoReplyService = require('../services/autoreply/autoReplyService');

const router = express.Router();

async function ensureDeviceAccess(req, deviceId) {
  const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(String(deviceId));
  if (!device) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device tidak ditemukan.');
  if (!canAccessDevice(device, req.user)) {
    throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke device ini.');
  }
  return device;
}

router.get(
  '/devices/:deviceId/auto-reply',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    await ensureDeviceAccess(req, req.params.deviceId);
    const items = await autoReplyService.listRules(req.params.deviceId);
    res.json({ items });
  })
);

router.post(
  '/devices/:deviceId/auto-reply',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    await ensureDeviceAccess(req, req.params.deviceId);
    const body = req.body || {};
    const item = await autoReplyService.createRule(req.params.deviceId, {
      keyword: body.keyword,
      reply: body.reply,
      matchMode: body.matchMode || body.match_mode,
    });
    res.status(201).json({ item });
  })
);

router.put(
  '/devices/:deviceId/auto-reply/:ruleId',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    await ensureDeviceAccess(req, req.params.deviceId);
    const body = req.body || {};
    const item = await autoReplyService.updateRule(req.params.deviceId, req.params.ruleId, {
      keyword: body.keyword,
      reply: body.reply,
      matchMode: body.matchMode || body.match_mode,
      enabled: body.enabled,
    });
    res.json({ item });
  })
);

router.delete(
  '/devices/:deviceId/auto-reply/:ruleId',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    await ensureDeviceAccess(req, req.params.deviceId);
    await autoReplyService.deleteRule(req.params.deviceId, req.params.ruleId);
    res.json({ ok: true });
  })
);

module.exports = router;
