'use strict';
// Verifikasi potongan kuota auto-reply & AI. Hapus setelah debug.
const fs = require('fs');
const dst = 'storage/quota-ar-test.db';
for (const f of [dst, `${dst}-wal`, `${dst}-shm`]) fs.rmSync(f, { force: true });
fs.copyFileSync('storage/controller.db', dst);
process.env.DB_PATH = dst;
const { initDb, db, NOW_SQL } = require('../src/db');
const quotaService = require('../src/services/quota/quotaService');

(async () => {
  await initDb();
  const s = require('../src/services/autoreply/autoReplyService');
  await s.ensureAutoReplySchema();

  const device = await db.prepare('SELECT * FROM devices WHERE id = ?').get('d_mxoxk9knciepsu');
  console.log('device owner:', device.owner_user_id);

  const before = await quotaService.getBalance(device.owner_user_id);
  console.log('saldo kuota sebelum:', before);

  // Simulasi pesan masuk kena keyword "halo"
  const out = await s.maybeAutoReply(device, {
    chatId: '62899@test@s.whatsapp.net',
    number: '62899',
    body: 'halo test',
    senderNumber: '62899',
    fromMe: false,
  });
  console.log('maybeAutoReply:', JSON.stringify(out));

  const after = await quotaService.getBalance(device.owner_user_id);
  console.log('saldo kuota sesudah:', after, '(harus', before - 1, ')');

  const ledger = await db
    .prepare('SELECT day, delta, balance_after, reason, note FROM quota_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 3')
    .all(device.owner_user_id);
  for (const l of ledger) console.log('ledger:', JSON.stringify(l));

  // Contoh note dari semua jalur
  const { ledgerNote } = quotaService;
  console.log('blast :', ledgerNote('Blast Promo ISAT', '6281234567890', 'Promo paket Max Rp130.000 hari ini saja! Buruan sebelum minggu depan habis'));
  console.log('api   :', ledgerNote('Kirim pesan API', '6281234567890', 'Halo kak, pesanan sudah kami proses ya'));
  console.log('ar    :', ledgerNote('Balasan auto-reply', '6281234567890', 'halo juga kak, ada yang bisa dibantu?'));

  await db.close();
})().catch((e) => {
  console.error('ERR:', e.message);
  process.exit(1);
});
