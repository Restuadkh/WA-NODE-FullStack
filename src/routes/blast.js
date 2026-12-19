'use strict';

/**
 * Menu Blast: campaign pengiriman bertahap ke banyak penerima.
 *
 * Semua pengiriman tetap lewat `message_jobs` (lihat blastService) supaya
 * status per nomor bisa dilacak dan campaign bisa dijeda/dilanjutkan.
 */

const express = require('express');
const multer = require('multer');
const { db, NOW_SQL } = require('../db');
const { requireAuth, canAccessDevice } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { newId } = require('../utils/crypto');
const { normalizeChatId, numberFromTarget, chatUser } = require('../utils/chatId');
const { saveMedia, MAX_SIZE } = require('../services/media/storage');
const { enqueueMessage } = require('../services/messages/messageQueue');
const {
  getCampaign,
  campaignCounts,
  syncRecipientStatuses,
  startCampaign,
  pauseCampaign,
  resumeCampaign,
  cancelCampaign,
  retryFailed,
  renderTemplate,
} = require('../services/blast/blastService');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_SIZE } });

const MESSAGE_TYPES = ['text', 'image', 'video', 'audio', 'document'];
const ACTIVE_STATUSES = ['draft', 'running', 'paused'];

function truthy(value) {
  return ['1', 'true', 'yes', 'on', 'ya'].includes(String(value ?? '').toLowerCase());
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Ubah ISO/datetime-local menjadi format UTC `YYYY-MM-DD HH:MM:SS`. */
function toSqlTime(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) return raw;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError(400, 'INVALID_SCHEDULE', 'Jadwal campaign tidak valid.');
  }
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function parseRecipientInput(raw) {
  let source = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return [];
    if (text.startsWith('[') || text.startsWith('{')) {
      try {
        source = JSON.parse(text);
      } catch {
        source = text;
      }
    } else {
      source = text;
    }
  }

  const rows = [];
  if (Array.isArray(source)) {
    for (const item of source) {
      if (item == null) continue;
      if (typeof item === 'string') {
        const [target, ...rest] = item.split(/[,;\t]/);
        rows.push({ target, name: rest.join(',').trim() });
      } else if (typeof item === 'object') {
        rows.push({
          target: item.chatId ?? item.chat_id ?? item.jid ?? item.number ?? item.to,
          name: String(item.name ?? item.nama ?? '').trim(),
        });
      }
    }
  } else if (typeof source === 'string') {
    for (const line of source.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [target, ...rest] = trimmed.split(/[,;\t]/);
      rows.push({ target, name: rest.join(',').trim() });
    }
  }

  const seen = new Set();
  const recipients = [];
  for (const row of rows) {
    const target = String(row.target ?? '').trim();
    if (!target) continue;
    const chatId = normalizeChatId(target);
    if (!chatId || !/^[0-9-]+@[a-z0-9.]+$/i.test(chatId)) continue;
    const number = numberFromTarget(chatId);
    if (!number) continue;
    if (seen.has(chatId)) continue;
    seen.add(chatId);
    recipients.push({ chatId, number, name: String(row.name || '').trim() || null });
  }
  return recipients;
}

async function findDevice(deviceId) {
  return db.prepare('SELECT * FROM devices WHERE id = ?').get(String(deviceId || ''));
}

async function ensureDeviceAccess(req, deviceId) {
  const device = await findDevice(deviceId);
  if (!device) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device tidak ditemukan.');
  if (!canAccessDevice(device, req.user)) {
    throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke device ini.');
  }
  return device;
}

/** Hanya admin atau owner device yang boleh membuat/menjalankan blast. */
function ensureManage(req, device) {
  if (req.user.role === 'admin' || device.owner_user_id === req.user.id) return;
  throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Hanya admin/owner device yang boleh mengelola blast.');
}

async function loadCampaign(req, id) {
  const campaign = await getCampaign(id);
  if (!campaign) throw new ApiError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign blast tidak ditemukan.');
  const device = await findDevice(campaign.device_id);
  if (!device) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device campaign tidak ditemukan.');
  if (!canAccessDevice(device, req.user)) {
    throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke campaign ini.');
  }
  return { campaign, device };
}

async function presentCampaign(campaign) {
  if (!campaign) return null;
  const counts = await campaignCounts(campaign.id);
  return {
    ...campaign,
    ...counts,
    sent_count: counts.sent,
    sent: counts.sent_total,
  };
}

async function accessibleDeviceIds(req) {
  if (req.user.role === 'admin') return null;
  const rows = await db
    .prepare('SELECT id FROM devices WHERE owner_user_id = ? OR shared_with_user_id = ?')
    .all(req.user.id, req.user.id);
  return rows.map((r) => r.id);
}

router.get(
  '/campaigns',
  requireAuth,
  asyncHandler(async (req, res) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));
    const where = [];
    const params = [];

    const allowed = await accessibleDeviceIds(req);
    if (allowed) {
      where.push(`c.device_id IN (${allowed.map(() => '?').join(',') || "''"})`);
      params.push(...allowed);
    }
    if (req.query.deviceId) {
      await ensureDeviceAccess(req, req.query.deviceId);
      where.push('c.device_id = ?');
      params.push(String(req.query.deviceId));
    }
    if (req.query.status) {
      where.push('c.status = ?');
      params.push(String(req.query.status));
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const total = (
      await db
        .prepare(`SELECT COUNT(*) AS c FROM blast_campaigns c ${whereSql}`)
        .get(...params)
    ).c;

    const rows = await db
      .prepare(
        `SELECT c.*, d.name AS device_name,
           (SELECT COUNT(*) FROM blast_recipients r WHERE r.campaign_id = c.id) AS total,
           (SELECT COUNT(*) FROM blast_recipients r WHERE r.campaign_id = c.id AND r.status = 'pending') AS pending,
           (SELECT COUNT(*) FROM blast_recipients r WHERE r.campaign_id = c.id AND r.status IN ('sent','delivered','read')) AS sent,
           (SELECT COUNT(*) FROM blast_recipients r WHERE r.campaign_id = c.id AND r.status = 'failed') AS failed
         FROM blast_campaigns c
         JOIN devices d ON d.id = c.device_id
         ${whereSql}
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, (page - 1) * limit);

    // Sinkronkan status terbaru (termasuk delivered/read setelah campaign
    // selesai) supaya angka di daftar tidak basi.
    const items = [];
    for (const row of rows) {
      try {
        await syncRecipientStatuses(row.id);
      } catch {
        // abaikan: tampilkan angka terakhir yang tersimpan
      }
      const counts = await campaignCounts(row.id);
      items.push({
        ...row,
        ...counts,
        total: counts.total,
        pending: counts.pending,
        sent_count: counts.sent,
        sent: counts.sent_total,
        failed: counts.failed,
      });
    }

    res.json({
      items,
      total: Number(total || 0),
      page,
      limit,
    });
  })
);

/** Sumber penerima: kontak (LID map), grup, dan percakapan terakhir. */
router.get(
  '/contacts',
  requireAuth,
  asyncHandler(async (req, res) => {
    const device = await ensureDeviceAccess(req, req.query.deviceId);
    const items = [];
    const seen = new Set();

    const contacts = await db
      .prepare(
        `SELECT lid, number, notify_name, contact_name, updated_at
         FROM lid_map WHERE device_id = ?
         ORDER BY updated_at DESC, id DESC LIMIT 2000`
      )
      .all(device.id);
    for (const c of contacts) {
      const chatId = c.number ? `${c.number}@s.whatsapp.net` : c.lid ? `${c.lid}@lid` : null;
      if (!chatId || seen.has(chatId)) continue;
      seen.add(chatId);
      items.push({
        chatId,
        number: c.number || null,
        lid: c.lid || null,
        name: c.contact_name || c.notify_name || null,
        kind: 'contact',
        updatedAt: c.updated_at,
      });
    }

    const groups = await db
      .prepare('SELECT group_id, subject, updated_at FROM wa_groups WHERE device_id = ? ORDER BY updated_at DESC LIMIT 1000')
      .all(device.id);
    for (const g of groups) {
      if (!g.group_id || seen.has(g.group_id)) continue;
      seen.add(g.group_id);
      items.push({
        chatId: g.group_id,
        number: chatUser(g.group_id),
        name: g.subject || null,
        kind: 'group',
        updatedAt: g.updated_at,
      });
    }

    const chats = await db
      .prepare(
        `SELECT chat_id, number, MAX(created_at) AS last_at
         FROM messages
         WHERE device_id = ?
         GROUP BY chat_id, number
         ORDER BY last_at DESC
         LIMIT 500`
      )
      .all(device.id);
    for (const chat of chats) {
      const chatId = chat.chat_id || normalizeChatId(chat.number);
      if (!chatId || seen.has(chatId)) continue;
      seen.add(chatId);
      items.push({
        chatId,
        number: chat.number || chatUser(chatId),
        name: null,
        kind: /@(g\.us|newsletter)$/i.test(chatId) ? 'group' : 'chat',
        updatedAt: chat.last_at,
      });
    }

    items.sort((a, b) => {
      const an = (a.name || a.number || a.chatId).toLowerCase();
      const bn = (b.name || b.number || b.chatId).toLowerCase();
      return an.localeCompare(bn);
    });
    res.json({ items, total: items.length });
  })
);

router.post(
  '/campaigns',
  requireAuth,
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const device = await ensureDeviceAccess(req, body.deviceId);
    ensureManage(req, device);

    const type = String(body.type || body.messageType || 'text').toLowerCase();
    if (!MESSAGE_TYPES.includes(type)) {
      throw new ApiError(400, 'INVALID_TYPE', 'Tipe pesan blast harus text/image/video/audio/document.');
    }
    const message = String(body.message ?? body.text ?? body.body ?? body.caption ?? '').trim();
    if (!message) throw new ApiError(400, 'MESSAGE_REQUIRED', 'Isi pesan blast wajib diisi.');
    if (type !== 'text' && !req.file) {
      throw new ApiError(400, 'MEDIA_REQUIRED', 'File media wajib diupload untuk blast media.');
    }

    const recipients = parseRecipientInput(body.recipients ?? body.recipientsText ?? body.numbers);
    if (!recipients.length) {
      throw new ApiError(400, 'RECIPIENTS_REQUIRED', 'Minimal satu nomor/JID penerima yang valid.');
    }
    if (recipients.length > 5000) {
      throw new ApiError(400, 'TOO_MANY_RECIPIENTS', 'Maksimal 5000 penerima per campaign.');
    }

    const delayMin = clampInt(body.delayMin, 1, 3600, 15);
    const delayMax = clampInt(body.delayMax, delayMin, 3600, Math.max(delayMin, 45));
    const dailyLimit = clampInt(body.dailyLimit, 0, 100000, 0);
    const scheduledAt = toSqlTime(body.scheduledAt);
    const startNow = truthy(body.startNow);
    const name = String(body.name || '').trim() || `Blast ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;

    const media = type !== 'text' ? await saveMedia({ deviceId: device.id, type, file: req.file }) : null;
    const campaignId = newId('bc');

    await db.transaction(async (tx) => {
      await tx
        .prepare(
          `INSERT INTO blast_campaigns
           (id, device_id, user_id, name, message_type, body, media_path, media_mime, media_size, file_name,
            delay_min, delay_max, daily_limit, scheduled_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft')`
        )
        .run(
          campaignId,
          device.id,
          req.user.id,
          name,
          type,
          message,
          media?.mediaPath || null,
          media?.mediaMime || null,
          media?.mediaSize || null,
          media?.fileName || null,
          delayMin,
          delayMax,
          dailyLimit,
          scheduledAt
        );
      for (const recipient of recipients) {
        await tx
          .prepare(
            `INSERT INTO blast_recipients (id, campaign_id, chat_id, number, name, status)
             VALUES (?, ?, ?, ?, ?, 'pending')`
          )
          .run(newId('br'), campaignId, recipient.chatId, recipient.number, recipient.name);
      }
    });

    let campaign = await getCampaign(campaignId);
    if (startNow) {
      try {
        campaign = await startCampaign(campaign);
      } catch (e) {
        throw new ApiError(400, 'BLAST_START_FAILED', e.message || 'Campaign gagal dijalankan.');
      }
    }

    res.status(201).json({ item: await presentCampaign(campaign) });
  })
);

router.get(
  '/campaigns/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { campaign } = await loadCampaign(req, req.params.id);
    // Tarik status terbaru dari antrean/pesan (sent -> delivered -> read,
    // atau failed beserta alasannya) walau campaign sudah selesai/dijeda.
    await syncRecipientStatuses(campaign.id);
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(1000, Math.max(1, Number(req.query.limit || 500)));
    const total = (
      await db
        .prepare('SELECT COUNT(*) AS c FROM blast_recipients WHERE campaign_id = ?')
        .get(campaign.id)
    ).c;
    const items = await db
      .prepare(
        `SELECT * FROM blast_recipients
         WHERE campaign_id = ?
         ORDER BY created_at ASC, id ASC
         LIMIT ? OFFSET ?`
      )
      .all(campaign.id, limit, (page - 1) * limit);
    res.json({
      item: await presentCampaign(campaign),
      recipients: { items, total: Number(total || 0), page, limit },
    });
  })
);

router.patch(
  '/campaigns/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { campaign, device } = await loadCampaign(req, req.params.id);
    ensureManage(req, device);
    if (campaign.status !== 'draft') {
      throw new ApiError(409, 'CAMPAIGN_LOCKED', 'Hanya campaign draft yang bisa diedit.');
    }
    const body = req.body || {};
    const name = body.name !== undefined ? String(body.name).trim() : campaign.name;
    const message =
      body.message !== undefined || body.text !== undefined || body.body !== undefined
        ? String(body.message ?? body.text ?? body.body ?? '').trim()
        : campaign.body;
    if (!name) throw new ApiError(400, 'INVALID_NAME', 'Nama campaign wajib diisi.');
    if (!message) throw new ApiError(400, 'MESSAGE_REQUIRED', 'Isi pesan blast wajib diisi.');
    const delayMin = clampInt(body.delayMin, 1, 3600, campaign.delay_min);
    const delayMax = clampInt(body.delayMax, delayMin, 3600, Math.max(delayMin, campaign.delay_max));
    const dailyLimit = clampInt(body.dailyLimit, 0, 100000, campaign.daily_limit);
    const scheduledAt =
      body.scheduledAt !== undefined ? toSqlTime(body.scheduledAt) : campaign.scheduled_at;

    await db
      .prepare(
        `UPDATE blast_campaigns
         SET name = ?, body = ?, delay_min = ?, delay_max = ?, daily_limit = ?,
             scheduled_at = ?, updated_at = ${NOW_SQL}
         WHERE id = ?`
      )
      .run(name, message, delayMin, delayMax, dailyLimit, scheduledAt, campaign.id);
    res.json({ item: await presentCampaign(await getCampaign(campaign.id)) });
  })
);

router.post(
  '/campaigns/:id/recipients',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { campaign, device } = await loadCampaign(req, req.params.id);
    ensureManage(req, device);
    if (campaign.status !== 'draft') {
      throw new ApiError(409, 'CAMPAIGN_LOCKED', 'Penerima hanya bisa ditambah pada campaign draft.');
    }
    const recipients = parseRecipientInput(req.body?.recipients ?? req.body?.recipientsText ?? req.body?.numbers);
    if (!recipients.length) throw new ApiError(400, 'RECIPIENTS_REQUIRED', 'Tidak ada penerima valid.');

    let added = 0;
    for (const recipient of recipients) {
      const exists = await db
        .prepare('SELECT id FROM blast_recipients WHERE campaign_id = ? AND chat_id = ?')
        .get(campaign.id, recipient.chatId);
      if (exists) continue;
      await db
        .prepare(
          `INSERT INTO blast_recipients (id, campaign_id, chat_id, number, name, status)
           VALUES (?, ?, ?, ?, ?, 'pending')`
        )
        .run(newId('br'), campaign.id, recipient.chatId, recipient.number, recipient.name);
      added += 1;
    }
    res.json({ added, item: await presentCampaign(await getCampaign(campaign.id)) });
  })
);

router.post(
  '/campaigns/:id/start',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { campaign, device } = await loadCampaign(req, req.params.id);
    ensureManage(req, device);
    if (campaign.status === 'running') return res.json({ item: await presentCampaign(campaign) });
    if (campaign.status === 'completed' || campaign.status === 'canceled') {
      throw new ApiError(409, 'CAMPAIGN_LOCKED', 'Campaign yang sudah selesai/dibatalkan tidak bisa dijalankan ulang.');
    }
    try {
      const updated = await startCampaign(campaign);
      res.json({ item: await presentCampaign(updated) });
    } catch (e) {
      throw new ApiError(400, 'BLAST_START_FAILED', e.message || 'Campaign gagal dijalankan.');
    }
  })
);

router.post(
  '/campaigns/:id/pause',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { campaign, device } = await loadCampaign(req, req.params.id);
    ensureManage(req, device);
    if (campaign.status !== 'running') {
      throw new ApiError(409, 'CAMPAIGN_NOT_RUNNING', 'Campaign tidak sedang berjalan.');
    }
    res.json({ item: await presentCampaign(await pauseCampaign(campaign)) });
  })
);

router.post(
  '/campaigns/:id/resume',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { campaign, device } = await loadCampaign(req, req.params.id);
    ensureManage(req, device);
    if (!['paused', 'draft'].includes(campaign.status)) {
      throw new ApiError(409, 'CAMPAIGN_NOT_PAUSED', 'Campaign tidak dalam keadaan bisa dilanjutkan.');
    }
    try {
      res.json({ item: await presentCampaign(await resumeCampaign(campaign)) });
    } catch (e) {
      throw new ApiError(400, 'BLAST_START_FAILED', e.message || 'Campaign gagal dilanjutkan.');
    }
  })
);

router.post(
  '/campaigns/:id/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { campaign, device } = await loadCampaign(req, req.params.id);
    ensureManage(req, device);
    if (!ACTIVE_STATUSES.includes(campaign.status)) {
      throw new ApiError(409, 'CAMPAIGN_NOT_ACTIVE', 'Campaign sudah tidak aktif.');
    }
    res.json({ item: await presentCampaign(await cancelCampaign(campaign)) });
  })
);

router.post(
  '/campaigns/:id/retry-failed',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { campaign, device } = await loadCampaign(req, req.params.id);
    ensureManage(req, device);
    res.json({ item: await presentCampaign(await retryFailed(campaign)) });
  })
);

/** Kirim satu pesan uji ke nomor tertentu (tidak menambah penerima campaign). */
router.post(
  '/campaigns/:id/test',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { campaign, device } = await loadCampaign(req, req.params.id);
    ensureManage(req, device);
    const target = String(req.body?.number ?? req.body?.chatId ?? '').trim();
    const chatId = normalizeChatId(target);
    if (!target || !chatId) throw new ApiError(400, 'INVALID_NUMBER', 'Nomor tujuan uji wajib valid.');
    const number = numberFromTarget(chatId);
    const rendered = renderTemplate(campaign.body || '', {
      name: String(req.body?.name || 'Tes Blast').trim(),
      number,
    });
    const isMedia = campaign.message_type !== 'text';
    const message = await enqueueMessage({
      device,
      number,
      chatId,
      type: campaign.message_type,
      body: isMedia ? '' : rendered,
      caption: isMedia ? rendered : '',
      mediaPath: isMedia ? campaign.media_path : null,
      mediaMime: isMedia ? campaign.media_mime : null,
      mediaSize: isMedia ? campaign.media_size : null,
      fileName: isMedia ? campaign.file_name : null,
      source: 'rest_api',
      idempotencyKey: `blast-test-${campaign.id}-${Date.now()}`,
    });
    res.status(202).json({ id: message.id, status: message.status, chatId, number });
  })
);

router.delete(
  '/campaigns/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { campaign, device } = await loadCampaign(req, req.params.id);
    ensureManage(req, device);
    if (!['draft', 'canceled', 'completed'].includes(campaign.status)) {
      throw new ApiError(409, 'CAMPAIGN_ACTIVE', 'Batalkan campaign dulu sebelum menghapus.');
    }
    await db.prepare('DELETE FROM blast_recipients WHERE campaign_id = ?').run(campaign.id);
    await db.prepare('DELETE FROM blast_campaigns WHERE id = ?').run(campaign.id);
    res.json({ deleted: true });
  })
);

module.exports = router;
