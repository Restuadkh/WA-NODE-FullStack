import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';

export default function Register() {
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await api('/api/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify(form)
      });
      setDone(true);
    } catch (err: any) {
      setError(err.message || 'Pendaftaran gagal');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-[100dvh] bg-[#FFF8F3] grid place-items-center p-4 sm:p-6">
      <div className="w-full max-w-md bg-white rounded-3xl border border-orange-100 shadow-soft p-5 sm:p-8">
        <div className="text-center mb-6">
          <div className="w-14 h-14 mx-auto rounded-3xl bg-gradient-to-br from-brand-400 to-brand-600 text-white grid place-items-center font-bold shadow-soft">
            WA
          </div>
          <h1 className="text-2xl font-extrabold mt-4">Daftar Akun</h1>
          <p className="text-sm text-muted mt-1">
            Akun baru perlu disetujui admin sebelum bisa masuk.
          </p>
        </div>

        {done ? (
          <div className="space-y-5 text-center">
            <div className="rounded-2xl bg-emerald-50 text-emerald-700 text-sm font-semibold px-4 py-4">
              Pendaftaran berhasil. Akun kamu menunggu persetujuan admin.
            </div>
            <button
              onClick={() => navigate('/login')}
              className="w-full rounded-xl bg-brand-500 hover:bg-brand-600 text-white font-semibold py-3 shadow-soft"
            >
              Kembali ke Login
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <label className="block">
              <span className="text-sm font-semibold">Nama</span>
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Nama lengkap"
                autoComplete="name"
                className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                required
              />
            </label>

            <label className="block">
              <span className="text-sm font-semibold">Email</span>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="nama@email.com"
                autoComplete="email"
                className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                required
              />
            </label>

            <label className="block">
              <span className="text-sm font-semibold">Password</span>
              <input
                type="password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="Minimal 6 karakter"
                autoComplete="new-password"
                className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                minLength={6}
                required
              />
              <span className="text-xs text-muted">Minimal 6 karakter.</span>
            </label>

            {error && <p className="text-sm text-rose-600">{error}</p>}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-brand-500 hover:bg-brand-600 text-white font-semibold py-3 shadow-soft disabled:opacity-60"
            >
              {loading ? 'Memproses...' : 'Daftar'}
            </button>

            <p className="text-center text-sm text-muted">
              Sudah punya akun?{' '}
              <Link to="/login" className="font-semibold text-brand-600 hover:text-brand-700">
                Masuk
              </Link>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
