'use strict';

const express = require('express');
const { db } = require('../db');
const { requireAuthOrToken, requireScope, canAccessDevice, apiTokenDeviceScope, effectiveRole } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { subscribe } = require('../services/logs/logger');

const router = express.Router();

const LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR'];

async function accessibleDevices(user, apiToken) {
  const scope = apiTokenDeviceScope(apiToken);
  if (scope) {
    return db.prepare('SELECT id, name FROM devices WHERE id = ?').all(scope);
  }
  if (effectiveRole(user, apiToken) === 'admin') {
    return db.prepare('SELECT id, name FROM devices ORDER BY name ASC').all();
  }
  return db
    .prepare(
      `SELECT id, name FROM devices
       WHERE owner_user_id = ? OR shared_with_user_id = ?
       ORDER BY name ASC`
    )
    .all(user.id, user.id);
}

async function ensureDeviceAccess(req, deviceId) {
  const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
  if (!device) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device tidak ditemukan.');
  if (!canAccessDevice(device, req.user, req.apiToken)) {
    throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke device ini.');
  }
  return device;
}

function listOf(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Timestamp disimpan sebagai 'YYYY-MM-DD HH:MM:SS' (UTC), sementara frontend
 * mengirim ISO string. Normalisasi supaya perbandingan string tetap valid.
 */
function toSqlTime(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) return raw;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw} 00:00:00`;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function likeParam(value) {
  return `%${String(value).replace(/[!%_\\]/g, '!$&')}%`;
}

router.get(
  '/',
  requireAuthOrToken,
  requireScope('logs:read'),
  asyncHandler(async (req, res) => {
    const {
      deviceId,
      level,
      source,
      category,
      from,
      to,
      q,
      page: pageRaw,
      limit: limitRaw,
    } = req.query;

    const page = Math.max(1, Number(pageRaw || 1));
    const limit = Math.min(200, Math.max(1, Number(limitRaw || 20)));

    // Setiap dimensi filter dipisah agar bisa dipakai untuk facet (jumlah per
    // sumber/kategori) dengan mengabaikan dimensinya sendiri.
    const groups = {
      device: { sql: [], params: [] },
      level: { sql: [], params: [] },
      source: { sql: [], params: [] },
      category: { sql: [], params: [] },
      time: { sql: [], params: [] },
      q: { sql: [], params: [] },
    };

    const devices = await accessibleDevices(req.user, req.apiToken);

    if (deviceId) {
      const device = await ensureDeviceAccess(req, String(deviceId));
      groups.device.sql.push('l.device_id = ?');
      groups.device.params.push(device.id);
    } else if (effectiveRole(req.user, req.apiToken) !== 'admin' || apiTokenDeviceScope(req.apiToken)) {
      if (!devices.length) {
        return res.json({
          items: [],
          total: 0,
          page,
          limit,
          hasMore: false,
          scope: { allDevices: false, deviceIds: [] },
          summary: { total: 0, INFO: 0, WARN: 0, ERROR: 0, DEBUG: 0 },
          facets: { sources: [], categories: [], levels: [], devices: [] },
        });
      }
      groups.device.sql.push(`l.device_id IN (${devices.map(() => '?').join(',')})`);
      groups.device.params.push(...devices.map((d) => d.id));
    }

    const levels = listOf(level).map((s) => s.toUpperCase());
    const sources = listOf(source);
    const categories = listOf(category);

    if (levels.length) {
      groups.level.sql.push(`l.level IN (${levels.map(() => '?').join(',')})`);
      groups.level.params.push(...levels);
    }
    if (sources.length) {
      groups.source.sql.push(`l.source IN (${sources.map(() => '?').join(',')})`);
      groups.source.params.push(...sources);
    }
    if (categories.length) {
      groups.category.sql.push(`l.category IN (${categories.map(() => '?').join(',')})`);
      groups.category.params.push(...categories);
    }

    const fromSql = toSqlTime(from);
    const toSql = toSqlTime(to);
    if (fromSql) {
      groups.time.sql.push('l.created_at >= ?');
      groups.time.params.push(fromSql);
    }
    if (toSql) {
      groups.time.sql.push('l.created_at <= ?');
      groups.time.params.push(toSql);
    }

    if (q) {
      groups.q.sql.push("(l.message LIKE ? ESCAPE '!' OR l.detail LIKE ? ESCAPE '!')");
      groups.q.params.push(likeParam(q), likeParam(q));
    }

    const build = (skip = []) => {
      const sql = [];
      const params = [];
      for (const [key, group] of Object.entries(groups)) {
        if (skip.includes(key)) continue;
        sql.push(...group.sql);
        params.push(...group.params);
      }
      return { where: sql.length ? `WHERE ${sql.join(' AND ')}` : '', params };
    };

    const main = build();
    const total = (
      await db.prepare(`SELECT COUNT(*) AS c FROM logs l ${main.where}`).get(...main.params)
    ).c;

    const items = await db
      .prepare(
        `SELECT l.*, d.name AS deviceName
         FROM logs l
         LEFT JOIN devices d ON d.id = l.device_id
         ${main.where}
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...main.params, limit, (page - 1) * limit);

    const summary = { total: 0, DEBUG: 0, INFO: 0, WARN: 0, ERROR: 0 };
    const summaryQuery = build(['level']);
    const levelRows = await db
      .prepare(
        `SELECT l.level AS level, COUNT(*) AS c
         FROM logs l
         ${summaryQuery.where}
         GROUP BY l.level`
      )
      .all(...summaryQuery.params);
    for (const row of levelRows) {
      const key = String(row.level || '').toUpperCase();
      if (key in summary) summary[key] = row.c;
      summary.total += row.c;
    }

    const facetFor = async (skipped, column) => {
      const scope = build([skipped]);
      const rows = await db
        .prepare(
          `SELECT ${column} AS value, COUNT(*) AS count
           FROM logs l
           ${scope.where}
           GROUP BY ${column}
           ORDER BY count DESC, value ASC
           LIMIT 40`
        )
        .all(...scope.params);
      return rows.map((row) => ({ value: row.value, count: row.count }));
    };

    res.json({
      items,
      total,
      page,
      limit,
      hasMore: page * limit < total,
      scope: {
        allDevices: req.user.role === 'admin',
        deviceIds: devices.map((d) => d.id),
      },
      summary,
      facets: {
        levels: LEVELS.map((value) => ({
          value,
          count: summary[value] || 0,
        })),
        sources: await facetFor('source', 'l.source'),
        categories: await facetFor('category', 'l.category'),
        devices,
      },
    });
  })
);

router.get(
  '/stream',
  requireAuthOrToken,
  requireScope('logs:read'),
  asyncHandler(async (req, res) => {
    const scope = apiTokenDeviceScope(req.apiToken);
    const ids =
      effectiveRole(req.user, req.apiToken) === 'admin' && !scope
        ? null
        : (await accessibleDevices(req.user, req.apiToken)).map((d) => d.id);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    res.write(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`);

    const { deviceId, level, source, category, q } = req.query;
    const levels = listOf(level).map((s) => s.toUpperCase());
    const sources = listOf(source);
    const categories = listOf(category);
    const keyword = String(q || '').trim().toLowerCase();

    const unsubscribe = subscribe((row) => {
      if (ids && (!row.device_id || !ids.includes(row.device_id))) return;
      if (deviceId && row.device_id !== deviceId) return;
      if (levels.length && !levels.includes(String(row.level || '').toUpperCase())) return;
      if (sources.length && !sources.includes(row.source)) return;
      if (categories.length && !categories.includes(row.category)) return;
      if (keyword) {
        const hay = `${row.message || ''} ${row.detail || ''}`.toLowerCase();
        if (!hay.includes(keyword)) return;
      }
      res.write(`event: log\ndata: ${JSON.stringify(row)}\n\n`);
    });

    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  })
);

module.exports = router;