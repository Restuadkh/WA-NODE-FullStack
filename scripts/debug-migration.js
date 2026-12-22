'use strict';
// Verifikasi migrasi CHECK constraint pada salinan DB lokal asli.
const fs = require('fs');
const src = 'storage/controller.db';
const dst = 'storage/mig-test.db';
for (const f of [dst, `${dst}-wal`, `${dst}-shm`]) fs.rmSync(f, { force: true });
fs.copyFileSync(src, dst);
process.env.DB_PATH = dst;
const { initDb, db } = require('../src/db');
(async () => {
  await initDb();
  // Ambil device pertama yang benar-benar ada supaya FK lolos.
  const dev = await db.prepare('SELECT id FROM devices LIMIT 1').get();
  await db
    .prepare(
      "INSERT INTO messages (id, device_id, direction, source, number, chat_id, body) VALUES ('m_test_ar', ?, 'out', 'auto_reply', '62811', '62811@s.whatsapp.net', 'tes auto reply')"
    )
    .run(dev.id);
  const row = await db.prepare("SELECT source, body FROM messages WHERE id='m_test_ar'").get();
  console.log('INSERT auto_reply pada DB lama OK:', JSON.stringify(row));
  await db.close();
})().catch((e) => {
  console.error('MIGRATION FAIL:', e.message);
  process.exit(1);
});
