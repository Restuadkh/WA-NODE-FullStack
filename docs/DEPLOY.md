# Deploy Produksi — WA Manager

Panduan menaruh WA Manager di server produksi: controller (PM2) + dashboard React
di belakang reverse proxy dengan HTTPS.

## Arsitektur

```text
                 ┌──────────────────────────────────────────┐
   Browser  ──►  │  Nginx / Caddy  (443, HTTPS)             │
                 │   /            -> static frontend (SPA)   │
                 │   /api/*       -> 127.0.0.1:3000          │
                 └───────────────┬──────────────────────────┘
                                 │
                     ┌───────────▼───────────┐
                     │  controller (PM2)      │  port 3000
                     │  Express + SQLite      │
                     └───────────┬───────────┘
                                 │ pm2.start(...)
                     ┌───────────▼───────────┐
                     │  device WhatsApp (Baileys) per device │
                     └───────────────────────────────────────┘
```

Controller mengelola proses PM2 **per device**. Controller sendiri dijaga PM2
lewat `ecosystem.config.js` di root repo.

## 1. Prasyarat server

- Ubuntu 22.04/24.04 (atau distro serupa)
- Node.js 20+ dan npm
- PM2 (`npm i -g pm2`)
- Nginx (atau Caddy)
- Git
- Domain yang sudah mengarah ke IP server (mis. `wa.example.com`)

```bash
sudo apt update
sudo apt install -y nginx git
# Node 20 via NodeSource
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm i -g pm2
```

## 2. Ambil kode & install

```bash
sudo mkdir -p /opt/wa-manager
sudo chown $USER:$USER /opt/wa-manager
git clone <repo-url> /opt/wa-manager
cd /opt/wa-manager

npm run install:all          # install controller + web
```

## 3. Konfigurasi controller

```bash
# jalankan dari root repo
cp .env.example .env
```

Isi `.env` produksi:

```text
PORT=3000
APP_SECRET=<64+ karakter acak, JANGAN pakai contoh>
DB_CLIENT=sqlite
DB_PATH=storage/controller.db
# Atau pakai MySQL 8.0.13+ / MariaDB 10.4+:
# DB_CLIENT=mysql
# DB_HOST=127.0.0.1
# DB_PORT=3306
# DB_USER=wa_manager
# DB_PASSWORD=rahasia
# DB_NAME=wa_manager

SUPERADMIN_EMAIL=admin@domainanda.com
SUPERADMIN_PASSWORD=<password kuat>
SUPERADMIN_NAME=Super Admin

WA_PROJECT_PATH=.
WA_SCRIPT_PATH=src/server.js
SESSION_TTL=12h

MEDIA_MAX_SIZE=26214400

RETENTION_LOG_DAYS=30
RETENTION_AUDIT_DAYS=90
RETENTION_MEDIA_DAYS=30
DISABLE_RETENTION=0

TRUST_PROXY=1
RATE_LIMIT_WINDOW_MS=60000
RATE_LIMIT_MAX=300
LOGIN_RATE_WINDOW_MS=900000
LOGIN_RATE_MAX=20
DISABLE_RATE_LIMIT=0
```

Buat `APP_SECRET` acak:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

> `APP_SECRET` dipakai untuk enkripsi token device (AES-256-GCM).
> Kalau diganti setelah ada device, token device lama tidak bisa didekripsi —
> perlu input ulang token device.

### Pindah database SQLite -> MySQL (opsional)

Jika sebelumnya memakai SQLite dan ingin pindah ke MySQL, setelah kredensial
`DB_*` diisi di `.env`:

```bash
cp storage/controller.db "storage/backups/controller-sebelum-migrasi.db"
npm run migrate:mysql -- --dry-run     # cek jumlah baris sumber
pm2 stop wa-manager-controller          # atau nama proses controller Anda
npm run migrate:mysql                   # salin semua tabel + verifikasi
# ubah DB_CLIENT=mysql di .env, lalu:
pm2 start wa-manager-controller
```

Gunakan `--force` hanya jika ingin mengosongkan tabel aplikasi MySQL tujuan
sebelum menyalin ulang (destruktif). Detail lengkap ada di `docs/RUN.md`.

## 4. Build frontend

```bash
cd /opt/wa-manager
npm run build:web            # hasil: Frontend/dist
sudo mkdir -p /var/www/wa-manager
sudo cp -r Frontend/dist /var/www/wa-manager/web
```

Frontend build hanya butuh API di origin yang sama (`/api`), tidak ada host yang
di-hardcode.

## 5. Jalankan controller dengan PM2

```bash
cd /opt/wa-manager
pm2 start ecosystem.config.js
pm2 save
pm2 startup            # ikuti instruksi yang muncul, lalu:
# sudo env PATH=$PATH:/usr/bin pm2 startup systemd -u $USER --hp $HOME
```

Cek:

```bash
pm2 status
pm2 logs wa-manager-controller --lines 50
curl http://127.0.0.1:3000/api/v1/health
```

## 6. Reverse proxy + HTTPS

Contoh konfigurasi siap pakai ada di `deploy/`:

- `deploy/nginx.wa-manager.conf.example` (Nginx)
- `deploy/Caddyfile.example` (Caddy, HTTPS otomatis)

### Nginx + certbot

```bash
sudo cp deploy/nginx.wa-manager.conf.example /etc/nginx/sites-available/wa-manager
sudo nano /etc/nginx/sites-available/wa-manager      # ganti wa.example.com & path web
sudo ln -s /etc/nginx/sites-available/wa-manager /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx

# HTTPS
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d wa.example.com
```

Poin penting yang sudah diatur di config Nginx:

- `proxy_buffering off` untuk `/api/` — **wajib** agar SSE (streaming log) jalan.
- `client_max_body_size 30m` — selaraskan dengan `MEDIA_MAX_SIZE`.
- `X-Forwarded-*` diteruskan supaya rate limit & IP di controller benar
  (`TRUST_PROXY=1`).

### Caddy (lebih singkat)

```bash
sudo cp deploy/Caddyfile.example /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile     # ganti domain
sudo systemctl reload caddy
```

Caddy mengurus sertifikat otomatis. `flush_interval -1` menggantikan
`proxy_buffering off` untuk SSE.

## 7. Firewall

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

Port `3000` **jangan** dibuka ke publik — cukup diakses reverse proxy lokal.

## 8. Backup & retensi otomatis

Controller sudah punya backup & retensi, tapi backup masih lokal. Tambahkan cron
untuk backup harian + kirim keluar server:

```bash
crontab -e
```

```cron
# Backup DB tiap hari jam 03:00
0 3 * * * cd /opt/wa-manager && curl -fsS -X POST http://127.0.0.1:3000/api/v1/system/backup -H "Authorization: Bearer $BACKUP_TOKEN" >/dev/null 2>&1

# Jalankan retensi tiap hari jam 04:00
0 4 * * * cd /opt/wa-manager && curl -fsS -X POST http://127.0.0.1:3000/api/v1/system/retention/run -H "Authorization: Bearer $BACKUP_TOKEN" >/dev/null 2>&1
```

Buat API token khusus backup di dashboard (Settings → API Token) lalu simpan di
environment cron. Backup tersimpan di `storage/backups/`; sinkronkan folder itu
ke object storage / server lain.

## 9. Update / rilis baru

```bash
cd /opt/wa-manager
git pull
npm run install:all
npm run build:web
sudo rm -rf /var/www/wa-manager/web && sudo cp -r Frontend/dist /var/www/wa-manager/web
pm2 restart wa-manager-controller
```

Proses device per device tidak perlu di-restart saat update controller; sesi
Baileys tetap jalan. Restart controller hanya kalau ada perubahan pada controller
sendiri.

## 10. Rollback

```bash
cd /opt/wa-manager
git log --oneline -5
git checkout <commit-lama>
npm run install:all && npm run build:web
sudo rm -rf /var/www/wa-manager/web && sudo cp -r Frontend/dist /var/www/wa-manager/web
pm2 restart wa-manager-controller
```

Kalau schema DB berubah, pulihkan dari `storage/backups/` sebelum restart.

## 11. Checklist keamanan produksi

- [ ] `APP_SECRET` acak & panjang, disimpan hanya di `.env` (jangan commit).
- [ ] `SUPERADMIN_PASSWORD` kuat, ganti setelah login pertama.
- [ ] HTTPS aktif (redirect 80 → 443).
- [ ] Port `3000` tidak diekspos ke publik.
- [ ] `TRUST_PROXY=1` dan header `X-Forwarded-*` diteruskan proxy.
- [ ] Rate limit aktif (`DISABLE_RATE_LIMIT=0`).
- [ ] Backup harian + retensi berjalan.
- [ ] `pm2 save` + `pm2 startup` agar auto start saat reboot.
- [ ] File `.env`, `storage/*.db`, `storage/sessions/` tidak ikut git (lihat `.gitignore`).

## 12. Catatan Windows

Kalau server produksi memakai Windows:

- Jalankan controller dengan `pm2 start ecosystem.config.js` seperti biasa.
- Gunakan `pm2-installer` atau Task Scheduler untuk auto-start saat boot.
- Untuk reverse proxy pakai IIS + ARR, atau Nginx for Windows (tanpa certbot —
  pakai sertifikat manual / win-acme).
- Perintah `cp`/`rm -rf`/`crontab` diganti padanannya di PowerShell.

## 13. Troubleshooting cepat

| Gejala | Cek |
| --- | --- |
| 502 dari Nginx | `pm2 status`, `curl 127.0.0.1:3000/api/v1/health` |
| Login selalu 429 | naikkan `LOGIN_RATE_MAX` atau cek `TRUST_PROXY`/`X-Forwarded-For` |
| Log realtime tidak muncul | `proxy_buffering off` di location `/api/` |
| Upload media gagal | `client_max_body_size` vs `MEDIA_MAX_SIZE` |
| Sesi WA hilang setelah restart | folder `storage/sessions/` tidak persisten / terhapus |
