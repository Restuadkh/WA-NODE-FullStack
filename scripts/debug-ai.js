'use strict';
// Simulasi alur AI auto-reply pada salinan DB lokal. Hapus setelah debug.
const fs = require('fs');
const dst = 'storage/ai-test.db';
for (const f of [dst, `${dst}-wal`, `${dst}-shm`]) fs.rmSync(f, { force: true });
fs.copyFileSync('storage/controller.db', dst);
process.env.DB_PATH = dst;
const { initDb, db } = require('../src/db');

(async () => {
  await initDb();
  const s = require('../src/services/autoreply/autoReplyService');
  const ai = require('../src/services/autoreply/aiService');
  await ai.ensureAiSchema();

  const dev = await db.prepare('SELECT * FROM devices LIMIT 1').get();
  console.log('device:', dev.id);

  // AI settings device ini: aktif, gemini, ada key (dari salinan produksi).
  const st = await ai.getForDevice(dev.id);
  console.log('ai settings:', JSON.stringify(st));

  // Pastikan tidak ada rule yang cocok -> jalur fallback AI dipakai.
  const rules = await db.prepare('SELECT keyword, match_mode FROM auto_reply_rules WHERE device_id = ?').all(dev.id);
  console.log('rules:', JSON.stringify(rules));

  const out = await s.maybeAutoReply(dev, {
    chatId: '62811@s.whatsapp.net',
    number: '62811',
    body: 'berapa harga paket internet 20 gigabyte pakai uang pas berapa bulan',
    senderNumber: '62811',
    fromMe: false,
  });
  console.log('maybeAutoReply result:', JSON.stringify(out));

  const msgs = await db
    .prepare("SELECT direction, source, status, body FROM messages WHERE number='62811' ORDER BY created_at DESC LIMIT 3")
    .all();
  console.log('messages terakhir:', JSON.stringify(msgs, null, 1));

  const logs = await db
    .prepare("SELECT level, message FROM logs WHERE message LIKE '%AI%' OR message LIKE '%auto-reply%' ORDER BY created_at DESC LIMIT 5")
    .all();
  for (const l of logs) console.log(`[log][${l.level}] ${l.message}`);

  await db.close();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
