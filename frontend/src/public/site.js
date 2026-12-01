// Satu sumber kebenaran untuk identitas dan metadata halaman publik.
export const site = {
  name: "Fokus Gateway",
  tagline: "WhatsApp Gateway API untuk Bisnis",
  description:
    "Fokus Gateway adalah layanan WhatsApp gateway: kelola banyak nomor, balas chat bersama tim secara realtime, dan kirim pesan otomatis lewat API & webhook.",
  developer: "Restuadkh",
  effectiveDate: "27 November 2026",
  // TODO: ganti dengan nomor/e-mail resmi Anda sebelum produksi.
  contact: {
    legalName: null,
    address: null,
    email: "cs@fokusgateway.example",
    phone: null,
    // Nomor demo/uji coba & pemesanan (format internasional tanpa "+").
    whatsapp: "6281234567890",
    hours: "Setiap hari, 08.00–21.00 WIB",
  },
};

// Link WhatsApp siap pakai dengan pesan bawaan.
export const waLink = (text = "Halo, saya ingin uji coba Fokus Gateway") =>
  `https://wa.me/${site.contact.whatsapp}?text=${encodeURIComponent(text)}`;

const meta = (path, title, description, h1) => ({ path, title, description, h1 });

export const pages = {
  home: meta(
    "/",
    "Fokus Gateway — WhatsApp Gateway API Murah & Terpercaya",
    "Kirim & terima pesan WhatsApp lewat API. Multi-device, inbox tim realtime, webhook, media lengkap. Uji coba gratis, harga mulai puluhan ribu per bulan.",
    "WhatsApp Gateway untuk bisnis Anda — murah, lengkap, siap pakai",
  ),
  about: meta(
    "/tentang-kami",
    "Tentang Kami — Fokus Gateway",
    "Profil Fokus Gateway: layanan WhatsApp gateway untuk pengelolaan multi-device, inbox tim, dan API pengiriman pesan.",
    "Tentang Fokus Gateway",
  ),
  privacy: meta(
    "/kebijakan-privasi",
    "Kebijakan Privasi — Fokus Gateway",
    "Kebijakan privasi Fokus Gateway mengenai data akun, percakapan WhatsApp, formulir kontak, dan hak data sesuai UU PDP No. 27 Tahun 2022.",
    "Kebijakan Privasi",
  ),
  terms: meta(
    "/syarat-ketentuan",
    "Syarat & Ketentuan — Fokus Gateway",
    "Syarat dan ketentuan penggunaan Fokus Gateway: akun, device, inbox, API pengirim pesan, dan webhook.",
    "Syarat & Ketentuan",
  ),
  refund: meta(
    "/kebijakan-refund",
    "Kebijakan Pengembalian Dana — Fokus Gateway",
    "Kebijakan pengembalian dana Fokus Gateway, termasuk transaksi ganda dan pembayaran gagal namun saldo terpotong.",
    "Kebijakan Pengembalian Dana",
  ),
  cancellation: meta(
    "/kebijakan-pembatalan",
    "Kebijakan Pembatalan — Fokus Gateway",
    "Ketentuan pembatalan langganan dan penghapusan device pada Fokus Gateway serta hubungannya dengan kebijakan refund.",
    "Kebijakan Pembatalan",
  ),
  contact: meta(
    "/hubungi-kami",
    "Hubungi Kami — Fokus Gateway",
    "Hubungi Fokus Gateway via WhatsApp atau formulir kontak untuk demo, pertanyaan layanan, atau pengajuan refund.",
    "Hubungi Kami",
  ),
  faq: meta(
    "/faq",
    "FAQ — Pertanyaan Umum Fokus Gateway",
    "Jawaban atas pertanyaan umum seputar pemesanan, pembayaran, status, pengiriman pesan, refund, dan dukungan Fokus Gateway.",
    "Pertanyaan yang Sering Diajukan",
  ),
  notFound: meta(
    "/404",
    "Halaman Tidak Ditemukan — Fokus Gateway",
    "Halaman yang Anda cari tidak tersedia di Fokus Gateway.",
    "Halaman tidak ditemukan",
  ),
};

export const footerColumns = [
  {
    title: "Layanan",
    links: [
      { to: "/tentang-kami", label: "Tentang Kami" },
      { to: "/hubungi-kami", label: "Kontak & Demo" },
      { to: "/faq", label: "FAQ" },
    ],
  },
  {
    title: "Informasi Legal",
    links: [
      { to: "/kebijakan-privasi", label: "Kebijakan Privasi" },
      { to: "/syarat-ketentuan", label: "Syarat & Ketentuan" },
      { to: "/kebijakan-refund", label: "Kebijakan Refund" },
      { to: "/kebijakan-pembatalan", label: "Kebijakan Pembatalan" },
    ],
  },
  {
    title: "Bantuan",
    links: [
      { to: "/faq", label: "FAQ" },
      { to: "/hubungi-kami", label: "Customer Service" },
    ],
  },
];
