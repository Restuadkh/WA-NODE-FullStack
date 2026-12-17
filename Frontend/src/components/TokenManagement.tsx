import { useEffect, useState } from 'react';
import { api } from '../lib/api';

type ApiToken = {
  id: string;
  name: string;
  token_hint: string;
  scopes: string;
  device_scope: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

const SCOPES = [
  'messages:send',
  'messages:read',
  'devices:read',
  'devices:control',
  'logs:read',
  'webhook:test'
];

export default function TokenManagement() {
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['messages:send']);
  const [deviceScope, setDeviceScope] = useState('');
  const [expiresInDays, setExpiresInDays] = useState(90);
  const [rawToken, setRawToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ items: ApiToken[] }>('/api/v1/api-tokens');
      setTokens(res.items);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function toggleScope(scope: string) {
    setScopes((p) => (p.includes(scope) ? p.filter((s) => s !== scope) : [...p, scope]));
  }

  async function createToken(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api<{ rawToken: string }>('/api/v1/api-tokens', {
        method: 'POST',
        body: JSON.stringify({
          name,
          scopes,
          deviceScope: deviceScope || null,
          expiresInDays
        })
      });
      setRawToken(res.rawToken);
      setName('');
      setScopes(['messages:send']);
      setDeviceScope('');
      setExpiresInDays(90);
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function revokeToken(id: string) {
    const ok = window.confirm('Revoke token ini? Integrasi yang memakai token ini akan gagal.');
    if (!ok) return;
    setError(null);
    setBusy(true);
    try {
      await api(`/api/v1/api-tokens/${id}`, { method: 'DELETE' });
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="bg-white rounded-3xl border border-orange-100 shadow-card p-6 space-y-5">
      <div>
        <h2 className="font-bold text-lg">API Token</h2>
        <p className="text-sm text-muted">
          Token integrasi pihak ke-3. Token hanya ditampilkan sekali saat dibuat.
        </p>
      </div>

      {!rawToken && (
        <form onSubmit={createToken} className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nama token"
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
            required
          />
          <select
            value={deviceScope}
            onChange={(e) => setDeviceScope(e.target.value)}
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
          >
            <option value="">Semua device yang diizinkan</option>
            <option value="all">Semua device</option>
          </select>
          <select
            value={expiresInDays}
            onChange={(e) => setExpiresInDays(Number(e.target.value))}
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
          >
            <option value={30}>30 hari</option>
            <option value={90}>90 hari</option>
            <option value={365}>1 tahun</option>
          </select>
          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold py-3 shadow-soft disabled:opacity-60"
          >
            Generate Token
          </button>

          <div className="md:col-span-4 grid grid-cols-2 md:grid-cols-3 gap-2">
            {SCOPES.map((s) => (
              <label key={s} className="flex items-center gap-2 p-3 rounded-xl border border-orange-100 bg-white text-sm">
                <input
                  type="checkbox"
                  checked={scopes.includes(s)}
                  onChange={() => toggleScope(s)}
                  className="accent-brand-500"
                />
                {s}
              </label>
            ))}
          </div>
        </form>
      )}

      {rawToken && (
        <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-100">
          <p className="text-sm font-semibold text-emerald-800">Token berhasil dibuat</p>
          <p className="text-xs text-emerald-700 mt-1">Salin sekarang. Token tidak akan ditampilkan lagi.</p>
          <div className="mt-3 flex gap-2">
            <input
              readOnly
              value={rawToken}
              placeholder="Token akan muncul di sini"
              className="flex-1 rounded-xl border border-emerald-200 bg-white px-3 py-2.5 text-xs font-mono"
            />
            <button
              onClick={() => navigator.clipboard?.writeText(rawToken)}
              className="px-4 py-2.5 rounded-xl bg-white border border-emerald-200 text-emerald-800 text-sm font-semibold"
            >
              Copy
            </button>
            <button
              onClick={() => setRawToken(null)}
              className="px-4 py-2.5 rounded-xl bg-white border border-orange-100 text-sm font-semibold"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-sm text-rose-600">{error}</p>}

      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="bg-[#FFFBF8] text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-5 py-3">Nama</th>
              <th className="px-4 py-3">Token</th>
              <th className="px-4 py-3">Scope</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-orange-50">
            {loading && (
              <tr>
                <td colSpan={5} className="px-5 py-6 text-center text-muted">Memuat...</td>
              </tr>
            )}
            {!loading &&
              tokens.map((t) => {
                const active = !t.revoked_at;
                return (
                  <tr key={t.id} className="hover:bg-brand-50/30">
                    <td className="px-5 py-3 font-semibold">{t.name}</td>
                    <td className="px-4 py-3 font-mono text-xs">{t.token_hint}</td>
                    <td className="px-4 py-3 text-xs text-muted">{t.scopes}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                          active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {active ? 'Aktif' : 'Revoked'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {active && (
                        <button
                          onClick={() => revokeToken(t.id)}
                          disabled={busy}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-semibold hover:bg-rose-100 disabled:opacity-50"
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
