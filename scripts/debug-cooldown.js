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

  // Simpan cooldownSeconds = 90 (1,5 menit)
  await ai.updateForDevice(deviceId, { cooldownSeconds: 90 });
  const s = await ai.getForDevice(deviceId);
  console.log('tersimpan cooldown_seconds:', s.cooldown_seconds);

  const pub = await ai.updateForDevice(deviceId, {});
  console.log('public setelah re-read:', JSON.stringify({ cooldownSeconds: pub.cooldownSeconds, dailyLimit: pub.dailyLimit }));

  // Batas: 0 (off) dan overflow
  await ai.updateForDevice(deviceId, { cooldownSeconds: 0 });
  console.log('0 ->', (await ai.getForDevice(deviceId)).cooldownSeconds);
  await ai.updateForDevice(deviceId, { cooldownSeconds: 999999 });
  console.log('999999 ->', (await ai.getForDevice(deviceId)).cooldownSeconds);

  await db.close();
})().catch((e) => {
  console.error('ERR:', e.message);
  process.exit(1);
});
