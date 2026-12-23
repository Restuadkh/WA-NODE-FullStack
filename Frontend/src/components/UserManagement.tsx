import { useEffect, useState } from 'react';
import { api, API_BASE_URL, getToken } from '../lib/api';

type User = {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'member';
  status: 'active' | 'inactive' | 'pending';
  quotaBalance?: number;
  quotaDaily?: number;
  createdAt?: string;
  updatedAt?: string;
};

type TopupReq = {
  id: string;
  user_id: string;
  package_quota: number;
  price: number;
  status: 'pending' | 'waiting_confirmation' | 'approved' | 'rejected' | 'cancelled';
  proof_path: string | null;
  note_user: string | null;
  note_admin: string | null;
  created_at: string;
};

const STATUS_LABELS: Record<string, { text: string; cls: string }> = {
  pending: { text: 'Menunggu Bayar', cls: 'bg-amber-50 text-amber-700' },
  waiting_confirmation: { text: 'Cek Bukti', cls: 'bg-sky-50 text-sky-700' },
  approved: { text: 'Disetujui', cls: 'bg-emerald-50 text-emerald-600' },
  rejected: { text: 'Ditolak', cls: 'bg-rose-50 text-rose-600' },
  cancelled: { text: 'Dibatalkan user', cls: 'bg-gray-100 text-gray-500' },
};

export default function UserManagement() {
  const [users, setUsers] = useState<User[]>([]);
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'member' });
  const [editing, setEditing] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [topup, setTopup] = useState<{ user: User; amount: string; daily: string } | null>(null);
  const [topupRequests, setTopupRequests] = useState<TopupReq[]>([]);
  const [proofUrl, setProofUrl] = useState<string | null>(null);
  const [showAllTopups, setShowAllTopups] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [res, tops] = await Promise.all([
        api<{ items: User[] }>('/api/v1/users'),
        api<{ items: TopupReq[] }>('/api/v1/topups').catch(() => ({ items: [] as TopupReq[] })),
      ]);
      setUsers(res.items || []);
      setTopupRequests(tops.items || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api('/api/v1/users', { method: 'POST', body: JSON.stringify(form) });
      setForm({ name: '', email: '', password: '', role: 'member' });
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function updateUser(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setError(null);
    setBusy(true);
    try {
      await api(`/api/v1/users/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify(editing)
      });
      setEditing(null);
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus(user: User) {
    setError(null);
    setBusy(true);
    try {
      await api(`/api/v1/users/${user.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: user.status === 'active' ? 'inactive' : 'active' })
      });
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function reviewTopup(id: string, action: 'approve' | 'reject') {
    setError(null);
    setBusy(true);
    try {
      await api(`/api/v1/topups/${id}/${action}`, { method: 'POST' });
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function decide(user: User, action: 'approve' | 'reject') {
    setError(null);
    setBusy(true);
    try {
      await api(`/api/v1/users/${user.id}/${action}`, { method: 'POST' });
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitTopup(e: React.FormEvent) {
    e.preventDefault();
    if (!topup) return;
    setError(null);
    setBusy(true);
    try {
      const amount = Math.round(Number(topup.amount) || 0);
      if (amount !== 0) {
        await api(`/api/v1/quota/${topup.user.id}/${amount > 0 ? 'grant' : 'deduct'}`, {
          method: 'POST',
          body: JSON.stringify({ amount: Math.abs(amount) }),
        });
      }
      const daily = Math.max(0, Math.round(Number(topup.daily) || 0));
      await api(`/api/v1/quota/${topup.user.id}/daily`, {
        method: 'POST',
        body: JSON.stringify({ daily }),
      });
      setTopup(null);
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const pendingUsers = users.filter((u) => u.status === 'pending');
  // Default: tampilkan yang perlu tindakan / relevan (menunggu bayar, cek bukti, disetujui).
  // Dibatalkan/ditolak disembunyikan agar list bersih (bisa ditampilkan via toggle).
  const visibleTopups = showAllTopups
    ? topupRequests
    : topupRequests.filter((t) => t.status === 'pending' || t.status === 'waiting_confirmation' || t.status === 'approved');
  const pendingTopups = topupRequests.filter((t) => t.status === 'waiting_confirmation');
  const sortedTopups = [...visibleTopups].sort((a, b) => {
    const rank: Record<string, number> = { waiting_confirmation: 0, pending: 1, approved: 2, rejected: 3, cancelled: 4 };
    return (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
  });

  return (
    <div className="space-y-5">
    <section className="bg-white rounded-3xl border border-orange-100 shadow-card p-6 space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-bold text-lg">Manajemen User</h2>
          <p className="text-sm text-muted">Kelola user admin dan member.</p>
        </div>
      </div>

      {pendingUsers.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <span className="w-6 h-6 rounded-lg bg-amber-400 text-white grid place-items-center text-xs font-bold">
              {pendingUsers.length}
            </span>
            <p className="text-sm font-semibold text-amber-800">
              Menunggu persetujuan admin
            </p>
          </div>
          <div className="space-y-2">
            {pendingUsers.map((u) => (
              <div
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white border border-amber-100 px-4 py-3"
              >
                <div>
                  <p className="text-sm font-semibold">{u.name}</p>
                  <p className="text-xs text-muted">{u.email}</p>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => decide(u, 'approve')}
                    disabled={busy}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500 text-white text-xs font-semibold hover:bg-emerald-600 disabled:opacity-50"
                  >
                    Setujui
                  </button>
                  <button
                    onClick={() => decide(u, 'reject')}
                    disabled={busy}
                    className="px-3 py-1.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-semibold hover:bg-rose-100 disabled:opacity-50"
                  >
                    Tolak
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!editing && (
        <form onSubmit={createUser} className="grid grid-cols-1 md:grid-cols-5 gap-3">
          <input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="Nama user"
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
            required
          />
          <input
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            placeholder="Email"
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
            required
          />
          <input
            type="password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            placeholder="Password"
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
            required
          />
          <select
            value={form.role}
            onChange={(e) => setForm({ ...form, role: e.target.value })}
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
          >
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold py-3 shadow-soft disabled:opacity-60"
          >
            Tambah User
          </button>
        </form>
      )}

      {editing && (
        <form onSubmit={updateUser} className="grid grid-cols-1 md:grid-cols-5 gap-3">
          <input
            value={editing.name}
            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            placeholder="Nama user"
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
            required
          />
          <input
            type="email"
            value={editing.email}
            onChange={(e) => setEditing({ ...editing, email: e.target.value })}
            placeholder="Email"
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
            required
          />
          <input
            type="password"
            placeholder="Password baru (opsional)"
            onChange={(e) => setEditing({ ...editing, password: e.target.value } as any)}
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
          />
          <select
            value={editing.role}
            onChange={(e) => setEditing({ ...editing, role: e.target.value as any })}
            className="rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm"
          >
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="flex-1 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold py-3 shadow-soft disabled:opacity-60"
            >
              Simpan
            </button>
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="px-3 rounded-xl border border-orange-100 bg-white text-sm font-semibold hover:bg-brand-50"
            >
              Batal
            </button>
          </div>
        </form>
      )}

      {error && <p className="text-sm text-rose-600">{error}</p>}

      {topup && (
        <form onSubmit={submitTopup} className="rounded-2xl border border-brand-100 bg-brand-50/40 p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
          <div className="md:col-span-1">
            <p className="text-sm font-semibold">Kuota: {topup.user.name}</p>
            <p className="text-xs text-muted">Saldo {topup.user.quotaBalance ?? 0} / harian {topup.user.quotaDaily ?? 0}</p>
          </div>
          <input
            type="number"
            value={topup.amount}
            onChange={(e) => setTopup({ ...topup, amount: e.target.value })}
            placeholder="Top-up (+) / kurangi (−)"
            className="rounded-xl border border-orange-100 bg-white px-4 py-3 text-sm"
          />
          <input
            type="number"
            value={topup.daily}
            onChange={(e) => setTopup({ ...topup, daily: e.target.value })}
            placeholder="Kuota harian (0 = nonaktif)"
            className="rounded-xl border border-orange-100 bg-white px-4 py-3 text-sm"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="flex-1 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold py-3 shadow-soft disabled:opacity-60"
            >
              Simpan
            </button>
            <button
              type="button"
              onClick={() => setTopup(null)}
              className="px-3 rounded-xl border border-orange-100 bg-white text-sm font-semibold hover:bg-brand-50"
            >
              Batal
            </button>
          </div>
        </form>
      )}

      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="bg-[#FFFBF8] text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-5 py-3">Nama</th>
              <th className="px-4 py-3">Email</th>
              <th className="px-4 py-3">Role</th>
              <th className="px-4 py-3">Kuota</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-orange-50">
            {loading && (
              <tr>
                <td colSpan={6} className="px-5 py-6 text-center text-muted">Memuat...</td>
              </tr>
            )}
            {!loading &&
              users.map((u) => (
                <tr key={u.id} className="hover:bg-brand-50/30">
                  <td className="px-5 py-3 font-semibold">{u.name}</td>
                  <td className="px-4 py-3 text-muted">{u.email}</td>
                  <td className="px-4 py-3">
                    <span className="px-2.5 py-1 rounded-full bg-brand-50 text-brand-700 text-xs font-semibold">
                      {u.role}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-col">
                      <span className="font-semibold">{u.quotaBalance ?? 0}</span>
                      {(u.quotaDaily ?? 0) > 0 && <span className="text-[10px] text-muted">+{u.quotaDaily}/hari</span>}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                        u.status === 'active'
                          ? 'bg-emerald-50 text-emerald-700'
                          : u.status === 'pending'
                            ? 'bg-amber-50 text-amber-700'
                            : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {u.status === 'pending' ? 'menunggu' : u.status}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex gap-2">
                      {u.status === 'pending' && (
                        <>
                          <button
                            onClick={() => decide(u, 'approve')}
                            disabled={busy}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-500 text-white text-xs font-semibold hover:bg-emerald-600 disabled:opacity-50"
                          >
                            Setujui
                          </button>
                          <button
                            onClick={() => decide(u, 'reject')}
                            disabled={busy}
                            className="px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-semibold hover:bg-rose-100 disabled:opacity-50"
                          >
                            Tolak
                          </button>
                        </>
                      )}
                      <button
                        onClick={() => setEditing(u)}
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-semibold hover:bg-indigo-100"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => setTopup({ user: u, amount: '', daily: String(u.quotaDaily ?? 0) })}
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-semibold hover:bg-emerald-100"
                      >
                        Kuota
                      </button>
                      {u.status !== 'pending' && (
                        <button
                          onClick={() => toggleStatus(u)}
                          disabled={busy}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-xs font-semibold hover:bg-slate-200 disabled:opacity-50"
                        >
                          {u.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </section>

    <section className="bg-white rounded-3xl border border-orange-100 shadow-card p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-bold text-lg">Approval Top-Up Kuota</h2>
          <p className="text-sm text-muted">Konfirmasi bukti pembayaran QRIS, lalu setujui agar kuota masuk.</p>
        </div>
        <div className="flex items-center gap-2">
          {pendingTopups.length > 0 && (
            <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-bold">
              {pendingTopups.length} menunggu konfirmasi
            </span>
          )}
        </div>
      </div>
      {sortedTopups.length > 0 ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted">
              Fokus ke yang perlu tindakan: <b>Cek Bukti</b> (sudah kirim bukti) &amp; <b>Menunggu Bayar</b>. Yang dibatalkan/ditolak disembunyikan.
            </p>
            <label className="flex items-center gap-2 text-xs text-muted select-none cursor-pointer">
              <input
                type="checkbox"
                checked={showAllTopups}
                onChange={(e) => setShowAllTopups(e.target.checked)}
              />
              Tampilkan semua (termasuk ditolak/dibatalkan)
            </label>
          </div>
          <div className="space-y-2">
            {sortedTopups.map((t) => {
              const u = users.find((x) => x.id === t.user_id);
              const st = STATUS_LABELS[t.status] || { text: t.status, cls: 'bg-gray-100 text-gray-600' };
              return (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white border border-sky-100 px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">
                      {u ? `${u.name} (${u.email})` : t.user_id}
                    </p>
                    <p className="text-xs text-muted">
                      +{t.package_quota} kuota · Rp {Number(t.price).toLocaleString('id-ID')} ·{' '}
                      {new Date(t.created_at).toLocaleString('id-ID')}
                    </p>
                    {t.note_user && <p className="text-xs italic text-muted mt-0.5">“{t.note_user}”</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${st.cls}`}>{st.text}</span>
                    {t.proof_path && (
                      <button
                        onClick={() => setProofUrl(`${API_BASE_URL}/api/v1/topups/${t.id}/proof-image?token=${encodeURIComponent(getToken() || '')}`)}
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-semibold hover:bg-indigo-100"
                      >
                        Lihat Bukti
                      </button>
                    )}
                    {t.status === 'waiting_confirmation' && (
                      <>
                        <button
                          onClick={() => reviewTopup(t.id, 'approve')}
                          disabled={busy}
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-500 text-white text-xs font-semibold hover:bg-emerald-600 disabled:opacity-50"
                        >
                          Setujui
                        </button>
                        <button
                          onClick={() => reviewTopup(t.id, 'reject')}
                          disabled={busy}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-semibold hover:bg-rose-50 disabled:opacity-50"
                        >
                          Tolak
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-orange-100 bg-brand-50/30 p-4 text-sm text-muted flex flex-wrap items-center justify-between gap-2">
          <span>Tidak ada permintaan top-up yang perlu dikonfirmasi.</span>
          <label className="flex items-center gap-2 text-xs text-muted select-none cursor-pointer">
            <input type="checkbox" checked={showAllTopups} onChange={(e) => setShowAllTopups(e.target.checked)} />
            Tampilkan semua (termasuk ditolak/dibatalkan)
          </label>
        </div>
      )}
    </section>

      {proofUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/60 grid place-items-center p-4"
          onClick={() => setProofUrl(null)}
        >
          <div className="bg-white rounded-2xl max-w-lg w-full p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <p className="font-semibold text-sm">Bukti Pembayaran</p>
            <img src={proofUrl} alt="Bukti pembayaran" className="w-full rounded-xl border border-orange-100" />
            <button
              onClick={() => setProofUrl(null)}
              className="w-full rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold py-2.5"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

    </div>
  );
}

