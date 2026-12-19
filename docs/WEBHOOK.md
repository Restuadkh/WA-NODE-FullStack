# Panduan Webhook — WA Manager

Dokumen ini menjelaskan **perilaku webhook yang benar-benar dijalankan kode**
di repo ini. Semua contoh di sini bisa diverifikasi langsung ke
`src/services/webhook/webhookService.js`, `src/routes/internal.js`,
`src/routes/webhooks.js`, dan `src/services/messages/messageQueue.js`.

## 1. Ringkasan

- Webhook **dikirim oleh controller**, bukan oleh proses device Baileys.
  Proses device hanya melapor ke controller lewat `/api/v1/internal/*`
  (lihat [`KOMUNIKASI.md`](KOMUNIKASI.md)). Controller yang menandatangani,
  mengirim, retry, dan mencatat log.
- Setiap device punya **dua slot webhook independen**: `webhook1` dan
  `webhook2` (masing-masing dengan token `wbtoken1` / `wbtoken2`).
- Jika kedua slot diisi, keduanya dikirim **paralel** untuk event yang sama.
  Tidak ada webhook global/fallback: device tanpa URL tidak mengirim apa pun.
- Format body (envelope dokumen gateway, dengan alias lama `deviceId`):

  ```json
  {
    "id": "evt_mxoxk9abc123def456",
    "version": "1",
    "event": "messages",
    "device_id": "d_mxoxk9knciepsu",
    "device_name": "WA-Order-01",
    "timestamp": 1797600000,
    "data": { },
    "deviceId": "d_mxoxk9knciepsu"
  }
  ```

  - `id` = ID event unik (`evt_...`), juga dikirim di header `X-Webhook-Id`.
  - `timestamp` = **Unix detik** (bukan ISO string).
  - `deviceId` adalah alias lama dari `device_id` (tetap dikirim).

- Nama event dipetakan agar kompatibel dengan dokumen gateway:

  | Event internal | `event` webhook |
  |---|---|
  | `messages.upsert` | `messages` |
  | `message.status` | `message.update` |
  | `connection.open` / `connection.close` | `connection` |
  | event lain (`pairing.code`, `device.error`, `webhook.test`, kustom) | nama asli |

- Autentikasi penerima memakai header:

  ```http
  Content-Type: application/json
  X-Webhook-Event: messages
  X-Webhook-Id: evt_mxoxk9abc123def456
  X-Signature: sha256=<hex HMAC-SHA256 body mentah>
  X-WA-Signature: <hex HMAC-SHA256 body mentah tanpa prefix>
  ```

  Kunci HMAC = token webhook slot tersebut (`wbtoken1` / `wbtoken2`).
  `X-Signature` memakai prefix `sha256=`; `X-WA-Signature` tetap dikirim
  tanpa prefix untuk kompatibilitas integrasi lama.
- Pengiriman dianggap sukses hanya jika penerima membalas HTTP **2xx**.
  Selain itu diulang maksimal **3 attempt** (timeout 5 detik per attempt).

## 2. Konfigurasi per device

Field di tabel `devices`:

| Field | Isi |
|---|---|
| `webhook1` | URL tujuan slot 1 (kosong = slot 1 nonaktif). |
| `wbtoken1` | Secret HMAC slot 1. |
| `webhook2` | URL tujuan slot 2 (kosong = slot 2 nonaktif). |
| `wbtoken2` | Secret HMAC slot 2. |

### Lewat UI

Dashboard → **Edit Device** → bagian *Webhook 1* / *Webhook 2*. Setiap token
punya tombol generate (48 karakter alfanumerik) dan ikon mata untuk melihat
nilai tersimpan. Hanya **admin/owner** yang boleh mengubah device.

### Lewat API

```http
POST /api/v1/devices
PATCH /api/v1/devices/:id
```

Contoh create:

```bash
curl -X POST http://localhost:3000/api/v1/devices \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "WA-Order-01",
    "number": "6281234567890",
    "port": 3101,
    "webhook1": "https://sistem.contoh/hooks/wa",
    "wbtoken1": "wb_contoh_token",
    "webhook2": "https://backup.contoh/hooks/wa",
    "wbtoken2": "wb_contoh_token_2"
  }'
```

Catatan penting:

- `PATCH` hanya mengubah field yang dikirim. Mengirim `wbtoken1` kosong akan
  menghapus token slot 1; tidak mengirimnya sama sekali akan mempertahankan
  nilai lama.
- Token webhook disimpan **apa adanya (plaintext)** di kolom `wbtoken1/2`,
  berbeda dari token device yang dienkripsi. Gunakan secret khusus webhook,
  jangan pakai ulang password/`APP_SECRET`.
- **Keterbatasan saat ini:** `presentDevice()` hanya menyembunyikan
  `token_encrypted`. Artinya user **shared** masih menerima `wbtoken1/2` di
  response device. Jangan bagikan device ke user yang tidak dipercaya sampai
  ini diperbaiki, atau gunakan secret yang berbeda per device.
- Tidak ada validasi URL (skema/host) di backend. URL `http://`, alamat
  internal, atau host yang tidak bisa dijangkau akan tetap dicoba dan gagal
  di log.

## 3. Header & signature

Setiap request memiliki header:

```http
Content-Type: application/json
X-Webhook-Event: messages
X-Webhook-Id: evt_mxoxk9abc123def456
X-Signature: sha256=<hex HMAC-SHA256>
X-WA-Signature: <hex HMAC-SHA256>
```

Perhitungan di kode:

```js
const rawBody = JSON.stringify(envelope); // string yang benar-benar dikirim
const signature = crypto
  .createHmac('sha256', String(token || ''))
  .update(rawBody)
  .digest('hex');
// X-Signature   = `sha256=${signature}`
// X-WA-Signature = signature
```

Konsekuensi yang harus diperhatikan penerima:

1. **Tanda tangan dihitung dari body yang dikirim apa adanya.** Jangan
   `JSON.parse` lalu `JSON.stringify` ulang sebelum verifikasi: urutan key,
   spasi, dan encoding bisa berubah sehingga HMAC tidak cocok. Simpan raw body.
2. **Hex lowercase.** `X-Signature` memakai prefix `sha256=`; `X-WA-Signature`
   tanpa prefix. Keduanya adalah HMAC yang sama.
3. **Jika token kosong, HMAC tetap dihitung dengan kunci string kosong.**
   Webhook tanpa token masih bisa diverifikasi siapa pun. Selalu isi token.
4. **Tidak ada timestamp/nonce di signature**, jadi signature sama untuk body
   yang sama (mis. saat retry). Lindungi dari replay di sisi penerima bila
   perlu (simpan `id` event / ID pesan).
5. **Retry mengirim byte yang identik** (body, `id`, `timestamp`, signature).

### Verifikasi — Node.js / Express

```js
const crypto = require('crypto');
const express = require('express');
const app = express();

// raw body WAJIB, jangan express.json() untuk route ini
app.post(
  '/hooks/wa',
  express.raw({ type: 'application/json' }),
  (req, res) => {
    const raw = req.body; // Buffer
    const token = process.env.WA_WEBHOOK_TOKEN || '';
    const expected = crypto
      .createHmac('sha256', token)
      .update(raw)
      .digest('hex');
    const got = String(req.get('X-Signature') || '')
      .replace(/^sha256=/, '')
      .toLowerCase();

    const a = Buffer.from(expected);
    const b = Buffer.from(got);
    const valid =
      a.length === b.length && crypto.timingSafeEqual(a, b);

    if (!valid) return res.status(401).json({ ok: false });

    const payload = JSON.parse(raw.toString('utf8'));
    // payload.event, payload.device_id, payload.data
    res.json({ ok: true });
  }
);
```

### Verifikasi — PHP / Laravel

```php
Route::post('/hooks/wa', function (Request $request) {
    $raw = $request->getContent(); // raw body, bukan $request->all()
    $token = config('services.wa.webhook_token');
    $expected = hash_hmac('sha256', $raw, (string) $token);
    $got = preg_replace('/^sha256=/', '', strtolower((string) $request->header('X-Signature')));

    if (!hash_equals($expected, $got)) {
        return response()->json(['ok' => false], 401);
    }

    $payload = json_decode($raw, true);
    // $payload['event'], $payload['device_id'], $payload['data']
    return response()->json(['ok' => true]);
});
```

> Di Laravel jangan pakai middleware yang mengubah body (mis. trim strings)
> sebelum verifikasi. `hash_equals` dipakai agar perbandingan constant-time.

### Verifikasi — Python / Flask

```python
import hashlib, hmac, json
from flask import Flask, request, abort

app = Flask(__name__)
TOKEN = "wb_contoh_token"

@app.post("/hooks/wa")
def hook():
    raw = request.get_data()
    expected = hmac.new(TOKEN.encode(), raw, hashlib.sha256).hexdigest()
    got = (request.headers.get("X-Signature") or "")
    got = got.removeprefix("sha256=").lower()
    if not hmac.compare_digest(expected, got):
        abort(401)
    payload = json.loads(raw)
    return {"ok": True}
```

### Verifikasi — Go

```go
func handler(w http.ResponseWriter, r *http.Request) {
    raw, _ := io.ReadAll(r.Body)
    token := os.Getenv("WA_WEBHOOK_TOKEN")
    mac := hmac.New(sha256.New, []byte(token))
    mac.Write(raw)
    expected := hex.EncodeToString(mac.Sum(nil))
    got := strings.TrimPrefix(strings.ToLower(r.Header.Get("X-Signature")), "sha256=")

    if !hmac.Equal([]byte(expected), []byte(got)) {
        w.WriteHeader(http.StatusUnauthorized)
        return
    }
    var payload struct {
        ID        string          `json:"id"`
        Version   string          `json:"version"`
        Event     string          `json:"event"`
        DeviceID  string          `json:"device_id"`
        DeviceName string         `json:"device_name"`
        Timestamp int64           `json:"timestamp"`
        Data      json.RawMessage `json:"data"`
    }
    _ = json.Unmarshal(raw, &payload)
    w.Header().Set("Content-Type", "application/json")
    w.Write([]byte(`{"ok":true}`))
}
```

## 4. Event yang dikirim

| Event internal | `event` webhook | Kapan | Isi `data` |
|---|---|---|---|
| `messages.upsert` | `messages` | Pesan baru tersimpan: pesan masuk/dari HP, **atau** pesan keluar yang berhasil dikirim lewat REST API/blast. | Baris `messages` + field dokumen (`id`, `chatid`, `jid`, `from_me`, `push_name`, ...). |
| `message.status` | `message.update` | ACK dari WhatsApp mengubah status pesan, atau pesan API gagal dikirim. | `{ id, chatid, jid, from_me, status, previous_status, ... }` |
| `connection.open` / `connection.close` | `connection` | Sesi WhatsApp terhubung / terputus. | `{ status: "connected" \| "disconnected", phone }` |
| `pairing.code` | `pairing.code` | Pairing code berhasil dibuat (bukan isi kodenya). | `{ number }` |
| `device.error` | `device.error` | Error koneksi/reconnect di proses device. | `{ error }` |
| `webhook.test` | `webhook.test` | Hanya dari endpoint test manual. | Payload yang dikirim pemanggil. |

Event lain bisa muncul jika proses device mengirim nama event kustom lewat
`POST /api/v1/internal/events`; controller meneruskannya dengan nama tersebut
dan `data` = payload apa adanya.

### 4.1 `messages`

Untuk pesan masuk/dari HP, `data` awalnya adalah baris tabel `messages`,
lalu dinormalisasi:

- `id` → **ID pesan WhatsApp** (`wa_message_id`, format `3EB0...`).
- `chatid` → alias dari `id` (ID pesan WhatsApp).
- `internal_id` → ID internal baris pesan (`m_...`).
- `wa_message_id` → ID pesan WhatsApp.
- `jid` → JID chat (`628...@s.whatsapp.net`, `...@lid`, `...@g.us`, `...@newsletter`).
- `from_me` → `true` untuk pesan keluar (`direction=out`).
- `push_name` → alias `sender_name`.
- `type`, `body` → tipe & isi pesan.

Field baris DB lain tetap ada (`number`, `chat_id`, `direction`, `source`,
`caption`, `media_path`, `media_mime`, `media_size`, `status`, `created_at`,
field `sender_*`, `quoted_*`, dll.). Untuk pesan keluar yang dikirim lewat
REST API/blast, `source` bernilai `rest_api`; untuk pesan dari HP `pesan_murni`.

Field penting:

| Field | Tipe | Keterangan |
|---|---|---|
| `id` / `chatid` | string \| null | ID pesan WhatsApp (`3EB0...`), juga `wa_message_id`. |
| `internal_id` | string | ID internal pesan (`m_...`). |
| `jid` | string \| null | JID lengkap tujuan/asal chat. |
| `number` | string | Nomor lawan chat (digit). Untuk grup/newsletter berisi digit JID grup, bukan nomor pengirim. |
| `direction` | `in` \| `out` | `out` untuk pesan dari API maupun HP sendiri. |
| `source` | `rest_api` \| `pesan_murni` | Asal pengiriman. |
| `type` | string | `text`, `image`, `video`, `audio`, `document`. |
| `body` | string \| null | Teks pesan / caption. |
| `media_path` | string \| null | Path absolut file di server controller (bukan URL publik). |
| `status` | string | `pending`, `sent`, `delivered`, `read`, `failed`. |
| `from_me` | boolean | `direction === 'out'`. |
| `push_name` | string \| null | Nama pengirim (grup). |
| `sender_jid`, `sender_number`, `sender_lid`, `sender_name` | string \| null | Identitas pengirim di grup. |
| `quoted_wa_message_id`, `quoted_from_me`, `quoted_sender_jid`, `quoted_sender_name`, `quoted_type`, `quoted_body` | mixed | Snapshot pesan yang dikutip bila ada. |

Contoh `messages` untuk pesan keluar REST API:

```json
{
  "id": "evt_mxoxk9abc123def456",
  "version": "1",
  "event": "messages",
  "device_id": "d_contoh123",
  "device_name": "WA-Order-01",
  "timestamp": 1797600000,
  "data": {
    "id": "3EB0BD877FF4157C8AB89F",
    "chatid": "3EB0BD877FF4157C8AB89F",
    "internal_id": "m_contoh1",
    "device_id": "d_contoh123",
    "wa_message_id": "3EB0BD877FF4157C8AB89F",
    "number": "6281234567890",
    "chat_id": "6281234567890@s.whatsapp.net",
    "jid": "6281234567890@s.whatsapp.net",
    "direction": "out",
    "source": "rest_api",
    "type": "text",
    "body": "Halo dari API",
    "from_me": true,
    "push_name": null,
    "status": "sent",
    "created_at": "2026-12-17 07:12:18"
  },
  "deviceId": "d_contoh123"
}
```

### 4.2 `message.update`

Dikirim saat ACK dari WhatsApp mengubah status pesan yang dikenal (lengkap
dengan `jid`, `from_me`, `previous_status`), atau saat pesan yang dikirim
lewat antrean API/worker gagal dikirim (`status: "failed"`).

```json
{
  "id": "evt_mxoxk9def789abc",
  "version": "1",
  "event": "message.update",
  "device_id": "d_contoh123",
  "device_name": "WA-Order-01",
  "timestamp": 1797600012,
  "data": {
    "id": "3EB0BD877FF4157C8AB89F",
    "chatid": "3EB0BD877FF4157C8AB89F",
    "wa_message_id": "3EB0BD877FF4157C8AB89F",
    "jid": "6281234567890@s.whatsapp.net",
    "from_me": true,
    "status": "delivered",
    "previous_status": "sent"
  }
}
```

Pemetaan status Baileys → status internal:

| Nilai ACK Baileys | `status` webhook |
|---|---|
| `0` | `failed` |
| `1` | `pending` |
| `2` | `sent` |
| `3` | `delivered` |
| `4`, `5` | `read` |

Catatan:

- Update ACK hanya diproses jika `wa_message_id` dikenal untuk device tersebut.
- Status Baileys yang tidak dikenal (di luar `0–5`) diabaikan.
- Urutan status **bisa turun** (mis. `read` lalu `delivered`); jangan anggap
  status selalu monoton.
- Untuk pesan yang dikirim lewat REST API, event `messages` dikirim saat
  berhasil terkirim (`status=sent`); kegagalan final memicu `message.update`
  dengan `status=failed` dan `previous_status=pending`.

### 4.3 `connection`

`connection.open` → `status: "connected"`, `phone` = nomor device:

```json
{
  "id": "evt_...",
  "version": "1",
  "event": "connection",
  "device_id": "d_contoh123",
  "device_name": "WA-Order-01",
  "timestamp": 1797600020,
  "data": { "status": "connected", "phone": "6281234567890" },
  "deviceId": "d_contoh123"
}
```

`connection.close` → `status: "disconnected"`:

```json
{
  "id": "evt_...",
  "version": "1",
  "event": "connection",
  "device_id": "d_contoh123",
  "device_name": "WA-Order-01",
  "timestamp": 1797600030,
  "data": { "status": "disconnected", "phone": "6281234567890" },
  "deviceId": "d_contoh123"
}
```

### 4.4 Event lain

`pairing.code` tidak membawa kode pairing (kode hanya tampil di UI),
`device.error` membawa pesan error apa adanya, dan event kustom dari
`POST /api/v1/internal/events` diteruskan dengan nama aslinya. Untuk event
ini `data` adalah payload mentah (tidak ditransformasi).

`device.error` tidak berarti device pasti mati: proses PM2 bisa tetap hidup
sambil mencoba QR/pairing ulang. Cek status device lewat API sebelum
menganggapnya offline.

## 5. Retry, timeout, dan logging

Nilai tetap di kode (tidak bisa diatur lewat `.env`):

| Parameter | Nilai |
|---|---|
| Maksimum attempt | **3** |
| Timeout per attempt | **5000 ms** (`AbortSignal.timeout`) |
| Jeda antar attempt | **300 ms × nomor attempt** (300 ms, lalu 600 ms) |
| Kriteria sukses | HTTP `200–299` |
| Method | `POST` |
| Body | `JSON.stringify(envelope)` |

Perilaku penting:

- **Semua attempt memakai body dan signature yang sama.** `id`, `timestamp`,
  dan signature dihitung sekali sebelum loop retry.
- **Event nyata dikirim fire-and-forget.** Controller tidak menunggu hasil
  sebelum membalas HTTP ke proses device / request API.
- **Setiap attempt dicatat ke tabel `logs`** (`source=webhook`,
  `category=webhook`).
- **Body response penerima diabaikan.** Controller hanya membaca status code.
- **`webhook1` dan `webhook2` dikirim paralel** lewat `Promise.allSettled`.
- **Tidak ada antrean webhook persisten.** Jika controller mati di tengah
  retry, event tersebut hilang.
- **Event yang gagal total tidak dikirim ulang otomatis** setelah attempt
  ketiga. Tidak ada dead-letter queue atau tombol replay.
- Pesan duplikat (`wa_message_id` sama) tidak disimpan ulang dan tidak memicu
  webhook lagi.

## 6. Mengambil media

Karena `media_path` adalah path lokal, penerima webhook harus mengambil file
lewat API controller:

```http
GET /api/v1/media/:messageId
Authorization: Bearer <JWT atau API token dengan scope messages:read>
```

atau untuk tag `<img>`/`<video>` yang tidak bisa mengirim header:

```text
GET /api/v1/media/3EB0BD877FF4157C8AB89F?token=<JWT atau API token>
```

- `messageId` menerima **ID pesan WhatsApp (`data.id`)** maupun ID internal
  (`data.internal_id` / `m_...`).
- Endpoint mengecek ulang apakah user/token berhak atas device pemilik pesan.
- File harus berada di dalam `storage/media`; path di luar itu ditolak.
- Tidak ada URL bertanda tangan, tidak ada masa berlaku khusus. Gunakan API
  token dengan scope minimal `messages:read` dan batasi device bila perlu.

## 7. Menguji webhook

### 7.1 Kirim payload uji dari controller

```http
POST /api/v1/devices/:id/webhooks/test
Authorization: Bearer <JWT atau API token dengan scope webhook:test>
Content-Type: application/json

{
  "webhook": "webhook1",
  "event": "webhook.test",
  "payload": { "hello": "world" }
}
```

- `webhook` default `webhook1`; nilai selain `webhook2` dianggap `webhook1`.
- `event` default `webhook.test`; `payload` default
  `{ "note": "Payload dummy dari controller." }`.
- Endpoint mengembalikan hasil attempt, termasuk signature yang dipakai:

  ```json
  {
    "ok": true,
    "webhook": "webhook1",
    "event": "webhook.test",
    "result": {
      "ok": true,
      "attempt": 1,
      "attempts": [{ "attempt": 1, "ok": true, "status": 200, "statusText": "OK" }],
      "signature": "d0ef840334246bbec2e0fb97e1b5fffafcf54dce7c880acd80ef41f6c685c08f",
      "eventId": "evt_mxoxk9abc123def456",
      "event": "webhook.test"
    }
  }
  ```

  Jika gagal total, `result` berisi `{ "ok": false, "attempts": [...], "error": "..." }`
  dan HTTP response tetap `200` dengan `ok: false` (kecuali slot belum
  dikonfigurasi → `400 WEBHOOK_NOT_CONFIGURED`).
- `signature` di response adalah nilai **hex tanpa prefix** yang dipakai untuk
  `X-WA-Signature` (dan `X-Signature: sha256=<nilai yang sama>`).
- Endpoint ini **menunggu** hasil pengiriman (sinkron). Event nyata
  fire-and-forget.

### 7.2 Uji manual dengan curl

```bash
curl -X POST http://localhost:3000/api/v1/devices/d_contoh123/webhooks/test \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{"webhook":"webhook1","event":"webhook.test","payload":{"hello":"world"}}'

curl "http://localhost:3000/api/v1/logs?source=webhook&deviceId=d_contoh123&limit=20" \
  -H "Authorization: Bearer $JWT"
```

### 7.3 Uji verifikasi signature secara lokal

Simpan body persis seperti yang diterima (mis. ke `body.json`, tanpa newline
tambahan), lalu hitung:

```js
// cek-signature.js
const crypto = require('crypto');
const fs = require('fs');

const raw = fs.readFileSync('body.json');
const sig = crypto
  .createHmac('sha256', process.env.WA_WEBHOOK_TOKEN || '')
  .update(raw)
  .digest('hex');

console.log(`sha256=${sig}`);
```

```bash
WA_WEBHOOK_TOKEN=wb_contoh_token node cek-signature.js
```

Bandingkan hasilnya dengan header `X-Signature` (dan `X-WA-Signature` tanpa
prefix). Jika berbeda, periksa: body sudah di-parse/ubah, ada newline tambahan,
atau token yang dipakai bukan token slot tersebut.

## 8. Troubleshooting

| Gejala | Kemungkinan penyebab | Tindakan |
|---|---|---|
| Tidak ada request sama sekali | Slot URL kosong, atau device tidak punya webhook. | Isi `webhook1`/`webhook2` lewat Edit Device, lalu uji dengan endpoint test. |
| Hanya satu slot yang menerima | Slot lain kosong, atau URL-nya error sendiri. | Cek log `webhook2 attempt ...`; kedua slot independen. |
| `401` dari penerima | Signature dihitung dari body yang sudah diubah, atau token beda. | Verifikasi raw body; pastikan token sama dengan `wbtoken1/2` slot yang dipakai. |
| `webhook1 attempt 3/3 gagal` | DNS/SSL/connection refused/timeout > 5 detik. | Pastikan URL publik reachable dari server controller; naikkan performa endpoint. |
| Event terlewat saat penerima down | Tidak ada antrean persisten; hanya 3 attempt. | Penerima harus idempoten dan menyediakan endpoint cepat; rekonsiliasi lewat `GET /api/v1/messages`. |
| Status terlihat “mundur” | Update status tidak monoton. | Simpan status tertinggi yang pernah diterima. |
| Media tidak bisa diunduh dari `media_path` | Path lokal server, bukan URL. | Ambil lewat `GET /api/v1/media/:id` dengan token. |
| Token webhook terlihat oleh user shared | `presentDevice()` tidak menyembunyikan `wbtoken1/2`. | Batasi sharing device; gunakan secret khusus. |

## 9. Batasan yang diketahui

- Tidak ada timestamp/nonce yang ikut ditandatangani, sehingga tidak ada
  proteksi replay bawaan selain idempotensi berbasis `id` event / ID pesan.
- Tidak ada URL media bertanda tangan, `expires_at`, atau CDN.
- Tidak ada jaminan urutan event dan tidak ada retry setelah 3 attempt.
- Tidak ada webhook global; hanya dua slot per device.
- Token webhook tidak dienkripsi dan saat ini ikut terkirim ke user shared.
- Tidak ada validasi URL/secret saat menyimpan device (termasuk proteksi SSRF).
- `messages` tidak membawa nama kontak/grup yang sudah di-resolve; gunakan API
  `/api/v1/messages` atau `/api/v1/messages/conversations` bila perlu.

## 10. Checklist integrasi

1. Sediakan endpoint `POST` HTTPS yang membalas `2xx` secepat mungkin
   (idealnya < 1 detik) dan memproses lanjutan secara async.
2. Baca **raw body**; verifikasi `X-Signature` (`sha256=<hex>`, atau
   `X-WA-Signature` hex tanpa prefix) dengan HMAC-SHA256.
3. Simpan `data.id` / `data.chatid` (ID pesan WhatsApp `3EB0...`) untuk
   idempotensi; gunakan `data.jid` sebagai alamat chat.
4. Tangani `event` yang tidak dikenal dengan aman (abaikan, jangan error 500).
5. Untuk media, panggil `GET /api/v1/media/:data.id` dengan API token
   `messages:read`.
6. Simpan status tertinggi per pesan; jangan menimpa `read` dengan
   `delivered`.
7. Isi **kedua** slot hanya jika memang butuh redundansi.
8. Pantau log `source=webhook` di halaman Logs.
9. Uji dengan `POST /api/v1/devices/:id/webhooks/test` sebelum mengandalkan
   event nyata.
