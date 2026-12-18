# WhatsApp API per-device (Baileys)

Proses Node **satu device = satu proses = satu koneksi WhatsApp**. Dijalankan oleh
PM2 dari controller WA Manager (`backend root`). Controller mem-proxy permintaan
QR/pairing/status/logout/send ke proses ini dan proses ini melaporkan pesan masuk,
ACK, serta event koneksi kembali ke controller.

> Jangan start proses ini bersamaan dengan controller yang juga membuka koneksi
> Baileys untuk device yang sama — hanya satu koneksi per akun WA.

## Versi Baileys

Memakai **`@whiskeysockets/baileys` 7.x** (Node 20+, repo ini pakai Node 22). Versi
6.x tidak lagi menangani alamat **LID** (`<id>@lid`) yang dipakai WhatsApp Web
terbaru, sehingga socket bisa `connected` tapi setiap query `Timed Out` dan `send`
dibalas `bad-request`. Kalau muncul gejala itu, pastikan dependency tetap di 7.x:

```bash
# dari root repo (dependency backend ada di package.json root)
npm install @whiskeysockets/baileys@^7.2.3
```

## Dijalankan controller (produksi)

Controller memanggil:

```js
pm2.start({
  name: device.pm_name,
  cwd: '<repo>',
  script: 'src/device/server.js',
  env: {
    PORT, TOKEN, NAMADEVICE, NO_WA, DEVICE_ID,
    SESSION_DIR, MEDIA_ROOT, CONTROLLER_URL, CONTROLLER_TOKEN, LOG_LEVEL,
    WEBHOOK1, WBTOKEN1, WEBHOOK2, WBTOKEN2,
  },
});
```

Cukup tekan **Start** di Dashboard. Tidak perlu env manual.

## Endpoint

Semua endpoint operasional butuh header `X-Device-Token` (token device).

| Method | Path       | Keterangan |
| ------ | ---------- | ---------- |
| GET    | `/health`  | Tanpa auth. Status ringkas proses. |
| GET    | `/status`  | Status WA: `disconnected/connecting/waiting_qr/pairing/connected/logged_out`. |
| POST   | `/qr`      | Minta QR (data URL PNG). |
| POST   | `/pairing` | Body `{ number }` → pairing code. |
| POST   | `/logout`  | Putuskan & hapus file session. |
| POST   | `/send`    | Body `{ number, type, body, caption, mediaPath\|mediaBase64, mediaMime, fileName }`. |

## Melapor ke controller

Header `X-Device-Token` (sama dengan `TOKEN`):

- `POST /api/v1/internal/messages/incoming` — pesan masuk. Untuk pesan grup
  (`@g.us`/`@newsletter`) ikut dikirim `senderJid`, `senderNumber`, `senderLid`,
  dan `senderName` (dari `key.participant` + `pushName`) supaya controller bisa
  menampilkan siapa pengirimnya.
- `POST /api/v1/internal/messages/status` — ACK (`waMessageId`, status Baileys).
- `POST /api/v1/internal/events` — event koneksi (`connection.open`, `connection.close`, `device.error`).

Pesan yang tidak punya isi tampil (bukan teks, tanpa caption, dan bukan media —
mis. reaction/protocol/poll yang belum didukung) **tidak dilaporkan**. Status
(`status@broadcast`) diabaikan di level socket (`shouldIgnoreJid`) supaya tidak
memicu error `no sender key record` berulang.

Webhook (webhook1/webhook2) **dikirim controller**, bukan proses device, supaya
retry, signature `X-WA-Signature`, dan audit tetap satu tempat. Detail event
dan payload ada di [`WEBHOOK.md`](WEBHOOK.md).

## Menjalankan manual (development)

```bash
cp .env.example .env
# isi PORT, TOKEN, DEVICE_ID, dll
npm install
npm run dev
```

## Media pesan masuk

Media masuk diunduh Baileys dan disimpan ke `MEDIA_ROOT/<device-id>/`, lalu path-nya
dilaporkan ke controller (controller yang menyajikan file). Kosongkan `MEDIA_ROOT`
untuk menonaktifkan penyimpanan media masuk.

## Ketahanan koneksi

Baileys kadang "deaf": socket masih `connected` tapi query tidak jalan dan event
`close` tidak pernah dikirim (biasanya diawali log `unexpected error in 'init queries'`
/ `Timed Out`). Proses device menanganinya:

- **Watchdog** mengirim probe `onWhatsApp` berkala; kalau gagal → reconnect paksa.
- **Send gagal** dibedakan dua macam:
  - error koneksi pasti (`Timed Out`, `connection closed`, `stream errored`, dst.) →
    reconnect paksa dan balas `DEVICE_NOT_CONNECTED` (controller menahan pesan tetap
    `pending` lalu retry).
  - `bad-request` → **diprobe dulu** dengan `onWhatsApp`. Kalau socket masih sehat,
    berarti pesan ditolak server (mis. nomor/konten tidak valid) → balas
    `SEND_FAILED` (502) **tanpa** membuang session. Kalau probe gagal, baru dianggap
    koneksi rusak. Ini mencegah satu penolakan pesan menghapus session yang sehat.
- **Cooldown** reconnect supaya tidak loop.
- Setelah gagal berkali-kali, proses berhenti reconnect dan status jadi
  `disconnected` dengan catatan **"Perlu pairing ulang."** — lakukan **Logout** lalu
  pairing ulang dari Dashboard.
- **Socket macet** (status `connecting` tanpa QR dan tanpa `close`) tidak lagi
  menyandera device: saat user menekan **Refresh QR** / **Minta Pairing Code**,
  socket macet dibuang, penghitung reconnect direset, dan Baileys membuat socket
  baru. Jadi QR selalu bisa diminta ulang tanpa perlu restart proses.

Env opsional:

| Variable | Default | Fungsi |
| --- | --- | --- |
| `WA_QUERY_TIMEOUT_MS` | `60000` | Timeout query Baileys. |
| `WA_CONNECT_TIMEOUT_MS` | `60000` | Timeout koneksi. |
| `WA_KEEPALIVE_MS` | `30000` | Interval keep-alive WebSocket. |
| `WATCHDOG_INTERVAL_MS` | `45000` | Interval probe watchdog. |
| `RECONNECT_COOLDOWN_MS` | `15000` | Jeda minimum antar reconnect paksa. |
| `MAX_SEND_FAILURES` | `5` | Gagal kirim berturut sebelum menyerah & minta pairing ulang. |

