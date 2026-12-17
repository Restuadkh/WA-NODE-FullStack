import { useEffect, useState } from 'react';
import { api } from '../lib/api';

type User = {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'member';
  status: 'active' | 'inactive' | 'pending';
  createdAt?: string;
  updatedAt?: string;
};

export default function UserManagement() {
  const [users, setUsers] = useState<User[]>([]);
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'member' });
  const [editing, setEditing] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ items: User[] }>('/api/v1/users');
      setUsers(res.items);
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

  const pendingUsers = users.filter((u) => u.status === 'pending');

  return (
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

      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="bg-[#FFFBF8] text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-5 py-3">Nama</th>
              <th className="px-4 py-3">Email</th>
              <th className="px-4 py-3">Role</th>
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
  );
}
