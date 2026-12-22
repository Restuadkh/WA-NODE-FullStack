'use strict';
// Verifikasi cooldownMinutes: simpan settings, baca balik, cek publicSettings. Hapus setelah debug.
const fs = require('fs');
const dst = 'storage/cooldown-test.db';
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

  // Simpan cooldownMinutes = 15
  await ai.updateForDevice(deviceId, { cooldownMinutes: 15 });
  let s = await ai.getForDevice(deviceId);
  console.log('tersimpan cooldown_minutes:', s.cooldownMinutes);

  const pub = await ai.updateForDevice(deviceId, {});
  console.log('public setelah re-read:', JSON.stringify({ cooldownMinutes: pub.cooldownMinutes, dailyLimit: pub.dailyLimit }));

  // Batas: 0 (off) dan negatif/overflow
  await ai.updateForDevice(deviceId, { cooldownMinutes: 0 });
  console.log('0 ->', (await ai.getForDevice(deviceId)).cooldownMinutes);
  await ai.updateForDevice(deviceId, { cooldownMinutes: 99999 });
  console.log('99999 ->', (await ai.getForDevice(deviceId)).cooldownMinutes);

  await db.close();
})().catch((e) => {
  console.error('ERR:', e.message);
  process.exit(1);
});
