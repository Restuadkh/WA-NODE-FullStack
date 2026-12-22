'use strict';
process.env.DB_PATH = 'storage/ai-test.db';
const { db, initDb } = require('../src/db');
(async () => {
  await initDb();
  const l = await db
    .prepare("SELECT level, message, detail FROM logs WHERE message LIKE 'AI%' ORDER BY created_at DESC LIMIT 1")
    .get();
  console.log('level :', l.level);
  console.log('pesan :', l.message);
  const d = JSON.parse(l.detail);
  console.log('detail:', JSON.stringify(
    { provider: d.provider, model: d.model, question: d.question, reply: d.reply, usedToday: d.usedToday, dailyLimit: d.dailyLimit },
    null,
    1
  ));
  await db.close();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
