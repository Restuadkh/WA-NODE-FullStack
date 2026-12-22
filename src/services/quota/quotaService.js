'use strict';

/**
 * Layanan kuota blast/API per user.
 *
 * Model: saldo kuota disimpan per user (users.quota_balance). Setiap pengiriman
 * via blast atau REST API memotong saldo 1 per penerima/pesan. Pesan yang
 * diketik manual di WhatsApp (source = pesan_murni) TIDAK memotong kuota.
 *
 * Reset harian: kalau user punya `quota_daily` > 0, saldo diisi ulang ke nilai
 * itu setiap hari (mengikuti tanggal UTC) lewat tabel quota_ledger; kalau 0,
 * saldo berkurang permanen (model top-up).
 */

const { db, NOW_SQL } = require('../../db');
const { newId } = require('../../utils/crypto');

/** Tanggal UTC `YYYY-MM-DD` untuk kunci harian ledger. */
function todayKey(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString().slice(0, 10);
}

/** Pastikan kolom kuota di tabel users ada (migrasi ringan saat runtime). */
async function ensureColumns() {
  let names = new Set();
  if (db.dialect === 'mysql') {
    const rows = await db
      .prepare(
        `SELECT COLUMN_NAME AS name FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'`
      )
      .all();
    names = new Set(rows.map((r) => r.name || r.COLUMN_NAME));
  } else {
    const rows = await db.prepare('PRAGMA table_info(users)').all();
    names = new Set(rows.map((r) => r.name));
  }
  if (!names.has('quota_balance')) {
    await db.exec('ALTER TABLE users ADD COLUMN quota_balance INTEGER NOT NULL DEFAULT 0');
  }
  if (!names.has('quota_daily')) {
    await db.exec('ALTER TABLE users ADD COLUMN quota_daily INTEGER NOT NULL DEFAULT 0');
  }
}

/**
 * Pastikan schema kuota siap: kolom users + tabel quota_ledger.
 * Dipanggil sekali dari initDb.
 */
async function ensureQuotaSchema() {
  await ensureColumns();
  if (db.dialect === 'mysql') {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS quota_ledger (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        day VARCHAR(10) NOT NULL,
        delta INT NOT NULL,
        balance_after INT NOT NULL,
        reason VARCHAR(64) NOT NULL,
        ref_id VARCHAR(64) NULL,
        note VARCHAR(255) NULL,
        created_at VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s')),
        KEY idx_quota_ledger_user_day (user_id, day),
        KEY idx_quota_ledger_ref (ref_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
  } else {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS quota_ledger (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        day TEXT NOT NULL,
        delta INTEGER NOT NULL,
        balance_after INTEGER NOT NULL,
        reason TEXT NOT NULL,
        ref_id TEXT NULL,
        note TEXT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_quota_ledger_user_day ON quota_ledger(user_id, day);
      CREATE INDEX IF NOT EXISTS idx_quota_ledger_ref ON quota_ledger(ref_id);
    `);
  }
}

/** Baca satu user (dipakai helper berikut). */
async function getUser(userId) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(String(userId));
}

/**
 * Terapkan daily reset untuk user: kalau quota_daily > 0 dan ledger belum
 * mencatat grant untuk hari ini, tambahkan delta = quota_daily (saldo
 * diakumulasi, bukan di-reset — top-up harian berjalan tanpa kehilangan sisa).
 */
async function applyDailyGrant(userId) {
  const user = await getUser(userId);
  if (!user) return null;
  const daily = Number(user.quota_daily || 0);
  if (daily <= 0) return user;
  const day = todayKey();
  const key = `daily:${day}`;
  const existing = await db
    .prepare("SELECT id FROM quota_ledger WHERE user_id = ? AND reason = 'daily_grant' AND ref_id = ?")
    .get(userId, key);
  if (existing) return user;
  await addQuota(userId, daily, 'daily_grant', key, `Kuota harian ${day}`);
  return getUser(userId);
}

/**
 * Tambah kuota (top-up / grant admin / grant harian).
 * Tidak boleh negatif.
 */
async function addQuota(userId, amount, reason, refId = null, note = null) {
  const amt = Math.max(0, Math.round(Number(amount) || 0));
  if (amt <= 0) return getBalance(userId);
  const user = await getUser(userId);
  if (!user) throw new Error(`User ${userId} tidak ditemukan.`);
  const next = Number(user.quota_balance || 0) + amt;
  await db
    .prepare(`UPDATE users SET quota_balance = ?, updated_at = ${NOW_SQL} WHERE id = ?`)
    .run(next, userId);
  await db
    .prepare(
      `INSERT INTO quota_ledger (id, user_id, day, delta, balance_after, reason, ref_id, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(newId('q'), userId, todayKey(), amt, next, String(reason || 'adjust'), refId, note);
  return next;
}

/** Kurangi kuota manual (koreksi admin). Bisa membuat saldo minus jika salah pakai; dipagari 0. */
async function deductQuota(userId, amount, reason, refId = null, note = null) {
  const amt = Math.max(0, Math.round(Number(amount) || 0));
  if (amt <= 0) return getBalance(userId);
  const user = await getUser(userId);
  if (!user) throw new Error(`User ${userId} tidak ditemukan.`);
  const next = Math.max(0, Number(user.quota_balance || 0) - amt);
  await db
    .prepare(`UPDATE users SET quota_balance = ?, updated_at = ${NOW_SQL} WHERE id = ?`)
    .run(next, userId);
  await db
    .prepare(
      `INSERT INTO quota_ledger (id, user_id, day, delta, balance_after, reason, ref_id, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(newId('q'), userId, todayKey(), -amt, next, String(reason || 'adjust'), refId, note);
  return next;
}

/** Ambil saldo kuota user (tanpa mengubah apa pun). */
async function getBalance(userId) {
  const user = await getUser(userId);
  return Number(user?.quota_balance || 0);
}

/**
 * Coba potong kuota sebesar `amount`.
 * Return { ok, balance }. Kalau saldo kurang, ok=false dan saldo tidak berubah.
 */
async function tryConsume(userId, amount, reason, refId = null, note = null) {
  await applyDailyGrant(userId);
  const amt = Math.max(0, Math.round(Number(amount) || 0));
  if (amt <= 0) return { ok: true, balance: await getBalance(userId) };
  const user = await getUser(userId);
  if (!user) return { ok: false, balance: 0 };
  const balance = Number(user.quota_balance || 0);
  if (balance < amt) return { ok: false, balance };
  const next = balance - amt;
  await db
    .prepare(`UPDATE users SET quota_balance = ?, updated_at = ${NOW_SQL} WHERE id = ?`)
    .run(next, userId);
  await db
    .prepare(
      `INSERT INTO quota_ledger (id, user_id, day, delta, balance_after, reason, ref_id, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(newId('q'), userId, todayKey(), -amt, next, String(reason || 'consume'), refId, note);
  return { ok: true, balance: next };
}

/** Ringkasan kuota user untuk UI: saldo, kuota harian, terpakai hari ini. */
async function getSummary(userId) {
  await applyDailyGrant(userId);
  const user = await getUser(userId);
  if (!user) return null;
  const day = todayKey();
  const used = await db
    .prepare(
      `SELECT COALESCE(SUM(-delta), 0) AS used FROM quota_ledger
       WHERE user_id = ? AND day = ? AND delta < 0`
    )
    .get(userId, day);
  const grantedToday = await db
    .prepare(
      `SELECT COALESCE(SUM(delta), 0) AS granted FROM quota_ledger
       WHERE user_id = ? AND day = ? AND delta > 0`
    )
    .get(userId, day);
  return {
    balance: Number(user.quota_balance || 0),
    daily: Number(user.quota_daily || 0),
    usedToday: Number(used?.used || 0),
    grantedToday: Number(grantedToday?.granted || 0),
    day,
  };
}

/** Riwayat ledger (terbaru dulu). */
async function listLedger(userId, limit = 50) {
  const lim = Math.min(200, Math.max(1, Number(limit) || 50));
  return db
    .prepare('SELECT * FROM quota_ledger WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ' + lim)
    .all(String(userId));
}

/**
 * Note ledger yang seragam & mudah dibaca di Riwayat Kuota:
 *   personal : "NamaKontak (62812xxx) — text pesan"
 *   grup     : "Nama Grup (id-grup) — text pesan"
 * Cuplikan text dibatasi 20 karakter. Nama kontak/grup diambil dari
 * lid_map & wa_groups; kalau tidak ketemu, tampil nomor/ID saja.
 */
function ledgerNote(device, chatId, number, text, label = '') {
  let who = String(number || chatUserSafe(chatId) || '').trim();
  const isGroup = /@g\.us$/i.test(String(chatId || ''));
  try {
    if (device?.id) {
      if (isGroup) {
        const g = db
          .prepare('SELECT subject FROM wa_groups WHERE device_id = ? AND (group_id = ? OR group_id = ?)')
          .get(String(device.id), String(chatId || ''), `${who}@g.us`);
        if (g?.subject) who = `${g.subject} (${chatId})`;
      } else if (who) {
        const c = db
          .prepare(
            'SELECT contact_name, notify_name FROM lid_map WHERE device_id = ? AND number = ? ORDER BY updated_at DESC LIMIT 1'
          )
          .get(String(device.id), who);
        const name = c?.contact_name || c?.notify_name || null;
        if (name) who = `${name} (${who})`;
      }
    }
  } catch {
    // dekorasi nama gagal -> pakai nomor/ID saja
  }
  const parts = [String(label || '').trim(), who].filter(Boolean);
  const snippet = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20);
  if (snippet) parts.push(snippet);
  return parts.join(' — ').slice(0, 191);
}

/** chatUser tanpa import tambahan: ambil bagian sebelum @. */
function chatUserSafe(jid) {
  const s = String(jid || '');
  const at = s.indexOf('@');
  return at > 0 ? s.slice(0, at) : '';
}

/**
 * Bootstrap kuota awal: user yang belum punya catatan ledger sama sekali dan
 * saldo 0 mendapat kuota default — admin: QUOTA_DEFAULT_ADMIN (default 100000),
 * member: QUOTA_DEFAULT_USER (default 50, bisa 0 = harus top-up dulu).
 * Dijalankan sekali saat start; user yang sudah aktif bertransaksi tidak tersentuh.
 */
async function bootstrapDefaultQuota() {
  const adminDefault = Math.max(0, Math.round(Number(process.env.QUOTA_DEFAULT_ADMIN ?? 100000)));
  const userDefault = Math.max(0, Math.round(Number(process.env.QUOTA_DEFAULT_USER ?? 50)));
  const rows = await db
    .prepare(
      `SELECT u.id, u.role FROM users u
       LEFT JOIN quota_ledger q ON q.user_id = u.id
       WHERE u.quota_balance = 0 AND q.id IS NULL`
    )
    .all();
  for (const row of rows) {
    const amount = row.role === 'admin' ? adminDefault : userDefault;
    if (amount <= 0) continue;
    await db
      .prepare('UPDATE users SET quota_balance = ?, updated_at = ' + NOW_SQL + ' WHERE id = ?')
      .run(amount, row.id);
    await db
      .prepare(
        `INSERT INTO quota_ledger (id, user_id, day, delta, balance_after, reason, ref_id, note)
         VALUES (?, ?, ?, ?, ?, 'bootstrap', NULL, ?)`
      )
      .run(newId('q'), row.id, todayKey(), amount, amount, 'Kuota awal otomatis');
  }
  if (rows.length) console.log(`[quota] bootstrap kuota awal untuk ${rows.length} user`);
}

module.exports = {
  ensureQuotaSchema,
  bootstrapDefaultQuota,
  applyDailyGrant,
  addQuota,
  deductQuota,
  getBalance,
  tryConsume,
  getSummary,
  listLedger,
  ledgerNote,
};
