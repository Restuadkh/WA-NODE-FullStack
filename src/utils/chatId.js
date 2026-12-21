'use strict';

const { normalizePhoneNumber } = require('./phone');

/**
 * Normalisasi chat id / JID WhatsApp.
 *
 * Menerima:
 *   - JID penuh : 628123@s.whatsapp.net, 168930@lid, 120363...@g.us, ...@newsletter
 *   - nomor     : 6281234567890 / 0812... / 812... / +62 812-... (semua
 *                 dinormalisasi ke bentuk kanonik 6281234567890 + @s.whatsapp.net)
 *
 * Mengembalikan JID kanonik (huruf kecil untuk server) atau null.
 */
function normalizeChatId(value, fallbackNumber) {
  const raw = String(value ?? '').trim();
  if (raw) {
    if (raw.includes('@')) {
      const [userPart, serverPart] = raw.split('@');
      const server = String(serverPart || '').trim().toLowerCase();
      let user = String(userPart || '')
        .split(':')[0]
        .replace(/[^0-9-]/g, '');
      // Untuk JID nomor telepon (bukan LID/grup/newsletter), normalisasi
      // format nomornya supaya 0897...@s.whatsapp.net tetap menjadi 62897...
      if (server === 's.whatsapp.net' || server === 'c.us') {
        user = normalizePhoneNumber(user) || user;
      }
      if (!user || !server) return null;
      return `${user}@${server}`;
    }
    const digits = normalizePhoneNumber(raw);
    if (digits) return `${digits}@s.whatsapp.net`;
  }
  const fallback = normalizePhoneNumber(fallbackNumber);
  return fallback ? `${fallback}@s.whatsapp.net` : null;
}

/** Bagian user dari JID/nomor (tanpa server), hanya digit/tanda hubung. */
function chatUser(value) {
  return String(value ?? '')
    .split('@')[0]
    .split(':')[0]
    .replace(/[^0-9-]/g, '');
}

/** Ambil nomor (digit) untuk kolom `number` dari chatId atau number. */
function numberFromTarget(chatId, number) {
  const direct = String(number ?? '').replace(/[^0-9]/g, '');
  if (direct) return direct;
  return chatUser(chatId).replace(/[^0-9]/g, '');
}

function chatServer(chatId) {
  const idx = String(chatId || '').indexOf('@');
  return idx === -1 ? '' : String(chatId).slice(idx + 1).toLowerCase();
}

function isGroupChat(chatId) {
  return chatServer(chatId) === 'g.us';
}

function isLidChat(chatId) {
  const server = chatServer(chatId);
  return server === 'lid' || server === 'hosted.lid';
}

/**
 * ID kanonik untuk menggabungkan percakapan yang nomornya sama.
 *
 * - Grup/newsletter : JID aslinya dipertahankan.
 * - Chat @lid yang sudah dipetakan ke nomor asli (`resolvedNumber`) atau
 *   barisnya membawa nomor asli : digabung ke `<nomor>@s.whatsapp.net`.
 * - Chat @lid yang belum terpetakan : tetap `<lid>@lid` (tidak digabung).
 * - Chat pribadi PN : nomor dinormalisasi ke `<nomor>@s.whatsapp.net`.
 */
function canonicalConversationId(chatId, number, resolvedNumber) {
  const raw = String(chatId ?? '').trim();
  const server = chatServer(raw);
  if (server === 'g.us' || server === 'newsletter') {
    return normalizeChatId(raw) || raw.toLowerCase();
  }
  if (server === 'lid' || server === 'hosted.lid') {
    const lid = chatUser(raw);
    const rawResolved = String(resolvedNumber ?? '')
      .split('@')[0]
      .replace(/[^0-9]/g, '');
    if (rawResolved && rawResolved !== lid) {
      const pn = normalizePhoneNumber(rawResolved);
      if (pn && pn !== lid) return `${pn}@s.whatsapp.net`;
    }
    return lid ? `${lid}@lid` : null;
  }
  const fromChat = normalizePhoneNumber(chatUser(raw));
  const pn = fromChat || normalizePhoneNumber(number);
  if (pn) return `${pn}@s.whatsapp.net`;
  return normalizeChatId(raw, number);
}

module.exports = {
  normalizeChatId,
  canonicalConversationId,
  chatUser,
  numberFromTarget,
  chatServer,
  isGroupChat,
  isLidChat,
};
