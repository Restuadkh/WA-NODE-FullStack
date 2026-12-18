'use strict';

const express = require('express');
const { db } = require('../db');
const { requireAuthOrToken, requireAdmin } = require('../middleware/auth');
const { asyncHandler } = require('../utils/errors');

const router = express.Router();

router.get(
  '/',
  requireAuthOrToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { userId, deviceId, action, from, to, page: pageRaw, limit: limitRaw } = req.query;
    const page = Math.max(1, Number(pageRaw || 1));
    const limit = Math.min(200, Math.max(1, Number(limitRaw || 20)));

    const where = [];
    const params = [];

    if (userId) {
      where.push('a.user_id = ?');
      params.push(userId);
    }
    if (deviceId) {
      where.push('a.device_id = ?');
      params.push(deviceId);
    }
    if (action) {
      where.push('a.action LIKE ?');
      params.push(`%${action}%`);
    }
    if (from) {
      where.push('a.created_at >= ?');
      params.push(from);
    }
    if (to) {
      where.push('a.created_at <= ?');
      params.push(to);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (await db.prepare(`SELECT COUNT(*) as c FROM audit_logs a ${whereSql}`).get(...params)).c;
    const rows = await db
      .prepare(
        `SELECT a.*, u.name AS userName, d.name AS deviceName
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.user_id
         LEFT JOIN devices d ON d.id = a.device_id
         ${whereSql}
         ORDER BY a.created_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, (page - 1) * limit);

    res.json({ items: rows, total, page, limit });
  })
);

module.exports = router;
