'use strict';
// Sementara: cek log terkait auto-reply / nomor tertentu. Hapus file ini setelah debug.
process.env.DB_PATH = process.env.DB_PATH || 'storage/controller.db';
const { db, initDb } = require('../src/db');

(async () => {
  await initDb();
  const target = process.argv[2] || '62895635132604';
  const rows = await db
    .prepare(
      `SELECT id, device_id, level, source, category, message, detail, created_at
       FROM logs
       WHERE message LIKE ? OR detail LIKE ?
       ORDER BY created_at DESC LIMIT 30`
    )
    .all(`%${target}%`, `%${target}%`);
  console.log(`--- log menyebut ${target}: ${rows.length} ---`);
  for (const r of rows) {
    console.log(`[${r.created_at}] [${r.level}] [${r.source}/${r.category}] ${r.message}`);
    if (r.detail) console.log(`   detail: ${String(r.detail).slice(0, 300)}`);
  }

  const ar = await db
    .prepare(
      `SELECT id, device_id, level, source, category, message, detail, created_at
       FROM logs
       WHERE message LIKE '%auto-reply%' OR message LIKE '%AI auto-reply%' OR message LIKE '%auto_reply%'
       ORDER BY created_at DESC LIMIT 20`
    )
    .all();
  console.log(`--- log auto-reply: ${ar.length} ---`);
  for (const r of ar) {
    console.log(`[${r.created_at}] [${r.level}] [${r.source}/${r.category}] ${r.message}`);
    if (r.detail) console.log(`   detail: ${String(r.detail).slice(0, 300)}`);
  }

  const rules = await db.prepare('SELECT * FROM auto_reply_rules').all();
  console.log(`--- aturan auto-reply: ${rules.length} ---`);
  for (const r of rules) console.log(JSON.stringify(r));

  let ai = [];
  try {
    ai = await db.prepare('SELECT device_id, enabled, provider, model, daily_limit, used_today, used_date, api_key_encrypted IS NOT NULL AS has_key FROM device_ai_settings').all();
  } catch (e) {
    console.log('device_ai_settings belum ada:', e.message);
  }
  console.log('--- ai settings ---');
  for (const r of ai) console.log(JSON.stringify(r));

  await db.close();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
