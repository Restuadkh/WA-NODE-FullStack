import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getToken } from '../lib/api';

type Plan = {
  id?: string;
  name: string;
  price: string;
  period: string;
  quota: number;
  desc: string;
  features: string[];
  cta: string;
  highlight?: boolean;
};

const DEFAULT_PLANS: Plan[] = [
  { name: 'Gratis', price: 'Rp0', period: '/selamanya', quota: 25, desc: 'Coba dulu, rasakan manfaatnya.', features: ['1 device', 'Kuota 25 blast/API', 'Riwayat pesan', 'Webhook dasar'], cta: 'Mulai Gratis', highlight: false },
  { name: 'Starter', price: 'Rp25rb', period: '/bulan', quota: 150, desc: 'Untuk usaha kecil yang mulai serius.', features: ['2 device', 'Kuota 150/hari', 'Blast bertahap + jeda acak', 'Riwayat pesan 30 hari', 'Dukungan prioritas'], cta: 'Pilih Starter', highlight: false },
  { name: 'Pro', price: 'Rp75rb', period: '/bulan', quota: 500, desc: 'Paling laris untuk toko online & reseller.', features: ['5 device', 'Kuota 500/hari', 'REST API penuh', 'Auto-reply keyword', 'Webhook 2 endpoint', 'Export CSV riwayat', 'Dukungan prioritas'], cta: 'Pilih Pro', highlight: true },
  { name: 'Business', price: 'Rp200rb', period: '/bulan', quota: 2000, desc: 'Untuk operasional skala besar.', features: ['10 device', 'Kuota 2000/hari', 'API + webhook tanpa batas', 'Auto-reply keyword tanpa batas', 'Export CSV riwayat', 'Onboarding & pendampingan'], cta: 'Hubungi Kami', highlight: false },
];

const features = [
  {
    title: 'Multi Device',
    desc: 'Kelola banyak nomor WhatsApp dalam satu dashboard. Setiap nomor berjalan sebagai proses terpisah yang stabil.',
    icon: (
      <>
        <rect x="2" y="3" width="20" height="14" rx="2" />
        <path d="M8 21h8M12 17v4" />
      </>
    )
  },
  {
    title: 'Blast Bertahap',
    desc: 'Kirim pesan ke ratusan kontak dengan jeda acak antar pesan. Bisa dijeda, dilanjutkan, dan dipantau per nomor.',
    icon: (
      <>
        <path d="m3 11 18-5v12L3 13v-2Z" />
        <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" />
      </>
    )
  },
  {
    title: 'REST API & Webhook',
    desc: 'Integrasikan dengan sistem Anda: kirim pesan, terima pesan masuk, dan pantau status via webhook.',
    icon: (
      <>
        <path d="M8 9l-4 3 4 3M16 9l4 3-4 3M13 5l-2 14" />
      </>
    )
  },
  {
    title: 'Riwayat Lengkap',
    desc: 'Semua pesan masuk dan keluar tersimpan rapi, lengkap dengan status terkirim/dibaca dan pencarian.',
    icon: (
      <>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6M16 13H8M16 17H8" />
      </>
    )
  },
  {
    title: 'Auto-Reply Keyword',
    desc: 'Pesan masuk berisi kata kunci tertentu langsung dibalas otomatis — harga, stok, jam buka. Tanpa perlu Anda online 24 jam.',
    icon: (
      <>
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
      </>
    )
  },
  {
    title: 'Export CSV',
    desc: 'Unduh riwayat pesan ke CSV siap Excel. Cocok untuk laporan penjualan, arsip, atau audit.',
    icon: (
      <>
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <path d="M7 10l5 5 5-5" />
        <path d="M12 15V3" />
      </>
    )
  },
  {
    title: 'Antrean Pintar',
    desc: 'Pesan diproses lewat antrean dengan retry otomatis. Kiriman gagal bisa dianalisis dan dikirim ulang sekali klik.',
    icon: (
      <>
        <path d="M4 6h16M4 12h16M4 18h10" />
        <circle cx="19" cy="18" r="1.5" />
      </>
    )
  },
  {
    title: 'Monitoring Real-time',
    desc: 'Pantau CPU, RAM, dan uptime setiap perangkat. Log terstruktur memudahkan troubleshooting.',
    icon: (
      <>
        <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
      </>
    )
  }
];

const tos = [
  'Layanan hanya boleh digunakan untuk komunikasi bisnis yang sah: konfirmasi order, notifikasi transaksi, layanan pelanggan, dan promosi kepada pelanggan yang mengenal bisnis Anda.',
  'Dilarang keras menggunakan layanan untuk spam, penipuan, hoaks, phishing, konten SARA, atau pelanggaran hukum lainnya (termasuk UU ITE).',
  'Pelanggaran berakibat penghentian akun tanpa pengembalian saldo kuota, tanpa pemberitahuan terlebih dahulu.',
  'Nomor WhatsApp adalah milik pengguna. Kami tidak bertanggung jawab atas pemblokiran nomor oleh WhatsApp akibat penggunaan yang melanggar ketentuan mereka.',
  'Kuota blast/API yang sudah terpakai tidak dapat dikembalikan. Sisa kuota tidak dapat diuangkan.',
  'Kami berupaya menjaga ketersediaan layanan, tetapi tidak menjamin layanan bebas gangguan. Layanan disediakan "sebagaimana adanya".'
];

function DashboardLink({ className, children }: { className?: string; children: React.ReactNode }) {
  return getToken() ? (
    <Link to="/app" className={className}>
      {children}
    </Link>
  ) : (
    <Link to="/login" className={className}>
      {children}
    </Link>
  );
}

export default function Landing() {
  const navigate = useNavigate();
  const [plans, setPlans] = useState<Plan[]>(DEFAULT_PLANS);
  // Google redirect kembali ke root (/?code=...) -> teruskan ke /login untuk ditukar jadi token.
  useEffect(() => {
    const qs = window.location.search;
    if (qs.includes('code=') || qs.includes('google_error=')) {
      navigate('/login' + qs + window.location.hash, { replace: true });
    }
  }, [navigate]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/v1/pricing');
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data?.item?.plans) && data.item.plans.length) {
          setPlans(data.item.plans);
        }
      } catch {
        /* fallback to defaults */
      }
    })();
  }, []);
  return (
    <div className="min-h-[100dvh] bg-[#FFF8F3] text-ink">
      {/* Nav */}
      <header className="sticky top-0 z-30 border-b border-orange-100/70 bg-white/85 backdrop-blur">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 text-white grid place-items-center shadow-soft">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-5 h-5">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
            </span>
            <div>
              <p className="font-extrabold leading-tight tracking-tight">WA Manager</p>
              <p className="text-[10px] text-muted leading-tight">WhatsApp Gateway Multi Device</p>
            </div>
          </div>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-muted">
            <a href="#fitur" className="hover:text-brand-600">Fitur</a>
            <a href="#harga" className="hover:text-brand-600">Harga</a>
            <a href="#tos" className="hover:text-brand-600">Ketentuan</a>
          </nav>
          <DashboardLink className="px-4 py-2 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold shadow-soft transition">
            Masuk / Daftar
          </DashboardLink>
        </div>
      </header>

      {/* Hero */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-14 sm:pt-20 pb-14 text-center">
        <p className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-brand-100/70 text-brand-700 text-xs font-bold uppercase tracking-wider">
          <span className="w-1.5 h-1.5 rounded-full bg-brand-500" />
          WhatsApp Gateway Indonesia
        </p>
        <h1 className="mt-5 text-3xl sm:text-5xl font-extrabold tracking-tight leading-tight max-w-3xl mx-auto">
          Kelola banyak nomor WhatsApp,
          <span className="text-brand-500"> kirim blast, dan integrasi API</span> dalam satu dashboard
        </h1>
        <p className="mt-5 text-muted text-sm sm:text-base max-w-2xl mx-auto leading-relaxed">
          WA Manager menghubungkan nomor WhatsApp Anda via QR sekali scan. Kirim notifikasi order, blast promo,
          dan terima pesan pelanggan lewat REST API & webhook — dengan antrean yang aman dan monitoring lengkap.
        </p>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <Link
            to="/register"
            className="px-6 py-3.5 rounded-2xl bg-brand-500 hover:bg-brand-600 text-white text-sm sm:text-base font-bold shadow-soft transition"
          >
            Daftar Gratis
          </Link>
          <DashboardLink className="px-6 py-3.5 rounded-2xl bg-white border border-orange-200 text-sm sm:text-base font-bold text-brand-700 hover:bg-brand-50 transition">
            Buka Dashboard
          </DashboardLink>
        </div>
        <p className="mt-4 text-xs text-muted">Tanpa kartu kredit · Paket Gratis 25 pesan · Aktivasi manual oleh admin</p>

        {/* Mock preview */}
        <div className="mt-12 max-w-4xl mx-auto rounded-3xl border border-orange-100 bg-white shadow-soft p-3 sm:p-5 text-left">
          <div className="flex items-center gap-1.5 pb-3 px-1">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-300" />
            <span className="w-2.5 h-2.5 rounded-full bg-amber-300" />
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-300" />
            <span className="ml-3 text-[10px] sm:text-xs text-muted">wa-manager — dashboard</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
            {[
              ['Total Device', '12', 'text-brand-600'],
              ['Running', '10', 'text-emerald-600'],
              ['Terkirim Hari Ini', '847', ''],
              ['Antrean', '23', 'text-amber-500']
            ].map(([label, value, color]) => (
              <div key={label} className="rounded-2xl bg-[#FFFBF8] border border-orange-100 p-3 sm:p-4">
                <p className="text-[10px] sm:text-xs text-muted">{label}</p>
                <p className={`text-lg sm:text-2xl font-extrabold mt-1 ${color}`}>{value}</p>
              </div>
            ))}
          </div>
          <div className="mt-3 rounded-2xl bg-[#FFFBF8] border border-orange-100 p-3 sm:p-4 space-y-2.5">
            {[
              ['+62 812-3456-7890', 'Pesanan #10231 sudah dikirim. Terima kasih!', 'read'],
              ['+62 813-9876-5432', 'Stok produk sudah ready kak, silakan dicek ya.', 'delivered'],
              ['+62 878-1122-3344', 'Promo akhir bulan! Diskon 20% semua varian.', 'sent']
            ].map(([num, text, status]) => (
              <div key={num} className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-semibold truncate">{num}</p>
                  <p className="text-[10px] sm:text-xs text-muted truncate">{text}</p>
                </div>
                <span
                  className={`shrink-0 px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-bold ${
                    status === 'read'
                      ? 'bg-emerald-50 text-emerald-600'
                      : status === 'delivered'
                        ? 'bg-sky-50 text-sky-600'
                        : 'bg-brand-50 text-brand-600'
                  }`}
                >
                  {status}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Fitur */}
      <section id="fitur" className="border-t border-orange-100/70 bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-14 sm:py-20">
          <div className="text-center max-w-2xl mx-auto">
            <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight">Semua yang Anda butuhkan</h2>
            <p className="mt-3 text-muted text-sm sm:text-base">
              Dibangun untuk operasional harian: stabil, terpantau, dan siap diintegrasikan.
            </p>
          </div>
          <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
            {features.map((f) => (
              <div key={f.title} className="rounded-3xl border border-orange-100 bg-[#FFFBF8] p-5 sm:p-6 shadow-card">
                <span className="w-11 h-11 rounded-2xl bg-brand-50 text-brand-600 grid place-items-center">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-5.5 h-5.5 w-5 h-5">
                    {f.icon}
                  </svg>
                </span>
                <h3 className="mt-4 font-bold">{f.title}</h3>
                <p className="mt-1.5 text-sm text-muted leading-relaxed">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Harga */}
      <section id="harga" className="border-t border-orange-100/70">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-14 sm:py-20">
          <div className="text-center max-w-2xl mx-auto">
            <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight">Harga jujur, mulai gratis</h2>
            <p className="mt-3 text-muted text-sm sm:text-base">
              Kuota dipakai untuk kirim blast dan pesan via API. Chat manual lewat HP tidak terpotong.
            </p>
          </div>
          <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5">
            {plans.map((p) => (
              <div
                key={p.name}
                className={`relative rounded-3xl border p-5 sm:p-6 flex flex-col ${
                  p.highlight
                    ? 'border-brand-400 bg-white shadow-soft ring-1 ring-brand-200'
                    : 'border-orange-100 bg-white shadow-card'
                }`}
              >
                {p.highlight && (
                  <span className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-brand-500 text-white text-[10px] font-bold uppercase tracking-wider">
                    Terlaris
                  </span>
                )}
                <h3 className="font-extrabold text-lg">{p.name}</h3>
                <p className="text-xs text-muted mt-0.5">{p.desc}</p>
                <p className="mt-4">
                  <span className="text-3xl font-extrabold tracking-tight">{p.price}</span>
                  <span className="text-xs text-muted">{p.period}</span>
                </p>
                <p className="mt-1 text-xs font-semibold text-brand-700">Kuota {p.quota} pesan/hari</p>
                <ul className="mt-4 space-y-2 text-sm text-muted flex-1">
                  {p.features.map((f) => (
                    <li key={f} className="flex items-start gap-2">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="w-4 h-4 mt-0.5 text-emerald-500 shrink-0">
                        <path d="m5 13 4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                      {f}
                    </li>
                  ))}
                </ul>
                <Link
                  to="/register"
                  className={`mt-6 block text-center px-4 py-3 rounded-2xl text-sm font-bold transition ${
                    p.highlight
                      ? 'bg-brand-500 hover:bg-brand-600 text-white shadow-soft'
                      : 'bg-brand-50 hover:bg-brand-100 text-brand-700'
                  }`}
                >
                  {p.cta}
                </Link>
              </div>
            ))}
          </div>
          <p className="mt-6 text-center text-xs text-muted max-w-2xl mx-auto">
            Aktivasi akun dilakukan manual oleh admin setelah pendaftaran (biasanya &lt; 24 jam) untuk menjaga layanan
            tetap aman dari penyalahgunaan. Top-up kuota tambahan tersedia setelah akun aktif.
          </p>
        </div>
      </section>

      {/* ToS */}
      <section id="tos" className="border-t border-orange-100/70 bg-white">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-14 sm:py-20">
          <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-center">Syarat & Ketentuan</h2>
          <p className="mt-3 text-muted text-sm sm:text-base text-center">
            Dengan mendaftar dan menggunakan WA Manager, Anda menyetujui ketentuan berikut.
          </p>
          <ol className="mt-8 space-y-4">
            {tos.map((t, i) => (
              <li key={i} className="flex gap-3.5 rounded-2xl border border-orange-100 bg-[#FFFBF8] p-4 sm:p-5">
                <span className="shrink-0 w-7 h-7 rounded-xl bg-brand-500 text-white grid place-items-center text-xs font-extrabold">
                  {i + 1}
                </span>
                <p className="text-sm text-muted leading-relaxed">{t}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* CTA akhir */}
      <section className="border-t border-orange-100/70">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-14 sm:py-20 text-center">
          <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight">Siap mengotomatiskan WhatsApp Anda?</h2>
          <p className="mt-3 text-muted text-sm sm:text-base">Daftar sekarang, paket Gratis tersedia tanpa biaya.</p>
          <Link
            to="/register"
            className="mt-7 inline-block px-8 py-4 rounded-2xl bg-brand-500 hover:bg-brand-600 text-white text-base font-bold shadow-soft transition"
          >
            Daftar Gratis
          </Link>
        </div>
      </section>

      <footer className="border-t border-orange-100/70 bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-muted">
          <p>© {new Date().getFullYear()} WA Manager. Seluruh hak cipta.</p>
          <p>Tidak berafiliasi dengan WhatsApp / Meta Platforms, Inc.</p>
        </div>
      </footer>
    </div>
  );
}
