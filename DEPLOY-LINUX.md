# Menjalankan & Menguji 24/7 di Linux (PM2)

Panduan men-deploy dan **menguji** gateway ini di Linux, termasuk arsitektur control + worker
(`WA_ARCH=separated`) dan worker mandiri di PM2 (`WA_WORKER_TRANSPORT=ws`, F6c).
Untuk Windows lihat **[DEPLOY-WINDOWS.md](DEPLOY-WINDOWS.md)**; detail desain worker di
**[ROADMAP-WORKER.md](ROADMAP-WORKER.md)**.

---

## 1. Prasyarat

```bash
node -v        # harus >= 20
npm -v
git --version
pm2 -v         # kalau belum ada: sudo npm i -g pm2
```

Modul native (mis. `sqlite3` untuk tes, `sharp`/libvips untuk media) butuh toolchain build:

```bash
# Debian/Ubuntu
sudo apt-get update
sudo apt-get install -y build-essential python3 make g++

# RHEL/CentOS/Rocky
sudo dnf groupinstall -y "Development Tools"
sudo dnf install -y python3 make gcc-c++
```

---

## 2. Ambil kode & dependensi

```bash
cd /www/wwwroot/WA-NODE-FullStack
git pull origin master
npm ci
```

`.env` minimal:

```env
NODE_ENV=production
PORT=3000
JWT_SECRET=<openssl rand -hex 48>
WHATSAPP_ENABLED=true
RESTORE_SESSIONS_ON_START_UP=true
DB_DIALECT=mysql
```

Build frontend bila belum (disajikan backend, satu port):

```bash
npm run build:frontend
```

---

## 3. Uji otomatis (regresi)

```bash
npm test 2>&1 | tail -20
# ekspektasi: # tests 53   # pass 52   # fail 1
```

Satu-satunya kegagalan yang diketahui adalah **`#16`** (`tandai dibaca` / `markRead`) —
pre-existing, tidak terkait arsitektur worker.

Uji per-file:

```bash
node --test test/worker.test.js       # mode separated (transport ipc)
node --test test/transport.test.js    # codec wire + handshake token ipc/ws + launcher PM2
```

> Tes memakai `DOTENV_CONFIG_PATH` untuk mengarah ke file env yang tidak ada, sehingga
> tidak terpengaruh `.env` produksi Anda.

---

## 4. Smoke `embedded` (perilaku lama)

```bash
# .env: WA_ARCH=embedded  (atau hapus barisnya)
npm start
```

Harapan: log `Mode production (WA_ARCH=embedded)` lalu `Server berjalan di port 3000`.
Hentikan dengan `Ctrl+C`.

---

## 5. Smoke `separated` + transport `ipc`

```bash
WA_ARCH=separated WA_WORKER_TRANSPORT=ipc npm start
```

Harapan: setiap device punya proses anak sendiri (`child_process.fork`); **tidak** ada
aplikasi PM2 baru.

---

## 6. Uji inti F6c — worker mandiri di PM2 (`ws`)

Set di `.env`:

```env
WA_ARCH=separated
WA_WORKER_TRANSPORT=ws
# opsional:
# WA_WORKER_HOST=127.0.0.1
# WA_WORKER_PORT_BASE=41000
# WA_WORKER_PM2_PREFIX=wa-worker-
```

Jalankan:

```bash
pm2 delete all
pm2 start ecosystem.config.js
pm2 save
pm2 list
```

Harapan: `wa-dashboard` + satu app **`wa-worker-<instance_key>`** per device, semuanya `online`.

---

## 7. Verifikasi (inti bug yang diperbaiki)

```bash
# (a) script worker HARUS whatsappWorker.js, bukan server.js
pm2 describe wa-worker-<key> | grep -Ei "script path|status|WA_WORKER_PORT"

# (b) tidak boleh ada EADDRINUSE / log server HTTP di app worker
pm2 logs wa-worker-<key> --lines 60 | grep -Ei "EADDRINUSE|Mode production|Realtime"
#    grep di atas harus KOSONG.
#    yang benar muncul: "Worker WhatsApp siap" dan "worker: server WS siap"
```

Kalau `script path` justru menunjuk `src/server.js`, itu gejala aplikasi PM2 warisan
salah arah — lihat §8 dan §11.

---

## 8. Uji self-heal (simulasi sisa deploy lama yang salah arah)

```bash
# buat app worker palsu yang menunjuk server.js (persis gejala lama)
pm2 delete wa-worker-<key>
pm2 start src/server.js --name wa-worker-<key>

# restart main -> ensureApp seharusnya mendeteksi & membuat ulang
pm2 restart wa-dashboard
sleep 5
pm2 logs wa-dashboard --lines 150 | grep -i "salah arah"
pm2 describe wa-worker-<key> | grep "script path"   # harus jadi whatsappWorker.js
```

Log `Aplikasi PM2 worker salah arah; dibuat ulang` menandakan perbaikan bekerja.

---

## 9. Uji ketahanan restart

```bash
pm2 restart wa-dashboard      # worker tetap online; main menyambung ulang, sesi tidak hilang
pm2 restart wa-worker-<key>   # main reconnect otomatis (client WS backoff)
pm2 list
```

---

## 10. Monitoring

```bash
GET /api/status     # publik: { status, arch, workers_total, workers_online }
GET /api/workers    # admin (Bearer JWT): PID, status, online, restarts, uptime, memory_rss per worker
```

Bentuk respons sama di mode `embedded` maupun `separated`.

---

## 11. Troubleshooting

| Gejala | Tindakan |
|---|---|
| `EADDRINUSE :::3000/3100` di app worker | `pm2 describe wa-worker-<key>` → cek `script path`. Bila masih `src/server.js`, bersihkan sekali: `pm2 delete all && pm2 start ecosystem.config.js` |
| `EADDRINUSE 127.0.0.1:41xxx` berulang | Versi main terbaru mem-probe OS, menghentikan proses `whatsappWorker.js` yatim dengan `WA_WORKER_KEY` sama (Linux), lalu memakai port yang benar-benar bebas. Cek sisa proses di luar PM2: `ps -eo pid,cmd | grep whatsappWorker`; matikan yang tidak ada di `pm2 list` (`kill <pid>`), lalu restart main. Pastikan app worker **tidak** `watching: enabled` (`pm2 list`) |
| Worker tidak muncul | Pastikan `WA_ARCH=separated` **dan** `WA_WORKER_TRANSPORT=ws` terbaca: `pm2 env 0 \| grep WA_` |
| Worker keluar terus | `pm2 logs wa-worker-<key> --err`; cek `WA_WORKER_TOKEN`/`JWT_SECRET` cocok dan `WA_WORKER_PORT_BASE` tidak bentrok |
| Sesi WA hilang saat restart main | Normalnya **tidak** hilang; pastikan reconnect client WS berjalan (log main: worker tersambung kembali) |
| Port worker bentrok | `WA_WORKER_PORT_BASE` hanya boleh dipakai satu main; ubah base bila menjalankan lebih dari satu main |

### 11.1 Debug pesan masuk hilang (A–E)

Gejala: device ramai/traffic banyak, **kirim bisa** tetapi sebagian **pesan masuk tidak terekam**.

1. Set di `.env` server: `WA_DEBUG_INCOMING=true` (opsional `BAILEYS_LOG_LEVEL=warn` untuk melihat `Bad MAC`).
2. Restart **main dan semua worker** (env worker diwarisi dari main, jadi worker harus ikut restart):
   ```bash
   pm2 restart wa-dashboard
   pm2 restart 'wa-worker-*'
   ```
3. Amati log dengan `msg_id` yang sama pada setiap tahap:
   ```bash
   pm2 logs wa-dashboard --lines 200 | grep WA_IN
   pm2 logs 'wa-worker-*' --lines 200 | grep WA_IN
   ```
4. Baca di tahap mana `msg_id` berhenti:

| Berhenti di | Artinya |
|---|---|
| tidak ada `A:upsert` | Pesan tidak sampai ke Baileys / gagal dekripsi → cek `BAILEYS_LOG_LEVEL=warn` (`Bad MAC`) |
| `A:upsert` dengan `has_body:false` | Tiba tapi isi gagal didekripsi → sesi Signal perlu di-taut ulang |
| `B:worker-emit` tidak ada | Event tidak dipancarkan instance |
| `C:ws-send` ada tapi `D:main-recv` tidak | Masalah transport/reconnect WS (bukan Baileys) |
| `D:main-recv` ada tapi `E:bridge` tidak | Listener bridge tidak terpasang |
| `E:handle-start` ada, tanpa `E:stored` | Gagal di DB → lihat `E:handle-error` (paling sering: pool MySQL habis saat burst) |
| `E:skip` / `E:dedupe` | Dilewati dengan sengaja (cek `reason`), bukan bug |

5. Setelah selesai, kembalikan `WA_DEBUG_INCOMING=false` dan restart lagi. Debug default **mati** (tanpa biaya).

---

## 12. Bersihkan

```bash
pm2 delete all && pm2 start ecosystem.config.js && pm2 save
```

---

## 13. Catatan arsitektur

- **Satu nomor WhatsApp = tepat satu proses.** Jangan memakai PM2 *cluster mode* untuk main
  maupun worker. `exec_mode: fork`, `instances: 1`.
- `embedded`: seluruh WhatsApp hidup di proses dashboard.
- `separated` + `ipc`: worker = proses anak main; tidak perlu didaftarkan PM2 satu per satu.
- `separated` + `ws`: worker = aplikasi PM2 mandiri (`wa-worker-<key>`), hanya mendengar di
  `WA_WORKER_HOST` (default `127.0.0.1`) dan dihubungi lewat WebSocket. PM2 yang me-restart
  worker; main menyambung ulang otomatis.
- Nginx yang mem-proxy dashboard wajib meneruskan header WebSocket (lihat README).
