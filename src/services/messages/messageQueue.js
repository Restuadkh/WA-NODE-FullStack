'use strict';

const { db } = require('../../db');
const { newId } = require('../../utils/crypto');
const { normalizeChatId, numberFromTarget } = require('../../utils/chatId');
const deviceClient = require('../deviceClient');

const MAX_ATTEMPTS = 5;

/** Format waktu UTC yang cocok dengan SQLite `datetime('now')`. */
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

function enqueueMessage({ device, number, chatId = null, type = 'text', body = '', caption = '', mediaPath = null, mediaMime = null, mediaSize = null, fileName = null, source = 'rest_api', idempotencyKey = null }) {
  const messageId = newId('m');
  const targetChatId = normalizeChatId(chatId, number);
  const targetNumber = numberFromTarget(targetChatId, number);
  if (!targetChatId || !targetNumber) {
    const { ApiError } = require('../../utils/errors');
    throw new ApiError(400, 'INVALID_NUMBER', 'Nomor tujuan atau chatId tidak valid.');
  }

  // Idempotency: kalau key sama sudah ada, kembalikan pesan lama, jangan dobel kirim.
  if (idempotencyKey) {
    const existingJob = db.prepare('SELECT * FROM message_jobs WHERE idempotency_key = ?').get(idempotencyKey);
    if (existingJob) {
      const existingMessage = db.prepare('SELECT * FROM messages WHERE id = ?').get(existingJob.id);
      if (existingMessage) return existingMessage;
    }
  }

  const now = sqliteNow();

  db.prepare(
    `INSERT INTO messages
     (id, device_id, number, chat_id, direction, source, type, body, media_path, media_mime, media_size, caption, status)
     VALUES (?, ?, ?, ?, 'out', ?, ?, ?, ?, ?, ?, ?, 'pending')`
  ).run(messageId, device.id, targetNumber, targetChatId, source, type, body, mediaPath, mediaMime, mediaSize, caption);

  db.prepare(
    `INSERT INTO message_jobs
     (id, device_id, number, chat_id, type, payload, idempotency_key, status, attempts, next_run_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`
  ).run(
    messageId,
    device.id,
    targetNumber,
    targetChatId,
    type,
    JSON.stringify({ body, caption, mediaPath, mediaMime, mediaSize, fileName, chatId: targetChatId, number: targetNumber }),
    idempotencyKey,
    now
  );

  return db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
}

function markJob(messageId, status, patch = {}) {
  const job = db.prepare('SELECT * FROM message_jobs WHERE id = ?').get(messageId);
  if (!job) return null;
  db.prepare(
    `UPDATE message_jobs
     SET status = ?, attempts = ?, next_run_at = ?, error = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(status, patch.attempts ?? job.attempts, patch.nextRunAt ?? job.next_run_at, patch.error ?? job.error, messageId);
  return db.prepare('SELECT * FROM message_jobs WHERE id = ?').get(messageId);
}

function updateMessageStatus(messageId, status, patch = {}) {
  const waMessageId = patch.waMessageId ?? null;
  db.prepare(
    `UPDATE messages
     SET status = ?, wa_message_id = COALESCE(?, wa_message_id), ack_at = CASE WHEN ? THEN datetime('now') ELSE ack_at END
     WHERE id = ?`
  ).run(status, waMessageId, status === 'read' || status === 'failed' ? 1 : 0, messageId);
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
}

async function processPending(limit = 10) {
  const jobs = db
    .prepare(
      `SELECT * FROM message_jobs
       WHERE status = 'pending'
         AND (next_run_at IS NULL OR replace(replace(next_run_at, 'T', ' '), 'Z', '') <= datetime('now'))
       ORDER BY created_at ASC LIMIT ?`
    )
    .all(limit);

  const results = [];

  for (const job of jobs) {
    try {
      const payload = JSON.parse(job.payload || '{}');
      const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(job.device_id);
      if (!device) {
        markJob(job.id, 'failed', { attempts: job.attempts + 1, error: 'Device tidak ditemukan.' });
        updateMessageStatus(job.id, 'failed');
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
          markJob(job.id, 'failed', { attempts: job.attempts + 1, error: 'File media belum tersimpan.' });
          updateMessageStatus(job.id, 'failed');
          continue;
        }
        try {
          const fs = require('fs/promises');
          const stat = await fs.stat(mediaPath);
          if (!stat.isFile() || stat.size === 0) throw new Error('file kosong');
        } catch (e) {
          markJob(job.id, 'failed', {
            attempts: job.attempts + 1,
            error: `File media tidak ditemukan/kosong: ${e.message}`,
          });
          updateMessageStatus(job.id, 'failed');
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
      });
      markJob(job.id, 'sent', { attempts: job.attempts + 1 });
      const message = updateMessageStatus(job.id, 'sent', { waMessageId: sent.waMessageId });
      results.push(message);
    } catch (e) {
      if (isPermanent(e)) {
        // Ditolak WhatsApp (mis. nomor/konten tidak valid) — percuma diulang.
        markJob(job.id, 'failed', { attempts: job.attempts + 1, error: e.message || 'Ditolak WhatsApp' });
        updateMessageStatus(job.id, 'failed');
        continue;
      }

      if (isTransient(e)) {
        // Device belum siap / koneksi bermasalah: jangan pernah gagalkan pesan,
        // tapi tetap naikkan attempts supaya backoff bertambah (cap 60s) dan
        // proses device tidak di-spam.
        const attempts = job.attempts + 1;
        const backoffMs = Math.min(60000, 5000 * attempts);
        markJob(job.id, 'pending', {
          attempts,
          nextRunAt: sqliteNow(backoffMs),
          error: e.message || 'Device belum siap.',
        });
        continue;
      }

      const attempts = job.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
        markJob(job.id, 'failed', { attempts, error: e.message || 'Gagal kirim' });
        updateMessageStatus(job.id, 'failed');
      } else {
        markJob(job.id, 'pending', { attempts, nextRunAt: sqliteNow(5000), error: e.message || 'Gagal kirim' });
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
  MAX_ATTEMPTS,
};
