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
- Transport = **Node IPC** (`process.send` / `child.on("message")`) via `child_process.fork` dengan `serialization: "advanced"` (Buffer lolos apa adanya). Alasan: tanpa port/token/CORS, child otomatis anak PM2, Buffer native.
- Supervisor mem-fork **1 worker per device**. Jumlah worker = jumlah device (otomatis "1 atau lebih").
- Worker dimatikan bila dihapus; di-restart otomatis (backoff) bila crash selama device masih aktif.
- **Fase lanjutan (belum dikerjakan):** transport jaringan (HTTP/WS) agar worker bisa jadi app PM2 mandiri; worker pool. Rincian & urutan ada di §5 (F6a–F6d). Jangan melebarkan topik tanpa menyelesaikan sub-fase berurutan.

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
> `WA_WORKER_TOKEN` kosong, main membuat token acak per worker; token yang sama
> dipakai lagi saat worker di-restart. Pada transport jaringan (ws) token inilah yang
> mencegah proses lain menyambung ke worker.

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
| `src/api/whatsapp/managerEmbedded.js` | ＋ isi `manager.js` lama (dipindah) |
| `src/api/whatsapp/manager.js` | ⇄ dispatcher `arch` → embedded/supervisor; `stats()` tersedia di kedua mode |
| `src/api/whatsapp/instance.js` | ✎ getter `hasSocket`/`registered`, `readMessages`, event `state`, `info()` lengkap |
| `src/config/config.js` | ✎ `whatsapp.arch`, restart, `workerEntry` |
| `src/api/controllers/devices.controller.js` | ✎ jangan akses `.sock`/`.authState` langsung |
| `src/api/controllers/chats.controller.js` | ✎ pakai `isOnWhatsApp`/`readMessages` |
| `src/api/controllers/system.controller.js` | ＋ monitoring worker (admin) → `manager.stats()` |
| `src/server.js`, `ecosystem.config.js`, `README.md`, `CHANGELOG.md` | ✎ dokumentasi & boot |
| `test/fixtures/fakeWorker.js`, `test/worker.test.js` | ＋ uji flow data + multi-worker |

Konfigurasi baru: `WA_ARCH=embedded|separated` (default `embedded`), `WA_WORKER_RESTART_DELAY_MS`, `WA_WORKER_RESTART_MAX` (0 = tanpa batas), `WA_WORKER_ENTRY` (override path worker untuk tes), `WA_WORKER_TRANSPORT=ipc|ws` (default `ipc`), `WA_WORKER_TOKEN` (kosong = acak per worker), `WA_WORKER_HOST`, `WA_WORKER_PORT_BASE`, `WA_WORKER_PORT_RANGE`, `WA_WORKER_PM2_PREFIX`.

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
- ⬜ **F6c** Worker mandiri di PM2 (transport jaringan HTTP/WS): worker menjadi aplikasi PM2 sendiri (bukan `fork`), supervisor menjadi client; perlu port + token + CORS/allowlist. **Risiko tinggi** — hanya setelah F6b stabil.
- ⬜ **F6d** Worker pool: satu proses menangani beberapa device dengan batas konkurensi. ⚠️ **Perlu tinjauan ulang** vs aturan "1 nomor = 1 socket/proses" (Baileys tetap 1 koneksi per nomor; pool hanya menyiasati jumlah proses). Jangan mulai sebelum F6c.

> **Urutan wajib:** F6a → F6b → F6c → F6d. Jangan lompat ke F6c/F6d; itu mengubah topologi proses dan kontrak transport yang sudah dipilih (§2).

---

## 6. Definisi selesai (acceptance)

**Status: ✅ terpenuhi (F0–F5) · ➕ F6a · ➕ F6b terpenuhi.**

1. `WA_ARCH=embedded` → seluruh tes lama tetap lolos. `npm test` = **46/47**; satu-satunya gagal adalah **tes lama `markRead` yang sudah gagal sebelum pekerjaan ini** (baseline, tidak terkait).
2. `WA_ARCH=separated` + `test/worker.test.js`: 
   - `ensure(device)` men-fork 1 worker & `get()` mengembalikan proxy;
   - event `message` dari worker tersimpan ke DB (flow data);
   - `sendText` mengembalikan hasil RPC;
   - 2 device → 2 worker, event tidak tercampur (multi-worker);
   - `stats()` melaporkan arch/pid/online per device (F6a);
   - worker yang crash dihidupkan ulang otomatis;
   - `remove(device)` mematikan worker tanpa mengganggu worker lain.
3. `test/transport.test.js` (F6b): codec `wire.js` mempertahankan Buffer; handshake token IPC benar → RPC jalan; token salah → worker keluar.
4. `npm run lint` lolos (0 error, 0 warning). Tidak mengubah API publik.

**Catatan F6a (monitoring):** bentuk snapshot `manager.stats()` identik di kedua mode, tanpa kredensial (`instance_key` tidak disertakan). `/api/status` sengaja hanya membocorkan jumlah worker (aman tanpa auth); detail penuh ada di `/api/workers` (khusus admin).

**Catatan F6b (transport):** `WorkerClient` kini berbicara lewat transport (`setTransport`) alih-alih `child.send` langsung; supervisor membuat transport via factory. `client.child` tetap dipertahankan (kompatibilitas). Token handshake diverifikasi transport server; pada IPC token diteruskan lewat env, pada WS lewat pesan `hello`.

---

## 7. Catatan penting (jebakan)

- `messageTimestamp`/byte media = `Long`/`Buffer`: **wajib** disanitasi sebelum kirim (`serialize.js`) atau IPC gagal.
- `downloadMedia` butuh socket di worker → RPC dari main dengan pesan yang sudah disanitasi (Buffer `mediaKey` harus utuh).
- Handler status di main menulis DB; jangan pindahkan ke worker.
- Jangan forking worker untuk device yang sama lebih dari sekali (simpan map `instance_key → entry`).
- Saat `arch=separated`, `manager.get()` bisa `null` sebelum worker di-`ensure()` (perilaku sama seperti embedded).

---

## 8. Cara pakai & uji

**Menjalankan mode terpisah**
```bash
# .env
WA_ARCH=separated
npm start          # atau: pm2 start ecosystem.config.js
```
Semua device yang di-restore/dibuat otomatis mendapat satu proses worker (terlihat di `pm2 logs` / stdout main sebagai log worker).

**Monitoring**
```bash
GET /api/status     # publik: { status, arch, workers_total, workers_online }
GET /api/workers    # admin (Bearer JWT): PID, status, online, restarts, uptime, memory_rss per worker
```
`/api/workers` berbentuk sama di mode `embedded` maupun `separated` sehingga dashboard tidak perlu tahu mode proses.

**Uji**
```bash
npm test                      # api.test.js (embedded) + worker.test.js (separated)
node --test test/worker.test.js   # hanya uji mode terpisah
```
`test/fixtures/fakeWorker.js` meniru kontrak worker tanpa Baileys; `WA_WORKER_ENTRY` mengarahkan supervisor ke fixture itu.

**File inti**
| File | Peran |
|---|---|
| `src/worker/whatsappWorker.js` | Entry proses worker (Baileys + IPC). |
| `src/api/whatsapp/workerSupervisor.js` | Manajer separated: fork/restart/stop per device. |
| `src/api/whatsapp/workerClient.js` | Proxy instance di main (EventEmitter + RPC). |
| `src/api/whatsapp/instanceBridge.js` | Pemetaan event instance → DB/socket/webhook (dipakai kedua mode). |
| `src/api/whatsapp/manager.js` | Dispatcher `arch` → embedded/supervisor. |
| `src/api/whatsapp/serialize.js` | Sanitasi payload IPC (Long→number, Buffer). |
