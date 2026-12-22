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
const aiService = require('../services/autoreply/aiService');

const router = express.Router();

async function ensureDeviceAccess(req, deviceId) {
  const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(String(deviceId));
  if (!device) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device tidak ditemukan.');
  if (!canAccessDevice(device, req.user)) {
    throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke device ini.');
  }
  return device;
}

// ---- AI Agent settings per device ----

router.get(
  '/devices/:deviceId/ai-settings',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    await ensureDeviceAccess(req, req.params.deviceId);
    res.json({ item: await aiService.getForDevice(req.params.deviceId), providers: aiService.PROVIDERS });
  })
);

router.put(
  '/devices/:deviceId/ai-settings',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    await ensureDeviceAccess(req, req.params.deviceId);
    const body = req.body || {};
    const item = await aiService.updateForDevice(req.params.deviceId, {
      enabled: body.enabled,
      provider: body.provider,
      apiUrl: body.apiUrl,
      apiKey: body.apiKey,
      model: body.model,
      persona: body.persona,
      context: body.context,
      dailyLimit: body.dailyLimit,
      cooldownSeconds: body.cooldownSeconds,
      dailyNotice: body.dailyNotice,
    });
    res.json({ item });
  })
);

// Tes konfigurasi AI: kirim 1 pesan ke provider, TIDAK mengirim ke WhatsApp
// dan TIDAK mengurangi kuota harian (quota tes dikurangi lalu dikembalikan).
router.post(
  '/devices/:deviceId/ai-test',
  requireAuthOrToken,
  asyncHandler(async (req, res) => {
    await ensureDeviceAccess(req, req.params.deviceId);
    const message = String((req.body || {}).message || 'Halo, ini tes.').slice(0, 1000);
    const settings = await aiService.getForDevice(req.params.deviceId);
    if (!settings?.hasApiKey) {
      throw new ApiError(400, 'NO_API_KEY', 'API Key belum diisi. Isi dulu lalu simpan.');
    }
    // Panggil callProvider via maybeAiReply path yang sama tapi tanpa enqueue:
    // gunakan modul internal lewat ai-test khusus.
    const reply = await aiService.testReply(req.params.deviceId, message);
    res.json({ reply });
  })
);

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
