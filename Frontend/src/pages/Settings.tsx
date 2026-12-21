import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import UserManagement from '../components/UserManagement';
import TokenManagement from '../components/TokenManagement';

type Backup = { fileName: string; file: string; size: number; createdAt: string };

export default function Settings() {
  const [tab, setTab] = useState<
    'profile' | 'users' | 'tokens' | 'webhook' | 'controller' | 'storage' | 'security' | 'system'
  >('profile');

  const [user, setUser] = useState<any>(null);
  const [health, setHealth] = useState<any>(null);
  const [retention, setRetention] = useState<any>(null);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [me, retention, backups, health] = await Promise.all([
        api<any>('/api/v1/auth/me'),
        api<any>('/api/v1/system/retention/status'),
        api<{ items: Backup[] }>('/api/v1/system/backup/list'),
        api<any>('/api/v1/health')
      ]);
      setUser(me.user);
      setRetention(retention);
      setBackups(backups.items);
      setHealth(health);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function runRetention() {
    setError(null);
    try {
      await api('/api/v1/system/retention/run', { method: 'POST', body: '{}' });
      await load();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function createBackup() {
    setError(null);
    try {
      await api('/api/v1/system/backup', { method: 'POST' });
      await load();
    } catch (err: any) {
      setError(err.message);
    }
  }

  const isAdmin = user?.role === 'admin';
  const tabs = [
    ['profile', 'Profil'],
    ...(isAdmin ? ([['users', 'Users'], ['tokens', 'API Token']] as const) : ([] as const)),
    ['controller', 'Controller / PM2'],
    ...(isAdmin ? [['storage', 'Storage & Retensi'], ['security', 'Keamanan'], ['system', 'Sistem']] : [])
  ] as const;

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-4 sm:space-y-6">
      <header>
        <p className="text-sm text-muted">Konfigurasi sistem</p>
        <h1 className="text-2xl sm:text-3xl font-extrabold mt-1">Pengaturan</h1>
      </header>

      {error && <p className="text-sm text-rose-600">{error}</p>}
      {loading && <p className="text-sm text-muted">Memuat...</p>}

      {!loading && (
        <section className="bg-white rounded-3xl border border-orange-100 shadow-card overflow-hidden">
          <div className="px-6 py-4 border-b border-orange-100 bg-[#FFFCFA] overflow-x-auto">
            <div className="flex items-center gap-2 bg-brand-50/70 p-1.5 rounded-2xl w-max">
              {tabs.map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setTab(key as any)}
                  className={`px-4 py-2.5 rounded-xl text-sm font-semibold transition ${
                    tab === key ? 'bg-brand-500 text-white shadow-soft' : 'text-muted hover:bg-brand-50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="p-6 space-y-6">
            {tab === 'profile' && (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                <div className="lg:col-span-2 bg-white border border-orange-100 rounded-3xl p-5 shadow-card">
                  <h2 className="font-bold text-lg">Profil Admin</h2>
                  <p className="text-sm text-muted mt-1 mb-5">Data akun yang sedang login.</p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <label className="block">
                      <span className="text-sm font-semibold">Nama</span>
                      <input
                        value={user?.name || ''}
                        onChange={(e) => setUser({ ...user, name: e.target.value })}
                        placeholder="Nama lengkap"
                        className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                      />
                    </label>
                    <label className="block">
                      <span className="text-sm font-semibold">Email</span>
                      <input
                        value={user?.email || ''}
                        onChange={(e) => setUser({ ...user, email: e.target.value })}
                        placeholder="nama@email.com"
                        className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                      />
                    </label>
                    <label className="block">
                      <span className="text-sm font-semibold">Password baru</span>
                      <input
                        type="password"
                        className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                        placeholder="Isi jika ingin mengganti password"
                      />
                    </label>
                    <label className="block">
                      <span className="text-sm font-semibold">Konfirmasi password</span>
                      <input
                        type="password"
                        className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                        placeholder="Ulangi password baru"
                      />
                    </label>
                  </div>
                </div>
                <div className="space-y-5">
                  <div className="bg-white border border-orange-100 rounded-3xl p-5 shadow-card text-center">
                    <div className="w-20 h-20 rounded-3xl bg-brand-100 text-brand-700 grid place-items-center text-3xl font-extrabold mx-auto">
                      {user?.name?.slice(0, 1).toUpperCase()}
                    </div>
                    <p className="font-bold mt-3">{user?.name}</p>
                    <p className="text-xs text-muted">{user?.role} • {user?.email}</p>
                  </div>
                </div>
              </div>
            )}

            {isAdmin && tab === 'users' && <UserManagement />}
            {isAdmin && tab === 'tokens' && <TokenManagement />}

            {tab === 'controller' && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="bg-white border border-orange-100 rounded-3xl p-6 shadow-card">
                  <h3 className="font-bold text-lg">PM2 & Runtime</h3>
                  <p className="text-sm text-muted mt-1 mb-4">Informasi proses controller dan device.</p>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between"><span className="text-muted">Backend status</span><span className="font-semibold">{health?.status || '-'}</span></div>
                    <div className="flex justify-between"><span className="text-muted">DB</span><span className="font-semibold">{health?.db || '-'}</span></div>
                    <div className="flex justify-between"><span className="text-muted">PM2</span><span className="font-semibold">{health?.pm2 || '-'}</span></div>
                    <div className="flex justify-between"><span className="text-muted">Uptime controller</span><span className="font-semibold">{health?.uptime ?? '-'}</span></div>
                  </div>
                </div>
                <div className="bg-white border border-orange-100 rounded-3xl p-6 shadow-card">
                  <h3 className="font-bold text-lg">Default Koneksi WhatsApp</h3>
                  <div className="mt-4 space-y-3 text-sm">
                    <div className="flex justify-between"><span className="text-muted">Session path</span><span className="font-semibold">storage/sessions/&lt;device-id&gt;</span></div>
                    <div className="flex justify-between"><span className="text-muted">Platform</span><span className="font-semibold">Baileys MD</span></div>
                  </div>
                </div>
              </div>
            )}

            {isAdmin && tab === 'storage' && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="bg-white border border-orange-100 rounded-3xl p-6 shadow-card space-y-4">
                  <h3 className="font-bold text-lg">Retensi Data</h3>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
                      <p className="text-xs text-muted">Log</p>
                      <p className="font-semibold mt-1">{retention?.logDays} hari</p>
                    </div>
                    <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
                      <p className="text-xs text-muted">Audit</p>
                      <p className="font-semibold mt-1">{retention.auditDays} hari</p>
                    </div>
                    <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
                      <p className="text-xs text-muted">Media</p>
                      <p className="font-semibold mt-1">{retention.mediaDays} hari</p>
                    </div>
                  </div>
                  <button
                    onClick={runRetention}
                    className="px-4 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold shadow-soft"
                  >
                    Jalankan Retensi
                  </button>
                </div>

                <div className="bg-white border border-orange-100 rounded-3xl p-6 shadow-card">
                  <h3 className="font-bold text-lg">Backup</h3>
                  <button
                    onClick={createBackup}
                    className="mt-3 px-4 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold shadow-soft"
                  >
                    Buat Backup
                  </button>
                  <div className="overflow-x-auto mt-4">
                    <table className="min-w-full text-sm">
                      <thead className="bg-[#FFFBF8] text-left text-xs uppercase text-muted">
                        <tr>
                          <th className="px-5 py-3">Nama File</th>
                          <th className="px-4 py-3">Ukuran</th>
                          <th className="px-4 py-3">Waktu</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-orange-50">
                        {backups.map((b) => (
                          <tr key={b.fileName}>
                            <td className="px-5 py-3 font-mono text-xs">{b.fileName}</td>
                            <td className="px-4 py-3 text-xs">{(b.size / 1024).toFixed(1)} KB</td>
                            <td className="px-4 py-3 text-xs text-muted">{b.createdAt}</td>
                          </tr>
                        ))}
                        {backups.length === 0 && (
                          <tr>
                            <td colSpan={3} className="px-5 py-6 text-center text-muted">Belum ada backup.</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {isAdmin && tab === 'security' && (
              <div className="bg-white border border-orange-100 rounded-3xl p-6 shadow-card space-y-4">
                <h3 className="font-bold text-lg">Keamanan Akses</h3>
                <div className="flex items-center justify-between p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
                  <div>
                    <p className="text-sm font-semibold">Rate limit login</p>
                    <p className="text-xs text-muted">Bisa ditambahkan di backend nanti.</p>
                  </div>
                  <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-xs font-semibold">Default</span>
                </div>
                <div className="flex items-center justify-between p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
                  <div>
                    <p className="text-sm font-semibold">Session timeout</p>
                    <p className="text-xs text-muted">Dikontrol dari env `SESSION_TTL`.</p>
                  </div>
                  <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-xs font-semibold">Aktif</span>
                </div>
              </div>
            )}

            {isAdmin && tab === 'system' && (
              <div className="bg-white border border-orange-100 rounded-3xl p-6 shadow-card space-y-4">
                <h3 className="font-bold text-lg">Sistem</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
                    <p className="text-xs text-muted">Status backend</p>
                    <p className="font-semibold mt-1">{health?.status}</p>
                  </div>
                  <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
                    <p className="text-xs text-muted">Database</p>
                    <p className="font-semibold mt-1">{health?.db}</p>
                  </div>
                  <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
                    <p className="text-xs text-muted">PM2</p>
                    <p className="font-semibold mt-1">{health?.pm2}</p>
                  </div>
                  <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
                    <p className="text-xs text-muted">Uptime</p>
                    <p className="font-semibold mt-1">{health?.uptime ?? '-'}</p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
