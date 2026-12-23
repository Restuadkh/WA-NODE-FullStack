'use strict';

/**
 * Layanan permintaan top-up kuota (QRIS statis + konfirmasi screenshot).
 *
 * Alur:
 *  1. Member membuat permintaan top-up (pilih paket) -> status `pending`.
 *  2. Member upload screenshot bukti bayar -> status `waiting_confirmation`.
 *  3. Admin menyetujui (kuota ditambahkan + ledger reason 'topup') atau menolak.
 *
 * Konfigurasi via env:
 *   TOPUP_PACKAGES  contoh: "25:0,150:25000,500:75000,2000:200000"
 *                           (format kuota:harga; harga 0 = gratis/promo)
 *   QRIS_IMAGE_PATH path file gambar QRIS statis yang ditampilkan ke member.
 */

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { db, NOW_SQL } = require('../../db');
const { ApiError } = require('../../utils/errors');
const { newId } = require('../../utils/crypto');

async function ensureTopupSchema() {
  if (db.dialect === 'mysql') {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS quota_topups (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        package_quota INT NOT NULL,
        price INT NOT NULL DEFAULT 0,
        status VARCHAR(32) NOT NULL DEFAULT 'pending',
        proof_path VARCHAR(512) NULL,
        proof_mime VARCHAR(128) NULL,
        note_user VARCHAR(500) NULL,
        note_admin VARCHAR(255) NULL,
        reviewed_by VARCHAR(64) NULL,
        reviewed_at VARCHAR(32) NULL,
        created_at VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s')),
        updated_at VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s')),
        KEY idx_topups_user (user_id),
        KEY idx_topups_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
  } else {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS quota_topups (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        package_quota INTEGER NOT NULL,
        price INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        proof_path TEXT NULL,
        proof_mime TEXT NULL,
        note_user TEXT NULL,
        note_admin TEXT NULL,
        reviewed_by TEXT NULL,
        reviewed_at TEXT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_topups_user ON quota_topups(user_id);
      CREATE INDEX IF NOT EXISTS idx_topups_status ON quota_topups(status);
    `);
  }
}

/** Parse env TOPUP_PACKAGES -> array {quota, price, label}. */
function getPackages() {
  const raw = process.env.TOPUP_PACKAGES || '150:25000,500:75000,2000:200000';
  return raw
    .split(',')
    .map((part) => {
      const [q, p] = String(part).split(':').map((x) => Number(String(x).trim()));
      if (!Number.isFinite(q) || q <= 0) return null;
      const price = Number.isFinite(p) ? Math.max(0, Math.round(p)) : 0;
      return {
        quota: Math.round(q),
        price,
        label: `${q} kuota${price ? ` — Rp ${price.toLocaleString('id-ID')}` : ' — Gratis'}`,
      };
    })
    .filter(Boolean);
}

/** Info konfigurasi untuk UI member (paket + ketersediaan QRIS). */
function getConfig() {
  return {
    packages: getPackages(),
    qrisAvailable: Boolean(process.env.QRIS_IMAGE_PATH),
  };
}

async function getById(id) {
  return db.prepare('SELECT * FROM quota_topups WHERE id = ?').get(String(id));
}

/** Member membuat permintaan top-up (status awal `pending`). */
async function createRequest(userId, packageQuota, noteUser) {
  const pkg = getPackages().find((p) => p.quota === Math.round(Number(packageQuota)));
  if (!pkg) throw new ApiError(400, 'INVALID_PACKAGE', 'Paket top-up tidak dikenal.');

  // Kunci: 1 user hanya boleh punya 1 top-up aktif (belum selesai).
  // Ini mencegah dobel request saat refresh/klik ulang, dan memaksa alur
  // diselesaikan (upload bukti) atau dibatalkan dulu.
  const active = await db
    .prepare(
      `SELECT * FROM quota_topups
       WHERE user_id = ? AND status IN ('pending', 'waiting_confirmation')
       ORDER BY created_at DESC, id DESC LIMIT 1`
    )
    .get(String(userId));
  if (active) {
    throw new ApiError(
      409,
      'TOPUP_IN_PROGRESS',
      'Masih ada top-up yang belum selesai. Lanjutkan pembayaran atau batalkan dulu.',
      { topup: active }
    );
  }

  const id = newId('tp');
  await db
    .prepare(
      `INSERT INTO quota_topups (id, user_id, package_quota, price, status, note_user)
       VALUES (?, ?, ?, ?, 'pending', ?)`
    )
    .run(id, userId, pkg.quota, pkg.price, noteUser ? String(noteUser).slice(0, 500) : null);
  return getById(id);
}

/**
 * Member mengupload screenshot bukti bayar.
 * Hanya pemilik permintaan dan hanya saat masih `pending`/`waiting_confirmation`.
 */
async function uploadProof(userId, topupId, file) {
  const row = await getById(topupId);
  if (!row || row.user_id !== String(userId)) {
    throw new ApiError(404, 'NOT_FOUND', 'Permintaan top-up tidak ditemukan.');
  }
  if (!['pending', 'waiting_confirmation'].includes(row.status)) {
    throw new ApiError(409, 'INVALID_STATUS', 'Permintaan ini sudah diproses admin.');
  }
  if (!file) throw new ApiError(400, 'PROOF_REQUIRED', 'Screenshot bukti bayar wajib diupload.');
  const okMime = ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype);
  if (!okMime) throw new ApiError(400, 'INVALID_MIME', 'Bukti pembayaran harus gambar JPG/PNG/WebP.');
  if (file.size > 5 * 1024 * 1024) throw new ApiError(413, 'MEDIA_TOO_LARGE', 'Ukuran maksimal 5MB.');

  const mediaRoot = process.env.MEDIA_ROOT || path.join(process.cwd(), 'storage', 'media');
  const dir = path.join(mediaRoot, 'topups', String(userId));
  await fs.mkdir(dir, { recursive: true });
  const ext = path.extname(file.originalname || '') || '.jpg';
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  const dest = path.join(dir, name);
  await fs.writeFile(dest, file.buffer);

  await db
    .prepare(
      `UPDATE quota_topups SET proof_path = ?, proof_mime = ?, status = 'waiting_confirmation', updated_at = ${NOW_SQL} WHERE id = ?`
    )
    .run(dest, file.mimetype, topupId);
  return getById(topupId);
}

/** Admin: setujui -> tambah kuota user + catat ledger reason 'topup'. */
async function approve(topupId, adminUserId, noteAdmin) {
  const row = await getById(topupId);
  if (!row) throw new ApiError(404, 'NOT_FOUND', 'Permintaan top-up tidak ditemukan.');
  if (row.status !== 'waiting_confirmation') {
    throw new ApiError(409, 'INVALID_STATUS', 'Hanya permintaan yang sudah mengirim bukti bayar yang bisa disetujui.');
  }
  const quotaService = require('./quotaService');
  await quotaService.addQuota(
    row.user_id,
    row.package_quota,
    'topup',
    row.id,
    noteAdmin ? `Top-up disetujui: ${String(noteAdmin).slice(0, 200)}` : 'Top-up disetujui admin'
  );
  await db
    .prepare(
      `UPDATE quota_topups SET status = 'approved', reviewed_by = ?, note_admin = ?, reviewed_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`
    )
    .run(adminUserId, noteAdmin ? String(noteAdmin).slice(0, 255) : null, topupId);
  return getById(topupId);
}

/** Admin: tolak permintaan. */
async function reject(topupId, adminUserId, noteAdmin) {
  const row = await getById(topupId);
  if (!row) throw new ApiError(404, 'NOT_FOUND', 'Permintaan top-up tidak ditemukan.');
  if (!['pending', 'waiting_confirmation'].includes(row.status)) {
    throw new ApiError(409, 'INVALID_STATUS', 'Permintaan sudah diproses.');
  }
  await db
    .prepare(
      `UPDATE quota_topups SET status = 'rejected', reviewed_by = ?, note_admin = ?, reviewed_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`
    )
    .run(adminUserId, noteAdmin ? String(noteAdmin).slice(0, 255) : null, topupId);
  return getById(topupId);
}

/**
 * Member membatalkan permintaan top-up miliknya sendiri.
 * Hanya boleh saat masih pending/waiting_confirmation (belum diproses admin).
 */
async function cancel(userId, topupId) {
  const row = await getById(topupId);
  if (!row || row.user_id !== String(userId)) {
    throw new ApiError(404, 'NOT_FOUND', 'Permintaan top-up tidak ditemukan.');
  }
  if (!['pending', 'waiting_confirmation'].includes(row.status)) {
    throw new ApiError(409, 'INVALID_STATUS', 'Permintaan ini sudah diproses admin dan tidak bisa dibatalkan.');
  }
  await db
    .prepare(
      `UPDATE quota_topups SET status = 'cancelled', note_admin = ?, reviewed_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`
    )
    .run('Dibatalkan oleh pengguna', topupId);
  return getById(topupId);
}

module.exports = {
  ensureTopupSchema,
  getPackages,
  getConfig,
  getById,
  createRequest,
  uploadProof,
  approve,
  reject,
  cancel,
};
