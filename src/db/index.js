'use strict';

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { STORAGE_ROOT, resolveFromController } = require('../config/paths');

const DB_PATH = process.env.DB_PATH
  ? resolveFromController(process.env.DB_PATH)
  : path.join(STORAGE_ROOT, 'controller.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

function ensureSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','pending')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      pm_name TEXT NOT NULL UNIQUE,
      number TEXT NOT NULL,
      token_encrypted TEXT NOT NULL,
      port INTEGER NOT NULL UNIQUE,
      webhook1 TEXT,
      wbtoken1 TEXT,
      webhook2 TEXT,
      wbtoken2 TEXT,
      auto_start INTEGER NOT NULL DEFAULT 0,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      shared_with_user_id TEXT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_devices_owner ON devices(owner_user_id);
    CREATE INDEX IF NOT EXISTS idx_devices_shared ON devices(shared_with_user_id);

    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      token_hint TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      scopes TEXT NOT NULL DEFAULT '[]',
      device_scope TEXT NULL,
      expires_at TEXT NULL,
      last_used_at TEXT NULL,
      revoked_at TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);

    CREATE TABLE IF NOT EXISTS message_jobs (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL REFERENCES devices(id),
      wa_message_id TEXT NULL,
      number TEXT NOT NULL,
      chat_id TEXT NULL,
      type TEXT NOT NULL DEFAULT 'text',
      payload TEXT NOT NULL,
      idempotency_key TEXT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_run_at TEXT NULL,
      error TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_device_status ON message_jobs(device_id, status);

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL REFERENCES devices(id),
      wa_message_id TEXT NULL,
      number TEXT NOT NULL,
      chat_id TEXT NULL,
      sender_jid TEXT NULL,
      sender_number TEXT NULL,
      sender_lid TEXT NULL,
      sender_name TEXT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('in','out')),
      source TEXT NOT NULL CHECK (source IN ('rest_api','pesan_murni')),
      type TEXT NOT NULL DEFAULT 'text',
      body TEXT,
      media_path TEXT,
      media_mime TEXT,
      media_size INTEGER,
      caption TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      ack_at TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_messages_device_time ON messages(device_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS logs (
      id TEXT PRIMARY KEY,
      device_id TEXT NULL,
      level TEXT NOT NULL DEFAULT 'INFO',
      source TEXT NOT NULL,
      category TEXT NOT NULL,
      message TEXT NOT NULL,
      detail TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_logs_device_time ON logs(device_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_logs_created ON logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_logs_level_time ON logs(level, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_logs_source_time ON logs(source, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_logs_category_time ON logs(category, created_at DESC);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NULL,
      device_id TEXT NULL,
      action TEXT NOT NULL,
      detail TEXT,
      ip TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    -- Mapping LID (alamat anonim WhatsApp) <-> nomor telepon (PN) + nama kontak.
    -- Disimpan per device karena satu nomor bisa punya LID berbeda per akun.
    --   notify_name  : nama yang dipakai kontak sendiri di WA (pushName / notify)
    --   contact_name : nama yang tersimpan di buku kontak HP (contacts.upsert/update)
    -- lid / number boleh NULL kalau baru salah satu yang diketahui.
    CREATE TABLE IF NOT EXISTS lid_map (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      lid TEXT,
      number TEXT,
      notify_name TEXT,
      contact_name TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_lid_map_device_lid
      ON lid_map(device_id, lid) WHERE lid IS NOT NULL;
    -- Nomor tidak dijadikan UNIQUE: satu nomor bisa punya lebih dari satu LID
    -- (mis. LID lama & baru), jadi cukup index biasa untuk pencarian.
    CREATE INDEX IF NOT EXISTS idx_lid_map_device_number
      ON lid_map(device_id, number) WHERE number IS NOT NULL;

    -- Nama/subjek grup WhatsApp (dari event groups.upsert/update, chats.*,
    -- messaging-history.set) supaya percakapan grup bisa ditampilkan dengan
    -- nama grup, bukan hanya ID-nya.
    CREATE TABLE IF NOT EXISTS wa_groups (
      device_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      subject TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (device_id, group_id)
    );
  `);
}

function migrateLidMap() {
  // Schema lama: (device_id, lid NOT NULL, number NOT NULL) tanpa kolom nama.
  // Rebuild supaya bisa menyimpan kontak yang baru diketahui LID atau nomornya
  // saja, plus nama notify & nama kontak dari HP.
  const cols = db.prepare('PRAGMA table_info(lid_map)').all();
  if (!cols.length) return;
  const hasId = cols.some((c) => c.name === 'id');
  const hasNotify = cols.some((c) => c.name === 'notify_name');
  const hasContact = cols.some((c) => c.name === 'contact_name');
  const numberNullable = cols.find((c) => c.name === 'number')?.notnull === 0;
  const lidNullable = cols.find((c) => c.name === 'lid')?.notnull === 0;
  if (hasId && hasNotify && hasContact && numberNullable && lidNullable) return;

  const rebuild = db.transaction(() => {
    db.exec(`
      DROP INDEX IF EXISTS idx_lid_map_number;
      DROP INDEX IF EXISTS idx_lid_map_device_lid;
      DROP INDEX IF EXISTS idx_lid_map_device_number;
      CREATE TABLE lid_map_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        lid TEXT,
        number TEXT,
        notify_name TEXT,
        contact_name TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO lid_map_new (device_id, lid, number, notify_name, contact_name, updated_at)
        SELECT device_id, lid, number, NULL, NULL, updated_at FROM lid_map;
      DROP TABLE lid_map;
      ALTER TABLE lid_map_new RENAME TO lid_map;
      CREATE UNIQUE INDEX idx_lid_map_device_lid
        ON lid_map(device_id, lid) WHERE lid IS NOT NULL;
      CREATE INDEX idx_lid_map_device_number
        ON lid_map(device_id, number) WHERE number IS NOT NULL;
    `);
  });
  rebuild();
  console.log('[db] migrated lid_map to support contact names (notify + contact)');
}

function migrateUsersStatus() {
  // DB lama punya CHECK (status IN ('active','inactive')). Tambahkan 'pending'
  // untuk alur registrasi + approval admin. Rebuild tabel hanya kalau perlu.
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
  if (!row || /'pending'/.test(row.sql)) return;

  db.pragma('foreign_keys = OFF');
  const rebuild = db.transaction(() => {
    db.exec(`
      CREATE TABLE users_new (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','pending')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO users_new (id, name, email, password_hash, role, status, created_at, updated_at)
        SELECT id, name, email, password_hash, role, status, created_at, updated_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
    `);
  });
  rebuild();
  db.pragma('foreign_keys = ON');
  console.log('[db] migrated users.status to support pending approval');
}

function hasColumn(table, column) {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((c) => c.name === column);
}

/**
 * Dukungan chatId / JID penuh (PN, @lid, @g.us, @newsletter) di messages dan
 * message_jobs. DB lama ditambah kolom `chat_id` lalu diisi dari data yang ada:
 *   - grup lama (120363...@g.us) dikenali dari prefix id grup
 *   - LID lama yang sudah punya mapping di lid_map -> @lid
 *   - sisanya dianggap chat pribadi PN -> @s.whatsapp.net
 */
function migrateChatId() {
  let changed = false;
  if (!hasColumn('messages', 'chat_id')) {
    db.exec('ALTER TABLE messages ADD COLUMN chat_id TEXT NULL');
    changed = true;
  }
  if (!hasColumn('message_jobs', 'chat_id')) {
    db.exec('ALTER TABLE message_jobs ADD COLUMN chat_id TEXT NULL');
    changed = true;
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_messages_device_chat ON messages(device_id, chat_id, created_at DESC)'
  );

  const missing = db
    .prepare("SELECT COUNT(*) c FROM messages WHERE chat_id IS NULL OR chat_id = ''")
    .get().c;
  if (missing > 0) {
    db.prepare(
      `UPDATE messages
       SET chat_id = CASE
         WHEN number LIKE '%@%' THEN lower(number)
         WHEN number LIKE '120363%' AND length(number) >= 15 THEN number || '@g.us'
         WHEN EXISTS (
           SELECT 1 FROM lid_map l
           WHERE l.device_id = messages.device_id AND l.lid = messages.number
         ) THEN number || '@lid'
         ELSE number || '@s.whatsapp.net'
       END
       WHERE chat_id IS NULL OR chat_id = ''`
    ).run();
    changed = true;
  }

  const missingJobs = db
    .prepare("SELECT COUNT(*) c FROM message_jobs WHERE chat_id IS NULL OR chat_id = ''")
    .get().c;
  if (missingJobs > 0) {
    db.prepare(
      `UPDATE message_jobs
       SET chat_id = COALESCE(
         (SELECT m.chat_id FROM messages m WHERE m.id = message_jobs.id),
         CASE
           WHEN number LIKE '%@%' THEN lower(number)
           WHEN number LIKE '120363%' AND length(number) >= 15 THEN number || '@g.us'
           WHEN EXISTS (
             SELECT 1 FROM lid_map l
             WHERE l.device_id = message_jobs.device_id AND l.lid = message_jobs.number
           ) THEN number || '@lid'
           ELSE number || '@s.whatsapp.net'
         END
       )
       WHERE chat_id IS NULL OR chat_id = ''`
    ).run();
    changed = true;
  }

  if (changed) console.log('[db] migrated messages/message_jobs to support chat_id (JID penuh)');
}

/**
 * Kolom pengirim pesan grup: `sender_jid` (participant asli), `sender_number`
 * (PN hasil resolve LID), `sender_lid`, dan `sender_name` (pushName saat kirim).
 */
function migrateMessageSender() {
  const columns = [
    ['sender_jid', 'TEXT NULL'],
    ['sender_number', 'TEXT NULL'],
    ['sender_lid', 'TEXT NULL'],
    ['sender_name', 'TEXT NULL'],
  ];
  let changed = false;
  for (const [name, type] of columns) {
    if (!hasColumn('messages', name)) {
      db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${type}`);
      changed = true;
    }
  }
  if (changed) console.log('[db] migrated messages to support pengirim grup');
}

function seedSuperAdmin() {
  const email = String(
    process.env.SUPERADMIN_EMAIL || process.env.ADMIN_EMAIL || 'admin@wa.local'
  )
    .toLowerCase()
    .trim();
  const password = String(
    process.env.SUPERADMIN_PASSWORD || process.env.ADMIN_PASSWORD || 'rahasia123'
  );
  const name = String(process.env.SUPERADMIN_NAME || 'Super Admin');

  // eslint-disable-next-line global-require
  const bcrypt = require('bcryptjs');
  const hash = bcrypt.hashSync(password, 10);

  const exists = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (exists) {
    // Set RESET_SUPERADMIN=1 untuk memaksa update password/role/status superadmin
    // yang sudah ada. Berguna kalau password di .env diganti tapi user sudah ada.
    if (process.env.RESET_SUPERADMIN === '1') {
      db.prepare(
        `UPDATE users
         SET password_hash = ?, role = 'admin', status = 'active',
             name = COALESCE(NULLIF(?, ''), name), updated_at = datetime('now')
         WHERE id = ?`
      ).run(hash, name, exists.id);
      console.log(`[db] reset superadmin: ${email}`);
    } else {
      console.log(`[db] superadmin sudah ada, dilewati: ${email}`);
    }
    return;
  }

  const id = `u_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(
    "INSERT INTO users (id, name, email, password_hash, role, status) VALUES (?, ?, ?, ?, 'admin', 'active')"
  ).run(id, name, email, hash);
  console.log(`[db] seeded superadmin: ${email}`);
}

function initDb() {
  ensureSchema();
  migrateUsersStatus();
  migrateLidMap();
  migrateChatId();
  migrateMessageSender();
  seedSuperAdmin();
  return db;
}

module.exports = { db, initDb, DB_PATH };
