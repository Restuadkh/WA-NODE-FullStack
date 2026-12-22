import { useEffect, useState } from 'react';
import { api } from '../lib/api';

type ApiToken = {
  id: string;
  user_id: string;
  owner_name?: string;
  name: string;
  token_hint: string;
  has_key: boolean;
  scopes: string;
  device_scope: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

type DeviceOption = { id: string; name: string; number: string };
type UserOption = { id: string; name: string; email: string };

type Props = { currentUser?: { id: string; role: string } | null };

const SCOPES = [
  'messages:send',
  'messages:read',
  'devices:read',
  'devices:control',
  'logs:read',
  'webhook:test'
];

export default function TokenManagement({ currentUser }: Props) {
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [devices, setDevices] = useState<DeviceOption[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['messages:send']);
  const [deviceScope, setDeviceScope] = useState('');
  const [ownerUserId, setOwnerUserId] = useState('');
  const [expiresInDays, setExpiresInDays] = useState(90);
  const [rawToken, setRawToken] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const isAdmin = currentUser?.role === 'admin';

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

  async function loadOptions() {
    try {
      const [devRes, userRes] = await Promise.all([
        api<{ items: DeviceOption[] }>('/api/v1/devices?page=1&limit=100'),
        isAdmin
          ? api<{ items: UserOption[] }>('/api/v1/users')
          : Promise.resolve({ items: [] as UserOption[] })
      ]);
      setDevices(devRes.items);
      setUsers(userRes.items);
    } catch {
      // opsi tambahan bersifat pelengkap; form tetap bisa dipakai tanpa ini
    }
  }

  useEffect(() => {
    load();
    loadOptions();
  }, []);

  function toggleScope(scope: string) {
    setScopes((p) => (p.includes(scope) ? p.filter((s) => s !== scope) : [...p, scope]));
  }

  function deviceLabel(id: string | null) {
    if (!id) return 'Semua device';
    const found = devices.find((d) => d.id === id);
    return found ? `${found.name} (${found.number})` : id;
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
          ownerUserId: ownerUserId || undefined,
          expiresInDays
        })
      });
      setRawToken(res.rawToken);
      setName('');
      setScopes(['messages:send']);
      setDeviceScope('');
      setOwnerUserId('');
      setExpiresInDays(90);
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function revealToken(id: string): Promise<string | null> {
    if (revealed[id]) return revealed[id];
    setRevealingId(id);
    setError(null);
    try {
      const res = await api<{ token: string }>(`/api/v1/api-tokens/${id}/reveal`);
      setRevealed((prev) => ({ ...prev, [id]: res.token }));
      return res.token;
    } catch (err: any) {
      setError(err.message);
      return null;
    } finally {
      setRevealingId(null);
    }
  }

  async function toggleReveal(id: string) {
    if (revealed[id]) {
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      return;
    }
    await revealToken(id);
  }

  async function copyToken(id: string) {
    const value = revealed[id] || (await revealToken(id));
    if (!value) return;
    try {
      await navigator.clipboard?.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      setError('Gagal menyalin token. Salin manual dari kolom token.');
    }
  }

  async function revokeToken(id: string) {
    const ok = window.confirm('Revoke token ini? Integrasi yang memakai token ini akan gagal.');
    if (!ok) return;
    setError(null);
    setBusy(true);
    try {
      await api(`/api/v1/api-tokens/${id}`, { method: 'DELETE' });
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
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
          Token integrasi pihak ke-3. Bisa dibatasi ke satu device dan dimiliki user tertentu. Key yang
          sudah ada bisa dilihat dan disalin dari daftar selama belum di-revoke.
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
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.number})
              </option>
            ))}
          </select>
          {isAdmin && (
            <select
              value={ownerUserId}
              onChange={(e) => setOwnerUserId(e.target.value)}
              className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
            >
              <option value="">Pemilik: saya sendiri</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.email})
                </option>
              ))}
            </select>
          )}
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
            className="rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold py-3 shadow-soft disabled:opacity-60 md:col-span-4"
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
          <p className="text-xs text-emerald-700 mt-1">Salin sekarang, atau lihat lagi kapan saja dari daftar token di bawah.</p>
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
              {isAdmin && <th className="px-4 py-3">Pemilik</th>}
              <th className="px-4 py-3">Token</th>
              <th className="px-4 py-3">Scope</th>
              <th className="px-4 py-3">Device</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-orange-50">
            {loading && (
              <tr>
                <td colSpan={isAdmin ? 7 : 6} className="px-5 py-6 text-center text-muted">
                  Memuat...
                </td>
              </tr>
            )}
            {!loading && tokens.length === 0 && (
              <tr>
                <td colSpan={isAdmin ? 7 : 6} className="px-5 py-6 text-center text-muted">
                  Belum ada token.
                </td>
              </tr>
            )}
            {!loading &&
              tokens.map((t) => {
                const active = !t.revoked_at;
                return (
                  <tr key={t.id} className="hover:bg-brand-50/30">
                    <td className="px-5 py-3 font-semibold">{t.name}</td>
                    {isAdmin && (
                      <td className="px-4 py-3 text-xs text-muted">
                        {t.owner_name || t.user_id}
                      </td>
                    )}
                    <td className="px-4 py-3 font-mono text-xs">
                      {active ? (
                        <div className="flex items-center gap-2 min-w-[260px]">
                          <span className="break-all max-w-[280px]">
                            {revealed[t.id] || t.token_hint}
                          </span>
                          {t.has_key ? (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => toggleReveal(t.id)}
                                disabled={revealingId === t.id}
                                title={revealed[t.id] ? 'Sembunyikan token' : 'Lihat token'}
                                aria-label={revealed[t.id] ? 'Sembunyikan token' : 'Lihat token'}
                                className="px-2 py-1 rounded-lg bg-brand-50 text-brand-700 hover:bg-brand-100 disabled:opacity-50"
                              >
                                {revealed[t.id] ? (
                                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                                    <line x1="1" y1="1" x2="23" y2="23" />
                                  </svg>
                                ) : (
                                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                    <circle cx="12" cy="12" r="3" />
                                  </svg>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => copyToken(t.id)}
                                disabled={revealingId === t.id}
                                title="Copy token"
                                aria-label="Copy token"
                                className="px-2 py-1 rounded-lg bg-orange-50 text-orange-700 hover:bg-orange-100 disabled:opacity-50 text-[11px] font-semibold"
                              >
                                {copiedId === t.id ? 'Tersalin' : 'Copy'}
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-amber-600 shrink-0" title="Token dibuat sebelum fitur tampilkan token; revoke lalu buat baru.">
                              Tidak bisa ditampilkan
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-muted">{t.token_hint}</span>
                      )}
                    </td>

                    <td className="px-4 py-3 text-xs text-muted">{t.scopes}</td>
                    <td className="px-4 py-3 text-xs text-muted">{deviceLabel(t.device_scope)}</td>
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
