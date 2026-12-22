'use strict';

/**
 * Endpoint internal yang dipakai proses WhatsApp per-device untuk melapor ke
 * controller: pesan masuk, perubahan status (ACK), dan event koneksi.
 *
 * Autentikasi: header `X-Device-Token` harus sama dengan token device yang
 * tersimpan (terenkripsi) di DB. Body wajib memuat `deviceId`.
 */

const crypto = require('crypto');
const express = require('express');
const { db, NOW_SQL } = require('../db');
const { newId } = require('../utils/crypto');
const { ApiError, asyncHandler } = require('../utils/errors');
const { decryptDeviceToken } = require('../services/pm2/deviceProcess');
const { deliverWebhook } = require('../services/webhook/webhookService');
const { logEvent } = require('../services/logs/logger');
const { normalizeChatId, numberFromTarget, chatServer } = require('../utils/chatId');
const { rememberEarlyStatus } = require('../services/messages/messageQueue');

const router = express.Router();

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function requireDeviceToken(req, res, next) {
  const deviceId = (req.body || {}).deviceId || req.query.deviceId;
  if (!deviceId) return next(new ApiError(400, 'DEVICE_ID_REQUIRED', 'deviceId wajib diisi.'));

  try {
    const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
    if (!device) return next(new ApiError(404, 'DEVICE_NOT_FOUND', 'Device tidak ditemukan.'));

    const header = req.headers['x-device-token'];
    let expected = '';
    try {
      expected = decryptDeviceToken(device);
    } catch {
      return next(new ApiError(500, 'TOKEN_DECRYPT_FAILED', 'Token device tidak bisa dibaca.'));
    }
    if (!expected || !safeEqual(header, expected)) {
      return next(new ApiError(401, 'UNAUTHORIZED', 'Device token tidak valid.'));
    }
    req.device = device;
    return next();
  } catch (e) {
    return next(e);
  }
}

/** Ambil bagian user dari JID/nomor: "62812:3@s.whatsapp.net" -> "62812". */
function jidUser(value) {
  return String(value || '')
    .split('@')[0]
    .split(':')[0]
    .replace(/[^0-9]/g, '');
}

function cleanName(value) {
  if (value === undefined || value === null) return null;
  const name = String(value).trim().slice(0, 200);
  return name || null;
}

/**
 * Simpan/update satu baris `lid_map` untuk device:
 *   - lid <-> number (mapping)
 *   - notifyName  (pushName yang dipakai kontak sendiri di WA)
 *   - contactName (nama dari buku kontak HP / contacts.upsert)
 *
 * Bisa menerima hanya lid, hanya number, atau keduanya. Kalau dua baris
 * (satu ber-LID, satu ber-nomor) ternyata orang yang sama, keduanya digabung
 * jadi satu baris.
 */
async function upsertLidContact(deviceId, { lid: lidRaw, number: numberRaw, notifyName, contactName }) {
  let lid = jidUser(lidRaw) || null;
  let number = jidUser(numberRaw) || null;
  // LID yang belum ter-resolve bisa terbaca sebagai nomor (number == lid).
  // Jangan anggap itu nomor asli.
  if (lid && number && lid === number) number = null;
  if (!lid && !number) return false;

  const cName = cleanName(contactName);
  const nName = cleanName(notifyName);

  return db.transaction(async (tx) => {
    let byLid = lid
      ? await tx.prepare('SELECT * FROM lid_map WHERE device_id = ? AND lid = ?').get(deviceId, lid)
      : null;
    let byNumber = number
      ? await tx.prepare('SELECT * FROM lid_map WHERE device_id = ? AND number = ?').get(deviceId, number)
      : null;

    // Sudah ada dua baris terpisah (mis. kontak HP tersimpan pakai nomor,
    // sedangkan mapping LID tersimpan pakai LID) -> gabung ke baris tertua.
    if (byLid && byNumber && byLid.id !== byNumber.id) {
      const keep = byLid.id < byNumber.id ? byLid : byNumber;
      const drop = keep === byLid ? byNumber : byLid;
      const mergedContact = byLid.contact_name || byNumber.contact_name || null;
      const mergedNotify = byLid.notify_name || byNumber.notify_name || null;
      // Nilai dari laporan terbaru diprioritaskan (mis. mapping yang dikoreksi).
      const mergedLid = lid || byLid.lid || byNumber.lid;
      const mergedNumber = number || byLid.number || byNumber.number;
      // Hapus dulu baris yang digabung supaya unique index (device_id, lid)
      // tidak bentrok saat baris `keep` di-update.
      await tx.prepare('DELETE FROM lid_map WHERE id = ?').run(drop.id);
      await tx
        .prepare(
          `UPDATE lid_map
           SET lid = ?, number = ?, contact_name = ?, notify_name = ?, updated_at = ${NOW_SQL}
           WHERE id = ?`
        )
        .run(mergedLid, mergedNumber, mergedContact, mergedNotify, keep.id);
      byLid = await tx.prepare('SELECT * FROM lid_map WHERE id = ?').get(keep.id);
      byNumber = null;
    }

    const existing = byLid || byNumber || null;
    if (existing) {
      await tx
        .prepare(
          `UPDATE lid_map
           SET lid = COALESCE(?, lid),
               number = COALESCE(?, number),
               notify_name = COALESCE(?, notify_name),
               contact_name = COALESCE(?, contact_name),
               updated_at = ${NOW_SQL}
           WHERE id = ?`
        )
        .run(lid, number, nName, cName, existing.id);
    } else {
      await tx
        .prepare(
          `INSERT INTO lid_map (device_id, lid, number, notify_name, contact_name, updated_at)
           VALUES (?, ?, ?, ?, ?, ${NOW_SQL})`
        )
        .run(deviceId, lid, number, nName, cName);
    }
    return true;
  });
}

/** Simpan/update mapping LID <-> nomor telepon untuk satu device. */
async function upsertLidMapping(deviceId, lidRaw, numberRaw) {
  const lid = jidUser(lidRaw);
  const number = jidUser(numberRaw);
  if (!lid || !number || lid === number) return false;
  return upsertLidContact(deviceId, { lid, number });
}

/** Baileys WAMessageStatus -> status internal. */
function mapAck(status) {
  switch (Number(status)) {
    case 0:
      return 'failed';
    case 1:
      return 'pending';
    case 2:
      return 'sent';
    case 3:
      return 'delivered';
    case 4:
    case 5:
      return 'read';
    default:
      return null;
  }
}

async function deliverAll(device, event, payload) {
  const jobs = [];
  for (const key of ['webhook1', 'webhook2']) {
    if (device[key]) {
      jobs.push(
        deliverWebhook({ device, event, payload, webhookKey: key }).catch((e) =>
          logEvent({
            deviceId: device.id,
            level: 'ERROR',
            source: 'webhook',
            category: 'webhook',
            message: `${key} gagal untuk ${event}`,
            detail: { error: e.message || String(e) },
          }).catch(() => {})
        )
      );
    }
  }
  await Promise.allSettled(jobs);
}

router.post(
  '/messages/incoming',
  requireDeviceToken,
  asyncHandler(async (req, res) => {
    const device = req.device;
    const body = req.body || {};
    let number = String(body.number || '').trim();
    const lid = jidUser(body.lid);
    // Kalau device belum berhasil resolve LID, coba pakai mapping lama di DB.
    if (!number && lid) {
      const mapped = await db
        .prepare('SELECT number FROM lid_map WHERE device_id = ? AND lid = ?')
        .get(device.id, lid);
      number = mapped?.number || lid;
    }
    const chatId = normalizeChatId(
      body.chatId ?? body.jid ?? body.remoteJid,
      number
    );
    if (!number && chatId) number = numberFromTarget(chatId);
    if (!number || !chatId) throw new ApiError(400, 'INVALID_NUMBER', 'number atau chatId wajib diisi.');
    const fromMe = Boolean(body.fromMe);
    const waMessageId = body.waMessageId || null;
    const isGroupChat = /@(g\.us|newsletter)$/i.test(chatId);
    // Identitas pengirim untuk pesan grup (participant). Pesan pribadi tidak perlu.
    let senderJid = isGroupChat ? cleanName(body.senderJid) : null;
    let senderName = isGroupChat ? cleanName(body.senderName ?? body.pushName) : null;
    let senderLid = isGroupChat ? jidUser(body.senderLid) || null : null;
    let senderNumber = isGroupChat ? jidUser(body.senderNumber) || null : null;
    if (isGroupChat && senderJid) {
      if (!senderLid && /@(lid|hosted\.lid)$/i.test(senderJid)) senderLid = jidUser(senderJid);
      if (!senderNumber && /@(s\.whatsapp\.net|c\.us)$/i.test(senderJid)) senderNumber = jidUser(senderJid);
    }
    if (senderLid && senderNumber && senderLid === senderNumber) senderLid = null;

    // Dedupe: pesan yang sama bisa dilaporkan ulang (retry webhook device /
    // echo pesan yang sudah dikirim lewat antrean REST API).
    if (waMessageId) {
      const existing = await db
        .prepare('SELECT * FROM messages WHERE device_id = ? AND wa_message_id = ?')
        .get(device.id, waMessageId);
      if (existing) {
        return res.status(200).json({ ok: true, duplicate: true, item: existing });
      }
    }

    // Pelajari mapping LID -> nomor + nama (notify/pushName) dari pesan masuk.
    // Untuk pesan grup/newsletter, jangan simpan ID grup sebagai kontak: yang
    // mengirim pushName adalah anggota grup, bukan grup itu sendiri.
    // Untuk fromMe, pushName adalah nama akun sendiri -> jangan menimpa nama kontak.
    const chatServerName = chatServer(chatId);
    if (chatServerName !== 'g.us' && chatServerName !== 'newsletter') {
      await upsertLidContact(device.id, {
        lid: body.lid,
        number: body.number,
        notifyName: fromMe ? null : body.pushName,
      });
    } else if (senderLid || senderNumber) {
      // Simpan/ajarkan kontak pengirim grup supaya nama + nomornya bisa
      // ditampilkan di percakapan (dan memperkaya mapping LID -> PN).
      await upsertLidContact(device.id, {
        lid: senderLid,
        number: senderNumber,
        notifyName: senderName,
      });
    }

    const direction = fromMe ? 'out' : 'in';
    const status = fromMe ? 'sent' : 'delivered';
    const id = newId('m');
    const quotedFromMe = Boolean(body.quotedFromMe);
    const quotedWaMessageId = cleanName(body.quotedWaMessageId);
    const quotedSenderJid = cleanName(body.quotedSenderJid);
    const quotedSenderName = quotedFromMe ? 'Anda' : cleanName(body.quotedSenderName);
    const quotedType = cleanName(body.quotedType);
    const quotedBody = body.quotedBody != null ? String(body.quotedBody).slice(0, 4000) : null;
    await db
      .prepare(
        `INSERT INTO messages
         (id, device_id, wa_message_id, number, chat_id, sender_jid, sender_number, sender_lid, sender_name,
          quoted_wa_message_id, quoted_from_me, quoted_sender_jid, quoted_sender_name, quoted_type, quoted_body,
          direction, source, type, body, media_path, media_mime, media_size, caption, status, ack_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pesan_murni', ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'out' THEN NULL ELSE ${NOW_SQL} END)`
      )
      .run(
        id,
        device.id,
        waMessageId,
        number,
        chatId,
        senderJid,
        senderNumber,
        senderLid,
        senderName,
        quotedWaMessageId,
        quotedFromMe ? 1 : 0,
        quotedSenderJid,
        quotedSenderName,
        quotedType,
        quotedBody,
        direction,
        body.type || 'text',
        body.body || '',
        body.mediaPath || null,
        body.mediaMime || null,
        body.mediaSize || null,
        body.caption || null,
        status,
        direction
      );

    const message = await db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
    await logEvent({
      deviceId: device.id,
      level: 'INFO',
      source: 'device',
      category: 'message',
      message: fromMe ? `Pesan keluar dari HP ke ${number}` : `Pesan masuk dari ${number}`,
      detail: {
        type: message.type,
        waMessageId: message.wa_message_id,
        chatId: message.chat_id,
        number: message.number,
        direction: message.direction,
        source: message.source,
        status: message.status,
        hasMedia: Boolean(message.media_path),
        fromMe,
        ...(senderNumber || senderLid || senderName
          ? { sender: { number: senderNumber, lid: senderLid, name: senderName } }
          : {}),
      },
    });

    // Auto-reply keyword: pesan masuk personal -> cek aturan -> balas via antrean.
    // Dijalankan tanpa menunggu supaya ingest tetap cepat.
    if (!fromMe && message.type === 'text') {
      require('../services/autoreply/autoReplyService')
        .maybeAutoReply(device, {
          chatId,
          number,
          body: message.body,
          senderNumber,
          fromMe,
        })
        .catch(() => {});
    }

    deliverAll(device, 'messages.upsert', message).catch(() => {});

    res.status(201).json({ ok: true, item: message });
  })
);

router.post(
  '/messages/status',
  requireDeviceToken,
  asyncHandler(async (req, res) => {
    const device = req.device;
    const body = req.body || {};
    const status = mapAck(body.status);
    if (!body.waMessageId || !status) {
      return res.json({ ok: true, updated: 0 });
    }

    const existing = await db
      .prepare('SELECT * FROM messages WHERE device_id = ? AND wa_message_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(device.id, body.waMessageId);
    if (!existing) {
      // ACK bisa tiba sebelum worker menyimpan wa_message_id. Simpan dulu
      // supaya status failed/delivered/read tidak hilang.
      rememberEarlyStatus(device.id, body.waMessageId, status);
      await logEvent({
        deviceId: device.id,
        level: status === 'failed' ? 'WARN' : 'INFO',
        source: 'device',
        category: 'message',
        message: `Status awal pesan ${body.waMessageId}: ${status} (sebelum pesan tercatat)`,
        detail: {
          waMessageId: body.waMessageId,
          status,
          rawStatus: body.status,
          early: true,
        },
      }).catch(() => {});
      return res.json({ ok: true, updated: 0, early: true });
    }

    const info = await db
      .prepare(
        `UPDATE messages
         SET status = ?, ack_at = CASE WHEN ? IN ('read','failed') THEN ${NOW_SQL} ELSE ack_at END
         WHERE device_id = ? AND wa_message_id = ?`
      )
      .run(status, status, device.id, body.waMessageId);

    if (info.changes > 0) {
      deliverAll(device, 'message.status', {
        waMessageId: body.waMessageId,
        status,
        previousStatus: existing.status,
        jid: existing.chat_id || null,
        fromMe: existing.direction === 'out',
        messageId: existing.id,
      }).catch(() => {});
      logEvent({
        deviceId: device.id,
        level: 'INFO',
        source: 'device',
        category: 'message',
        message: `Status pesan ${body.waMessageId} berubah: ${existing.status} -> ${status}`,
        detail: {
          type: existing.type,
          waMessageId: body.waMessageId,
          chatId: existing.chat_id,
          number: existing.number,
          previousStatus: existing.status,
          status,
          fromMe: existing.direction === 'out',
          messageId: existing.id,
        },
      }).catch(() => {});
    }
    res.json({ ok: true, updated: info.changes });
  })
);

/**
 * Laporan mapping LID <-> nomor dari proses device (event `lid-mapping.update`
 * Baileys atau hasil resolve pesan masuk). Body:
 *   { deviceId, mappings: [{ lid, number, notifyName?, contactName? }] }
 * atau { deviceId, lid, number }.
 */
router.post(
  '/lid-mapping',
  requireDeviceToken,
  asyncHandler(async (req, res) => {
    const device = req.device;
    const body = req.body || {};
    const pairs = Array.isArray(body.mappings)
      ? body.mappings
      : [{ lid: body.lid, number: body.number }];
    let updated = 0;
    for (const pair of pairs) {
      if (!pair) continue;
      const lid = jidUser(pair.lid);
      const number = jidUser(pair.number);
      // Mapping harus berisi LID dan nomor asli yang berbeda.
      if (!lid || !number || lid === number) continue;
      if (
        await upsertLidContact(device.id, {
          lid,
          number,
          notifyName: pair.notifyName ?? pair.notify,
          contactName: pair.contactName ?? pair.name,
        })
      ) {
        updated += 1;
      }
    }
    res.json({ ok: true, updated });
  })
);

/**
 * Laporan kontak dari proses device (event Baileys `contacts.upsert`,
 * `contacts.update`, `messaging-history.set`).
 * Body: { deviceId, contacts: [{ lid?, number?, name?, notify? }] }
 *   name   = nama kontak yang tersimpan di HP (buku kontak)
 *   notify = nama yang dipakai kontak sendiri di WhatsApp (pushName)
 */
router.post(
  '/contacts',
  requireDeviceToken,
  asyncHandler(async (req, res) => {
    const device = req.device;
    const body = req.body || {};
    const contacts = Array.isArray(body.contacts) ? body.contacts : [body.contact || body];
    let updated = 0;
    for (const c of contacts) {
      if (
        c &&
        (await upsertLidContact(device.id, {
          lid: c.lid,
          number: c.number,
          notifyName: c.notify ?? c.notifyName,
          contactName: c.contactName ?? c.name,
        }))
      ) {
        updated += 1;
      }
    }
    res.json({ ok: true, updated });
  })
);

/**
 * Laporan nama/subjek grup dari proses device (event Baileys `groups.upsert`,
 * `groups.update`, `chats.upsert`, `chats.update`, `messaging-history.set`).
 * Body: { deviceId, groups: [{ id, subject? , name? }] }
 */
router.post(
  '/groups',
  requireDeviceToken,
  asyncHandler(async (req, res) => {
    const device = req.device;
    const body = req.body || {};
    const groups = Array.isArray(body.groups) ? body.groups : [body.group || body];
    let updated = 0;
    const find = db.prepare('SELECT * FROM wa_groups WHERE device_id = ? AND group_id = ?');
    const insert = db.prepare(
      `INSERT INTO wa_groups (device_id, group_id, subject, updated_at)
       VALUES (?, ?, ?, ${NOW_SQL})`
    );
    const update = db.prepare(
      `UPDATE wa_groups SET subject = ?, updated_at = ${NOW_SQL}
       WHERE device_id = ? AND group_id = ?`
    );
    for (const g of groups) {
      if (!g) continue;
      const rawId = g.id || g.jid || g.groupId;
      if (!rawId) continue;
      const chatId = normalizeChatId(rawId);
      if (!chatId) continue;
      const server = chatServer(chatId);
      if (server !== 'g.us' && server !== 'newsletter') continue;
      const subject = cleanName(g.subject ?? g.name ?? g.title);
      if (!subject) continue;
      const existing = await find.get(device.id, chatId);
      if (existing) {
        if (existing.subject !== subject) {
          await update.run(subject, device.id, chatId);
          updated += 1;
        }
      } else {
        await insert.run(device.id, chatId, subject);
        updated += 1;
      }
    }
    res.json({ ok: true, updated });
  })
);

router.post(
  '/events',
  requireDeviceToken,
  asyncHandler(async (req, res) => {
    const device = req.device;
    const body = req.body || {};
    const event = String(body.event || 'device.event');

    await logEvent({
      deviceId: device.id,
      level: event === 'device.error' ? 'ERROR' : 'INFO',
      source: 'device',
      category: 'baileys',
      message: `Event ${event}`,
      detail: body.payload || {},
    });

    deliverAll(device, event, body.payload || {}).catch(() => {});
    res.json({ ok: true });
  })
);

module.exports = router;
