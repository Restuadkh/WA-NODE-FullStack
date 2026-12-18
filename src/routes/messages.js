'use strict';

const express = require('express');
const multer = require('multer');
const { db } = require('../db');
const { requireAuthOrToken, requireScope, canAccessDevice } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const { enqueueMessage } = require('../services/messages/messageQueue');
const { saveMedia, MAX_SIZE } = require('../services/media/storage');
const { normalizeChatId, numberFromTarget, chatUser, chatServer } = require('../utils/chatId');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SIZE },
});

const router = express.Router();

function getDevice(id) {
  return db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
}

function ensureDeviceAccess(req, deviceId) {
  const device = getDevice(deviceId);
  if (!device) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device tidak ditemukan.');
  if (!canAccessDevice(device, req.user)) {
    throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke device ini.');
  }
  return device;
}

router.post(
  '/text',
  requireAuthOrToken,
  requireScope('messages:send'),
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const { deviceId, text, idempotencyKey } = body;
    const rawTarget = body.chatId ?? body.jid ?? body.to ?? body.number;
    const chatId = normalizeChatId(
      body.chatId ?? body.jid ?? body.to,
      body.number
    );
    if (!deviceId || !rawTarget || !chatId || !text) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'deviceId, chatId/number, dan text wajib diisi.');
    }
    const device = ensureDeviceAccess(req, deviceId);
    const message = enqueueMessage({
      device,
      number: String(body.number || numberFromTarget(chatId)).trim(),
      chatId,
      type: 'text',
      body: String(text),
      source: 'rest_api',
      idempotencyKey: idempotencyKey || null,
    });
    res.status(202).json({
      id: message.id,
      deviceId: device.id,
      number: message.number,
      chatId: message.chat_id || chatId,
      status: message.status,
      note: 'Pesan masuk antrean. Status nanti update ke sent/delivered/read.',
    });
  })
);

router.post(
  '/media',
  requireAuthOrToken,
  requireScope('messages:send'),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const { deviceId, number, type, caption, idempotencyKey } = body;
    const rawTarget = body.chatId ?? body.jid ?? body.to ?? number;
    const chatId = normalizeChatId(
      body.chatId ?? body.jid ?? body.to,
      number
    );
    if (!deviceId || !rawTarget || !chatId || !type) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'deviceId, chatId/number, dan type wajib diisi.');
    }
    const device = ensureDeviceAccess(req, deviceId);
    const media = await saveMedia({ deviceId, type, file: req.file });
    const message = enqueueMessage({
      device,
      number: String(number || numberFromTarget(chatId)).trim(),
      chatId,
      type,
      caption: caption || '',
      mediaPath: media.mediaPath,
      mediaMime: media.mediaMime,
      mediaSize: media.mediaSize,
      fileName: media.fileName,
      source: 'rest_api',
      idempotencyKey: idempotencyKey || null,
    });
    res.status(202).json({
      id: message.id,
      deviceId: device.id,
      number: message.number,
      chatId: message.chat_id || chatId,
      type,
      status: message.status,
      media,
      note: 'Pesan media masuk antrean. Status nanti update ke sent/delivered/read.',
    });
  })
);

/**
 * Lengkapi baris pesan dengan nomor + nama tampilan:
 *   - chat @lid : resolve nomor asli (PN) + nama dari `lid_map`
 *   - chat pribadi PN : ambil nama notify/kontak dari `lid_map`
 *   - chat grup/newsletter : ambil subjek grup dari `wa_groups`
 * Semua data diambil live dari DB supaya update kontak/grup dari notifikasi
 * Meta langsung terlihat di daftar percakapan.
 */
function decorateMessageRows(rows) {
  const list = Array.isArray(rows) ? rows : [rows];
  const cache = new Map();
  const findLidByLid = db.prepare(
    'SELECT number, notify_name, contact_name FROM lid_map WHERE device_id = ? AND lid = ?'
  );
  const findLidByNumber = db.prepare(
    `SELECT number, notify_name, contact_name FROM lid_map
     WHERE device_id = ? AND number = ?
     ORDER BY updated_at DESC LIMIT 1`
  );
  const findGroup = db.prepare('SELECT subject FROM wa_groups WHERE device_id = ? AND group_id = ?');

  const contactFrom = (mapped) => {
    if (!mapped) return { number: null, name: null };
    return {
      number: mapped.number || null,
      name: mapped.contact_name || mapped.notify_name || null,
    };
  };

  const decorated = list.map((row) => {
    if (!row) return row;
    const server = chatServer(row.chat_id || '');
    let displayNumber = row.number;
    let displayName = null;
    let senderDisplayNumber = null;
    let senderDisplayName = null;

    if (server === 'g.us' || server === 'newsletter') {
      const groupId = row.chat_id || (row.number ? `${row.number}@${server}` : '');
      if (groupId) {
        const key = `g:${row.device_id}:${groupId}`;
        if (!cache.has(key)) {
          let found = findGroup.get(row.device_id, groupId);
          if (!found && row.number) {
            found = findGroup.get(row.device_id, `${row.number}@${server}`);
          }
          cache.set(key, found || null);
        }
        displayName = cache.get(key)?.subject || null;
      }
      displayNumber = row.number || chatUser(groupId);

      // Pengirim pesan grup: resolve LID -> nomor asli + nama kontak/notify.
      const senderJid = row.sender_jid || '';
      let senderLid = row.sender_lid || null;
      let senderNumber = row.sender_number || null;
      if (!senderLid && /@(lid|hosted\.lid)$/i.test(senderJid)) senderLid = chatUser(senderJid);
      if (!senderNumber && /@(s\.whatsapp\.net|c\.us)$/i.test(senderJid)) {
        senderNumber = chatUser(senderJid);
      }
      let mapped = null;
      if (senderLid) {
        const key = `l:${row.device_id}:${senderLid}`;
        if (!cache.has(key)) cache.set(key, findLidByLid.get(row.device_id, senderLid) || null);
        mapped = cache.get(key);
      }
      if (!mapped && senderNumber) {
        const key = `n:${row.device_id}:${senderNumber}`;
        if (!cache.has(key)) cache.set(key, findLidByNumber.get(row.device_id, senderNumber) || null);
        mapped = cache.get(key);
      }
      const info = contactFrom(mapped);
      if (!senderNumber && info.number) senderNumber = info.number;
      senderDisplayName = info.name || row.sender_name || null;
      if (!senderNumber && senderLid) senderNumber = senderLid;
      if (!senderNumber && senderJid) senderNumber = chatUser(senderJid) || null;
      senderDisplayNumber = senderNumber || null;
    } else if (server === 'lid' || server === 'hosted.lid') {
      const lid = chatUser(row.chat_id) || '';
      let mapped = null;
      if (lid) {
        const key = `l:${row.device_id}:${lid}`;
        if (!cache.has(key)) cache.set(key, findLidByLid.get(row.device_id, lid) || null);
        mapped = cache.get(key);
      }
      if (!mapped && row.number && row.number !== lid) {
        const key = `n:${row.device_id}:${row.number}`;
        if (!cache.has(key)) cache.set(key, findLidByNumber.get(row.device_id, row.number) || null);
        mapped = cache.get(key);
      }
      const info = contactFrom(mapped);
      if (info.number) displayNumber = info.number;
      if (info.name) displayName = info.name;
    } else {
      const number = row.number || chatUser(row.chat_id);
      if (number) {
        const key = `n:${row.device_id}:${number}`;
        if (!cache.has(key)) cache.set(key, findLidByNumber.get(row.device_id, number) || null);
        const info = contactFrom(cache.get(key));
        if (info.name) displayName = info.name;
        if (info.number) displayNumber = info.number;
      }
    }

    return {
      ...row,
      display_number: displayNumber || row.number,
      display_name: displayName,
      sender_display_number: senderDisplayNumber,
      sender_display_name: senderDisplayName,
    };
  });
  return Array.isArray(rows) ? decorated : decorated[0];
}

/**
 * Syarat SQL untuk "pesan punya isi": ada teks, caption, file media, atau
 * tipenya memang media (walau unduhan file gagal). Pesan yang tidak punya
 * isi apa pun (mis. reaction/protocol/tipe yang belum didukung) disembunyikan
 * supaya tidak muncul sebagai bubble kosong.
 */
const HAS_CONTENT_SQL = `(
  TRIM(COALESCE(body, ''), ' ' || char(9) || char(10) || char(13)) <> ''
  OR TRIM(COALESCE(caption, ''), ' ' || char(9) || char(10) || char(13)) <> ''
  OR TRIM(COALESCE(media_path, '')) <> ''
  OR type IN ('image', 'video', 'audio', 'document')
)`;

function buildMessageWhere(req, { deviceId, status, number, chatId, includeEmpty } = {}) {
  if (deviceId) {
    ensureDeviceAccess(req, deviceId);
  }

  const accessibleDevices = db
    .prepare(
      `SELECT id FROM devices
       WHERE owner_user_id = ? OR shared_with_user_id = ?`
    )
    .all(req.user.id, req.user.id)
    .map((d) => d.id);

  const where = [];
  const params = [];
  if (req.user.role === 'admin') {
    if (deviceId) {
      where.push('device_id = ?');
      params.push(deviceId);
    }
  } else if (deviceId) {
    if (!accessibleDevices.includes(deviceId)) {
      throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke device ini.');
    }
    where.push('device_id = ?');
    params.push(deviceId);
  } else {
    where.push(`device_id IN (${accessibleDevices.map(() => '?').join(',') || "''"})`);
    params.push(...accessibleDevices);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (number) {
    where.push('number = ?');
    params.push(String(number).trim());
  }
  if (chatId) {
    const normalized = normalizeChatId(chatId);
    where.push("COALESCE(NULLIF(chat_id, ''), number) = ?");
    params.push(normalized || String(chatId).trim());
  }
  // Default: sembunyikan pesan tanpa isi. `?includeEmpty=1` untuk debugging.
  if (String(includeEmpty || '') !== '1') {
    where.push(HAS_CONTENT_SQL);
  }
  return { whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

router.get(
  '/',
  requireAuthOrToken,
  requireScope('messages:read'),
  asyncHandler(async (req, res) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 20)));
    const { whereSql, params } = buildMessageWhere(req, {
      deviceId: req.query.deviceId,
      status: req.query.status,
      number: req.query.number,
      chatId: req.query.chatId,
      includeEmpty: req.query.includeEmpty,
    });
    const order = String(req.query.order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    const total = db.prepare(`SELECT COUNT(*) as c FROM messages ${whereSql}`).get(...params).c;
    const rows = db
      .prepare(`SELECT * FROM messages ${whereSql} ORDER BY created_at ${order}, id ${order} LIMIT ? OFFSET ?`)
      .all(...params, limit, (page - 1) * limit);
    const items = decorateMessageRows(rows);

    res.json({ items, total, page, limit });
  })
);

// Ringkasan percakapan per nomor (pesan terakhir + jumlah pesan) untuk daftar
// chat di halaman Messages. Dipisahkan dari daftar pesan supaya tiap chat
// bisa memuat pesannya sendiri tanpa mencampur data antarnomor.
router.get(
  '/conversations',
  requireAuthOrToken,
  requireScope('messages:read'),
  asyncHandler(async (req, res) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 200)));
    const { whereSql, params } = buildMessageWhere(req, {
      deviceId: req.query.deviceId,
      includeEmpty: req.query.includeEmpty,
    });
    const chatKey = "COALESCE(NULLIF(m.chat_id, ''), m.number)";
    const rows = db
      .prepare(
        `SELECT * FROM (
           SELECT m.*,
             ROW_NUMBER() OVER (PARTITION BY ${chatKey} ORDER BY m.created_at DESC, m.id DESC) AS rn,
             COUNT(*) OVER (PARTITION BY ${chatKey}) AS message_count
           FROM messages m ${whereSql}
         ) WHERE rn = 1
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      )
      .all(...params, limit);
    const enriched = decorateMessageRows(rows);
    const items = enriched.map((r) => ({
      chatId: r.chat_id || r.number,
      number: r.number,
      displayNumber: r.display_number || r.number,
      displayName: r.display_name || null,
      last: r,
      count: r.message_count,
    }));
    res.json({ items, total: items.length });
  })
);

router.get(
  '/summary',
  requireAuthOrToken,
  requireScope('messages:read'),
  asyncHandler(async (req, res) => {
    const { whereSql, params } = buildMessageWhere(req, {
      deviceId: req.query.deviceId,
      includeEmpty: req.query.includeEmpty,
    });
    const row = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN direction = 'in' THEN 1 ELSE 0 END) AS masuk,
           SUM(CASE WHEN direction = 'out' THEN 1 ELSE 0 END) AS keluar,
           SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS gagal
         FROM messages ${whereSql}`
      )
      .get(...params);
    res.json({
      total: row.total || 0,
      masuk: row.masuk || 0,
      keluar: row.keluar || 0,
      pending: row.pending || 0,
      gagal: row.gagal || 0,
    });
  })
);

router.get(
  '/:id',
  requireAuthOrToken,
  requireScope('messages:read'),
  asyncHandler(async (req, res) => {
    const message = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
    if (!message) throw new ApiError(404, 'MESSAGE_NOT_FOUND', 'Pesan tidak ditemukan.');
    const device = getDevice(message.device_id);
    if (!canAccessDevice(device, req.user)) {
      throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke pesan ini.');
    }
    res.json({ item: decorateMessageRows(message) });
  })
);

module.exports = router;
