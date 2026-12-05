# Roadmap — Arsitektur 2 Service (Control + Worker)

> **Dokumen acuan eksekusi.** Dibaca AI/model mana pun yang melanjutkan pekerjaan ini.
> Fokus: memecah **satu proses** gateway WhatsApp menjadi **1 control/main** + **N worker (1 worker = 1 device/instance)**.
> **Jangan melebarkan topik** di luar daftar Fase di bawah. Fitur tetap sama.
>
> Status: ⬜ belum · 🟨 jalan · ✅ selesai

---

## 1. Tujuan & batasan

**Tujuan**
- Proses main hanya melayani: dashboard, REST API, socket.io, DB (Sequelize), webhook, auth.
- Setiap device WhatsApp (Baileys) dijalankan di **proses worker sendiri** → event loop terpisah, CPU crypto/protobuf/media tidak memblokir main.
- Bisa 1 atau lebih worker; uji **flow data** dan **multi-worker**.

**Batasan (jangan dilanggar)**
- 1 nomor WhatsApp = tepat 1 proses (hindari `connectionReplaced`/440).
- Worker **tidak** menulis DB & tidak membuka socket.io/webhook. Semua itu di main.
- Fitur, API, dan perilaku publik **tidak berubah**.
- Mode `embedded` (satu proses, perilaku lama) tetap ada sebagai default agar tes & deploy lama aman.

---

## 2. Arsitektur

```
┌──────────────── Control / Main (1 proses, PM2) ────────────────┐
│ Express + dashboard (HTTP), socket.io, Sequelize (DB),          │
│ webhook, auth, gateway API, WorkerSupervisor                    │
│   supervisor ──fork──► worker(device A)                         │
│              ──fork──► worker(device B)                         │
└────────────────────────────────────────────────────────────────┘
        │ IPC (child_process.fork, serialization: advanced)
        ▼
┌──────────── Worker (1 proses per device) ─────────────┐
│ WhatsAppInstance (Baileys) + authStore (folder auth)  │
│ Event → kirim ke main. Perintah → jalankan di sini.   │
└───────────────────────────────────────────────────────┘
```

**Keputusan**
- Transport default = **Node IPC** (`process.send` / `child.on("message")`) via `child_process.fork` dengan `serialization: "advanced"` (Buffer lolos apa adanya). Alasan: tanpa port/token/CORS, child otomatis anak PM2, Buffer native.
- Transport alternatif = **WebSocket** (`WA_WORKER_TRANSPORT=ws`, F6c): worker menjadi **aplikasi PM2 mandiri** (`wa-worker-<key>`), main menyambung sebagai client. Dipakai bila ingin worker terlihat & di-restart langsung oleh PM2.
- Supervisor mem-fork **1 worker per device**. Jumlah worker = jumlah device (otomatis "1 atau lebih").
- Worker dimatikan bila dihapus; di-restart otomatis (backoff) bila crash selama device masih aktif. Pada transport `ws`, restart ditangani PM2 dan client WS menyambung ulang otomatis.
- **Fase lanjutan:** worker pool (§5 F6d) — belum dikerjakan. Jangan melebarkan topik tanpa menyelesaikan sub-fase berurutan.

---

## 3. Protokol IPC

Arah **main → worker**:
```
{ t: "hello", token }            // handshake (wajib pertama)
{ t: "rpc", id, method, args }   // panggil method, args = array
{ t: "shutdown" }                // minta berhenti
```
Arah **worker → main**:
```
{ t: "hello:ok" }                // handshake diterima (token cocok)
{ t: "hello:err", error }        // handshake gagal -> worker keluar
{ t: "rpc:ok", id, result }
{ t: "rpc:err", id, error: { name, message, statusCode } }
{ t: "event", name, payload }    // name: status | state | message | message:history | message.update | contacts:set | contacts:upsert | contacts:update
```

> Token (`WA_WORKER_TOKEN`) diverifikasi saat handshake oleh transport server. Bila
> `WA_WORKER_TOKEN` kosong, token diturunkan secara **deterministik** dari `instance_key` +
> `JWT_SECRET` (HMAC-SHA256) — bukan acak — agar worker mandiri (PM2/ws) tetap bisa
> disambung ulang setelah main di-restart. Pada transport jaringan (ws) token inilah
> yang mencegah proses lain menyambung ke worker; worker default hanya mendengar di
> `127.0.0.1` (`WA_WORKER_HOST`).

**Method worker:** `start`, `stop`, `logout`, `redial`, `configure`, `sendText`, `sendMedia`, `sendContact`, `sendPresence`, `isOnWhatsApp`, `downloadMedia`, `groupName`, `readMessages`, `requestPairingCode`, `info`.

---

## 4. Peta file

| File | Aksi |
|---|---|
| `ROADMAP-WORKER.md` | ✅ dokumen ini |
| `src/api/whatsapp/serialize.js` | ＋ sanitasi payload (Long→number, Buffer, plain object) |
| `src/worker/whatsappWorker.js` | ＋ entry worker (Baileys + transport) |
| `src/worker/transport/index.js` | ＋ factory transport (ipc/ws) |
| `src/worker/transport/ipc.js` | ＋ transport IPC (fork + handshake token) |
| `src/worker/transport/ws.js` | ＋ transport jaringan WebSocket (F6c) |
| `src/worker/transport/wire.js` | ＋ codec JSON-friendly untuk Buffer (transport jaringan) |
| `src/api/whatsapp/instanceBridge.js` | ＋ wiring event instance → handler app (dipakai embedded & separated) |
| `src/api/whatsapp/workerClient.js` | ＋ proxy instance di main (EventEmitter + RPC) |
| `src/api/whatsapp/workerSupervisor.js` | ＋ manager separated (fork/restart/stop) |
| `src/api/whatsapp/workerLauncher.js` | ＋ peluncur worker PM2 mandiri (transport ws, F6c) |
| `src/api/whatsapp/managerEmbedded.js` | ＋ isi `manager.js` lama (dipindah) |
| `src/api/whatsapp/manager.js` | ⇄ dispatcher `arch` → embedded/supervisor; `stats()` tersedia di kedua mode |
| `src/api/whatsapp/instance.js` | ✎ getter `hasSocket`/`registered`, `readMessages`, event `state`, `info()` lengkap |
| `src/config/config.js` | ✎ `whatsapp.arch`, restart, `workerEntry` |
| `src/api/controllers/devices.controller.js` | ✎ jangan akses `.sock`/`.authState` langsung |
| `src/api/controllers/chats.controller.js` | ✎ pakai `isOnWhatsApp`/`readMessages` |
| `src/api/controllers/system.controller.js` | ＋ monitoring worker (admin) → `manager.stats()` |
| `src/server.js`, `ecosystem.config.js`, `README.md`, `CHANGELOG.md` | ✎ dokumentasi & boot |
| `test/fixtures/fakeWorker.js`, `test/worker.test.js` | ＋ uji flow data + multi-worker |
| `test/transport.test.js` | ＋ uji transport (codec wire, handshake token ipc/ws, launcher PM2) |

Konfigurasi baru: `WA_ARCH=embedded|separated` (default `embedded`), `WA_WORKER_RESTART_DELAY_MS`, `WA_WORKER_RESTART_MAX` (0 = tanpa batas), `WA_WORKER_ENTRY` (override path worker untuk tes), `WA_WORKER_TRANSPORT=ipc|ws` (default `ipc`), `WA_WORKER_TOKEN` (kosong = diturunkan deterministik dari key+JWT_SECRET), `WA_WORKER_HOST` (default `127.0.0.1`), `WA_WORKER_PORT_BASE` (default 41000), `WA_WORKER_PORT_RANGE` (default 1000), `WA_WORKER_PM2_PREFIX` (default `wa-worker-`). Pemulihan: `WA_RECOVER_INTERVAL_MS` (default 120000 ms, `0` = mati, minimum 30000 ms).

---

## 5. Fase

- ✅ **F0** Config `WA_ARCH` + `serialize.js` + getter/event di `instance.js`.
- ✅ **F1** `whatsappWorker.js` (entry + protokol).
- ✅ **F2** `instanceBridge.js`, `workerClient.js`, `workerSupervisor.js`, `managerEmbedded.js`, dispatcher `manager.js`.
- ✅ **F3** Kabel ulang controller (devices/chats) agar netral terhadap embedded/separated.
- ✅ **F4** Boot/shutdown, `ecosystem.config.js`, README, CHANGELOG.
- ✅ **F5** `test/worker.test.js` (fake worker): flow data + multi-worker + RPC kirim.
- ✅ **F6a** Health & monitoring worker: `manager.stats()` (kedua mode), `GET /api/workers` (admin), `/api/status` diperluas (arch + jumlah worker). Tanpa mengubah protokol/fitur.
- ✅ **F6b** Abstraksi transport: transport IPC dipindah ke modul swappable (`src/worker/transport`, pilih via `WA_WORKER_TRANSPORT=ipc|ws`) + **token handshake** worker antar-proses (`WA_WORKER_TOKEN`). Perilaku publik tidak berubah.
- ✅ **F6c** Worker mandiri di PM2 (transport jaringan WebSocket): worker menjadi aplikasi PM2 sendiri (`wa-worker-<key>`, diluncurkan main lewat API programatik `pm2`), main menjadi client WS. Port unik per worker (stabil saat restart), token handshake, reconnect otomatis. Transport `ipc` tetap default.
- ⬜ **F6d** Worker pool: satu proses menangani beberapa device dengan batas konkurensi. ⚠️ **Perlu tinjauan ulang** vs aturan "1 nomor = 1 socket/proses" (Baileys tetap 1 koneksi per nomor; pool hanya menyiasati jumlah proses). Jangan mulai sebelum F6c.

> **Urutan wajib:** F6a → F6b → F6c → F6d. Jangan lompat ke F6c/F6d; itu mengubah topologi proses dan kontrak transport yang sudah dipilih (§2).

---

## 6. Definisi selesai (acceptance)

**Status: ✅ terpenuhi (F0–F5) · ➕ F6a · ➕ F6b · ➕ F6c terpenuhi.**

1. `WA_ARCH=embedded` → seluruh tes lama tetap lolos. `npm test` = **50/51**; satu-satunya gagal adalah **tes lama `markRead` yang sudah gagal sebelum pekerjaan ini** (baseline, tidak terkait).
2. `WA_ARCH=separated` + `test/worker.test.js`: 
   - `ensure(device)` men-fork 1 worker & `get()` mengembalikan proxy;
   - event `message` dari worker tersimpan ke DB (flow data);
   - `sendText` mengembalikan hasil RPC;
   - 2 device → 2 worker, event tidak tercampur (multi-worker);
   - `stats()` melaporkan arch/pid/online per device (F6a);
   - worker yang crash dihidupkan ulang otomatis;
   - `remove(device)` mematikan worker tanpa mengganggu worker lain.
3. `test/transport.test.js` (F6b/F6c): codec `wire.js` mempertahankan Buffer; handshake token IPC benar → RPC jalan; token salah → worker keluar; handshake + echo WS (Buffer aman) dan token WS salah → tidak tersambung; bind WS ganda ditolak `ready()` (`EADDRINUSE`); worker proses terpisah di atas WS menjawab RPC; helper launcher (nama app PM2, alokasi port unik, probe port OS, deteksi app salah arah/watch, reuse hanya untuk app sehat) benar.
4. `npm run lint` lolos (0 error, 0 warning). Tidak mengubah API publik.
5. Smoke PM2 (transport `ws`): `workerLauncher.spawn` menjalankan aplikasi PM2 `wa-worker-<key>`, RPC `start` berhasil, `stop` menghapus aplikasi dan melepas port.

**Catatan F6a (monitoring):** bentuk snapshot `manager.stats()` identik di kedua mode, tanpa kredensial (`instance_key` tidak disertakan). `/api/status` sengaja hanya membocorkan jumlah worker (aman tanpa auth); detail penuh ada di `/api/workers` (khusus admin).

**Catatan F6b (transport):** `WorkerClient` kini berbicara lewat transport (`setTransport`) alih-alih `child.send` langsung; supervisor membuat transport via factory. `client.child` tetap dipertahankan (kompatibilitas). Token handshake diverifikasi transport server; pada IPC token diteruskan lewat env, pada WS lewat pesan `hello`.

**Catatan F6c (worker mandiri):** aktif hanya bila `WA_WORKER_TRANSPORT=ws` (bersama `WA_ARCH=separated`). Supervisor memanggil `workerLauncher` yang memakai API programatik `pm2` untuk menjalankan/menggunakan ulang aplikasi `wa-worker-<key>`. Port dipilih dengan **mem-probe OS** (bind percobaan) mulai `WA_WORKER_PORT_BASE`, sehingga port yang dipegang proses lain (mis. worker yatim) tidak pernah diberikan. Client WS menyambung ulang otomatis (backoff) sehingga restart worker oleh PM2 maupun restart main tidak memutus sesi; token deterministik menjaga worker lama tetap bisa disambung. Transport `ipc` tetap default agar perilaku/tes lama aman.

**Pengaman anti-bentrok port (EADDRINUSE).** Lima lapis:
1. `workerEnv` **membuang metadata PM2** yang diwarisi main (`pm_exec_path`, `pm_id`, `name`, `exec_interpreter`, `NODE_APP_INSTANCE`, `PM2_USAGE`) sebelum diteruskan ke worker. Tanpa ini, saat main dikelola PM2, PM2 bisa keliru memakai metadata main (`src/server.js`) untuk membuat aplikasi worker.
2. **Probe port ke OS**: `resolvePort` mencoba bind tiap kandidat port (`WA_WORKER_PORT_BASE + n`) dan melewati port yang benar-benar sedang dipakai (termasuk proses yatim yang tidak lagi dikelola PM2), bukan hanya mengandalkan catatan di memori. Bila seluruh rentang terpakai, dipakai port ephemeral dari OS.
3. **Reklamasi proses yatim**: `pm2 delete` hanya menghapus aplikasi dari daftar PM2 — prosesnya bisa tetap hidup dan memegang port + sesi WhatsApp. Sebelum membuat worker, `workerLauncher` memindai proses `whatsappWorker.js` dengan `WA_WORKER_KEY` yang sama (via `/proc`, Linux) dan menghentikannya (`SIGTERM` → `SIGKILL` bila perlu), **kecuali** PID aplikasi PM2 yang sedang dipakai ulang. Setelah proses benar-benar keluar, port lamanya dipakai kembali sehingga tidak ada port creep. Di platform non-Linux langkah ini no-op; bentrok tetap dicegah lapis 2.
4. **Reuse aplikasi hanya bila sehat**: aplikasi PM2 lama dipakai ulang hanya jika `status=online`, `pm_exec_path` + `WA_WORKER_PORT` cocok, **tidak** memakai `watch`, uptime cukup lama, dan port benar-benar listening. Selain itu aplikasi dihapus lalu dibuat ulang di port bebas. Aplikasi worker selalu dibuat dengan `watch:false` agar perubahan file (termasuk state auth WhatsApp) tidak memicu restart-loop.
5. **Fail-fast bind**: bila server WS worker gagal `listen` (mis. `EADDRINUSE`), worker **keluar** agar PM2 me-restart di port bersih — tidak lagi "hidup" tanpa listening (zombie). Selain itu `src/server.js` punya pengaman: bila `WA_WORKER=1`, ia otomatis menjalankan entry worker alih-alih server HTTP.

Gejala yang ditangani: `listen EADDRINUSE :::PORT` berulang dari proses yang seharusnya worker, disertai log `Mode production`/`Realtime (socket.io) aktif` di app worker. Bila masih terjadi, bersihkan aplikasi usang sekali: `pm2 delete all && pm2 start ecosystem.config.js`.

**Catatan pemulihan instance terputus.** Tiga lapis, tidak saling menduplikasi koneksi (1 nomor = 1 proses tetap berlaku):
1. Backoff + watchdog di dalam `WhatsAppInstance` (`WA_RECONNECT_*`). Setiap transisi status ke `disconnected` juga memicu **healing langsung** (`_healDisconnected` → `_scheduleReconnect(0)` setelah jeda evaluasi 1 detik) agar jalur yang kehilangan timer reconnect tidak menunggu watchdog. Kondisi terminal tetap dihormati: `logged_out`/`stop`, `replaced` (anti-rebutan 440), `bounded`/cooldown QR, dan sesi belum `registered`.
2. **Healing event-driven di main** (`recovery.scheduleReinit`, dipanggil `instanceBridge` saat ada status/state `disconnected`): re-init dijadwalkan **±10 detik** (`WA_HEAL_GRACE_MS`) alih-alih menunggu polling 120 detik. Bila worker masih healing sendiri (`reconnect_pending`), start tidak dipaksa; dicek ulang dengan jeda menaik (10→20→40→60 detik) lalu diserahkan ke reconciler. Instance yang baru gagal start tetap mengirim snapshot state walau statusnya sudah `disconnected`, sehingga main tidak "buta".
3. Supervisor IPC / PM2 + WS client: proses worker mati dihidupkan ulang; pada transport `ws`, `WorkerClient` mengirim RPC `start` lagi saat `reconnect` karena proses PM2 baru belum punya instance. Snapshot dari balasan RPC `start`/`redial`/`info` kini juga disimpan agar proxy main tidak memegang state basi.
4. Reconciler main `src/api/whatsapp/recovery.js` tiap `WA_RECOVER_INTERVAL_MS`: `start()` ulang hanya bila instance tidak `online`, tidak punya socket, bukan `logged_out`, tidak `reconnect_pending`/`replaced`, dan tidak sedang `bounded`/cooldown QR. `ensure()` bersifat idempoten sehingga aman bila berbarengan dengan lapis 2.

---

## 7. Catatan penting (jebakan)

- `messageTimestamp`/byte media = `Long`/`Buffer`: **wajib** disanitasi sebelum kirim (`serialize.js`) atau IPC gagal.
- `downloadMedia` butuh socket di worker → RPC dari main dengan pesan yang sudah disanitasi (Buffer `mediaKey` harus utuh).
- Handler status di main menulis DB; jangan pindahkan ke worker.
- Jangan forking worker untuk device yang sama lebih dari sekali (simpan map `instance_key → entry`).
- Saat `arch=separated`, `manager.get()` bisa `null` sebelum worker di-`ensure()` (perilaku sama seperti embedded).
- Transport `ws` (F6c): satu worker = satu aplikasi PM2 + satu port unik. Jangan jalankan dua main berbeda yang menunjuk `WA_WORKER_PORT_BASE` sama (port bentrok), dan jangan menghapus aplikasi PM2 worker secara manual saat main hidup (main akan menyambung ulang ke proses yang hilang). Worker default hanya mendengar di `127.0.0.1`.

---

## 8. Cara pakai & uji

**Menjalankan mode terpisah**
```bash
# .env
WA_ARCH=separated
npm start          # atau: pm2 start ecosystem.config.js
```
Semua device yang di-restore/dibuat otomatis mendapat satu proses worker (terlihat di `pm2 logs` / stdout main sebagai log worker).

**Worker mandiri di PM2 (transport ws, F6c)**
```bash
# .env
WA_ARCH=separated
WA_WORKER_TRANSPORT=ws
# opsional: WA_WORKER_HOST, WA_WORKER_PORT_BASE, WA_WORKER_PM2_PREFIX, WA_WORKER_TOKEN
npm start
```
Main meluncurkan satu aplikasi PM2 per device bernama `wa-worker-<instance_key>` dan menyambung lewat WebSocket. Kelola dengan `pm2 list` / `pm2 logs wa-worker-<key>`. Worker tetap hidup saat main di-restart; main tinggal menyambung ulang.

**Monitoring**
```bash
GET /api/status     # publik: { status, arch, workers_total, workers_online }
GET /api/workers    # admin (Bearer JWT): PID, status, online, restarts, uptime, memory_rss per worker
```
`/api/workers` berbentuk sama di mode `embedded` maupun `separated` sehingga dashboard tidak perlu tahu mode proses.

**Uji**
```bash
npm test                          # api.test.js (embedded) + worker.test.js (separated) + transport.test.js
node --test test/worker.test.js   # hanya uji mode terpisah
node --test test/transport.test.js # codec + handshake token ipc/ws + launcher
```
`test/fixtures/fakeWorker.js` meniru kontrak worker tanpa Baileys; `WA_WORKER_ENTRY` mengarahkan supervisor ke fixture itu.

**File inti**
| File | Peran |
|---|---|
| `src/worker/whatsappWorker.js` | Entry proses worker (Baileys + transport). |
| `src/worker/transport/*.js` | Transport worker (ipc default / ws + codec wire). |
| `src/api/whatsapp/workerSupervisor.js` | Manajer separated: spawn/restart/stop per device. |
| `src/api/whatsapp/workerLauncher.js` | Peluncur worker PM2 mandiri (transport ws, F6c). |
| `src/api/whatsapp/workerClient.js` | Proxy instance di main (EventEmitter + RPC). |
| `src/api/whatsapp/instanceBridge.js` | Pemetaan event instance → DB/socket/webhook (dipakai kedua mode). |
| `src/api/whatsapp/manager.js` | Dispatcher `arch` → embedded/supervisor. |
| `src/api/whatsapp/serialize.js` | Sanitasi payload IPC (Long→number, Buffer). |
