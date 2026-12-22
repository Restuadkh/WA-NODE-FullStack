'use strict';
// Verifikasi ledgerNote dengan nama kontak & grup. Hapus setelah debug.
const fs = require('fs');
const dst = 'storage/note-test.db';
for (const f of [dst, `${dst}-wal`, `${dst}-shm`]) fs.rmSync(f, { force: true });
fs.copyFileSync('storage/controller.db', dst);
process.env.DB_PATH = dst;
const { initDb, db } = require('../src/db');
const quotaService = require('../src/services/quota/quotaService');

(async () => {
  await initDb();
  const dev = await db.prepare('SELECT * FROM devices WHERE id = ?').get('d_mxoxk9knciepsu');

  // Seed kontak & grup contoh (pakai device nyata)
  await db
    .prepare(
      "INSERT OR REPLACE INTO lid_map (device_id, lid, number, notify_name, contact_name, updated_at) VALUES (?, '252772515602671', '62895635132604', 'Fokus Net', 'Pak Budi', datetime('now'))"
    )
    .run(dev.id);
  await db
    .prepare(
      "INSERT OR REPLACE INTO wa_groups (device_id, group_id, subject, updated_at) VALUES (?, '120363025209176775@g.us', 'Komunitas Internet Desa', datetime('now'))"
    )
    .run(dev.id);

  console.log('personal (ada nama)  :', quotaService.ledgerNote(dev, '62895635132604@s.whatsapp.net', '62895635132604', 'Halo kak, mau tanya harga paket internet', 'Kirim pesan API'));
  console.log('grup                 :', quotaService.ledgerNote(dev, '120363025209176775@g.us', '120363025209176775', 'Iki Bawuran matlis? akeh sek mati soale', 'Blast Promo'));
  console.log('tanpa nama kontak    :', quotaService.ledgerNote(dev, '628111222333@s.whatsapp.net', '628111222333', 'tes', 'Balasan AI'));
  console.log('LID chat (fallback)  :', quotaService.ledgerNote(dev, '252772515602671@lid', null, 'halo', 'Balasan AI'));

  await db.close();
})().catch((e) => {
  console.error('ERR:', e.message);
  process.exit(1);
});
