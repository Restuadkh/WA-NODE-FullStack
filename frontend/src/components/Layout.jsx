import { useEffect, useMemo, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../auth";
import { useTheme } from "../theme";
import { api } from "../api";

const Icon = ({ d }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

const FONT_KEY = "wa_font_small";
const COLLAPSE_KEY = "wa_sidebar_collapsed";

const initials = (name) =>
  (name || "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || "")
    .join("") || "?";

const ICONS = {
  inbox: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z",
  contacts: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  devices: "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01",
  webhook: "M9 6a3 3 0 1 1 2.83 2.06 5 5 0 0 0-4.2 3.44M15 6a3 3 0 1 1 2.83 2.06 5 5 0 0 1 .4 5.94M9 18a3 3 0 1 1-2.83-2.06A5 5 0 0 1 10.4 10M15 18a3 3 0 1 0 2.83-2.06A5 5 0 0 0 13.6 10M12 3v2M12 19v2",
  users: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  api: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z",
};

export default function Layout() {
  const { user, logout } = useAuth();
  const { theme, setTheme } = useTheme();

  // Mode font kecil (A-) — pilihan tersimpan dan diterapkan ke seluruh halaman.
  const [smallFont, setSmallFont] = useState(() => localStorage.getItem(FONT_KEY) === "1");
  useEffect(() => {
    document.documentElement.classList.toggle("font-small", smallFont);
    localStorage.setItem(FONT_KEY, smallFont ? "1" : "0");
  }, [smallFont]);

  // Sidebar desktop bisa diciutkan menjadi rail ikon; status disimpan.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === "1");
  useEffect(() => {
    localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
  }, [collapsed]);

  // Kunci scroll body pada mode dashboard; scroll internal ditangani .content/.panel.
  useEffect(() => {
    document.body.classList.add("dashboard-mode");
    return () => document.body.classList.remove("dashboard-mode");
  }, []);

  // Sidebar drawer di smartphone: dibuka lewat tombol hamburger di bar atas,
  // ditutup dengan menyentuh backdrop / memilih menu / menekan Esc.
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e) => e.key === "Escape" && setNavOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navOpen]);

  // Badge jumlah device pada menu Devices (dihitung ringan sekali saat mount).
  const [deviceCount, setDeviceCount] = useState(0);
  useEffect(() => {
    api
      .listDevices()
      .then((list) => setDeviceCount(list.length))
      .catch(() => {});
  }, []);

  const navGroups = useMemo(
    () => [
      {
        label: "Menu",
        items: [
          { to: "/dashboard", end: true, icon: ICONS.inbox, label: "Inbox" },
          { to: "/contacts", icon: ICONS.contacts, label: "Kontak" },
          { to: "/devices", icon: ICONS.devices, label: "Devices", badge: deviceCount || null },
        ],
      },
      {
        label: "Lainnya",
        items: [
          { to: "/webhook", icon: ICONS.webhook, label: "Webhook" },
          ...(user?.role === "admin" ? [{ to: "/users", icon: ICONS.users, label: "Pengguna" }] : []),
          { to: "/api-docs", icon: ICONS.api, label: "Dok API" },
        ],
      },
    ],
    [user?.role, deviceCount],
  );

  return (
    <div className={`shell ${collapsed ? "sidebar-collapsed" : ""}`}>
      <header className="topbar">
        <button
          className="btn btn-ghost btn-sm hamburger icon-btn"
          onClick={() => setNavOpen(true)}
          aria-label="Buka menu"
        >
          ☰
        </button>
        <span className="topbar-title">Fokus Gateway</span>
        <button
          type="button"
          className="btn btn-ghost btn-sm icon-btn topbar-theme"
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          title={theme === "dark" ? "Mode terang" : "Mode gelap"}
          aria-label={theme === "dark" ? "Aktifkan mode terang" : "Aktifkan mode gelap"}
        >
          {theme === "dark" ? (
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
            </svg>
          ) : (
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
            </svg>
          )}
        </button>
      </header>

      {navOpen && <div className="backdrop" onClick={() => setNavOpen(false)} />}

      <aside
        className={`sidebar ${navOpen ? "open" : ""}`}
        onClick={(e) => {
          // Tutup drawer setelah menu dipilih (klik di batang nav).
          if (e.target.closest(".nav")) setNavOpen(false);
        }}
      >
        <div className="brand">
          {collapsed ? (
            <button
              type="button"
              className="brand-mark brand-toggle"
              onClick={() => setCollapsed(false)}
              title="Tampilkan menu"
              aria-label="Tampilkan menu"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 20l1.4-4.2A8 8 0 1 1 8.2 18.6z" />
              </svg>
            </button>
          ) : (
            <span className="brand-mark" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 20l1.4-4.2A8 8 0 1 1 8.2 18.6z" />
              </svg>
            </span>
          )}
          <span className="brand-name">Fokus Gateway</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm sidebar-collapse icon-btn"
            onClick={() => setCollapsed(true)}
            title="Sembunyikan menu"
            aria-label="Sembunyikan menu"
          >
            «
          </button>
        </div>

        <nav className="nav" aria-label="Menu utama">
          {navGroups.map((group) => (
            <div className="nav-group" key={group.label}>
              <p className="nav-group-label">{group.label}</p>
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  aria-label={item.label}
                  data-label={item.label}
                  className={({ isActive }) => (isActive ? "nav-link active" : "nav-link")}
                >
                  <Icon d={item.icon} />
                  <span className="nav-label">{item.label}</span>
                  {item.badge ? <span className="nav-badge">{item.badge}</span> : null}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="theme-toggle" role="group" aria-label="Tema tampilan">
            <button
              type="button"
              className={theme === "light" ? "active" : ""}
              onClick={() => setTheme("light")}
              aria-pressed={theme === "light"}
              title="Tema terang"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
              </svg>
              <span>Light</span>
            </button>
            <button
              type="button"
              className={theme === "dark" ? "active" : ""}
              onClick={() => setTheme("dark")}
              aria-pressed={theme === "dark"}
              title="Tema gelap"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
              </svg>
              <span>Dark</span>
            </button>
          </div>

          <div className="profile-card">
            {collapsed ? (
              <button
                type="button"
                className="avatar profile-avatar"
                onClick={() => setCollapsed(false)}
                title="Tampilkan menu"
                aria-label="Tampilkan menu"
              >
                {initials(user?.name)}
              </button>
            ) : (
              <span className="avatar profile-avatar">{initials(user?.name)}</span>
            )}
            <div className="profile-meta">
              <div className="profile-name">{user?.name}</div>
              <div className="profile-role">{user?.email || (user?.role === "admin" ? "Admin" : "Agent")}</div>
            </div>
            <div className="profile-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm icon-btn"
                onClick={() => setSmallFont((v) => !v)}
                title={smallFont ? "Kembalikan ukuran font normal" : "Perkecil ukuran font"}
                aria-label={smallFont ? "Font normal" : "Font kecil"}
              >
                {smallFont ? "A+" : "A−"}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm icon-btn"
                onClick={logout}
                title="Keluar"
                aria-label="Keluar"
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      </aside>

      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}