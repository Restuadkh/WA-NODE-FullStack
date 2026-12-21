# Runbook — Menjalankan WA Manager

## 1. Persiapan

Pastikan sudah terinstall:

- Node.js 20 atau lebih baru
- npm
- PM2 global atau via project (opsional tapi disarankan)
- Git

Cek versi:

```bash
node -v
npm -v
```

## 2. Install dependencies

### Backend

```bash
# jalankan dari root repo
npm install
```

### Frontend

```bash
cd Frontend
npm install
```

### WhatsApp per-device

Kode & dependency ada di backend root (`src/device/` + `package.json` root),
jadi tidak perlu install terpisah. `npm run install:all` hanya menjalankan
`npm install` di root dan di `Frontend`.

## 3. Setup backend controller

Masuk ke folder controller:

```bash
# jalankan dari root repo
```

Salin environment:

```bash
cp .env.example .env
```

Isi minimal:

```text
PORT=3000
APP_SECRET=ganti-dengan-secret-yang-panjang-dan-acak
# Database: pilih salah satu.
DB_CLIENT=sqlite
DB_PATH=storage/controller.db
# DB_CLIENT=mysql
# DB_HOST=127.0.0.1
# DB_PORT=3306
# DB_USER=wa_manager
# DB_PASSWORD=rahasia
# DB_NAME=wa_manager
SUPERADMIN_EMAIL=admin@wa.local
SUPERADMIN_PASSWORD=rahasia123
WA_PROJECT_PATH=.
WA_SCRIPT_PATH=src/server.js
SESSION_TTL=12h
MEDIA_MAX_SIZE=26214400
RETENTION_LOG_DAYS=30
RETENTION_AUDIT_DAYS=90
RETENTION_MEDIA_DAYS=30
DISABLE_RETENTION=0
TRUST_PROXY=1
RATE_LIMIT_MAX=300
LOGIN_RATE_MAX=20
```

Jalankan backend:

```bash
npm run dev
```

### Opsi database: SQLite atau MySQL

Controller mendukung dua database lewat `DB_CLIENT` di `.env`:

- **SQLite (default)** — `DB_CLIENT=sqlite`, data di file `DB_PATH`
  (default `storage/controller.db`). Cocok untuk single-server, tanpa install
  database tambahan. Endpoint `/api/v1/system/backup` hanya untuk mode ini.
- **MySQL / MariaDB** — `DB_CLIENT=mysql`, butuh **MySQL 8.0.13+** atau
  **MariaDB 10.4+**. Isi `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`,
  `DB_NAME` (alias `MYSQL_*` juga diterima). Database `DB_NAME` dibuat otomatis
  bila belum ada; skema & superadmin di-seed saat start. Backup memakai
  `mysqldump` di server database (endpoint backup file `.db` akan menolak
  dengan `BACKUP_UNSUPPORTED`).

Contoh `.env` MySQL:

```dotenv
DB_CLIENT=mysql
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=wa_manager
DB_PASSWORD=rahasia
DB_NAME=wa_manager
```

Skema & data tidak dipindah otomatis saat mengganti `DB_CLIENT`. Untuk
memindahkan data SQLite ke MySQL, gunakan skrip migrasi bawaan:

```bash
# 1. Backup SQLite (wajib)
cp storage/controller.db "storage/backups/controller-$(date +%F-%H%M).db"

# 2. Isi kredensial MySQL di .env (DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME).
#    DB_CLIENT boleh tetap sqlite; skrip migrasi selalu memakai MySQL.
# 3. Cek dulu jumlah baris sumber (tidak menyentuh MySQL)
npm run migrate:mysql -- --dry-run

# 4. Hentikan controller agar tidak ada data baru masuk
pm2 stop wa-manager-controller

# 5. Salin semua tabel ke database MySQL (dibuat otomatis bila belum ada)
npm run migrate:mysql

# 6. Ubah .env -> DB_CLIENT=mysql, lalu start lagi controller
pm2 start wa-manager-controller
```

Catatan migrasi:

- Skrip `scripts/migrate-sqlite-to-mysql.js` menyalin seluruh tabel aplikasi
  dalam satu transaksi dan memverifikasi jumlah baris di akhir.
- Database MySQL tujuan harus kosong. Jika ingin menimpa isi database yang
  sudah ada, jalankan `npm run migrate:mysql -- --force` (**menghapus semua
  data di tabel aplikasi MySQL tujuan**).
- File media/session di `storage/` tidak ikut dipindah (tetap di disk yang
  sama).
- `APP_SECRET` jangan diubah; token device/API di database dienkripsi dengan
  secret tersebut.
- Setelah pindah ke MySQL, data baru masuk ke MySQL. Rollback cukup
  mengembalikan `DB_CLIENT=sqlite` + restore file backup SQLite, tetapi data
  yang dibuat selama mode MySQL tidak otomatis kembali.
- Backup MySQL memakai `mysqldump` (endpoint backup `.db` hanya untuk SQLite).

Atau production:

```bash
npm start
```

Backend jalan di:

```text
http://localhost:3000
```

Cek health:

```bash
curl http://localhost:3000/api/v1/health
```

## 4. Setup frontend

Masuk ke folder frontend:

```bash
cd Frontend
npm install
```

Jalankan frontend:

```bash
npm run dev
```

Frontend jalan di:

```text
http://localhost:5173
```

Alamat backend bisa diubah lewat `Frontend/.env` (lihat `Frontend/.env.example`):

```dotenv
# Dipakai saat dev: target proxy `/api` (default http://localhost:3000)
VITE_PROXY_TARGET=http://192.168.1.10:3000

# Dipakai saat build/runtime browser: alamat absolut backend.
# Kosongkan jika frontend & backend satu origin / di-proxy reverse proxy.
VITE_API_BASE_URL=http://192.168.1.10:3000
```

Setelah mengubah `VITE_API_BASE_URL`, restart `npm run dev` atau build ulang
(`npm run build`) karena nilainya ditanam saat build.

Build production:

```bash
npm run build
npm run preview
```

## 5. Login pertama & pendaftaran user

### Superadmin otomatis
Saat controller dijalankan (`node src/server.js`), sebuah superadmin dibuat otomatis
jika belum ada user dengan email tersebut. Konfigurasi lewat `.env`:

```text
SUPERADMIN_EMAIL=admin@wa.local
SUPERADMIN_PASSWORD=rahasia123
SUPERADMIN_NAME=Super Admin
```

`ADMIN_EMAIL` / `ADMIN_PASSWORD` masih didukung sebagai fallback (kalau `SUPERADMIN_*`
tidak diisi). Seeder hanya jalan kalau email belum ada, jadi aman dijalankan berulang.

> **"Email atau password salah"?**
> Seeder **tidak** mengubah password user yang sudah ada. Kalau kamu mengganti
> `SUPERADMIN_PASSWORD` di `.env` setelah superadmin terlanjur dibuat, password lama
> masih berlaku. Untuk memaksa update, set `RESET_SUPERADMIN=1`, jalankan controller
> sekali (`node src/server.js`), lalu kembalikan ke `0`:
>
> ```text
> RESET_SUPERADMIN=1
> ```
>
> Cek juga kredensial default: `admin@wa.local` / `rahasia123` (atau nilai
> `SUPERADMIN_EMAIL` / `SUPERADMIN_PASSWORD` di `.env`).

### Troubleshooting cepat

- **`secretOrPrivateKey must have a value`** (saat login, HTTP 500) — `APP_SECRET`
  kosong. Controller memuat `.env` dari `backend root` (bukan cwd), jadi pastikan
  file `.env` ada dan `APP_SECRET` terisi. Kalau kosong, controller
  menolak start dengan pesan `APP_SECRET belum diisi`.
- **`Gagal mendekripsi data. APP_SECRET kemungkinan berubah.`** — token device
  dienkripsi dengan `APP_SECRET` lama. Buka **Edit Device** dan isi ulang token WA
  untuk device tersebut.
- **`Project WhatsApp tidak ditemukan di "."`** — set
  `WA_PROJECT_PATH` di `.env` ke folder app Baileys per-device
  (`src/device`, yang berisi `src/server.js`) sebelum menekan Start.
  Pastikan juga `npm install` sudah dijalankan di folder itu.
- **`Proses device tidak bisa dihubungi di port <port>` (`DEVICE_OFFLINE`)** — proses
  PM2 device belum jalan atau crash. Tekan **Start**, lalu cek
  `GET /api/v1/devices/:id/process` dan `pm2 logs <pm-name>`.
- **`unexpected error in 'init queries'` / `Timed Out` / `POST /send -> 500: bad-request`**
  — koneksi Baileys "deaf": socket masih `connected` tapi query tidak jalan dan
  event `close` tidak dikirim. Proses device otomatis mendeteksi ini (watchdog +
  `forceReconnect` saat kirim gagal) dan membalas `DEVICE_NOT_CONNECTED`. Pesan
  **tidak** ditandai gagal — tetap `pending` dan dicoba lagi setelah koneksi pulih.
  Kalau gagal berulang, proses berhenti reconnect dan status device jadi
  `disconnected` dengan catatan **"Perlu pairing ulang."** → klik **Logout** lalu
  pairing ulang. `init queries` timeout sering karena jam server tidak sinkron, jadi
  pastikan waktu sistem benar. Timeout bisa diatur via `WA_QUERY_TIMEOUT_MS` /
  `WA_CONNECT_TIMEOUT_MS` / `WA_KEEPALIVE_MS`.
- **Pesan tetap `pending` lama** — device belum `connected`. Status `pending`
  disengaja: worker menunggu device siap, bukan menggagalkan pesan.

Login:

```http
POST http://localhost:3000/api/v1/auth/login
```

Body:

```json
{
  "email": "admin@wa.local",
  "password": "rahasia123"
}
```

Setelah login, gunakan token:

```http
Authorization: Bearer <token>
```

### Registrasi & approval admin
User baru bisa mendaftar sendiri, tetapi **belum bisa login** sampai admin menyetujui.

```http
POST http://localhost:3000/api/v1/auth/register
```

Body:

```json
{
  "name": "Budi",
  "email": "budi@domain.com",
  "password": "rahasia123"
}
```

Alur status user:

- `pending` — baru mendaftar, menunggu approval. Login ditolak (403 `PENDING_APPROVAL`).
- `active` — disetujui admin, bisa login.
- `inactive` — ditolak / dinonaktifkan, tidak bisa login.

Admin menyetujui atau menolak lewat UI **Settings → Manajemen User**, atau via API:

```http
POST /api/v1/users/:id/approve
POST /api/v1/users/:id/reject
```

Di UI, user `pending` muncul di panel kuning "Menunggu persetujuan admin" dengan tombol
**Setujui** / **Tolak**. Admin juga bisa membuat user langsung (langsung `active`) lewat
form **Tambah User**, dengan memilih role `member` atau `admin`.

## 5b. Arsitektur WhatsApp per-device

Satu device = satu proses Node (dijalankan PM2) = satu koneksi WhatsApp. Controller
**tidak** memegang koneksi Baileys; ia hanya mem-proxy permintaan dan menyimpan data.

```text
Dashboard/Browser
      │  HTTP + JWT
      ▼
Controller (backend root, port 3000)
      │  HTTP lokal + X-Device-Token (proxy /wa/status,qr,pairing,logout, send)
      ▼
Proses device (src/device, 127.0.0.1:<port device>)
      │  Baileys
      ▼
WhatsApp
```

- Controller memanggil proses device lewat `http://127.0.0.1:<port>`.
- Proses device melapor balik ke controller lewat endpoint internal
  (`/api/v1/internal/messages/incoming`, `/messages/status`, `/events`) memakai
  header `X-Device-Token` (token device yang sama).
- Pesan masuk & ACK ditulis controller ke DB; webhook dikirim controller
  (retry + `X-WA-Signature`).
- Media pesan masuk disimpan proses device ke `storage/media/<device-id>/`.
- Device yang ditandai **auto start** otomatis dijalankan lagi saat controller boot.

Tombol **Start/Stop/Restart** di Dashboard mengontrol proses PM2 device ini.
QR/pairing diambil dari proses device lewat proxy, jadi tidak ada dua koneksi ke
akun WA yang sama.

## 6. Menjalankan controller dengan PM2

Karena controller sendiri bertugas mengelola PM2, controller biasanya cukup dijalankan dengan `node`.

Kalau ingin controller juga dijaga oleh PM2, gunakan ecosystem file di root repo:

```bash
cd D:\WebApps\Restu\WA-Manager
pm2 start ecosystem.config.js
pm2 save
```

Atau lewat script npm:

```bash
npm run pm2:start
npm run pm2:save
```

Melihat status:

```bash
pm2 status
pm2 logs wa-manager-controller
```

`APP_SECRET` dan variabel rahasia lain tetap dibaca dari file `.env` di `backend root`, bukan dari `ecosystem.config.js`.

## 6b. Smoke test endpoint

Pastikan controller sedang berjalan, lalu jalankan:

```bash
npm run smoke
```

Atau langsung:

```bash
node scripts/smoke-test.mjs
```

Script ini menguji:

- health
- login (sukses + password salah)
- `/auth/me`
- daftar device
- users shareable
- logs
- status retensi
- create device + validasi port duplikat
- status proses PM2
- patch device
- proteksi tanpa token (401)
- delete device

Env opsional:

```bash
BASE_URL=http://localhost:3000
ADMIN_EMAIL=admin@wa.local
ADMIN_PASSWORD=rahasia123
```

## 6c. Test otomatis

Test integrasi + unit controller (Node built-in test runner, tidak perlu service
eksternal — memakai DB sementara):

```bash
npm test
```

Atau langsung di folder controller:

```bash
# jalankan dari root repo
npm test
```

Menguji: crypto, health, login, RBAC user, CRUD device + validasi unik, akses
device owner/shared, scope API token, enqueue pesan + idempotency, users
shareable, logs, dan audit trail.

## 7. Menjalankan frontend production

Build:

```bash
cd Frontend
npm run build
npm run preview
```

Kalau ingin dipakai di server, frontend hasil build biasanya di-serve lewat Nginx/Caddy dan API backend di-proxy ke `http://localhost:3000`. Alternatif tanpa reverse proxy: isi `VITE_API_BASE_URL=http://host-backend:3000` di `Frontend/.env` sebelum `npm run build` (backend sudah mengaktifkan CORS).

Panduan deploy produksi lengkap (PM2 + Nginx/Caddy + HTTPS + backup):
`docs/DEPLOY.md`, dengan contoh config di `deploy/`.

## 8. Struktur storage

```text
storage/
  sessions/<device-id>/      # session Baileys per device
  media/<device-id>/         # media pesan
  backups/                   # backup SQLite
  controller.db              # database utama
```

## 9. Backup dan retensi

Backup manual:

```http
POST http://localhost:3000/api/v1/system/backup
```

Lihat daftar backup:

```http
GET http://localhost:3000/api/v1/system/backup/list
```

Jalankan retensi manual:

```http
POST http://localhost:3000/api/v1/system/retention/run
```

Status retensi:

```http
GET http://localhost:3000/api/v1/system/retention/status
```

## 10. Troubleshooting cepat

### Port 3000 sudah dipakai

Cek proses:

```bash
netstat -ano | findstr :3000
```

Atau di PowerShell:

```powershell
Get-NetTCPConnection -LocalPort 3000 -State Listen
```

### PM2 tidak terhubung

Cek:

```bash
pm2 status
```

Pastikan daemon PM2 berjalan.

### QR tidak muncul

Cek log device:

```http
GET /api/v1/logs?deviceId=<device-id>
```

Lalu coba generate ulang QR:

```http
POST /api/v1/devices/:id/wa/qr
```

### Media gagal upload

Pastikan:

- ukuran tidak melebihi `MEDIA_MAX_SIZE`
- MIME sesuai tipe yang dikirim
- folder `storage/media/<device-id>` bisa ditulis
