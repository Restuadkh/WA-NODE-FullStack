'use strict';

/**
 * Auto-reply berbasis keyword per device.
 *
 * Pesan masuk (ingest internal) dicek terhadap daftar aturan keyword milik
 * device. Aturan pertama yang cocok dipakai membalas lewat antrean pesan
 * (enqueueMessage) sehingga mendapat retry & monitoring yang sama dengan
 * pengiriman biasa. Sumber pesan tercatat 'auto_reply' agar tidak memotong
 * kuota (bukan blast/API user).
 *
 * Mode pencocokan:
 *   contains  -> body mengandung keyword (case-insensitive), default
 *   exact     -> body == keyword
 *   regex     -> body cocok pola (dibatasi 200 char agar aman)
 *
 * Proteksi loop: hanya pesan masuk (bukan fromMe), bukan grup/newsletter/
 * status broadcast, dan maksimal 1 balasan otomatis per pengirim per X menit.
 */

const { db, NOW_SQL } = require('../../db');
const { ApiError } = require('../../utils/errors');
const { newId } = require('../../utils/crypto');

const MATCH_MODES = ['contains', 'exact', 'regex'];

async function ensureAutoReplySchema() {
  if (db.dialect === 'mysql') {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS auto_reply_rules (
        id VARCHAR(64) PRIMARY KEY,
        device_id VARCHAR(64) NOT NULL,
        keyword VARCHAR(191) NOT NULL,
        reply TEXT NOT NULL,
        match_mode VARCHAR(16) NOT NULL DEFAULT 'contains',
        enabled INTEGER NOT NULL DEFAULT 1,
        hit_count INT NOT NULL DEFAULT 0,
        last_hit_at VARCHAR(32) NULL,
        created_at VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s')),
        updated_at VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s')),
        KEY idx_arr_device (device_id),
        KEY idx_arr_enabled (device_id, enabled)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
  } else {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS auto_reply_rules (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        keyword TEXT NOT NULL,
        reply TEXT NOT NULL,
        match_mode TEXT NOT NULL DEFAULT 'contains',
        enabled INTEGER NOT NULL DEFAULT 1,
        hit_count INTEGER NOT NULL DEFAULT 0,
        last_hit_at TEXT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_arr_device ON auto_reply_rules(device_id);
    `);
  }
}

function sanitizePattern(pattern) {
  return String(pattern || '').slice(0, 200);
}

/**
 * Potong kuota pemilik device 1 kali per balasan otomatis (keyword & AI).
 * Kuota 0/habis TIDAK memblokir balasan (balasan tetap terkirim) — hanya
 * tercatat di ledger minus. Ini beda dengan blast/API yang menolak habis.
 */
async function consumeOwnerQuota(device, reason, refId, note) {
  try {
    const ownerId = device?.owner_user_id;
    if (!ownerId) return;
    const quotaService = require('../quota/quotaService');
    await quotaService.tryConsume(ownerId, 1, reason, refId, note);
  } catch {
    // potongan kuota tidak boleh menggagalkan balasan
  }
}

/** Ambil semua aturan aktif satu device (cache ringan per proses 30 detik). */
let cache = { at: 0, deviceId: null, rules: [] };
async function getActiveRules(deviceId) {
  const now = Date.now();
  if (cache.deviceId === deviceId && now - cache.at < 30000) return cache.rules;
  const rules = await db
    .prepare('SELECT * FROM auto_reply_rules WHERE device_id = ? AND enabled = 1 ORDER BY created_at ASC')
    .all(String(deviceId));
  cache = { at: now, deviceId, rules };
  return rules;
}

function invalidateCache() {
  cache = { at: 0, deviceId: null, rules: [] };
}

/** Cek satu pesan masuk terhadap aturan device; balas jika cocok. */
async function maybeAutoReply(device, { chatId, number, body, senderNumber, fromMe }) {
  if (fromMe) return null;
  const text = String(body || '').trim();
  if (!text) return null;
  const server = String(chatId || '').split('@')[1] || '';
  if (['g.us', 'newsletter', 'broadcast'].includes(server)) return null;

  const rules = await getActiveRules(device.id);

  // Cooldown per pengirim: cek balasan auto terakhir untuk nomor ini.
  // Detik cooldown diatur per device di modal AI-Agent (default 300 detik).
  // Pakai perbandingan waktu di JS agar kompatibel SQLite & MySQL.
  let cooldownSeconds = 300;
  try {
    const ai = require('./aiService');
    const settings = await ai.getForDevice(device.id);
    if (settings?.cooldownSeconds !== undefined) {
      cooldownSeconds = Math.max(0, Number(settings.cooldownSeconds) || 0);
    }
  } catch {
    // fallback default 300 detik jika settings gagal dibaca
  }
  const cooldownSince =
    cooldownSeconds > 0
      ? new Date(Date.now() - cooldownSeconds * 1000)
          .toISOString()
          .slice(0, 19)
          .replace('T', ' ')
      : null;
  if (cooldownSince !== null) {
    const recent = await db
      .prepare(
        `SELECT id FROM messages
         WHERE device_id = ? AND source IN ('auto_reply','ai_reply') AND direction = 'out'
           AND (number = ? OR chat_id = ?) AND created_at > ?`
      )
      .get(device.id, number, chatId, cooldownSince);
    if (recent) return null;
  }

  const lower = text.toLowerCase();
  for (const rule of rules || []) {
    let matched = false;
    try {
      if (rule.match_mode === 'exact') matched = lower === String(rule.keyword).toLowerCase();
      else if (rule.match_mode === 'regex') matched = new RegExp(sanitizePattern(rule.keyword), 'i').test(text);
      else matched = lower.includes(String(rule.keyword).toLowerCase());
    } catch {
      matched = false; // regex invalid -> skip rule
    }
    if (!matched) continue;

    // Catat statistik rule + kirim balasan lewat antrean (retry otomatis).
    await db
      .prepare(
        `UPDATE auto_reply_rules SET hit_count = hit_count + 1, last_hit_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`
      )
      .run(rule.id);

    const { enqueueMessage } = require('../messages/messageQueue');
    const message = await enqueueMessage({
      device,
      number: senderNumber || number,
      chatId,
      type: 'text',
      body: rule.reply,
      source: 'auto_reply',
      idempotencyKey: null,
      quote: null,
    });

    // Kuota: balasan auto-reply juga memotong kuota pemilik device (-1).
    await consumeOwnerQuota(device, 'auto_reply', message?.id || null, `Balasan auto-reply "${rule.keyword}"`);

    return { ruleId: rule.id, messageId: message?.id || null };
  }

  // Tidak ada aturan keyword yang cocok -> fallback AI (jika device aktifkan).
  return require('./aiService')
    .maybeAiReply(device, { chatId, number, body: text, senderNumber })
    .catch((e) =>
      require('../logs/logger')
        .logEvent({
          deviceId: device.id,
          level: 'WARN',
          source: 'device',
          category: 'message',
          message: `AI auto-reply gagal untuk ${senderNumber || number}: ${e.message || e}`,
          detail: { chatId, question: String(text).slice(0, 300) },
        })
        .catch(() => {})
    );
}

// ---- CRUD dipakai route ----

async function listRules(deviceId) {
  return db
    .prepare('SELECT * FROM auto_reply_rules WHERE device_id = ? ORDER BY created_at DESC')
    .all(String(deviceId));
}

async function createRule(deviceId, { keyword, reply, matchMode }) {
  const mode = MATCH_MODES.includes(String(matchMode)) ? String(matchMode) : 'contains';
  const kw = String(keyword || '').trim();
  const rp = String(reply || '').trim();
  if (!kw || !rp) throw new ApiError(400, 'INVALID_PAYLOAD', 'Keyword dan reply wajib diisi.');
  if (mode === 'regex') sanitizePattern(kw); // validasi panjang
  try {
    if (mode === 'regex') new RegExp(kw, 'i');
  } catch {
    throw new ApiError(400, 'INVALID_REGEX', 'Pola regex tidak valid.');
  }
  const id = newId('ar');
  await db
    .prepare(
      `INSERT INTO auto_reply_rules (id, device_id, keyword, reply, match_mode) VALUES (?, ?, ?, ?, ?)`
    )
    .run(id, String(deviceId), kw.slice(0, 191), rp.slice(0, 4000), mode);
  invalidateCache();
  return db.prepare('SELECT * FROM auto_reply_rules WHERE id = ?').get(id);
}

async function updateRule(deviceId, ruleId, { keyword, reply, matchMode, enabled }) {
  const rule = await db
    .prepare('SELECT * FROM auto_reply_rules WHERE id = ? AND device_id = ?')
    .get(String(ruleId), String(deviceId));
  if (!rule) throw new ApiError(404, 'NOT_FOUND', 'Aturan tidak ditemukan.');
  const mode = MATCH_MODES.includes(String(matchMode)) ? String(matchMode) : rule.match_mode;
  if (mode === 'regex') {
    try {
      new RegExp(String(keyword ?? rule.keyword), 'i');
    } catch {
      throw new ApiError(400, 'INVALID_REGEX', 'Pola regex tidak valid.');
    }
  }
  await db
    .prepare(
      `UPDATE auto_reply_rules SET keyword = ?, reply = ?, match_mode = ?, enabled = ?, updated_at = ${NOW_SQL} WHERE id = ?`
    )
    .run(
      String(keyword ?? rule.keyword).trim().slice(0, 191),
      String(reply ?? rule.reply).trim().slice(0, 4000),
      mode,
      enabled === undefined ? rule.enabled : enabled ? 1 : 0,
      ruleId
    );
  invalidateCache();
  return db.prepare('SELECT * FROM auto_reply_rules WHERE id = ?').get(ruleId);
}

async function deleteRule(deviceId, ruleId) {
  const info = await db
    .prepare('DELETE FROM auto_reply_rules WHERE id = ? AND device_id = ?')
    .run(String(ruleId), String(deviceId));
  invalidateCache();
  if (!info.changes) throw new ApiError(404, 'NOT_FOUND', 'Aturan tidak ditemukan.');
}

module.exports = {
  ensureAutoReplySchema,
  maybeAutoReply,
  listRules,
  createRule,
  updateRule,
  deleteRule,
};
