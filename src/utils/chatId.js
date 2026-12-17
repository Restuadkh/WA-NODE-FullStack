'use strict';

/**
 * Normalisasi chat id / JID WhatsApp.
 *
 * Menerima:
 *   - JID penuh : 628123@s.whatsapp.net, 168930@lid, 120363...@g.us, ...@newsletter
 *   - nomor     : 6281234567890 (dianggap chat pribadi / PN)
 *
 * Mengembalikan JID kanonik (huruf kecil untuk server) atau null.
 */
function normalizeChatId(value, fallbackNumber) {
  const raw = String(value ?? '').trim();
  if (raw) {
    if (raw.includes('@')) {
      const [userPart, serverPart] = raw.split('@');
      const server = String(serverPart || '').trim().toLowerCase();
      const user = String(userPart || '')
        .split(':')[0]
        .replace(/[^0-9-]/g, '');
      if (!user || !server) return null;
      return `${user}@${server}`;
    }
    const digits = raw.replace(/[^0-9]/g, '');
    if (digits) return `${digits}@s.whatsapp.net`;
  }
  const fallback = String(fallbackNumber ?? '').replace(/[^0-9]/g, '');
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

module.exports = {
  normalizeChatId,
  chatUser,
  numberFromTarget,
  chatServer,
  isGroupChat,
  isLidChat,
};
