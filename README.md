# WA Manager

WA Manager adalah **controller Node.js** untuk mengelola banyak device WhatsApp berbasis **Baileys + PM2**, lengkap dengan:

- database SQLite (default) atau MySQL sebagai source of truth
- multi-user: owner + satu shared user per device
- API token + scope
- PM2 lifecycle untuk proses device
- Baileys session per device
- message queue + idempotency
- webhook per device + HMAC
- log & audit terstruktur
- media storage
- retensi log/media/audit
- backup database
- frontend React + Tailwind

## Struktur proyek

Hanya ada **dua bagian**: backend di root repo, frontend di `/Frontend`.

```text
src/                    # BACKEND (root repo)
  server.js             # entry point controller
  config/ db/ middleware/ routes/ services/ utils/
  device/               # proses WhatsApp per-device (Baileys), dijalankan PM2
    server.js           # entry point proses device
    session.js routes.js config.js controller.js
test/                   # test otomatis controller
Frontend/               # FRONTEND React + Vite + Tailwind
  src/
  vite.config.ts
storage/                # data runtime (sessions, media, backups, logs, DB)
mockup/                 # arsip mockup awal
scripts/                # smoke test & utilitas
deploy/                 # contoh config Nginx/Caddy
docs/                   # dokumentasi teknis
ecosystem.config.js     # PM2 ecosystem untuk controller
.env                    # env backend (root)
package.json            # dependency backend (controller + Baileys)
ROADMAP.md
```

Satu device = satu proses `src/device/server.js` = satu koneksi WhatsApp.
Controller mem-proxy QR/pairing/kirim ke proses device dan menerima laporan pesan
masuk/ACK lewat endpoint internal. Semua dependency backend (Express, PM2, Baileys)
ada di `package.json` root.

## Cara cepat menjalankan

### 1. Backend (root)

```bash
cp .env.example .env
npm install
npm run dev
```

Backend jalan di:

```text
http://localhost:3000
```

Health check:

```bash
curl http://localhost:3000/api/v1/health
```

### 2. Frontend (`/Frontend`)

```bash
cd Frontend
npm install
npm run dev
```

Frontend jalan di:

```text
http://localhost:5173
```

Frontend sudah proxy `/api` ke `http://localhost:3000`. Atau dari root:
`npm run dev:web`. Alamat backend bisa diganti lewat `Frontend/.env`
(`VITE_PROXY_TARGET` untuk dev, `VITE_API_BASE_URL` untuk build).

### 3. WhatsApp per-device (Baileys)

Tidak perlu install terpisah — kode & dependency ada di backend root
(`src/device/`). Proses dijalankan otomatis oleh controller lewat PM2 saat
menekan **Start** di Dashboard. Untuk dev manual: `npm run dev:device`
(lihat `.env.device.example`).

### 4. Test & smoke test

Test otomatis controller (Node built-in test runner):

```bash
npm test
```

Smoke test endpoint (controller harus jalan):

```bash
npm run smoke
```

### 5. Jalankan controller via PM2 (opsional)

```bash
npm run pm2:start
npm run pm2:save
```

### 6. Deploy produksi

Panduan lengkap (PM2 + Nginx/Caddy + HTTPS + backup): lihat `docs/DEPLOY.md`.
Contoh config siap pakai ada di `deploy/`.

## Dokumentasi

- `docs/BACKEND.md`
- `docs/FRONTEND.md`
- `docs/KOMUNIKASI.md` — konsep komunikasi backend ↔ frontend ↔ device
- `docs/WEBHOOK.md` — panduan webhook keluar (event, signature, retry, contoh kode)
- `docs/RUN.md`
- `docs/DEPLOY.md`
