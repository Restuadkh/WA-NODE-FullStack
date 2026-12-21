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

async function ensureDeviceAccess(req, deviceId) {
  const device = await getDevice(deviceId);
  if (!device) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device tidak ditemukan.');
  if (!canAccessDevice(device, req.user)) {
    throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke device ini.');
  }
  return device;
}

/**
 * Siapkan snapshot pesan yang dikutip untuk balasan (reply).
 * `replyToId` adalah ID pesan lokal di tabel `messages`.
 */
async function resolveReplyQuote(deviceId, chatId, replyToId) {
  if (!replyToId) return null;
  const orig = await db.prepare('SELECT * FROM messages WHERE id = ?').get(String(replyToId));
  if (!orig || orig.device_id !== deviceId) {
    throw new ApiError(400, 'REPLY_NOT_FOUND', 'Pesan yang ingin dibalas tidak ditemukan di device ini.');
  }
  const origChat = normalizeChatId(orig.chat_id, orig.number) || orig.chat_id || orig.number;
  if (origChat !== chatId) {
    throw new ApiError(400, 'REPLY_CHAT_MISMATCH', 'Pesan yang dibalas berasal dari percakapan lain.');
  }
  if (!orig.wa_message_id) {
    throw new ApiError(
      400,
      'REPLY_NOT_SENT',
      'Pesan yang dibalas belum punya ID WhatsApp (masih pending/gagal). Tunggu terkirim dulu.'
    );
  }
  const isGroupChat = /@(g\.us|newsletter)$/i.test(origChat);
  const [decoratedOrig] = await decorateMessageRows([orig]);
  const senderName =
    orig.direction === 'out'
      ? 'Anda'
      : decoratedOrig.sender_display_name ||
        decoratedOrig.sender_display_number ||
        decoratedOrig.display_name ||
        decoratedOrig.display_number ||
        orig.sender_name ||
        orig.sender_number ||
        null;
  return {
    waMessageId: orig.wa_message_id,
    fromMe: orig.direction === 'out',
    senderJid: isGroupChat ? orig.sender_jid || orig.sender_number || null : null,
    senderName,
    type: orig.type || 'text',
    body: orig.body || orig.caption || '',
    mediaMime: orig.media_mime || null,
    fileName: orig.media_path ? String(orig.media_path).split(/[\\/]/).pop() : null,
  };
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
    const device = await ensureDeviceAccess(req, deviceId);
    const quote = await resolveReplyQuote(
      deviceId,
      chatId,
      body.replyToId ?? body.replyTo ?? body.quotedMessageId
    );
    const message = await enqueueMessage({
      device,
      number: String(body.number || numberFromTarget(chatId)).trim(),
      chatId,
      type: 'text',
      body: String(text),
      source: 'rest_api',
      idempotencyKey: idempotencyKey || null,
      quote,
    });
    res.status(202).json({
      id: message.id,
      deviceId: device.id,
      number: message.number,
      chatId: message.chat_id || chatId,
      jid: message.chat_id || chatId,
      // Alias ID pesan WhatsApp (format 3EB0...). Saat masih pending nilainya
      // null sampai worker selesai mengirim; pantau lewat GET /messages?chatid=.
      chatid: message.wa_message_id || null,
      waMessageId: message.wa_message_id || null,
      status: message.status,
      idempotentReplay: Boolean(message.idempotentReplay),
      note: message.idempotentReplay
        ? 'Request idempotent: pesan dengan idempotencyKey ini sudah pernah masuk. Tidak ada pesan baru yang dibuat atau dikirim.'
        : 'Pesan masuk antrean. Status nanti update ke sent/delivered/read.',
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
    const device = await ensureDeviceAccess(req, deviceId);
    const quote = await resolveReplyQuote(
      deviceId,
      chatId,
      body.replyToId ?? body.replyTo ?? body.quotedMessageId
    );
    const media = await saveMedia({ deviceId, type, file: req.file });
    const message = await enqueueMessage({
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
      quote,
    });
    res.status(202).json({
      id: message.id,
      deviceId: device.id,
      number: message.number,
      chatId: message.chat_id || chatId,
      jid: message.chat_id || chatId,
      chatid: message.wa_message_id || null,
      waMessageId: message.wa_message_id || null,
      type,
      status: message.status,
      media,
      idempotentReplay: Boolean(message.idempotentReplay),
      note: message.idempotentReplay
        ? 'Request idempotent: pesan dengan idempotencyKey ini sudah pernah masuk. Tidak ada pesan baru yang dibuat atau dikirim.'
        : 'Pesan media masuk antrean. Status nanti update ke sent/delivered/read.',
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
async function decorateMessageRows(rows) {
  const list = Array.isArray(rows) ? rows : [rows];
  const cache = new Map();
  const cached = async (key, loader) => {
    if (!cache.has(key)) cache.set(key, await loader());
    return cache.get(key);
  };
  const findLidByLid = (deviceId, lid) =>
    db
      .prepare('SELECT number, notify_name, contact_name FROM lid_map WHERE device_id = ? AND lid = ?')
      .get(deviceId, lid);
  const findLidByNumber = (deviceId, number) =>
    db
      .prepare(
        `SELECT number, notify_name, contact_name FROM lid_map
         WHERE device_id = ? AND number = ?
         ORDER BY updated_at DESC LIMIT 1`
      )
      .get(deviceId, number);
  const findGroup = (deviceId, groupId) =>
    db.prepare('SELECT subject FROM wa_groups WHERE device_id = ? AND group_id = ?').get(deviceId, groupId);

  const contactFrom = (mapped) => {
    if (!mapped) return { number: null, name: null };
    return {
      number: mapped.number || null,
      name: mapped.contact_name || mapped.notify_name || null,
    };
  };

  const decorated = [];
  for (const row of list) {
    if (!row) {
      decorated.push(row);
      continue;
    }
    const server = chatServer(row.chat_id || '');
    let displayNumber = row.number;
    let displayName = null;
    let senderDisplayNumber = null;
    let senderDisplayName = null;

    if (server === 'g.us' || server === 'newsletter') {
      const groupId = row.chat_id || (row.number ? `${row.number}@${server}` : '');
      if (groupId) {
        const key = `g:${row.device_id}:${groupId}`;
        const found = await cached(key, async () => {
          let group = await findGroup(row.device_id, groupId);
          if (!group && row.number) {
            group = await findGroup(row.device_id, `${row.number}@${server}`);
          }
          return group || null;
        });
        displayName = found?.subject || null;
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
        mapped = await cached(key, () => findLidByLid(row.device_id, senderLid));
      }
      if (!mapped && senderNumber) {
        const key = `n:${row.device_id}:${senderNumber}`;
        mapped = await cached(key, () => findLidByNumber(row.device_id, senderNumber));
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
        mapped = await cached(key, () => findLidByLid(row.device_id, lid));
      }
      if (!mapped && row.number && row.number !== lid) {
        const key = `n:${row.device_id}:${row.number}`;
        mapped = await cached(key, () => findLidByNumber(row.device_id, row.number));
      }
      const info = contactFrom(mapped);
      if (info.number) displayNumber = info.number;
      if (info.name) displayName = info.name;
    } else {
      const number = row.number || chatUser(row.chat_id);
      if (number) {
        const key = `n:${row.device_id}:${number}`;
        const mapped = await cached(key, () => findLidByNumber(row.device_id, number));
        const info = contactFrom(mapped);
        if (info.name) displayName = info.name;
        if (info.number) displayNumber = info.number;
      }
    }

    // Resolve identitas pengutus pesan yang dikutip (reply) supaya label
    // pengirim kutipan tetap benar, termasuk untuk peserta grup.
    let quotedSenderDisplayName = null;
    let quotedSenderDisplayNumber = null;
    if (row.quoted_wa_message_id) {
      if (row.quoted_from_me) {
        quotedSenderDisplayName = 'Anda';
      } else {
        const qj = row.quoted_sender_jid || '';
        let mappedQuote = null;
        if (/@(lid|hosted\.lid)$/i.test(qj)) {
          const qlid = chatUser(qj);
          const key = `l:${row.device_id}:${qlid}`;
          mappedQuote = await cached(key, () => findLidByLid(row.device_id, qlid));
        } else if (/@(s\.whatsapp\.net|c\.us)$/i.test(qj)) {
          const qnum = chatUser(qj);
          const key = `n:${row.device_id}:${qnum}`;
          mappedQuote = await cached(key, () => findLidByNumber(row.device_id, qnum));
          if (!mappedQuote) {
            mappedQuote = { number: qnum, notify_name: null, contact_name: null };
          }
        }
        const qInfo = contactFrom(mappedQuote);
        quotedSenderDisplayName = qInfo.name || row.quoted_sender_name || null;
        quotedSenderDisplayNumber = qInfo.number || null;
        if (!quotedSenderDisplayName && !quotedSenderDisplayNumber) {
          quotedSenderDisplayName = displayName || null;
          quotedSenderDisplayNumber = displayNumber || null;
        }
      }
    }

    decorated.push({
      ...row,
      chatid: row.wa_message_id || row.id,
      jid: row.chat_id || row.number || null,
      from_me: row.direction === 'out',
      display_number: displayNumber || row.number,
      display_name: displayName,
      sender_display_number: senderDisplayNumber,
      sender_display_name: senderDisplayName,
      quoted_sender_display_name: quotedSenderDisplayName,
      quoted_sender_display_number: quotedSenderDisplayNumber,
    });
  }
  return Array.isArray(rows) ? decorated : decorated[0];
}

/**
 * Syarat SQL untuk "pesan punya isi": ada teks, caption, file media, atau
 * tipenya memang media (walau unduhan file gagal). Pesan yang tidak punya
 * isi apa pun (mis. reaction/protocol/tipe yang belum didukung) disembunyikan
 * supaya tidak muncul sebagai bubble kosong.
 * Ekspresi ini kompatibel SQLite & MySQL (REPLACE + TRIM satu argumen).
 */
const HAS_CONTENT_SQL = `(
  TRIM(REPLACE(REPLACE(REPLACE(COALESCE(body, ''), CHAR(9), ' '), CHAR(10), ' '), CHAR(13), ' ')) <> ''
  OR TRIM(REPLACE(REPLACE(REPLACE(COALESCE(caption, ''), CHAR(9), ' '), CHAR(10), ' '), CHAR(13), ' ')) <> ''
  OR TRIM(COALESCE(media_path, '')) <> ''
  OR type IN ('image', 'video', 'audio', 'document')
)`;

async function buildMessageWhere(req, { deviceId, status, number, chatId, chatid, includeEmpty } = {}) {
  if (deviceId) {
    await ensureDeviceAccess(req, deviceId);
  }

  const accessibleDevices = (
    await db
      .prepare(
        `SELECT id FROM devices
         WHERE owner_user_id = ? OR shared_with_user_id = ?`
      )
      .all(req.user.id, req.user.id)
  ).map((d) => d.id);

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
  if (chatid) {
    const value = String(chatid).trim();
    where.push('(wa_message_id = ? OR id = ?)');
    params.push(value, value);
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
    const { whereSql, params } = await buildMessageWhere(req, {
      deviceId: req.query.deviceId,
      status: req.query.status,
      number: req.query.number,
      chatId: req.query.chatId,
      chatid: req.query.chatid,
      includeEmpty: req.query.includeEmpty,
    });
    const order = String(req.query.order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    const total = (await db.prepare(`SELECT COUNT(*) as c FROM messages ${whereSql}`).get(...params)).c;
    const rows = await db
      .prepare(`SELECT * FROM messages ${whereSql} ORDER BY created_at ${order}, id ${order} LIMIT ? OFFSET ?`)
      .all(...params, limit, (page - 1) * limit);
    const items = await decorateMessageRows(rows);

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
    const { whereSql, params } = await buildMessageWhere(req, {
      deviceId: req.query.deviceId,
      includeEmpty: req.query.includeEmpty,
    });
    const chatKey = "COALESCE(NULLIF(m.chat_id, ''), m.number)";
    const rows = await db
      .prepare(
        `SELECT * FROM (
           SELECT m.*,
             ROW_NUMBER() OVER (PARTITION BY ${chatKey} ORDER BY m.created_at DESC, m.id DESC) AS rn,
             COUNT(*) OVER (PARTITION BY ${chatKey}) AS message_count
           FROM messages m ${whereSql}
         ) t WHERE rn = 1
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      )
      .all(...params, limit);
    const enriched = await decorateMessageRows(rows);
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
    const { whereSql, params } = await buildMessageWhere(req, {
      deviceId: req.query.deviceId,
      includeEmpty: req.query.includeEmpty,
    });
    const row = await db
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
      total: Number(row.total || 0),
      masuk: Number(row.masuk || 0),
      keluar: Number(row.keluar || 0),
      pending: Number(row.pending || 0),
      gagal: Number(row.gagal || 0),
    });
  })
);

router.get(
  '/:id',
  requireAuthOrToken,
  requireScope('messages:read'),
  asyncHandler(async (req, res) => {
    const message = await db
      .prepare('SELECT * FROM messages WHERE id = ? OR wa_message_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(req.params.id, req.params.id);
    if (!message) throw new ApiError(404, 'MESSAGE_NOT_FOUND', 'Pesan tidak ditemukan.');
    const device = await getDevice(message.device_id);
    if (!canAccessDevice(device, req.user)) {
      throw new ApiError(403, 'DEVICE_FORBIDDEN', 'Tidak punya akses ke pesan ini.');
    }
    res.json({ item: await decorateMessageRows(message) });
  })
);

module.exports = router;
