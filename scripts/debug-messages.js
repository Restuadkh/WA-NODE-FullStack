'use strict';
// Sementara: cek pesan terkait nomor target & apakah auto-reply menyusul. Hapus setelah debug.
process.env.DB_PATH = process.env.DB_PATH || 'storage/controller.db';
const { db, initDb } = require('../src/db');

(async () => {
  await initDb();
  const target = process.argv[2] || '62895635132604';
  const rows = await db
    .prepare(
      `SELECT id, device_id, direction, source, type, status, chat_id, number, body, created_at
       FROM messages
       WHERE number = ? OR sender_number = ?
       ORDER BY created_at DESC LIMIT 20`
    )
    .all(target, target);
  for (const r of rows) {
    console.log(
      `[${r.created_at}] ${r.direction} src=${r.source} st=${r.status} chat=${r.chat_id} num=${r.number} body=${String(r.body).slice(0, 60).replace(/\n/g, ' ')}`
    );
  }
  await db.close();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
