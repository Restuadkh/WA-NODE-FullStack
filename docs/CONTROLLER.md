# WA Manager Controller (backend)

Backend WA Manager: controller Node.js untuk mengelola device WhatsApp berbasis PM2 + Baileys, lengkap dengan auth, API token, antrean pesan, webhook, log, audit, retensi, dan backup.

Dokumentasi lengkap ada di:

- [`docs/BACKEND.md`](BACKEND.md)
- [`docs/KOMUNIKASI.md`](KOMUNIKASI.md)
- [`docs/RUN.md`](RUN.md)

## Ringkasan fitur

- Express + error envelope standar
- SQLite (`better-sqlite3`) + schema lengkap
- auth JWT + role admin/member
- CRUD device dengan validasi unik (nama, port, pm_name)
- API token dengan scope
- integrasi PM2 programmatic
- session WhatsApp per device menggunakan Baileys
- message queue + retry + idempotency
- media upload + media storage
- webhook per device + HMAC SHA-256
- log & audit terstruktur
- retensi log/media/audit
- backup database

## Menjalankan

1. Salin env:

```bash
cp .env.example .env
```

2. Isi `APP_SECRET` dan `SUPERADMIN_EMAIL` / `SUPERADMIN_PASSWORD`
   (`ADMIN_EMAIL` / `ADMIN_PASSWORD` masih didukung sebagai fallback).

3. Install dependencies:

```bash
npm install
```

4. Jalankan dev server:

```bash
npm run dev
```

Server jalan di:

```text
http://localhost:3000
```

Health check:

```bash
curl http://localhost:3000/api/v1/health
```

## Login admin pertama

```bash
curl -X POST http://localhost:3000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@wa.local","password":"rahasia123"}'
```

Gunakan `token` dari response untuk header:

```text
Authorization: Bearer <token>
```

## Endpoint dasar

### Device

```text
GET    /api/v1/devices
POST   /api/v1/devices
GET    /api/v1/devices/:id
PATCH  /api/v1/devices/:id
DELETE /api/v1/devices/:id

POST   /api/v1/devices/:id/start
POST   /api/v1/devices/:id/stop
POST   /api/v1/devices/:id/restart
GET    /api/v1/devices/:id/process
```

### Users

```text
GET    /api/v1/users
POST   /api/v1/users
PATCH  /api/v1/users/:id
```

Khusus admin.

### API Token

```text
GET    /api/v1/api-tokens
POST   /api/v1/api-tokens
DELETE /api/v1/api-tokens/:id
```

### WhatsApp session per device

```text
GET  /api/v1/devices/:id/wa/status
POST /api/v1/devices/:id/wa/qr
POST /api/v1/devices/:id/wa/pairing
POST /api/v1/devices/:id/wa/logout
```

Status WA:

```text
disconnected | connecting | waiting_qr | pairing | connected | logged_out
```

> QR/pairing code sudah memakai Baileys. Session per device disimpan di:
>
> ```text
> storage/sessions/<device-id>
> ```

### Messages

```text
POST /api/v1/messages/text
POST /api/v1/messages/media
GET  /api/v1/messages
GET  /api/v1/messages/:id
```

Untuk `POST /api/v1/messages/media` gunakan multipart form:

```text
deviceId: <device-id>
number: <nomor-tujuan>
type: image | video | audio | document
caption: <opsional>
idempotencyKey: <opsional>
file: <file>
```

### Media

```text
GET /api/v1/media/:messageId
```

Endpoint ini untuk mengambil file media milik pesan tertentu, dengan akses device dicheck ulang di backend.

### Webhook test per device

```text
POST /api/v1/devices/:id/webhooks/test
```

Webhook dikirim dengan header:

```text
X-Webhook-Event: messages | message.update | connection | ...
X-Webhook-Id: evt_...
X-Signature: sha256=<hex HMAC-SHA256 dari body mentah>
X-WA-Signature: <hex HMAC-SHA256 dari body mentah, tanpa prefix>
```

Body berbentuk envelope `{ id, version, event, device_id, device_name,
timestamp, data }` (alias lama `deviceId` tetap ada). Event internal
`messages.upsert` dipetakan ke `messages`, `message.status` ke
`message.update`, `connection.open/close` ke `connection`; event lain
(`pairing.code`, `device.error`, kustom) memakai nama aslinya. Pada
`messages`/`message.update`, `data.id` dan `data.chatid` berisi ID pesan
WhatsApp (`3EB0...`) dan `data.jid` berisi JID chat. Pesan keluar lewat REST
API juga memicu `messages` saat terkirim dan `message.update` saat gagal.
Retry 3× (timeout 5 detik per attempt, jeda 300/600 ms), dan attempt dicatat
ke tabel `logs`. Panduan lengkap: [`WEBHOOK.md`](WEBHOOK.md).

### Logs

```text
GET /api/v1/logs
GET /api/v1/logs/stream?token=<jwt-or-api-token>
```

Filter yang didukung:

```text
deviceId, level, source, category, from, to, q, page, limit
```

Stream memakai SSE (Server-Sent Events) dan bisa juga dipanggil dengan `Authorization: Bearer <token>`.

User non-admin hanya bisa melihat log dari device miliknya atau device yang dibagikan ke dia.

### Audit

```text
GET /api/v1/audit
```

Filter yang didukung:

```text
userId, deviceId, action, from, to, page, limit
```

Endpoint ini khusus admin.

### Retensi & Backup

```text
POST /api/v1/system/retention/run
GET  /api/v1/system/retention/status
POST /api/v1/system/backup
GET  /api/v1/system/backup/list
```

Retensi dibaca dari env:

```text
RETENTION_LOG_DAYS=30
RETENTION_AUDIT_DAYS=90
RETENTION_MEDIA_DAYS=30
DISABLE_RETENTION=0
```

Scope yang dikenal:

```text
messages:send
messages:read
devices:read
devices:control
logs:read
webhook:test
```

## Catatan

- `token_encrypted` di DB dienkripsi AES-256-GCM dengan `APP_SECRET`.
- `pm_name` dan `port` dipaksa unik di DB dan dicek ulang sebelum start.
- Proses PM2 dijalankan dari `WA_PROJECT_PATH` (`src/device`), satu proses per device.
- Controller tidak memegang koneksi Baileys; QR/pairing/kirim diproxy ke proses device.
