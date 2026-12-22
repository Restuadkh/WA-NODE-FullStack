import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/time';

type Log = {
  id: string;
  level: string;
  source: string;
  category: string;
  message: string;
  detail: string | null;
  created_at: string;
};

type AutoReplyRule = {
  id: string;
  keyword: string;
  reply: string;
  match_mode: string;
  enabled: number;
  hit_count: number;
  last_hit_at: string | null;
};

const MATCH_LABEL: Record<string, string> = {
  contains: 'Mengandung',
  exact: 'Persis sama',
  regex: 'Regex',
};

type ProcessStatus = {
  status: string;
  pid: number | null;
  pmId: number | null;
  cpu: number;
  ram: number;
  uptime: number | null;
};

type Props = {
  open: boolean;
  deviceId?: string | null;
  deviceName?: string | null;
  port?: number | null;
  number?: string | null;
  onClose: () => void;
};

export default function DeviceDetailModal({ open, deviceId, deviceName, port, number, onClose }: Props) {
  const [status, setStatus] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'overview' | 'autoreply'>('overview');
  const [rules, setRules] = useState<AutoReplyRule[]>([]);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [form, setForm] = useState({ keyword: '', reply: '', matchMode: 'contains' });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function loadRules() {
    if (!deviceId) return;
    setRulesLoading(true);
    try {
      const data = await api<{ items: AutoReplyRule[] }>(`/api/v1/devices/${deviceId}/auto-reply`);
      setRules(data.items || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setRulesLoading(false);
    }
  }

  async function saveRule(e: React.FormEvent) {
    e.preventDefault();
    if (!deviceId || saving) return;
    setSaving(true);
    try {
      if (editingId) {
        await api(`/api/v1/devices/${deviceId}/auto-reply/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify({ keyword: form.keyword, reply: form.reply, matchMode: form.matchMode }),
        });
      } else {
        await api(`/api/v1/devices/${deviceId}/auto-reply`, {
          method: 'POST',
          body: JSON.stringify({ keyword: form.keyword, reply: form.reply, matchMode: form.matchMode }),
        });
      }
      setForm({ keyword: '', reply: '', matchMode: 'contains' });
      setEditingId(null);
      await loadRules();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function toggleRule(rule: AutoReplyRule) {
    if (!deviceId) return;
    try {
      await api(`/api/v1/devices/${deviceId}/auto-reply/${rule.id}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled: !rule.enabled }),
      });
      await loadRules();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function deleteRule(ruleId: string) {
    if (!deviceId || !confirm('Hapus aturan auto-reply ini?')) return;
    try {
      await api(`/api/v1/devices/${deviceId}/auto-reply/${ruleId}`, { method: 'DELETE' });
      await loadRules();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function load() {
    if (!deviceId) return;
    setLoading(true);
    setError(null);
    try {
      const [proc, logs] = await Promise.all([
        api<{ status: any }>(`/api/v1/devices/${deviceId}/process`),
        api<{ items: any[] }>(`/api/v1/logs?deviceId=${deviceId}&page=1&limit=20`)
      ]);
      setStatus({
        process: proc.status,
        logs: logs.items
      });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open && deviceId) {
      load();
      if (tab === 'autoreply') loadRules();
    }
  }, [open, deviceId, tab]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-black/30 backdrop-blur-[2px]">
      <div className="w-full max-h-[92dvh] max-w-4xl bg-white rounded-3xl border border-orange-100 shadow-2xl overflow-hidden flex flex-col">
        <div className="px-4 sm:px-6 py-4 border-b border-orange-100 bg-[#FFFCFA] flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-lg sm:text-xl font-extrabold">Detail Device</h2>
            <p className="text-sm text-muted mt-0.5">{deviceName || 'Device'}</p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-xl border border-orange-100 overflow-hidden text-sm">
              <button
                onClick={() => setTab('overview')}
                className={`px-3 py-1.5 ${tab === 'overview' ? 'bg-brand-500 text-white' : 'hover:bg-brand-50'}`}
              >
                Status
              </button>
              <button
                onClick={() => setTab('autoreply')}
                className={`px-3 py-1.5 ${tab === 'autoreply' ? 'bg-brand-500 text-white' : 'hover:bg-brand-50'}`}
              >
                Auto-Reply
              </button>
            </div>
            <button onClick={onClose} className="px-3 py-1.5 rounded-xl border border-orange-100 hover:bg-brand-50 text-sm">
              Tutup
            </button>
          </div>
        </div>

        {tab === 'overview' ? (
        <div className="p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5 overflow-y-auto">
          <div className="space-y-3">
            <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
              <p className="text-xs text-muted">Status</p>
              <p className="font-bold mt-1">{status?.process?.status || '-'}</p>
            </div>
            <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
              <p className="text-xs text-muted">PID</p>
              <p className="font-semibold mt-1">{status?.process?.pid || '-'}</p>
            </div>
            <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
              <p className="text-xs text-muted">Device ID</p>
              <p className="font-mono text-xs font-semibold mt-1 break-all">{deviceId || '-'}</p>
            </div>
            <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
              <p className="text-xs text-muted">Port / Nomor</p>
              <p className="font-semibold mt-1">{port} / {number}</p>
            </div>
            <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
              <p className="text-xs text-muted">CPU / RAM</p>
              <p className="font-semibold mt-1">
                {status?.process?.cpu ?? '-'}% / {status?.process?.ram ? `${(status.process.ram / 1024 / 1024).toFixed(1)} MB` : '-'}
              </p>
            </div>
          </div>

          <div className="lg:col-span-2">
            <p className="text-sm font-semibold mb-2">Log terbaru</p>
            <div className="rounded-2xl border border-orange-100 bg-[#1f1a17] text-[#FBE9DD] p-4 h-72 overflow-auto text-xs">
              {status?.logs?.length ? (
                status.logs.map((l: any) => (
                  <div key={l.id} className="mb-2">
                    <div className="font-mono text-[11px] text-[#F3D7C3]">
                      [{fmtDateTime(l.created_at)}] [{l.level}] {l.message}
                    </div>
                    {l.detail && (
                      <pre className="text-[10px] text-[#F3D7C3] opacity-80">{l.detail}</pre>
                    )}
                  </div>
                ))
              ) : (
                <p className="text-muted">Belum ada log.</p>
              )}
            </div>
          </div>
        </div>
        ) : (
        <div className="p-4 sm:p-6 space-y-4 overflow-y-auto">
          <form onSubmit={saveRule} className="rounded-2xl border border-orange-100 bg-brand-50/50 p-4 space-y-3">
            <p className="text-sm font-semibold">
              {editingId ? 'Ubah Aturan' : 'Tambah Aturan Auto-Reply'}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                value={form.keyword}
                onChange={(e) => setForm({ ...form, keyword: e.target.value })}
                placeholder="Keyword, mis. harga"
                className="px-3 py-2 rounded-xl border border-orange-100 text-sm"
                required
              />
              <select
                value={form.matchMode}
                onChange={(e) => setForm({ ...form, matchMode: e.target.value })}
                className="px-3 py-2 rounded-xl border border-orange-100 text-sm bg-white"
              >
                <option value="contains">Mengandung keyword</option>
                <option value="exact">Persis sama</option>
                <option value="regex">Regex</option>
              </select>
              <input
                value={form.reply}
                onChange={(e) => setForm({ ...form, reply: e.target.value })}
                placeholder="Balasan otomatis"
                className="px-3 py-2 rounded-xl border border-orange-100 text-sm sm:col-span-3"
                required
              />
            </div>
            <div className="flex gap-2 justify-end">
              {editingId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(null);
                    setForm({ keyword: '', reply: '', matchMode: 'contains' });
                  }}
                  className="px-4 py-2 rounded-xl border border-orange-100 text-sm hover:bg-white"
                >
                  Batal
                </button>
              )}
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm font-semibold disabled:opacity-50"
              >
                {saving ? 'Menyimpan…' : editingId ? 'Simpan' : 'Tambah'}
              </button>
            </div>
          </form>

          <div className="space-y-2">
            {rulesLoading ? (
              <p className="text-sm text-muted">Memuat…</p>
            ) : rules.length === 0 ? (
              <p className="text-sm text-muted">Belum ada aturan. Pesan masuk yang cocok akan dibalas otomatis.</p>
            ) : (
              rules.map((r) => (
                <div key={r.id} className="rounded-2xl border border-orange-100 p-3 flex flex-wrap items-center gap-3">
                  <div className="flex-1 min-w-[200px]">
                    <p className="text-sm font-semibold">
                      <span className="font-mono">{r.keyword}</span>
                      <span className="ml-2 text-xs px-2 py-0.5 rounded-full bg-brand-50 text-brand-700">
                        {MATCH_LABEL[r.match_mode] || r.match_mode}
                      </span>
                      {!r.enabled && (
                        <span className="ml-1 text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">nonaktif</span>
                      )}
                    </p>
                    <p className="text-sm text-muted mt-0.5 whitespace-pre-wrap break-words">{r.reply}</p>
                    <p className="text-xs text-muted mt-1">
                      Dipakai {r.hit_count}×{r.last_hit_at ? ` · terakhir ${fmtDateTime(r.last_hit_at)}` : ''}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => toggleRule(r)}
                      className="px-3 py-1.5 rounded-xl border border-orange-100 text-xs hover:bg-brand-50"
                    >
                      {r.enabled ? 'Nonaktifkan' : 'Aktifkan'}
                    </button>
                    <button
                      onClick={() => {
                        setEditingId(r.id);
                        setForm({ keyword: r.keyword, reply: r.reply, matchMode: r.match_mode });
                      }}
                      className="px-3 py-1.5 rounded-xl border border-orange-100 text-xs hover:bg-brand-50"
                    >
                      Ubah
                    </button>
                    <button
                      onClick={() => deleteRule(r.id)}
                      className="px-3 py-1.5 rounded-xl border border-rose-200 text-rose-600 text-xs hover:bg-rose-50"
                    >
                      Hapus
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
