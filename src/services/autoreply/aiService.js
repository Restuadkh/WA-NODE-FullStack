'use strict';

/**
 * AI auto-reply per device (fallback setelah aturan keyword).
 *
 * Pesan masuk yang TIDAK cocok aturan keyword mana pun diteruskan ke provider
 * AI (Gemini / OpenAI / custom OpenAI-compatible) memakai API key milik user
 * yang tersimpan terenkripsi per device. Balasan dikirim lewat antrean pesan
 * biasa (source 'ai_reply', tidak memotong kuota blast user).
 *
 * Proteksi biaya & loop:
 *   - hanya chat personal (bukan grup/newsletter/broadcast)
 *   - cooldown per pengirim dipakai bersama auto-reply keyword
 *   - batas pemakaian harian per device (ai_daily_limit, tanggal UTC)
 *   - API key dienkripsi AES-256-GCM sama seperti token device
 */

const { db, NOW_SQL } = require('../../db');
const { ApiError } = require('../../utils/errors');
const { encrypt, decrypt } = require('../../utils/crypto');
const { logEvent } = require('../logs/logger');

const PROVIDERS = {
  gemini: {
    label: 'Google Gemini',
    defaultModel: 'gemini-2.0-flash',
    defaultUrl: 'https://generativelanguage.googleapis.com/v1beta',
  },
  openai: {
    label: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    defaultUrl: 'https://api.openai.com/v1',
  },
  custom: {
    label: 'Kustom (OpenAI-compatible)',
    defaultModel: '',
    defaultUrl: '',
  },
};

/** Rapikan base URL: buang path berlebih seperti /models, /chat/completions, /interactions. */
function normalizeBaseUrl(provider, url) {
  let u = String(url || '').trim();
  if (!u) return '';
  if (provider === 'gemini') {
    // Ambil origin + versi API saja (mis. https://host/v1beta).
    const m = u.match(/^(https?:\/\/[^/]+\/v\d+[a-z]*)/i);
    if (m) u = m[1];
  } else {
    u = u.replace(/\/(chat\/completions|models|interactions|completions)(\/.*)?$/i, '');
  }
  return u.replace(/\/+$/, '');
}

const DEFAULT_PERSONA = [
  'Kamu adalah asisten layanan pelanggan bisnis kecil.',
  'Jawab singkat, ramah, pakai bahasa Indonesia sehari-hari.',
  'Hanya jawab berdasarkan informasi yang diberikan. Jika tidak tahu,',
  'sarankan pengguna menunggu admin menghubungi kembali.',
  'Jangan pernah menyebut bahwa kamu adalah AI.',
].join(' ');

const HISTORY_LIMIT = 12;

async function ensureAiSchema() {
  if (db.dialect === 'mysql') {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS device_ai_settings (
        device_id VARCHAR(64) PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        provider VARCHAR(32) NOT NULL DEFAULT 'gemini',
        api_url VARCHAR(255) NULL,
        api_key_encrypted TEXT NULL,
        model VARCHAR(96) NULL,
        persona TEXT NULL,
        context TEXT NULL,
        daily_limit INT NOT NULL DEFAULT 100,
        cooldown_seconds INT NOT NULL DEFAULT 300,
        daily_notice TEXT NULL,
        used_today INT NOT NULL DEFAULT 0,
        used_date VARCHAR(10) NOT NULL DEFAULT '',
        updated_at VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s'))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
  } else {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS device_ai_settings (
        device_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        provider TEXT NOT NULL DEFAULT 'gemini',
        api_url TEXT NULL,
        api_key_encrypted TEXT NULL,
        model TEXT NULL,
        persona TEXT NULL,
        context TEXT NULL,
        daily_limit INTEGER NOT NULL DEFAULT 100,
        cooldown_seconds INTEGER NOT NULL DEFAULT 300,
        daily_notice TEXT NULL,
        used_today INTEGER NOT NULL DEFAULT 0,
        used_date TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }
}

/** Migrasi kolom daily_notice (pengumuman harian) & cooldown detik. */
async function ensureCooldownColumn() {
  const renameMysql = `ALTER TABLE device_ai_settings CHANGE COLUMN cooldown_minutes cooldown_seconds INT NOT NULL DEFAULT 300`;
  const renameSqlite = `ALTER TABLE device_ai_settings RENAME COLUMN cooldown_minutes TO cooldown_seconds`;
  const ensureDailyNotice = async () => {
    if (db.dialect === 'mysql') {
      const rows = await db
        .prepare(
          `SELECT COLUMN_NAME FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'device_ai_settings' AND COLUMN_NAME = 'daily_notice'`
        )
        .all();
      if (!rows?.length) {
        await db.exec('ALTER TABLE device_ai_settings ADD COLUMN daily_notice TEXT NULL');
        console.log('[db] device_ai_settings: tambah kolom daily_notice');
      }
    } else if (
      !db.prepare('PRAGMA table_info(device_ai_settings)').all().some((c) => c.name === 'daily_notice')
    ) {
      await db.exec('ALTER TABLE device_ai_settings ADD COLUMN daily_notice TEXT NULL');
      console.log('[db] device_ai_settings: tambah kolom daily_notice');
    }
  };
  if (db.dialect === 'mysql') {
    const cols = await db
      .prepare(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'device_ai_settings' AND COLUMN_NAME LIKE 'cooldown%'`
      )
      .all();
    const names = cols.map((c) => c.COLUMN_NAME);
    if (names.includes('cooldown_minutes')) {
      await db.exec(renameMysql);
      await db.exec('UPDATE device_ai_settings SET cooldown_seconds = cooldown_minutes * 60');
      console.log('[db] device_ai_settings: cooldown_minutes -> cooldown_seconds (x60)');
    } else if (!names.includes('cooldown_seconds')) {
      await db.exec('ALTER TABLE device_ai_settings ADD COLUMN cooldown_seconds INT NOT NULL DEFAULT 300');
      console.log('[db] device_ai_settings: tambah kolom cooldown_seconds');
    }
  } else {
    const cols = db.prepare('PRAGMA table_info(device_ai_settings)').all().map((c) => c.name);
    if (cols.includes('cooldown_minutes')) {
      await db.exec(renameSqlite);
      await db.exec('UPDATE device_ai_settings SET cooldown_seconds = cooldown_minutes * 60');
      console.log('[db] device_ai_settings: cooldown_minutes -> cooldown_seconds (x60)');
    } else if (!cols.includes('cooldown_seconds')) {
      await db.exec('ALTER TABLE device_ai_settings ADD COLUMN cooldown_seconds INTEGER NOT NULL DEFAULT 300');
      console.log('[db] device_ai_settings: tambah kolom cooldown_seconds');
    }
  }
  await ensureDailyNotice();
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

async function getSettings(deviceId) {
  const row = await db
    .prepare('SELECT * FROM device_ai_settings WHERE device_id = ?')
    .get(String(deviceId));
  return row || null;
}

/** Bentuk aman untuk client: API key tidak pernah dikirim balik. */
function publicSettings(row) {
  if (!row) {
    return {
      enabled: 0,
      provider: 'gemini',
      apiUrl: '',
      model: '',
      persona: '',
      context: '',
      dailyLimit: 100,
      cooldownSeconds: 300,
      dailyNotice: '',
      usedToday: 0,
      hasApiKey: false,
    };
  }
  return {
    enabled: Number(row.enabled) ? 1 : 0,
    provider: row.provider,
    apiUrl: row.api_url || '',
    model: row.model || PROVIDERS[row.provider]?.defaultModel || '',
    persona: row.persona || '',
    context: row.context || '',
    dailyLimit: row.daily_limit,
    cooldownSeconds: Number(row.cooldown_seconds ?? 300),
    dailyNotice: row.daily_notice || '',
    usedToday: row.used_date === todayUtc() ? row.used_today : 0,
    hasApiKey: Boolean(row.api_key_encrypted),
  };
}

async function upsertSettings(deviceId, patch) {
  const existing = await getSettings(deviceId);
  const provider = PROVIDERS[patch.provider] ? patch.provider : existing?.provider || 'gemini';
  const values = {
    enabled: patch.enabled === undefined ? (existing?.enabled ?? 0) : patch.enabled ? 1 : 0,
    provider,
    api_url: patch.apiUrl !== undefined ? String(patch.apiUrl || '').trim().slice(0, 255) : existing?.api_url ?? null,
    model:
      patch.model !== undefined
        ? String(patch.model || '').trim().slice(0, 96) || PROVIDERS[provider].defaultModel
        : existing?.model || PROVIDERS[provider].defaultModel,
    persona:
      patch.persona !== undefined
        ? String(patch.persona || '').trim().slice(0, 4000) || null
        : existing?.persona ?? null,
    context:
      patch.context !== undefined
        ? String(patch.context || '').trim().slice(0, 8000) || null
        : existing?.context ?? null,
    daily_limit:
      patch.dailyLimit !== undefined
        ? Math.min(10000, Math.max(0, Number(patch.dailyLimit) || 0))
        : existing?.daily_limit ?? 100,
    cooldown_seconds:
      patch.cooldownSeconds !== undefined
        ? Math.min(86400, Math.max(0, Math.round(Number(patch.cooldownSeconds) || 0)))
        : existing?.cooldown_seconds ?? 300,
    daily_notice:
      patch.dailyNotice !== undefined
        ? String(patch.dailyNotice || '').trim().slice(0, 2000) || null
        : existing?.daily_notice ?? null,
  };

  // API key hanya ditimpa jika dikirim non-kosong; string kosong = hapus.
  let apiKeyEncrypted = existing?.api_key_encrypted ?? null;
  if (patch.apiKey !== undefined) {
    const key = String(patch.apiKey || '').trim();
    apiKeyEncrypted = key ? encrypt(key, process.env.APP_SECRET || 'wa-manager') : null;
  }

  if (existing) {
    await db
      .prepare(
        `UPDATE device_ai_settings SET enabled = ?, provider = ?, api_url = ?, api_key_encrypted = ?,
         model = ?, persona = ?, context = ?, daily_limit = ?, cooldown_seconds = ?, daily_notice = ?, updated_at = ${NOW_SQL} WHERE device_id = ?`
      )
      .run(
        values.enabled,
        values.provider,
        values.api_url,
        apiKeyEncrypted,
        values.model,
        values.persona,
        values.context,
        values.daily_limit,
        values.cooldown_seconds,
        values.daily_notice,
        String(deviceId)
      );
  } else {
    await db
      .prepare(
        `INSERT INTO device_ai_settings
         (device_id, enabled, provider, api_url, api_key_encrypted, model, persona, context, daily_limit, cooldown_seconds, daily_notice)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(deviceId),
        values.enabled,
        values.provider,
        values.api_url,
        apiKeyEncrypted,
        values.model,
        values.persona,
        values.context,
        values.daily_limit,
        values.cooldown_seconds,
        values.daily_notice
      );
  }
  return publicSettings(await getSettings(deviceId));
}

/** Cek kuota harian & increment. Return true jika masih boleh pakai AI. */
async function consumeDailyQuota(deviceId) {
  const row = await getSettings(deviceId);
  if (!row) return false;
  const today = todayUtc();
  const used = row.used_date === today ? Number(row.used_today) : 0;
  if (Number(row.daily_limit) > 0 && used >= Number(row.daily_limit)) return false;
  await db
    .prepare(
      `UPDATE device_ai_settings SET used_today = ?, used_date = ? WHERE device_id = ?`
    )
    .run(used + 1, today, String(deviceId));
  return true;
}

/** Riwayat percakapan terakhir untuk konteks (sudah dari tabel messages). */
async function buildHistory(deviceId, chatId) {
  const rows = await db
    .prepare(
      `SELECT direction, body FROM messages
       WHERE device_id = ? AND chat_id = ? AND type = 'text' AND body != ''
       ORDER BY created_at DESC, id DESC LIMIT ?`
    )
    .all(String(deviceId), String(chatId), HISTORY_LIMIT);
  return rows
    .reverse()
    .map((r) => ({ role: r.direction === 'out' ? 'assistant' : 'user', content: String(r.body).slice(0, 1000) }));
}

async function callProvider(settings, history, userText) {
  const provider = PROVIDERS[settings.provider] || PROVIDERS.gemini;
  // Rapikan URL yang user tempel (mis. berakhir /models atau /interactions).
  const baseUrl =
    normalizeBaseUrl(settings.provider, settings.api_url) || provider.defaultUrl;
  const model = settings.model || provider.defaultModel;
  const apiKey = decrypt(settings.api_key_encrypted, process.env.APP_SECRET || 'wa-manager');
  const system = [
    settings.persona || DEFAULT_PERSONA,
    settings.context ? `Info bisnis (permanen):\n${settings.context}` : '',
    settings.daily_notice ? `Pengumuman khusus HARI INI saja (jangan disebut di hari lain):\n${settings.daily_notice}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    let url;
    let init;
    if (settings.provider === 'gemini') {
      url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [
            ...history.map((h) => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.content }] })),
            { role: 'user', parts: [{ text: userText }] },
          ],
          generationConfig: { maxOutputTokens: 500, temperature: 0.7 },
        }),
      };
    } else {
      // OpenAI & compatible (custom).
      url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
      init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          max_tokens: 500,
          temperature: 0.7,
          messages: [{ role: 'system', content: system }, ...history, { role: 'user', content: userText }],
        }),
      };
    }

    const res = await fetch(url, init);
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 300);
      throw new Error(`AI HTTP ${res.status}: ${detail}`);
    }
    const data = await res.json();
    let text = '';
    if (settings.provider === 'gemini') {
      text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    } else {
      text = data?.choices?.[0]?.message?.content || '';
    }
    return String(text).trim().slice(0, 4000);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fallback AI: dipanggil dari maybeAutoReply ketika tidak ada aturan keyword
 * yang cocok. Return { messageId } atau null.
 */
async function maybeAiReply(device, { chatId, number, body, senderNumber }) {
  const settings = await getSettings(device.id);
  if (!settings || !Number(settings.enabled)) return null;
  if (!settings.api_key_encrypted) return null;
  const text = String(body || '').trim();
  if (!text) return null;

  if (!(await consumeDailyQuota(device.id))) {
    await logEvent({
      deviceId: device.id,
      level: 'WARN',
      source: 'device',
      category: 'message',
      message: `AI dilewati: batas harian tercapai (${settings.daily_limit}/hari) dari ${senderNumber || number}`,
      detail: { chatId, usedToday: settings.used_today, dailyLimit: settings.daily_limit },
    }).catch(() => {});
    return null;
  }

  const history = await buildHistory(device.id, chatId);
  const reply = await callProvider(settings, history, text);
  if (!reply) {
    await logEvent({
      deviceId: device.id,
      level: 'WARN',
      source: 'device',
      category: 'message',
      message: `AI membalas kosong untuk ${senderNumber || number}`,
      detail: { chatId, question: text.slice(0, 200) },
    }).catch(() => {});
    return null;
  }

  await logEvent({
    deviceId: device.id,
    level: 'INFO',
    source: 'device',
    category: 'message',
    message: `AI membalas ${senderNumber || number}`,
    detail: {
      chatId,
      provider: settings.provider,
      model: settings.model,
      question: text.slice(0, 300),
      reply: reply.slice(0, 500),
      historyCount: history.length,
      usedToday: (settings.used_date === todayUtc() ? Number(settings.used_today) : 0) + 1,
      dailyLimit: settings.daily_limit,
    },
  }).catch(() => {});

  const { enqueueMessage } = require('../messages/messageQueue');
  const message = await enqueueMessage({
    device,
    number: senderNumber || number,
    chatId,
    type: 'text',
    body: reply,
    source: 'ai_reply',
    idempotencyKey: null,
    quote: null,
  });

  // Kuota: balasan AI juga memotong kuota pemilik device (-1).
  try {
    if (device?.owner_user_id) {
      const quotaService = require('../quota/quotaService');
      await quotaService.tryConsume(
        device.owner_user_id,
        1,
        'ai_reply',
        message?.id || null,
        quotaService.ledgerNote(device, chatId, senderNumber || number, reply, 'Balasan AI')
      );
    }
  } catch {
    // potongan kuota tidak boleh menggagalkan balasan
  }

  return { messageId: message?.id || null };
}

// ---- dipakai route ----

/** Tes konfigurasi AI tanpa mengirim ke WhatsApp & tanpa mengurangi kuota. */
async function testReply(deviceId, message) {
  const settings = await getSettings(deviceId);
  if (!settings || !settings.api_key_encrypted) {
    throw new ApiError(400, 'NO_API_KEY', 'API Key belum diisi.');
  }
  try {
    const reply = await callProvider(settings, [], String(message || 'Halo'));
    await logEvent({
      deviceId: String(deviceId),
      level: 'INFO',
      source: 'device',
      category: 'message',
      message: `AI tes konfigurasi berhasil (${settings.provider})`,
      detail: { provider: settings.provider, model: settings.model, reply: String(reply).slice(0, 300) },
    }).catch(() => {});
    return reply;
  } catch (e) {
    await logEvent({
      deviceId: String(deviceId),
      level: 'WARN',
      source: 'device',
      category: 'message',
      message: `AI tes konfigurasi gagal (${settings.provider}): ${e.message || e}`,
      detail: { provider: settings.provider, model: settings.model },
    }).catch(() => {});
    throw e;
  }
}

async function getForDevice(deviceId) {
  return publicSettings(await getSettings(deviceId));
}

async function updateForDevice(deviceId, patch) {
  if (patch.provider && !PROVIDERS[patch.provider]) {
    throw new ApiError(400, 'INVALID_PROVIDER', 'Provider tidak dikenal.');
  }
  const before = await getSettings(deviceId);
  const item = await upsertSettings(deviceId, patch);

  // Audit trail: catat perubahan konfigurasi AI (API key tidak pernah dicatat).
  try {
    const changes = [];
    if (patch.enabled !== undefined && (before?.enabled ? 1 : 0) !== item.enabled) {
      changes.push(`AI ${item.enabled ? 'diaktifkan' : 'dinonaktifkan'}`);
    }
    if (patch.provider !== undefined && (before?.provider || '') !== item.provider) {
      changes.push(`provider: ${before?.provider || '(kosong)'} -> ${item.provider}`);
    }
    if (patch.model !== undefined && (before?.model || '') !== item.model) {
      changes.push(`model: ${before?.model || '(default)'} -> ${item.model}`);
    }
    if (patch.apiKey !== undefined) {
      changes.push(patch.apiKey ? 'API key diganti' : 'API key dihapus');
    }
    if (patch.cooldownSeconds !== undefined && Number(before?.cooldown_seconds ?? 300) !== item.cooldownSeconds) {
      changes.push(`cooldown: ${before?.cooldown_seconds ?? 300}s -> ${item.cooldownSeconds}s`);
    }
    if (patch.dailyNotice !== undefined && (before?.daily_notice || '') !== (item.dailyNotice || '')) {
      changes.push(item.dailyNotice ? 'Info hari ini diisi' : 'Info hari ini dikosongkan');
    }
    if (changes.length) {
      await logEvent({
        deviceId: String(deviceId),
        level: 'INFO',
        source: 'device',
        category: 'config',
        message: `Konfigurasi AI diubah: ${changes.join('; ')}`,
        detail: { changes },
      });
    }
  } catch {
    // logging audit tidak boleh menggagalkan penyimpanan
  }
  return item;
}

module.exports = {
  PROVIDERS,
  normalizeBaseUrl,
  ensureAiSchema,
  ensureCooldownColumn,
  maybeAiReply,
  getForDevice,
  updateForDevice,
  testReply,
};
