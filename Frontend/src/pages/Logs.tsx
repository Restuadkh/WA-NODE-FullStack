import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api, getToken } from '../lib/api';
import { fmtDateTime } from '../lib/time';

type Log = {
  id: string;
  device_id: string | null;
  level: string;
  source: string;
  category: string;
  message: string;
  detail: string | null;
  created_at: string;
  deviceName?: string | null;
};

type Facet = { value: string; count: number };
type DeviceRow = { id: string; name: string };

type LogsResponse = {
  items: Log[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  scope?: { allDevices: boolean; deviceIds: string[] };
  summary: { total: number; DEBUG: number; INFO: number; WARN: number; ERROR: number };
  facets: {
    levels: Facet[];
    sources: Facet[];
    categories: Facet[];
    devices: DeviceRow[];
  };
};

const EMPTY_SUMMARY = { total: 0, DEBUG: 0, INFO: 0, WARN: 0, ERROR: 0 };
const EMPTY_FACETS: LogsResponse['facets'] = {
  levels: [],
  sources: [],
  categories: [],
  devices: []
};

const PAGE_SIZE = 50;

const LEVELS = [
  { value: 'INFO', label: 'Info', tone: 'text-sky-700', ring: 'ring-sky-200', chip: 'bg-sky-50 text-sky-700' },
  { value: 'WARN', label: 'Warning', tone: 'text-amber-700', ring: 'ring-amber-200', chip: 'bg-amber-50 text-amber-700' },
  { value: 'ERROR', label: 'Error', tone: 'text-rose-700', ring: 'ring-rose-200', chip: 'bg-rose-50 text-rose-700' },
  { value: 'DEBUG', label: 'Debug', tone: 'text-slate-600', ring: 'ring-slate-200', chip: 'bg-slate-100 text-slate-600' }
] as const;

const RANGES = [
  { value: '1h', label: '1 jam' },
  { value: '24h', label: '24 jam' },
  { value: '7d', label: '7 hari' },
  { value: '30d', label: '30 hari' },
  { value: 'all', label: 'Semua' }
] as const;

type RangeKey = (typeof RANGES)[number]['value'];

const SOURCE_LABEL: Record<string, string> = {
  controller: 'Controller',
  device: 'Device',
  pm2: 'PM2',
  baileys: 'WhatsApp',
  webhook: 'Webhook',
  retention: 'Retention'
};

const CATEGORY_LABEL: Record<string, string> = {
  audit: 'Audit',
  message: 'Pesan',
  baileys: 'WhatsApp',
  webhook: 'Webhook',
  retention: 'Retention',
  controller: 'Controller',
  connection: 'Koneksi',
  pm2: 'PM2'
};

function labelOf(map: Record<string, string>, value: string) {
  return map[value] || value;
}

function toggleValue(list: string[], value: string) {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

function rangeStart(range: RangeKey): string | null {
  if (range === 'all') return null;
  const ms: Record<Exclude<RangeKey, 'all'>, number> = {
    '1h': 60 * 60 * 1000,
    '24h': 24 * 60 * 60 * 1000,
    '7d': 7 * 24 * 60 * 60 * 1000,
    '30d': 30 * 24 * 60 * 60 * 1000
  };
  return new Date(Date.now() - ms[range as Exclude<RangeKey, 'all'>]).toISOString();
}

function prettyDetail(detail: string | null): string {
  if (!detail) return '{}';
  try {
    return JSON.stringify(JSON.parse(detail), null, 2);
  } catch {
    return detail;
  }
}

const DETAIL_KEY_LABEL: Record<string, string> = {
  action: 'Aksi',
  name: 'Nama',
  pmName: 'Nama PM2',
  port: 'Port',
  ownerUserId: 'ID Pemilik',
  sharedWithUserId: 'Dibagikan ke User',
  userId: 'ID User',
  newUserId: 'ID User Baru',
  targetUserId: 'ID User Target',
  email: 'Email',
  role: 'Role',
  status: 'Status',
  passwordChanged: 'Password Diubah',
  type: 'Tipe',
  waMessageId: 'ID Pesan WhatsApp',
  wa_message_id: 'ID Pesan WhatsApp',
  chatid: 'ID Pesan WhatsApp (chatid)',
  fromMe: 'Dari Saya',
  from_me: 'Dari Saya',
  sender: 'Pengirim',
  senderName: 'Nama Pengirim',
  senderNumber: 'Nomor Pengirim',
  senderLid: 'LID Pengirim',
  sender_jid: 'JID Pengirim',
  sender_name: 'Nama Pengirim',
  number: 'Nomor',
  lid: 'LID',
  chatId: 'JID Chat',
  chat_id: 'JID Chat',
  jid: 'JID Chat',
  hasMedia: 'Ada Media',
  source: 'Sumber',
  direction: 'Arah',
  body: 'Isi Pesan',
  caption: 'Caption',
  mediaMime: 'MIME Media',
  mediaPath: 'Path Media',
  mediaSize: 'Ukuran Media',
  fileName: 'Nama File',
  attempt: 'Percobaan',
  attempts: 'Daftar Percobaan',
  ok: 'Berhasil',
  statusText: 'Status HTTP',
  event: 'Event',
  eventId: 'ID Event',
  webhook: 'Slot Webhook',
  host: 'Host Tujuan',
  error: 'Error',
  campaignId: 'ID Campaign',
  campaignName: 'Nama Campaign',
  previousStatus: 'Status Sebelumnya',
  previous_status: 'Status Sebelumnya',
  messageId: 'ID Pesan Internal',
  internal_id: 'ID Internal',
  push_name: 'Nama Pengirim',
  deleted: 'Dihapus',
  counts: 'Rincian',
  olderThanDays: 'Lebih Lama Dari (hari)',
  executed: 'Dijalankan',
  timestamp: 'Waktu',
  total: 'Total',
  pending: 'Menunggu',
  sent: 'Terkirim',
  delivered: 'Sampai',
  read: 'Dibaca',
  failed: 'Gagal',
  skipped: 'Dilewati'
};

const STATUS_LABEL: Record<string, string> = {
  sent: 'Terkirim',
  delivered: 'Sampai',
  read: 'Dibaca',
  failed: 'Gagal',
  pending: 'Menunggu',
  skipped: 'Dilewati',
  draft: 'Draft',
  running: 'Berjalan',
  paused: 'Dijeda',
  completed: 'Selesai',
  canceled: 'Dibatalkan',
  active: 'Aktif',
  inactive: 'Nonaktif',
  connected: 'Terhubung',
  disconnected: 'Terputus',
  ok: 'Sukses',
  error: 'Gagal'
};

const STATUS_TONE: Record<string, string> = {
  sent: 'bg-emerald-50 text-emerald-700',
  delivered: 'bg-emerald-50 text-emerald-700',
  read: 'bg-sky-50 text-sky-700',
  failed: 'bg-rose-50 text-rose-700',
  error: 'bg-rose-50 text-rose-700',
  pending: 'bg-amber-50 text-amber-700',
  skipped: 'bg-slate-100 text-slate-600',
  draft: 'bg-slate-100 text-slate-600',
  running: 'bg-emerald-50 text-emerald-700',
  paused: 'bg-amber-50 text-amber-700',
  completed: 'bg-sky-50 text-sky-700',
  canceled: 'bg-rose-50 text-rose-700',
  active: 'bg-emerald-50 text-emerald-700',
  inactive: 'bg-slate-100 text-slate-600',
  connected: 'bg-emerald-50 text-emerald-700',
  disconnected: 'bg-rose-50 text-rose-700',
  ok: 'bg-emerald-50 text-emerald-700'
};

function detailKeyLabel(key: string): string {
  if (DETAIL_KEY_LABEL[key]) return DETAIL_KEY_LABEL[key];
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function isStatusKey(key: string): boolean {
  return /^(status|previous_?status|state|result)$/i.test(key);
}

function isDateLikeKey(key: string): boolean {
  return /(_at|At|time|timestamp|tanggal|waktu)$/i.test(key);
}

function formatScalar(key: string, value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'Ya' : 'Tidak';
  if (typeof value === 'string') {
    if (value === '') return '—';
    if (isDateLikeKey(key) || /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)) {
      const formatted = fmtDateTime(value);
      if (formatted && formatted !== value) return `${formatted} (${value})`;
    }
    return value;
  }
  return String(value);
}

function valueToCopyText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value, null, 2);
  return String(value);
}

type CopyFn = (text: string, key: string) => void;

function CopyValueButton({
  text,
  copyKey,
  copiedKey,
  onCopy
}: {
  text: string;
  copyKey: string;
  copiedKey: string | null;
  onCopy: CopyFn;
}) {
  if (!text) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onCopy(text, copyKey);
      }}
      className="shrink-0 px-1.5 py-0.5 rounded-md border border-orange-100 bg-white text-[10px] font-semibold text-muted hover:text-brand-700 hover:bg-brand-50 opacity-60 group-hover:opacity-100 transition"
      title="Salin nilai ini"
    >
      {copiedKey === copyKey ? '✓' : 'Salin'}
    </button>
  );
}

function DetailValue({
  fieldKey,
  value,
  depth,
  path,
  copiedKey,
  onCopy
}: {
  fieldKey: string;
  value: unknown;
  depth: number;
  path: string;
  copiedKey: string | null;
  onCopy: CopyFn;
}) {
  if (Array.isArray(value)) {
    if (!value.length) return <span className="text-xs text-muted">—</span>;
    return (
      <div className="space-y-1.5">
        {value.map((item, idx) => {
          const itemPath = `${path}.${idx}`;
          const complex = item !== null && typeof item === 'object';
          return (
            <div key={itemPath} className="rounded-lg border border-orange-100 bg-white/80 px-2.5 py-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] font-bold uppercase text-muted">Item {idx + 1}</p>
                <CopyValueButton
                  text={valueToCopyText(item)}
                  copyKey={itemPath}
                  copiedKey={copiedKey}
                  onCopy={onCopy}
                />
              </div>
              <div className="mt-1">
                {complex ? (
                  <DetailValue
                    fieldKey={fieldKey}
                    value={item}
                    depth={depth + 1}
                    path={itemPath}
                    copiedKey={copiedKey}
                    onCopy={onCopy}
                  />
                ) : (
                  <span className="text-xs text-ink break-words">{formatScalar(fieldKey, item)}</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.length) return <span className="text-xs text-muted">—</span>;
    return (
      <div className="rounded-xl border border-orange-100 bg-brand-50/40 p-2.5 space-y-2">
        {entries.map(([key, child]) => (
          <div key={key} className="grid grid-cols-1 sm:grid-cols-[minmax(120px,190px)_1fr] gap-1 sm:gap-2 items-start">
            <p className="text-[11px] font-bold text-muted break-words" title={key}>
              {detailKeyLabel(key)}
            </p>
            <div className="min-w-0">
              <DetailValue
                fieldKey={key}
                value={child}
                depth={depth + 1}
                path={`${path}.${key}`}
                copiedKey={copiedKey}
                onCopy={onCopy}
              />
            </div>
          </div>
        ))}
      </div>
    );
  }

  const keyLower = fieldKey.toLowerCase();
  const statusText = typeof value === 'string' ? value.toLowerCase() : '';
  const statusLabel = isStatusKey(fieldKey) ? STATUS_LABEL[statusText] : undefined;
  const isErrorKey = /error/i.test(fieldKey) && value !== null && value !== undefined && value !== '';
  const isMono = /(id|jid|chat|number|hash|signature|path|url)$/i.test(fieldKey) && !isDateLikeKey(fieldKey);
  const display = formatScalar(fieldKey, value);
  const rawText = valueToCopyText(value);

  if (statusLabel) {
    return (
      <span className="group inline-flex flex-wrap items-center gap-1.5">
        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${STATUS_TONE[statusText] || 'bg-slate-100 text-slate-600'}`}>
          {statusLabel}
        </span>
        <span className="text-[10px] text-muted font-mono">{typeof value === 'string' ? value : ''}</span>
        <CopyValueButton text={rawText} copyKey={path} copiedKey={copiedKey} onCopy={onCopy} />
      </span>
    );
  }

  if (isErrorKey) {
    return (
      <span className="group flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5">
        <span className="text-xs text-rose-700 break-words font-medium whitespace-pre-wrap">{display}</span>
        <CopyValueButton text={rawText} copyKey={path} copiedKey={copiedKey} onCopy={onCopy} />
      </span>
    );
  }

  return (
    <span className="group flex items-start justify-between gap-2">
      <span
        className={`text-xs text-ink break-words whitespace-pre-wrap ${
          isMono ? 'font-mono text-[11px]' : ''
        } ${keyLower === 'body' || keyLower === 'caption' ? 'max-h-52 overflow-y-auto' : ''}`}
      >
        {display}
      </span>
      <CopyValueButton text={rawText} copyKey={path} copiedKey={copiedKey} onCopy={onCopy} />
    </span>
  );
}

function parseDetail(detail: string | null): { ok: boolean; value: unknown } {
  if (!detail) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(detail) };
  } catch {
    return { ok: false, value: detail };
  }
}

function detailEntriesCount(detail: string | null): number {
  const parsed = parseDetail(detail);
  if (!parsed.ok) return 1;
  if (Array.isArray(parsed.value)) return parsed.value.length;
  if (parsed.value && typeof parsed.value === 'object') return Object.keys(parsed.value as object).length;
  return 1;
}

const LEVEL_CHIP: Record<string, string> = {
  ERROR: 'bg-rose-50 text-rose-700',
  WARN: 'bg-amber-50 text-amber-700',
  INFO: 'bg-sky-50 text-sky-700',
  DEBUG: 'bg-slate-100 text-slate-600'
};

export default function Logs() {
  const [logs, setLogs] = useState<Log[]>([]);
  const [summary, setSummary] = useState(EMPTY_SUMMARY);
  const [facets, setFacets] = useState<LogsResponse['facets']>(EMPTY_FACETS);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [scope, setScope] = useState<{ allDevices: boolean; deviceIds: string[] } | null>(null);

  const [levels, setLevels] = useState<string[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [range, setRange] = useState<RangeKey>('24h');
  const [q, setQ] = useState('');
  const [appliedQ, setAppliedQ] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [live, setLive] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [rawView, setRawView] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);

  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedQ(q.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [q]);

  const filterKey = useMemo(
    () =>
      JSON.stringify({
        levels: [...levels].sort(),
        sources: [...sources].sort(),
        categories: [...categories].sort(),
        deviceId,
        range,
        appliedQ
      }),
    [levels, sources, categories, deviceId, range, appliedQ]
  );

  async function load(targetPage = 1, { replace = true } = {}) {
    if (replace) setLoading(true);
    else setLoadingMore(true);
    setError(null);

    try {
      const params = new URLSearchParams();
      if (levels.length) params.set('level', levels.join(','));
      if (sources.length) params.set('source', sources.join(','));
      if (categories.length) params.set('category', categories.join(','));
      if (deviceId) params.set('deviceId', deviceId);
      if (appliedQ) params.set('q', appliedQ);
      const from = rangeStart(range);
      if (from) params.set('from', from);
      params.set('page', String(targetPage));
      params.set('limit', String(PAGE_SIZE));

      const data = await api<LogsResponse>(`/api/v1/logs?${params.toString()}`);
      setLogs((prev) => (replace ? data.items : [...prev, ...data.items]));
      setSummary(data.summary || EMPTY_SUMMARY);
      setFacets({ ...EMPTY_FACETS, ...(data.facets || {}) });
      setTotal(data.total);
      setPage(data.page);
      setHasMore(Boolean(data.hasMore));
      setScope(data.scope || null);
      if (replace) setExpanded(null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    load(1, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey]);

  useEffect(() => {
    if (!live) return;
    const token = getToken();
    if (!token) return;

    const params = new URLSearchParams({ token });
    if (levels.length) params.set('level', levels.join(','));
    if (sources.length) params.set('source', sources.join(','));
    if (categories.length) params.set('category', categories.join(','));
    if (deviceId) params.set('deviceId', deviceId);
    if (appliedQ) params.set('q', appliedQ);

    const es = new EventSource(`/api/v1/logs/stream?${params.toString()}`);
    es.addEventListener('log', (ev) => {
      try {
        const row = JSON.parse((ev as MessageEvent).data) as Log;
        setLogs((prev) => {
          if (prev.some((item) => item.id === row.id)) return prev;
          return [row, ...prev].slice(0, 300);
        });
        setSummary((prev) => {
          const level = String(row.level || 'INFO').toUpperCase();
          return {
            ...prev,
            total: prev.total + 1,
            [level]: ((prev as Record<string, number>)[level] || 0) + 1
          } as typeof prev;
        });
        setTotal((prev) => prev + 1);
      } catch {
        // ignore malformed events
      }
    });

    return () => es.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, levels.join(','), sources.join(','), categories.join(','), deviceId, appliedQ]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    };
  }, []);

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      setError('Gagal menyalin ke clipboard.');
    }
  }

  async function copyDetail(log: Log) {
    await copyText(prettyDetail(log.detail), log.id);
  }

  async function copyMessage(log: Log) {
    await copyText(log.message || '', `${log.id}:message`);
  }

  const activeFilterCount =
    levels.length + sources.length + categories.length + (deviceId ? 1 : 0) + (appliedQ ? 1 : 0);

  function resetFilters() {
    setLevels([]);
    setSources([]);
    setCategories([]);
    setDeviceId('');
    setRange('all');
    setQ('');
    setAppliedQ('');
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-4 sm:space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm text-muted">Monitoring & troubleshooting</p>
          <h1 className="text-2xl sm:text-3xl font-extrabold mt-1">Logs</h1>
          <p className="text-sm text-muted mt-1">
            Klik satu baris untuk melihat detail terstruktur. Filter bisa dikombinasikan.
          </p>
          {scope && !scope.allDevices && (
            <p className="text-xs text-brand-700 bg-brand-50 border border-orange-100 rounded-xl px-3 py-1.5 mt-2 inline-block">
              Menampilkan log khusus device milik Anda dan device yang dibagikan ke Anda.
            </p>
          )}
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => setLive((p) => !p)}
            className={`px-4 py-2.5 rounded-xl text-sm font-semibold shadow-soft inline-flex items-center gap-2 ${
              live ? 'bg-emerald-500 text-white' : 'bg-slate-200 text-slate-700'
            }`}
            title={live ? 'Streaming aktif' : 'Streaming dijeda'}
          >
            <span className={`w-2 h-2 rounded-full ${live ? 'bg-white animate-pulse' : 'bg-slate-500'}`} />
            {live ? 'Live' : 'Paused'}
          </button>
          <button
            onClick={() => load(1, { replace: true })}
            className="px-4 py-2.5 rounded-xl bg-brand-500 text-white text-sm font-semibold shadow-soft disabled:opacity-60"
            disabled={loading}
          >
            {loading ? 'Memuat...' : 'Refresh'}
          </button>
        </div>
      </header>

      {/* Ringkasan level — klik untuk filter */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {LEVELS.map((item) => {
          const count = (summary as Record<string, number>)[item.value] || 0;
          const active = levels.includes(item.value);
          return (
            <button
              key={item.value}
              onClick={() => setLevels((prev) => toggleValue(prev, item.value))}
              className={`text-left bg-white rounded-2xl border p-4 shadow-card transition ${
                active ? 'border-brand-400 ring-2 ring-brand-100' : 'border-orange-100 hover:border-brand-200'
              }`}
            >
              <p className="text-xs font-semibold uppercase text-muted">{item.label}</p>
              <p className={`text-2xl font-extrabold mt-1 ${item.tone}`}>{count.toLocaleString('id-ID')}</p>
              <p className="text-[11px] text-muted mt-1">
                {active ? 'Filter aktif — klik untuk lepas' : 'Klik untuk filter'}
              </p>
            </button>
          );
        })}
      </section>

      <section className="bg-white rounded-3xl border border-orange-100 shadow-card p-5 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Cari isi pesan atau detail log..."
              className="w-full rounded-xl border border-orange-100 bg-brand-50/40 pl-10 pr-9 py-2.5 text-sm outline-none focus:ring-2 focus:ring-brand-200"
            />
            <span className="absolute left-3.5 top-2.5 text-muted text-sm">⌕</span>
            {q && (
              <button
                onClick={() => setQ('')}
                className="absolute right-2.5 top-2 text-muted hover:text-ink text-sm"
                title="Bersihkan pencarian"
              >
                ✕
              </button>
            )}
          </div>

          <select
            value={deviceId}
            onChange={(e) => setDeviceId(e.target.value)}
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-3 py-2.5 text-sm min-w-[170px]"
          >
            <option value="">Semua device</option>
            {facets.devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 bg-brand-50/70 p-1 rounded-xl">
            {RANGES.map((item) => (
              <button
                key={item.value}
                onClick={() => setRange(item.value)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                  range === item.value ? 'bg-brand-500 text-white shadow-soft' : 'text-muted hover:bg-brand-50'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <button
            onClick={() => setShowFilters((p) => !p)}
            className={`px-3.5 py-2.5 rounded-xl text-sm font-semibold border transition ${
              showFilters || activeFilterCount
                ? 'border-brand-300 bg-brand-50 text-brand-700'
                : 'border-orange-100 bg-white text-muted hover:bg-brand-50/50'
            }`}
          >
            Filter lanjutan {activeFilterCount > 0 && `(${activeFilterCount})`}
          </button>

          {activeFilterCount > 0 && (
            <button
              onClick={resetFilters}
              className="px-3 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 rounded-xl"
            >
              Reset filter
            </button>
          )}
        </div>

        {showFilters && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
            <div>
              <p className="text-xs font-bold text-muted uppercase mb-2">Sumber</p>
              <div className="flex flex-wrap gap-2">
                {facets.sources.length === 0 && <span className="text-xs text-muted">Belum ada data.</span>}
                {facets.sources.map((f) => {
                  const active = sources.includes(f.value);
                  return (
                    <button
                      key={f.value}
                      onClick={() => setSources((prev) => toggleValue(prev, f.value))}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                        active
                          ? 'bg-brand-500 text-white border-brand-500'
                          : 'bg-white text-muted border-orange-100 hover:border-brand-300'
                      }`}
                    >
                      {labelOf(SOURCE_LABEL, f.value)}
                      <span className={`ml-1.5 ${active ? 'text-white/80' : 'text-muted/70'}`}>{f.count}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="text-xs font-bold text-muted uppercase mb-2">Kategori</p>
              <div className="flex flex-wrap gap-2">
                {facets.categories.length === 0 && <span className="text-xs text-muted">Belum ada data.</span>}
                {facets.categories.map((f) => {
                  const active = categories.includes(f.value);
                  return (
                    <button
                      key={f.value}
                      onClick={() => setCategories((prev) => toggleValue(prev, f.value))}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                        active
                          ? 'bg-brand-500 text-white border-brand-500'
                          : 'bg-white text-muted border-orange-100 hover:border-brand-300'
                      }`}
                    >
                      {labelOf(CATEGORY_LABEL, f.value)}
                      <span className={`ml-1.5 ${active ? 'text-white/80' : 'text-muted/70'}`}>{f.count}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </section>

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>
      )}

      <section className="bg-white rounded-3xl border border-orange-100 shadow-card overflow-hidden">
        <div className="px-6 py-3.5 border-b border-orange-100 bg-[#FFFCFA] flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted">
            Menampilkan <span className="font-bold text-ink">{logs.length.toLocaleString('id-ID')}</span> dari{' '}
            <span className="font-bold text-ink">{total.toLocaleString('id-ID')}</span> log
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {levels.map((l) => (
              <span key={l} className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${LEVEL_CHIP[l] || 'bg-slate-100'}`}>
                level: {l}
              </span>
            ))}
            {sources.map((s) => (
              <span key={s} className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-brand-50 text-brand-700">
                sumber: {labelOf(SOURCE_LABEL, s)}
              </span>
            ))}
            {categories.map((c) => (
              <span key={c} className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-violet-50 text-violet-700">
                kategori: {labelOf(CATEGORY_LABEL, c)}
              </span>
            ))}
            {appliedQ && (
              <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 text-slate-600">
                cari: “{appliedQ}”
              </span>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-[#FFFBF8] text-left text-xs uppercase text-muted">
              <tr>
                <th className="px-5 py-4">Waktu</th>
                <th className="px-4 py-4">Level</th>
                <th className="px-4 py-4">Sumber</th>
                <th className="px-4 py-4">Device</th>
                <th className="px-4 py-4">Pesan</th>
                <th className="px-4 py-4 w-8" />
              </tr>
            </thead>
            <tbody className="divide-y divide-orange-50">
              {loading && (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center text-muted">
                    Memuat log...
                  </td>
                </tr>
              )}

              {!loading && logs.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center text-muted">
                    Tidak ada log yang cocok dengan filter.
                    {activeFilterCount > 0 && (
                      <button onClick={resetFilters} className="ml-2 text-brand-600 font-semibold hover:underline">
                        Reset filter
                      </button>
                    )}
                  </td>
                </tr>
              )}

              {!loading &&
                logs.map((l) => {
                  const isOpen = expanded === l.id;
                  const parsed = isOpen ? parseDetail(l.detail) : null;
                  const detailObj =
                    parsed?.ok &&
                    parsed.value !== null &&
                    typeof parsed.value === 'object' &&
                    !Array.isArray(parsed.value)
                      ? (parsed.value as Record<string, unknown>)
                      : null;
                  const entryCount = isOpen ? detailEntriesCount(l.detail) : 0;
                  return (
                    <Fragment key={l.id}>
                      <tr
                        className={`cursor-pointer align-top transition ${
                          isOpen ? 'bg-brand-50/40' : 'hover:bg-brand-50/30'
                        }`}
                        onClick={() => {
                          setExpanded(isOpen ? null : l.id);
                          setRawView(false);
                        }}
                      >
                        <td className="px-5 py-4 text-xs text-muted font-mono whitespace-nowrap">
                          {fmtDateTime(l.created_at)}
                        </td>
                        <td className="px-4 py-4">
                          <span
                            className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                              LEVEL_CHIP[String(l.level || '').toUpperCase()] || 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {l.level}
                          </span>
                        </td>
                        <td className="px-4 py-4 text-xs">
                          <span className="px-2 py-0.5 rounded-md bg-brand-50 text-brand-700 font-semibold">
                            {labelOf(SOURCE_LABEL, l.source)}
                          </span>
                          <div className="text-[11px] text-muted mt-1">{labelOf(CATEGORY_LABEL, l.category)}</div>
                        </td>
                        <td className="px-4 py-4 text-xs text-muted whitespace-nowrap">
                          {l.deviceName || <span className="text-muted/60">controller</span>}
                        </td>
                        <td className="px-4 py-4 text-ink/90">{l.message}</td>
                        <td className="px-4 py-4 text-muted text-xs">{isOpen ? '▾' : '▸'}</td>
                      </tr>

                      {isOpen && (
                        <tr className="bg-[#FFFCFA]">
                          <td colSpan={6} className="px-5 py-5">
                            <div className="space-y-4">
                              {/* Keterangan utama log */}
                              <div className="rounded-2xl border border-orange-100 bg-white p-4 flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <p className="text-[10px] uppercase font-bold text-muted tracking-wider">Keterangan</p>
                                  <p className="text-sm font-semibold text-ink mt-1 whitespace-pre-wrap break-words">
                                    {l.message}
                                  </p>
                                </div>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    copyMessage(l);
                                  }}
                                  className="shrink-0 px-2.5 py-1.5 rounded-lg border border-orange-100 bg-white text-[11px] font-semibold text-muted hover:bg-brand-50 hover:text-brand-700"
                                >
                                  {copiedId === `${l.id}:message` ? 'Tersalin ✓' : 'Salin pesan'}
                                </button>
                              </div>

                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    copyText(l.id, `${l.id}:logid`);
                                  }}
                                  className="px-2 py-0.5 rounded-full bg-white border border-orange-100 text-muted font-mono hover:border-brand-300"
                                  title="Salin ID log"
                                >
                                  {copiedId === `${l.id}:logid` ? 'ID tersalin ✓' : l.id}
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (l.device_id) setDeviceId(l.device_id);
                                  }}
                                  disabled={!l.device_id}
                                  className={`px-2 py-0.5 rounded-full bg-white border border-orange-100 ${
                                    l.device_id ? 'text-muted hover:border-brand-300 hover:text-brand-700' : 'text-muted/60 cursor-default'
                                  }`}
                                  title={l.device_id ? 'Klik untuk filter device ini' : 'Log level controller (tanpa device)'}
                                >
                                  {l.deviceName || 'controller'}
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSources((prev) => toggleValue(prev, l.source));
                                  }}
                                  className={`px-2 py-0.5 rounded-full bg-white border border-orange-100 hover:border-brand-300 ${
                                    sources.includes(l.source) ? 'text-brand-700 ring-2 ring-brand-100' : 'text-muted'
                                  }`}
                                  title="Klik untuk filter sumber ini"
                                >
                                  {labelOf(SOURCE_LABEL, l.source)}
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setCategories((prev) => toggleValue(prev, l.category));
                                  }}
                                  className={`px-2 py-0.5 rounded-full bg-white border border-orange-100 hover:border-brand-300 ${
                                    categories.includes(l.category) ? 'text-brand-700 ring-2 ring-brand-100' : 'text-muted'
                                  }`}
                                  title="Klik untuk filter kategori ini"
                                >
                                  {labelOf(CATEGORY_LABEL, l.category)}
                                </button>
                                <span className="px-2 py-0.5 rounded-full bg-white border border-orange-100 text-muted font-mono">
                                  {fmtDateTime(l.created_at)} WIB
                                </span>
                                <div className="ml-auto flex items-center gap-2">
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setRawView((p) => !p);
                                    }}
                                    className="px-3 py-1.5 rounded-lg border border-orange-100 bg-white text-muted font-semibold hover:bg-brand-50"
                                  >
                                    {rawView ? 'Tampilan ringkas' : 'JSON mentah'}
                                  </button>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      copyDetail(l);
                                    }}
                                    className="px-3 py-1.5 rounded-lg bg-brand-500 text-white font-semibold hover:bg-brand-600"
                                  >
                                    {copiedId === l.id ? 'Tersalin ✓' : 'Salin detail'}
                                  </button>
                                </div>
                              </div>

                              {!rawView && parsed?.ok && detailObj ? (
                                Object.keys(detailObj).length > 0 ? (
                                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
                                    {Object.entries(detailObj).map(([key, value]) => {
                                      const complex =
                                        value !== null &&
                                        typeof value === 'object' &&
                                        (Array.isArray(value)
                                          ? value.length > 0
                                          : Object.keys(value as object).length > 0);
                                      const wide =
                                        complex ||
                                        ['body', 'caption', 'message', 'error', 'errors', 'detail'].includes(key);
                                      const isError = /error/i.test(key);
                                      const label = detailKeyLabel(key);
                                      return (
                                        <div
                                          key={key}
                                          className={`group rounded-xl border bg-white px-3 py-2.5 ${
                                            isError ? 'border-rose-200' : 'border-orange-100'
                                          } ${wide ? 'sm:col-span-2 xl:col-span-3' : ''}`}
                                        >
                                          <div className="flex items-baseline justify-between gap-2 mb-1">
                                            <p className="text-[10px] uppercase font-bold text-muted" title={key}>
                                              {label}
                                            </p>
                                            {label !== key && (
                                              <span className="text-[10px] font-mono text-muted/60 truncate" title={key}>
                                                {key}
                                              </span>
                                            )}
                                          </div>
                                          <DetailValue
                                            fieldKey={key}
                                            value={value}
                                            depth={0}
                                            path={`${l.id}:${key}`}
                                            copiedKey={copiedId}
                                            onCopy={copyText}
                                          />
                                        </div>
                                      );
                                    })}
                                  </div>
                                ) : (
                                  <div className="rounded-xl border border-dashed border-orange-100 bg-white px-4 py-3 text-xs text-muted">
                                    Tidak ada detail tambahan untuk log ini.
                                  </div>
                                )
                              ) : (
                                <div className="space-y-2">
                                  <p className="text-[10px] uppercase font-bold text-muted">
                                    Detail mentah ({entryCount} field)
                                  </p>
                                  <pre className="bg-[#1f1a17] text-[#FBE9DD] rounded-2xl p-4 text-xs overflow-x-auto whitespace-pre-wrap break-words max-h-80">
                                    {parsed?.ok ? prettyDetail(l.detail) : String(parsed?.value ?? '')}
                                  </pre>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
            </tbody>
          </table>
        </div>

        {hasMore && (
          <div className="px-6 py-4 border-t border-orange-100 bg-[#FFFCFA] text-center">
            <button
              onClick={() => load(page + 1, { replace: false })}
              disabled={loadingMore}
              className="px-5 py-2.5 rounded-xl bg-brand-50 text-brand-700 text-sm font-semibold hover:bg-brand-100 disabled:opacity-60"
            >
              {loadingMore ? 'Memuat...' : `Muat ${PAGE_SIZE} log lagi`}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}