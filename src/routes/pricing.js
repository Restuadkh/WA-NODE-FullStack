'use strict';

const express = require('express');
const { requireAuthOrToken, requireAdmin } = require('../middleware/auth');
const { asyncHandler } = require('../utils/errors');
const pricingService = require('../services/pricing/pricingService');
const { logAudit } = require('../services/logs/logger');

const router = express.Router();

/**
 * Public pricing config (landing page). No auth so landing can render.
 * Also safe to expose: only prices/plans/feature text, no secrets.
 */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const item = await pricingService.getPublicPricing();
    res.json({ item });
  })
);

/** Admin: update pricing config (single source for landing + topup). */
router.put(
  '/',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const item = await pricingService.savePricing({
      plans: body.plans,
      topupPackages: body.topupPackages,
    });
    await logAudit({
      userId: req.user.id,
      action: 'pricing.update',
      detail: { plans: item.plans?.length || 0, topupPackages: item.topupPackages?.length || 0 },
      ip: req.ip,
    });
    res.json({ item: await pricingService.getPublicPricing() });
  })
);

module.exports = router;
