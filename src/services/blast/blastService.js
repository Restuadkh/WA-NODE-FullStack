'use strict';

/**
 * Layanan campaign blast.
 *
 * Blast TIDAK mengirim dalam loop langsung. Setiap penerima dimasukkan satu per
 * satu ke `message_jobs` (antrean yang sama dengan REST API) dengan jeda acak,
 * sehingga pengiriman bisa dijeda, dilanjutkan, dihentikan, dan status per
 * nomor tetap terlacak.
 */

const { db, NOW_SQL } = require('../../db');
const { enqueueMessage } = require('../messages/messageQueue');
const deviceClient = require('../deviceClient');
const { logEvent } = require('../logs/logger');
const quotaService = require('../quota/quotaService');

const TERMINAL_STATUSES = ['sent', 'delivered', 'read', 'failed', 'skipped'];

/** Format waktu UTC `YYYY-MM-DD HH:MM:SS` (sama dengan timestamp DB). */
function sqlTime(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString().slice(0, 19).replace('T', ' ');
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Jeda acak dalam milidetik; `min`/`max` dalam detik. */
function randomDelayMs(minSeconds, maxSeconds) {
  const min = clampInt(minSeconds, 1, 3600, 15);
  const max = clampInt(maxSeconds, min, 3600, Math.max(min, 45));
  const seconds = min + Math.floor(Math.random() * (max - min + 1));
  return seconds * 1000;
}

/**
 * Ganti variabel template per penerima.
 *   {{nama}} / {{name}}   -> nama penerima, fallback nomor
 *   {{nomor}} / {{number}} -> nomor penerima
 */
function renderTemplate(template, recipient) {
  const name = String(recipient?.name || '').trim() || String(recipient?.number || '').trim();
  const number = String(recipient?.number || '').trim();
  return String(template || '')
    .replace(/\{\{\s*(nama|name)\s*\}\}/gi, name)
    .replace(/\{\{\s*(nomor|number)\s*\}\}/gi, number);
}

async function getCampaign(id) {
  return db.prepare('SELECT * FROM blast_campaigns WHERE id = ?').get(String(id));
}

async function campaignCounts(campaignId) {
  const rows = await db
    .prepare('SELECT status, COUNT(*) AS c FROM blast_recipients WHERE campaign_id = ? GROUP BY status')
    .all(campaignId);
  const counts = {
    total: 0,
    pending: 0,
    sent: 0,
    delivered: 0,
    read: 0,
    failed: 0,
    skipped: 0,
    sent_total: 0,
  };
  for (const row of rows) {
    const n = Number(row.c || 0);
    counts[row.status] = n;
    counts.total += n;
  }
  counts.sent_total = counts.sent + counts.delivered + counts.read;
  return counts;
}

/**
 * Sinkronkan status penerima dari status pesan di antrean. Pesan bisa berubah
 * status kapan saja (sent/delivered/read/failed) lewat ACK dari WhatsApp.
 */
async function syncRecipientStatuses(campaignId) {
  const recipients = await db
    .prepare(
      `SELECT id, message_id, status, wa_message_id, error
       FROM blast_recipients
       WHERE campaign_id = ?
         AND message_id IS NOT NULL
         AND status IN ('pending','sent','delivered','read')`
    )
    .all(campaignId);

  let changed = 0;
  for (const recipient of recipients) {
    const message = await db
      .prepare(
        `SELECT m.status, m.wa_message_id, j.error AS job_error
         FROM messages m
         LEFT JOIN message_jobs j ON j.id = m.id
         WHERE m.id = ?`
      )
      .get(recipient.message_id);
    if (!message) continue;
    const nextStatus = message.status || recipient.status;
    const nextWaId = message.wa_message_id || recipient.wa_message_id || null;
    // Alasan gagal (mis. nomor tidak terdaftar di WhatsApp) ikut disalin
    // supaya UI bisa membedakan nomor invalid dari gangguan pengiriman lain.
    const nextError =
      nextStatus === 'failed'
        ? String(message.job_error || recipient.error || '').slice(0, 1000) || null
        : null;
    const currentError = recipient.error || null;
    if (
      nextStatus === recipient.status &&
      nextWaId === recipient.wa_message_id &&
      nextError === currentError
    ) {
      continue;
    }
    await db
      .prepare(
        `UPDATE blast_recipients
         SET status = ?, wa_message_id = ?, error = ?,
             sent_at = CASE
               WHEN sent_at IS NULL AND ? IN ('sent','delivered','read') THEN ${NOW_SQL}
               ELSE sent_at
             END
         WHERE id = ?`
      )
      .run(nextStatus, nextWaId, nextError, nextStatus, recipient.id);
    changed += 1;
  }
  return changed;
}

async function markCompletedIfDone(campaignId) {
  const counts = await campaignCounts(campaignId);
  if (!counts.total) return false;
  const unfinished = counts.pending;
  if (unfinished > 0) return false;
  const finished = TERMINAL_STATUSES.reduce((sum, status) => sum + (counts[status] || 0), 0);
  if (finished !== counts.total) return false;
  await db
    .prepare(
      `UPDATE blast_campaigns
       SET status = 'completed', finished_at = ${NOW_SQL}, updated_at = ${NOW_SQL}
       WHERE id = ? AND status = 'running'`
    )
    .run(campaignId);
  return true;
}

/** Hitung pesan blast yang sudah dikirim hari ini (UTC) untuk satu device. */
async function sentTodayForDevice(deviceId) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS c
       FROM blast_recipients r
       JOIN blast_campaigns c ON c.id = r.campaign_id
       WHERE c.device_id = ?
         AND r.sent_at IS NOT NULL
         AND r.sent_at >= ?`
    )
    .get(deviceId, `${sqlTime().slice(0, 10)} 00:00:00`);
  return Number(row?.c || 0);
}

async function pickNextRecipient(campaignId) {
  return db
    .prepare(
      `SELECT * FROM blast_recipients
       WHERE campaign_id = ? AND status = 'pending' AND message_id IS NULL
       ORDER BY created_at ASC, id ASC
       LIMIT 1`
    )
    .get(campaignId);
}

async function enqueueRecipient(campaign, recipient, device) {
  const rendered = renderTemplate(campaign.body || '', recipient);
  const isMedia = campaign.message_type && campaign.message_type !== 'text';
  const message = await enqueueMessage({
    device,
    number: recipient.number,
    chatId: recipient.chat_id,
    type: campaign.message_type || 'text',
    body: isMedia ? '' : rendered,
    caption: isMedia ? rendered : '',
    mediaPath: isMedia ? campaign.media_path : null,
    mediaMime: isMedia ? campaign.media_mime : null,
    mediaSize: isMedia ? campaign.media_size : null,
    fileName: isMedia ? campaign.file_name : null,
    source: 'rest_api',
    idempotencyKey: `blast-${campaign.id}-${recipient.id}`,
  });

  await db
    .prepare(
      `UPDATE blast_recipients
       SET message_id = ?, status = 'pending', error = NULL
       WHERE id = ?`
    )
    .run(message.id, recipient.id);

  return message;
}

/**
 * Proses satu "tick" scheduler: ambil campaign running yang jatuh tempo, lalu
 * masukkan paling banyak satu penerima per campaign ke antrean.
 *
 * @param {{ checkDevice?: boolean, limit?: number }} options
 *   checkDevice=false dipakai di test agar tidak butuh proses device online.
 */
async function processBlastTick({ checkDevice = true, limit = 5 } = {}) {
  const now = sqlTime();
  const campaigns = await db
    .prepare(
      `SELECT * FROM blast_campaigns
       WHERE status = 'running'
         AND (scheduled_at IS NULL OR scheduled_at <= ?)
       ORDER BY COALESCE(next_send_at, created_at) ASC
       LIMIT ?`
    )
    .all(now, Math.max(1, Number(limit) || 5));

  const results = [];

  for (const campaign of campaigns) {
    try {
      await syncRecipientStatuses(campaign.id);
      if (await markCompletedIfDone(campaign.id)) {
        results.push({ campaignId: campaign.id, completed: true });
        continue;
      }

      const fresh = await getCampaign(campaign.id);
      if (!fresh || fresh.status !== 'running') continue;

      const pending = await db
        .prepare(
          `SELECT COUNT(*) AS c FROM blast_recipients
           WHERE campaign_id = ? AND status = 'pending'`
        )
        .get(campaign.id);
      if (!Number(pending?.c || 0)) continue;

      if (fresh.next_send_at && fresh.next_send_at > now) continue;

      const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get(fresh.device_id);
      if (!device) continue;

      if (checkDevice) {
        const wa = await deviceClient.statusSafe(device);
        if (wa.status !== 'connected') continue;
      }

      if (Number(fresh.daily_limit) > 0) {
        const sentToday = await sentTodayForDevice(fresh.device_id);
        if (sentToday >= Number(fresh.daily_limit)) continue;
      }

      const recipient = await pickNextRecipient(campaign.id);
      if (!recipient) continue;

      // Kuota dipotong per penerima (per pesan). Kalau saldo habis, campaign
      // dijeda otomatis supaya tidak gagal berulang di tick berikutnya.
      const consume = await quotaService.tryConsume(
        campaign.user_id,
        1,
        'blast_send',
        recipient.id,
        quotaService.ledgerNote(
          device,
          recipient.chat_id,
          recipient.number,
          renderTemplate(campaign.body || '', recipient),
          `Blast ${campaign.name}`
        )
      );
      if (!consume.ok) {
        await db
          .prepare(
            `UPDATE blast_campaigns
             SET status = 'paused', updated_at = ${NOW_SQL}
             WHERE id = ? AND status = 'running'`
          )
          .run(campaign.id);
        await logEvent({
          deviceId: campaign.device_id,
          source: 'controller',
          category: 'blast',
          message: `Blast "${campaign.name}" dijeda otomatis: kuota user habis`,
          detail: { campaignId: campaign.id, action: 'blast.quota_exhausted' },
        });
        results.push({ campaignId: campaign.id, paused: true, reason: 'quota_exhausted' });
        continue;
      }

      try {
        const message = await enqueueRecipient(fresh, recipient, device);
        const nextAt = sqlTime(randomDelayMs(fresh.delay_min, fresh.delay_max));
        await db
          .prepare(
            `UPDATE blast_campaigns
             SET last_run_at = ?, next_send_at = ?, updated_at = ${NOW_SQL}
             WHERE id = ?`
          )
          .run(now, nextAt, campaign.id);
        results.push({
          campaignId: campaign.id,
          recipientId: recipient.id,
          messageId: message.id,
          nextSendAt: nextAt,
        });
      } catch (e) {
        // Gagal masuk antrean -> kembalikan kuota yang baru dipotong.
        await quotaService.addQuota(
          campaign.user_id,
          1,
          'blast_refund',
          recipient.id,
          `Refund gagal enqueue: ${campaign.name}`
        );
        await db
          .prepare(
            `UPDATE blast_recipients
             SET status = 'failed', error = ?
             WHERE id = ?`
          )
          .run(String(e.message || 'Gagal masuk antrean').slice(0, 1000), recipient.id);
        const nextAt = sqlTime(randomDelayMs(fresh.delay_min, fresh.delay_max));
        await db
          .prepare(
            `UPDATE blast_campaigns
             SET last_run_at = ?, next_send_at = ?, updated_at = ${NOW_SQL}
             WHERE id = ?`
          )
          .run(now, nextAt, campaign.id);
        results.push({ campaignId: campaign.id, recipientId: recipient.id, error: e.message || 'Gagal' });
      }
    } catch (e) {
      console.error('[blast-scheduler]', campaign?.id, e);
      results.push({ campaignId: campaign?.id, error: e.message || 'Gagal proses campaign' });
    }
  }

  return results;
}

/**
 * Mulai campaign. Campaign tanpa penerima atau media yang hilang tidak boleh
 * berjalan supaya tidak gagal berulang-ulang.
 */
async function startCampaign(campaign) {
  if (!campaign) throw new Error('Campaign tidak ditemukan.');
  if (['running', 'completed', 'canceled'].includes(campaign.status)) return campaign;

  const counts = await campaignCounts(campaign.id);
  if (!counts.total) throw new Error('Campaign belum punya penerima.');

  // Kuota: sisa penerima yang belum terkirim harus tercakup saldo kuota user.
  const quota = await quotaService.getSummary(campaign.user_id);
  if (!quota || quota.balance < counts.pending) {
    throw new Error(
      `Kuota tidak cukup: butuh ${counts.pending}, saldo ${quota ? quota.balance : 0}. Top-up kuota dulu atau kurangi penerima.`
    );
  }

  if (campaign.message_type !== 'text') {
    const fs = require('fs/promises');
    try {
      const stat = await fs.stat(campaign.media_path);
      if (!stat.isFile() || stat.size === 0) throw new Error('file kosong');
    } catch {
      throw new Error('File media campaign tidak ditemukan. Buat ulang campaign.');
    }
  }

  const scheduledAt = campaign.scheduled_at || null;
  const now = sqlTime();
  const due = !scheduledAt || scheduledAt <= now;
  await db
    .prepare(
      `UPDATE blast_campaigns
       SET status = 'running',
           started_at = COALESCE(started_at, ${NOW_SQL}),
           next_send_at = ?,
           finished_at = NULL,
           updated_at = ${NOW_SQL}
       WHERE id = ?`
    )
    .run(due ? now : scheduledAt, campaign.id);

  await logEvent({
    deviceId: campaign.device_id,
    source: 'controller',
    category: 'blast',
    message: `Blast "${campaign.name}" dimulai${due ? '' : ` pada ${scheduledAt} UTC`}`,
    detail: {
      campaignId: campaign.id,
      campaignName: campaign.name,
      action: 'blast.start',
      total: counts.total,
      delayMin: campaign.delay_min,
      delayMax: campaign.delay_max,
      dailyLimit: campaign.daily_limit,
      scheduledAt: campaign.scheduled_at || null,
    },
  });

  return getCampaign(campaign.id);
}

async function pauseCampaign(campaign) {
  await db
    .prepare(
      `UPDATE blast_campaigns
       SET status = 'paused', updated_at = ${NOW_SQL}
       WHERE id = ? AND status = 'running'`
    )
    .run(campaign.id);
  await logEvent({
    deviceId: campaign.device_id,
    source: 'controller',
    category: 'blast',
    message: `Blast "${campaign.name}" dijeda`,
    detail: { campaignId: campaign.id, campaignName: campaign.name, action: 'blast.pause' },
  });
  return getCampaign(campaign.id);
}

async function resumeCampaign(campaign) {
  const now = sqlTime();
  await db
    .prepare(
      `UPDATE blast_campaigns
       SET status = 'running',
           started_at = COALESCE(started_at, ${NOW_SQL}),
           next_send_at = ?,
           updated_at = ${NOW_SQL}
       WHERE id = ? AND status IN ('paused','draft')`
    )
    .run(now, campaign.id);
  await logEvent({
    deviceId: campaign.device_id,
    source: 'controller',
    category: 'blast',
    message: `Blast "${campaign.name}" dilanjutkan`,
    detail: { campaignId: campaign.id, campaignName: campaign.name, action: 'blast.resume' },
  });
  return getCampaign(campaign.id);
}

async function cancelCampaign(campaign) {
  await db
    .prepare(
      `UPDATE blast_campaigns
       SET status = 'canceled', finished_at = ${NOW_SQL}, updated_at = ${NOW_SQL}
       WHERE id = ? AND status IN ('draft','running','paused')`
    )
    .run(campaign.id);
  await db
    .prepare(
      `UPDATE blast_recipients
       SET status = 'skipped', error = 'Campaign dihentikan'
       WHERE campaign_id = ? AND status = 'pending' AND message_id IS NULL`
    )
    .run(campaign.id);
  await logEvent({
    deviceId: campaign.device_id,
    source: 'controller',
    category: 'blast',
    message: `Blast "${campaign.name}" dihentikan`,
    detail: { campaignId: campaign.id, campaignName: campaign.name, action: 'blast.cancel' },
  });
  return getCampaign(campaign.id);
}

/** Kembalikan penerima gagal ke antrean, lalu lanjutkan campaign. */
async function retryFailed(campaign) {
  await db
    .prepare(
      `UPDATE blast_recipients
       SET status = 'pending', message_id = NULL, wa_message_id = NULL, error = NULL, sent_at = NULL
       WHERE campaign_id = ? AND status = 'failed'`
    )
    .run(campaign.id);
  await db
    .prepare(
      `UPDATE blast_campaigns
       SET status = 'paused', finished_at = NULL, updated_at = ${NOW_SQL}
       WHERE id = ?`
    )
    .run(campaign.id);
  return resumeCampaign(campaign);
}

function startBlastScheduler(intervalMs = 5000) {
  if (process.env.DISABLE_BLAST_SCHEDULER === '1') return null;
  return setInterval(async () => {
    try {
      await processBlastTick();
    } catch (e) {
      console.error('[blast-scheduler]', e);
    }
  }, intervalMs);
}

module.exports = {
  renderTemplate,
  randomDelayMs,
  campaignCounts,
  syncRecipientStatuses,
  markCompletedIfDone,
  processBlastTick,
  startCampaign,
  pauseCampaign,
  resumeCampaign,
  cancelCampaign,
  retryFailed,
  getCampaign,
  sentTodayForDevice,
  startBlastScheduler,
  sqlTime,
};
