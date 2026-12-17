# Konsep Komunikasi Backend ↔ Frontend

Dokumen ini menjelaskan bagaimana frontend React, controller Express, proses
device (Baileys/PM2), dan WhatsApp saling berkomunikasi di WA Manager.

## 1. Gambaran besar

```text
┌─────────────────┐        HTTP JSON /api/v1        ┌──────────────────────┐
│  Frontend React │  ─────────────────────────────► │  Controller Express  │
│  (Vite :5173)   │  ◄───────────────────────────── │      (port 3000)     │
└─────────────────┘   Authorization: Bearer <JWT>   └──────────┬───────────┘
       │ SSE (EventSource) /api/v1/logs/stream                 │
       └─────────────────────────────────────────────►         │ SQLite
                                                              │
                                          ┌───────────────────┼───────────────────┐
                                          ▼                   ▼                   ▼
                                   ┌────────────┐      ┌────────────┐      ┌────────────┐
                                   │ Device A   │      │ Device B   │      │ Device C   │
                                   │ PM2 :3101  │      │ PM2 :3102  │      │ PM2 :3103  │
                                   └─────┬──────┘      └─────┬──────┘      └─────┬──────┘
                                         │  Baileys / WhatsApp Web (WebSocket)
                                         ▼
                                      WhatsApp
```

Prinsip utamanya:

- **Frontend tidak pernah menyentuh DB, PM2, atau proses device secara langsung.**
  Semua akses lewat API controller.
- **Controller adalah satu-satunya pemilik state** (SQLite: user, device, pesan,
  antrean job, mapping LID, nama grup, log, token).
- **Satu device = satu proses PM2** (`src/device/server.js`) dengan HTTP lokal
  di `127.0.0.1:<port>` yang memegang satu sesi WhatsApp (Baileys).

## 2. Frontend → Backend (REST API)

- Frontend memanggil endpoint relatif `/api/v1/...` lewat helper
  `Frontend/src/lib/api.ts` (`fetch`).
- Saat development, Vite mem-proxy `/api` ke `http://localhost:3000`
  (`Frontend/vite.config.ts`), sehingga frontend tidak perlu tahu port backend
  dan tidak terkena masalah CORS.
- Backend juga mengaktifkan `cors()` untuk akses dari origin lain.
- Format request/response adalah **JSON**, kecuali upload media yang memakai
  `multipart/form-data` dengan field `file`.

### Autentikasi

1. User login lewat `POST /api/v1/auth/login` → backend mengembalikan **JWT**.
2. Frontend menyimpan JWT di `localStorage` (`wa-manager-token`) dan mengirimnya
   di setiap request:

   ```http
   Authorization: Bearer <JWT>
   ```

3. Backend memvalidasi JWT, status user (`active`), role (`admin`/`member`),
   serta kepemilikan device (`owner_user_id` / `shared_with_user_id`).
4. Untuk integrasi eksternal (Postman, sistem lain), endpoint pesan/device juga
   menerima **API Token** dengan scope (`messages:send`, `messages:read`,
   `devices:read`, `devices:control`, `logs:read`, `webhook:test`).
   API Token dibuat lewat menu **Settings → API Token**.
5. Media diakses lewat `GET /api/v1/media/:messageId?token=<JWT>` karena tag
   `<img>`/`<video>` tidak bisa mengirim header `Authorization`.

### Format response & error

- Sukses: JSON biasa, misalnya `{ items, total }`, `{ item }`, `{ ok: true }`.
- Gagal: envelope seragam:

  ```json
  {
    "error": {
      "code": "PORT_CONFLICT",
      "message": "Port sudah dipakai device lain.",
      "details": null
    }
  }
  ```

- Helper `api()` di frontend mengubah response gagal menjadi `Error` dengan
  `status`, `code`, dan `details` agar UI bisa menampilkan pesan yang tepat.

## 3. Alur kirim pesan (asynchronous + antrean)

Pengiriman pesan **tidak langsung** dikerjakan di request HTTP; semua pesan
keluar (teks, media, balasan dari halaman Messages) masuk antrean `message_jobs`.

```text
React (/messages)
  │ POST /api/v1/messages/text  (atau /media)
  ▼
Controller
  │ validasi payload + cek akses device
  │ simpan baris pesan berstatus "pending" + job ke tabel message_jobs
  │ langsung balas 202 { id, status: "pending" }
  ▼
Message Worker (poll SQLite tiap 2 detik)
  │ ambil job pending
  │ HTTP ke proses device: POST http://127.0.0.1:<port>/send
  │ header X-Device-Token: <token device>
  ▼
Proses Device (Baileys)
  │ socket.sendMessage(...) ke WhatsApp
  │ balas { waMessageId }
  ▼
Controller update status: pending → sent
Proses device mengirim ACK lewat /api/v1/internal/messages/status
  → delivered / read
```

Karena async, frontend tidak menunggu WhatsApp. Halaman `/messages` melakukan
polling berkala untuk memperbarui daftar percakapan, status pesan, dan media.

Detail penting:

- Retry, idempotency (`idempotencyKey`), dan validasi file media dilakukan di
  worker sebelum memanggil device.
- Target chat mendukung `chatId`/JID penuh: `@s.whatsapp.net`, `@lid`,
  `@g.us` (grup), dan `@newsletter`.
- Untuk `@lid`, controller/device me-resolve ke nomor asli lewat mapping LID.

## 4. Alur pesan masuk & event dari WhatsApp

Proses device adalah pihak yang **melapor** ke controller lewat endpoint
internal (`/api/v1/internal/...`):

| Endpoint | Fungsi |
|---|---|
| `POST /api/v1/internal/messages/incoming` | Pesan masuk, dan pesan `fromMe=true` yang dikirim dari HP/WA Web (disimpan sebagai `out` + `pesan_murni`). Ada dedupe per `wa_message_id`. |
| `POST /api/v1/internal/messages/status` | ACK status `delivered` / `read`. |
| `POST /api/v1/internal/lid-mapping` | Mapping LID ↔ nomor asli. |
| `POST /api/v1/internal/contacts` | Update kontak dari notifikasi Meta (`contacts.upsert/update`, `messaging-history.set`). |
| `POST /api/v1/internal/groups` | Update nama/subjek grup (`groups.upsert/update`, `chats.*`, `groupFetchAllParticipating`). |
| `POST /api/v1/internal/events` | Event koneksi (open/close/QR/logout). |

Semua endpoint internal dilindungi **token device** yang sama dengan arah
sebaliknya (`X-Device-Token`). Controller mengirim token saat start proses
device (env `TOKEN`), lalu memvalidasi laporan yang masuk.

## 5. Realtime di frontend

Ada dua mekanisme:

- **Server-Sent Events (SSE)** untuk log:
  `GET /api/v1/logs/stream?token=...` memakai `EventSource` (satu arah
  server → browser).
- **Polling** untuk data dinamis:
  - `/messages`: interval untuk refresh percakapan/pesan/status.
  - QR & pairing (`WaModal`): polling status device tiap 2 detik.
  - Dashboard: memuat status proses PM2 dan status WA via request biasa.

Webhook keluar (`webhook1`/`webhook2` + token per device) dipakai controller
untuk memberi tahu sistem eksternal saat ada pesan/event. Event yang dikirim:
`messages.upsert`, `message.status`, `connection.open`, `connection.close`,
`pairing.code`, `device.error`. Detail lengkap ada di
[`WEBHOOK.md`](WEBHOOK.md).

## 6. Backend ↔ proses device

- Setiap device adalah proses PM2 terpisah dengan HTTP server lokal di
  `127.0.0.1:<port>`.
- Komunikasi **controller → device** memakai HTTP + header `X-Device-Token`
  (`src/services/deviceClient.js`): endpoint `/status`, `/qr`, `/pairing`,
  `/logout`, `/send`.
- Komunikasi **device → controller** memakai endpoint internal di bagian 4
  dengan token yang sama.
- Token device disimpan terenkripsi di DB (kunci `APP_SECRET`). Admin/owner bisa
  melihat token tersimpan di modal Edit Device (ikon mata) atau generate token
  acak 48 karakter; user shared tidak menerima token.
- Jika `APP_SECRET` berubah, token lama tidak bisa didekripsi
  (`TOKEN_DECRYPT_FAILED`); solusinya edit device lalu isi/generate token baru.

## 7. Keamanan & batasan akses

- Semua endpoint publik `/api/v1` (kecuali health/login/register) memakai
  `requireAuth` / `requireAuthOrToken`.
- Endpoint `/api/v1/internal` dipasang **sebelum** rate limiter global dan hanya
  menerima token device yang cocok.
- Akses device dibatasi: admin semua device; member hanya device miliknya atau
  yang di-share (maksimal 1 shared user per device).
- Edit/hapus/share device hanya owner atau admin.
- Rate limit global dan login diatur lewat env (`RATE_LIMIT_*`,
  `LOGIN_RATE_*`).

## 8. Referensi file

| Bagian | File |
|---|---|
| Helper API frontend | `Frontend/src/lib/api.ts` |
| Proxy dev Vite | `Frontend/vite.config.ts` |
| Entry controller & mounting route | `src/server.js` |
| Auth & scope | `src/middleware/auth.js` |
| Route pesan | `src/routes/messages.js` |
| Route internal device | `src/routes/internal.js` |
| Antrean pesan & worker | `src/services/messages/messageQueue.js` |
| Klien HTTP ke device | `src/services/deviceClient.js` |
| Proses device & event Baileys | `src/device/server.js`, `src/device/session.js`, `src/device/routes.js` |
| Endpoint device | `src/device/routes.js` |
| SSE log | `src/routes/logs.js` |
