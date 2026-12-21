import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/time';
import DeviceFormModal from '../components/DeviceFormModal';
import WaModal from '../components/WaModal';
import ShareModal from '../components/ShareModal';
import DeviceDetailModal from '../components/DeviceDetailModal';

type User = { id: string; name: string; email: string; role: string };

type Device = {
  id: string;
  name: string;
  pm_name: string;
  number: string;
  port: number;
  token?: string;
  auto_start: number;
  webhook1: string | null;
  wbtoken1: string | null;
  webhook2: string | null;
  wbtoken2: string | null;
  owner_user_id: string;
  shared_with_user_id: string | null;
  created_at: string;
};

type DevicesResponse = {
  items: Device[];
  total: number;
  page: number;
  limit: number;
};

type ProcessStatus = {
  status: string;
  pid: number | null;
  pmId: number | null;
  cpu: number;
  ram: number;
  uptime: number | null;
};

type WaStatus = {
  status: string;
  qr: string | null;
  pairingCode: string | null;
  number: string | null;
};

type Activity = {
  id: string;
  device_id: string | null;
  deviceName?: string | null;
  level: string;
  source: string;
  category: string;
  message: string;
  detail: string | null;
  created_at: string;
};

const WA_LABEL: Record<string, { label: string; className: string; dot: string }> = {
  connected: { label: 'Connected', className: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  waiting_qr: { label: 'Menunggu QR', className: 'bg-amber-50 text-amber-700', dot: 'bg-amber-500' },
  pairing: { label: 'Pairing', className: 'bg-amber-50 text-amber-700', dot: 'bg-amber-500' },
  connecting: { label: 'Menghubungkan', className: 'bg-sky-50 text-sky-700', dot: 'bg-sky-500' },
  logged_out: { label: 'Logged out', className: 'bg-rose-50 text-rose-700', dot: 'bg-rose-500' },
  disconnected: { label: 'Disconnected', className: 'bg-slate-100 text-slate-600', dot: 'bg-slate-400' }
};

const PROC_LABEL: Record<string, { label: string; className: string; dot: string }> = {
  online: { label: 'Running', className: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  running: { label: 'Running', className: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  stopped: { label: 'Stopped', className: 'bg-slate-100 text-slate-600', dot: 'bg-slate-400' },
  errored: { label: 'Error', className: 'bg-rose-50 text-rose-700', dot: 'bg-rose-500' },
  error: { label: 'Error', className: 'bg-rose-50 text-rose-700', dot: 'bg-rose-500' }
};

function Badge({ tone, label }: { tone: { className: string; dot: string }; label: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${tone.className}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${tone.dot}`} />
      {label}
    </span>
  );
}

function fmtUptime(seconds: number | null): string {
  if (!seconds || seconds <= 0) return '-';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}h ${h}j`;
  if (h > 0) return `${h}j ${m}m`;
  return `${m}m`;
}

export default function Dashboard() {
  const [user, setUser] = useState<User | null>(null);
  const [data, setData] = useState<DevicesResponse | null>(null);
  const [statuses, setStatuses] = useState<Record<string, ProcessStatus | null>>({});
  const [waStatuses, setWaStatuses] = useState<Record<string, WaStatus | null>>({});
  const [activities, setActivities] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ id: string; action: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [viewTab, setViewTab] = useState<'all' | 'mine' | 'shared'>('all');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'running' | 'stopped' | 'error'>('all');

  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Device | null>(null);
  const [waDevice, setWaDevice] = useState<Device | null>(null);
  const [shareDevice, setShareDevice] = useState<Device | null>(null);
  const [detailDevice, setDetailDevice] = useState<Device | null>(null);

  async function loadUser() {
    try {
      const me = await api<User>('/api/v1/auth/me');
      setUser((me as any).user || null);
    } catch {
      // ignore
    }
  }

  async function loadActivity() {
    try {
      // Ambil lebih banyak lalu saring sesuai tab (Milik saya / Dibagikan ke saya).
      // Backend sudah membatasi non-admin hanya ke device miliknya + shared.
      const res = await api<{ items: Activity[] }>('/api/v1/logs?category=audit&page=1&limit=50');
      setActivities(res.items);
    } catch {
      // ignore
    }
  }

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const data = await api<DevicesResponse>('/api/v1/devices?page=1&limit=50');
      setData(data);
      const next: Record<string, ProcessStatus | null> = {};
      const nextWa: Record<string, WaStatus | null> = {};
      for (const d of data.items) {
        try {
          const status = await api<{ status: ProcessStatus }>(`/api/v1/devices/${d.id}/process`);
          next[d.id] = status.status;
        } catch {
          next[d.id] = null;
        }
        try {
          const wa = await api<{ wa: WaStatus }>(`/api/v1/devices/${d.id}/wa/status`);
          nextWa[d.id] = wa.wa;
        } catch {
          nextWa[d.id] = null;
        }
      }
      setStatuses(next);
      setWaStatuses(nextWa);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    loadActivity();
    loadUser();
  }, []);

  async function act(id: string, action: 'start' | 'stop' | 'restart') {
    setBusy({ id, action });
    setError(null);
    try {
      await api(`/api/v1/devices/${id}/${action}`, { method: 'POST' });
      await load();
      await loadActivity();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function handleDelete(d: Device) {
    const ok = window.confirm(`Hapus device "${d.name}"?`);
    if (!ok) return;
    setBusyId(d.id);
    try {
      await api(`/api/v1/devices/${d.id}`, { method: 'DELETE' });
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  function openCreate() {
    setEditing(null);
    setShowForm(true);
  }
  function openEdit(d: Device) {
    setEditing(d);
    setShowForm(true);
  }

  async function copyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
    } catch {
      setError('Gagal copy device ID');
    }
  }

  const all = data?.items || [];
  const isOnline = (d: Device) => statuses[d.id]?.status === 'online';
  const procKey = (d: Device) => {
    const s = statuses[d.id]?.status;
    if (!s) return 'stopped';
    if (s === 'online') return 'running';
    if (s === 'stopped') return 'stopped';
    return 'error';
  };

  const stats = {
    total: all.length,
    running: all.filter(isOnline).length,
    stopped: all.filter((d) => !isOnline(d)).length
  };
  const cpuValues = all.map((d) => (isOnline(d) ? statuses[d.id]?.cpu || 0 : 0));
  const ramBytes = all.reduce((sum, d) => sum + (isOnline(d) ? statuses[d.id]?.ram || 0 : 0), 0);
  const cpuAvg = cpuValues.length ? cpuValues.reduce((a, b) => a + b, 0) / cpuValues.length : 0;

  const visibleActivities = activities
    .filter((a) => {
      if (viewTab === 'all') return true;
      if (!a.device_id) return false;
      const device = all.find((d) => d.id === a.device_id);
      if (!device) return false;
      if (viewTab === 'mine') return device.owner_user_id === user?.id;
      return device.shared_with_user_id === user?.id;
    })
    .slice(0, 5);

  const filtered = all.filter((d) => {
    if (viewTab === 'mine' && d.owner_user_id !== user?.id) return false;
    if (viewTab === 'shared' && d.shared_with_user_id !== user?.id) return false;
    if (statusFilter !== 'all' && procKey(d) !== statusFilter) return false;
    if (search) {
      const hay = `${d.id} ${d.name} ${d.number} ${d.port} ${d.pm_name}`.toLowerCase();
      if (!hay.includes(search.toLowerCase())) return false;
    }
    return true;
  });

  return (
    <div className="min-h-screen">
      <header className="px-4 py-4 sm:px-6 lg:px-8 sm:py-5 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
        <div>
          <p className="text-sm text-muted">Selamat datang kembali 👋</p>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-ink mt-1">Device Dashboard</h1>
          <p className="text-sm text-muted mt-1">
            Kelola node WhatsApp, status proses, dan sharing akses user.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="hidden md:flex items-center gap-2 bg-white border border-orange-100 rounded-2xl px-4 py-3 shadow-card min-w-[280px]">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="w-5 h-5 text-orange-300"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              type="text"
              placeholder="Cari device, nomor, port..."
              className="w-full outline-none text-sm bg-transparent placeholder:text-orange-200"
            />
          </div>
          <button
            onClick={openCreate}
            className="inline-flex items-center gap-2 bg-brand-500 hover:bg-brand-600 text-white font-semibold px-5 py-3 rounded-2xl shadow-soft transition"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 5v14M5 12h14" />
            </svg>
            Add Device
          </button>
        </div>
      </header>

      <div className="px-4 pb-8 sm:px-6 lg:px-8 sm:pb-10 space-y-4 sm:space-y-6">
        {/* Stats */}
        <section className="grid grid-cols-2 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
          <div className="bg-white rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 border border-orange-100 shadow-card">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs sm:text-sm text-muted font-medium">Total Device</p>
                <p className="text-2xl sm:text-3xl font-extrabold mt-1.5 sm:mt-2">{stats.total}</p>
                <p className="text-[11px] sm:text-xs text-muted mt-1.5 sm:mt-2 font-medium">Device yang bisa diakses</p>
              </div>
              <div className="w-10 h-10 sm:w-12 sm:h-12 shrink-0 rounded-2xl bg-brand-50 text-brand-600 grid place-items-center">
                <svg xmlns="http://www.w3.org/2000/svg" className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="2" y="3" width="20" height="14" rx="2" />
                  <path d="M8 21h8" />
                </svg>
              </div>
            </div>
          </div>
          <div className="bg-white rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 border border-orange-100 shadow-card">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs sm:text-sm text-muted font-medium">Running</p>
                <p className="text-2xl sm:text-3xl font-extrabold mt-1.5 sm:mt-2 text-emerald-600">{stats.running}</p>
                <p className="text-[11px] sm:text-xs text-muted mt-1.5 sm:mt-2">Proses aktif di PM2</p>
              </div>
              <div className="w-10 h-10 sm:w-12 sm:h-12 shrink-0 rounded-2xl bg-emerald-50 text-emerald-600 grid place-items-center">
                <svg xmlns="http://www.w3.org/2000/svg" className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
                </svg>
              </div>
            </div>
          </div>
          <div className="bg-white rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 border border-orange-100 shadow-card">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs sm:text-sm text-muted font-medium">Stopped / Error</p>
                <p className="text-2xl sm:text-3xl font-extrabold mt-1.5 sm:mt-2 text-brand-600">{stats.stopped}</p>
                <p className="text-[11px] sm:text-xs text-muted mt-1.5 sm:mt-2">Perlu dicek</p>
              </div>
              <div className="w-10 h-10 sm:w-12 sm:h-12 shrink-0 rounded-2xl bg-amber-50 text-amber-600 grid place-items-center">
                <svg xmlns="http://www.w3.org/2000/svg" className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
                  <path d="M12 9v4M12 17h.01" />
                </svg>
              </div>
            </div>
          </div>
          <div className="bg-white rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 border border-orange-100 shadow-card">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs sm:text-sm text-muted font-medium">Total Resource</p>
                <p className="text-2xl sm:text-3xl font-extrabold mt-1.5 sm:mt-2">{cpuAvg.toFixed(0)}%</p>
                <p className="text-xs text-muted mt-2">
                  CPU avg • {(ramBytes / 1024 / 1024 / 1024).toFixed(2)} GB RAM
                </p>
              </div>
              <div className="w-10 h-10 sm:w-12 sm:h-12 shrink-0 rounded-2xl bg-orange-50 text-brand-600 grid place-items-center">
                <svg xmlns="http://www.w3.org/2000/svg" className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M22 12A10 10 0 1 1 12 2" />
                  <path d="M22 2 12 12M16 2h6v6" />
                </svg>
              </div>
            </div>
          </div>
        </section>

        {/* Main card */}
        <section className="bg-white rounded-[28px] border border-orange-100 shadow-card overflow-hidden">
          <div className="px-6 py-5 border-b border-orange-100 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-center gap-2 bg-brand-50/70 p-1.5 rounded-2xl w-fit">
              {([
                ['all', 'Semua'],
                ['mine', 'Milik saya'],
                ['shared', 'Dibagikan ke saya']
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setViewTab(key)}
                  className={`px-4 py-2.5 rounded-xl text-sm font-semibold transition ${
                    viewTab === key ? 'bg-brand-500 text-white shadow-soft' : 'text-muted hover:bg-brand-50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2 text-sm text-muted">
                <span className="w-2 h-2 rounded-full bg-emerald-500" /> PM2 terhubung
              </div>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as any)}
                className="bg-brand-50/60 border border-orange-100 text-sm rounded-xl px-3 py-2.5 outline-none focus:ring-2 focus:ring-brand-200"
              >
                <option value="all">Semua status</option>
                <option value="running">Running</option>
                <option value="stopped">Stopped</option>
                <option value="error">Error</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[1400px]">
              <thead>
                <tr className="text-left text-xs font-bold tracking-wider text-muted uppercase bg-[#FFFBF8]">
                  <th className="px-6 py-4">Device</th>
                  <th className="px-4 py-4">Device ID</th>
                  <th className="px-4 py-4">Nomor WA</th>
                  <th className="px-4 py-4">Port</th>
                  <th className="px-4 py-4">Proses</th>
                  <th className="px-4 py-4">Koneksi WA</th>
                  <th className="px-4 py-4">Resource</th>
                  <th className="px-4 py-4">Akses</th>
                  <th className="px-4 py-4">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-orange-50">
                {loading && (
                  <tr>
                    <td colSpan={9} className="px-6 py-14 text-center text-muted">
                      Memuat...
                    </td>
                  </tr>
                )}

                {!loading && filtered.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-6 py-14 text-center">
                      <div className="text-muted">
                        <p className="font-semibold text-ink">Tidak ada device</p>
                        <p className="text-sm mt-1">Coba ubah filter atau tambahkan device baru.</p>
                      </div>
                    </td>
                  </tr>
                )}

                {!loading &&
                  filtered.map((d) => {
                    const status = statuses[d.id];
                    const wa = waStatuses[d.id];
                    const isOwner = d.owner_user_id === user?.id;
                    const isShared = d.shared_with_user_id === user?.id;
                    const online = status?.status === 'online';
                    const proc = PROC_LABEL[status?.status || ''] || {
                      label: status?.status || 'Unknown',
                      className: 'bg-slate-100 text-slate-600',
                      dot: 'bg-slate-400'
                    };
                    const waTone = WA_LABEL[wa?.status || 'disconnected'] || WA_LABEL.disconnected;
                    const cpu = online ? status?.cpu || 0 : 0;
                    const ramMB = online ? (status?.ram || 0) / 1024 / 1024 : 0;
                    return (
                      <tr key={d.id} className="hover:bg-brand-50/30 transition">
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-brand-100 to-orange-50 text-brand-700 grid place-items-center font-bold text-sm border border-orange-100">
                              {d.name.slice(0, 2).toUpperCase()}
                            </div>
                            <div>
                              <div className="flex items-center gap-2">
                                <p className="font-semibold text-sm text-ink">{d.name}</p>
                                {isOwner ? (
                                  <span className="px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 text-[10px] font-bold">
                                    OWNER
                                  </span>
                                ) : isShared ? (
                                  <span className="px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 text-[10px] font-bold">
                                    SHARED
                                  </span>
                                ) : null}
                              </div>
                              <p className="text-xs text-muted mt-0.5">
                                {d.pm_name} • PID {status?.pid ? `#${status.pid}` : '-'}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <div className="flex items-center gap-1.5">
                            <code className="text-xs font-mono text-ink/80 bg-orange-50/70 px-2 py-1 rounded-lg">
                              {d.id}
                            </code>
                            <button
                              onClick={() => copyId(d.id)}
                              title="Copy device ID"
                              className="text-[11px] text-muted hover:text-brand-600 px-1.5 py-1 rounded-md hover:bg-brand-50"
                            >
                              {copiedId === d.id ? '✓' : 'Copy'}
                            </button>
                          </div>
                        </td>
                        <td className="px-4 py-4 text-sm text-ink/80">{d.number}</td>
                        <td className="px-4 py-4">
                          <span className="text-sm font-mono text-ink/80 bg-orange-50/70 px-2 py-1 rounded-lg">
                            :{d.port}
                          </span>
                        </td>
                        <td className="px-4 py-4">
                          <Badge tone={proc} label={proc.label} />
                          <p className="text-[11px] text-muted mt-1.5">Uptime: {fmtUptime(status?.uptime ?? null)}</p>
                        </td>
                        <td className="px-4 py-4">
                          <Badge tone={waTone} label={waTone.label} />
                          {wa?.status !== 'connected' && (
                            <div className="mt-1.5">
                              <button
                                onClick={() => setWaDevice(d)}
                                className="px-3 py-1.5 rounded-lg bg-orange-50 text-brand-700 text-xs font-semibold hover:bg-brand-100"
                              >
                                Hubungkan
                              </button>
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-4">
                          <div className="text-xs text-muted space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="w-10">CPU</span>
                              <div className="w-20 h-1.5 bg-orange-100 rounded-full overflow-hidden">
                                <div className="h-full bg-brand-400 rounded-full" style={{ width: `${Math.min(cpu * 10, 100)}%` }} />
                              </div>
                              <span className="text-ink/70 font-medium">{online ? `${cpu.toFixed(1)}%` : '-'}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="w-10">RAM</span>
                              <div className="w-20 h-1.5 bg-orange-100 rounded-full overflow-hidden">
                                <div className="h-full bg-amber-400 rounded-full" style={{ width: `${Math.min(ramMB / 3, 100)}%` }} />
                              </div>
                              <span className="text-ink/70 font-medium">{online ? `${ramMB.toFixed(0)} MB` : '-'}</span>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <div className="flex items-center gap-2">
                            <div className="flex -space-x-2">
                              <span className="w-7 h-7 rounded-full bg-brand-100 text-brand-700 grid place-items-center text-[11px] font-bold border-2 border-white">
                                {(d.owner_user_id || '?').slice(-2).toUpperCase()}
                              </span>
                              {d.shared_with_user_id && (
                                <span className="w-7 h-7 rounded-full bg-sky-100 text-sky-700 grid place-items-center text-[11px] font-bold border-2 border-white">
                                  {d.shared_with_user_id.slice(-2).toUpperCase()}
                                </span>
                              )}
                            </div>
                            <span className={`text-xs ${d.shared_with_user_id ? 'text-muted' : 'text-brand-600 font-medium'}`}>
                              {d.shared_with_user_id ? '2/2' : '1/2 • bisa dishare'}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <div className="flex flex-wrap gap-1.5 max-w-[300px]">
                            <button
                              onClick={() => act(d.id, 'start')}
                              disabled={busy?.id === d.id || online}
                              className="px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-semibold hover:bg-emerald-100 disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              {busy?.id === d.id && busy.action === 'start' ? '...' : 'Start'}
                            </button>
                            <button
                              onClick={() => act(d.id, 'stop')}
                              disabled={busy?.id === d.id || !online}
                              className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-600 text-xs font-semibold hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              {busy?.id === d.id && busy.action === 'stop' ? '...' : 'Stop'}
                            </button>
                            <button
                              onClick={() => act(d.id, 'restart')}
                              disabled={busy?.id === d.id}
                              className="px-3 py-1.5 rounded-lg bg-amber-50 text-amber-700 text-xs font-semibold hover:bg-amber-100 disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              {busy?.id === d.id && busy.action === 'restart' ? '...' : 'Restart'}
                            </button>
                            <button
                              onClick={() => setDetailDevice(d)}
                              className="px-3 py-1.5 rounded-lg bg-orange-50 text-brand-700 text-xs font-semibold hover:bg-brand-100"
                            >
                              Log
                            </button>
                            <button
                              onClick={() => setWaDevice(d)}
                              className="px-3 py-1.5 rounded-lg bg-sky-50 text-sky-700 text-xs font-semibold hover:bg-sky-100"
                            >
                              WA
                            </button>
                            {isOwner || user?.role === 'admin' ? (
                              <>
                                <button
                                  onClick={() => setShareDevice(d)}
                                  className="px-3 py-1.5 rounded-lg bg-sky-50 text-sky-700 text-xs font-semibold hover:bg-sky-100"
                                >
                                  Share
                                </button>
                                <button
                                  onClick={() => openEdit(d)}
                                  className="px-3 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-semibold hover:bg-indigo-100"
                                >
                                  Edit
                                </button>
                                <button
                                  onClick={() => handleDelete(d)}
                                  disabled={busyId === d.id}
                                  className="px-3 py-1.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-semibold hover:bg-rose-100 disabled:opacity-50"
                                >
                                  Hapus
                                </button>
                              </>
                            ) : (
                              <span className="ml-1 text-[11px] text-muted italic self-center">shared access</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>

          <div className="px-6 py-4 border-t border-orange-100 flex items-center justify-between text-sm text-muted bg-[#FFFCFA]">
            <p>Menampilkan {filtered.length} device (dari {all.length} device yang bisa diakses)</p>
            <p className="text-xs">Status proses & resource dari PM2</p>
          </div>
        </section>

        {/* Bottom grid */}
        <section className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="xl:col-span-2 bg-white rounded-[28px] border border-orange-100 shadow-card p-6">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="font-bold text-lg">Log Aktivitas Terbaru</h3>
                <p className="text-sm text-muted">
                  {viewTab === 'mine'
                    ? 'Aksi pada device milik Anda'
                    : viewTab === 'shared'
                      ? 'Aksi pada device yang dibagikan ke Anda'
                      : 'Ringkasan aksi controller & proses pada device yang bisa Anda akses'}
                </p>
              </div>
              <span className="text-xs font-semibold text-brand-700 bg-brand-50 px-3 py-1.5 rounded-full">
                Live preview
              </span>
            </div>
            <div className="space-y-3">
              {visibleActivities.length === 0 && <p className="text-sm text-muted">Belum ada aktivitas.</p>}
              {visibleActivities.map((a) => (
                <div key={a.id} className="flex gap-3">
                  <span
                    className={`w-2 h-2 rounded-full mt-2 ${
                      a.level === 'ERROR' ? 'bg-rose-500' : a.level === 'WARN' ? 'bg-amber-500' : 'bg-brand-500'
                    }`}
                  />
                  <div className="min-w-0">
                    <p className="text-sm text-ink/85">{a.message}</p>
                    <p className="text-xs text-muted">
                      {fmtDateTime(a.created_at)}
                      {a.deviceName ? ` · ${a.deviceName}` : ''}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-[28px] border border-orange-100 shadow-card p-6">
            <h3 className="font-bold text-lg">Aturan Sharing</h3>
            <p className="text-sm text-muted mt-1 mb-5">Sesuai kebutuhan akses device.</p>
            <div className="space-y-3">
              <div className="flex gap-3 p-3 rounded-2xl bg-brand-50/60">
                <div className="w-9 h-9 rounded-xl bg-white text-brand-600 grid place-items-center font-bold shadow-sm">1</div>
                <p className="text-sm text-ink/80">
                  1 user bisa memiliki <span className="font-semibold text-ink">lebih dari 1 device</span>.
                </p>
              </div>
              <div className="flex gap-3 p-3 rounded-2xl bg-brand-50/60">
                <div className="w-9 h-9 rounded-xl bg-white text-brand-600 grid place-items-center font-bold shadow-sm">2</div>
                <p className="text-sm text-ink/80">
                  1 device bisa diakses maksimal <span className="font-semibold text-ink">2 user</span> (owner + 1 user shared).
                </p>
              </div>
              <div className="flex gap-3 p-3 rounded-2xl bg-brand-50/60">
                <div className="w-9 h-9 rounded-xl bg-white text-brand-600 grid place-items-center font-bold shadow-sm">3</div>
                <p className="text-sm text-ink/80">
                  Owner: kontrol penuh. User shared:{' '}
                  <span className="font-semibold text-ink">monitor & kontrol dasar</span> (tanpa hapus/share).
                </p>
              </div>
            </div>
            <div className="mt-5 p-4 rounded-2xl border border-dashed border-orange-200 bg-[#FFFBF8]">
              <p className="text-xs font-semibold text-brand-700 mb-1">Catatan implementasi</p>
              <p className="text-xs text-muted leading-relaxed">
                Auth, izin akses, dan eksekusi PM2 tetap divalidasi di backend.
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* Modals */}
      <DeviceFormModal
        open={showForm}
        mode={editing ? 'edit' : 'create'}
        deviceId={editing?.id || null}
        initial={
          editing
            ? {
                name: editing.name,
                number: editing.number,
                token: editing.token || '',
                port: editing.port,
                autoStart: Boolean(editing.auto_start),
                webhook1: editing.webhook1 || '',
                wbtoken1: editing.wbtoken1 || '',
                webhook2: editing.webhook2 || '',
                wbtoken2: editing.wbtoken2 || ''
              }
            : undefined
        }
        onClose={() => setShowForm(false)}
        onSaved={load}
      />

      <WaModal
        open={Boolean(waDevice)}
        deviceId={waDevice?.id || null}
        deviceName={waDevice?.name || null}
        deviceNumber={waDevice?.number || null}
        onClose={() => {
          setWaDevice(null);
          load();
        }}
      />

      <ShareModal
        open={Boolean(shareDevice)}
        deviceId={shareDevice?.id || null}
        deviceName={shareDevice?.name || null}
        ownerId={shareDevice?.owner_user_id || null}
        currentSharedUserId={shareDevice?.shared_with_user_id || null}
        onClose={() => setShareDevice(null)}
        onSaved={load}
      />

      <DeviceDetailModal
        open={Boolean(detailDevice)}
        deviceId={detailDevice?.id || null}
        deviceName={detailDevice?.name || null}
        port={detailDevice?.port || null}
        number={detailDevice?.number || null}
        onClose={() => setDetailDevice(null)}
      />
    </div>
  );
}
