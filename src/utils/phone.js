'use strict';

/**
 * Normalisasi nomor telepon ke bentuk kanonik.
 *
 * Fokus utama nomor Indonesia (default country code 62), supaya berbagai
 * penulisan yang lazim tetap terpetakan ke nomor yang sama:
 *   +6289xx / +62 89xx / 6289xx / 089xx / 89xx / 62089xx / 006289xx
 * semuanya menjadi 6289xx.
 *
 * Nomor internasional lain (mis. +44 ..., 0044 ...) dipertahankan digitnya
 * (tanpa tanda + / spasi), tidak dipaksa menjadi nomor Indonesia.
 */
function normalizePhoneNumber(raw, defaultCountryCode = '62') {
  const input = String(raw ?? '').trim();
  if (!input) return '';

  const hasPlus = /^\+/.test(input);
  let digits = input.replace(/[^0-9]/g, '');
  if (!digits) return '';

  const normalizeLocal = (value) => {
    const rest = value.replace(/^0+/, '');
    return rest ? `${defaultCountryCode}${rest}` : '';
  };

  // Format +62... termasuk +62 089... (salah menaruh 0 setelah kode negara).
  const normalize62 = (value) => {
    const rest = value.slice(2).replace(/^0+/, '');
    return rest ? `62${rest}` : '';
  };

  if (hasPlus) {
    // "+089xx" atau "+89xx" (plus tanpa kode negara) diperlakukan lokal ID.
    if (/^(0+|8)/.test(digits)) return normalizeLocal(digits);
    if (digits.startsWith('62')) return normalize62(digits);
    if (digits.startsWith('00')) digits = digits.slice(2);
    return digits;
  }

  // 0062... / 0089...
  if (digits.startsWith('00')) {
    const rest = digits.slice(2);
    if (!rest) return '';
    if (rest.startsWith('62')) return normalize62(rest);
    if (/^(0+|8)/.test(rest)) return normalizeLocal(rest);
    return rest;
  }

  if (digits.startsWith('62')) return normalize62(digits);

  // 089xx / 021... (awalan lokal Indonesia)
  if (digits.startsWith('0')) return normalizeLocal(digits);

  // 89xx (tanpa 0 dan tanpa 62)
  if (digits.startsWith('8')) return normalizeLocal(digits);

  return digits;
}

module.exports = { normalizePhoneNumber };
