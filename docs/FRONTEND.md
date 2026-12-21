# Frontend Documentation — WA Manager Web

## Ringkasan

Frontend WA Manager dibangun dengan:

- React 18
- TypeScript
- Vite
- Tailwind CSS
- React Router

Frontend berkomunikasi dengan backend controller di `http://localhost:3000` melalui proxy Vite.

Konsep lengkap komunikasi frontend ↔ backend ↔ proses device (autentikasi,
format error, antrean pesan, polling/SSE, media) dibahas di
[`docs/KOMUNIKASI.md`](KOMUNIKASI.md).

## Struktur folder frontend

```text
Frontend/
  src/
    main.tsx
    App.tsx
    index.css
    lib/
      api.ts
    components/
      Layout.tsx
      DeviceFormModal.tsx
      WaModal.tsx
      ShareModal.tsx
      DeviceDetailModal.tsx
      UserManagement.tsx
      TokenManagement.tsx
    pages/
      Login.tsx
      Dashboard.tsx
      Messages.tsx
      Logs.tsx
      Settings.tsx
      ApiDocs.tsx
  package.json
  vite.config.ts
  tailwind.config.cjs
  postcss.config.cjs
  tsconfig.json
```

## Menjalankan frontend

### Development

```bash
cd Frontend
npm install
npm run dev
```

Frontend berjalan di:

```text
http://localhost:5173
```

Vite otomatis memproxy request `/api` ke backend:

```js
server: {
  port: 5173,
  proxy: {
    '/api': 'http://localhost:3000'
  }
}
```

### Build production

```bash
cd Frontend
npm run build
npm run preview
```

## Halaman

### Login

- Endpoint backend: `POST /api/v1/auth/login`
- Token disimpan di `localStorage` dengan key:
  ```text
  wa-manager-token
  ```
- Ada tautan ke halaman **Daftar** (`/register`).
- Kalau akun masih `pending`, login menampilkan pesan "Akun menunggu persetujuan admin."

### Register

- Endpoint backend: `POST /api/v1/auth/register`
- Form nama, email, password (min 6 karakter).
- Setelah submit, tampil pesan sukses bahwa akun menunggu approval admin.

### Dashboard

- menampilkan daftar device
- filter `Semua`, `Milik saya`, `Dibagikan ke saya`
- pencarian device
- ringkasan total device, running, stopped/error, shared access
- badge role per baris: `OWNER` / `SHARED`
- kolom akses menampilkan owner + shared user (mis. `2/2` atau `1/2 bisa dishare`)
- **aksi proses PM2 per device: Start / Stop / Restart**
  - Start aktif kalau proses belum online
  - Stop aktif kalau proses sedang online
  - tombol menampilkan indikator saat aksi berjalan
- detail device + log terbaru
- modal WhatsApp (QR / pairing)
- modal sharing device
- aksi Log / WA / Edit / Share / Hapus (Edit/Share/Hapus hanya owner atau admin)
- log aktivitas terbaru

Endpoint terkait:

```http
GET    /api/v1/devices
POST   /api/v1/devices
PATCH  /api/v1/devices/:id
DELETE /api/v1/devices/:id
POST   /api/v1/devices/:id/start
POST   /api/v1/devices/:id/stop
POST   /api/v1/devices/:id/restart
GET    /api/v1/devices/:id/process
GET    /api/v1/users/shareable
GET    /api/v1/logs?deviceId=<device-id>
```

### WhatsApp modal

Modal ini dipakai untuk:

- generate QR dari Baileys
- minta pairing code
- logout session WA
- lihat status WA per device

Endpoint terkait:

```http
GET  /api/v1/devices/:id/wa/status
POST /api/v1/devices/:id/wa/qr
POST /api/v1/devices/:id/wa/pairing
POST /api/v1/devices/:id/wa/logout
```

### Riwayat Pesan

- dua mode tampilan:
  - `Chat`
  - `Tabel`
- percakapan dikelompokkan per nomor; thread PN dan `@lid` yang sudah dipetakan ke nomor yang sama tampil sebagai satu percakapan kanonik
- preview media:
  - image
  - video
  - audio
  - document
- kirim pesan text
- kirim media

Endpoint terkait:

```http
GET  /api/v1/messages
POST /api/v1/messages/text
POST /api/v1/messages/media
GET  /api/v1/messages/:id
GET  /api/v1/media/:messageId
```

### Logs

- kartu ringkasan per level (Info/Warning/Error/Debug) yang sekaligus jadi filter
- filter level multi-pilih, sumber & kategori (facet dengan jumlah log), device,
  rentang waktu (1 jam / 24 jam / 7 hari / 30 hari / semua), dan pencarian debounce 350 ms
- pencarian teks, mendukung `from`/`to` untuk rentang waktu
- live tail menggunakan SSE dengan dedupe id dan pause/resume
- pagination "Muat 50 log lagi" (`hasMore`)
- ringkasan filter aktif + reset filter
- expand detail log: panel **Keterangan** berisi pesan lengkap (bisa disalin),
  kartu field terstruktur dengan label Indonesia + warna status (`Terkirim`,
  `Sampai`, `Dibaca`, `Gagal`, dll.), error ditonjolkan, nilai kompleks
  (objek/array) dirender bertingkat, format waktu lokal, salin per field &
  seluruh JSON, toggle JSON mentah
- chip ID log / device / sumber / kategori di detail bisa diklik untuk menyalin
  ID atau langsung memfilter daftar log
- tab kategori dipindah ke filter lanjutan: audit, message, baileys, webhook, retention

Endpoint terkait:

```http
GET /api/v1/logs
GET /api/v1/logs/stream
```

### Antrian Jobs
- Route `/jobs`, menu **Antrian Jobs**.
- Kartu ringkasan status: Total, Menunggu, Terkirim, Sampai, Dibaca, Gagal, Dilewati (klik untuk filter).
- Filter device, pencarian nomor/ID/isi/error, auto refresh 5 detik, dan pagination.
- Detail job menampilkan payload, media, quote, ID WhatsApp, jadwal, attempts, dan error lengkap.
- Aksi **Kirim sekarang** untuk job pending, **Lewati** untuk job gagal (status menjadi Dilewati dan tidak dijalankan lagi kecuali **Kirim ulang** manual), **Kirim ulang** per job, **Kirim ulang semua gagal**, dan **Hapus** per job (dengan konfirmasi; job pending dibatalkan, job final dihapus dari antrean dengan riwayat pesan tetap tersimpan).

### Pengaturan

- profil user
- user management
- API token management
- controller / PM2 status
- storage & retensi
- security
- sistem

Endpoint terkait:

```http
GET   /api/v1/users
POST  /api/v1/users
PATCH /api/v1/users/:id

GET    /api/v1/api-tokens
POST   /api/v1/api-tokens
DELETE /api/v1/api-tokens/:id

POST /api/v1/system/retention/run
GET  /api/v1/system/retention/status
POST /api/v1/system/backup
GET  /api/v1/system/backup/list
GET  /api/v1/health
```

### API Docs

Halaman dokumentasi endpoint dasar di dalam UI.

## Auth flow

1. User login.
2. Backend mengembalikan JWT.
3. Frontend menyimpan JWT di `localStorage`.
4. Semua request selanjutnya menyertakan header:
   ```http
   Authorization: Bearer <jwt>
   ```
5. Kalau token invalid, backend mengembalikan `401`.

## API client

Helper utama ada di:

```text
src/lib/api.ts
```

Fungsi utama:

```ts
api(path, options)
```

Otomaisasi yang dilakukan helper:

- set `Content-Type` jika body bukan `FormData`
- set `Authorization` dari `localStorage`
- parsing error envelope:
  ```json
  {
    "error": {
      "code": "...",
      "message": "...",
      "details": {}
    }
  }
  ```

## Catatan styling

Tema warna mengikuti mockup orange-putih:

```text
brand-500 #F97316
brand-50  #FFF7F1
ink       #2B2B2B
muted     #7A7A7A
```

Komponen sebaiknya tetap konsisten:

- rounded `xl` / `2xl` / `3xl`
- border `orange-100`
- background card putih
- shadow `soft` atau `card`

## Halaman yang belum lengkap

- detail media preview/unduh di Riwayat Pesan
- polish shadcn/ui
- role switcher / UI berbasis role lebih lengkap
