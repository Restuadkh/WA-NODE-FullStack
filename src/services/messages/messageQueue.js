'use strict';

const { db, NOW_SQL } = require('../../db');
const { newId } = require('../../utils/crypto');
const { ApiError } = require('../../utils/errors');
const { normalizeChatId, numberFromTarget, chatUser } = require('../../utils/chatId');
const deviceClient = require('../deviceClient');
const { notifyDeviceWebhooks } = require('../webhook/webhookService');

const MAX_ATTEMPTS = 5;

/**
 * ACK dari device bisa tiba sebelum worker sempat menyimpan wa_message_id
 * (mis. server WhatsApp langsung menolak pesan dengan status ERROR). Simpan
 * sementara per (device, waMessageId) supaya status itu tidak hilang dan
 * langsung diterapkan begitu pesan selesai ditandai `sent`.
 */
const EARLY_STATUS_TTL_MS = 120000;
const earlyStatuses = new Map();

function earlyStatusKey(deviceId, waMessageId) {
  return `${deviceId}:${waMessageId}`;
}

function rememberEarlyStatus(deviceId, waMessageId, status) {
  if (!deviceId || !waMessageId || !status) return;
  if (earlyStatuses.size > 500) {
    const now = Date.now();
    for (const [key, entry] of earlyStatuses) {
      if (now - entry.at > EARLY_STATUS_TTL_MS) earlyStatuses.delete(key);
    }
    while (earlyStatuses.size > 500) {
      earlyStatuses.delete(earlyStatuses.keys().next().value);
    }
  }
  earlyStatuses.set(earlyStatusKey(deviceId, waMessageId), { status, at: Date.now() });
}

function takeEarlyStatus(deviceId, waMessageId) {
  if (!deviceId || !waMessageId) return null;
  const key = earlyStatusKey(deviceId, waMessageId);
  const entry = earlyStatuses.get(key);
  if (!entry) return null;
  earlyStatuses.delete(key);
  if (Date.now() - entry.at > EARLY_STATUS_TTL_MS) return null;
  return entry.status;
}

/** Format waktu UTC yang cocok dengan format timestamp SQLite/MySQL. */
function sqliteNow(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString().slice(0, 19).replace('T', ' ');
}

/** Error yang bersifat sementara (device belum siap) — jangan dihitung sebagai gagal. */
const TRANSIENT_CODES = [
  'DEVICE_OFFLINE',
  'DEVICE_NOT_CONNECTED',
  'DEVICE_TIMEOUT',
  'ECONNRESET',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
];

function isTransient(e) {
  return TRANSIENT_CODES.includes(e?.code);
}

/**
 * Error yang tidak akan berhasil kalau diulang (pesan/nomor ditolak WhatsApp).
 * Langsung tandai gagal supaya tidak retry berkali-kali.
 */
const PERMANENT_CODES = [
  'MESSAGE_REJECTED',
  'NUMBER_NOT_ON_WHATSAPP',
  'INVALID_NUMBER',
  'MEDIA_REQUIRED',
  'MEDIA_NOT_FOUND',
];

function isPermanent(e) {
  return PERMANENT_CODES.includes(e?.code);
}

/**
 * Pastikan request dengan idempotencyKey yang sama benar-benar request yang
 * sama. Tanpa ini, key yang dipakai ulang untuk nomor/isi berbeda akan
 * mengembalikan pesan lama secara diam-diam (terlihat "sent" padahal pesan
 * baru tidak pernah masuk antrean).
 */
function sameIdempotentRequest(existingJob, existingMessage, request) {
  if (!existingJob || !existingMessage) return false;
  if (String(existingJob.device_id || '') !== String(request.deviceId || '')) return false;
  if (String(existingJob.type || '') !== String(request.type || '')) return false;
  if (String(existingJob.chat_id || '') !== String(request.chatId || '')) return false;
  if (String(existingMessage.body || '') !== String(request.body || '')) return false;
  if (String(existingMessage.caption || '') !== String(request.caption || '')) return false;

  let payload = {};
  try {
    payload = JSON.parse(existingJob.payload || '{}');
  } catch {
    payload = {};
  }
  if (String(payload.mediaPath || '') !== String(request.mediaPath || '')) return false;
  if (String(payload.fileName || '') !== String(request.fileName || '')) return false;
  if (String(payload.mediaMime || '') !== String(request.mediaMime || '')) return false;
  if (Number(payload.mediaSize || 0) !== Number(request.mediaSize || 0)) return false;

  const oldQuoteId = payload.quote?.waMessageId || null;
  const newQuoteId = request.quote?.waMessageId || null;
  return oldQuoteId === newQuoteId;
}

async function enqueueMessage({ device, number, chatId = null, type = 'text', body = '', caption = '', mediaPath = null, mediaMime = null, mediaSize = null, fileName = null, source = 'rest_api', idempotencyKey = null, quote = null }) {
  const messageId = newId('m');
  const targetChatId = normalizeChatId(chatId, number);
  const isPhoneTarget = /@(s\.whatsapp\.net|c\.us)$/i.test(targetChatId || '');
  const targetNumber = isPhoneTarget
    ? chatUser(targetChatId)
    : numberFromTarget(targetChatId, number);
  if (!targetChatId || !targetNumber) {
    throw new ApiError(400, 'INVALID_NUMBER', 'Nomor tujuan atau chatId tidak valid.');
  }

  // Idempotency: key yang sama hanya boleh mengembalikan pesan lama kalau
  // device, tujuan, tipe, isi, media, dan quote-nya identik. Key yang dipakai
  // ulang untuk request berbeda harus ditolak supaya tidak ada pesan yang
  // terlihat "sent" tetapi sebenarnya tidak pernah masuk antrean.
  if (idempotencyKey) {
    const existingJob = await db
      .prepare('SELECT * FROM message_jobs WHERE idempotency_key = ?')
      .get(idempotencyKey);
    if (existingJob) {
      const existingMessage = await db.prepare('SELECT * FROM messages WHERE id = ?').get(existingJob.id);
      const same = sameIdempotentRequest(existingJob, existingMessage, {
        deviceId: device.id,
        type,
        chatId: targetChatId,
        body,
        caption,
        mediaPath,
        mediaMime,
        mediaSize,
        fileName,
        quote,
      });
      if (same) {
        return { ...existingMessage, idempotentReplay: true };
      }
      throw new ApiError(
        409,
        'IDEMPOTENCY_CONFLICT',
        `idempotencyKey "${idempotencyKey}" sudah dipakai untuk pesan lain ke ${existingJob.number}. Gunakan idempotencyKey baru untuk pesan ini.`,
        {
          idempotencyKey,
          existingId: existingJob.id,
          existingDeviceId: existingJob.device_id,
          existingNumber: existingJob.number,
          existingChatId: existingJob.chat_id,
          existingStatus: existingMessage?.status || existingJob.status,
        }
      );
    }
  }

  const now = sqliteNow();

  const quotePayload = quote
    ? {
        waMessageId: quote.waMessageId || null,
        fromMe: Boolean(quote.fromMe),
        senderJid: quote.senderJid || null,
        type: quote.type || 'text',
        body: quote.body || '',
        mediaMime: quote.mediaMime || null,
        fileName: quote.fileName || null,
      }
    : null;

  await db
    .prepare(
      `INSERT INTO messages
       (id, device_id, number, chat_id, direction, source, type, body, media_path, media_mime, media_size, caption,
        quoted_wa_message_id, quoted_from_me, quoted_sender_jid, quoted_sender_name, quoted_type, quoted_body, status)
       VALUES (?, ?, ?, ?, 'out', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
    )
    .run(
      messageId,
      device.id,
      targetNumber,
      targetChatId,
      source,
      type,
      body,
      mediaPath,
      mediaMime,
      mediaSize,
      caption,
      quotePayload?.waMessageId || null,
      quotePayload ? (quotePayload.fromMe ? 1 : 0) : null,
      quotePayload?.senderJid || null,
      quote?.senderName || (quotePayload?.fromMe ? 'Anda' : null),
      quotePayload?.type || null,
      quotePayload?.body || null
    );

  await db
    .prepare(
      `INSERT INTO message_jobs
       (id, device_id, number, chat_id, type, payload, idempotency_key, status, attempts, next_run_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`
    )
    .run(
      messageId,
      device.id,
      targetNumber,
      targetChatId,
      type,
      JSON.stringify({
        body,
        caption,
        mediaPath,
        mediaMime,
        mediaSize,
        fileName,
        chatId: targetChatId,
        number: targetNumber,
        ...(quotePayload ? { quote: quotePayload } : {}),
      }),
      idempotencyKey,
      now
    );

  return db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
}

async function markJob(messageId, status, patch = {}) {
  const job = await db.prepare('SELECT * FROM message_jobs WHERE id = ?').get(messageId);
  if (!job) return null;
  await db
    .prepare(
      `UPDATE message_jobs
       SET status = ?, attempts = ?, next_run_at = ?, error = ?, updated_at = ${NOW_SQL}
       WHERE id = ?`
    )
    .run(status, patch.attempts ?? job.attempts, patch.nextRunAt ?? job.next_run_at, patch.error ?? job.error, messageId);
  return db.prepare('SELECT * FROM message_jobs WHERE id = ?').get(messageId);
}

async function updateMessageStatus(messageId, status, patch = {}) {
  const waMessageId = patch.waMessageId ?? null;
  await db
    .prepare(
      `UPDATE messages
       SET status = ?, wa_message_id = COALESCE(?, wa_message_id), ack_at = CASE WHEN ? THEN ${NOW_SQL} ELSE ack_at END
       WHERE id = ?`
    )
    .run(status, waMessageId, status === 'read' || status === 'failed' ? 1 : 0, messageId);
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
}

async function emitMessageUpdate(device, message, previousStatus = 'pending') {
  if (!device || !message) return;
  await notifyDeviceWebhooks(device, 'message.status', {
    waMessageId: message.wa_message_id || message.id,
    status: message.status,
    previousStatus,
    jid: message.chat_id || null,
    fromMe: true,
    messageId: message.id,
  });
}

async function processPending(limit = 10) {
  const jobs = await db
    .prepare(
      `SELECT * FROM message_jobs
       WHERE status = 'pending'
         AND (next_run_at IS NULL OR REPLACE(REPLACE(next_run_at, 'T', ' '), 'Z', '') <= ${NOW_SQL})
       ORDER BY created_at ASC LIMIT ?`
    )
    .all(limit);

  const results = [];

  for (const job of jobs) {
    try {
      const payload = JSON.parse(job.payload || '{}');
      const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(job.device_id);
      if (!device) {
        await markJob(job.id, 'failed', { attempts: job.attempts + 1, error: 'Device tidak ditemukan.' });
        await updateMessageStatus(job.id, 'failed');
        continue;
      }

      // Device WA belum connected -> biarkan pending, worker coba lagi nanti.
      const wa = await deviceClient.statusSafe(device);
      if (wa.status !== 'connected') {
        continue;
      }

      // Pastikan file media benar-benar sudah tersimpan & terbaca sebelum
      // dikirim ke device (bukan sekadar path kosong / file hilang).
      if (job.type && job.type !== 'text') {
        const mediaPath = payload.mediaPath;
        if (!mediaPath) {
          await markJob(job.id, 'failed', { attempts: job.attempts + 1, error: 'File media belum tersimpan.' });
          const failed = await updateMessageStatus(job.id, 'failed');
          emitMessageUpdate(device, failed).catch(() => {});
          continue;
        }
        try {
          const fs = require('fs/promises');
          const stat = await fs.stat(mediaPath);
          if (!stat.isFile() || stat.size === 0) throw new Error('file kosong');
        } catch (e) {
          await markJob(job.id, 'failed', {
            attempts: job.attempts + 1,
            error: `File media tidak ditemukan/kosong: ${e.message}`,
          });
          const failed = await updateMessageStatus(job.id, 'failed');
          emitMessageUpdate(device, failed).catch(() => {});
          continue;
        }
      }

      const sent = await deviceClient.send(device, {
        number: job.number,
        chatId: job.chat_id || payload.chatId || job.number,
        body: payload.body || '',
        caption: payload.caption || '',
        mediaPath: payload.mediaPath,
        mediaMime: payload.mediaMime,
        mediaSize: payload.mediaSize,
        fileName: payload.fileName,
        type: job.type,
        quote: payload.quote || null,
      });
      await markJob(job.id, 'sent', { attempts: job.attempts + 1 });
      let message = await updateMessageStatus(job.id, 'sent', { waMessageId: sent.waMessageId });
      // Terapkan ACK awal yang tiba sebelum wa_message_id tersimpan.
      const earlyStatus = sent.waMessageId ? takeEarlyStatus(device.id, sent.waMessageId) : null;
      if (earlyStatus && earlyStatus !== 'sent' && earlyStatus !== 'pending') {
        const previousStatus = message.status;
        message = await updateMessageStatus(job.id, earlyStatus);
        if (earlyStatus === 'failed') {
          await markJob(job.id, 'failed', {
            attempts: job.attempts + 1,
            error: 'Pesan ditolak WhatsApp (ACK error).',
          });
        }
        emitMessageUpdate(device, message, previousStatus).catch(() => {});
      }
      // Pesan yang dikirim lewat REST API juga memicu webhook `messages`
      // (dengan id = wa_message_id) supaya penerima bisa melacak pesan keluar.
      notifyDeviceWebhooks(device, 'messages.upsert', message).catch(() => {});
      results.push(message);
    } catch (e) {
      if (isPermanent(e)) {
        // Ditolak WhatsApp (mis. nomor/konten tidak valid) — percuma diulang.
        await markJob(job.id, 'failed', { attempts: job.attempts + 1, error: e.message || 'Ditolak WhatsApp' });
        const failed = await updateMessageStatus(job.id, 'failed');
        const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(job.device_id);
        emitMessageUpdate(device, failed).catch(() => {});
        continue;
      }

      if (isTransient(e)) {
        // Device belum siap / koneksi bermasalah: jangan pernah gagalkan pesan,
        // tapi tetap naikkan attempts supaya backoff bertambah (cap 60s) dan
        // proses device tidak di-spam.
        const attempts = job.attempts + 1;
        const backoffMs = Math.min(60000, 5000 * attempts);
        await markJob(job.id, 'pending', {
          attempts,
          nextRunAt: sqliteNow(backoffMs),
          error: e.message || 'Device belum siap.',
        });
        continue;
      }

      const attempts = job.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
        await markJob(job.id, 'failed', { attempts, error: e.message || 'Gagal kirim' });
        const failed = await updateMessageStatus(job.id, 'failed');
        const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(job.device_id);
        emitMessageUpdate(device, failed).catch(() => {});
      } else {
        await markJob(job.id, 'pending', { attempts, nextRunAt: sqliteNow(5000), error: e.message || 'Gagal kirim' });
      }
    }
  }

  return results;
}

function startMessageWorker(intervalMs = 2000) {
  if (process.env.DISABLE_MESSAGE_WORKER === '1') return null;
  return setInterval(async () => {
    try {
      await processPending(10);
    } catch (e) {
      console.error('[message-worker]', e);
    }
  }, intervalMs);
}

module.exports = {
  enqueueMessage,
  processPending,
  startMessageWorker,
  rememberEarlyStatus,
  takeEarlyStatus,
  MAX_ATTEMPTS,
};
