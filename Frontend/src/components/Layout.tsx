import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api, clearToken, type AuthUser } from '../lib/api';

type NavItem = {
  to: string;
  label: string;
  icon: JSX.Element;
  adminOnly?: boolean;
};

const navItems: NavItem[] = [
  {
    to: '/app',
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
    to: '/app/messages',
    label: 'Riwayat Pesan',
    icon: (
      <>
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        <path d="M8 10h8M8 14h5" />
      </>
    )
  },
  {
    to: '/app/blast',
    label: 'Blast',
    icon: (
      <>
        <path d="m3 11 18-5v12L3 13v-2Z" />
        <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" />
      </>
    )
  },
  {
    to: '/app/auto-reply',
    label: 'Auto-Reply',
    icon: (
      <>
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
      </>
    )
  },
  {
    to: '/app/jobs',
    label: 'Antrian Jobs',
    icon: (
      <>
        <path d="M4 6h16M4 12h16M4 18h10" />
        <circle cx="19" cy="18" r="1.5" />
      </>
    )
  },
  {
    to: '/app/quota',
    label: 'Kuota Saya',
    icon: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 3" />
      </>
    )
  },
  {
    to: '/app/users',
    label: 'Users',
    adminOnly: true,
    icon: (
      <>
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
      </>
    ),
  },
  {
    to: '/app/logs',
    label: 'Logs',
    icon: (
      <>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6M16 13H8M16 17H8" />
      </>
    )
  },
  {
    to: '/app/settings',
    label: 'Pengaturan',
    icon: (
      <>
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 1-2.1-.27l-.13-.13a2 2 0 0 0-2.83 0l-.31.31a2 2 0 0 0 0 2.83l.13.13a2 2 0 0 1 .27 2.1l-.09.15a2 2 0 0 1-1.74 1H2a2 2 0 0 0-2 2v.44a2 2 0 0 0 2 2h.18a2 2 0 0 1 1.74 1l.09.15a2 2 0 0 1-.27 2.1l-.13.13a2 2 0 0 0 0 2.83l.31.31a2 2 0 0 0 2.83 0l.13-.13a2 2 0 0 1 2.1-.27l.15.09a2 2 0 0 1 1 1.74V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 1 2.1.27l.13.13a2 2 0 0 0 2.83 0l.31-.31a2 2 0 0 0 0-2.83l-.13-.13a2 2 0 0 1-.27-2.1l.09-.15a2 2 0 0 1 1.74-1H22a2 2 0 0 0 2-2v-.44a2 2 0 0 0-2-2h-.18a2 2 0 0 1-1.74-1l-.09-.15a2 2 0 0 1 .27-2.1l.13-.13a2 2 0 0 0 0-2.83l-.31-.31a2 2 0 0 0-2.83 0l-.13.13a2 2 0 0 1-2.1.27l-.15-.09a2 2 0 0 1-1-1.74V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
      </>
    )
  },
  {
    to: '/app/api-docs',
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
      className="w-[1.15rem] h-[1.15rem]"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      {children}
    </svg>
  );
}

function IconMenu() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-5 h-5">
      <path d="M4 6h16M4 12h16M4 18h16" strokeLinecap="round" />
    </svg>
  );
}

function IconClose() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
      <path d="m6 6 12 12M18 6 6 18" strokeLinecap="round" />
    </svg>
  );
}

function IconCollapse({ collapsed }: { collapsed: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
      <path
        d={collapsed ? 'm9 18 6-6-6-6' : 'm15 18-6-6 6-6'}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconLogout() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const COLLAPSE_KEY = 'wa-manager-sidebar-collapsed';

export default function Layout() {
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === '1');

  useEffect(() => {
    api<{ user: AuthUser }>('/api/v1/auth/me')
      .then((res) => setUser(res.user))
      .catch(() => {
        /* ignore */
      });
  }, []);

  useEffect(() => {
    localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0');
  }, [collapsed]);

  // Tutup drawer mobile setiap pindah halaman.
  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  // Kunci scroll body saat drawer mobile terbuka.
  useEffect(() => {
    if (!mobileOpen) return;
    const old = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = old;
    };
  }, [mobileOpen]);

  function handleLogout() {
    clearToken();
    navigate('/login');
  }

  const initial = (user?.name || 'U').slice(0, 1).toUpperCase();
  const roleLabel = user?.role === 'admin' ? 'Admin' : 'Member';

  return (
    <div className="min-h-screen bg-[#FFF8F3] text-ink">
      {/* Topbar khusus mobile / tablet kecil */}
      <header className="lg:hidden sticky top-0 z-30 border-b border-orange-100/80 bg-white/90 backdrop-blur px-3 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="w-10 h-10 shrink-0 grid place-items-center rounded-xl border border-orange-100 bg-white text-brand-700 hover:bg-brand-50"
            aria-label="Buka menu"
          >
            <IconMenu />
          </button>
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-8 h-8 shrink-0 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 text-white grid place-items-center shadow-soft">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
            </span>
            <div className="min-w-0">
              <p className="font-extrabold text-sm leading-tight truncate">WA Manager</p>
              <p className="text-[10px] text-muted leading-tight truncate">Node Controller</p>
            </div>
          </div>
          <div className="w-10 h-10 shrink-0 rounded-xl bg-brand-50 text-brand-700 grid place-items-center text-xs font-extrabold">
            {initial}
          </div>
        </div>
      </header>

      <div className="flex min-h-[calc(100dvh-3.5rem)] lg:min-h-screen">
        {mobileOpen && (
          <button
            type="button"
            aria-label="Tutup menu"
            onClick={() => setMobileOpen(false)}
            className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px] lg:hidden"
          />
        )}

        <aside
          className={`fixed inset-y-0 left-0 z-50 flex h-[100dvh] w-[min(18rem,86vw)] flex-col border-r border-orange-100/80 bg-white/95 backdrop-blur px-3 py-4 shadow-2xl transition-[transform,width] duration-200 lg:sticky lg:top-0 lg:z-30 lg:h-screen lg:translate-x-0 lg:shadow-none ${
            mobileOpen ? 'translate-x-0' : '-translate-x-full'
          } ${collapsed ? 'lg:w-[4.75rem] lg:px-2' : 'lg:w-[16rem] lg:px-4'}`}
        >
          <div className={`flex items-center gap-2 px-1 mb-5 ${collapsed ? 'lg:justify-center' : 'justify-between'}`}>
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 shrink-0 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 text-white grid place-items-center shadow-soft">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-5 h-5">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              </div>
              <div className={`min-w-0 ${collapsed ? 'lg:hidden' : ''}`}>
                <p className="font-extrabold text-base leading-tight tracking-tight truncate">WA Manager</p>
                <p className="text-[10px] text-muted truncate">Node Controller</p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setCollapsed((prev) => !prev)}
              className="hidden lg:grid w-8 h-8 shrink-0 place-items-center rounded-lg border border-orange-100 text-muted hover:bg-brand-50 hover:text-brand-700"
              title={collapsed ? 'Buka sidebar' : 'Tutup sidebar'}
              aria-label={collapsed ? 'Buka sidebar' : 'Tutup sidebar'}
            >
              <IconCollapse collapsed={collapsed} />
            </button>
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="lg:hidden w-8 h-8 shrink-0 grid place-items-center rounded-lg border border-orange-100 text-muted hover:bg-brand-50"
              title="Tutup menu"
              aria-label="Tutup menu"
            >
              <IconClose />
            </button>
          </div>

          <p className={`px-2 text-[10px] font-bold tracking-[0.18em] text-orange-300 mb-2 ${collapsed ? 'lg:hidden' : ''}`}>
            MENU
          </p>
          <nav className="space-y-1 flex-1 overflow-y-auto pr-0.5">
            {navItems
              .filter((item) => !('adminOnly' in item && item.adminOnly) || user?.role === 'admin')
              .map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 px-3 py-2.5 rounded-xl transition text-sm ${
                    collapsed ? 'lg:justify-center lg:px-1.5' : ''
                  } ${
                    isActive
                      ? 'bg-brand-50 text-brand-700 font-semibold'
                      : 'text-muted hover:bg-brand-50 hover:text-brand-700'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <span
                      className={`w-8 h-8 shrink-0 rounded-lg grid place-items-center ${
                        isActive ? 'bg-brand-500 text-white shadow-sm' : 'bg-orange-50 text-brand-500'
                      }`}
                    >
                      <Icon>{item.icon}</Icon>
                    </span>
                    <span className={`truncate ${collapsed ? 'lg:hidden' : ''}`}>{item.label}</span>
                  </>
                )}
              </NavLink>
              ))}
            </nav>

          <div
            className={`mt-4 rounded-2xl border border-orange-100 bg-gradient-to-br from-brand-50 to-orange-100/70 ${
              collapsed ? 'lg:p-1.5 p-3' : 'p-3'
            }`}
          >
            <div className={`flex items-center gap-2.5 ${collapsed ? 'lg:flex-col' : ''}`}>
              <div className="w-8 h-8 shrink-0 rounded-lg bg-white grid place-items-center text-brand-600 text-xs font-bold shadow-sm">
                {initial}
              </div>
              <div className={`min-w-0 flex-1 ${collapsed ? 'lg:hidden' : ''}`}>
                <p className="font-semibold text-xs truncate">{user?.name || 'Memuat...'}</p>
                <p className="text-[10px] text-muted truncate">{user?.email || '-'}</p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                title="Keluar"
                aria-label="Keluar"
                className={`shrink-0 w-7 h-7 place-items-center rounded-lg text-muted hover:bg-white hover:text-brand-700 ${
                  collapsed ? 'lg:grid hidden' : 'hidden'
                }`}
              >
                <IconLogout />
              </button>
            </div>
            <div className={`mt-2 flex items-center justify-between gap-2 text-[10px] ${collapsed ? 'lg:hidden' : ''}`}>
              <span className="px-2 py-0.5 rounded-full bg-white text-brand-700 font-semibold">{roleLabel}</span>
              <button onClick={handleLogout} className="text-muted hover:text-brand-700 font-medium">
                Keluar
              </button>
            </div>
          </div>
        </aside>

        <main className="flex-1 min-w-0 w-full">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
