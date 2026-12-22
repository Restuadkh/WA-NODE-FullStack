import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, setToken } from '../lib/api';

type LoginResponse = {
  token: string;
  user: { id: string; name: string; email: string; role: string };
};

export default function Login() {
  const navigate = useNavigate();
  const [email, setEmail] = useState('admin@wa.local');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const data = await api<LoginResponse>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password })
      });
      setToken(data.token);
            navigate('/app');
    } catch (err: any) {
      setError(err.message || 'Login gagal');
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
          <h1 className="text-2xl font-extrabold mt-4">Masuk ke WA Manager</h1>
          <p className="text-sm text-muted mt-1">Gunakan akun admin atau member.</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block">
            <span className="text-sm font-semibold">Email</span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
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
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Masukkan password"
              autoComplete="current-password"
              className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
              required
            />
          </label>

          {error && <p className="text-sm text-rose-600">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-brand-500 hover:bg-brand-600 text-white font-semibold py-3 shadow-soft disabled:opacity-60"
          >
            {loading ? 'Memproses...' : 'Masuk'}
          </button>

          <p className="text-center text-sm text-muted">
            Belum punya akun?{' '}
            <Link to="/register" className="font-semibold text-brand-600 hover:text-brand-700">
              Daftar
            </Link>
          </p>
        </form>
      </div>
    </div>
  );
}
