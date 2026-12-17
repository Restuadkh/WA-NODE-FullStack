# WA Manager — Timeline & Roadmap

> Versi: 1.0  
> Dibuat: 15 Des 2026  
> Status saat ini: **backend inti berjalan, frontend masih mockup**  
> Asumsi: 1 developer, sekitar 10–15 jam/minggu. Bisa dipangkas kalau full-time atau ada bantuan frontend/backend paralel.

---

## 1. Ringkasan Tujuan

WA Manager adalah **controller Node.js** untuk mengelola banyak proses WhatsApp Baileys lewat **PM2**, dengan:

- database sebagai source of truth config device,
- restore otomatis device saat controller startup,
- multi-user: 1 user bisa punya banyak device, 1 device maksimal **owner + 1 shared user**,
- monitoring PM2 **dan** koneksi WhatsApp (QR/pairing) secara terpisah,
- riwayat pesan + status ACK + media,
- webhook per device dan webhook controller,
- log terstruktur + audit,
- frontend React + Tailwind + shadcn/ui,
- dokumentasi REST API untuk integrasi pihak ke-3.

---

## 2. Status Saat Ini

### Selesai

- [x] Mockup Dashboard / Device
  - tabel device, filter, tab akses
  - Add/Edit/Share/Delete dummy
  - status PM2 vs koneksi WA dipisah
  - modal QR Code & Pairing Code
- [x] Mockup Riwayat Pesan
  - chat view + table view
  - incoming/outgoing
  - `REST API` vs `PESAN MURNI`
  - status `pending / terkirim / diterima / terbaca`
  - image/video/audio/file
  - composer + Pesan Baru modal
- [x] Mockup Logs
  - 114 dummy log
  - kategori PM2 / Baileys / Pesan / Webhook / Audit
  - filter + expand detail
- [x] Mockup Pengaturan
  - Profil, Users, Webhook, Controller/PM2, Storage, Keamanan, Sistem
- [x] Mockup API Docs
  - endpoints, webhook guide, contoh kode, error codes
  - API Tester & simulasi webhook
- [x] Komponen alert bersama `mockup/ui-alert.js`
  - toast error/success/info/warning
  - modal konfirmasi pengganti `confirm()`

### Belum dimulai

- [ ] Full migrasi React + shadcn/ui
- [x] Realtime log tail (SSE)
- [~] Hardening + testing menyeluruh
  - [x] security headers (helmet)
  - [x] rate limit API + login
  - [x] smoke test endpoint (`scripts/smoke-test.mjs`)
  - [x] ecosystem PM2 (`ecosystem.config.js`)
  - [x] unit/integration test otomatis (`test`, `npm test`)
  - [ ] stress test multi-device
  - [x] reverse proxy + HTTPS (panduan `docs/DEPLOY.md` + `deploy/`)

### Sedang berjalan

- [x] Frontend React dasar
  - Vite + React + TS + Tailwind
  - Login
  - Dashboard device lengkap: tabs, search, stats, detail, sharing
  - Aksi proses per device: Start / Stop / Restart + badge OWNER/SHARED
  - Modal WhatsApp + QR/pairing
  - Riwayat pesan chat/table + media preview + kirim media
  - Logs realtime + expand detail JSON + tab kategori
  - Settings lengkap: profil, users, token, controller, storage, security, sistem
  - API Docs dasar
- [x] Backend/API dasar
  - Express + error envelope
  - health endpoint
  - auth JWT
- [x] Database & schema
  - users, devices, api_tokens, messages, message_jobs, logs, audit_logs
- [x] Auth & role enforcement dasar
  - admin/member
  - owner/shared
  - API token + scope
- [x] PM2 lifecycle
  - start/stop/restart/status
- [x] Baileys adapter per device
  - QR nyata
  - pairing code
  - session path per device
- [x] Message queue + media
  - antrean + worker
  - kirim text/media
  - idempotency
- [x] Webhook per device
  - HMAC signature
  - retry + backoff
- [x] Logs & audit endpoint
  - filter device, level, source, kategori
  - audit admin-only
- [x] Retensi log/media
- [x] Backup endpoint

---

## 3. Keputusan Awal yang Perlu Dikunci

Sebelum Phase 1, putuskan hal ini supaya tidak berubah di tengah jalan:

| Keputusan | Rekomendasi |
|---|---|
| Database | **SQLite** untuk MVP (single controller). Postgres kalau mau multi-instance. |
| ORM/query | `better-sqlite3` untuk simplicity, atau Prisma kalau mau migrasi rapi. |
| Backend framework | Express atau Fastify. Express lebih familiar untuk adapt repo existing. |
| Auth | Session/JWT + password hash (`bcrypt`/`argon2`). |
| Role | `Admin` dan `Member`. |
| Akses device | Owner + maksimal 1 shared user. |
| Shared user | Boleh monitor + WA connect + start/stop/restart. Tidak boleh edit/share/delete. |
| Admin override | Admin lihat semua device, tapi edit config tetap mengikuti owner kecuali ditentukan superadmin. |
| Session WA | Disimpan per device, path: `storage/sessions/<device-id>`. |
| Media | Disimpan per device, path: `storage/media/<device-id>`. |
| Token device/webhook | Enkripsi di DB, masking di log/UI. Kunci enkripsi disimpan di env, bukan di DB. |
| API token integrasi | **Wajib MVP.** Token Bearer terpisah dari session login UI, punya scope & rate limit sendiri. |
| Format error | Satu envelope standar: `{ error: { code, message, details } }`. |
| Message queue | Wajib ada sejak awal agar status `pending` & retry tidak dobel kirim. |

---

## 4. Timeline Ringkas

| Minggu | Perkiraan Tanggal | Fokus | Milestone |
|---:|---|---|---|
| 1 | 16–22 Des 2026 | Lock desain, schema, API contract | **M0 — Desain final** |
| 2–3 | 23 Des–5 Jan 2027 | Database + Auth + Device CRUD | **M1 — Auth & CRUD device** |
| 3–4 | 30 Des–12 Jan 2027 | PM2 controller & lifecycle | **M2 — PM2 terkendali API** |
| 5–6 | 13–26 Jan 2027 | Baileys adapter per device | **M3 — WA connected** |
| 6–7 | 20 Jan–2 Feb 2027 | Pesan + webhook pipeline | **M4 — Integrasi pihak ke-3** |
| 7–8 | 27 Jan–9 Feb 2027 | Log & audit nyata | **M5 — Troubleshoot via UI** |
| 8–10 | 3–23 Feb 2027 | Migrasi React + shadcn | **M6 — Mockup jadi app** |
| 10–11 | 17 Feb–2 Mar 2027 | Settings + role enforcement | **M7 — Multi-user aman** |
| 11–12 | 24 Feb–9 Mar 2027 | Testing, hardening, deploy | **M8 — MVP produksi** |

> Minggu 3, 6, dan 7 sengaja overlap karena bagian backend saling bergantung.

---

## 5. Roadmap Detail

## Phase 0 — Lock Desain & Struktur Repo  
**Minggu 1 — 16–22 Des 2026**

### Tugas

- Finalisasi permission matrix (sudah dibahas, tinggal disetujui).
- Tulis schema database awal.
- Tulis daftar endpoint final di `docs/api.md`.
- Tentukan struktur folder:

```text
wa-manager/
  src/                 # backend Node (controller + src/device/)
  test/
  Frontend/            # frontend React
  storage/
    sessions/
    media/
  mockup/              # arsip desain (sudah ada)
  docs/
  ROADMAP.md
```

- Inisialisasi git commit pertama untuk mockup + roadmap.
- Siapkan `.env.example`.

### Deliverable

- `docs/schema.md`
- `docs/api-contract.md`
- `.env.example`
- Commit awal rapi

### Done when

Semua keputusan di bagian 3 tidak berubah lagi saat coding mulai.

---

## Phase 1 — Database, Auth & Device CRUD  
**Minggu 2–3 — 23 Des 2026–5 Jan 2027**

### Tugas

Buat tabel minimal:

- `users`
- `devices`
- `messages`
- `logs`
- `audit_logs`
- `app_settings`
- `user_sessions` (kalau pakai session DB)
- `api_tokens` (**MVP** — token untuk integrasi pihak ke-3)
- `messages_queue` / `message_jobs` (**MVP** — antrean & retry pesan)

Field penting `devices`:

```text
id (stable, generated)
name (unique)
pm_name (unique)
number
token_encrypted
port (unique)
webhook1, wbtoken1
webhook2, wbtoken2
auto_start
owner_user_id
shared_with_user_id (nullable)
created_at, updated_at
```

Endpoint awal:

```text
POST   /api/v1/auth/login
POST   /api/v1/auth/logout
GET    /api/v1/auth/me

GET    /api/v1/devices            # pagination + filter akses
POST   /api/v1/devices
GET    /api/v1/devices/:id
PATCH  /api/v1/devices/:id
DELETE /api/v1/devices/:id

GET    /api/v1/api-tokens
POST   /api/v1/api-tokens          # generate, scope, expiry
DELETE /api/v1/api-tokens/:id      # revoke

GET    /health                     # controller + DB + PM2 daemon
```

Field penting `api_tokens`:

```text
id
user_id
name
token_hash (bukan token mentah)
scopes                  # messages:send, devices:read, logs:read, ...
device_scope            # nullable = semua device yang bisa diakses user
expires_at (nullable)
last_used_at
revoked_at
created_at
```

Bootstrap:

- migrasi DB otomatis saat start,
- seed user **admin pertama** via CLI/migrasi,
- validasi env wajib saat startup,
- error response memakai envelope standar.

Validasi:

- nama device unik
- port unik
- `pm_name` unik
- `shared_with_user_id` maksimal 1 dan tidak sama dengan owner
- penyesuaian role: owner / shared / admin

Middleware:

```text
requireAuth
requireAdmin
requireApiToken
requireScope('messages:send')
canAccessDevice
parsePagination
```

### Deliverable

- Backend jalan di `localhost:3000`
- Login & CRUD device bisa dipakai
- Token/password tidak tersimpan plaintext

### Done when

User Admin bisa buat user, buat device, generate API token, dan user lain belum bisa mengakses device yang bukan miliknya. `/health` juga sudah bisa dipanggil.

---

## Phase 2 — PM2 Controller & Lifecycle  
**Minggu 3–4 — 30 Des 2026–12 Jan 2027**

### Tugas

Integrasi PM2 programmatic:

```js
pm2.start({
  name: device.pm_name,
  cwd: projectPath,
  script: 'src/server.js',
  env: {
    PORT: device.port,
    TOKEN: decrypt(device.token_encrypted),
    NAMADEVICE: device.name,
    NO_WA: device.number,
    WEBHOOK1: device.webhook1,
    WBTOKEN1: device.wbtoken1,
    WEBHOOK2: device.webhook2,
    WBTOKEN2: device.wbtoken2,
    DEVICE_ID: device.id,
  },
});
```

Endpoint:

```text
POST /api/v1/devices/:id/start
POST /api/v1/devices/:id/stop
POST /api/v1/devices/:id/restart
GET  /api/v1/devices/:id/process
GET  /api/v1/status/:deviceId
```

Fitur:

- start/stop/restart via PM2 API
- `pm_id`, `pid`, CPU, RAM, uptime
- capture `stdout/stderr` ke DB + file
- restore `auto_start` saat controller boot
- guard port conflict & `pm_name` duplicate sebelum start
- **PM2 daemon handling**: start daemon kalau belum jalan, connect ke daemon existing kalau sudah ada
- **config reload**: perubahan port/token/webhook/autoStart memicu restart proses device
- generated ID stabil (`nanoid`/UUID) untuk `id` & `pm_name`
- event PM2 → audit log

### Done when

Klik Start di mockup/API benar-benar muncul sebagai proses PM2, dan restart controller tidak menghilangkan device yang `auto_start`.

---

## Phase 3 — Adapter Baileys per Device  
**Minggu 5–6 — 13–26 Jan 2027**

### Tugas

Privat repo `salman0ansari/whatsapp-api-nodejs` sudah archived, jadi:

- fork/salin kode yang relevan,
- **pin commit/versi** dependency Baileys karena repo upstream archived,
- sesuaikan env multi-device,
- sesuaikan webhook 1 + 2,
- sesuaikan session path per device,
- restore session Baileys saat controller/device restart.

Endpoint koneksi:

```text
GET  /api/v1/devices/:id/wa/status
POST /api/v1/devices/:id/wa/qr
POST /api/v1/devices/:id/wa/pairing
POST /api/v1/devices/:id/wa/logout
```

Event yang ditangkap:

- `connection.update`
- `qr`
- `pairing code`
- `messages.upsert`
- `message.update` / ACK
- `presence.update`
- `groups`

Status WA terpisah dari PM2:

```text
disconnected | connecting | waiting_qr | pairing | connected | logged_out
```

Keamanan:

- QR & pairing code hanya untuk owner/shared device
- QR/pairing tidak disimpan permanen
- session dienkripsi atau minimal dibatasi permission folder

### Done when

Satu device bisa scan QR / pairing, terkoneksi, dan controller menampilkan status `connected` selain status PM2 `online`.

---

## Phase 4 — Pipeline Pesan & Webhook  
**Minggu 6–7 — 20 Jan–2 Feb 2027**

### Tugas

Endpoint kirim:

```text
POST /api/v1/messages/text
POST /api/v1/messages/image
POST /api/v1/messages/video
POST /api/v1/messages/audio
POST /api/v1/messages/file
GET  /api/v1/messages/:id
GET  /api/v1/messages?deviceId=&direction=&source=&status=&page=&limit=

POST /api/v1/media/upload           # multipart / base64 / URL
GET  /api/v1/media/:id              # auth + device scope

POST /api/v1/webhooks/test          # kirim payload dummy ke webhook1/2
```

Field status:

```text
pending → sent → delivered → read
failed
```

Source:

```text
rest_api | pesan_murni
```

Media:

- simpan file ke storage
- simpan metadata: path, MIME, ukuran, caption
- hindari payload besar di log
- validasi MIME & max ukuran upload

Antrean & idempotency (**wajib**):

- worker `message_jobs` untuk status `pending`
- retry + backoff, dead-letter setelah gagal permanen
- mapping `id internal ↔ wa_message_id` untuk ACK
- flush antrean saat device reconnect
- `idempotencyKey` agar retry tidak dobel kirim

Webhook:

```text
POST webhook1
POST webhook2
```

Event:

```text
messages.upsert
message.status
connection.open
connection.close
device.error
user.share
controller.restore
```

Fitur webhook:

- HMAC SHA-256 `X-WA-Signature`
- retry + backoff
- timeout
- disable setelah N failure
- log attempt & HTTP status
- endpoint test untuk cek status, latency, dan signature sebelum pakai pesan nyata

Global webhook (admin) juga aktif di phase ini.

### Done when

Aplikasi pihak ke-3 bisa kirim REST API, menerima webhook status, dan halaman Riwayat Pesan menampilkan data nyata.

---

## Phase 5 — Log & Audit Nyata  
**Minggu 7–8 — 27 Jan–9 Feb 2027**

### Tugas

Sumber log:

- PM2 stdout/stderr
- Baileys events
- API request/response ringkas
- webhook delivery
- controller/audit

Struktur log:

```json
{
  "time": "2026-04-15T12:40:22Z",
  "level": "INFO",
  "source": "baileys",
  "category": "baileys",
  "deviceId": "d1",
  "message": "Connection closed: 428",
  "detail": {}
}
```

Fitur:

- level `INFO/WARN/ERROR/DEBUG`
- filter device, source, level, waktu
- pagination `page/limit` atau cursor untuk endpoint log
- live tail via WebSocket/SSE
- **auth WebSocket/SSE**: sertakan token & cek `canAccessDevice` sebelum subscribe
- rotasi & retensi
- masking token, nomor, QR/pairing code
- audit user: login, add/edit/delete, start/stop, share/unshare

### Done when

Halaman Logs tidak lagi pakai dummy, dan masalah device bisa didiagnosa tanpa membuka terminal.

---

## Phase 6 — Migrasi Mockup ke React  
**Minggu 8–10 — 3–23 Feb 2027**

### Tugas

Setup:

```text
Vite + React + TypeScript
Tailwind
shadcn/ui
react-router
tanstack-query / swr
```

Halaman:

1. Dashboard/Device
2. Riwayat Pesan
3. Logs
4. Pengaturan
5. API Docs

Komponen yang diport:

- sidebar & layout
- stat cards
- device table + tabs akses
- modal Add/Edit/Share/Delete
- modal QR/Pairing
- chat composer + attachment
- log expand detail
- toast + confirm dari `ui-alert.js` → `sonner` + shadcn `AlertDialog`
- API Tester

Realtime:

- WA status
- PM2 status
- log tail
- ACK pesan

Gunakan WebSocket atau SSE. SSE lebih sederhana untuk log; WebSocket lebih fleksibel untuk multi-event.

### Done when

Semua mockup punya padanan React yang tersambung ke API backend.

---

## Phase 7 — Settings & Role Enforcement  
**Minggu 10–11 — 17 Feb–2 Mar 2027**

### Tugas

Implementasi matrix akses:

- Admin: semua tab Settings
- Member: `Profil` + `Preferensi Saya` saja
- Owner: edit/share/delete device miliknya
- Shared: monitor + WA connect + start/stop/restart

UI:

- role switcher untuk dummy/testing
- tab admin disembunyikan atau dikunci
- badge role di header
- empty state kalau user tidak punya device
- tab **API Token**: generate, lihat scope, revoke, copy token sekali saat dibuat
- tombol backup/export/import tersambung ke endpoint nyata

Endpoint backup:

```text
POST /api/v1/backup
GET  /api/v1/backup/latest
POST /api/v1/restore
```

Backend tetap jadi penegak akhir:

```text
requireAdmin()
requireApiToken()
requireScope()
canAccessDevice(deviceId)
```

### Done when

Coba login sebagai member tidak bisa membuka/menembak endpoint admin, walaupun URL diketik manual.

---

## Phase 8 — Testing, Hardening & Deploy  
**Minggu 11–12 — 24 Feb–9 Mar 2027**

### Tugas

Testing:

- unit: validasi port/name/token + scope API token
- integration: auth + permission + CRUD
- PM2: start/stop/restart/restore + config reload
- Baileys: QR/pairing/logout + session restore
- webhook: retry & signature + endpoint test
- message: ACK progression + retry antrean + idempotency
- media: upload/get + validasi ukuran/MIME

Stress:

- 10–20 device awal
- pantau RAM/CPU
- log rotation
- session restore setelah restart

Hardening:

- rate limit login **dan per API token**
- session timeout
- enkripsi token + rotasi kunci enkripsi
- masking log
- backup/restore DB + enkripsi file export
- env validation saat startup

Deploy:

- controller jalan sebagai layanan PM2/systemd
- reverse proxy Nginx/Caddy
- HTTPS
- backup harian
- README & API docs final

### Done when

MVP bisa dipakai harian dan restart aman.

---

## 6. Critical Path

```text
Lock desain
  → DB + Auth + Device CRUD
    → PM2 Controller
      → Baileys Adapter
        → Pesan + Webhook
          → Log & Audit
            → React UI
              → Role Enforcement
                → Test & Deploy
```

Jika ada keterlambatan, yang **tidak boleh dadakan** adalah:

1. schema device & relasi user,
2. permission matrix + scope API token,
3. cara PM2 menyimpan `env`,
4. session path per device,
5. format log & webhook,
6. format error & antrean pesan.

---

## 7. Prioritas MVP

### Harus ada di MVP

- auth + role
- **API token + scope + rate limit** untuk integrasi
- device CRUD
- PM2 start/stop/restart/restore + daemon handling + config reload
- QR/pairing per device + session restore
- kirim & terima pesan teks
- **antrean pesan, retry, mapping `wa_message_id`, idempotency**
- status ACK
- **endpoint upload/get media**
- webhook per device + endpoint test
- **format error standar**
- **health endpoint + seed admin pertama**
- log dasar
- UI React minimal
- API docs

### Boleh menyusul

- kirim video/audio/file lanjutan kalau waktu mepet
- webhook global
- audit export
- backup UI
- theme/dark mode
- broadcast/scheduler

---

## 8. Improvisasi Setelah MVP

Backlog sambil jalan:

- [ ] Token per device & short-lived token (basic token sudah di MVP)
- [ ] Webhook replay & idempotency dashboard lanjutan
- [ ] Broadcast & scheduler pesan
- [ ] Template pesan
- [ ] Group/chat labeling
- [ ] Notifikasi admin via WhatsApp/email
- [ ] Webhook replay dari UI
- [ ] Audit export
- [ ] Session encryption at rest
- [ ] Retention otomatis
- [ ] PWA/mobile-friendly
- [ ] Analytics: pesan masuk/keluar per hari
- [ ] Multi-instance controller kalau scale
- [ ] Dark mode
- [ ] Role tambahan: `viewer`, `operator`, `superadmin`

---

## 9. Ritme Kerja Harian

Saran ritme 1 developer:

```text
Senin     : backend kecil + schema/endpoint
Selasa    : backend lanjutan
Rabu      : integrasi (PM2/Baileys/webhook)
Kamis     : frontend/UI
Jumat     : test manual + catatan bug
Sabtu     : optional, eksperimen/improvisasi
Minggu    : istirahat / evaluasi minggu depan
```

Tiap akhir minggu, tulis:

```text
- Yang selesai
- Yang blocking
- Keputusan baru
- Target minggu depan
```

---

## 10. Aturan Perubahan

Kalau ada fitur baru saat pengerjaan:

1. Masuk ke backlog dulu, jangan langsung coding.
2. Cek apakah mengubah schema/API contract.
3. Kalau mengubah schema → wajib dicatat di `docs/schema.md`.
4. Kalau mengubah endpoint → wajib update `docs/api-contract.md` dan `mockup/api-docs.html`.
5. Kalau mengubah permission → wajib update matrix di roadmap ini dan mockup role.

---

## 11. Milestone Ringkas

| Milestone | Nama | Tanggal Perkiraan |
|---|---|---|
| M0 | Desain & contract final | 22 Des 2026 |
| M1 | Auth + CRUD device | 5 Jan 2027 |
| M2 | PM2 terkendali API | 12 Jan 2027 |
| M3 | WA connected per device | 26 Jan 2027 |
| M4 | Integrasi pihak ke-3 | 2 Feb 2027 |
| M5 | Troubleshoot via UI | 9 Feb 2027 |
| M6 | Mockup jadi app React | 23 Feb 2027 |
| M7 | Multi-user aman | 2 Mar 2027 |
| M8 | MVP produksi | 9 Mar 2027 |
