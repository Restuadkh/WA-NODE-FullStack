'use strict';

/**
 * Migrasi data dari SQLite (`storage/controller.db`) ke MySQL/MariaDB.
 *
 * Pemakaian (dari root repo):
 *   node scripts/migrate-sqlite-to-mysql.js
 *   node scripts/migrate-sqlite-to-mysql.js --sqlite storage/controller.db
 *   node scripts/migrate-sqlite-to-mysql.js --dry-run
 *   node scripts/migrate-sqlite-to-mysql.js --force   # kosongkan tabel MySQL dulu
 *
 * Koneksi MySQL dibaca dari env yang sama dengan controller (`DB_HOST`,
 * `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, atau alias `MYSQL_*`).
 * `DB_CLIENT` di env TIDAK dipakai script ini; aman dijalankan saat `.env`
 * masih berisi `DB_CLIENT=sqlite`.
 *
 * Script membuat database + skema bila belum ada, menyalin seluruh tabel
 * aplikasi dalam satu transaksi, lalu memverifikasi jumlah baris.
 * Hentikan controller dulu sebelum migrasi final. File media/session di
 * `storage/` tidak perlu dipindah; `APP_SECRET` harus tetap sama agar token
 * device/api yang terenkripsi bisa didekripsi.
 */

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT, '.env') });

// Tabel diurutkan sesuai dependency foreign key (induk lebih dulu).
const TABLES = [
  'users',
  'devices',
  'api_tokens',
  'message_jobs',
  'messages',
  'logs',
  'audit_logs',
  'app_settings',
  'lid_map',
  'wa_groups',
  'blast_campaigns',
  'blast_recipients',
];

const CHUNK_SIZE = 200;

function printHelp() {
  console.log(`Migrasi SQLite -> MySQL/MariaDB

Pemakaian:
  node scripts/migrate-sqlite-to-mysql.js [opsi]

Opsi:
  --sqlite <path>   File SQLite sumber (default: DB_PATH atau storage/controller.db)
  --dry-run         Hanya baca SQLite dan tampilkan jumlah baris (tidak konek MySQL)
  --force           Kosongkan tabel MySQL tujuan sebelum menyalin (DESTRUKTIF)
  -h, --help        Tampilkan bantuan

Koneksi MySQL diambil dari .env / environment:
  DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME
  (alias: MYSQL_HOST, MYSQL_PORT, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE)

Contoh .env:
  DB_HOST=127.0.0.1
  DB_PORT=3306
  DB_USER=wa_manager
  DB_PASSWORD=rahasia
  DB_NAME=wa_manager`);
}

function parseArgs(argv) {
  const opts = { sqlite: null, dryRun: false, force: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--sqlite' || arg === '-s') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) throw new Error(`${arg} butuh path file SQLite.`);
      opts.sqlite = value;
      i += 1;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--force' || arg === '-f') {
      opts.force = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Opsi tidak dikenal: ${arg}`);
    }
  }
  return opts;
}

function resolveSourcePath(input) {
  if (input) return path.resolve(process.cwd(), input);
  const envPath = process.env.DB_PATH || 'storage/controller.db';
  return path.isAbsolute(envPath) ? envPath : path.resolve(ROOT, envPath);
}

function normalizeValue(value) {
  if (value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  return value;
}

function quoteId(name) {
  return `\`${String(name).replace(/`/g, '``')}\``;
}

function readSqlite(sourcePath) {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`File SQLite tidak ditemukan: ${sourcePath}`);
  }
  const sqlite = new Database(sourcePath, { readonly: true, fileMustExist: true });
  try {
    const existing = new Set(
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all()
        .map((r) => r.name)
    );

    const data = {};
    for (const table of TABLES) {
      if (!existing.has(table)) {
        data[table] = { columns: [], rows: [] };
        continue;
      }
      const columns = sqlite
        .prepare(`PRAGMA table_info(${quoteId(table)})`)
        .all()
        .map((c) => c.name);
      const rows = sqlite.prepare(`SELECT * FROM ${quoteId(table)}`).all();
      data[table] = { columns, rows };
    }
    return data;
  } finally {
    sqlite.close();
  }
}

function splitSqlStatements(sql) {
  return sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.replace(/^\s*--.*$/gm, '').trim().length > 0);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const sourcePath = resolveSourcePath(opts.sqlite);
  console.log(`[migrasi] Sumber SQLite : ${sourcePath}`);
  const source = readSqlite(sourcePath);

  console.log('[migrasi] Jumlah baris sumber:');
  for (const table of TABLES) {
    console.log(`  - ${table.padEnd(18)} ${source[table].rows.length}`);
  }

  if (opts.dryRun) {
    console.log('[migrasi] Dry run selesai (tidak ada koneksi ke MySQL).');
    return;
  }

  // Pastikan modul db tidak membuka koneksi SQLite; kita hanya butuh skema
  // MySQL dan pembacaan env koneksi.
  process.env.DB_CLIENT = 'mysql';
  // eslint-disable-next-line global-require
  const { MYSQL_SCHEMA_SQL, mysqlConfig } = require('../src/db');
  const cfg = mysqlConfig();

  if (!cfg.host) throw new Error('DB_HOST wajib diisi untuk migrasi MySQL.');
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) {
    throw new Error('DB_PORT MySQL tidak valid (1-65535).');
  }
  if (!cfg.user) throw new Error('DB_USER wajib diisi untuk migrasi MySQL.');
  if (!cfg.database) throw new Error('DB_NAME wajib diisi untuk migrasi MySQL.');
  if (!/^[A-Za-z0-9_$]+$/.test(cfg.database)) {
    throw new Error('DB_NAME hanya boleh berisi huruf, angka, underscore, atau $.');
  }

  console.log(
    `[migrasi] Tujuan MySQL  : ${cfg.user}@${cfg.host}:${cfg.port}/${cfg.database}`
  );

  // eslint-disable-next-line global-require
  const mysql = require('mysql2/promise');
  const baseConfig = {
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT_MS || 10000),
  };

  const admin = await mysql.createConnection(baseConfig);
  try {
    await admin.query(
      `CREATE DATABASE IF NOT EXISTS ${quoteId(cfg.database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await admin.end().catch(() => {});
  }

  const conn = await mysql.createConnection({
    ...baseConfig,
    database: cfg.database,
    charset: 'utf8mb4',
    timezone: 'Z',
    dateStrings: true,
    decimalNumbers: true,
    supportBigNumbers: true,
  });

  try {
    for (const stmt of splitSqlStatements(MYSQL_SCHEMA_SQL)) {
      await conn.query(stmt);
    }

    const [columnRows] = await conn.query(
      `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ?`,
      [cfg.database]
    );
    const targetColumns = new Map();
    for (const row of columnRows) {
      if (!targetColumns.has(row.tableName)) targetColumns.set(row.tableName, new Set());
      targetColumns.get(row.tableName).add(row.columnName);
    }

    const counts = [];
    for (const table of TABLES) {
      const [[row]] = await conn.query(`SELECT COUNT(*) AS c FROM ${quoteId(table)}`);
      counts.push({ table, count: Number(row.c) });
    }
    const nonEmpty = counts.filter((c) => c.count > 0);
    if (nonEmpty.length && !opts.force) {
      const detail = nonEmpty.map((c) => `  - ${c.table}: ${c.count} baris`).join('\n');
      throw new Error(
        `Database tujuan sudah berisi data:\n${detail}\n` +
          'Gunakan database baru/kosong, atau jalankan ulang dengan --force untuk mengosongkan tabel di atas.'
      );
    }

    if (opts.force) {
      console.log('[migrasi] --force: mengosongkan tabel tujuan...');
      await conn.query('SET FOREIGN_KEY_CHECKS = 0');
      try {
        for (const table of [...TABLES].reverse()) {
          await conn.query(`TRUNCATE TABLE ${quoteId(table)}`);
        }
      } finally {
        await conn.query('SET FOREIGN_KEY_CHECKS = 1');
      }
    }

    await conn.beginTransaction();
    try {
      for (const table of TABLES) {
        const src = source[table];
        const available = targetColumns.get(table) || new Set();
        const columns = src.columns.filter((c) => available.has(c));
        if (!src.rows.length) continue;
        if (!columns.length) {
          throw new Error(`Tabel ${table} punya data di SQLite, tetapi tidak ada kolom yang cocok di MySQL.`);
        }

        const colSql = columns.map(quoteId).join(', ');
        for (let offset = 0; offset < src.rows.length; offset += CHUNK_SIZE) {
          const chunk = src.rows.slice(offset, offset + CHUNK_SIZE);
          const placeholders = chunk
            .map(() => `(${columns.map(() => '?').join(', ')})`)
            .join(', ');
          const params = [];
          for (const row of chunk) {
            for (const col of columns) params.push(normalizeValue(row[col]));
          }
          try {
            await conn.query(
              `INSERT INTO ${quoteId(table)} (${colSql}) VALUES ${placeholders}`,
              params
            );
          } catch (e) {
            throw new Error(`Gagal menyalin tabel ${table} (baris ${offset + 1}-${offset + chunk.length}): ${e.message}`);
          }
        }
      }
      await conn.commit();
    } catch (e) {
      try {
        await conn.rollback();
      } catch {
        // ignore
      }
      throw e;
    }

    // Verifikasi jumlah baris sesudah commit.
    const mismatches = [];
    for (const table of TABLES) {
      const [[row]] = await conn.query(`SELECT COUNT(*) AS c FROM ${quoteId(table)}`);
      const expected = source[table].rows.length;
      const actual = Number(row.c);
      if (expected !== actual) mismatches.push({ table, expected, actual });
    }
    if (mismatches.length) {
      const detail = mismatches
        .map((m) => `  - ${m.table}: sumber ${m.expected}, tujuan ${m.actual}`)
        .join('\n');
      throw new Error(`Verifikasi jumlah baris tidak cocok:\n${detail}`);
    }

    console.log('[migrasi] Selesai. Semua tabel tersalin & terverifikasi:');
    for (const table of TABLES) {
      console.log(`  - ${table.padEnd(18)} ${source[table].rows.length}`);
    }
    console.log(
      '\nLangkah berikutnya: set DB_CLIENT=mysql (dan DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME) di .env, ' +
        'lalu restart controller. Pastikan APP_SECRET tidak berubah.'
    );
  } finally {
    await conn.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error(`[migrasi] GAGAL: ${err.message || err}`);
  process.exitCode = 1;
});
