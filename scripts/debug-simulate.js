'use strict';
process.env.DB_PATH = 'storage/test-ar2.db';
const { db, initDb } = require('../src/db');

(async () => {
  await initDb();
  const u = await db.prepare('SELECT id FROM users LIMIT 1').get();
  try {
    await db
      .prepare(
        "INSERT INTO devices (id,name,pm_name,number,port,token_encrypted,auto_start,owner_user_id) VALUES ('d_test','t','t','62800',1,'x',0,?)"
      )
      .run(u.id);
  } catch (e) {
    console.log('device insert (mungkin sudah ada):', e.message);
  }
  const s = require('../src/services/autoreply/autoReplyService');
  await s.ensureAutoReplySchema();
  const d = { id: 'd_test', name: 't', number: '62800' };
  await s.createRule('d_test', { keyword: 'halo', reply: 'halo juga', matchMode: 'contains' });
  const out = await s.maybeAutoReply(d, {
    chatId: '62811@s.whatsapp.net',
    number: '62811',
    body: 'halo kak',
    senderNumber: '62811',
    fromMe: false,
  });
  console.log('maybeAutoReply:', JSON.stringify(out));
  const msgs = await db.prepare('SELECT direction,source,status,body FROM messages').all();
  console.log('messages:', JSON.stringify(msgs));
  await db.close();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
