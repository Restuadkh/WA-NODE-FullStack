'use strict';
// Verifikasi daily_notice: simpan, baca balik, pastikan masuk system prompt. Hapus setelah debug.
const fs = require('fs');
const dst = 'storage/notice-test.db';
for (const f of [dst, `${dst}-wal`, `${dst}-shm`]) fs.rmSync(f, { force: true });
fs.copyFileSync('storage/controller.db', dst);
process.env.DB_PATH = dst;
const { initDb, db } = require('../src/db');
const ai = require('../src/services/autoreply/aiService');

(async () => {
  await initDb();
  await ai.ensureAiSchema();
  await ai.ensureCooldownColumn();
  const deviceId = 'd_mxoxk9knciepsu';

  // Simpan pengumuman hari ini
  const pub = await ai.updateForDevice(deviceId, {
    dailyNotice: 'Promo hari ini: paket Max hanya Rp130.000 (normal Rp150.000).',
  });
  console.log('public dailyNotice  :', pub.dailyNotice);
  console.log('public cooldownSec  :', pub.cooldownSeconds);

  // Hapus (string kosong) -> harus null
  const pub2 = await ai.updateForDevice(deviceId, { dailyNotice: '' });
  console.log('setelah kosongkan   :', JSON.stringify(pub2.dailyNotice));

  await db.close();
})().catch((e) => {
  console.error('ERR:', e.message);
  process.exit(1);
});
