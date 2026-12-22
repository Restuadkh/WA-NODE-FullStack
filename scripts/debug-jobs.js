'use strict';
process.env.DB_PATH = process.env.DB_PATH || 'storage/controller.db';
const { db, initDb } = require('../src/db');

(async () => {
  await initDb();
  const jobs = await db
    .prepare(
      'SELECT id, device_id, number, status, attempts, error, created_at FROM message_jobs ORDER BY created_at DESC LIMIT 8'
    )
    .all();
  for (const j of jobs) console.log(JSON.stringify(j));
  await db.close();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
