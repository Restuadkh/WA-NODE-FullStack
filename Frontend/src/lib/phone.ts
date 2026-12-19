/**
 * Normalisasi nomor telepon ke bentuk kanonik.
 *
 * Fokus nomor Indonesia (default 62), supaya variasi penulisan seperti
 * +6289xx, +62 89xx, 089xx, 89xx, 62089xx, 006289xx semuanya menjadi 6289xx.
 * Nomor internasional lain (mis. +44 ...) dipertahankan digitnya.
 */
export function normalizePhoneNumber(raw: string, defaultCountryCode = '62'): string {
  const input = String(raw || '').trim();
  if (!input) return '';

  const hasPlus = /^\+/.test(input);
  let digits = input.replace(/[^0-9]/g, '');
  if (!digits) return '';

  const normalizeLocal = (value: string) => {
    const rest = value.replace(/^0+/, '');
    return rest ? `${defaultCountryCode}${rest}` : '';
  };

  const normalize62 = (value: string) => {
    const rest = value.slice(2).replace(/^0+/, '');
    return rest ? `62${rest}` : '';
  };

  if (hasPlus) {
    if (/^(0+|8)/.test(digits)) return normalizeLocal(digits);
    if (digits.startsWith('62')) return normalize62(digits);
    if (digits.startsWith('00')) digits = digits.slice(2);
    return digits;
  }

  if (digits.startsWith('00')) {
    const rest = digits.slice(2);
    if (!rest) return '';
    if (rest.startsWith('62')) return normalize62(rest);
    if (/^(0+|8)/.test(rest)) return normalizeLocal(rest);
    return rest;
  }

  if (digits.startsWith('62')) return normalize62(digits);
  if (digits.startsWith('0')) return normalizeLocal(digits);
  if (digits.startsWith('8')) return normalizeLocal(digits);

  return digits;
}
