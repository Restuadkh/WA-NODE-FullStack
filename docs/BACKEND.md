# Backend Documentation — WA Manager Controller

## Ringkasan

Backend controller bertanggung jawab atas:

- autentikasi user & API token
- CRUD device
- lifecycle PM2 untuk proses device
- session WhatsApp per device menggunakan Baileys
- antrean pesan + retry + idempotency
- media storage
- webhook per device
- log & audit
- retensi data
- backup database

## Konsep komunikasi

Penjelasan lengkap alur komunikasi frontend ↔ controller ↔ proses device
(REST, JWT/API Token, antrean pesan async, endpoint internal device, SSE, dan
webhook) ada di [`docs/KOMUNIKASI.md`](KOMUNIKASI.md).

Panduan webhook keluar (event, signature `X-WA-Signature`, retry, payload,
contoh verifikasi) ada di [`docs/WEBHOOK.md`](WEBHOOK.md).

## Stack

| Komponen | Teknologi |
|---|---|
| Runtime | Node.js |
| Framework | Express |
| Database | SQLite (`better-sqlite3`, default) atau MySQL/MariaDB (`mysql2`) |
| Auth | JWT + bcrypt |
| Device process | PM2 programmatic |
| WhatsApp | Baileys |
| Upload media | Multer |
| Logging | SQLite tables + SSE |

## Struktur folder backend

```text
backend root/
  src/
    server.js                     # entrypoint Express
    db/index.js                   # adapter database (SQLite/MySQL) + schema + seed admin
    routes/
      health.js                   # health endpoint
      auth.js                     # login/logout/me
      devices.js                  # CRUD device + PM2 action
      wa.js                       # QR, pairing, status, logout
      messages.js                 # text/media/messages
      blast.js                    # campaign blast bertahap
      media.js                    # download media
      webhooks.js                 # webhook test per device
      logs.js                     # logs + log stream (SSE)
      audit.js                    # audit logs
      users.js                    # user management
      tokens.js                   # API token management
      system.js                   # retensi + backup
    middleware/
      auth.js                     # requireAuth, requireAdmin, deviceGuard, scope
    device/                       # proses WhatsApp per-device (Baileys, dijalankan PM2)
      server.js                   # entrypoint proses device
      session.js routes.js config.js controller.js
    services/
      pm2/deviceProcess.js        # PM2 lifecycle
      messages/messageQueue.js    # antrean pesan
      webhook/webhookService.js   # HMAC + retry
      blast/blastService.js       # scheduler blast bertahap via message_jobs
      media/storage.js            # media storage
      logs/logger.js              # logger + SSE bus
      retention/retentionService.js
      backup/backupService.js
    utils/
      errors.js
      crypto.js
```

## Environment variables

Salin dari `.env.example` ke `.env`:

```bash
# jalankan dari root repo
cp .env.example .env
```

| Variable | Fungsi |
|---|---|
| `PORT` | Port backend, default `3000`. |
| `APP_SECRET` | Secret untuk JWT + enkripsi token device. Wajib kuat. |
| `DB_CLIENT` | Pilihan database: `sqlite` (default) atau `mysql` (MariaDB juga bisa). |
| `DB_PATH` | Lokasi file SQLite (dipakai saat `DB_CLIENT=sqlite`), default `storage/controller.db`. |
| `DB_HOST` | Host MySQL (default `127.0.0.1`). Alias: `MYSQL_HOST`. |
| `DB_PORT` | Port MySQL (default `3306`). Alias: `MYSQL_PORT`. |
| `DB_USER` | User MySQL. Alias: `MYSQL_USER`. |
| `DB_PASSWORD` | Password MySQL. Alias: `MYSQL_PASSWORD`. |
| `DB_NAME` | Nama database MySQL (default `wa_manager`, dibuat otomatis bila belum ada). Alias: `MYSQL_DATABASE`. |
| `DB_CONNECTION_LIMIT` | Jumlah koneksi pool MySQL (default `10`). |
| `SUPERADMIN_EMAIL` | Email superadmin yang di-seed saat controller start. |
| `SUPERADMIN_PASSWORD` | Password superadmin yang di-seed. |
| `SUPERADMIN_NAME` | Nama superadmin (default `Super Admin`). |
| `ADMIN_EMAIL` | Fallback email admin kalau `SUPERADMIN_EMAIL` tidak diisi. |
| `ADMIN_PASSWORD` | Fallback password admin kalau `SUPERADMIN_PASSWORD` tidak diisi. |
| `WA_PROJECT_PATH` | Path project proses WhatsApp yang dijalankan PM2 (default `.` = root repo). |
| `WA_SCRIPT_PATH` | Entry script proses WhatsApp (default `src/device/server.js`). |
| `INTERNAL_BASE_URL` | Alamat controller untuk laporan device (default `http://127.0.0.1:<PORT>`). |
| `DEVICE_HTTP_TIMEOUT` | Timeout (ms) controller memanggil endpoint proses device. |
| `WA_LOG_LEVEL` | Level log proses device (`fatal`..`trace`). |
| `SESSION_TTL` | Masa berlaku JWT login. |
| `MEDIA_MAX_SIZE` | Batas ukuran media upload, dalam byte. |
| `RETENTION_LOG_DAYS` | Berapa hari log disimpan. |
| `RETENTION_AUDIT_DAYS` | Berapa hari audit disimpan. |
| `RETENTION_MEDIA_DAYS` | Berapa hari media disimpan. |
| `DISABLE_RETENTION` | Set `1` untuk mematikan scheduler retensi. |
| `DISABLE_MESSAGE_WORKER` | Set `1` untuk mematikan worker antrean pesan. |
| `DISABLE_BLAST_SCHEDULER` | Set `1` untuk mematikan scheduler blast (hanya untuk test). |

## Menjalankan controller

### Development

```bash
# jalankan dari root repo
npm install
npm run dev
```

Backend akan berjalan di:

```text
http://localhost:3000
```

Cek health:

```bash
curl http://localhost:3000/api/v1/health
```

Response contoh:

```json
{
  "status": "ok",
  "db": "up",
  "pm2": "up",
  "uptime": 12,
  "timestamp": "2026-12-16T04:05:47.812Z"
}
```

### Production mode

```bash
# jalankan dari root repo
npm install --omit=dev
npm start
```

Untuk menjaga controller tetap hidup, bisa dijalankan lewat PM2 juga:

```bash
pm2 start npm --name wa-manager-controller -- start
```

## Auth

### Login user UI

```http
POST /api/v1/auth/login
```

Body:

```json
{
  "email": "admin@wa.local",
  "password": "rahasia123"
}
```

Response:

```json
{
  "token": "<jwt>",
  "user": {
    "id": "u_xxx",
    "name": "Admin",
    "email": "admin@wa.local",
    "role": "admin"
  }
}
```

Gunakan header:

```http
Authorization: Bearer <jwt>
```

### API token integrasi

Untuk integrasi pihak ke-3, buat API token dari UI atau endpoint:

```http
POST /api/v1/api-tokens
```

Scope yang tersedia:

```text
messages:send
messages:read
devices:read
devices:control
logs:read
webhook:test
```

API token bersifat scoped dan bisa dibatasi ke device tertentu. Raw token
disimpan terenkripsi (`APP_SECRET`) sehingga pemilik/admin dapat melihat dan
menyalinnya lagi lewat `GET /api/v1/api-tokens/:id/reveal` selama token belum
di-revoke. Token lama yang dibuat sebelum fitur ini tidak bisa dipulihkan; revoke
lalu buat token baru satu kali.

- **Reply / quote** (`replyToId`): kirim `replyToId` berisi ID pesan lokal dari chat yang sama saat memanggil endpoint kirim pesan/media. Pesan yang dikutip disimpan sebagai snapshot (`quoted_wa_message_id`, `quoted_from_me`, `quoted_sender_jid`, `quoted_sender_name`, `quoted_type`, `quoted_body`) dan diterjemahkan menjadi `contextInfo` WhatsApp saat dikirim. Balasan yang masuk dari HP/WA lain juga menangkap `contextInfo.quotedMessage` sehingga kutipannya terlihat di UI.

## Endpoint utama

### Health

```http
GET /api/v1/health
```

### Auth

```http
POST /api/v1/auth/login
POST /api/v1/auth/register
POST /api/v1/auth/logout
GET  /api/v1/auth/me
```

`POST /auth/register` mendaftarkan user baru dengan status `pending`; login baru diizinkan
setelah admin menyetujui (`POST /api/v1/users/:id/approve`).

### Device

```http
GET    /api/v1/devices
POST   /api/v1/devices
GET    /api/v1/devices/:id
PATCH  /api/v1/devices/:id
DELETE /api/v1/devices/:id
```

### PM2 lifecycle

```http
POST /api/v1/devices/:id/start
POST /api/v1/devices/:id/stop
POST /api/v1/devices/:id/restart
GET  /api/v1/devices/:id/process
```

### WhatsApp session per device

```http
GET  /api/v1/devices/:id/wa/status
POST /api/v1/devices/:id/wa/qr
POST /api/v1/devices/:id/wa/pairing
POST /api/v1/devices/:id/wa/logout
```

Status WA:

```text
disconnected | connecting | waiting_qr | pairing | connected | logged_out
```

Session disimpan di:

```text
storage/sessions/<device-id>
```

### Messages

```http
POST /api/v1/messages/text
POST /api/v1/messages/media
GET  /api/v1/messages
GET  /api/v1/messages/:id
```

Kirim text:

```http
POST /api/v1/messages/text
Content-Type: application/json
Authorization: Bearer <token>
```

```json
{
  "deviceId": "d_xxx",
  "number": "6281234567890",
  "text": "Halo dari WA Manager",
  "idempotencyKey": "unique-key-001"
}
```

**Idempotency:** `idempotencyKey` harus unik untuk setiap pesan. Kalau request diulang dengan key, tujuan, isi, media, dan device yang **sama**, API mengembalikan pesan lama dengan `idempotentReplay: true` (tidak membuat/mengirim pesan baru). Kalau key yang sama dipakai untuk tujuan/isi berbeda, API menolak dengan `409 IDEMPOTENCY_CONFLICT` — bukan diam-diam mengembalikan pesan lama. Untuk pesan baru, gunakan key baru atau hilangkan `idempotencyKey`.

**Normalisasi nomor:** field `number` (dan `recipients` blast) menerima berbagai penulisan nomor Indonesia dan otomatis dipetakan ke bentuk kanonik `628...`: `+62812...`, `+62 812-...`, `0812...`, `812...`, `620812...`, `0062812...`. Ini berlaku untuk pengiriman API, chat baru di `/messages`, dan daftar penerima Blast (sehingga variasi nomor yang sama otomatis terdeteksi duplikat). Nomor internasional lain (mis. `+44 ...`) dipertahankan digitnya.

Kirim media:

```http
POST /api/v1/messages/media
Content-Type: multipart/form-data
```

Form field:

```text
deviceId
number
type: image | video | audio | document
caption: optional
idempotencyKey: optional
file
```

Daftar & riwayat pesan:

```http
GET /api/v1/messages?deviceId=<id>&chatId=<jid>&page=1&limit=50
GET /api/v1/messages?chatid=3EB0BD877FF4157C8AB89F
GET /api/v1/messages/3EB0BD877FF4157C8AB89F
GET /api/v1/messages/:id
GET /api/v1/messages/conversations?deviceId=<id>
GET /api/v1/messages/summary?deviceId=<id>
```

**ID pesan / `chatid`:** field `chatid` (alias `waMessageId`) adalah ID pesan WhatsApp format `3EB0...` (`wa_message_id`). Pada response kirim (`202`) nilainya `null` selama status masih `pending`, lalu terisi setelah worker berhasil mengirim. Response kirim juga memuat `chatId`, `jid`, dan `chatid`. Pesan bisa dicari lewat `GET /api/v1/messages?chatid=<id>` atau `GET /api/v1/messages/<id>` (menerima ID internal `m_...` maupun `wa_message_id`). Setiap baris pesan yang dikembalikan juga menyertakan `chatid`, `jid`, dan `from_me`.

**Satu nomor = satu percakapan:** `GET /api/v1/messages/conversations` menggabungkan thread dengan nomor yang sama walau tersimpan dengan JID berbeda (mis. `628xxx@s.whatsapp.net` dan `<lid>@lid` yang sudah dipetakan lewat `lid_map`). `chatId` percakapan hasil gabungan memakai bentuk kanonik `628xxx@s.whatsapp.net`, `count` adalah total gabungan, dan `last` adalah pesan terbaru. Filter `GET /api/v1/messages?chatId=...` menerima JID PN maupun JID `@lid` terkait dan mengembalikan seluruh pesan dalam percakapan gabungan tersebut; balasan (`replyToId`) juga boleh mengutip pesan dari thread LID yang sudah digabung ke nomor yang sama. Grup (`@g.us`) dan newsletter tetap dipisah berdasarkan JID-nya.

Secara default pesan tanpa isi — tidak ada teks, caption, maupun media (mis.
reaction, protocol, atau tipe yang belum didukung) — **tidak ditampilkan** di
ketiga endpoint ini. Tambahkan `includeEmpty=1` untuk debugging.

### Blast (campaign bertahap)

Blast memakai menu `/blast` di frontend (butuh login JWT, hanya admin/owner device). Setiap penerima dimasukkan satu per satu ke `message_jobs` oleh scheduler dengan jeda acak, sehingga bisa dijeda, dilanjutkan, dihentikan, dan status per nomor terlacak (`pending/sent/delivered/read/failed/skipped`).

```http
GET    /api/v1/blast/campaigns?deviceId=&status=&page=&limit=
POST   /api/v1/blast/campaigns              (JSON atau multipart/form-data)
GET    /api/v1/blast/campaigns/:id?limit=1000
PATCH  /api/v1/blast/campaigns/:id          (hanya draft)
GET    /api/v1/blast/contacts?deviceId=     (kontak LID map + grup + percakapan)
POST   /api/v1/blast/campaigns/:id/recipients
POST   /api/v1/blast/campaigns/:id/start
POST   /api/v1/blast/campaigns/:id/pause
POST   /api/v1/blast/campaigns/:id/resume
POST   /api/v1/blast/campaigns/:id/cancel
POST   /api/v1/blast/campaigns/:id/retry-failed

### Jobs (monitoring antrean)
Semua pengiriman tercatat di `message_jobs` dan bisa dipantau/dikirim ulang lewat halaman **Antrian Jobs**.

```text
GET    /api/v1/jobs?deviceId=&status=pending|sent|delivered|read|failed|skipped&q=&page=&limit=
GET    /api/v1/jobs/:id
POST   /api/v1/jobs/:id/retry          # failed/sent/delivered/read/skipped -> pending; pending -> percepat
POST   /api/v1/jobs/:id/skip           # hanya job failed -> skipped (tidak dijalankan lagi)
POST   /api/v1/jobs/retry-failed       # { deviceId? } kirim ulang semua job failed yang bisa diakses
DELETE /api/v1/jobs/:id                # hapus job; pending dibatalkan, final menyimpan riwayat pesan
```

- Respons list berisi `items`, `total`, `summary` (total/pending/sent/delivered/read/failed/skipped), dan `hasMore`.
- Item memuat status job & pesan, nomor, device, `wa_message_id`, `error`, `attempts`, jadwal berikutnya, payload, dan detail media/quote.
- Akses mengikuti device: admin melihat semua, member hanya device miliknya/dibagikan.
- Retry job Blast otomatis mengembalikan `blast_recipients` terkait ke `pending` dan mencatat log `job.retry`.
- `POST /:id/retry` butuh scope `messages:send`; list/detail butuh `messages:read`.
- `POST /:id/skip` hanya untuk job berstatus `failed` (selain itu `409 JOB_NOT_FAILED`). Status job & pesan menjadi `skipped`, penerima Blast terkait ikut `skipped`, dan worker tidak akan memprosesnya lagi karena worker hanya mengambil job `pending`. Job `skipped` hanya kembali ke antrean lewat aksi manual `retry`; retry massal `retry-failed` tidak menyentuh job `skipped`. Aksi tercatat di log `job.skip`.
- `DELETE /:id` butuh scope `messages:send` dan akses device. Job `pending` dibatalkan (pesan pending ikut dihapus, penerima Blast terkait jadi `skipped`); job final (`failed/sent/delivered/read`) hanya dihapus dari antrean dan riwayat pesannya tetap di `messages`. Aksi tercatat di log `job.delete` / `job.cancel_delete`.
POST   /api/v1/blast/campaigns/:id/test     { number }
DELETE /api/v1/blast/campaigns/:id          (draft/canceled/completed)
```

Field utama saat membuat campaign:

```json
{
  "deviceId": "d_xxx",
  "name": "Promo Desember",
  "type": "text",
  "message": "Halo {{nama}}, ada promo spesial untuk Anda.",
  "recipients": [
    { "chatId": "6281234567890@s.whatsapp.net", "name": "Budi" },
    { "chatId": "120363000000000000@g.us", "name": "Grup Promo" }
  ],
  "delayMin": 15,
  "delayMax": 45,
  "dailyLimit": 0,
  "scheduledAt": "2026-12-20T02:00:00.000Z",
  "startNow": true
}
```

- `recipients` juga bisa berupa string (satu baris `nomor,Nama` atau JSON array). Untuk campaign media, kirim multipart/form-data dengan field `file`.
- Variabel pesan: `{{nama}}` / `{{name}}` (fallback nomor) dan `{{nomor}}` / `{{number}}`.
- `startNow: true` langsung menjalankan (jika `scheduledAt` di masa depan, scheduler menunggu waktu itu). `startNow: false` menyimpan draft.
- `delayMin`/`delayMax` dalam detik (1–3600). `dailyLimit` batas kirim per device per hari (UTC), `0` = tanpa batas.
- Pengiriman tetap melewati `message_jobs` dan `messages`, jadi riwayat pesan/status juga muncul di `/messages`.
- Status per penerima mengikuti ACK WhatsApp: `pending` → `sent` (terkirim) → `delivered` (sampai) → `read` (dibaca), atau `failed` (gagal) / `skipped` (dibatalkan). Saat gagal, `error` penerima diisi alasan dari worker; nomor yang tidak terdaftar di WhatsApp (mis. `Nomor ... tidak terdaftar di WhatsApp.`) ditampilkan UI sebagai **Nomor tidak valid**.
- Status penerima disinkronkan dari `messages`/`message_jobs` secara berkala saat campaign berjalan, dan juga setiap kali daftar/detail campaign dibuka — sehingga status `delivered`/`read` tetap ter-update walau campaign sudah selesai. Detail campaign menyertakan hitungan `total`, `pending`, `sent`, `delivered`, `read`, `failed`, `skipped`, serta `sent_total` (`sent` + `delivered` + `read`).

### Media

```http
GET /api/v1/media/:messageId
```

### Logs

```http
GET /api/v1/logs
GET /api/v1/logs/stream
```

Filter log:

```text
deviceId, level, source, category, from, to, q, page, limit
```

**Pembatasan akses:** admin melihat semua log. User non-admin hanya menerima log dari device miliknya (`owner_user_id`) dan device yang dibagikan kepadanya (`shared_with_user_id`) — baik di endpoint daftar, facet/ringkasan, `/logs/stream`, maupun saat meminta `deviceId` device milik user lain (ditolak `403 DEVICE_FORBIDDEN`). Log tanpa device (controller global) tidak ditampilkan untuk non-admin. Response menyertakan `scope: { allDevices, deviceIds }`.

- `level`, `source`, `category` menerima banyak nilai sekaligus, dipisah koma
  (mis. `level=WARN,ERROR`). Nilai `level` otomatis di-uppercase.
- `from`/`to` menerima ISO string atau `YYYY-MM-DD`; backend menormalkannya ke
  format UTC `YYYY-MM-DD HH:MM:SS` sebelum query.
- Respons berisi `items`, `total`, `page`, `limit`, `hasMore`, `summary`
  (jumlah per level, dihitung tanpa filter level) dan `facets`
  (`levels`, `sources`, `categories`, `devices`) untuk membangun filter bertingkat.
- `detail` berisi JSON terstruktur per log; detail untuk pesan masuk memuat
  `type`, `waMessageId`, `chatId`, `number`, `direction`, `source`, `status`,
  `hasMedia`, `fromMe`, serta `sender` bila pesan grup. Perubahan status (ACK)
  juga dicatat sebagai log (`source=device`, `category=message`) dengan status
  sebelumnya/terbaru. Log webhook memuat `webhook` (slot), `host` tujuan,
  `event`, `eventId`, `attempt`, `status`, `ok`/`error`. Log blast memuat
  `campaignId`, `campaignName`, dan detail jadwal/limit saat start.

```json
{
  "items": [{ "id": "log_x", "level": "ERROR", "source": "webhook", "category": "webhook", "message": "webhook1 attempt 2/3 -> 500" }],
  "total": 123,
  "page": 1,
  "limit": 50,
  "hasMore": true,
  "summary": { "total": 123, "DEBUG": 0, "INFO": 90, "WARN": 12, "ERROR": 21 },
  "facets": {
    "sources": [{ "value": "device", "count": 168 }],
    "categories": [{ "value": "message", "count": 50 }],
    "devices": [{ "id": "d_xxx", "name": "WA-Test-01" }]
  }
}
```

Stream memakai SSE:

```text
GET /api/v1/logs/stream
```

Bisa diakses dengan:

```text
Authorization: Bearer <token>
```

atau:

```text
GET /api/v1/logs/stream?token=<token>
```

### Audit

```http
GET /api/v1/audit
```

Khusus admin.

### Users

```http
GET   /api/v1/users
POST  /api/v1/users
PATCH /api/v1/users/:id
GET   /api/v1/users/shareable
POST  /api/v1/users/:id/approve
POST  /api/v1/users/:id/reject
```

Khusus admin (kecuali `shareable`). Status user: `pending` (menunggu approval),
`active`, `inactive`.

### API token

```http
GET    /api/v1/api-tokens
POST   /api/v1/api-tokens
DELETE /api/v1/api-tokens/:id
```

### Webhook test per device

```http
POST /api/v1/devices/:id/webhooks/test
```

Webhook dikirim dengan header:

```http
Content-Type: application/json
X-Webhook-Event: messages | message.update | connection | ...
X-Webhook-Id: evt_...
X-Signature: sha256=<hex HMAC-SHA256 dari body mentah>
X-WA-Signature: <hex HMAC-SHA256 dari body mentah, tanpa prefix sha256=>
```

Body berbentuk envelope dokumen gateway `{ id, version, event, device_id, device_name, timestamp, data }` (timestamp Unix detik; `deviceId` tetap dikirim sebagai alias lama). Event: `messages` (`messages.upsert`), `message.update` (`message.status`), `connection` (`connection.open`/`connection.close`), dan event lain seperti `webhook.test`. Pada `messages`/`message.update`, `data.id` dan `data.chatid` berisi ID pesan WhatsApp (`3EB0...`) dan `data.jid` berisi alamat chat. Pesan yang dikirim lewat REST API juga memicu event `messages` saat berhasil terkirim dan `message.update` saat status berubah/gagal. Detail event, payload, retry, dan contoh verifikasi ada di [`docs/WEBHOOK.md`](WEBHOOK.md).

### Retensi & backup

```http
POST /api/v1/system/retention/run
GET  /api/v1/system/retention/status
POST /api/v1/system/backup
GET  /api/v1/system/backup/list
```

## Security model

- Satu device punya **owner** dan maksimal satu **shared user**.
- Admin bisa melihat semua device.
- Member hanya bisa melihat device miliknya atau yang dibagikan ke dia.
- Shared user bisa memantau dan mengontrol dasar, tapi tidak boleh mengubah config/share/delete.
- API token punya scope dan bisa dibatasi device.
- Token device dienkripsi AES-256-GCM dengan `APP_SECRET`.
- Password dihash menggunakan bcrypt.
- Audit mencatat aksi user dan perubahan device.
- Security headers (helmet) aktif di semua response.
- Rate limit global untuk `/api/v1` (`RATE_LIMIT_MAX` per menit) dan limit lebih ketat untuk login (`LOGIN_RATE_MAX` per 15 menit).
- `trust proxy` dikonfigurasi lewat `TRUST_PROXY` supaya IP asli terbaca di belakang reverse proxy.

## Storage layout

```text
storage/
  sessions/<device-id>/     # session Baileys
  media/<device-id>/        # media file
  backups/                  # snapshot SQLite
  controller.db             # database utama
```

## Error envelope

Semua error pakai format konsisten:

```json
{
  "error": {
    "code": "DEVICE_NOT_CONNECTED",
    "message": "Device WhatsApp belum terhubung.",
    "details": {}
  }
}
```

## Catatan penting

- Jangan commit `.env`.
- `APP_SECRET` harus kuat dan tidak diubah sembarangan, karena dipakai untuk decrypt token device.
- Koneksi WhatsApp dipegang oleh **proses device** (`src/device`), bukan
  controller. Controller hanya mem-proxy (`/wa/*`) dan menerima laporan lewat
  `/api/v1/internal/*`. Jangan buka koneksi Baileys di controller untuk device yang sama.
- Proses device dijalankan PM2 dari `WA_PROJECT_PATH`, satu proses per device.
- Media dan session tidak boleh di-commit ke git.
- Backup database berada di `storage/backups`.
- Migrasi data SQLite ke MySQL memakai `npm run migrate:mysql` (lihat `docs/RUN.md`); skrip membuat skema, menyalin semua tabel, dan memverifikasi jumlah baris.
