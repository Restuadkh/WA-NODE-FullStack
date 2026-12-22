'use strict';

/**
 * Monitoring antrean pengiriman (`message_jobs`).
 *
 * Semua pengiriman (REST API, Blast, pesan manual yang masuk antrean) lewat
 * tabel ini, jadi halaman Jobs bisa melihat status, error, dan melakukan
 * kirim ulang tanpa membuka database.
 */

const express = require('express');
const { db, NOW_SQL } = require('../db');
const { requireAuthOrToken, requireScope, canAccessDevice } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { logEvent } = require('../services/logs/logger');

const router = express.Router();

function sqlNow(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString().slice(0, 19).replace('T', ' ');
}

function likeParam(value) {
  return `%${String(value).replace(/[!%_\\]/g, '!$&')}%`;
}

const STATUS_LIST = ['pending', 'sent', 'delivered', 'read', 'failed', 'skipped'];

async function accessibleDevices(user) {
  if (user.role === 'admin') {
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
  if (!canAccessDevice(device, req.user)) {
    throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke device ini.');
  }
  return device;
}

const FROM_SQL = `FROM message_jobs j
  LEFT JOIN messages m ON m.id = j.id
  LEFT JOIN devices d ON d.id = j.device_id`;
const STATUS_EXPR = `COALESCE(m.status, j.status)`;

const ITEM_SELECT = `SELECT
    j.id,
    j.device_id,
    d.name AS device_name,
    j.number,
    (SELECT subject FROM wa_groups g
      WHERE g.device_id = j.device_id
        AND g.group_id = COALESCE(m.chat_id, j.chat_id)
      LIMIT 1) AS group_name,
    (SELECT COALESCE(lm.contact_name, lm.notify_name) FROM lid_map lm
      WHERE lm.device_id = j.device_id AND lm.number = j.number
      ORDER BY lm.updated_at DESC
      LIMIT 1) AS contact_name,
    COALESCE(m.chat_id, j.chat_id) AS chat_id,
    j.type,
    ${STATUS_EXPR} AS status,
    j.status AS job_status,
    m.status AS message_status,
    COALESCE(m.wa_message_id, j.wa_message_id) AS wa_message_id,
    m.source,
    m.direction,
    m.body,
    m.caption,
    m.media_path,
    m.media_mime,
    m.media_size,
    m.ack_at,
    j.attempts,
    j.error,
    j.next_run_at,
    j.idempotency_key,
    j.payload,
    j.created_at,
    j.updated_at
  ${FROM_SQL}`;

function parseItem(row) {
  if (!row) return row;
  let payload = {};
  try {
    payload = JSON.parse(row.payload || '{}');
  } catch {
    payload = {};
  }
  return { ...row, payload };
}

async function fetchItem(id) {
  const row = await db.prepare(`${ITEM_SELECT} WHERE j.id = ?`).get(id);
  return parseItem(row);
}

async function buildScope(req, deviceId) {
  const clauses = [];
  const params = [];

  if (deviceId) {
    const device = await ensureDeviceAccess(req, String(deviceId));
    clauses.push('j.device_id = ?');
    params.push(device.id);
    return { clauses, params, devices: [] };
  }

  const devices = await accessibleDevices(req.user);
  if (req.user.role !== 'admin') {
    if (!devices.length) return { clauses: ['1 = 0'], params, devices };
    clauses.push(`j.device_id IN (${devices.map(() => '?').join(',')})`);
    params.push(...devices.map((d) => d.id));
  }
  return { clauses, params, devices };
}

router.get(
  '/',
  requireAuthOrToken,
  requireScope('messages:read'),
  asyncHandler(async (req, res) => {
    const {
      deviceId,
      status: statusRaw,
      q,
      page: pageRaw,
      limit: limitRaw,
    } = req.query;

    const page = Math.max(1, Number(pageRaw || 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(limitRaw || 25) || 25));

    const scope = await buildScope(req, deviceId);

    // Filter dasar (scope device + pencarian): dipakai untuk ringkasan supaya
    // angka kartu status tidak berubah saat user memilih salah satu status.
    const baseWhere = [...scope.clauses];
    const baseParams = [...scope.params];
    if (q && String(q).trim()) {
      const needle = likeParam(String(q).trim());
      baseWhere.push(
        `(j.id LIKE ? ESCAPE '!' OR j.number LIKE ? ESCAPE '!' OR j.wa_message_id LIKE ? ESCAPE '!'
          OR m.wa_message_id LIKE ? ESCAPE '!' OR m.body LIKE ? ESCAPE '!' OR m.caption LIKE ? ESCAPE '!'
          OR j.error LIKE ? ESCAPE '!' OR d.name LIKE ? ESCAPE '!')`
      );
      baseParams.push(needle, needle, needle, needle, needle, needle, needle, needle);
    }

    const statuses = String(statusRaw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => STATUS_LIST.includes(s));

    const where = [...baseWhere];
    const params = [...baseParams];
    if (statuses.length) {
      where.push(`${STATUS_EXPR} IN (${statuses.map(() => '?').join(',')})`);
      params.push(...statuses);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const baseWhereSql = baseWhere.length ? `WHERE ${baseWhere.join(' AND ')}` : '';

    const total = Number(
      (await db.prepare(`SELECT COUNT(*) AS c ${FROM_SQL} ${whereSql}`).get(...params))?.c || 0
    );

    const rows = await db
      .prepare(
        `${ITEM_SELECT} ${whereSql}
         ORDER BY j.created_at DESC, j.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, (page - 1) * limit);

    const summaryRows = await db
      .prepare(
        `SELECT ${STATUS_EXPR} AS status, COUNT(*) AS c
         ${FROM_SQL} ${baseWhereSql}
         GROUP BY ${STATUS_EXPR}`
      )
      .all(...baseParams);

    const summary = {
      total: 0,
      pending: 0,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
      skipped: 0,
    };
    for (const row of summaryRows) {
      const n = Number(row.c || 0);
      summary.total += n;
      const key = String(row.status || '').toLowerCase();
      if (key in summary) summary[key] = n;
    }

    res.json({
      items: rows.map(parseItem),
      total,
      page,
      limit,
      hasMore: page * limit < total,
      summary,
      scope: {
        allDevices: req.user.role === 'admin' || Boolean(deviceId),
        devices: scope.devices,
      },
    });
  })
);

/** Kirim ulang / prioritaskan satu job. */
async function retryOne(jobId, req) {
  const job = await db
    .prepare(
      `SELECT j.*, d.name AS device_name, m.status AS message_status, m.wa_message_id AS message_wa_id
       FROM message_jobs j
       JOIN devices d ON d.id = j.device_id
       LEFT JOIN messages m ON m.id = j.id
       WHERE j.id = ?`
    )
    .get(String(jobId));
  if (!job) throw new ApiError(404, 'JOB_NOT_FOUND', 'Job tidak ditemukan.');

  const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(job.device_id);
  if (!canAccessDevice(device, req.user)) {
    throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke job device ini.');
  }

  const now = sqlNow();
  const previousStatus = job.message_status || job.status;
  const isPending = job.status === 'pending' && previousStatus === 'pending';

  if (isPending) {
    // Job masih antre (mungkin terjadwal/backoff): percepat agar worker
    // segera mengambilnya tanpa mengubah isi pesan.
    await db
      .prepare(
        `UPDATE message_jobs
         SET next_run_at = ?, attempts = 0, error = NULL, updated_at = ${NOW_SQL}
         WHERE id = ?`
      )
      .run(now, job.id);
  } else {
    await db.prepare('UPDATE message_jobs SET status = ?, wa_message_id = NULL, updated_at = ? WHERE id = ?').run(
      'pending',
      now,
      job.id
    );
    await db
      .prepare(
        `UPDATE message_jobs
         SET attempts = 0, error = NULL, next_run_at = ?, updated_at = ${NOW_SQL}
         WHERE id = ?`
      )
      .run(now, job.id);
    await db
      .prepare(
        `UPDATE messages
         SET status = 'pending', wa_message_id = NULL, ack_at = NULL
         WHERE id = ?`
      )
      .run(job.id);

    // Kalau pesan berasal dari Blast, kembalikan penerimanya ke antrean agar
    // status campaign ikut sinkron setelah dikirim ulang.
    await db
      .prepare(
        `UPDATE blast_recipients
         SET status = 'pending', wa_message_id = NULL, error = NULL, sent_at = NULL
         WHERE message_id = ?`
      )
      .run(job.id);
  }

  await logEvent({
    deviceId: job.device_id,
    level: 'INFO',
    source: 'controller',
    category: 'message',
    message: `${isPending ? 'Prioritaskan' : 'Kirim ulang'} job ${job.id} ke ${job.number}`,
    detail: {
      action: isPending ? 'job.run_now' : 'job.retry',
      jobId: job.id,
      messageId: job.id,
      deviceName: job.device_name,
      number: job.number,
      type: job.type,
      previousStatus,
      previousError: job.error || null,
      attempts: job.attempts,
    },
  }).catch(() => {});

  return { item: await fetchItem(job.id), action: isPending ? 'run_now' : 'retry' };
}

router.post(
  '/retry-failed',
  requireAuthOrToken,
  requireScope('messages:send'),
  asyncHandler(async (req, res) => {
    const deviceId = (req.body || {}).deviceId || null;
    const scope = await buildScope(req, deviceId);
    const where = [...scope.clauses];
    const params = [...scope.params];
    where.push(`${STATUS_EXPR} = 'failed'`);

    const jobs = await db
      .prepare(`SELECT j.id ${FROM_SQL} WHERE ${where.join(' AND ')} ORDER BY j.created_at DESC LIMIT 500`)
      .all(...params);

    let updated = 0;
    const ids = [];
    for (const job of jobs) {
      await retryOne(job.id, req);
      updated += 1;
      ids.push(job.id);
    }

    res.json({ ok: true, updated, ids });
  })
);

router.post(
  '/:id/retry',
  requireAuthOrToken,
  requireScope('messages:send'),
  asyncHandler(async (req, res) => {
    const result = await retryOne(req.params.id, req);
    res.json({ ok: true, action: result.action, item: result.item });
  })
);

/**
 * Lewati job yang gagal: tandai terminal `skipped` supaya tidak pernah
 * dijalankan worker lagi. Job hanya bisa dikirim ulang lewat aksi manual
 * (`POST /:id/retry`).
 */
router.post(
  '/:id/skip',
  requireAuthOrToken,
  requireScope('messages:send'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const job = await db
      .prepare(
        `SELECT j.*, d.name AS device_name, m.status AS message_status
         FROM message_jobs j
         JOIN devices d ON d.id = j.device_id
         LEFT JOIN messages m ON m.id = j.id
         WHERE j.id = ?`
      )
      .get(id);
    if (!job) throw new ApiError(404, 'JOB_NOT_FOUND', 'Job tidak ditemukan.');

    const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(job.device_id);
    if (!canAccessDevice(device, req.user)) {
      throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke job device ini.');
    }

    const effectiveStatus = String(job.message_status || job.status || '').toLowerCase();
    if (effectiveStatus !== 'failed') {
      throw new ApiError(
        409,
        'JOB_NOT_FAILED',
        'Hanya job berstatus Gagal yang bisa dilewati.'
      );
    }

    await db.transaction(async (tx) => {
      await tx
        .prepare(
          `UPDATE message_jobs
           SET status = 'skipped', next_run_at = NULL, updated_at = ${NOW_SQL}
           WHERE id = ?`
        )
        .run(id);
      await tx.prepare("UPDATE messages SET status = 'skipped' WHERE id = ?").run(id);
      // Penerima Blast ikut terminal supaya campaign tidak berhenti di status
      // pending/failed dan tidak memicu pengiriman ulang otomatis.
      await tx
        .prepare(
          `UPDATE blast_recipients
           SET status = 'skipped', error = COALESCE(?, error)
           WHERE message_id = ?`
        )
        .run(job.error || null, id);
    });

    await logEvent({
      deviceId: job.device_id,
      level: 'INFO',
      source: 'controller',
      category: 'message',
      message: `Lewati job gagal ${job.id} ke ${job.number}`,
      detail: {
        action: 'job.skip',
        jobId: job.id,
        messageId: job.id,
        deviceName: job.device_name,
        number: job.number,
        previousStatus: effectiveStatus,
        previousError: job.error || null,
      },
    }).catch(() => {});

    res.json({ ok: true, action: 'skip', item: await fetchItem(job.id) });
  })
);

/**
 * Hapus satu job dari antrean.
 *
 * - Job yang masih pending dibatalkan: baris pesan pending ikut dihapus dan
 *   penerima Blast terkait ditandai `skipped` agar campaign tidak macet.
 * - Job yang sudah final (failed/sent/delivered/read) hanya dihapus dari
 *   `message_jobs`; riwayat pesannya di `messages` tetap tersimpan.
 */
router.delete(
  '/:id',
  requireAuthOrToken,
  requireScope('messages:send'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const job = await db
      .prepare(
        `SELECT j.*, d.name AS device_name, m.status AS message_status, m.wa_message_id AS message_wa_id
         FROM message_jobs j
         JOIN devices d ON d.id = j.device_id
         LEFT JOIN messages m ON m.id = j.id
         WHERE j.id = ?`
      )
      .get(id);
    if (!job) throw new ApiError(404, 'JOB_NOT_FOUND', 'Job tidak ditemukan.');

    const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(job.device_id);
    if (!canAccessDevice(device, req.user)) {
      throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke job device ini.');
    }

    const effectiveStatus = String(job.message_status || job.status || '').toLowerCase();
    const isPending = job.status === 'pending' && effectiveStatus === 'pending';
    const recipients = await db
      .prepare('SELECT * FROM blast_recipients WHERE message_id = ?')
      .all(id);
    const now = sqlNow();

    await db.transaction(async (tx) => {
      for (const recipient of recipients) {
        if (isPending) {
          await tx
            .prepare(
              `UPDATE blast_recipients
               SET status = 'skipped', message_id = NULL, wa_message_id = NULL,
                   error = 'Job dihapus dari antrean', sent_at = NULL
               WHERE id = ?`
            )
            .run(recipient.id);
        } else {
          const nextStatus = effectiveStatus;
          const nextWaId = job.message_wa_id || recipient.wa_message_id || null;
          const nextError =
            nextStatus === 'failed'
              ? String(job.error || recipient.error || '').slice(0, 1000) || null
              : null;
          await tx
            .prepare(
              `UPDATE blast_recipients
               SET status = ?, wa_message_id = ?, error = ?,
                   sent_at = CASE
                     WHEN sent_at IS NULL AND ? IN ('sent','delivered','read') THEN ?
                     ELSE sent_at
                   END
               WHERE id = ?`
            )
            .run(nextStatus, nextWaId, nextError, nextStatus, now, recipient.id);
        }
      }

      await tx.prepare('DELETE FROM message_jobs WHERE id = ?').run(id);
      if (isPending) {
        // Pesan yang belum pernah terkirim tidak perlu meninggalkan riwayat
        // berstatus pending selamanya.
        await tx.prepare('DELETE FROM messages WHERE id = ?').run(id);
      }
    });

    await logEvent({
      deviceId: job.device_id,
      level: 'INFO',
      source: 'controller',
      category: 'message',
      message: `${isPending ? 'Batalkan & hapus' : 'Hapus'} job ${job.id} ke ${job.number}`,
      detail: {
        action: isPending ? 'job.cancel_delete' : 'job.delete',
        jobId: job.id,
        messageId: job.id,
        deviceName: job.device_name,
        number: job.number,
        previousStatus: effectiveStatus,
        previousError: job.error || null,
        messageKept: !isPending,
      },
    }).catch(() => {});

    res.json({
      ok: true,
      deleted: id,
      status: effectiveStatus,
      messageKept: !isPending,
    });
  })
);

router.get(
  '/:id',
  requireAuthOrToken,
  requireScope('messages:read'),
  asyncHandler(async (req, res) => {
    const item = await fetchItem(req.params.id);
    if (!item) throw new ApiError(404, 'JOB_NOT_FOUND', 'Job tidak ditemukan.');
    const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(item.device_id);
    if (!canAccessDevice(device, req.user)) {
      throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke job device ini.');
    }
    res.json({ item });
  })
);

module.exports = router;
