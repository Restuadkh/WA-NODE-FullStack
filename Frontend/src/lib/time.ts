/**
 * Helper format waktu terpusat.
 *
 * Zona waktu default: Asia/Jakarta (WIB). Bisa diganti lewat env frontend
 * `VITE_TIMEZONE` (mis. di file `Frontend/.env`) lalu build ulang
 * (`npm run build:web`).
 */
export const APP_TIMEZONE: string =
  ((import.meta.env.VITE_TIMEZONE as string | undefined) || '').trim() || 'Asia/Jakarta';

/** Parse timestamp dari backend (UTC tanpa suffix Z) menjadi Date. */
export function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const iso = value.includes('T') ? value : value.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function dateKeyOf(d: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

/** Format waktu ringkas (mis. "16 Des, 17.05"). */
export function fmtTime(value: string | null | undefined): string {
  const d = parseDate(value);
  if (!d) return value || '-';
  return d.toLocaleString('id-ID', {
    timeZone: APP_TIMEZONE,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function fmtClock(value: string | null | undefined): string {
  const d = parseDate(value);
  if (!d) return '';
  return d.toLocaleTimeString('id-ID', {
    timeZone: APP_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Format lengkap dengan detik, mis. untuk tabel log. */
export function fmtDateTime(value: string | null | undefined): string {
  const d = parseDate(value);
  if (!d) return value || '-';
  return d.toLocaleString('id-ID', {
    timeZone: APP_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function fmtListTime(value: string | null | undefined): string {
  const d = parseDate(value);
  if (!d) return '';
  const now = new Date();
  const key = dateKeyOf(d);
  if (key === dateKeyOf(now)) return fmtClock(value);
  if (key === dateKeyOf(new Date(now.getTime() - 24 * 60 * 60 * 1000))) return 'Kemarin';
  return d.toLocaleDateString('id-ID', {
    timeZone: APP_TIMEZONE,
    day: '2-digit',
    month: 'short',
  });
}

export function dayMeta(value: string): { key: string; label: string } {
  const d = parseDate(value);
  if (!d) return { key: String(value).slice(0, 10), label: '-' };
  const now = new Date();
  const key = dateKeyOf(d);
  let label = d.toLocaleDateString('id-ID', {
    timeZone: APP_TIMEZONE,
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
  if (key === dateKeyOf(now)) label = 'Hari ini';
  else if (key === dateKeyOf(new Date(now.getTime() - 24 * 60 * 60 * 1000))) label = 'Kemarin';
  return { key, label };
}
