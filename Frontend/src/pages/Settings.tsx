import { useEffect, useState } from 'react';
import { api } from '../lib/api';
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

    const [profileName, setProfileName] = useState('');
  const [profileEmail, setProfileEmail] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPass, setSavingPass] = useState(false);
  const [passMsg, setPassMsg] = useState<string | null>(null);
  const [passErr, setPassErr] = useState<string | null>(null);

  // pricing (single source landing + topup)
  type Plan = { id?: string; name: string; price: string; period: string; quota: number; desc: string; features: string[]; cta: string; highlight?: boolean };
  type TopupPkg = { quota: number; price: number; label?: string };
  const [pricing, setPricing] = useState<{ plans: Plan[]; topupPackages: TopupPkg[] } | null>(null);
  const [savingPricing, setSavingPricing] = useState(false);
  const [pricingMsg, setPricingMsg] = useState<string | null>(null);
  const [pricingErr, setPricingErr] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [me, healthRes] = await Promise.all([
        api<any>('/api/v1/auth/me'),
        api<any>('/api/v1/health'),
      ]);
      setUser(me.user);
      setProfileName(me.user?.name || '');
      setProfileEmail(me.user?.email || '');
      setHealth(healthRes);
      if (me.user?.role === 'admin') {
        const [retentionRes, backupsRes, pricingRes] = await Promise.all([
          api<any>('/api/v1/system/retention/status'),
          api<{ items: Backup[] }>('/api/v1/system/backup/list'),
          api<any>('/api/v1/pricing'),
        ]);
        setRetention(retentionRes);
        setBackups(backupsRes.items);
        if (pricingRes?.item) {
          setPricing({
            plans: Array.isArray(pricingRes.item.plans) ? pricingRes.item.plans : [],
            topupPackages: Array.isArray(pricingRes.item.topupPackages) ? pricingRes.item.topupPackages : [],
          });
        }
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true); setProfileErr(null); setProfileMsg(null);
    try {
      const res = await api<{ item: any }>('/api/v1/auth/me', {
        method: 'PUT',
        body: JSON.stringify({ name: profileName, email: profileEmail }),
      });
      setUser((u: any) => ({ ...u, ...res.item }));
      setProfileMsg('Profil berhasil disimpan.');
    } catch (err: any) {
      setProfileErr(err.message);
    } finally { setSavingProfile(false); }
  }

  async function savePassword(e: React.FormEvent) {
    e.preventDefault();
    setPassErr(null); setPassMsg(null);
    if (newPassword.length < 6) return setPassErr('Password baru minimal 6 karakter.');
    if (newPassword !== confirmPassword) return setPassErr('Konfirmasi password tidak sama.');
    setSavingPass(true);
    try {
      const res = await api<{ message: string }>('/api/v1/auth/me/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setPassMsg(res.message || 'Password berhasil disimpan.');
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword('');
      setUser((u: any) => ({ ...u, hasPassword: true }));
    } catch (err: any) {
      setPassErr(err.message);
    } finally { setSavingPass(false); }
  }

  async function savePricing() {
    if (!pricing) return;
    setSavingPricing(true); setPricingErr(null); setPricingMsg(null);
    try {
      const res = await api<any>('/api/v1/pricing', {
        method: 'PUT',
        body: JSON.stringify({
          plans: pricing.plans,
          topupPackages: pricing.topupPackages.map((p) => ({ quota: Number(p.quota) || 0, price: Number(p.price) || 0 })),
        }),
      });
      if (res?.item) {
        setPricing({ plans: res.item.plans || [], topupPackages: res.item.topupPackages || [] });
      }
      setPricingMsg('Harga & paket berhasil disimpan. Landing page dan top-up akan mengikuti pengaturan ini.');
    } catch (err: any) {
      setPricingErr(err.message);
    } finally {
      setSavingPricing(false);
    }
  }

  function updatePlan(idx: number, patch: any) {
    setPricing((prev) => {
      if (!prev) return prev;
      const plans = prev.plans.map((p, i) => (i === idx ? { ...p, ...patch } : p));
      return { ...prev, plans };
    });
  }
  function updatePlanFeatures(idx: number, text: string) {
    const features = text.split('\n').map((f) => f.trim()).filter(Boolean);
    updatePlan(idx, { features });
  }
  function addPlan() {
    setPricing((prev) => {
      const base = prev || { plans: [], topupPackages: [] };
      return { ...base, plans: [...base.plans, { name: 'Paket Baru', price: 'Rp0', period: '/bulan', quota: 0, desc: '', features: [], cta: 'Pilih Paket', highlight: false }] };
    });
  }
  function removePlan(idx: number) {
    setPricing((prev) => (prev ? { ...prev, plans: prev.plans.filter((_, i) => i !== idx) } : prev));
  }
  function addTopupPkg() {
    setPricing((prev) => {
      const base = prev || { plans: [], topupPackages: [] };
      return { ...base, topupPackages: [...base.topupPackages, { quota: 100, price: 10000 }] };
    });
  }
  function updateTopupPkg(idx: number, patch: any) {
    setPricing((prev) => {
      if (!prev) return prev;
      const topupPackages = prev.topupPackages.map((p, i) => (i === idx ? { ...p, ...patch } : p));
      return { ...prev, topupPackages };
    });
  }
  function removeTopupPkg(idx: number) {
    setPricing((prev) => (prev ? { ...prev, topupPackages: prev.topupPackages.filter((_, i) => i !== idx) } : prev));
  }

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
    ...(isAdmin ? ([['tokens', 'API Token']] as const) : ([] as const)),
    ...(isAdmin ? ([['pricing', 'Harga & Paket']] as const) : ([] as const)),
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
                <div className="lg:col-span-2 space-y-5">
                  <form onSubmit={saveProfile} className="bg-white border border-orange-100 rounded-3xl p-5 shadow-card">
                    <h2 className="font-bold text-lg">Profil</h2>
                    <p className="text-sm text-muted mt-1 mb-5">Data akun yang sedang login.</p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <label className="block">
                        <span className="text-sm font-semibold">Nama</span>
                        <input
                          value={profileName}
                          onChange={(e) => setProfileName(e.target.value)}
                          placeholder="Nama lengkap"
                          className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                          required
                        />
                      </label>
                      <label className="block">
                        <span className="text-sm font-semibold">Email</span>
                        <input
                          type="email"
                          value={profileEmail}
                          onChange={(e) => setProfileEmail(e.target.value)}
                          placeholder="nama@email.com"
                          disabled={!user?.hasPassword}
                          className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200 disabled:opacity-60 disabled:cursor-not-allowed"
                          required
                        />
                        {!user?.hasPassword && (
                          <span className="text-[11px] text-amber-700 mt-1 block">
                            Email dikunci karena akun ini login via Google. Setel password dulu untuk bisa mengubah email.
                          </span>
                        )}
                      </label>
                    </div>
                    {profileErr && <p className="text-sm text-rose-600 mt-3">{profileErr}</p>}
                    {profileMsg && <p className="text-sm text-emerald-600 mt-3">{profileMsg}</p>}
                    <div className="mt-4">
                      <button type="submit" disabled={savingProfile} className="px-5 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold shadow-soft disabled:opacity-60">
                        {savingProfile ? 'Menyimpan...' : 'Simpan Profil'}
                      </button>
                    </div>
                  </form>

                  <form onSubmit={savePassword} className="bg-white border border-orange-100 rounded-3xl p-5 shadow-card">
                    <h2 className="font-bold text-lg">{user?.hasPassword ? 'Ubah Password' : 'Setel Password'}</h2>
                    <p className="text-sm text-muted mt-1 mb-5">
                      {user?.hasPassword
                        ? 'Masukkan password saat ini lalu password baru.'
                        : 'Akun Anda login via Google dan belum punya password. Setel password agar bisa login juga dengan email & password.'}
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {user?.hasPassword && (
                        <label className="block md:col-span-2">
                          <span className="text-sm font-semibold">Password saat ini</span>
                          <input
                            type="password"
                            value={currentPassword}
                            onChange={(e) => setCurrentPassword(e.target.value)}
                            className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                            placeholder="Masukkan password saat ini"
                            required
                          />
                        </label>
                      )}
                      <label className="block">
                        <span className="text-sm font-semibold">Password baru</span>
                        <input
                          type="password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                          placeholder="Minimal 6 karakter"
                          required
                        />
                      </label>
                      <label className="block">
                        <span className="text-sm font-semibold">Konfirmasi password baru</span>
                        <input
                          type="password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                          placeholder="Ulangi password baru"
                          required
                        />
                      </label>
                    </div>
                    {passErr && <p className="text-sm text-rose-600 mt-3">{passErr}</p>}
                    {passMsg && <p className="text-sm text-emerald-600 mt-3">{passMsg}</p>}
                    <div className="mt-4">
                      <button type="submit" disabled={savingPass} className="px-5 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold shadow-soft disabled:opacity-60">
                        {savingPass ? 'Menyimpan...' : user?.hasPassword ? 'Ubah Password' : 'Setel Password'}
                      </button>
                    </div>
                  </form>
                </div>

                <div className="space-y-5">
                  <div className="bg-white border border-orange-100 rounded-3xl p-5 shadow-card text-center">
                    <div className="w-20 h-20 rounded-3xl bg-brand-100 text-brand-700 grid place-items-center text-3xl font-extrabold mx-auto">
                      {user?.name?.slice(0, 1).toUpperCase()}
                    </div>
                    <p className="font-bold mt-3">{user?.name}</p>
                    <p className="text-xs text-muted">{user?.role} � {user?.email}</p>
                    <div className="mt-3">
                      <span className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${user?.hasPassword ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                        {user?.hasPassword ? 'Password aktif' : 'Login Google (tanpa password)'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

{tab === 'tokens' && (
              <TokenManagement currentUser={user ? { id: user.id, role: user.role } : null} />
            )}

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

            {isAdmin && tab === 'pricing' && (
              <div className="space-y-5">
                <div className="bg-white border border-orange-100 rounded-3xl p-6 shadow-card">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="font-bold text-lg">Harga & Paket (Satu Sumber)</h3>
                      <p className="text-sm text-muted mt-1 max-w-2xl">
                        Pengaturan ini dipakai <b>landing page</b> (kartu harga) dan <b>paket top-up kuota</b> (halaman Kuota & konfirmasi pembayaran).
                        Ubah di sini agar harga/isi paket konsisten.
                      </p>
                    </div>
                    <button onClick={savePricing} disabled={savingPricing || !pricing} className="px-4 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold shadow-soft disabled:opacity-60">
                      {savingPricing ? 'Menyimpan...' : 'Simpan Perubahan'}
                    </button>
                  </div>
                  {pricingErr && <p className="text-sm text-rose-600 mt-3">{pricingErr}</p>}
                  {pricingMsg && <p className="text-sm text-emerald-600 mt-3">{pricingMsg}</p>}
                </div>

                <div className="bg-white border border-orange-100 rounded-3xl p-6 shadow-card space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h4 className="font-semibold">Kartu Paket (Landing Page)</h4>
                      <p className="text-xs text-muted mt-1">Tampil di bagian Harga pada landing page. “Kuota” ditampilkan sebagai pesan/hari.</p>
                    </div>
                    <button onClick={addPlan} className="px-3 py-2 rounded-lg border border-orange-200 text-sm font-semibold hover:bg-brand-50">+ Tambah Paket</button>
                  </div>
                  <div className="space-y-4">
                    {(pricing?.plans || []).map((plan, idx) => (
                      <div key={idx} className="rounded-2xl border border-orange-100 p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-sm font-semibold">Paket #{idx + 1}</p>
                          <div className="flex items-center gap-3">
                            <label className="flex items-center gap-2 text-xs text-muted">
                              <input type="checkbox" checked={!!plan.highlight} onChange={(e) => updatePlan(idx, { highlight: e.target.checked })} />
                              Sorot (Terlaris)
                            </label>
                            <button onClick={() => removePlan(idx)} className="text-xs text-rose-600 hover:underline">Hapus</button>
                          </div>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                          <label className="block"><span className="text-xs text-muted">Nama</span><input value={plan.name} onChange={(e) => updatePlan(idx, { name: e.target.value })} className="mt-1 w-full rounded-xl border border-orange-100 px-3 py-2 text-sm" /></label>
                          <label className="block"><span className="text-xs text-muted">Harga tampil</span><input value={plan.price} onChange={(e) => updatePlan(idx, { price: e.target.value })} className="mt-1 w-full rounded-xl border border-orange-100 px-3 py-2 text-sm" placeholder="Rp75rb" /></label>
                          <label className="block"><span className="text-xs text-muted">Periode</span><input value={plan.period} onChange={(e) => updatePlan(idx, { period: e.target.value })} className="mt-1 w-full rounded-xl border border-orange-100 px-3 py-2 text-sm" placeholder="/bulan" /></label>
                          <label className="block"><span className="text-xs text-muted">Kuota (pesan/hari)</span><input type="number" value={plan.quota} onChange={(e) => updatePlan(idx, { quota: Number(e.target.value) })} className="mt-1 w-full rounded-xl border border-orange-100 px-3 py-2 text-sm" /></label>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <label className="block"><span className="text-xs text-muted">Deskripsi singkat</span><input value={plan.desc} onChange={(e) => updatePlan(idx, { desc: e.target.value })} className="mt-1 w-full rounded-xl border border-orange-100 px-3 py-2 text-sm" /></label>
                          <label className="block"><span className="text-xs text-muted">Teks tombol</span><input value={plan.cta} onChange={(e) => updatePlan(idx, { cta: e.target.value })} className="mt-1 w-full rounded-xl border border-orange-100 px-3 py-2 text-sm" /></label>
                        </div>
                        <label className="block">
                          <span className="text-xs text-muted">Fitur (1 baris = 1 fitur)</span>
                          <textarea value={(plan.features || []).join('\n')} onChange={(e) => updatePlanFeatures(idx, e.target.value)} rows={4} className="mt-1 w-full rounded-xl border border-orange-100 px-3 py-2 text-sm" />
                        </label>
                      </div>
                    ))}
                    {(!pricing?.plans || pricing.plans.length === 0) && <p className="text-sm text-muted">Belum ada paket.</p>}
                  </div>
                </div>

                <div className="bg-white border border-orange-100 rounded-3xl p-6 shadow-card space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h4 className="font-semibold">Paket Top-Up Kuota (QRIS)</h4>
                      <p className="text-xs text-muted mt-1">Pilihan paket saat member top-up & nominal yang harus dibayar. Ini sumber tunggal (menggantikan env TOPUP_PACKAGES setelah disimpan).</p>
                    </div>
                    <button onClick={addTopupPkg} className="px-3 py-2 rounded-lg border border-orange-200 text-sm font-semibold hover:bg-brand-50">+ Tambah Paket Top-Up</button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="min-w-full text-sm">
                      <thead className="bg-[#FFFBF8] text-left text-xs uppercase text-muted">
                        <tr><th className="px-4 py-3">Kuota (pesan)</th><th className="px-4 py-3">Harga (Rp)</th><th className="px-4 py-3">Label</th><th className="px-4 py-3">Aksi</th></tr>
                      </thead>
                      <tbody className="divide-y divide-orange-50">
                        {(pricing?.topupPackages || []).map((pkg, idx) => (
                          <tr key={idx}>
                            <td className="px-4 py-2"><input type="number" min={1} value={pkg.quota} onChange={(e) => updateTopupPkg(idx, { quota: Number(e.target.value) })} className="w-32 rounded-lg border border-orange-100 px-3 py-2 text-sm" /></td>
                            <td className="px-4 py-2"><input type="number" min={0} value={pkg.price} onChange={(e) => updateTopupPkg(idx, { price: Number(e.target.value) })} className="w-40 rounded-lg border border-orange-100 px-3 py-2 text-sm" /></td>
                            <td className="px-4 py-2 text-muted text-xs">{pkg.quota} kuota{Number(pkg.price) ? ` — Rp ${Number(pkg.price).toLocaleString('id-ID')}` : ' — Gratis'}</td>
                            <td className="px-4 py-2"><button onClick={() => removeTopupPkg(idx)} className="text-xs text-rose-600 hover:underline">Hapus</button></td>
                          </tr>
                        ))}
                        {(!pricing?.topupPackages || pricing.topupPackages.length === 0) && (
                          <tr><td colSpan={4} className="px-4 py-4 text-sm text-muted">Belum ada paket top-up.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-xs text-muted">Catatan: gambar QRIS tetap diatur lewat env <code>QRIS_IMAGE_PATH</code>. Simpan setelah mengubah agar landing & halaman top-up ikut berubah.</p>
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
