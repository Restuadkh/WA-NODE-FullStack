import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { api, clearToken, type AuthUser } from '../lib/api';

type NavItem = {
  to: string;
  label: string;
  icon: JSX.Element;
};

const navItems: NavItem[] = [
  {
    to: '/',
    label: 'Dashboard',
    icon: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
      </>
    )
  },
  {
    to: '/messages',
    label: 'Riwayat Pesan',
    icon: (
      <>
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        <path d="M8 10h8M8 14h5" />
      </>
    )
  },
  {
    to: '/blast',
    label: 'Blast',
    icon: (
      <>
        <path d="m3 11 18-5v12L3 13v-2Z" />
        <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" />
      </>
    )
  },
  {
    to: '/jobs',
    label: 'Antrian Jobs',
    icon: (
      <>
        <path d="M4 6h16M4 12h16M4 18h10" />
        <circle cx="19" cy="18" r="1.5" />
      </>
    )
  },
  {
    to: '/logs',
    label: 'Logs',
    icon: (
      <>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6M16 13H8M16 17H8" />
      </>
    )
  },
  {
    to: '/settings',
    label: 'Pengaturan',
    icon: (
      <>
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 1-2.1-.27l-.13-.13a2 2 0 0 0-2.83 0l-.31.31a2 2 0 0 0 0 2.83l.13.13a2 2 0 0 1 .27 2.1l-.09.15a2 2 0 0 1-1.74 1H2a2 2 0 0 0-2 2v.44a2 2 0 0 0 2 2h.18a2 2 0 0 1 1.74 1l.09.15a2 2 0 0 1-.27 2.1l-.13.13a2 2 0 0 0 0 2.83l.31.31a2 2 0 0 0 2.83 0l.13-.13a2 2 0 0 1 2.1-.27l.15.09a2 2 0 0 1 1 1.74V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 1 2.1.27l.13.13a2 2 0 0 0 2.83 0l.31-.31a2 2 0 0 0 0-2.83l-.13-.13a2 2 0 0 1-.27-2.1l.09-.15a2 2 0 0 1 1.74-1H22a2 2 0 0 0 2-2v-.44a2 2 0 0 0-2-2h-.18a2 2 0 0 1-1.74-1l-.09-.15a2 2 0 0 1 .27-2.1l.13-.13a2 2 0 0 0 0-2.83l-.31-.31a2 2 0 0 0-2.83 0l-.13.13a2 2 0 0 1-2.1.27l-.15-.09a2 2 0 0 1-1-1.74V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
      </>
    )
  },
  {
    to: '/api-docs',
    label: 'API Docs',
    icon: (
      <>
        <path d="M4 17l6-6-6-6M12 19h8" />
      </>
    )
  }
];

function Icon({ children }: { children: JSX.Element }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      className="w-5 h-5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      {children}
    </svg>
  );
}

export default function Layout() {
  const navigate = useNavigate();
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    api<{ user: AuthUser }>('/api/v1/auth/me')
      .then((res) => setUser(res.user))
      .catch(() => {
        /* ignore */
      });
  }, []);

  function handleLogout() {
    clearToken();
    navigate('/login');
  }

  const initial = (user?.name || 'U').slice(0, 1).toUpperCase();
  const roleLabel = user?.role === 'admin' ? 'Admin' : 'Member';

  return (
    <div className="min-h-screen bg-[#FFF8F3] text-ink flex">
      <aside className="w-[260px] bg-white/80 backdrop-blur border-r border-orange-100/80 px-5 py-6 flex flex-col sticky top-0 h-screen">
        <div className="flex items-center gap-3 px-2 mb-10">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-brand-400 to-brand-600 text-white grid place-items-center shadow-soft">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="w-6 h-6"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
          </div>
          <div>
            <p className="font-extrabold text-lg leading-tight tracking-tight">WA Manager</p>
            <p className="text-xs text-muted">Node Controller</p>
          </div>
        </div>

        <p className="px-3 text-[11px] font-bold tracking-[0.18em] text-orange-300 mb-3">MENU</p>
        <nav className="space-y-1.5 flex-1">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `flex items-center gap-3 px-4 py-3 rounded-2xl transition ${
                  isActive
                    ? 'bg-brand-50 text-brand-700 font-semibold'
                    : 'text-muted hover:bg-brand-50 hover:text-brand-700'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    className={`w-9 h-9 rounded-xl grid place-items-center ${
                      isActive
                        ? 'bg-brand-500 text-white shadow-sm'
                        : 'bg-orange-50 text-brand-500'
                    }`}
                  >
                    <Icon>{item.icon}</Icon>
                  </span>
                  {item.label}
                </>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="mt-6 p-4 rounded-3xl bg-gradient-to-br from-brand-50 to-orange-100/70 border border-orange-100">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white grid place-items-center text-brand-600 font-bold shadow-sm">
              {initial}
            </div>
            <div className="min-w-0">
              <p className="font-semibold text-sm truncate">{user?.name || 'Memuat...'}</p>
              <p className="text-xs text-muted truncate">{user?.email || '-'}</p>
            </div>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs">
            <span className="px-2.5 py-1 rounded-full bg-white text-brand-700 font-semibold">
              {roleLabel}
            </span>
            <button
              onClick={handleLogout}
              className="text-muted hover:text-brand-700 font-medium"
            >
              Keluar
            </button>
          </div>
        </div>
      </aside>

      <main className="flex-1 min-w-0">
        <Outlet />
      </main>
    </div>
  );
}
