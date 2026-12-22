import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/time';

type Device = { id: string; name: string };

type JobPayload = {
  body?: string;
  caption?: string;
  mediaPath?: string | null;
  mediaMime?: string | null;
  mediaSize?: number | null;
  fileName?: string | null;
  chatId?: string | null;
  number?: string | null;
  contact_name?: string | null;
  group_name?: string | null;
  quote?: Record<string, unknown> | null;
};

type Job = {
  id: string;
  device_id: string;
  device_name?: string | null;
  number: string;
  chat_id?: string | null;
  type: string;
  status: string;
  job_status?: string | null;
  message_status?: string | null;
  wa_message_id?: string | null;
  source?: string | null;
  direction?: string | null;
  body?: string | null;
  caption?: string | null;
  media_path?: string | null;
  media_mime?: string | null;
  media_size?: number | null;
  ack_at?: string | null;
  attempts: number;
  error?: string | null;
  next_run_at?: string | null;
  idempotency_key?: string | null;
  payload?: JobPayload;
  created_at: string;
  updated_at?: string | null;
};

type Summary = {
  total: number;
  pending: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  skipped: number;
};

type JobsResponse = {
  items: Job[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  summary: Summary;
};

const EMPTY_SUMMARY: Summary = { total: 0, pending: 0, sent: 0, delivered: 0, read: 0, failed: 0, skipped: 0 };

const PAGE_SIZE = 20;

const STATUS_META: Record<string, { label: string; badge: string; dot: string; solid: string }> = {
  pending: {
    label: 'Menunggu',
    badge: 'bg-amber-50 text-amber-700 border-amber-200',
    dot: 'bg-amber-400',
    solid: 'from-amber-400 to-orange-400'
  },
  sent: {
    label: 'Terkirim',
    badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    dot: 'bg-emerald-500',
    solid: 'from-emerald-400 to-teal-500'
  },
  delivered: {
    label: 'Sampai',
    badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    dot: 'bg-emerald-500',
    solid: 'from-emerald-400 to-green-500'
  },
  read: {
    label: 'Dibaca',
    badge: 'bg-sky-50 text-sky-700 border-sky-200',
    dot: 'bg-sky-500',
    solid: 'from-sky-400 to-blue-500'
  },
  failed: {
    label: 'Gagal',
    badge: 'bg-rose-50 text-rose-700 border-rose-200',
    dot: 'bg-rose-500',
    solid: 'from-rose-400 to-red-500'
  },
  skipped: {
    label: 'Dilewati',
    badge: 'bg-slate-100 text-slate-600 border-slate-200',
    dot: 'bg-slate-400',
    solid: 'from-slate-400 to-slate-500'
  }
};

const STATUS_TABS: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'Semua' },
  { value: 'pending', label: 'Menunggu' },
  { value: 'failed', label: 'Gagal' },
  { value: 'skipped', label: 'Dilewati' },
  { value: 'sent', label: 'Terkirim' },
  { value: 'delivered', label: 'Sampai' },
  { value: 'read', label: 'Dibaca' }
];

const SUMMARY_CARDS: Array<{ key: keyof Summary; status: string; label: string; hint: string }> = [
  { key: 'total', status: 'all', label: 'Total Job', hint: 'Semua antrean' },
  { key: 'pending', status: 'pending', label: 'Menunggu', hint: 'Dalam antrean' },
  { key: 'sent', status: 'sent', label: 'Terkirim', hint: 'Diterima server WA' },
  { key: 'delivered', status: 'delivered', label: 'Sampai', hint: 'Sampai di penerima' },
  { key: 'read', status: 'read', label: 'Dibaca', hint: 'Sudah dibaca' },
  { key: 'failed', status: 'failed', label: 'Gagal', hint: 'Perlu ditindaklanjuti' },
  { key: 'skipped', status: 'skipped', label: 'Dilewati', hint: 'Tidak dijalankan ulang' }
];

function statusMeta(status: string) {
  return (
    STATUS_META[status] || {
      label: status || '-',
      badge: 'bg-slate-100 text-slate-600 border-slate-200',
      dot: 'bg-slate-400',
      solid: 'from-slate-400 to-slate-500'
    }
  );
}

function typeLabel(type?: string | null) {
  const map: Record<string, string> = {
    text: 'Teks',
    image: 'Gambar',
    video: 'Video',
    audio: 'Audio',
    document: 'Dokumen',
    file: 'File'
  };
  return map[String(type || 'text').toLowerCase()] || String(type || '-');
}

function messagePreview(job: Job) {
  const body = String(job.body || '').trim();
  const caption = String(job.caption || '').trim();
  if (body) return body;
  if (caption) return caption;
  if (job.payload?.body) return String(job.payload.body);
  if (job.payload?.caption) return String(job.payload.caption);
  if (job.media_path) return `(${typeLabel(job.type)} tanpa teks)`;
  return '(kosong)';
}

function formatBytes(size?: number | null) {
  if (!size || size <= 0) return '-';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function Icon({ children, className = 'w-4 h-4' }: { children: JSX.Element; className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {children}
    </svg>
  );
}

function IconRefresh() {
  return (
    <Icon>
      <path d="M21 12a9 9 0 0 1-15.5 6.4L3 16" />
      <path d="M3 21v-5h5" />
      <path d="M3 12a9 9 0 0 1 15.5-6.4L21 8" />
      <path d="M21 3v5h-5" />
    </Icon>
  );
}

function IconSearch() {
  return (
    <Icon>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Icon>
  );
}

function IconCopy() {
  return (
    <Icon className="w-3.5 h-3.5">
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </Icon>
  );
}

function DetailField({
  label,
  value,
  mono = false,
  copyable = false,
  onCopy
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  copyable?: boolean;
  onCopy?: (text: string) => void;
}) {
  const text = typeof value === 'string' ? value : '';
  return (
    <div className="rounded-xl border border-orange-100 bg-white/80 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[10px] font-bold uppercase tracking-wider text-muted">{label}</p>
        {copyable && text && onCopy ? (
          <button
            type="button"
            onClick={() => onCopy(text)}
            className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted hover:text-brand-700"
            title="Salin"
          >
            <IconCopy />
            Salin
          </button>
        ) : null}
      </div>
      <div className={`mt-1 text-xs text-ink break-words ${mono ? 'font-mono' : ''}`}>
        {value === null || value === undefined || value === '' ? '-' : value}
      </div>
    </div>
  );
}

export default function Jobs() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<JobsResponse>({
    items: [],
    total: 0,
    page: 1,
    limit: PAGE_SIZE,
    hasMore: false,
    summary: EMPTY_SUMMARY
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const requestSeq = useRef(0);
  const filtersRef = useRef({ deviceId, status, q: debouncedSearch, page });
  filtersRef.current = { deviceId, status, q: debouncedSearch, page };

  useEffect(() => {
    api<{ items: Device[] }>('/api/v1/devices?page=1&limit=100')
      .then((res) => setDevices(res.items || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search.trim()), 350);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [deviceId, status, debouncedSearch]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);

  async function loadJobs({ silent = false } = {}) {
    const f = filtersRef.current;
    const seq = ++requestSeq.current;
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('page', String(f.page));
      params.set('limit', String(PAGE_SIZE));
      if (f.deviceId) params.set('deviceId', f.deviceId);
      if (f.status !== 'all') params.set('status', f.status);
      if (f.q) params.set('q', f.q);
      const res = await api<JobsResponse>(`/api/v1/jobs?${params.toString()}`);
      if (seq !== requestSeq.current) return;
      setData(res);
      setLastUpdated(new Date());
      setError(null);
    } catch (err: any) {
      if (seq !== requestSeq.current) return;
      setError(err.message || 'Gagal memuat antrean.');
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }

  useEffect(() => {
    loadJobs();
  }, [deviceId, status, debouncedSearch, page]);

  useEffect(() => {
    if (!autoRefresh) return;
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') loadJobs({ silent: true });
    }, 5000);
    return () => window.clearInterval(t);
  }, [autoRefresh, deviceId, status, debouncedSearch, page]);

  async function retryJob(job: Job) {
    const meta = statusMeta(job.status);
    if (!['pending', 'failed'].includes(job.status)) {
      const ok = window.confirm(
        `Pesan ke ${job.number} sudah berstatus "${meta.label}". Kirim ulang? Penerima bisa mendapat pesan ganda.`
      );
      if (!ok) return;
    }
    setBusyId(job.id);
    setError(null);
    try {
      const res = await api<{ ok: boolean; action: string; item: Job }>(`/api/v1/jobs/${encodeURIComponent(job.id)}/retry`, {
        method: 'POST'
      });
      setNotice(
        res.action === 'run_now'
          ? `Job ${job.number} diprioritaskan untuk segera dikirim.`
          : `Job ${job.number} masuk antrean kirim ulang.`
      );
      await loadJobs({ silent: true });
    } catch (err: any) {
      setError(err.message || 'Gagal mengirim ulang job.');
    } finally {
      setBusyId(null);
    }
  }

  async function skipJob(job: Job) {
    if (job.status !== 'failed') return;
    const ok = window.confirm(
      `Lewati job ke ${job.number}? Job akan ditandai "Dilewati" dan tidak dijalankan lagi kecuali Anda menekan Kirim ulang.`
    );
    if (!ok) return;
    setBusyId(job.id);
    setError(null);
    try {
      await api<{ ok: boolean; action: string; item: Job }>(
        `/api/v1/jobs/${encodeURIComponent(job.id)}/skip`,
        { method: 'POST' }
      );
      setNotice(`Job ${job.number} dilewati. Tidak akan dijalankan lagi kecuali dikirim ulang manual.`);
      await loadJobs({ silent: true });
    } catch (err: any) {
      setError(err.message || 'Gagal melewati job.');
    } finally {
      setBusyId(null);
    }
  }

  async function retryAllFailed() {
    const count = data.summary.failed;
    if (!count) return;
    const ok = window.confirm(
      `Kirim ulang ${count} job yang gagal${deviceId ? ' pada device yang dipilih' : ''}?`
    );
    if (!ok) return;
    setBulkBusy(true);
    setError(null);
    try {
      const res = await api<{ updated: number }>('/api/v1/jobs/retry-failed', {
        method: 'POST',
        body: JSON.stringify({ deviceId: deviceId || null })
      });
      setNotice(`${res.updated} job gagal dimasukkan kembali ke antrean.`);
      await loadJobs({ silent: true });
    } catch (err: any) {
      setError(err.message || 'Gagal mengirim ulang semua job gagal.');
    } finally {
      setBulkBusy(false);
    }
  }

  async function deleteJob(job: Job) {
    const isPending = job.status === 'pending';
    const ok = window.confirm(
      isPending
        ? `Hapus job ke ${job.number}? Job yang masih menunggu akan dibatalkan dan dihapus dari antrean.`
        : `Hapus job ke ${job.number} dari daftar? Riwayat pesan tetap tersimpan di menu Riwayat Pesan.`
    );
    if (!ok) return;
    setBusyId(job.id);
    setError(null);
    try {
      const res = await api<{ ok: boolean; deleted: string; messageKept: boolean; status: string }>(
        `/api/v1/jobs/${encodeURIComponent(job.id)}`,
        { method: 'DELETE' }
      );
      setNotice(
        res.messageKept
          ? `Job ${job.number} dihapus. Riwayat pesan tetap tersimpan.`
          : `Job ${job.number} dibatalkan dan dihapus.`
      );
      if (expandedId === job.id) setExpandedId(null);
      const remaining = items.filter((item) => item.id !== job.id).length;
      if (!remaining && page > 1) {
        const nextPage = page - 1;
        filtersRef.current = { ...filtersRef.current, page: nextPage };
        setPage(nextPage);
      } else {
        await loadJobs({ silent: true });
      }
    } catch (err: any) {
      setError(err.message || 'Gagal menghapus job.');
    } finally {
      setBusyId(null);
    }
  }

  function copyText(text: string) {
    if (!text) return;
    navigator.clipboard?.writeText(text).then(
      () => setNotice('Disalin ke clipboard.'),
      () => setError('Tidak bisa menyalin otomatis. Salin manual dari detail.')
    );
  }

  const totalPages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  const items = useMemo(() => data.items || [], [data.items]);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-[1400px] mx-auto">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold uppercase tracking-wider mb-2">
            <span className="w-1.5 h-1.5 rounded-full bg-brand-500" />
            Monitoring Pengiriman
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-ink">Antrian Jobs</h1>
          <p className="text-sm text-muted mt-1">
            Pantau semua job pengiriman, lihat penyebab gagal, lalu kirim ulang atau percepat antrean.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-white border border-orange-100 text-xs font-semibold text-muted">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="accent-brand-500"
            />
            Auto refresh 5 dtk
          </label>
          <button
            type="button"
            onClick={() => loadJobs({ silent: false })}
            disabled={loading || refreshing}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white border border-orange-100 text-xs font-semibold text-ink hover:border-brand-200 hover:text-brand-700 transition disabled:opacity-50"
          >
            <span className={refreshing ? 'animate-spin' : ''}>
              <IconRefresh />
            </span>
            Refresh
          </button>
        </div>
      </div>

      {notice ? (
        <div className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-xs font-semibold hover:underline">
            Tutup
          </button>
        </div>
      ) : null}
      {error ? (
        <div className="mb-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-xs font-semibold hover:underline">
            Tutup
          </button>
        </div>
      ) : null}

      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-7 gap-3 mb-5">
        {SUMMARY_CARDS.map((card) => {
          const meta = statusMeta(card.status);
          const active = status === card.status;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => {
                setStatus(card.status);
                setPage(1);
              }}
              className={`text-left rounded-2xl border p-4 transition bg-white shadow-card ${
                active ? 'border-brand-300 ring-2 ring-brand-100' : 'border-orange-100 hover:border-brand-200'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-muted">{card.label}</p>
                <span className={`w-2 h-2 rounded-full ${meta.dot}`} />
              </div>
              <p className="mt-2 text-2xl font-extrabold text-ink">{data.summary[card.key] ?? 0}</p>
              <p className="text-[11px] text-muted mt-0.5">{card.hint}</p>
            </button>
          );
        })}
      </div>

      <div className="rounded-3xl bg-white border border-orange-100 shadow-soft overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-orange-100/80 space-y-3">
          <div className="flex flex-col xl:flex-row xl:items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">
                <IconSearch />
              </span>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari nomor, ID job, isi pesan, atau error..."
                className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-orange-100 bg-surface text-sm outline-none focus:border-brand-300 focus:ring-2 focus:ring-brand-100"
              />
            </div>
            <select
              value={deviceId}
              onChange={(e) => setDeviceId(e.target.value)}
              className="px-3 py-2.5 rounded-xl border border-orange-100 bg-surface text-sm outline-none focus:border-brand-300"
            >
              <option value="">Semua Device</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={retryAllFailed}
              disabled={bulkBusy || data.summary.failed === 0}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-brand-500 to-brand-600 text-white text-sm font-semibold shadow-sm hover:brightness-105 transition disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {bulkBusy ? 'Memproses...' : `Kirim ulang semua gagal${data.summary.failed ? ` (${data.summary.failed})` : ''}`}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                onClick={() => {
                  setStatus(tab.value);
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
                  status === tab.value
                    ? 'bg-brand-500 text-white border-brand-500'
                    : 'bg-white text-muted border-orange-100 hover:text-brand-700 hover:border-brand-200'
                }`}
              >
                {tab.label}
                {tab.value !== 'all' ? (
                  <span className="ml-1 opacity-80">{data.summary[tab.value as keyof Summary] || 0}</span>
                ) : (
                  <span className="ml-1 opacity-80">{data.summary.total}</span>
                )}
              </button>
            ))}
            <span className="ml-auto text-[11px] text-muted">
              {lastUpdated ? `Diperbarui ${lastUpdated.toLocaleTimeString('id-ID')}` : 'Memuat...'}
            </span>
          </div>
        </div>

        {loading ? (
          <div className="p-10 text-center text-sm text-muted">Memuat antrean job...</div>
        ) : !items.length ? (
          <div className="p-12 text-center">
            <div className="mx-auto w-14 h-14 rounded-2xl bg-brand-50 text-brand-500 grid place-items-center mb-3">
              <Icon className="w-7 h-7">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                <path d="M8 10h8M8 14h5" />
              </Icon>
            </div>
            <p className="font-semibold text-ink">Tidak ada job yang cocok</p>
            <p className="text-xs text-muted mt-1">Coba ubah filter status, device, atau kata pencarian.</p>
          </div>
        ) : (
          <div className="divide-y divide-orange-100/70">
            {items.map((job) => {
              const meta = statusMeta(job.status);
              const expanded = expandedId === job.id;
              const busy = busyId === job.id;
              const preview = messagePreview(job);
              const isPending = job.status === 'pending';
              return (
                <div key={job.id} className={expanded ? 'bg-brand-50/30' : 'bg-white'}>
                  <div className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center gap-3">
                    <div className="flex items-start gap-3 flex-1 min-w-0">
                      <span className={`mt-1.5 w-2.5 h-2.5 rounded-full shrink-0 ${meta.dot}`} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-bold text-sm text-ink break-all">
                            {job.group_name || job.contact_name ? (
                              <>
                                <span>{job.group_name || job.contact_name}</span>{' '}
                                <span className="font-mono text-xs font-semibold text-muted">
                                  ({job.group_name ? job.chat_id : job.number})
                                </span>
                              </>
                            ) : (
                              job.number
                            )}
                          </p>
                          <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${meta.badge}`}>
                            {meta.label}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-orange-50 text-brand-700 text-[10px] font-semibold">
                            {typeLabel(job.type)}
                          </span>
                          {job.device_name ? (
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-semibold">
                              {job.device_name}
                            </span>
                          ) : null}
                          {job.attempts > 1 ? (
                            <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 text-[10px] font-semibold">
                              {job.attempts}x percobaan
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-1 text-xs text-muted line-clamp-2 break-words">{preview}</p>
                        {job.error ? (
                          <p className="mt-1.5 text-[11px] font-medium text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-2.5 py-1.5 break-words">
                            Error: {job.error}
                          </p>
                        ) : null}
                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted font-mono">
                          <span>ID: {job.id}</span>
                          {job.wa_message_id ? <span>WA: {job.wa_message_id}</span> : null}
                          <span title={fmtDateTime(job.created_at)}>{fmtDateTime(job.created_at)}</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0 pl-5 lg:pl-0">
                      <button
                        type="button"
                        onClick={() => setExpandedId(expanded ? null : job.id)}
                        className="px-3 py-2 rounded-xl border border-orange-100 bg-white text-xs font-semibold text-muted hover:text-brand-700 hover:border-brand-200 transition"
                      >
                        {expanded ? 'Tutup' : 'Detail'}
                      </button>
                      {job.status === 'failed' ? (
                        <button
                          type="button"
                          onClick={() => skipJob(job)}
                          disabled={busy}
                          title="Tandai job gagal sebagai Dilewati agar tidak dijalankan lagi"
                          className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-50 hover:border-slate-300 transition disabled:opacity-50"
                        >
                          Lewati
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => retryJob(job)}
                        disabled={busy}
                        className={`px-3.5 py-2 rounded-xl text-xs font-semibold text-white transition disabled:opacity-50 ${
                          isPending
                            ? 'bg-gradient-to-r from-amber-400 to-orange-500 hover:brightness-105'
                            : job.status === 'failed'
                              ? 'bg-gradient-to-r from-rose-500 to-red-500 hover:brightness-105'
                              : 'bg-gradient-to-r from-brand-500 to-brand-600 hover:brightness-105'
                        }`}
                      >
                        {busy ? 'Memproses...' : isPending ? 'Kirim sekarang' : job.status === 'failed' ? 'Kirim ulang' : 'Kirim ulang'}
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteJob(job)}
                        disabled={busy}
                        className="px-3.5 py-2 rounded-xl border border-rose-100 bg-white text-xs font-semibold text-rose-600 hover:bg-rose-50 hover:border-rose-200 transition disabled:opacity-50"
                      >
                        Hapus
                      </button>
                    </div>
                  </div>

                  {expanded ? (
                    <div className="px-4 sm:px-5 pb-5 pl-9 sm:pl-12">
                      <div className="rounded-2xl border border-orange-100 bg-white p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                          <p className="text-xs font-bold uppercase tracking-wider text-muted">Detail Job</p>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(JSON.stringify(job, null, 2));
                              setNotice('Detail job disalin.');
                            }}
                            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted hover:text-brand-700"
                          >
                            <IconCopy />
                            Salin JSON
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
                          <DetailField label="ID Job" value={job.id} mono copyable onCopy={copyText} />
                          <DetailField
                            label="ID Pesan WhatsApp"
                            value={job.wa_message_id || '-'}
                            mono
                            copyable={Boolean(job.wa_message_id)}
                            onCopy={copyText}
                          />
                          <DetailField label="JID Chat" value={job.chat_id || '-'} mono copyable={Boolean(job.chat_id)} onCopy={copyText} />
                          <DetailField label="Status Job / Pesan" value={`${job.job_status || '-'} / ${job.message_status || job.status}`} />
                          <DetailField label="Device" value={job.device_name || job.device_id} />
                          <DetailField label="Percobaan" value={String(job.attempts ?? 0)} />
                          <DetailField label="Dibuat" value={fmtDateTime(job.created_at)} />
                          <DetailField label="Diperbarui" value={job.updated_at ? fmtDateTime(job.updated_at) : '-'} />
                          <DetailField label="Jadwal Berikutnya" value={job.next_run_at ? fmtDateTime(job.next_run_at) : '-'} />
                          <DetailField label="ACK Terakhir" value={job.ack_at ? fmtDateTime(job.ack_at) : '-'} />
                          <DetailField
                            label="Idempotency Key"
                            value={job.idempotency_key || '-'}
                            mono
                            copyable={Boolean(job.idempotency_key)}
                            onCopy={copyText}
                          />
                          <DetailField label="Sumber" value={job.source || '-'} />
                        </div>

                        <div className="mt-3 grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                          <DetailField label="Isi Pesan / Caption" value={preview} />
                          <DetailField
                            label="Media"
                            value={
                              job.media_path || job.payload?.mediaPath ? (
                                <div className="space-y-1">
                                  <p>{job.payload?.fileName || String(job.media_path || job.payload?.mediaPath).split(/[\\/]/).pop()}</p>
                                  <p className="text-[11px] text-muted font-mono break-all">
                                    {job.media_mime || job.payload?.mediaMime || '-'} · {formatBytes(job.media_size ?? job.payload?.mediaSize)}
                                  </p>
                                </div>
                              ) : (
                                '-'
                              )
                            }
                          />
                        </div>

                        {job.error ? (
                          <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-rose-700">Error Lengkap</p>
                              <button
                                type="button"
                                onClick={() => copyText(job.error || '')}
                                className="text-[10px] font-semibold text-rose-700 hover:underline"
                              >
                                Salin
                              </button>
                            </div>
                            <p className="mt-1 text-xs text-rose-800 break-words whitespace-pre-wrap">{job.error}</p>
                          </div>
                        ) : null}

                        {job.payload?.quote ? (
                          <div className="mt-3">
                            <DetailField
                              label="Kutipan / Reply"
                              value={`${String((job.payload.quote as any).senderName || (job.payload.quote as any).senderJid || 'Pesan dikutip')}: ${
                                String((job.payload.quote as any).body || '(media)')
                              }`}
                            />
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        <div className="p-4 sm:px-5 border-t border-orange-100/80 flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
          <span>
            Menampilkan {items.length ? (page - 1) * PAGE_SIZE + 1 : 0}–{(page - 1) * PAGE_SIZE + items.length} dari {data.total} job
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1.5 rounded-lg border border-orange-100 bg-white font-semibold hover:text-brand-700 disabled:opacity-40"
            >
              Sebelumnya
            </button>
            <span className="px-2 font-semibold text-ink">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-3 py-1.5 rounded-lg border border-orange-100 bg-white font-semibold hover:text-brand-700 disabled:opacity-40"
            >
              Berikutnya
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
