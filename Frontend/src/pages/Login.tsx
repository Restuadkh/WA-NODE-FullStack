import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, setToken } from '../lib/api';

type LoginResponse = {
  token: string;
  user: { id: string; name: string; email: string; role: string };
};

type GoogleUrlResponse = {
  enabled: boolean;
  url: string;
  redirectUri: string;
};

export default function Login() {
  const navigate = useNavigate();
  const [email, setEmail] = useState('admin@wa.local');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);

  // Tangani: (1) callback Google mengembalikan #token=...  (2) callback SPA ?code=...
  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const tokenFromHash = hash.get('token');
    if (tokenFromHash) {
      setToken(tokenFromHash);
      const next = hash.get('next') || '/app';
      window.history.replaceState({}, '', window.location.pathname);
      navigate(next, { replace: true });
      return;
    }

    const qs = new URLSearchParams(window.location.search);
    const googleErr = qs.get('google_error');
    if (googleErr) {
      setError(googleErr);
      window.history.replaceState({}, '', window.location.pathname);
      return;
    }

    const code = qs.get('code');
    if (code) {
      (async () => {
        setGoogleLoading(true);
        setError(null);
        try {
          // redirectUri HARUS sama persis dengan yang dipakai saat minta code
          const redirectUri =
            sessionStorage.getItem('google_redirect_uri') ||
            `${window.location.origin}`; // default cocok untuk GOOGLE_REDIRECT_URI=http://localhost:5173
          const data = await api<LoginResponse>('/api/v1/auth/google/exchange', {
            method: 'POST',
            body: JSON.stringify({ code, redirectUri }),
          });
          setToken(data.token);
          sessionStorage.removeItem('google_redirect_uri');
          window.history.replaceState({}, '', window.location.pathname);
          navigate('/app', { replace: true });
        } catch (err: any) {
          setError(err.message || 'Login Google gagal');
          sessionStorage.removeItem('google_redirect_uri');
          window.history.replaceState({}, '', window.location.pathname);
        } finally {
          setGoogleLoading(false);
        }
      })();
    }
  }, [navigate]);

  async function handleGoogle() {
    setGoogleLoading(true);
    setError(null);
    try {
      const data = await api<GoogleUrlResponse>('/api/v1/auth/google/url');
      // simpan redirectUri dari server agar exchange pakai nilai yang sama persis
      sessionStorage.setItem('google_redirect_uri', data.redirectUri || '');
      window.location.href = data.url;
    } catch (err: any) {
      setError(err.message || 'Google login belum dikonfigurasi.');
      setGoogleLoading(false);
    }
  }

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
            disabled={loading || googleLoading}
            className="w-full rounded-xl bg-brand-500 hover:bg-brand-600 text-white font-semibold py-3 shadow-soft disabled:opacity-60"
          >
            {loading ? 'Memproses...' : 'Masuk'}
          </button>

          <div className="flex items-center gap-3 text-xs text-muted">
            <div className="h-px flex-1 bg-orange-100" />
            <span>atau</span>
            <div className="h-px flex-1 bg-orange-100" />
          </div>

          <button
            type="button"
            onClick={handleGoogle}
            disabled={loading || googleLoading}
            className="w-full rounded-xl border border-orange-200 bg-white hover:bg-brand-50/40 text-ink font-semibold py-3 disabled:opacity-60 flex items-center justify-center gap-3"
          >
            <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.2-.1-2.4-.4-3.5z"/>
              <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/>
              <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/>
              <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.1-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.2-.1-2.4-.4-3.5z"/>
            </svg>
            {googleLoading ? 'Menghubungkan...' : 'Masuk dengan Google'}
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
