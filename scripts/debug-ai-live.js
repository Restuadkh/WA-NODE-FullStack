'use strict';
// Tes langsung provider AI custom dari settings device di DB lokal. Hapus setelah debug.
process.env.DB_PATH = 'storage/controller.db';
const { initDb, db } = require('../src/db');
const { decrypt } = require('../src/utils/crypto');
const { normalizeBaseUrl } = require('../src/services/autoreply/aiService');

(async () => {
  await initDb();
  const row = await db
    .prepare('SELECT * FROM device_ai_settings WHERE device_id = ?')
    .get('d_mxoxk9knciepsu');
  if (!row) {
    console.log('Tidak ada settings AI untuk device tsb.');
    process.exit(1);
  }
  const provider = row.provider;
  const baseUrl = normalizeBaseUrl(provider, row.api_url) || '';
  const model = row.model || 'gpt-4o-mini';
  const key = decrypt(row.api_key_encrypted, process.env.APP_SECRET || 'wa-manager');
  console.log('provider :', provider);
  console.log('base URL :', baseUrl || '(kosong)');
  console.log('model    :', model);
  console.log('api key  :', key ? `${key.slice(0, 6)}…${key.slice(-4)} (${key.length} char)` : '(kosong!)');

  if (!key) process.exit(1);
  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  console.log('POST ->  :', url);

  const t0 = Date.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      max_tokens: 200,
      temperature: 0.7,
      messages: [
        {
          role: 'system',
          content:
            (row.persona || 'Kamu asisten CS.') +
            (row.context ? `\n\nInfo bisnis:\n${row.context}` : ''),
        },
        { role: 'user', content: 'produk medium harganya berapa?' },
      ],
    }),
  });
  const ms = Date.now() - t0;
  const text = await res.text();
  console.log(`HTTP ${res.status} (${ms} ms)`);
  try {
    const data = JSON.parse(text);
    const reply = data?.choices?.[0]?.message?.content;
    if (reply) {
      console.log('BALASAN AI:');
      console.log(reply.trim().slice(0, 500));
    } else {
      console.log('respons:', text.slice(0, 500));
    }
  } catch {
    console.log('respons bukan JSON:', text.slice(0, 500));
  }
  await db.close();
})().catch((e) => {
  console.error('ERR:', e.message);
  process.exit(1);
});
