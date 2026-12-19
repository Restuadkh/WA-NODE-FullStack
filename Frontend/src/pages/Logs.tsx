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

function detailEntries(detail: string | null): Array<{ key: string; value: string }> {
  if (!detail) return [];
  try {
    const parsed = JSON.parse(detail);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [{ key: 'value', value: String(parsed) }];
    }
    return Object.entries(parsed).map(([key, value]) => ({
      key,
      value: value === null ? 'null' : typeof value === 'object' ? JSON.stringify(value) : String(value)
    }));
  } catch {
    return [];
  }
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

  async function copyDetail(log: Log) {
    const text = prettyDetail(log.detail);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(log.id);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      setError('Gagal menyalin detail ke clipboard.');
    }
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
    <div className="p-8 space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm text-muted">Monitoring & troubleshooting</p>
          <h1 className="text-3xl font-extrabold mt-1">Logs</h1>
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
                  const entries = isOpen ? detailEntries(l.detail) : [];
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
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="px-2 py-0.5 rounded-full bg-white border border-orange-100 text-muted font-mono">
                                  {l.id}
                                </span>
                                <span className="px-2 py-0.5 rounded-full bg-white border border-orange-100 text-muted">
                                  {l.deviceName || 'controller'}
                                </span>
                                <span className="px-2 py-0.5 rounded-full bg-white border border-orange-100 text-muted">
                                  {labelOf(SOURCE_LABEL, l.source)} / {labelOf(CATEGORY_LABEL, l.category)}
                                </span>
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

                              {!rawView && entries.length > 0 ? (
                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                                  {entries.map((entry) => (
                                    <div
                                      key={entry.key}
                                      className="rounded-xl border border-orange-100 bg-white px-3 py-2"
                                    >
                                      <p className="text-[10px] uppercase font-bold text-muted">{entry.key}</p>
                                      <p className="text-xs text-ink break-words font-mono mt-0.5">{entry.value}</p>
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <pre className="bg-[#1f1a17] text-[#FBE9DD] rounded-2xl p-4 text-xs overflow-x-auto whitespace-pre-wrap break-words max-h-80">
                                  {prettyDetail(l.detail)}
                                </pre>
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