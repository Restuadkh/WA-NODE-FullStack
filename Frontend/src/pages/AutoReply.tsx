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

type AiSettings = {
  enabled: number;
  provider: string;
  apiUrl: string;
  model: string;
  persona: string;
  context: string;
  dailyLimit: number;
  cooldownSeconds: number;
  dailyNotice: string;
  usedToday: number;
  hasApiKey: boolean;
};

type AiProviders = Record<string, { label: string; defaultModel: string; defaultUrl: string }>;

const MATCH_LABEL: Record<string, string> = {
  contains: 'Mengandung',
  exact: 'Persis sama',
  regex: 'Regex',
};

const EMPTY_FORM = { keyword: '', reply: '', matchMode: 'contains' };

const DEFAULT_PERSONA =
  'Kamu adalah asisten layanan pelanggan bisnis kecil. Jawab singkat, ramah, pakai bahasa Indonesia sehari-hari. Hanya jawab berdasarkan informasi yang diberikan. Jika tidak tahu, sarankan pengguna menunggu admin menghubungi kembali. Jangan pernah menyebut bahwa kamu adalah AI.';

function AiSettingsModal({
  open,
  deviceId,
  onClose,
  onSaved,
}: {
  open: boolean;
  deviceId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [providers, setProviders] = useState<AiProviders>({});
  const [form, setForm] = useState({
    enabled: false,
    provider: 'gemini',
    apiUrl: '',
    model: '',
    persona: '',
    context: '',
    dailyLimit: 100,
    cooldownSeconds: 300,
    dailyNotice: '',
    apiKey: '',
  });
  const [hasApiKey, setHasApiKey] = useState(false);
  const [usedToday, setUsedToday] = useState(0);
  const [dailyLimit, setDailyLimit] = useState(100);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !deviceId) return;
    setLoading(true);
    setError(null);
    setTestResult(null);
    api<{ item: AiSettings; providers: AiProviders }>(`/api/v1/devices/${deviceId}/ai-settings`)
      .then(({ item, providers }) => {
        setProviders(providers || {});
        setForm({
          enabled: Boolean(item.enabled),
          provider: item.provider || 'gemini',
          apiUrl: item.apiUrl || '',
          model: item.model || '',
          persona: item.persona || DEFAULT_PERSONA,
          context: item.context || '',
          dailyLimit: item.dailyLimit ?? 100,
          cooldownSeconds: item.cooldownSeconds ?? 300,
          dailyNotice: item.dailyNotice || '',
          apiKey: '',
        });
        setHasApiKey(Boolean(item.hasApiKey));
        setUsedToday(item.usedToday || 0);
        setDailyLimit(item.dailyLimit ?? 100);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [open, deviceId]);

  const providerInfo = providers[form.provider];

  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const payload: any = { ...form, enabled: form.enabled ? 1 : 0 };
      if (!form.apiKey) delete payload.apiKey; // kosong = biarkan key lama
      await api(`/api/v1/devices/${deviceId}/ai-settings`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function runTest() {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      // Simpan dulu (tanpa menutup modal) agar backend menguji konfigurasi terkini.
      const payload: any = { ...form, enabled: form.enabled ? 1 : 0 };
      if (!form.apiKey) delete payload.apiKey;
      await api(`/api/v1/devices/${deviceId}/ai-settings`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      const res = await api<{ reply: string }>(`/api/v1/devices/${deviceId}/ai-test`, {
        method: 'POST',
        body: JSON.stringify({ message: 'Halo, ini tes konfigurasi AI. Balas singkat saja.' }),
      });
      setTestResult({ ok: true, text: res.reply || '(balasan kosong)' });
      onSaved();
    } catch (err: any) {
      setTestResult({ ok: false, text: err.message });
    } finally {
      setTesting(false);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-black/30 backdrop-blur-[2px]">
      <div className="w-full max-h-[92dvh] max-w-2xl bg-white rounded-3xl border border-orange-100 shadow-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-4 border-b border-orange-100 bg-[#FFFCFA] flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-lg font-extrabold">AI Agent</h2>
            <p className="text-sm text-muted mt-0.5">Balasan otomatis cerdas untuk pesan di luar keyword</p>
          </div>
          <button onClick={onClose} className="px-3 py-1.5 rounded-xl border border-orange-100 hover:bg-brand-50 text-sm">
            Tutup
          </button>
        </div>

        {loading ? (
          <div className="p-6 text-sm text-muted">Memuat…</div>
        ) : (
          <div className="p-5 space-y-4 overflow-y-auto">
            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>
            )}

            <label className="flex items-center justify-between gap-3 rounded-2xl border border-orange-100 bg-brand-50/50 px-4 py-3">
              <span>
                <span className="block text-sm font-semibold">Aktifkan AI Agent</span>
                <span className="block text-xs text-muted mt-0.5">
                  Dipakai hanya jika tidak ada aturan keyword yang cocok.
                </span>
              </span>
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                className="w-5 h-5 accent-orange-500 shrink-0"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block">
                <span className="text-sm font-semibold">Provider</span>
                <select
                  value={form.provider}
                  onChange={(e) => {
                    const p = e.target.value;
                    setForm({
                      ...form,
                      provider: p,
                      model: providers[p]?.defaultModel || '',
                      apiUrl: providers[p]?.defaultUrl || '',
                    });
                  }}
                  className="mt-1.5 w-full px-3 py-2.5 rounded-xl border border-orange-100 text-sm bg-white"
                >
                  {Object.entries(providers).map(([id, p]) => (
                    <option key={id} value={id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-sm font-semibold">Model</span>
                <input
                  value={form.model}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                  placeholder={providerInfo?.defaultModel || 'mis. gemini-2.0-flash'}
                  className="mt-1.5 w-full px-3 py-2.5 rounded-xl border border-orange-100 text-sm"
                />
              </label>
            </div>

            <label className="block">
              <span className="text-sm font-semibold">
                API URL{' '}
                <span className="font-normal text-muted">
                  {form.provider === 'custom' ? '(wajib, OpenAI-compatible)' : '(opsional — default otomatis)'}
                </span>
              </span>
              <input
                value={form.apiUrl}
                onChange={(e) => setForm({ ...form, apiUrl: e.target.value })}
                placeholder={providerInfo?.defaultUrl || 'https://contoh.com/v1'}
                className="mt-1.5 w-full px-3 py-2.5 rounded-xl border border-orange-100 text-sm font-mono text-xs"
              />
            </label>

            <label className="block">
              <span className="text-sm font-semibold">
                API Key <span className="font-normal text-muted">
                  {hasApiKey ? '(tersimpan — isi ulang hanya jika ingin mengganti)' : '(wajib diisi)'}
                </span>
              </span>
              <input
                type="password"
                value={form.apiKey}
                onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
                placeholder={hasApiKey ? '•••••••• (tersimpan)' : 'Tempel API key di sini'}
                className="mt-1.5 w-full px-3 py-2.5 rounded-xl border border-orange-100 text-sm font-mono text-xs"
                required={!hasApiKey && form.enabled}
              />
            </label>

            <label className="block">
              <span className="text-sm font-semibold">
                Persona / Skill <span className="font-normal text-muted">(instruksi perilaku AI)</span>
              </span>
              <textarea
                value={form.persona}
                onChange={(e) => setForm({ ...form, persona: e.target.value })}
                rows={4}
                className="mt-1.5 w-full px-3 py-2.5 rounded-xl border border-orange-100 text-sm"
                placeholder={DEFAULT_PERSONA}
              />
            </label>

            <label className="block">
              <span className="text-sm font-semibold">
                Konteks <span className="font-normal text-muted">(info produk/harga/FAQ yang boleh disebut AI)</span>
              </span>
              <textarea
                value={form.context}
                onChange={(e) => setForm({ ...form, context: e.target.value })}
                rows={4}
                className="mt-1.5 w-full px-3 py-2.5 rounded-xl border border-orange-100 text-sm"
                placeholder={'Produk A: Rp50.000\nProduk B: Rp75.000\nJam buka: 08.00-20.00'}
              />
            </label>

            <label className="block">
              <span className="text-sm font-semibold">
                Batas harian <span className="font-normal text-muted">(maks balasan AI per hari, proteksi biaya)</span>
              </span>
              <input
                type="number"
                min={0}
                max={10000}
                value={form.dailyLimit}
                onChange={(e) => setForm({ ...form, dailyLimit: Number(e.target.value) })}
                className="mt-1.5 w-40 px-3 py-2.5 rounded-xl border border-orange-100 text-sm"
              />
              <span className="block text-xs text-muted mt-1">
                Terpakai hari ini: {usedToday} dari {dailyLimit}
              </span>
            </label>

            <label className="block">
              <span className="text-sm font-semibold">
                Jeda balasan (cooldown){' '}
                <span className="font-normal text-muted">(detik; satu pengirim hanya dibalas sekali dalam jeda ini)</span>
              </span>
              <div className="flex items-center gap-2 mt-1.5">
                <input
                  type="number"
                  min={0}
                  max={86400}
                  step={10}
                  value={form.cooldownSeconds}
                  onChange={(e) => setForm({ ...form, cooldownSeconds: Number(e.target.value) })}
                  className="w-40 px-3 py-2.5 rounded-xl border border-orange-100 text-sm"
                />
                {form.cooldownSeconds >= 60 ? (
                  <span className="text-xs text-muted whitespace-nowrap">= {Math.round(form.cooldownSeconds / 60)} menit</span>
                ) : null}
              </div>
              <span className="block text-xs text-muted mt-1">
                Berlaku untuk balasan AI dan balasan keyword. Isi 0 untuk menonaktifkan jeda. Default 300 detik (5 menit).
              </span>
            </label>

            <label className="block">
              <span className="text-sm font-semibold">
                Info hari ini{' '}
                <span className="font-normal text-muted">(opsional — promo, gangguan, atau pengumuman khusus hari ini)</span>
              </span>
              <textarea
                rows={3}
                value={form.dailyNotice}
                onChange={(e) => setForm({ ...form, dailyNotice: e.target.value })}
                className="mt-1.5 w-full px-3 py-2.5 rounded-xl border border-orange-100 text-sm"
                placeholder={'Contoh: Promo hari ini paket Max hanya Rp130.000 (normal Rp150.000)\nAtau: Sedang ada gangguan jaringan area X, teknisi sedang menangani.'}
              />
              <span className="block text-xs text-muted mt-1">
                AI hanya menyebut info ini hari ini saja — besok otomatis tidak dipakai lagi. Kosongkan saat tidak ada.
              </span>
            </label>

            {testResult && (
              <div
                className={`rounded-xl border px-4 py-3 text-sm ${
                  testResult.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-rose-200 bg-rose-50 text-rose-700'
                }`}
              >
                <p className="font-semibold mb-1">{testResult.ok ? 'Tes berhasil — balasan AI:' : 'Tes gagal:'}</p>
                <p className="whitespace-pre-wrap break-words">{testResult.text}</p>
              </div>
            )}

            <div className="flex flex-wrap gap-2 justify-end pt-1">
              <button
                type="button"
                onClick={runTest}
                disabled={testing || (!hasApiKey && !form.apiKey)}
                className="px-4 py-2.5 rounded-xl border border-orange-100 text-sm font-semibold hover:bg-brand-50 disabled:opacity-50"
                title="Simpan konfigurasi lalu kirim 1 pesan tes ke provider AI"
              >
                {testing ? 'Menguji…' : 'Tes Konfigurasi'}
              </button>
              <button
                type="button"
                onClick={save}
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-brand-500 text-white text-sm font-semibold shadow-soft hover:bg-brand-600 disabled:opacity-50"
              >
                {saving ? 'Menyimpan…' : 'Simpan'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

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
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiStatus, setAiStatus] = useState<AiSettings | null>(null);

  const loadAiStatus = useCallback(async (id: string) => {
    if (!id) return;
    try {
      const { item } = await api<{ item: AiSettings }>(`/api/v1/devices/${id}/ai-settings`);
      setAiStatus(item);
    } catch {
      setAiStatus(null);
    }
  }, []);

  useEffect(() => {
    loadAiStatus(deviceId);
  }, [deviceId, loadAiStatus]);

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
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-xl border border-orange-100 overflow-hidden text-sm font-semibold">
              <Link to="/app/blast" className="px-4 py-2.5 bg-white text-muted hover:bg-brand-50 hover:text-brand-700">
                Blast
              </Link>
              <span className="px-4 py-2.5 bg-brand-500 text-white">Auto-Reply</span>
            </div>
            <button
              onClick={() => setAiModalOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-orange-100 bg-white text-sm font-semibold hover:bg-brand-50"
              title="Atur balasan cerdas AI untuk pesan di luar keyword"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
                <path d="M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8" />
              </svg>
              AI-Agent
              {aiStatus?.enabled ? <span className="w-2 h-2 rounded-full bg-emerald-500" title="AI aktif" /> : null}
            </button>
          </div>
        </div>
        <p className="text-sm text-muted mt-2 max-w-2xl">
          Pesan masuk personal yang cocok dengan aturan akan langsung dibalas otomatis lewat antrean
          pesan (dengan retry). Grup & broadcast diabaikan, dan maksimal satu balasan per pengirim
          dalam 5 menit agar tidak terjadi loop.
          {aiStatus?.enabled
            ? ' AI Agent aktif: pesan di luar keyword dibalas otomatis oleh AI.'
            : ' Aktifkan AI-Agent untuk balasan cerdas di luar keyword.'}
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

      <AiSettingsModal
        open={aiModalOpen}
        deviceId={deviceId}
        onClose={() => setAiModalOpen(false)}
        onSaved={() => loadAiStatus(deviceId)}
      />
    </div>
  );
}
