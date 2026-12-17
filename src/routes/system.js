'use strict';

const express = require('express');
const { requireAuthOrToken, requireAdmin } = require('../middleware/auth');
const { asyncHandler } = require('../utils/errors');
const { runRetention, startRetentionScheduler } = require('../services/retention/retentionService');
const { createBackup, listBackups } = require('../services/backup/backupService');

const router = express.Router();

router.post(
  '/retention/run',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await runRetention(req.body || {});
    res.json({ ok: true, result });
  })
);

router.get(
  '/retention/status',
  requireAuthOrToken,
  requireAdmin,
  (req, res) => {
    res.json({
      logDays: Number(process.env.RETENTION_LOG_DAYS || 30),
      auditDays: Number(process.env.RETENTION_AUDIT_DAYS || 90),
      mediaDays: Number(process.env.RETENTION_MEDIA_DAYS || 30),
      disabled: process.env.DISABLE_RETENTION === '1',
    });
  }
);

router.post(
  '/backup',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const backup = await createBackup();
    res.json({ ok: true, backup });
  })
);

router.get(
  '/backup/list',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const items = await listBackups();
    res.json({ items, total: items.length });
  })
);

module.exports = router;
