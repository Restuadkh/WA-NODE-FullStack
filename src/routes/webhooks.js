'use strict';

const express = require('express');
const { db } = require('../db');
const { requireAuthOrToken, requireScope, deviceGuard } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { deliverWebhook } = require('../services/webhook/webhookService');

// mergeParams: true supaya `:id` dari mount `/api/v1/devices/:id/webhooks`
// terbaca di dalam router ini (dipakai deviceGuard).
const router = express.Router({ mergeParams: true });

function findDevice(id) {
  return db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
}

router.post(
  '/test',
  requireAuthOrToken,
  requireScope('webhook:test'),
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    const device = req.device;
    const body = req.body || {};
    const webhookKey = body.webhook === 'webhook2' ? 'webhook2' : 'webhook1';
    const event = body.event || 'webhook.test';
    const payload = body.payload || { note: 'Payload dummy dari controller.' };

    if (!device[webhookKey]) {
      throw new ApiError(400, 'WEBHOOK_NOT_CONFIGURED', `Device ini belum punya ${webhookKey}.`);
    }

    const result = await deliverWebhook({ device, event, payload, webhookKey });
    res.json({ ok: result.ok, webhook: webhookKey, event, result });
  })
);

module.exports = router;
