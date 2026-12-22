import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/time';

type Device = { id: string; name: string; number: string };

type Rule = {
  id: string;
  device_id: string;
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

const EMPTY_FORM = { keyword: '', reply: '', matchMode: 'contains' };

export default function AutoReply() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [rules, setRules] = useState<Rule[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    api<{ items: Device[] }>('/api/v1/devices?page=1&limit=100')
      .then((res) => {
        const items = res.items || [];
        setDevices(items);
        setDeviceId((prev) => prev || items[0]?.id || '');
      })
      .catch((err) => setError(err.message));
  }, []);

  const loadRules = useCallback(async (id: string) => {
    if (!id) return;
    setLoading(true);
    try {
      const data = await api<{ items: Rule[] }>(`/api/v1/devices/${id}/auto-reply`);
      setRules(data.items || []);
      setError(null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRules(deviceId);
  }, [deviceId, loadRules]);

  async function saveRule(e: React.FormEvent) {
    e.preventDefault();
    if (!deviceId || saving) return;
    setSaving(true);
    setError(null);
    try {
      if (editingId) {
        await api(`/api/v1/devices/${deviceId}/auto-reply/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(form),
        });
        setNotice('Aturan diperbarui.');
      } else {
        await api(`/api/v1/devices/${deviceId}/auto-reply`, {
          method: 'POST',
          body: JSON.stringify(form),
        });
        setNotice('Aturan ditambahkan. Pesan masuk yang cocok akan dibalas otomatis.');
      }
      setForm(EMPTY_FORM);
      setEditingId(null);
      await loadRules(deviceId);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function toggleRule(rule: Rule) {
    if (!deviceId) return;
    try {
      await api(`/api/v1/devices/${deviceId}/auto-reply/${rule.id}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled: !rule.enabled }),
      });
      await loadRules(deviceId);
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function removeRule(rule: Rule) {
    if (!deviceId || !confirm(`Hapus aturan "${rule.keyword}"?`)) return;
    try {
      await api(`/api/v1/devices/${deviceId}/auto-reply/${rule.id}`, { method: 'DELETE' });
      if (editingId === rule.id) {
        setEditingId(null);
        setForm(EMPTY_FORM);
      }
      await loadRules(deviceId);
    } catch (err: any) {
      setError(err.message);
    }
  }

  function startEdit(rule: Rule) {
    setEditingId(rule.id);
    setForm({ keyword: rule.keyword, reply: rule.reply, matchMode: rule.match_mode });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-5">
      <header>
        <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-3">
          <div>
            <p className="text-sm text-muted">Balasan otomatis pesan masuk berdasarkan keyword</p>
            <h1 className="text-2xl sm:text-3xl font-extrabold mt-1">Auto-Reply</h1>
          </div>
          <div className="flex rounded-xl border border-orange-100 overflow-hidden text-sm font-semibold w-fit">
            <Link to="/app/blast" className="px-4 py-2.5 bg-white text-muted hover:bg-brand-50 hover:text-brand-700">
              Blast
            </Link>
            <span className="px-4 py-2.5 bg-brand-500 text-white">Auto-Reply</span>
          </div>
        </div>
        <p className="text-sm text-muted mt-2 max-w-2xl">
          Pesan masuk personal yang cocok dengan aturan akan langsung dibalas otomatis lewat antrean
          pesan (dengan retry). Grup & broadcast diabaikan, dan maksimal satu balasan per pengirim
          dalam 5 menit agar tidak terjadi loop.
        </p>
      </header>

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>
      )}
      {notice && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{notice}</div>
      )}

      <div className="bg-white rounded-3xl border border-orange-100 shadow-card p-5 space-y-4">
        <label className="block">
          <span className="text-sm font-semibold">Device</span>
          <select
            value={deviceId}
            onChange={(e) => {
              setDeviceId(e.target.value);
              setEditingId(null);
              setForm(EMPTY_FORM);
            }}
            className="mt-2 w-full max-w-sm rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
          >
            {devices.length === 0 && <option value="">Belum ada device</option>}
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} {d.number ? `(${d.number})` : ''}
              </option>
            ))}
          </select>
        </label>

        <form onSubmit={saveRule} className="rounded-2xl border border-orange-100 bg-brand-50/50 p-4 space-y-3">
          <p className="text-sm font-semibold">{editingId ? 'Ubah aturan' : 'Tambah aturan baru'}</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              value={form.keyword}
              onChange={(e) => setForm({ ...form, keyword: e.target.value })}
              placeholder="Keyword, mis. harga"
              className="px-3 py-2.5 rounded-xl border border-orange-100 text-sm outline-none focus:ring-2 focus:ring-brand-200"
              required
            />
            <select
              value={form.matchMode}
              onChange={(e) => setForm({ ...form, matchMode: e.target.value })}
              className="px-3 py-2.5 rounded-xl border border-orange-100 text-sm bg-white outline-none focus:ring-2 focus:ring-brand-200"
            >
              <option value="contains">Mengandung keyword</option>
              <option value="exact">Persis sama</option>
              <option value="regex">Regex</option>
            </select>
            <input
              value={form.reply}
              onChange={(e) => setForm({ ...form, reply: e.target.value })}
              placeholder="Balasan otomatis"
              className="px-3 py-2.5 rounded-xl border border-orange-100 text-sm outline-none focus:ring-2 focus:ring-brand-200 sm:col-span-3"
              required
            />
          </div>
          <div className="flex gap-2 justify-end">
            {editingId && (
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setForm(EMPTY_FORM);
                }}
                className="px-4 py-2 rounded-xl border border-orange-100 text-sm hover:bg-white"
              >
                Batal
              </button>
            )}
            <button
              type="submit"
              disabled={saving || !deviceId}
              className="px-5 py-2 rounded-xl bg-brand-500 text-white text-sm font-semibold shadow-soft hover:bg-brand-600 disabled:opacity-50"
            >
              {saving ? 'Menyimpan…' : editingId ? 'Simpan perubahan' : 'Tambah aturan'}
            </button>
          </div>
        </form>

        <div className="space-y-2">
          {loading ? (
            <p className="text-sm text-muted">Memuat aturan…</p>
          ) : !deviceId ? (
            <p className="text-sm text-muted">Pilih device terlebih dahulu.</p>
          ) : rules.length === 0 ? (
            <p className="text-sm text-muted">
              Belum ada aturan untuk device ini. Tambahkan aturan pertama di form atas.
            </p>
          ) : (
            rules.map((r) => (
              <div
                key={r.id}
                className="rounded-2xl border border-orange-100 p-4 flex flex-col sm:flex-row sm:items-center gap-3"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold flex flex-wrap items-center gap-2">
                    <span className="font-mono break-all">{r.keyword}</span>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-brand-50 text-brand-700">
                      {MATCH_LABEL[r.match_mode] || r.match_mode}
                    </span>
                    <span
                      className={`text-xs px-2 py-0.5 rounded-full ${
                        r.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {r.enabled ? 'aktif' : 'nonaktif'}
                    </span>
                  </p>
                  <p className="text-sm text-muted mt-1 whitespace-pre-wrap break-words">{r.reply}</p>
                  <p className="text-xs text-muted mt-1">
                    Dipakai {r.hit_count}×{r.last_hit_at ? ` · terakhir ${fmtDateTime(r.last_hit_at)}` : ''}
                  </p>
                </div>
                <div className="flex gap-1.5 shrink-0">
                  <button
                    onClick={() => toggleRule(r)}
                    className="px-3 py-1.5 rounded-xl border border-orange-100 text-xs font-semibold hover:bg-brand-50"
                  >
                    {r.enabled ? 'Nonaktifkan' : 'Aktifkan'}
                  </button>
                  <button
                    onClick={() => startEdit(r)}
                    className="px-3 py-1.5 rounded-xl border border-orange-100 text-xs font-semibold hover:bg-brand-50"
                  >
                    Ubah
                  </button>
                  <button
                    onClick={() => removeRule(r)}
                    className="px-3 py-1.5 rounded-xl border border-rose-200 text-rose-600 text-xs font-semibold hover:bg-rose-50"
                  >
                    Hapus
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
