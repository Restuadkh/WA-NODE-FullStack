'use strict';

/**
 * Lapisan database controller.
 *
 * Mendukung dua pilihan lewat env `DB_CLIENT`:
 *   - `sqlite` (default) : better-sqlite3, file di `DB_PATH` (default storage/controller.db)
 *   - `mysql`            : mysql2 (MySQL 8.0.13+ / MariaDB 10.4+), koneksi lewat
 *                          DB_HOST / DB_PORT / DB_USER / DB_PASSWORD / DB_NAME
 *                          (alias MYSQL_* juga diterima)
 *
 * Bentuk API `db` sama untuk keduanya:
 *   await db.prepare(sql).get(...params)
 *   await db.prepare(sql).all(...params)
 *   await db.prepare(sql).run(...params) -> { changes, lastInsertRowid }
 *   await db.exec(sql)
 *   await db.transaction(async (tx) => { ... tx.prepare(...) ... })
 *
 * Driver SQLite aslinya sinkron; `await` pada nilai sinkron tetap valid jadi
 * seluruh kode pemanggil aman untuk kedua driver.
 */

const path = require('path');
const fs = require('fs');
const { STORAGE_ROOT, resolveFromController } = require('../config/paths');

const DB_CLIENT_RAW = String(process.env.DB_CLIENT || process.env.DB_TYPE || 'sqlite')
  .trim()
  .toLowerCase();
const IS_MYSQL = ['mysql', 'mysql2', 'mariadb'].includes(DB_CLIENT_RAW);
const DIALECT = IS_MYSQL ? 'mysql' : 'sqlite';

const DB_PATH = process.env.DB_PATH
  ? resolveFromController(process.env.DB_PATH)
  : path.join(STORAGE_ROOT, 'controller.db');

/** Ekspresi SQL waktu UTC dengan format `YYYY-MM-DD HH:MM:SS` untuk dialek aktif. */
const NOW_SQL = IS_MYSQL
  ? "DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s')"
  : "datetime('now')";

// ---------------------------------------------------------------------------
// SQLite setup
// ---------------------------------------------------------------------------

let rawSqlite = null;
const sqliteStatements = new Map();

if (!IS_MYSQL) {
  // eslint-disable-next-line global-require
  const Database = require('better-sqlite3');
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  rawSqlite = new Database(DB_PATH);
  rawSqlite.pragma('journal_mode = WAL');
  rawSqlite.pragma('foreign_keys = ON');
  rawSqlite.pragma('busy_timeout = 5000');
}

function normalizeParams(params) {
  return params.map((p) => (p === undefined ? null : p));
}

function sqliteStatement(sql) {
  let stmt = sqliteStatements.get(sql);
  if (!stmt) {
    stmt = rawSqlite.prepare(sql);
    sqliteStatements.set(sql, stmt);
  }
  return stmt;
}

function sqlitePrepare(sql) {
  return {
    get(...params) {
      return sqliteStatement(sql).get(...normalizeParams(params)) ?? null;
    },
    all(...params) {
      return sqliteStatement(sql).all(...normalizeParams(params));
    },
    run(...params) {
      return sqliteStatement(sql).run(...normalizeParams(params));
    },
  };
}

function sqliteExec(sql) {
  rawSqlite.exec(sql);
}

// ---------------------------------------------------------------------------
// MySQL setup
// ---------------------------------------------------------------------------

let mysql = null;
let mysqlPool = null;

function mysqlConfig() {
  const host = process.env.DB_HOST || process.env.MYSQL_HOST || '127.0.0.1';
  const port = Number(process.env.DB_PORT || process.env.MYSQL_PORT || 3306);
  const user = process.env.DB_USER || process.env.MYSQL_USER || 'root';
  const password =
    process.env.DB_PASSWORD !== undefined
      ? process.env.DB_PASSWORD
      : process.env.MYSQL_PASSWORD !== undefined
        ? process.env.MYSQL_PASSWORD
        : '';
  const database =
    process.env.DB_NAME ||
    process.env.DB_DATABASE ||
    process.env.MYSQL_DATABASE ||
    process.env.MYSQL_DB ||
    'wa_manager';
  const connectionLimit = Number(process.env.DB_CONNECTION_LIMIT || 10);
  return { host, port, user, password, database, connectionLimit };
}

function assertMysqlConfig(cfg) {
  if (!cfg.host) throw new Error('DB_HOST wajib diisi untuk DB_CLIENT=mysql.');
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) {
    throw new Error('DB_PORT MySQL tidak valid (1-65535).');
  }
  if (!cfg.user) throw new Error('DB_USER wajib diisi untuk DB_CLIENT=mysql.');
  if (!cfg.database) throw new Error('DB_NAME wajib diisi untuk DB_CLIENT=mysql.');
  if (!/^[A-Za-z0-9_$]+$/.test(cfg.database)) {
    throw new Error('DB_NAME hanya boleh berisi huruf, angka, underscore, atau $.');
  }
}

async function ensureMysqlPool() {
  if (mysqlPool) return;
  const cfg = mysqlConfig();
  assertMysqlConfig(cfg);
  // eslint-disable-next-line global-require
  mysql = require('mysql2/promise');

  // Buat database bila belum ada (butuh koneksi tanpa database).
  const admin = await mysql.createConnection({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT_MS || 10000),
  });
  try {
    await admin.query(
      `CREATE DATABASE IF NOT EXISTS \`${cfg.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await admin.end().catch(() => {});
  }

  mysqlPool = mysql.createPool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    waitForConnections: true,
    connectionLimit: Number.isFinite(cfg.connectionLimit) && cfg.connectionLimit > 0 ? cfg.connectionLimit : 10,
    queueLimit: 0,
    charset: 'utf8mb4',
    timezone: 'Z',
    dateStrings: true,
    decimalNumbers: true,
    supportBigNumbers: true,
  });
}

async function mysqlPoolQuery(sql, params = []) {
  const [rows] = await mysqlPool.query(sql, params);
  return rows;
}

function mysqlPrepare(runQuery, sql) {
  return {
    async get(...params) {
      const rows = await runQuery(sql, normalizeParams(params));
      return Array.isArray(rows) ? rows[0] || null : null;
    },
    async all(...params) {
      const rows = await runQuery(sql, normalizeParams(params));
      return Array.isArray(rows) ? rows : [];
    },
    async run(...params) {
      const result = await runQuery(sql, normalizeParams(params));
      if (Array.isArray(result)) return { changes: 0, lastInsertRowid: 0 };
      return {
        changes: result?.affectedRows || 0,
        lastInsertRowid: result?.insertId || 0,
      };
    },
  };
}

function splitSqlStatements(sql) {
  return sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.replace(/^\s*--.*$/gm, '').trim().length > 0);
}

async function mysqlExec(sql) {
  for (const stmt of splitSqlStatements(sql)) {
    await mysqlPoolQuery(stmt, []);
  }
}

function mysqlTransactionHandle(conn) {
  const runQuery = async (sql, params = []) => {
    const [rows] = await conn.query(sql, params);
    return rows;
  };
  return {
    dialect: 'mysql',
    prepare: (sql) => mysqlPrepare(runQuery, sql),
    exec: async (sql) => {
      for (const stmt of splitSqlStatements(sql)) {
        await conn.query(stmt);
      }
    },
  };
}

async function mysqlTransaction(fn) {
  const conn = await mysqlPool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(mysqlTransactionHandle(conn));
    await conn.commit();
    return result;
  } catch (e) {
    try {
      await conn.rollback();
    } catch {
      // ignore rollback error
    }
    throw e;
  } finally {
    conn.release();
  }
}

// ---------------------------------------------------------------------------
// Adapter `db`
// ---------------------------------------------------------------------------

const sqliteHandle = {
  dialect: 'sqlite',
  prepare: sqlitePrepare,
  exec: sqliteExec,
};

const db = {
  dialect: DIALECT,
  isMysql: IS_MYSQL,
  prepare(sql) {
    return IS_MYSQL ? mysqlPrepare(mysqlPoolQuery, sql) : sqlitePrepare(sql);
  },
  exec(sql) {
    return IS_MYSQL ? mysqlExec(sql) : sqliteExec(sql);
  },
  transaction(fn) {
    if (!IS_MYSQL) {
      return (async () => {
        rawSqlite.exec('BEGIN IMMEDIATE');
        try {
          const result = await fn(sqliteHandle);
          rawSqlite.exec('COMMIT');
          return result;
        } catch (e) {
          try {
            rawSqlite.exec('ROLLBACK');
          } catch {
            // ignore rollback error
          }
          throw e;
        }
      })();
    }
    return mysqlTransaction(fn);
  },
  /**
   * Snapshot konsisten untuk SQLite (dipakai endpoint /system/backup).
   * MySQL tidak memakai file backup .db; pemanggil harus cek `db.dialect`.
   */
  backup(file) {
    if (IS_MYSQL) {
      return Promise.reject(new Error('Backup file .db hanya tersedia untuk DB_CLIENT=sqlite.'));
    }
    return rawSqlite.backup(file);
  },
  async close() {
    if (!IS_MYSQL) {
      if (rawSqlite) rawSqlite.close();
      return;
    }
    if (mysqlPool) {
      await mysqlPool.end();
      mysqlPool = null;
    }
  },
};

// ---------------------------------------------------------------------------
// Skema & migrasi
// ---------------------------------------------------------------------------

const SQLITE_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','pending')),
      quota_balance INTEGER NOT NULL DEFAULT 0,
      quota_daily INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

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
      token_encrypted TEXT NULL,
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
      quoted_wa_message_id TEXT NULL,
      quoted_from_me INTEGER NULL,
      quoted_sender_jid TEXT NULL,
      quoted_sender_name TEXT NULL,
      quoted_type TEXT NULL,
      quoted_body TEXT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('in','out')),
      source TEXT NOT NULL CHECK (source IN ('rest_api','pesan_murni','auto_reply','ai_reply')),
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

    -- Campaign blast: mengirim pesan bertahap ke banyak penerima lewat
    -- message_jobs (bukan loop langsung), dengan jeda acak + opsi jadwal.
    CREATE TABLE IF NOT EXISTS blast_campaigns (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL REFERENCES devices(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      message_type TEXT NOT NULL DEFAULT 'text'
        CHECK (message_type IN ('text','image','video','audio','document')),
      body TEXT,
      media_path TEXT,
      media_mime TEXT,
      media_size INTEGER,
      file_name TEXT,
      delay_min INTEGER NOT NULL DEFAULT 15,
      delay_max INTEGER NOT NULL DEFAULT 45,
      daily_limit INTEGER NOT NULL DEFAULT 0,
      scheduled_at TEXT NULL,
      next_send_at TEXT NULL,
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft','running','paused','completed','canceled')),
      started_at TEXT NULL,
      finished_at TEXT NULL,
      last_run_at TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_blast_campaigns_device
      ON blast_campaigns(device_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_blast_campaigns_status
      ON blast_campaigns(status, next_send_at);

    CREATE TABLE IF NOT EXISTS blast_recipients (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL REFERENCES blast_campaigns(id) ON DELETE CASCADE,
      chat_id TEXT NOT NULL,
      number TEXT NOT NULL,
      name TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','sent','delivered','read','failed','skipped')),
      message_id TEXT NULL,
      wa_message_id TEXT NULL,
      error TEXT NULL,
      sent_at TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_blast_recipients_unique
      ON blast_recipients(campaign_id, chat_id);
    CREATE INDEX IF NOT EXISTS idx_blast_recipients_status
      ON blast_recipients(campaign_id, status, created_at);
`;

// MySQL: TEXT tidak bisa dipakai untuk PRIMARY KEY / UNIQUE tanpa panjang,
// jadi kolom ID, email, token, dan kunci unik memakai VARCHAR. Timestamp
// disimpan sebagai VARCHAR dengan format UTC `YYYY-MM-DD HH:MM:SS` yang sama
// dengan SQLite supaya kode & frontend tidak perlu konversi khusus.
const MYSQL_TS_DEFAULT = `DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s'))`;

const MYSQL_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(191) NOT NULL,
      email VARCHAR(191) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      role VARCHAR(16) NOT NULL DEFAULT 'member',
      status VARCHAR(16) NOT NULL DEFAULT 'active',
      quota_balance INT NOT NULL DEFAULT 0,
      quota_daily INT NOT NULL DEFAULT 0,
      created_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      updated_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      CONSTRAINT chk_users_role CHECK (role IN ('admin','member')),
      CONSTRAINT chk_users_status CHECK (status IN ('active','inactive','pending'))
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS quota_ledger (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(64) NOT NULL,
      day VARCHAR(10) NOT NULL,
      delta INT NOT NULL,
      balance_after INT NOT NULL,
      reason VARCHAR(64) NOT NULL,
      ref_id VARCHAR(64) NULL,
      note VARCHAR(255) NULL,
      created_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      KEY idx_quota_ledger_user_day (user_id, day),
      KEY idx_quota_ledger_ref (ref_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS devices (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(191) NOT NULL UNIQUE,
      pm_name VARCHAR(191) NOT NULL UNIQUE,
      number VARCHAR(64) NOT NULL,
      token_encrypted TEXT NOT NULL,
      port INT NOT NULL UNIQUE,
      webhook1 TEXT NULL,
      wbtoken1 VARCHAR(255) NULL,
      webhook2 TEXT NULL,
      wbtoken2 VARCHAR(255) NULL,
      auto_start TINYINT NOT NULL DEFAULT 0,
      owner_user_id VARCHAR(64) NOT NULL,
      shared_with_user_id VARCHAR(64) NULL,
      created_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      updated_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      KEY idx_devices_owner (owner_user_id),
      KEY idx_devices_shared (shared_with_user_id),
      CONSTRAINT fk_devices_owner FOREIGN KEY (owner_user_id) REFERENCES users(id),
      CONSTRAINT fk_devices_shared FOREIGN KEY (shared_with_user_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS api_tokens (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(64) NOT NULL,
      name VARCHAR(191) NOT NULL,
      token_hint VARCHAR(64) NOT NULL,
      token_hash VARCHAR(64) NOT NULL UNIQUE,
      token_encrypted TEXT NULL,
      scopes TEXT NOT NULL,
      device_scope VARCHAR(64) NULL,
      expires_at VARCHAR(40) NULL,
      last_used_at VARCHAR(32) NULL,
      revoked_at VARCHAR(32) NULL,
      created_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      KEY idx_api_tokens_user (user_id),
      CONSTRAINT fk_api_tokens_user FOREIGN KEY (user_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS message_jobs (
      id VARCHAR(64) PRIMARY KEY,
      device_id VARCHAR(64) NOT NULL,
      wa_message_id VARCHAR(191) NULL,
      number VARCHAR(64) NOT NULL,
      chat_id VARCHAR(191) NULL,
      type VARCHAR(32) NOT NULL DEFAULT 'text',
      payload LONGTEXT NOT NULL,
      idempotency_key VARCHAR(191) NULL UNIQUE,
      status VARCHAR(32) NOT NULL DEFAULT 'pending',
      attempts INT NOT NULL DEFAULT 0,
      next_run_at VARCHAR(40) NULL,
      error TEXT NULL,
      created_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      updated_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      KEY idx_jobs_device_status (device_id, status),
      CONSTRAINT fk_message_jobs_device FOREIGN KEY (device_id) REFERENCES devices(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS messages (
      id VARCHAR(64) PRIMARY KEY,
      device_id VARCHAR(64) NOT NULL,
      wa_message_id VARCHAR(191) NULL,
      number VARCHAR(64) NOT NULL,
      chat_id VARCHAR(191) NULL,
      sender_jid VARCHAR(191) NULL,
      sender_number VARCHAR(64) NULL,
      sender_lid VARCHAR(64) NULL,
      sender_name VARCHAR(255) NULL,
      quoted_wa_message_id VARCHAR(191) NULL,
      quoted_from_me TINYINT NULL,
      quoted_sender_jid VARCHAR(191) NULL,
      quoted_sender_name VARCHAR(255) NULL,
      quoted_type VARCHAR(32) NULL,
      quoted_body TEXT NULL,
      direction VARCHAR(8) NOT NULL,
      source VARCHAR(32) NOT NULL,
      type VARCHAR(32) NOT NULL DEFAULT 'text',
      body LONGTEXT NULL,
      media_path VARCHAR(512) NULL,
      media_mime VARCHAR(191) NULL,
      media_size BIGINT NULL,
      caption TEXT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'pending',
      ack_at VARCHAR(32) NULL,
      created_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      KEY idx_messages_device_time (device_id, created_at),
      KEY idx_messages_device_chat (device_id, chat_id, created_at),
      CONSTRAINT chk_messages_direction CHECK (direction IN ('in','out')),
      CONSTRAINT chk_messages_source CHECK (source IN ('rest_api','pesan_murni','auto_reply','ai_reply')),
      CONSTRAINT fk_messages_device FOREIGN KEY (device_id) REFERENCES devices(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS logs (
      id VARCHAR(64) PRIMARY KEY,
      device_id VARCHAR(64) NULL,
      level VARCHAR(16) NOT NULL DEFAULT 'INFO',
      source VARCHAR(64) NOT NULL,
      category VARCHAR(64) NOT NULL,
      message TEXT NOT NULL,
      detail LONGTEXT NULL,
      created_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      KEY idx_logs_device_time (device_id, created_at),
      KEY idx_logs_created (created_at),
      KEY idx_logs_level_time (level, created_at),
      KEY idx_logs_source_time (source, created_at),
      KEY idx_logs_category_time (category, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS audit_logs (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(64) NULL,
      device_id VARCHAR(64) NULL,
      action VARCHAR(191) NOT NULL,
      detail LONGTEXT NULL,
      ip VARCHAR(64) NULL,
      created_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT}
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS app_settings (
      \`key\` VARCHAR(191) PRIMARY KEY,
      value TEXT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS lid_map (
      id INT AUTO_INCREMENT PRIMARY KEY,
      device_id VARCHAR(64) NOT NULL,
      lid VARCHAR(64) NULL,
      number VARCHAR(64) NULL,
      notify_name VARCHAR(255) NULL,
      contact_name VARCHAR(255) NULL,
      updated_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      UNIQUE KEY idx_lid_map_device_lid (device_id, lid),
      KEY idx_lid_map_device_number (device_id, number)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS wa_groups (
      device_id VARCHAR(64) NOT NULL,
      group_id VARCHAR(191) NOT NULL,
      subject VARCHAR(255) NULL,
      updated_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      PRIMARY KEY (device_id, group_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS blast_campaigns (
      id VARCHAR(64) PRIMARY KEY,
      device_id VARCHAR(64) NOT NULL,
      user_id VARCHAR(64) NOT NULL,
      name VARCHAR(191) NOT NULL,
      message_type VARCHAR(16) NOT NULL DEFAULT 'text',
      body LONGTEXT NULL,
      media_path VARCHAR(512) NULL,
      media_mime VARCHAR(191) NULL,
      media_size BIGINT NULL,
      file_name VARCHAR(255) NULL,
      delay_min INT NOT NULL DEFAULT 15,
      delay_max INT NOT NULL DEFAULT 45,
      daily_limit INT NOT NULL DEFAULT 0,
      scheduled_at VARCHAR(32) NULL,
      next_send_at VARCHAR(32) NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'draft',
      started_at VARCHAR(32) NULL,
      finished_at VARCHAR(32) NULL,
      last_run_at VARCHAR(32) NULL,
      created_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      updated_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      KEY idx_blast_campaigns_device (device_id, created_at),
      KEY idx_blast_campaigns_status (status, next_send_at),
      CONSTRAINT chk_blast_campaign_type CHECK (message_type IN ('text','image','video','audio','document')),
      CONSTRAINT chk_blast_campaign_status CHECK (status IN ('draft','running','paused','completed','canceled')),
      CONSTRAINT fk_blast_campaigns_device FOREIGN KEY (device_id) REFERENCES devices(id),
      CONSTRAINT fk_blast_campaigns_user FOREIGN KEY (user_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE IF NOT EXISTS blast_recipients (
      id VARCHAR(64) PRIMARY KEY,
      campaign_id VARCHAR(64) NOT NULL,
      chat_id VARCHAR(191) NOT NULL,
      number VARCHAR(64) NOT NULL,
      name VARCHAR(255) NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      message_id VARCHAR(64) NULL,
      wa_message_id VARCHAR(191) NULL,
      error TEXT NULL,
      sent_at VARCHAR(32) NULL,
      created_at VARCHAR(32) NOT NULL ${MYSQL_TS_DEFAULT},
      UNIQUE KEY idx_blast_recipients_unique (campaign_id, chat_id),
      KEY idx_blast_recipients_status (campaign_id, status, created_at),
      CONSTRAINT chk_blast_recipient_status CHECK (status IN ('pending','sent','delivered','read','failed','skipped')),
      CONSTRAINT fk_blast_recipients_campaign FOREIGN KEY (campaign_id) REFERENCES blast_campaigns(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

async function ensureSchema() {
  if (IS_MYSQL) {
    await db.exec(MYSQL_SCHEMA_SQL);
    return;
  }
  db.exec(SQLITE_SCHEMA_SQL);
}

function migrateLidMap() {
  // SQLite legacy: schema lama (device_id, lid NOT NULL, number NOT NULL) tanpa
  // kolom nama. Rebuild supaya bisa menyimpan kontak yang baru diketahui LID
  // atau nomornya saja, plus nama notify & nama kontak dari HP.
  const cols = db.prepare('PRAGMA table_info(lid_map)').all();
  if (!cols.length) return;
  const hasId = cols.some((c) => c.name === 'id');
  const hasNotify = cols.some((c) => c.name === 'notify_name');
  const hasContact = cols.some((c) => c.name === 'contact_name');
  const numberNullable = cols.find((c) => c.name === 'number')?.notnull === 0;
  const lidNullable = cols.find((c) => c.name === 'lid')?.notnull === 0;
  if (hasId && hasNotify && hasContact && numberNullable && lidNullable) return;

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
  console.log('[db] migrated lid_map to support contact names (notify + contact)');
}

function migrateUsersStatus() {
  // DB SQLite lama punya CHECK (status IN ('active','inactive')). Tambahkan
  // 'pending' untuk alur registrasi + approval admin. Rebuild tabel hanya kalau perlu.
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
  if (!row || /'pending'/.test(row.sql)) return;

  rawSqlite.pragma('foreign_keys = OFF');
  try {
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
  } finally {
    rawSqlite.pragma('foreign_keys = ON');
  }
  console.log('[db] migrated users.status to support pending approval');
}

async function hasColumn(table, column) {
  if (IS_MYSQL) {
    const rows = await db
      .prepare(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`
      )
      .all(table, column);
    return rows.length > 0;
  }
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((c) => c.name === column);
}

/**
 * Dukungan chatId / JID penuh (PN, @lid, @g.us, @newsletter) di messages dan
 * message_jobs. Khusus migrasi DB SQLite lama; DB MySQL selalu dibuat dengan
 * skema terbaru.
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
function migrateMessagesSource() {
  // DB SQLite lama punya CHECK (source IN ('rest_api','pesan_murni')).
  // Tambahkan 'auto_reply' dan 'ai_reply' untuk fitur auto-reply. Rebuild tabel
  // hanya kalau constraint lama masih terdeteksi.
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'")
    .get();
  if (!row || /'auto_reply'/.test(row.sql)) return;

  rawSqlite.pragma('foreign_keys = OFF');
  try {
    db.exec(`
      CREATE TABLE messages_new (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        wa_message_id TEXT NULL,
        number TEXT NOT NULL,
        chat_id TEXT NULL,
        sender_jid TEXT NULL,
        sender_number TEXT NULL,
        sender_lid TEXT NULL,
        sender_name TEXT NULL,
        quoted_wa_message_id TEXT NULL,
        quoted_from_me INTEGER NULL,
        quoted_sender_jid TEXT NULL,
        quoted_sender_name TEXT NULL,
        quoted_type TEXT NULL,
        quoted_body TEXT NULL,
        direction TEXT NOT NULL CHECK (direction IN ('in','out')),
        source TEXT NOT NULL CHECK (source IN ('rest_api','pesan_murni','auto_reply','ai_reply')),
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
      INSERT INTO messages_new (id, device_id, wa_message_id, number, direction, source, type, body, media_path,
        media_mime, media_size, caption, status, ack_at, created_at, chat_id, sender_jid, sender_number, sender_lid,
        sender_name, quoted_wa_message_id, quoted_from_me, quoted_sender_jid, quoted_sender_name, quoted_type, quoted_body)
      SELECT id, device_id, wa_message_id, number, direction, source, type, body, media_path,
        media_mime, media_size, caption, status, ack_at, created_at, chat_id, sender_jid, sender_number, sender_lid,
        sender_name, quoted_wa_message_id, quoted_from_me, quoted_sender_jid, quoted_sender_name, quoted_type, quoted_body
      FROM messages;
      DROP TABLE messages;
      ALTER TABLE messages_new RENAME TO messages;
      CREATE INDEX IF NOT EXISTS idx_messages_device_time ON messages(device_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_messages_device_chat ON messages(device_id, chat_id, created_at);
    `);
  } finally {
    rawSqlite.pragma('foreign_keys = ON');
  }
  console.log("[db] migrated messages.source to support auto_reply/ai_reply");
}

async function migrateMessageSender() {
  const columns = [
    ['sender_jid', 'VARCHAR(191) NULL'],
    ['sender_number', 'VARCHAR(64) NULL'],
    ['sender_lid', 'VARCHAR(64) NULL'],
    ['sender_name', 'VARCHAR(255) NULL'],
  ];
  let changed = false;
  for (const [name, type] of columns) {
    if (!(await hasColumn('messages', name))) {
      await db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${type}`);
      changed = true;
    }
  }
  if (changed) console.log('[db] migrated messages to support pengirim grup');
}

async function migrateMessageReply() {
  const columns = [
    ['quoted_wa_message_id', 'VARCHAR(191) NULL'],
    ['quoted_from_me', 'INTEGER NULL'],
    ['quoted_sender_jid', 'VARCHAR(191) NULL'],
    ['quoted_sender_name', 'VARCHAR(255) NULL'],
    ['quoted_type', 'VARCHAR(32) NULL'],
    ['quoted_body', 'TEXT NULL'],
  ];
  let changed = false;
  for (const [name, type] of columns) {
    if (!(await hasColumn('messages', name))) {
      await db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${type}`);
      changed = true;
    }
  }
  if (changed) console.log('[db] migrated messages to support quoted replies');
}

async function migrateApiTokenEncrypted() {
  if (await hasColumn('api_tokens', 'token_encrypted')) return;
  await db.exec('ALTER TABLE api_tokens ADD COLUMN token_encrypted TEXT NULL');
  console.log('[db] migrated api_tokens to support encrypted raw token');
}

const MESSAGES_SOURCE_CHECK_NAME = 'chk_messages_source';
const MESSAGES_SOURCE_CHECK_CLAUSE =
  "CHECK (source IN ('rest_api','pesan_murni','auto_reply','ai_reply'))";

/**
 * Daftar CHECK constraint pada tabel `messages`.
 *
 * `information_schema.CHECK_CONSTRAINTS` tidak punya kolom TABLE_NAME di MySQL 8,
 * jadi kita join ke TABLE_CONSTRAINTS. MariaDB 10.3+ mendukung keduanya.
 */
async function listMessagesCheckConstraints() {
  try {
    const rows = await db
      .prepare(
        `SELECT cc.CONSTRAINT_NAME AS name, cc.CHECK_CLAUSE AS clause
         FROM information_schema.CHECK_CONSTRAINTS cc
         JOIN information_schema.TABLE_CONSTRAINTS tc
           ON tc.CONSTRAINT_SCHEMA = cc.CONSTRAINT_SCHEMA
          AND tc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME
         WHERE cc.CONSTRAINT_SCHEMA = DATABASE()
           AND tc.TABLE_NAME = 'messages'
           AND tc.CONSTRAINT_TYPE = 'CHECK'`
      )
      .all();
    return rows.map((r) => ({
      name: String(r.name ?? r.CONSTRAINT_NAME ?? ''),
      clause: String(r.clause ?? r.CHECK_CLAUSE ?? ''),
    }));
  } catch (_) {
    // Info schema berbeda / versi lama: minimal cek nama constraint standar.
    return [{ name: MESSAGES_SOURCE_CHECK_NAME, clause: '' }];
  }
}

/**
 * Hapus CHECK constraint dengan sintaks yang benar untuk engine aktif.
 *
 *   - MySQL 8   : ALTER TABLE ... DROP CHECK <name>
 *   - MariaDB   : ALTER TABLE ... DROP CONSTRAINT <name>  (DROP CHECK tidak dikenal)
 *
 * `DROP CONSTRAINT` juga diterima MySQL 8.0.19+, jadi kita coba keduanya.
 */
async function dropMessagesCheck(name, exec = (sql) => db.exec(sql)) {
  const quoted = `\`${String(name).replace(/`/g, '')}\``;
  const attempts = [
    `ALTER TABLE messages DROP CHECK ${quoted}`,
    `ALTER TABLE messages DROP CONSTRAINT ${quoted}`,
  ];
  let lastErr = null;
  for (const sql of attempts) {
    try {
      await exec(sql);
      return sql;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error(`Gagal drop CHECK constraint ${name}`);
}

async function migrateMysqlMessagesSource() {
  // MySQL 8.0.16+ / MariaDB 10.2+ menegakkan CHECK constraint. Constraint lama
  // hanya mengizinkan ('rest_api','pesan_murni') -> balasan auto-reply/ai
  // ditolak dengan error `CONSTRAINT chk_messages_source failed`.
  //
  // Penting: MariaDB TIDAK mengenal `ALTER TABLE ... DROP CHECK` (itu sintaks
  // MySQL). Karena itu drop harus dicoba dengan `DROP CONSTRAINT` juga, kalau
  // tidak constraint lama akan tetap terpasang dan migrasi ini diam-diam gagal.
  if (!IS_MYSQL) return;
  try {
    const checks = await listMessagesCheckConstraints();
    // Constraint yang menyebut kolom `source` (atau memakai nama standar).
    const sourceChecks = checks.filter(
      (c) => c.name === MESSAGES_SOURCE_CHECK_NAME || /source/i.test(c.clause || '')
    );

    const clauseOk = (clause) => /auto_reply/.test(clause) && /ai_reply/.test(clause);
    const allOk = sourceChecks.length > 0 && sourceChecks.every((c) => clauseOk(c.clause));
    if (allOk) return; // sudah benar, tidak perlu apa-apa

    // Drop semua constraint `source` yang ada (nama/versi bisa berbeda-beda).
    const dropped = new Set();
    for (const c of sourceChecks) {
      if (!c.name) continue;
      try {
        await dropMessagesCheck(c.name);
        dropped.add(c.name);
      } catch (e) {
        console.log(`[db] gagal drop check ${c.name}:`, e.message);
      }
    }

    // Kalau info-schema tidak melaporkan constraint apa pun (mis. MariaDB lama),
    // tetap coba drop nama standar supaya tidak bentrok saat ADD.
    if (!dropped.has(MESSAGES_SOURCE_CHECK_NAME)) {
      try {
        await dropMessagesCheck(MESSAGES_SOURCE_CHECK_NAME);
        dropped.add(MESSAGES_SOURCE_CHECK_NAME);
      } catch (_) {
        /* memang tidak ada */
      }
    }

    // Pasang constraint yang benar.
    try {
      await db.exec(
        `ALTER TABLE messages ADD CONSTRAINT ${MESSAGES_SOURCE_CHECK_NAME} ${MESSAGES_SOURCE_CHECK_CLAUSE}`
      );
      console.log('[db] migrated messages.source check to support auto_reply/ai_reply');
    } catch (e) {
      // Bisa jadi sudah ada (race) atau engine tidak dukung; cek ulang.
      const after = await listMessagesCheckConstraints();
      const ok = after.some((c) => clauseOk(c.clause));
      if (ok) {
        console.log('[db] messages.source check sudah mendukung auto_reply/ai_reply');
      } else {
        console.log('[db] GAGAL memasang messages.source check:', e.message);
        console.log(
          `[db] jalankan manual: ALTER TABLE messages DROP CONSTRAINT ${MESSAGES_SOURCE_CHECK_NAME}; ` +
            `ALTER TABLE messages ADD CONSTRAINT ${MESSAGES_SOURCE_CHECK_NAME} ${MESSAGES_SOURCE_CHECK_CLAUSE};`
        );
      }
    }
  } catch (e) {
    console.log('[db] skip migrate messages source check:', e.message);
  }
}

async function seedSuperAdmin() {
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

  const exists = await db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (exists) {
    // Set RESET_SUPERADMIN=1 untuk memaksa update password/role/status superadmin
    // yang sudah ada. Berguna kalau password di .env diganti tapi user sudah ada.
    if (process.env.RESET_SUPERADMIN === '1') {
      await db
        .prepare(
          `UPDATE users
           SET password_hash = ?, role = 'admin', status = 'active',
               name = COALESCE(NULLIF(?, ''), name), updated_at = ${NOW_SQL}
           WHERE id = ?`
        )
        .run(hash, name, exists.id);
      console.log(`[db] reset superadmin: ${email}`);
    } else {
      console.log(`[db] superadmin sudah ada, dilewati: ${email}`);
    }
    return;
  }

  const id = `u_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  await db
    .prepare(
      "INSERT INTO users (id, name, email, password_hash, role, status) VALUES (?, ?, ?, ?, 'admin', 'active')"
    )
    .run(id, name, email, hash);
  console.log(`[db] seeded superadmin: ${email}`);
}

async function initDb() {
  if (IS_MYSQL) {
    await ensureMysqlPool();
  }
  await ensureSchema();
  if (!IS_MYSQL) {
    migrateUsersStatus();
    migrateLidMap();
    migrateChatId();
    migrateMessagesSource();
  }
  await migrateMessageSender();
  await migrateMessageReply();
  await migrateApiTokenEncrypted();
  await migrateMysqlMessagesSource();
  await seedSuperAdmin();
  return db;
}

module.exports = {
  db,
  initDb,
  DB_PATH,
  DB_CLIENT: IS_MYSQL ? 'mysql' : 'sqlite',
  NOW_SQL,
  MYSQL_SCHEMA_SQL,
  mysqlConfig,
  // Diekspor untuk pengujian regresi sintaks drop CHECK (MariaDB vs MySQL).
  __dropMessagesCheck: dropMessagesCheck,
};
