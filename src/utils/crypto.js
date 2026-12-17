'use strict';

const crypto = require('crypto');

function newId(prefix) {
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 18);
  return prefix ? `${prefix}_${id}` : id;
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function randomToken() {
  return `wa_${crypto.randomBytes(24).toString('hex')}`;
}

function encrypt(text, secret) {
  const key = crypto.scryptSync(String(secret), 'wa-manager-static-salt', 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

function decrypt(payload, secret) {
  const raw = String(payload || '');
  if (!raw) return '';
  const key = crypto.scryptSync(String(secret), 'wa-manager-static-salt', 32);
  const buf = Buffer.from(raw, 'base64');
  if (buf.length < 29) {
    throw new Error('Ciphertext tidak valid (terlalu pendek).');
  }
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch (e) {
    // Auth tag gagal = key beda. Umumnya APP_SECRET berubah setelah data
    // dienkripsi. Pesan asli ("Unsupported state...") membingungkan, jadi
    // diterjemahkan.
    throw new Error('Gagal mendekripsi data. APP_SECRET kemungkinan berubah.');
  }
}

function maskNumber(number) {
  const s = String(number || '');
  if (s.length <= 6) return '••••';
  return `${s.slice(0, 4)}••••${s.slice(-3)}`;
}

module.exports = { newId, sha256, randomToken, encrypt, decrypt, maskNumber };
