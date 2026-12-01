import { Link } from "react-router-dom";
import { footerColumns, pages, site, waLink } from "../site";
import { usePageMeta } from "../usePageMeta";

// Fitur inti: apa yang bisa dilakukan pengguna dengan Fokus Gateway.
const features = [
  {
    icon: "📱",
    title: "Multi-Device",
    text: "Tautkan banyak nomor WhatsApp dalam satu dashboard. Pantau status koneksi realtime dan tautkan ulang kapan saja.",
  },
  {
    icon: "💬",
    title: "Inbox Tim Realtime",
    text: "Terima dan balas chat teks, gambar, video, audio, stiker, dokumen, vCard, dan lokasi — bersama tim, secara realtime.",
  },
  {
    icon: "🔌",
    title: "REST API Lengkap",
    text: "Kirim teks, media, stiker, dokumen, vCard, lokasi, dan polling lewat REST API sederhana yang terdokumentasi lengkap.",
  },
  {
    icon: "🔔",
    title: "Webhook Event",
    text: "Terima peristiwa pesan masuk, status pesan, dan koneksi langsung ke sistem Anda — lengkap dengan signature HMAC.",
  },
  {
    icon: "🤖",
    title: "Auto-Reply & Rules",
    text: "Atur balasan otomatis per aturan: kata kunci, jam aktif, dan device tertentu. Chat di luar jam tetap terlayani.",
  },
  {
    icon: "👥",
    title: "Multi-User & Role",
    text: "Role admin dan agent dengan izin per device. Tim mengerjakan chat yang sama tanpa saling menimpa.",
  },
];

const steps = [
  { n: "1", title: "Daftar & Masuk", text: "Admin membuatkan akun untuk Anda. Masuk ke dashboard langsung dari browser." },
  { n: "2", title: "Tautkan Nomor", text: "Pilih mode tautan QR code atau pairing code. Nomor WA Anda jadi gateway dalam hitungan detik." },
  { n: "3", title: "Kirim & Terima", text: "Balas chat dari inbox tim, atau integrasikan API & webhook ke sistem Anda (POS, CRM, bot)." },
];

const plans = [
  {
    name: "Gratis",
    price: "Rp0",
    period: "/bulan",
    tagline: "Uji coba semua fitur",
    features: ["1 device", "Inbox realtime", "Kirim teks & media", "Webhook dasar", "Dukungan via WhatsApp"],
    cta: "Coba Sekarang",
    demo: true,
  },
  {
    name: "Starter",
    price: "Rp25rb",
    period: "/bulan",
    tagline: "Untuk usaha kecil",
    features: ["2 device", "Inbox realtime", "API & webhook", "Auto-reply dasar", "Dukungan prioritas"],
    cta: "Pesan via WhatsApp",
    highlight: false,
  },
  {
    name: "Bisnis",
    price: "Rp75rb",
    period: "/bulan",
    tagline: "Paling populer",
    features: ["5 device", "Semua fitur Starter", "Auto-reply & rules", "Multi-user & role", "Dukungan prioritas"],
    cta: "Pesan via WhatsApp",
    highlight: true,
  },
  {
    name: "Pro",
    price: "Rp150rb",
    period: "/bulan",
    tagline: "Untuk volume besar",
    features: ["Device tanpa batas wajar", "Semua fitur Bisnis", "Prioritas antrian kirim", "Onboarding & migrasi", "Dukungan 12 jam"],
    cta: "Pesan via WhatsApp",
    highlight: false,
  },
];

export default function Home() {
  usePageMeta(pages.home);
  const demoLink = waLink("Halo, saya ingin uji coba Fokus Gateway");

  return (
    <>
      {/* ---------- Hero ---------- */}
      <section className="site-hero-home">
        <div className="site-container site-hero-grid">
          <div>
            <p className="site-eyebrow">WhatsApp Gateway API — Murah & Lengkap</p>
            <h1>
              {pages.home.h1.split("—")[0].trim()} —{" "}
              <span className="site-hero-accent">Fokus Gateway</span>
            </h1>
            <p className="site-lead">
              Kirim &amp; terima pesan WhatsApp lewat API. Kelola banyak nomor, balas chat bersama tim secara
              realtime, dan integrasikan webhook ke sistem Anda — mulai dari <strong>Rp0</strong>.
            </p>
            <div className="site-actions">
              <a className="btn btn-primary" href={demoLink} target="_blank" rel="noreferrer">
                💬 Uji Coba via WhatsApp
              </a>
              <Link className="btn" to="/login">Masuk Dashboard</Link>
              <a className="btn btn-ghost" href="#harga">Lihat Harga</a>
            </div>
            <ul className="site-hero-checklist">
              <li>Gratis untuk uji coba</li>
              <li>Tanpa aplikasi tambahan</li>
              <li>Multi-device</li>
            </ul>
          </div>

          <div className="site-hero-panel" aria-hidden="true">
            <div className="site-hero-panel-head"><span /><span /><span /></div>
            <div className="site-hero-panel-row"><span className="site-dot ok" /> Device 1 — terhubung</div>
            <div className="site-hero-panel-row"><span className="site-dot ok" /> Pesan masuk realtime</div>
            <div className="site-hero-panel-row"><span className="site-dot ok" /> Webhook terkirim (200 OK)</div>
            <div className="site-hero-panel-row"><span className="site-dot ok" /> Auto-reply aktif</div>
            <div className="site-hero-panel-row"><span className="site-dot warn" /> Device 2 — reconnect…</div>
          </div>
        </div>
      </section>

      <div className="site-container site-home-content">
        {/* ---------- Fitur ---------- */}
        <section aria-labelledby="fitur-heading">
          <p className="site-eyebrow">Layanan</p>
          <h2 id="fitur-heading">Satu gateway, semua yang Anda butuhkan</h2>
          <div className="site-feature-grid">
            {features.map((feature) => (
              <article className="site-feature" key={feature.title}>
                <div className="site-feature-icon" aria-hidden="true">{feature.icon}</div>
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
              </article>
            ))}
          </div>
        </section>

        {/* ---------- Cara kerja ---------- */}
        <section aria-labelledby="cara-heading">
          <p className="site-eyebrow">Cara Kerja</p>
          <h2 id="cara-heading">Mulai dalam 3 langkah</h2>
          <div className="site-steps">
            {steps.map((step) => (
              <article className="site-step" key={step.n}>
                <span className="site-step-num">{step.n}</span>
                <div>
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* ---------- Harga ---------- */}
        <section id="harga" aria-labelledby="harga-heading">
          <p className="site-eyebrow">Harga</p>
          <h2 id="harga-heading">Harga murah, tanpa biaya tersembunyi</h2>
          <p className="site-lead">
            Semua paket termasuk inbox realtime, API, dan webhook. Bayar bulanan, naik/turun paket kapan saja.
          </p>
          <div className="site-pricing-grid">
            {plans.map((plan) => (
              <article className={`site-pricing ${plan.highlight ? "site-pricing-hl" : ""}`} key={plan.name}>
                {plan.highlight && <span className="site-pricing-flag">Paling populer</span>}
                <h3>{plan.name}</h3>
                <p className="site-pricing-tagline">{plan.tagline}</p>
                <p className="site-pricing-price">
                  {plan.price}<span>{plan.period}</span>
                </p>
                <ul className="site-pricing-list">
                  {plan.features.map((f) => <li key={f}>{f}</li>)}
                </ul>
                <a
                  className={`btn btn-block ${plan.highlight ? "btn-primary" : ""}`}
                  href={plan.demo ? demoLink : waLink(`Halo, saya ingin berlangganan paket ${plan.name} Fokus Gateway`)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {plan.cta}
                </a>
              </article>
            ))}
          </div>
          <p className="small muted" style={{ marginTop: 12 }}>
            Butuh paket khusus / reseller? <a href={waLink("Halo, saya ingin bertanya tentang paket khusus / reseller")} target="_blank" rel="noreferrer">Chat kami</a>.
          </p>
        </section>

        {/* ---------- Demo CTA ---------- */}
        <section className="site-demo-cta" aria-labelledby="demo-heading">
          <div>
            <h2 id="demo-heading">Ingin lihat dulu sebelum berlangganan?</h2>
            <p>
              Kami siapkan demo gratis. Chat nomor di samping dan tim kami akan menunjukkan dashboard,
              API, dan webhook secara langsung.
            </p>
          </div>
          <a className="btn btn-primary" href={demoLink} target="_blank" rel="noreferrer">
            💬 Demo via WhatsApp
          </a>
        </section>

        {/* ---------- Info penting (disclaimer) ---------- */}
        <section className="site-info-box" aria-labelledby="info-heading">
          <h2 id="info-heading">Informasi penting</h2>
          <p>
            Fokus Gateway adalah layanan independen dan <strong>tidak berafiliasi dengan WhatsApp Meta</strong>.
            Layanan memakai protokol WhatsApp Web sehingga risiko pembatasan nomor tetap ada.
          </p>
          <p className="small muted">
            Untuk pertanyaan seputar layanan, privasi, atau pengajuan refund, gunakan halaman Hubungi Kami.
          </p>
        </section>

        <section aria-labelledby="tautan-heading">
          <h2 id="tautan-heading">Tautan informasi</h2>
          <div className="site-link-grid">
            {footerColumns.flatMap((column) => column.links).map((link) => (
              <Link key={link.label} to={link.to}>{link.label}</Link>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
