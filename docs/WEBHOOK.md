# Panduan Webhook — WA Manager

Dokumen ini menjelaskan **perilaku webhook yang benar-benar dijalankan kode**
di repo ini. Semua contoh di sini bisa diverifikasi langsung ke
`src/services/webhook/webhookService.js`, `src/routes/internal.js`, dan
`src/routes/webhooks.js`.

Jika ada panduan lama yang menyebut header `X-Webhook-Signature`,
`X-Webhook-Id`, `sha256=...`, URL media bertanda tangan, atau field
`previous_status`, itu **bukan** perilaku aplikasi ini.

## 1. Ringkasan

- Webhook **dikirim oleh controller**, bukan oleh proses device Baileys.
  Proses device hanya melapor ke controller lewat `/api/v1/internal/*`
  (lihat [`KOMUNIKASI.md`](KOMUNIKASI.md)). Controller yang menandatangani,
  mengirim, retry, dan mencatat log.
- Setiap device punya **dua slot webhook independen**: `webhook1` dan
  `webhook2` (masing-masing dengan token `wbtoken1` / `wbtoken2`).
- Jika kedua slot diisi, keduanya dikirim **paralel** untuk event yang sama.
  Tidak ada webhook global/fallback: device tanpa URL tidak mengirim apa pun.
- Format body selalu sama:

  ```json
  {
    "event": "messages.upsert",
    "timestamp": "2026-12-17T07:12:18.460Z",
    "deviceId": "d_mxoxk9knciepsu",
    "data": { }
  }
  ```

- Autentikasi penerima memakai header **`X-WA-Signature`** berisi
  **hex HMAC-SHA256** dari body mentah, dengan kunci = token webhook slot
  tersebut. Tidak ada prefix `sha256=`.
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
X-WA-Signature: <hex HMAC-SHA256>
```

Perhitungan di kode:

```js
crypto
  .createHmac('sha256', String(token || ''))
  .update(JSON.stringify(body))
  .digest('hex');
```

Konsekuensi yang harus diperhatikan penerima:

1. **Tanda tangan dihitung dari body yang dikirim apa adanya.** Jangan
   `JSON.parse` lalu `JSON.stringify` ulang sebelum verifikasi: urutan key,
   spasi, dan encoding bisa berubah sehingga HMAC tidak cocok. Simpan raw body.
2. **Hex lowercase, tanpa prefix.** Nilai contoh:
   `d159a6a4301c636dad2ff0cd7ffa39e84e6586183f41a1eea5a48c3d62dc8bd6`.
   Jangan bandingkan dengan `sha256=...`.
3. **Jika token kosong, HMAC tetap dihitung dengan kunci string kosong.**
   Webhook tanpa token masih bisa diverifikasi siapa pun. Selalu isi token.
4. **Tidak ada timestamp/nonce di signature**, jadi signature sama untuk body
   yang sama. Lindungi dari replay di sisi penerima bila perlu (mis. simpan
   `data.id` untuk `messages.upsert`).
5. **Tidak ada header tambahan** seperti `X-Webhook-Id`, `X-Webhook-Event`,
   atau `X-Webhook-Attempt`. Nama event hanya ada di body (`event`).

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
    const got = String(req.get('X-WA-Signature') || '').toLowerCase();

    const a = Buffer.from(expected);
    const b = Buffer.from(got);
    const valid =
      a.length === b.length && crypto.timingSafeEqual(a, b);

    if (!valid) return res.status(401).json({ ok: false });

    const payload = JSON.parse(raw.toString('utf8'));
    // payload.event, payload.deviceId, payload.data
    res.json({ ok: true });
  }
);
```

### Verifikasi — PHP / Laravel

```php
use Illuminate\Http\Request;

Route::post('/hooks/wa', function (Request $request) {
    $raw = $request->getContent(); // raw body, bukan $request->all()
    $token = config('services.wa.webhook_token');
    $expected = hash_hmac('sha256', $raw, (string) $token);
    $got = strtolower((string) $request->header('X-WA-Signature'));

    if (!hash_equals($expected, $got)) {
        return response()->json(['ok' => false], 401);
    }

    $payload = json_decode($raw, true);
    // $payload['event'], $payload['deviceId'], $payload['data']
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
TOKEN = "wb_contoh_token"  # dari env, jangan hardcode

@app.post("/hooks/wa")
def hook():
    raw = request.get_data()  # bytes mentah
    expected = hmac.new(TOKEN.encode(), raw, hashlib.sha256).hexdigest()
    got = (request.headers.get("X-WA-Signature") or "").lower()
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
    got := strings.ToLower(r.Header.Get("X-WA-Signature"))

    if !hmac.Equal([]byte(expected), []byte(got)) {
        w.WriteHeader(http.StatusUnauthorized)
        return
    }
    var payload struct {
        Event     string          `json:"event"`
        Timestamp string          `json:"timestamp"`
        DeviceID  string          `json:"deviceId"`
        Data      json.RawMessage `json:"data"`
    }
    _ = json.Unmarshal(raw, &payload)
    w.Header().Set("Content-Type", "application/json")
    w.Write([]byte(`{"ok":true}`))
}
```

## 4. Event yang dikirim

| Event | Kapan | Isi `data` |
|---|---|---|
| `messages.upsert` | Pesan baru tersimpan (masuk, atau `fromMe=true` dari HP/WA Web). | Baris tabel `messages` (lihat tabel field di bawah). |
| `message.status` | ACK dari WhatsApp mengubah status pesan yang dikenal. | `{ "waMessageId": "...", "status": "delivered" }` |
| `connection.open` | Sesi WhatsApp berhasil terhubung. | `{ "number": "6281234567890" }` |
| `connection.close` | Koneksi WA terputus. | `{ "statusCode": 428, "shouldReconnect": true }` |
| `pairing.code` | Pairing code berhasil dibuat (bukan isi kodenya). | `{ "number": "6281234567890" }` |
| `device.error` | Error koneksi/reconnect di proses device. | `{ "error": "..." }` |
| `webhook.test` | Hanya dari endpoint test manual. | Payload yang dikirim pemanggil. |

Event lain bisa muncul jika proses device mengirim nama event kustom lewat
`POST /api/v1/internal/events`; controller meneruskannya dengan nama tersebut.

### 4.1 `messages.upsert`

`data` adalah **baris database `messages` apa adanya** (bukan objek Baileys,
bukan bentuk response API yang sudah didekorasi). Field:

| Field | Tipe | Keterangan |
|---|---|---|
| `id` | string | ID internal pesan (`m_...`). Berguna untuk dedupe di sisi penerima. |
| `device_id` | string | ID device pengirim event. Sama dengan `deviceId` di envelope. |
| `wa_message_id` | string \| null | ID pesan WhatsApp (dipakai untuk ACK). |
| `number` | string | Nomor lawan chat (digit). Untuk grup/newsletter berisi digit JID grup, bukan nomor pengirim. |
| `chat_id` | string \| null | JID lengkap: `...@s.whatsapp.net`, `...@lid`, `...@g.us`, `...@newsletter`. |
| `sender_jid` | string \| null | JID pengirim asli untuk pesan grup (`key.participant`, bisa `@lid` atau `@s.whatsapp.net`). `null` untuk chat pribadi. |
| `sender_number` | string \| null | Nomor telepon pengirim grup (PN hasil resolve LID). `null` jika belum ter-resolve / chat pribadi. |
| `sender_lid` | string \| null | LID pengirim grup bila diketahui. |
| `sender_name` | string \| null | pushName pengirim saat mengirim pesan grup. |
| `direction` | `in` \| `out` | `out` untuk pesan yang dikirim dari aplikasi ini maupun dari HP sendiri. |
| `source` | `rest_api` \| `pesan_murni` | `rest_api` = dikirim lewat API/antrean; `pesan_murni` = dari WhatsApp langsung. **Di event ini nilainya praktis selalu `pesan_murni`**, karena pesan `rest_api` tidak memicu webhook (lihat bawah). |
| `type` | string | `text`, `image`, `video`, `audio`, `document`. |
| `body` | string \| null | Teks pesan. Untuk media biasanya kosong; caption ada di `caption`. |
| `media_path` | string \| null | Path absolut file di server controller (bukan URL publik). |
| `media_mime` | string \| null | MIME file media. |
| `media_size` | number \| null | Ukuran byte. |
| `caption` | string \| null | Caption media. |
| `status` | string | `pending`, `sent`, `delivered`, `read`, `failed`. |
| `ack_at` | string \| null | Waktu ACK `read`/`failed`; untuk pesan masuk diisi saat insert. |
| `created_at` | string | Waktu simpan di SQLite, format UTC `YYYY-MM-DD HH:MM:SS`. |

Contoh lengkap:

```json
{
  "event": "messages.upsert",
  "timestamp": "2026-12-17T07:12:18.460Z",
  "deviceId": "d_contoh123",
  "data": {
    "id": "m_contoh1",
    "device_id": "d_contoh123",
    "wa_message_id": "3EB0ABCDEF1234",
    "number": "6281234567890",
    "chat_id": "6281234567890@s.whatsapp.net",
    "sender_jid": null,
    "sender_number": null,
    "sender_lid": null,
    "sender_name": null,
    "direction": "in",
    "source": "pesan_murni",
    "type": "text",
    "body": "Halo",
    "media_path": null,
    "media_mime": null,
    "media_size": null,
    "caption": null,
    "status": "delivered",
    "ack_at": "2026-12-17 07:12:18",
    "created_at": "2026-12-17 07:12:18"
  }
}
```

Untuk body di atas, dengan `wbtoken1 = wb_contoh_token`, **body mentah yang
ditandatangani** adalah JSON minified berikut (542 byte, tanpa newline):

```json
{"event":"messages.upsert","timestamp":"2026-12-17T07:12:18.460Z","deviceId":"d_contoh123","data":{"id":"m_contoh1","device_id":"d_contoh123","wa_message_id":"3EB0ABCDEF1234","number":"6281234567890","chat_id":"6281234567890@s.whatsapp.net","sender_jid":null,"sender_number":null,"sender_lid":null,"sender_name":null,"direction":"in","source":"pesan_murni","type":"text","body":"Halo","media_path":null,"media_mime":null,"media_size":null,"caption":null,"status":"delivered","ack_at":"2026-12-17 07:12:18","created_at":"2026-12-17 07:12:18"}}
```

```text
X-WA-Signature: d159a6a4301c636dad2ff0cd7ffa39e84e6586183f41a1eea5a48c3d62dc8bd6
```

Contoh di atas hanya ilustrasi: `timestamp` berubah setiap pengiriman, jadi
signature asli selalu berbeda. Yang penting adalah **hitung ulang dari body
mentah yang Anda terima**, bukan dari versi yang sudah di-format ulang.

Hal yang **tidak** dikirim di `messages.upsert`:

- URL media yang bisa langsung diunduh. `media_path` hanya path lokal.
- `previous_status`, `is_history`, `pushName`, `is_group`, `quoted`, reaction.
- Status pengiriman awal untuk pesan masuk selalu `delivered` (bukan `read`),
  walau pengirim mungkin sudah membaca.

#### Kapan `messages.upsert` **tidak** terkirim

Webhook ini hanya dipicu oleh laporan proses device
(`POST /api/v1/internal/messages/incoming`). Akibatnya:

- **Pesan yang dikirim lewat REST API tidak memicu `messages.upsert`.**
  Endpoint `POST /api/v1/messages/text` dan `/messages/media` hanya memasukkan
  pesan ke antrean dan membalas `202`; gunakan `GET /api/v1/messages/:id`
  atau event `message.status` untuk memantau hasilnya.
- Echo `fromMe=true` dari pesan yang dikirim lewat API biasanya juga tidak
  memicu webhook, karena `wa_message_id`-nya sudah tersimpan dan dianggap
  duplikat. Namun ada kemungkinan balapan waktu: jika echo tiba sebelum
  controller menyimpan `wa_message_id`, pesan bisa tercatat dua kali dan
  memicu webhook. Karena itu penerima webhook sebaiknya tetap idempoten.
- Pesan yang dikirim dari HP/WA Web (bukan lewat API) **akan** memicu
  `messages.upsert` dengan `direction=out`, `source=pesan_murni`,
  `status=sent` — **kecuali** pesan tanpa isi tampil (tanpa teks, caption, dan
  bukan media; mis. reaction/poll/protocol atau tipe belum didukung). Pesan
  seperti itu tidak disimpan dan tidak dikirim ke webhook.
- Status/Story (`status@broadcast`) diabaikan di level socket, jadi tidak
  pernah memicu `messages.upsert` maupun error dekripsi.

### 4.2 `message.status`

```json
{
  "event": "message.status",
  "timestamp": "2026-12-17T07:13:02.112Z",
  "deviceId": "d_contoh123",
  "data": { "waMessageId": "3EB0ABCDEF1234", "status": "read" }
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

- Webhook ini hanya dikirim jika `UPDATE` benar-benar mengubah baris
  (`changes > 0`), yaitu `wa_message_id` dikenal untuk device tersebut.
- Status Baileys yang tidak dikenal (di luar `0–5`) diabaikan: tidak ada
  update DB dan tidak ada webhook.
- Urutan status **bisa turun** (mis. `read` lalu `delivered`) karena update di
  DB tidak membandingkan status lama. Jangan menganggap status selalu monoton.
- `ack_at` di database hanya diisi saat `read`/`failed`, tetapi `message.status`
  tidak membawa `ack_at`.

### 4.3 Event koneksi

`connection.open`:

```json
{ "event": "connection.open", "timestamp": "...", "deviceId": "d_...", "data": { "number": "6281234567890" } }
```

`connection.close`:

```json
{ "event": "connection.close", "timestamp": "...", "deviceId": "d_...", "data": { "statusCode": 428, "shouldReconnect": true } }
```

`pairing.code` **tidak** membawa kode pairing (kode hanya tampil di UI):

```json
{ "event": "pairing.code", "timestamp": "...", "deviceId": "d_...", "data": { "number": "6281234567890" } }
```

`device.error` membawa pesan error apa adanya. Bentuk yang mungkin muncul:

| Contoh `data.error` | Asal |
|---|---|
| `restore: <pesan>` | Gagal memulihkan session saat proses device start. |
| `reconnect: <pesan>` | Percobaan reconnect gagal. |
| `reconnect_give_up: <alasan>` | Reconnect dihentikan (mis. `loggedOut`, `badSession`). |
| `reconnect_exhausted` | Batas 5 percobaan reconnect habis. |
| `<pesan error lain>` | Error lain saat menyiapkan socket. |

```json
{ "event": "device.error", "timestamp": "...", "deviceId": "d_...", "data": { "error": "reconnect_exhausted" } }
```

`device.error` **tidak** berarti device pasti mati: proses PM2 bisa tetap
hidup sambil mencoba QR/pairing ulang. Cek status device lewat API sebelum
menganggapnya offline.

`connection.open/close`, `pairing.code`, dan `device.error` dikirim lewat
`POST /api/v1/internal/events`; controller mencatatnya ke log lalu meneruskan
ke kedua slot webhook.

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

- **Semua attempt memakai body dan signature yang sama.** `timestamp` dan
  signature dihitung sekali sebelum loop retry, jadi 3 attempt mengirim byte
  yang identik. Artinya: kalau penerima menerima body sama berulang, itu retry
  dari satu event — bukan event baru. Signature yang sama juga bisa dipakai
  penerima sebagai kunci dedupe.
- **Event nyata dikirim fire-and-forget.** Controller tidak menunggu hasil
  sebelum membalas HTTP ke proses device, jadi urutan tiba di penerima tidak
  dijamin sama dengan urutan kejadian.
- **Setiap attempt dicatat ke tabel `logs`** (`source=webhook`,
  `category=webhook`). Attempt yang mendapat response HTTP dicatat
  `webhook1 attempt 1/3 -> 200` (level `INFO` jika 2xx, `WARN` jika bukan).
  Attempt yang gagal di level jaringan/timeout dicatat
  `webhook1 attempt 2/3 gagal` (`WARN`, dan `ERROR` pada attempt terakhir).
- **Body response penerima diabaikan.** Controller tidak membaca JSON balasan,
  hanya status code.
- **`webhook1` dan `webhook2` dikirim paralel** lewat `Promise.allSettled`;
  kegagalan salah satu tidak membatalkan yang lain.
- **Tidak ada antrean webhook persisten.** Pengiriman berjalan di latar
  belakang proses controller (fire-and-forget). Jika controller mati di tengah
  retry, event tersebut hilang.
- **Event yang gagal total tidak dikirim ulang otomatis** setelah attempt
  ketiga. Tidak ada dead-letter queue atau tombol replay.
- **`messages.upsert` hanya terkirim sekali per pesan baru.** Pesan duplikat
  (mis. laporan ulang `wa_message_id` yang sama) dibalas
  `{ ok: true, duplicate: true }` dan **tidak** memicu webhook lagi.

## 6. Mengambil media

Karena `media_path` adalah path lokal, penerima webhook harus mengambil file
lewat API controller:

```http
GET /api/v1/media/:messageId
Authorization: Bearer <JWT atau API token dengan scope messages:read>
```

atau untuk tag `<img>`/`<video>` yang tidak bisa mengirim header:

```text
GET /api/v1/media/m_contoh1?token=<JWT atau API token>
```

- Endpoint mengecek ulang apakah user/token berhak atas device pemilik pesan.
- File harus berada di dalam `storage/media`; path di luar itu ditolak.
- `messageId` adalah `data.id` dari webhook, **bukan** `wa_message_id`.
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
      "signature": "d0ef840334246bbec2e0fb97e1b5fffafcf54dce7c880acd80ef41f6c685c08f"
    }
  }
  ```

  Jika gagal total, `result` berisi `{ "ok": false, "attempts": [...], "error": "..." }`
  dan HTTP response tetap `200` dengan `ok: false` (kecuali slot belum
  dikonfigurasi → `400 WEBHOOK_NOT_CONFIGURED`).
- `signature` di response hanyalah nilai yang dipakai untuk attempt tersebut
  (berubah setiap request karena `timestamp` berubah). Gunakan nilainya untuk
  membandingkan dengan header yang diterima penerima pada request yang sama.
- Endpoint ini **menunggu** hasil pengiriman (sinkron): response baru dikirim
  setelah attempt selesai/gagal. Ini berbeda dari event nyata yang
  fire-and-forget.
- Endpoint ini memakai jalur pengiriman yang sama (retry, timeout, HMAC),
  jadi cocok untuk menguji verifikasi signature di sisi penerima.

### 7.2 Uji manual dengan curl

```bash
# 1) Kirim event uji
curl -X POST http://localhost:3000/api/v1/devices/d_contoh123/webhooks/test \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{"webhook":"webhook1","event":"webhook.test","payload":{"hello":"world"}}'

# 2) Cek log pengiriman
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

const raw = fs.readFileSync('body.json'); // Buffer, jangan diubah
const sig = crypto
  .createHmac('sha256', process.env.WA_WEBHOOK_TOKEN || '')
  .update(raw)
  .digest('hex');

console.log(sig);
```

```bash
WA_WEBHOOK_TOKEN=wb_contoh_token node cek-signature.js
```

Bandingkan hasilnya dengan header `X-WA-Signature`. Jika berbeda, periksa:
body sudah di-parse/ubah, ada newline tambahan, atau token yang dipakai bukan
token slot tersebut.

## 8. Troubleshooting

| Gejala | Kemungkinan penyebab | Tindakan |
|---|---|---|
| Tidak ada request sama sekali | Slot URL kosong, atau device tidak punya webhook. | Isi `webhook1`/`webhook2` lewat Edit Device, lalu uji dengan endpoint test. |
| Hanya satu slot yang menerima | Slot lain kosong, atau URL-nya error sendiri. | Cek log `webhook2 attempt ...`; kedua slot independen. |
| `401` dari penerima | Signature dihitung dari body yang sudah diubah, atau token beda. | Verifikasi raw body; pastikan token sama dengan `wbtoken1/2` slot yang dipakai. |
| `webhook1 attempt 3/3 gagal` | DNS/SSL/connection refused/timeout > 5 detik. | Pastikan URL publik reachable dari server controller; naikkan performa endpoint. |
| Event terlewat saat penerima down | Tidak ada antrean persisten; hanya 3 attempt. | Penerima harus idempoten dan menyediakan endpoint cepat; rekonsiliasi lewat `GET /api/v1/messages`. |
| Status terlihat “mundur” | Update status tidak monoton. | Simpan status tertinggi yang pernah diterima, jangan menimpa dengan yang lebih rendah. |
| Media tidak bisa diunduh dari `media_path` | Path lokal server, bukan URL. | Ambil lewat `GET /api/v1/media/:id` dengan token. |
| Pesan tipe lain datang sebagai teks kosong | Tipe yang tidak dikenali (reaction, poll, dll.) dipetakan ke `type=text`, `body=""`. Sejak perbaikan filter kosong, pesan seperti ini **tidak disimpan dan tidak dikirim** ke `messages.upsert`. | — |
| Token webhook terlihat oleh user shared | `presentDevice()` tidak menyembunyikan `wbtoken1/2`. | Batasi sharing device; gunakan secret khusus; tunggu perbaikan. |

## 9. Batasan yang diketahui

Hal-hal berikut **belum** ada di kode dan tidak boleh diasumsikan oleh
integrator:

- Tidak ada `X-Webhook-Id`, `X-Webhook-Event`, `X-Webhook-Attempt`, atau
  versi API di header/body.
- Tidak ada prefix `sha256=` pada signature.
- Tidak ada timestamp/nonce yang ikut ditandatangani, sehingga tidak ada
  proteksi replay bawaan.
- Tidak ada URL media bertanda tangan, `expires_at`, atau CDN.
- Tidak ada `previous_status` pada `message.status`.
- Tidak ada jaminan urutan event dan tidak ada retry setelah 3 attempt.
- Tidak ada webhook global; hanya dua slot per device.
- Token webhook tidak dienkripsi dan saat ini ikut terkirim ke user shared.
- Tidak ada validasi URL/secret saat menyimpan device (termasuk proteksi SSRF).
- `messages.upsert` tidak membawa nama kontak/grup; jika butuh nama tampilan,
  gunakan API `/api/v1/messages` atau `/api/v1/messages/conversations`.
- Payload adalah baris DB, sehingga penamaan field memakai `snake_case`
  (`device_id`, `wa_message_id`, `chat_id`, `media_path`), bukan camelCase.

## 10. Checklist integrasi

1. Sediakan endpoint `POST` HTTPS yang membalas `2xx` secepat mungkin
   (idealnya < 1 detik) dan memproses lanjutan secara async.
2. Baca **raw body**; verifikasi `X-WA-Signature` dengan HMAC-SHA256 dan
   perbandingan constant-time sebelum parsing.
3. Simpan `data.id` (atau `waMessageId`) untuk idempotensi; jangan proses dua
   kali jika event yang sama datang lagi.
4. Tangani `event` yang tidak dikenal dengan aman (abaikan, jangan error 500).
5. Untuk media, panggil `GET /api/v1/media/:data.id` dengan API token
   `messages:read`.
6. Simpan status tertinggi per pesan; jangan menimpa `read` dengan
   `delivered`.
7. Isi **kedua** slot hanya jika memang butuh redundansi; keduanya menerima
   event yang sama secara paralel.
8. Pantau log `source=webhook` di halaman Logs untuk melihat attempt dan
   status HTTP.
9. Uji dengan `POST /api/v1/devices/:id/webhooks/test` sebelum mengandalkan
   event nyata.