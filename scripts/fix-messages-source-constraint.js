'use strict';

/**
 * Perbaiki CHECK constraint `messages.source` pada MySQL / MariaDB supaya
 * menerima balasan auto-reply dan AI.
 *
 * Gejala: AI/auto-reply gagal dengan pesan seperti
 *   CONSTRAINT `chk_messages_source` failed for `wa_manager`.`messages`
 *
 * Penyebab: constraint lama masih `source IN ('rest_api','pesan_murni')`.
 * Pada MariaDB, migrasi lama memakai `ALTER TABLE ... DROP CHECK` yang tidak
 * dikenal MariaDB, jadi constraint lama tidak pernah tergantikan.
 *
 * Jalankan (tanpa perlu restart service):
 *   node scripts/fix-messages-source-constraint.js
 *
 * Konfigurasi DB diambil dari .env (DB_CLIENT=mysql / DB_HOST / DB_NAME / dst).
 */

const { db, initDb } = require('../src/db');

const NAME = 'chk_messages_source';
const CLAUSE = "CHECK (source IN ('rest_api','pesan_murni','auto_reply','ai_reply'))";

async function listConstraints() {
  return db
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
}

async function dropCheck(name) {
  const quoted = `\`${String(name).replace(/`/g, '')}\``;
  const attempts = [
    `ALTER TABLE messages DROP CHECK ${quoted}`,
    `ALTER TABLE messages DROP CONSTRAINT ${quoted}`,
  ];
  let lastErr = null;
  for (const sql of attempts) {
    try {
      await db.exec(sql);
      console.log(`[fix] dropped constraint ${name} via: ${sql}`);
      return true;
    } catch (e) {
      lastErr = e;
    }
  }
  console.log(`[fix] tidak bisa drop ${name}: ${lastErr && lastErr.message}`);
  return false;
}

(async () => {
  // initDb() menjalankan migrasi terbaru (termasuk perbaikan constraint ini).
  await initDb();

  if (!db.isMysql) {
    console.log('[fix] DB_CLIENT bukan mysql/mariadb; tidak ada yang perlu diperbaiki.');
    return;
  }

  console.log('[fix] constraint messages saat ini:');
  for (const c of await listConstraints()) {
    console.log(`  - ${c.name}: ${c.clause}`);
  }

  const ok = (await listConstraints()).some(
    (c) => /auto_reply/.test(c.clause) && /ai_reply/.test(c.clause)
  );
  if (ok) {
    console.log('[fix] OK: messages.source sudah menerima auto_reply & ai_reply.');
    return;
  }

  // Fallback manual: drop lalu add ulang.
  console.log('[fix] constraint belum benar, memperbaiki paksa...');
  for (const c of await listConstraints()) {
    if (c.name === NAME || /source/i.test(c.clause || '')) await dropCheck(c.name);
  }
  await db.exec(`ALTER TABLE messages ADD CONSTRAINT ${NAME} ${CLAUSE}`);
  console.log(`[fix] added constraint ${NAME}`);

  console.log('[fix] constraint messages setelah perbaikan:');
  for (const c of await listConstraints()) {
    console.log(`  - ${c.name}: ${c.clause}`);
  }
  console.log('[fix] selesai.');
})()
  .then(async () => {
    await db.close().catch(() => {});
  })
  .catch(async (e) => {
    console.error('[fix] gagal:', e.message);
    await db.close().catch(() => {});
    process.exitCode = 1;
  });
