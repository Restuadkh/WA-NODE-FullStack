# Changelog

Format mengikuti [Keep a Changelog](https://keepachangelog.com/id-ID/1.1.0/); versi mengikuti SemVer.

## [Belum dirilis]

### Diperbaiki — device tidak pernah `connected` akibat debug `LOG_CONSOLE`
- **`ReferenceError: update is not defined` di `_onConnection`**: debug `LOG_CONSOLE` (commit `d196734`) mencetak variabel `update` yang tidak ada di scope handler, membuat `_onConnection` melempar **sebelum** menandai status `connected`. Akibatnya device punya socket tetapi `online=false`, sehingga `downloadMedia`/kirim gagal 409. Kini log memakai `clog()` yang aman (variabel benar + `try/catch` serialisasi) dan hanya aktif bila `LOG_CONSOLE=true`/`1`.
- **`downloadMedia` tanpa socket mengembalikan `null`** alih-alih 409: saat reconnect/media masuk, kegagalan unduh media tidak lagi menggagalkan penyimpanan seluruh pesan — isi teks tetap tersimpan.

### Ditambah — Debug pesan masuk (A–E)
- **Instrumentasi pelacakan pesan masuk**: set `WA_DEBUG_INCOMING=true` untuk mencatat satu pesan yang sama (`msg_id`) di setiap tahap: `A:upsert` (Baileys menyerahkan pesan) → `B:worker-emit` (worker memancarkan event) → `C:ws-send` (buffer transport `ws`) → `D:main-recv` (proxy main menerima) → `E:bridge`/`E:handle-start` (handler aplikasi) → `E:stored` atau `E:skip`/`E:dedupe`/`E:handle-error`. Pesan yang muncul di A/D tetapi tidak pernah `E:stored` menandakan kegagalan di hilir (dekripsi, transport, atau DB). Default **mati** (biaya nol). Modul: `src/api/services/incomingDebug.js`.
- **`E:handle-error` kini menyertakan `msg_id`**: kegagalan pemrosesan event (mis. pool MySQL habis saat burst) dicatat dengan id pesan agar bisa dilacak, tanpa mengubah perilaku (tetap tanpa retry otomatis).
- **`BAILEYS_LOG_LEVEL` didokumentasikan** di `.env.example` (set `warn` untuk melihat `Bad MAC`/gagal dekripsi yang membuat pesan tidak pernah muncul di tahap A).

### Ditambah — Arsitektur control + worker (opsional)
- **Mode `WA_ARCH=separated`**: dashboard (control/main) tetap satu proses PM2, sedangkan setiap device WhatsApp dijalankan di **proses worker sendiri** (`child_process.fork`, 1 worker per device) dengan komunikasi IPC. Beban Baileys/kripto/media tidak lagi memblokir event loop dashboard. Main mengelola siklus hidup worker (fork/restart saat crash/berhenti saat device dihapus).
- **Mode `embedded` tetap default** — perilaku lama tidak berubah; tidak ada perubahan API/DB.
- Env baru: `WA_ARCH`, `WA_WORKER_RESTART_DELAY_MS`, `WA_WORKER_RESTART_MAX` (opsional `WA_WORKER_ENTRY` untuk tes). Rincian: **[ROADMAP-WORKER.md](ROADMAP-WORKER.md)**.
- **Monitoring worker**: `GET /api/workers` (admin) mengembalikan snapshot proses per worker — PID, status, `online`, jumlah restart, uptime, dan `memory_rss`. `GET /api/status` (publik) kini juga menyertakan `arch`, `workers_total`, dan `workers_online`. Bentuk respons sama di mode `embedded` maupun `separated`.
- **Abstraksi transport worker (F6b)**: komunikasi main↔worker dipindah ke modul swappable `src/worker/transport` (dipilih via `WA_WORKER_TRANSPORT`, default `ipc`). Ditambah **handshake token** (`WA_WORKER_TOKEN`) yang wajib cocok sebelum RPC/event diproses, plus codec `wire.js` (Buffer aman) untuk transport jaringan. Perilaku publik tidak berubah.
- **Worker mandiri di PM2 (F6c)**: dengan `WA_WORKER_TRANSPORT=ws`, setiap device dijalankan sebagai **aplikasi PM2 mandiri** (`wa-worker-<instance_key>`, diluncurkan main lewat API programatik `pm2`) dan dihubungi lewat WebSocket, bukan `fork`. Port unik per worker (`WA_WORKER_PORT_BASE`, didengar hanya di `WA_WORKER_HOST`/`127.0.0.1`), token handshake deterministik per worker, dan client menyambung ulang otomatis sehingga restart worker oleh PM2 (maupun restart main) tidak memutus sesi. `ipc` tetap default. Env baru: `WA_WORKER_HOST`, `WA_WORKER_PORT_BASE`, `WA_WORKER_PORT_RANGE`, `WA_WORKER_PM2_PREFIX`.
- **Pengaman anti-`EADDRINUSE` worker (fix)**: env worker kini membuang metadata PM2 yang diwarisi main (`pm_exec_path`, `pm_id`, `name`, ...), sehingga PM2 tidak lagi bisa membuat aplikasi worker yang menunjuk `src/server.js` dan bentrok port dashboard. `workerLauncher` juga memverifikasi `pm_exec_path` aplikasi lama dan membuat ulang bila salah arah, dan `src/server.js` otomatis menjalankan entry worker bila `WA_WORKER=1`.
- **Dokumentasi deploy & pengujian Linux**: **[DEPLOY-LINUX.md](DEPLOY-LINUX.md)** — prasyarat, uji regresi, smoke `embedded`/`separated` (`ipc`/`ws`), verifikasi `script path` worker, uji self-heal `EADDRINUSE`, dan ketahanan restart.
- **Bagian arsitektur di [RES-API.md](RES-API.md)**: penjelasan bahwa semua endpoint HTTP selalu dilayani proses **main** (tak peduli mode), dan worker hanya berkomunikasi lewat transport internal (`127.0.0.1`) tanpa HTTP publik — agar aplikasi pengintegrasi tidak mengarahkan request ke port worker.
- **Fix kirim teks/`sendMedia` di mode worker `ws` (fix)**: pemanggilan tanpa opsi (mis. `POST /api/message/text`) membuat argumen `undefined`; transport jaringan `ws` mengirim lewat JSON sehingga `undefined` tiba sebagai `null` di worker dan `opts.quoted` melempar `Cannot read properties of null (reading 'quoted')`. Helper opsi kirim kini toleran `null`/`undefined`. Transport `ipc` tidak terpengaruh.
- **Fix QR tidak muncul di mode terpisah (fix)**: snapshot `state` dari `WhatsAppInstance.info()` tidak menyertakan `qr` (hanya `has_qr`), padahal proxy `workerClient` di main mengisi `client.qr` dari snapshot itu — sehingga `GET /api/devices/:id/qr` selalu mengembalikan `qr: null` di mode `separated` (baik `ipc` maupun `ws`). `qr` kini ikut dalam snapshot.
- **Pemulihan instance terputus berkala**: env `WA_RECOVER_INTERVAL_MS` (default **120 detik**, `0` = mati; minimum 30 detik). Main menjalankan reconciler yang mengirim `start()` ulang hanya untuk instance tanpa socket aktif — tidak mengganggu sesi `logged_out`, QR yang sedang menunggu scan, atau retry/cooldown `DEVICE_QR_START_ATTEMPTS`. Menutup celah saat worker PM2 di-restart: proses baru tidak punya Baileys walau koneksi WS sudah sehat. Selain itu, proxy `WorkerClient` kini mengirim RPC `start` ulang saat transport WS `reconnect`. Berlaku di `embedded` maupun `separated`, tanpa menambah proses per device.
- **Healing langsung di dalam worker**: setiap transisi status instance ke `disconnected` kini langsung memicu upaya reconnect di proses worker (jeda evaluasi singkat 1 detik, lalu `_scheduleReconnect(0)`), tidak lagi menunggu watchdog (hingga `WA_RECONNECT_MAX_MS`, default 5 menit) atau reconciler main (2 menit). Menutup jalur yang kehilangan timer reconnect, mis. status hasil restore atau kegagalan di luar `_onClose`. Tetap menghormati kondisi terminal: `logged_out`/`stop`, sesi yang digantikan koneksi lain (`replaced`, anti-rebutan 440), sesi start terbatas (`bounded`) dan cooldown-nya, serta sesi yang belum pernah ter-scan QR. Bila batas percobaan cepat habis, ritme lambat tetap diserahkan ke watchdog sehingga tidak ada loop restart agresif.
- **Healing event-driven di main (fix "harus menunggu 120 detik")**: sebelumnya main hanya punya reconciler polling tiap `WA_RECOVER_INTERVAL_MS` (120 detik), sehingga device yang terlihat `disconnected` baru dipulihkan setelah polling berikutnya meski worker sudah mati/kehilangan instance. Kini `instanceBridge` memanggil `recovery.scheduleReinit` begitu menerima status/state `disconnected`: re-init dijadwalkan setelah `WA_HEAL_GRACE_MS` (default **10 detik**, memberi worker kesempatan healing sendiri), lalu dicoba ulang dengan jeda menaik (10→20→40→60 detik) sebelum diserahkan ke reconciler. Tambahan pengaman: (1) snapshot instance menyertakan `reconnect_pending`/`replaced` sehingga main tidak memotong backoff worker atau memicu rebutan 440; (2) kegagalan `start()` saat status sudah `disconnected` tetap mengirim snapshot state (sebelumnya senyap karena status tidak berubah) sehingga main tidak "buta"; (3) `WorkerClient` kini menyimpan snapshot dari balasan RPC `start`/`redial`/`info`, tidak hanya dari event `state`; (4) anti-loop `MIN_REINIT_GAP_MS` per device. Polling 120 detik tetap ada sebagai jaring terakhir.

### Diperbaiki
- **Kirim teks gagal acak “Nomor tidak terdaftar” (fix)**: sebelum mengirim, gateway memanggil `instance.isOnWhatsApp()`. Baileys mengembalikan `undefined` saat query USync gagal sementara (bukan “nomor tidak ada”), tetapi kode lama mengubahnya menjadi `false` sehingga nomor yang valid ditolak `422 Nomor tidak terdaftar` secara acak — pesan masuk tetap tersimpan, hanya balasan keluar yang hilang. `isOnWhatsApp` kini **tri-state** (`true`/`false`/`undefined`) dan `sendAndStore` hanya memblokir bila `false` (dipastikan tidak terdaftar); `undefined`/error precheck diteruskan ke pengiriman WhatsApp. Berlaku juga untuk pengiriman kontak (vCard). Menutup gejala bot yang kadang tidak membalas walau pesan masuknya diterima.
- **Pesan Inbox kadang tidak terekam (fix)**: tiga penyebab ditutup sekaligus. (1) Di dashboard, respons `202` "terkirim tetapi gagal disimpan" sebelumnya dianggap sukses sehingga input langsung dikosongkan tanpa peringatan; kini `frontend/src/api.js` menandainya sebagai error terkirim (`sentToWhatsApp`) dan Inbox menampilkan pesan + memuat ulang riwayat tanpa menyuruh kirim ulang (mencegah pesan ganda). (2) Payload event dan balasan RPC lewat WebSocket bisa hilang saat main sedang restart/reconnect; worker kini menyimpan event ber-`seq` sampai di-`ack` main dan menahan balasan RPC yang gagal terkirim untuk dikirim ulang setelah handshake. (3) `sendAndStore` mencoba menyimpan ulang beberapa kali (`WA_STORE_RETRIES`, default 3) sebelum menyerah, dan gagal memperbarui metadata chat tidak lagi membuat pesan yang sudah tersimpan dianggap gagal. Endpoint kirim juga memakai chat yang sedang dibuka (bukan mencari ulang berdasarkan jid) agar pesan tidak tersimpan ke baris chat lain. Cache daftar/riwayat chat memakai epoch sehingga hasil query yang dimulai sebelum invalidasi tidak menimpa data baru.
- **`markRead` mengembalikan `unread_count` lama (fix)**: respons `POST /api/chats/:id/read` sebelumnya mengembalikan objek `chat` di memori yang masih memegang jumlah belum dibaca sebelum update, sehingga badge di klien tidak ikut bersih. Kini respons selalu `unread_count: 0`.
- **Worker PM2 restart-loop `EADDRINUSE` 127.0.0.1:41xxx (fix)**: alokasi port worker kini **mem-probe OS** (bind percobaan) dan melewati port yang sedang dipakai proses lain — termasuk worker yatim yang tidak lagi muncul di `pm2 list`. Sebelum worker dibuat, proses `whatsappWorker.js` yatim dengan `WA_WORKER_KEY` yang sama **dihentikan aktif** (`SIGTERM` → `SIGKILL`, Linux via `/proc`) agar port + sesi WhatsApp lamanya lepas; proses PM2 yang dipakai ulang tidak disentuh. Aplikasi PM2 lama hanya dipakai ulang bila benar-benar sehat (`online` cukup lama, `pm_exec_path`/`WA_WORKER_PORT` cocok, tanpa `watch`, dan port listening); selain itu dihapus dan dibuat ulang di port bebas. Aplikasi worker selalu dibuat dengan `watch:false` agar perubahan file (termasuk state auth) tidak memicu restart. Bila server WS gagal `listen`, worker kini **keluar (fail-fast)** agar di-restart PM2, bukan bertahan sebagai proses "online" tanpa listening.
- **FK error `messages.sent_by_user_id` saat kirim dari Inbox (fix)**: JWT bersifat stateless, jadi token tetap valid setelah akun dihapus (atau dipakai di DB/lingkungan lain dengan `JWT_SECRET` yang sama). Akibatnya `req.user.id` bisa menunjuk user yang tidak ada di tabel `users`, dan `INSERT messages` ditolak `ER_NO_REFERENCED_ROW_2` — pesan sudah terkirim ke WhatsApp tetapi gagal masuk riwayat. `authMiddleware` kini memverifikasi user masih ada (sekaligus memakai role terbaru) dan menolak token yatim dengan `401 Akun tidak ditemukan atau sudah dihapus`. Sebagai pertahanan terakhir, `storeMessage` menyimpan `sent_by_user_id = NULL` (anonim) bila userId tidak ditemukan, sehingga riwayat tidak hilang.

### Diubah — Webhook
- **Pesan offline kini diteruskan ke webhook (fix)**: pesan yang datang saat device sempat offline dikirim Baileys dengan tipe `append`; sebelumnya disimpan sebagai `is_history` tetapi **dilewati dari webhook**, sehingga dengan beberapa device (yang lebih sering reconnect) webhook terlihat "kosong" walau pesan muncul di Inbox. Sekarang pesan tersebut diteruskan ke webhook dengan penanda `data.is_history=true`. Matikan lewat `WEBHOOK_FORWARD_HISTORY=false` bila ingin perilaku lama (lewati pesan offline).
- **Log peringatan webhook kosong**: bila ada event yang mestinya dikirim webhook tetapi device tidak punya `webhook_url` dan `WEBHOOK_URL` global juga kosong, server menulis **satu** peringatan per device (`Webhook dilewati: device tidak punya webhook_url ...`) agar tidak lagi senyap.
- **Identitas pakai nomor WhatsApp, bukan `@lid`**: event `messages` dan `message.update` kini mengirim `data.jid` sebagai **nomor** (`...@s.whatsapp.net`) bila nomor diketahui. `@lid` hanya dikirim bila nomornya benar-benar tidak ada (fallback). Untuk chat grup, `data.jid` tetap jid grup.
- **Field baru `phone_number` dan `lid`**: nomor WhatsApp (digit) dilampirkan di `data.phone_number`, dan jid `@lid` terkait (bila ada) di `data.lid` — sehingga aplikasi penerima tetap bisa mengorelasikan nomor dengan LID.
- Event uji (`webhook-test`) untuk `messages`/`message.update` ikut menyertakan field baru ini.

## [3.2.0] — 2026-11-30

### Ditambah
- **Device API pakai `instance_key`**: endpoint `/api/devices/:id/*` menerima UUID device atau `instance_key` sebagai parameter path. Contoh: `POST /api/devices/<instance_key>/redial`.

### Diubah — Tampilan Dashboard (shell baru)
- **Sidebar bergaya rail**: di desktop sidebar bisa diciutkan menjadi rail ikon sempit; setiap ikon menampilkan tooltip nama menu. Klik logo saat rail untuk melebarkan kembali. Status ciut tersimpan di `localStorage` (`wa_sidebar_collapsed`).
- **Menu berkelompok**: navigasi dibagi menjadi grup **Menu** (Inbox, Kontak, Devices) dan **Lainnya** (Pengguna untuk admin, Dok API), dengan badge jumlah device.
- **Kartu profil di bawah sidebar**: avatar inisial, nama/email, tombol perkecil font (A−/A+) dan tombol keluar.
- **Toggle tema manual Light/Dark**: pilihan tersimpan di `localStorage` (`wa_theme`) dan diterapkan lewat `<html data-theme>`; bila belum pernah memilih, tema mengikuti preferensi sistem. Tersedia di sidebar dan tombol cepat di topbar (mobile).
- **Anti-kedip tema**: skrip kecil `frontend/public/theme-init.js` menerapkan tema sebelum React mount (dimuat sebagai file eksternal agar lolos CSP).
- **Responsif dipertahankan**: di ≤860px sidebar tetap berupa drawer (hamburger), inbox tetap satu panel dengan tombol kembali, dan composer tidak terpotong.

### Diperbaiki
- **Warna sukses di halaman Kontak** kini memakai kelas `.alert-success` (bukan gaya inline) sehingga ikut tema gelap.

### 🧪 Tes
- `npm run lint` lolos; `npm --prefix frontend run build` lolos. `npm test`: 32/33 lolos dengan 1 kegagalan baseline `markRead` (tidak terkait).

## [3.1.4] — 2026-11-30

### Ditambah — Halaman Kontak
- **Ubah nama kontak dari dashboard**: endpoint baru `PATCH /api/devices/:deviceId/contacts/:contactId` dan tombol **Edit** (inline) di halaman Kontak untuk mengubah `notify`. Perubahan disinkronkan ke semua baris identitas yang sama dan ke `Chat.contact_name` agar inbox ikut berubah.
- **Datatable**: tabel Kontak kini bisa **diurutkan** per kolom (nama, nomor, LID, updated) dengan klik judul kolom, plus **pencarian cepat** client-side (nama/nomor/LID) yang instan.

### Diperbaiki — Kontak ganda
- **Satu nomor/LID tidak lagi tampil ganda**: baris kontak yang berbagi nomor (`@s.whatsapp.net`) atau LID (`@lid`) digabung menjadi satu identitas (union-find) saat ditampilkan. Kolom `merged_count` menandai jumlah baris yang digabung.
- **Konsolidasi di DB**: import VCF dan penyimpanan kontak merapikan baris duplikat menjadi satu baris per identitas.
- **Index unik baru** `numbers_device_from_unique` pada `(device_id, from_jid)` mencegah baris ganda dengan nomor yang sama (dipasang oleh `ensureIndexes`/`npm run db:upgrade`).

### 🧪 Tes
- Tes regresi baru: `GET contacts` menggabungkan baris duplikat nomor/LID menjadi satu item, dan `PATCH contacts` memperbarui nama ke semua baris identitas.
- `npm run lint` lolos. `npm test`: 32/33 lolos; 1 kegagalan baseline (`markRead` mengembalikan `unread_count` lama) sudah ada sebelum perubahan ini dan tidak terkait.

## [3.1.3] — 2026-11-30

### Diubah — Inbox / Nama Kontak
- **Pesan masuk & fungsi chat tidak lagi menimpa `contact_name` yang sudah ada**: nama chat kini hanya bersumber dari kontak terdaftar (tabel `numbers`/`ContactName`). `pushName` dari pesan masuk tidak lagi langsung ditulis ke `Chat.contact_name`.
- **Auto-tambah kontak**: jika nomor/LID belum terdaftar, kontak dibuat otomatis dari `pushName` sehingga `contact_name` terisi — tetapi tidak akan menimpa kontak/nama yang sudah ada.
- **Sinkronisasi selektif**: `upsertContact` menerima opsi `overwriteName`. Sumber berwenang (sync kontak WhatsApp `contacts:set/upsert/update` dan import VCF) tetap memperbarui nama; sumber non-berwenang (`pushName` pesan masuk) hanya mengisi bila nama belum ada.
- **Nama grup** tetap diambil dari metadata grup dan hanya diisi bila `contact_name` belum ada.

### 🧪 Tes
- Tes regresi baru: `pushName` berbeda pada pesan lanjutan tidak mengubah `Chat.contact_name` maupun `notify` kontak terdaftar; nomor baru otomatis dibuatkan kontak.
- `npm run lint` lolos. `npm test`: 31/32 lolos; 1 kegagalan baseline (`markRead` mengembalikan `unread_count` lama) sudah ada sebelum perubahan ini dan tidak terkait.

## [3.1.2] — 2026-11-30

### Diperbaiki — Inbox
- **Video/gambar bergerak kedip saat polling inbox**: URL media bertanda tangan tidak lagi dibuat ulang di setiap response pesan. `refreshUrl()` sekarang memakai ulang URL lama selama tanda tangan masih valid dan sisa umurnya masih > ~1 jam (atau 10% dari TTL, minimal 1 menit); URL hanya ditandatangani ulang saat hampir kedaluwarsa atau secret berubah. Dengan `src` yang stabil, `<video>` tidak reset dan GIF/gambar bergerak tidak diunduh ulang tiap 8 detik.

### 🧪 Tes
- Tes regresi baru: `refreshUrl()` mengembalikan URL yang sama untuk media yang masih berlaku dan membuat URL baru saat hampir kedaluwarsa.
- `npm run lint` lolos. `npm test`: 30/31 lolos; 1 kegagalan baseline (`markRead` mengembalikan `unread_count` lama) sudah ada sebelum rilis ini dan tidak terkait dengan perubahan media.

## [3.1.1] — 2026-11-28

### Diperbaiki — Inbox
- **Scroll tiba-tiba ke bawah saat membaca pesan lama**: auto-scroll sekarang hanya berjalan saat membuka chat atau saat pesan baru masuk dan pengguna memang sedang dekat bagian bawah percakapan. Jika pengguna sedang scroll ke atas, posisi scroll dipertahankan.
- **Inbox terasa "refresh sendiri"**: pemuatan chat dari parameter URL (`?chat=...`) dipisahkan dari polling daftar chat, sehingga efek polling tidak lagi tergantung pada query param dan tidak memicu siklus buka-chat ulang. Polling cadangan 8 detik tetap ada sebagai fallback realtime, tetapi pembaruan chat/pesan tidak memaksa lompatan scroll.
- Pembersihan kecil: penghapusan duplikasi `setText`/`clearAttachment` pada alur kirim pesan.

### Ditambah — Cache inbox (performa buka chat)
- **Frontend in-memory cache**: daftar chat di-cache per device dan riwayat pesan di-cache per chat. Saat membuka chat yang pernah dimuat, pesan ditampilkan langsung dari cache lalu direvalidasi ke server di latar belakang.
- **Backend read cache (in-process)**: endpoint `GET /api/devices/:deviceId/chats` dan `GET /api/chats/:chatId/messages` memakai cache TTL pendek (15 detik) berbasis `services/cache.js` untuk mengurangi query DB saat polling/navigasi ulang.
- **Invalidasi cache backend**: cache chat/pesan di-invalidate saat ada pesan masuk/keluar baru, edit pesan, update status pesan, atau `markRead`, sehingga data unread/status tetap konsisten.
- Respons pesan tetap menyegarkan URL media bertanda tangan saat dikirim ke klien, meski data pesan di-cache.

### Ditambah — Sinkron kontak WhatsApp
- **Sync kontak dari Baileys**: instance WhatsApp kini mendengarkan event `messaging-history.set`, `contacts.upsert`, dan `contacts.update` untuk menangkap kontak yang tersedia ke linked device, lalu menyimpannya ke tabel `numbers` (`ContactName`).
- **Data kontak tersimpan**: `from_jid` (nomor `@s.whatsapp.net`), `lid_user` (LID `@lid`), `notify` (nama/notify kontak), serta `created_at`/`updated_at`.
- **Dedupe/update kontak**: nomor/LID yang sama tidak membuat baris ganda; jika kontak sudah ada, data yang berubah (terutama `notify`/nama) diperbarui. Nama kontak juga disinkronkan ke `Chat.contact_name` agar tampil di inbox.
- **Identitas inbox**: daftar chat/pesan kini memperkaya identitas dari tabel kontak (nomor, LID, notify/nama) sehingga chat yang memakai LID atau punya notify baru bisa ditampilkan lebih konsisten.

### Diperbaiki — Penggabungan chat nomor sama
- **Chat nomor sama digabung di inbox**: chat dengan nomor telepon yang sama (mis. tersimpan sebagai `@s.whatsapp.net` dan `@lid`) digabung menjadi satu item di daftar chat, dengan unread count dijumlahkan dan identitas terbaik (nama/notify/nomor/LID) dipertahankan.
- **Riwayat pesan digabung**: endpoint pesan chat kini mengambil pesan dari chat-chat terkait nomor/LID yang sama, sehingga riwayat tidak terpisah saat WhatsApp memakai JID/LID berbeda.
- **Mark read & cache**: `markRead` menandai semua chat terkait nomor yang sama sebagai terbaca; invalidasi cache pesan diperluas agar cache gabungan tidak stale.

### Ditambah — Halaman Kontak
- **Halaman Kontak dashboard**: menu `Kontak` baru menampilkan daftar kontak tersinkron per device (notify/nama, nomor, LID, updated). Data diambil dari tabel `numbers` (`ContactName`).
- **Aksi Chat**: tombol Chat membuka/membuat chat untuk kontak tersebut lalu mengarahkan ke Inbox (`/dashboard?chat=...`).
- **Kirim pesan cepat (modal)**: tombol Kirim membuka modal untuk mengirim **text, image, video, audio, atau document** ke kontak. Untuk media/caption, frontend membuat/mencari chat kontak lalu memakai endpoint pesan chat yang sudah ada.
- **Import VCF**: halaman Kontak mendukung import file `.vcf` untuk menambah kontak baru atau memperbarui kontak yang sudah ada berdasarkan nomor. Jika nama/notify kontak diperbarui, `contact_name` pada chat terkait (nomor/LID) juga ikut diperbarui agar tampil di inbox.
- **Link wa.me pada kontak**: vCard kontak yang dikirim kini menyertakan `URL:https://wa.me/<nomor>` dan preview pesan kontak menyertakan link wa.me; daftar kontak/UI kirim kontak juga menyediakan tautan wa.me agar bisa langsung mengirim pesan. Pesan kontak masuk (vCard) kini diparse menampilkan nama/nomor dan link wa.me bila tersedia.

### 🧪 Tes
- Frontend berhasil di-build (`npm --prefix frontend run build`, Vite, 86 modul).
- Backend lulus `node --check` untuk controller/service terkait dan `npm run lint` pada file yang diubah.

## [3.1.0] — 2026-11-27

### Ditambah — situs publik + formulir kontak
- **Situs publik tanpa login** di frontend: `/`, `/tentang-kami`, `/kebijakan-privasi`, `/syarat-ketentuan`, `/kebijakan-refund`, `/kebijakan-pembatalan`, `/hubungi-kami`, `/faq`, plus halaman 404. Layout baru (`PublicLayout`) dengan navigasi, breadcrumb, footer, menu mobile, dan metadata SEO per halaman (`usePageMeta`: title, description, Open Graph, canonical).
- **Dashboard dipindah ke `/dashboard`** (sebelumnya `/`) agar root dipakai situs publik; `/users` kini redirect ke `/dashboard` untuk non-admin. Tautan "Kembali ke situs publik" ditambahkan di halaman login.
- **`POST /api/contact`** — formulir kontak publik: rate limit 5 request/15 menit per IP, honeypot field `website`, validasi panjang/format, dan pembersihan karakter kontrol. Pesan disimpan sebagai JSONL di `CONTACT_DIR` (default `src/data/contact`, di luar folder statis) dengan `ipHash` HMAC-SHA256 — IP asli tidak disimpan. Belum ada kirim email otomatis.
- **SEO teknis**: `GET /robots.txt` dan `GET /sitemap.xml` mengikuti host pengunjung; favicon `frontend/public/favicon.svg`; meta description/Open Graph di `frontend/index.html`.
- Dokumentasi baru **[SECURITY-NOTES.md](SECURITY-NOTES.md)** (catatan keamanan) dan bagian "Situs publik & halaman legal" di `README.md`; referensi `POST /api/contact` ditambahkan ke **[RES-API.md](RES-API.md)**.

### Diperbaiki
- **`npm test` gagal di Windows/Git Bash**: `node --test test/` melempar `MODULE_NOT_FOUND`; skrip kini memakai glob `node --test "test/**/*.test.js"`.
- **ESLint**: regex karakter kontrol di `contact.controller.js` tidak lagi memicu `no-control-regex` (diganti helper `stripControls`), sehingga `npm run lint` bersih.

### 🧪 Tes
- Tes baru: formulir kontak (validasi, honeypot, isi JSONL + `ipHash`) dan `robots.txt`/`sitemap.xml`. **31 tes, semuanya lolos.**
- Frontend berhasil di-build (`vite build`, 86 modul).

## [3.0.0] — 2026-11-25

### Diubah — versi ramping (breaking)
Fitur sekunder dihapus agar permukaan bug jauh lebih kecil. Inti yang tersisa: login JWT (admin/agent), device + QR, Inbox teks & media, API kirim pesan, dan webhook (global + per device).

Dihapus:
- **Antrean anti-ban & broadcast**: `queueService`, `MessageJob`, endpoint `/api/message/queue*`, halaman Antrian, `QUEUE_*`, `QUEUE.md`.
- **Import/export kontak & broadcast kontak**: controller/service kontak, halaman Kontak, endpoint `/api/devices/:id/contacts*`. Tabel `numbers` (`ContactName`) tetap ada untuk pemetaan LID/nama yang dipakai Inbox.
- **Auto-reply rules**: `AutoReplyRule`, controller/service, halaman Auto-reply, `AUTOREPLY_*`.
- **Role bertingkat & izin**: `super_admin`, `RolePermission`, `UserPermission`, `roleAccess`, ACL per device (`DeviceAgent`). Semua user kini melihat semua device; role hanya `admin`/`agent`.
- **Media URL & resize gambar**: endpoint `/api/message/mediaurl`, `safeFetch`, `outgoingMedia`, dependency `sharp`, env `MEDIA_URL_*` dan `IMAGE_*`.
- **Cron redial & pairing code**: `/api/cron/redial`, `CRON_SECRET`, login via pairing code. Tautkan device memakai QR saja.
- **MySQL auth store**: `mysqlAuthState`, `AUTH_STORE`, `MYSQL_ENABLED`. Sesi WhatsApp selalu disimpan di file (`AUTH_DIR`).

### Diperbaiki
- **Webhook**: `X-Signature` kembali berisi HMAC-SHA256 (`sha256=<hex>`) dari body mentah. Sebelumnya nilai secret dikirim apa adanya.
- **`npm test` di Windows**: skrip memakai `node --test test/` (glob sebelumnya gagal di cmd.exe).
- **Validasi konfigurasi**: `process.exit(1)` diaktifkan kembali saat `JWT_SECRET` tidak valid, sehingga server tidak jalan dengan konfigurasi rusak.
- **ESLint**: menambahkan `eslint.config.js` (flat config) agar `npm run lint` berjalan.

### 🧪 Tes
- Suite disesuaikan dengan fitur yang dihapus: **29 tes, semuanya lolos**.
- Frontend berhasil di-build (`npm --prefix frontend run build`).

## [2.8.3] — 2026-11-22

### Diperbaiki — `EPERM: operation not permitted, unlink ... app-state-sync-key-*.json`
- Penyebabnya: **dua device memakai nomor WhatsApp yang sama** (`TEST` dan `test2`, keduanya `6285172020817`). WhatsApp memutus sesi dengan `401 Connection Failure`, aplikasi lalu menghapus folder auth saat Baileys masih menulis file `app-state-sync-key`, dan Windows/Defender menolak `unlink` (`EPERM`).
- `removeAuthState()` sekarang **serial, idempoten, dan tidak pernah melempar**: retry untuk `EPERM/EBUSY/ENOTEMPTY/EACCES`, fallback pindah folder, lalu marker `.logged-out` bila tetap terkunci. Kredensial lama tidak dipakai lagi saat sesi dicoba ulang.
- `restoreAll()` melewati device dengan nomor ganda dan memilih satu sesi aktif; `POST /api/devices` menolak nomor duplikat dengan HTTP `409`.
- Panduan troubleshooting ditambahkan ke **[DEPLOY-WINDOWS.md](DEPLOY-WINDOWS.md)**.

### 🧪 Tes
- Tes regresi baru: penghapusan sesi dipanggil bersamaan, marker logout, dan `listStoredKeys` melewati folder ber-marker.
- `npm test`: 42 lolos, 2 gagal baseline yang sudah ada sebelumnya (webhook HMAC & manajemen user).

## [2.8.2] — 2026-11-22

### Diperbaiki — Kirim gambar tidak menyebabkan service restart
- **Akar masalah**: Baileys membuat thumbnail dengan `sharp`/libvips setiap kali mengirim `image`. file rusak, format tak dikenal, atau gambar resolusi ekstrem membuat decoder native bekerja tanpa batas (lonjakan memori / error libvips). Karena proses berjalan di PM2 dengan `max_memory_restart: 700M`, service ikut restart dan sesi WhatsApp terputus.
- `sendMedia()` sekarang menyiapkan gambar di aplikasi **sebelum** diserahkan ke Baileys:
  - menolak file yang bukan gambar (magic bytes JPEG/PNG/WebP/GIF/TIFF/HEIC) dengan HTTP 400,
  - mengecilkan gambar > 2560 px ke JPEG kualitas 82 (batas aman: 8192 px / 40 MP),
  - membuat `jpegThumbnail` sendiri sehingga Baileys **tidak memanggil decoder gambar** sama sekali,
  - memutakhirkan buffer/meta objek file agar salinan di disk dan riwayat sama dengan yang terkirim.
- `sharp` kini dependency langsung (bukan hanya optional peer Baileys), dengan fallback thumbnail placeholder bila tidak terpasang.
- Env baru: `IMAGE_MAX_PIXELS`, `IMAGE_MAX_DIMENSION`, `IMAGE_RESIZE_MAX`, `IMAGE_JPEG_QUALITY`, `IMAGE_THUMBNAIL_SIZE` (ditambahkan ke `.env.example`).
- Dokumentasi lengkap: **[MEDIA.md](MEDIA.md)** (alur, format, batas, error, deployment, troubleshooting), plus tautan dari `README.md`, `RES-API.md`, dan `DEPLOY-WINDOWS.md`.

### 🧪 Tes
- Tes regresi: gambar rusak ditolak, gambar 6000x6000 dikecilkan < 2560 px, thumbnail dihasilkan aplikasi, dan `content.jpegThumbnail` ikut terkirim.
- Uji manual ke `089671533195`: JPEG 1600x1200 & PNG 6000x6000 terkirim HTTP 201, PNG 9000x9000 ditolak HTTP 400 dengan pesan jelas, PID proses tidak berubah, memori puncak ~204 MB.

## [2.8.1] — 2026-11-20

### Diperbaiki — Kirim gambar saat service restart mendadak
- **Inbox sekarang tahan crash**: sebelum memanggil WhatsApp, gambar (dan media lain) dari composer disimpan lebih dulu sebagai `message_jobs` ber-status `sending` + file sementara di `MEDIA_DIR`. Jika proses mati mendadak di tengah kirim, worker memulihkan job itu saat start dan mengirim ulang dari file tersebut — caption, chat asal, pengirim, dan kutipan reply tetap terjaga. Job yang berhasil tetap ditandai `sent` seperti biasa.
- **Pemulihan antrean tanpa tunggu 15 menit**: saat proses start, semua job `sending` langsung dikembalikan ke `pending` (deployment wajib satu proses). Sebelumnya job yang baru diklaim sebelum crash mandek sampai `claimed_at` lewat 15 menit. `tick()` tetap memakai pengecekan klaim basi agar tidak merebut job dari proses lain yang masih hidup.
- Script `npm test` diperbaiki untuk Node 22 / Windows (`node --test "test/*.test.js"`).

### 🧪 Tes
- 3 tes regresi baru: pemulihan job gambar antrean setelah crash, pemulihan outbox gambar Inbox (termasuk kutipan & metadata), dan penulisan outbox Inbox sebelum kirim.

## [2.8.0] — 2026-11-16

### Ditambah — Kirim Kontak dari Composer
- **Kirim kartu kontak (vCard)** dari Inbox: tombol 👤 membuka **combobox** berisi kontak dari database — kotak pencarian + **centang banyak kontak sekaligus**, terkirim sebagai SATU pesan berisi daftar kartu kontak (maks 25/pesan).
- Penerima di WhatsApp bisa tap kartu kontak → chat langsung terbuka, tinggal kirim pesan.
- Format lama (satu kontak `{ contact }`) tetap didukung; format baru `{ contacts: [...] }` untuk banyak.
- Nama kosong otomatis memakai nomor; nomor tidak valid ditolak (HTTP 400); riwayat tersimpan sebagai `[Kontak] N kontak: …`.
- Test uji nomor `0896123345667` → dinormalisasi ke `+62896123345667` otomatis.

### Ditambah — Reply & Edit di Inbox
- **Pesan masuk berupa reply kini menampilkan kutipan**: handler membaca `contextInfo` (stanzaId, participant, quotedMessage) dari komponen pesan mana pun — kotak kutipan di atas gelembung dengan label "Anda"/nama kontak.
- **Pesan diedit (WhatsApp "edit")** kini tampil: body diperbarui ke teks terbaru, teks **sebelum edit pertama** tersimpan di kolom baru `edited_from` + `edited_at`, dan penanda kecil **"diedit"** di meta gelembung — hover untuk tooltip, klik untuk membuka teks aslinya. Update realtime lewat `message:update` (chat terbuka berubah tanpa refresh).

## [2.7.0] — 2026-11-16

### Ditambah — Manajemen Kontak & Broadcast
- **Halaman Kontak** per device: daftar nomor (nama, nomor, LID, pesan terakhir), tambah manual, hapus, dan tombol "Pesan" untuk membuka chat kontak langsung di Inbox.
- **Import kontak** dari **CSV, JSON, dan VCF** (kartu nama): dedupe otomatis berdasarkan nomor dinormalisasi (`normalizePhoneDigits` — menangani awalan `00` dan pola `62`+`0`), entri pertama menang; import ulang nomor yang sama memperbarui kontak yang ada.
- Batas import via env **`CONTACTS_IMPORT_MAX`** (default 5000 nomor unik per file).
- **Export kontak ke CSV** (BOM UTF-8, langsung rapi di Excel) — endpoint `GET /api/devices/:id/contacts/export` + tombol di halaman Kontak.
- **Broadcast** ke kontak lewat **antrean anti-ban** (jeda acak, kuota harian, jam aktif) dengan template `{{nama}}` dan `{{nomor}}`; target via checkbox per kontak ("pilih semua" tersedia) — tanpa seleksi berarti semua kontak yang tampil (ikut pencarian).
- **Broadcast media**: lampiran gambar/video/audio/dokumen dari form broadcast; teks menjadi caption dengan template tetap bekerja.
- Izin baru **`contacts_import`** (kolom di `role_permissions`, di-backfill sesuai default per role).
- Kontak disimpan di tabel `numbers` yang sudah ada (kolom `from_jid`, `lid_user`, `notify`) — LID ikut tersimpan saat kontak diimport/open.

### Ditambah — Inbox & Pengiriman
- **Kirim kartu kontak (vCard)** dari composer Inbox: tombol 👤 membuka form nama + nomor, dikirim sebagai kontak WhatsApp asli (vCard v3.0) dan tersimpan di riwayat sebagai `[Kontak] Nama (+nomor)`.
- **Reply/quote dari composer**: pesan balasan menyertakan objek `quoted` lengkap yang dituntut Baileys (`{ key: { remoteJid, id, fromMe, participant? }, message }`) — membalas pesan pribadi maupun grup kini berfungsi.
- **Nama pengirim di grup** ditampilkan di atas gelembung pesan (kolom baru `messages.sender_jid`).
- **Penanda "riwayat"** untuk pesan yang masuk via history sync saat device offline (kolom baru `messages.is_history`); badge unread tetap naik, pesan lama tidak memundurkan `last_message_at`.

### Ditambah — Mode Senyap (jalan di belakang layar)
- Env **`SEND_READ_RECEIPTS=false`**: membuka chat di dashboard TIDAK mengirim "terbaca" (centang biru) ke WhatsApp — badge lokal tetap dibersihkan, tapi kontak tidak tahu pesannya dibaca. Berlaku juga di auto-ack pesan masuk. Default `true` (perilaku lama).

### Diperbaiki
- Daftar chat menampilkan **nomor telepon (phone JID)**, bukan LID, supaya konsisten dan mudah dicari.
- Broadcast dengan `contact_ids: []` kini berarti "semua kontak" (sebelumnya menghasilkan 0 target).
- `super_admin` selalu mendapat semua izin tanpa membaca baris DB.

## [2.6.0] — 2026-11-08

### 🔒 Keamanan

- **Role `super_admin` baru** — memisahkan admin yang melihat SEMUA device dari admin yang punya device-nya sendiri:
  - `super_admin` = akses penuh semua device (memindahkan perilaku lama "admin tanpa penugasan").
  - `admin` = **hanya** device yang ditugaskan/dibuat, meski tanpa penugasan (memperbaiki bug admin tanpa akses device yang masih bisa melihat & membuka semua device).
  - `agent` = hanya device yang ditugaskan; di halaman Devices bisa buka QR & status, **tidak bisa** tambah/edit/hapus/redial device (`GET /api/devices/:id/qr` dibuka untuk agent).
  - Hanya `super_admin` yang boleh membuat/mengatur akun `super_admin`.
- Jalankan `npm run db:upgrade` (atau restart server) untuk menambah nilai ENUM `role: super_admin` pada tabel `users` lama; `seed:admin` kini membuat akun `super_admin`.

### ✨ Fitur

- **Tabel `_RolePermission` — matriks izin per role dengan hierarki** (1 `super_admin` > 2 `admin` > 3 `agent`):
  - Super admin mengatur rule akses role **admin & agent**; admin hanya role **agent**; izin `super_admin` terkunci (selalu akses penuh).
  - Aksi yang bisa diatur: tambah/edit/hapus/redial device, kelola rule auto-reply, batalkan/ulangi job antrean.
  - Ditegakkan di backend via `requirePermission()` (403 bila izin tidak diberikan) dan ditampilkan sebagai tabel checkbox di menu **Pengguna → Rule akses per role**.
  - Semua route device/rule/jobs kini memakai izin, bukan role "admin" mentah; scope device tetap dibatasi penugasan (`device_agents`).
- **Hierarki manajemen akun diperketat** — (perbaikan pasca-audit):
  - `/api/roles/*` kini dilindungi JWT (sebelumnya tidak masuk daftar path yang dijaga).
  - Admin biasa **tidak bisa** membuat/mengedit/menghapus akun admin (hanya super admin) maupun menetapkan role `admin`/`super_admin`.
  - Admin biasa hanya bisa menugaskan **device miliknya sendiri** saat mengelola user — menutup celah admin yang dibatasi memberi dirinya device admin lain.
- **Hierarki pembuatan akun (`created_by`)** — tabel `users mendapat kolom `created_by`: admin hanya melihat & mengelola dirinya + agent yang DIA buat; super admin melihat semua.
- **Izin khusus per user (override)** — tabel `UserPermissions` baru: tiap akun bisa dinilai "Ikuti role / Izinkan / Tolak" per izin (menimpa tabel Rule akses per role). Endpoint `PUT /api/users/:id/permissions`; editor ada di modal Edit Pengguna. İzin dihitung berlapis: override user > rule role > super_admin (selalu penuh).
- **Halaman Dok API dilengkapi** — tabel "Dashboard API (JWT)" berisi semua endpoint `/api/devices*`, `/api/chats*`, `/api/rules*`, `/api/jobs*`, `/api/users*`, `/api/roles/permissions*`, `/api/cron/redial`, beserta matriks akses per role.

## [2.5.0] — 2026-10-29

### 🔒 Keamanan

- **Webhook HMAC** — header `X-Signature` kini berisi HMAC-SHA256 dari body mentah (`sha256=<hex>`), bukan lagi secret mentah (bug kritis yang membuat secret bocor ke penerima webhook). Log `console.debug` yang membocorkan secret & isi pesan dihapus.
- **ACL per device untuk semua role** — penugasan device di tabel `device_agents` kini berlaku untuk admin DAN agent:
  - Admin **tanpa** penugasan = akses penuh ke semua device (super admin, perilaku lama).
  - Admin **dengan** penugasan = hanya melihat/mengelola device yang ditugaskan (chat, rule, antrian, QR, edit, hapus). Device lain dibalas `404`.
  - Agent = hanya device yang ditugaskan; tanpa penugasan = tidak melihat device apa pun (memperbaiki bug user tanpa device masih melihat device).
  - Device yang dibuat oleh admin yang dibatasi otomatis masuk daftar miliknya.
  - Pembatasan juga berlaku di **socket.io**: `join:device` divalidasi, event realtime hanya sampai ke user pemilik device.
- **URL media berkedaluwarsa** — tanda tangan HMAC kini mencakup waktu kedaluwarsa (`MEDIA_URL_EXPIRY_HOURS`, default 7 hari). URL diperbarui otomatis setiap daftar pesan dibuka; URL lama yang bocor otomatis mati.
- **Fallback secret media lemah dihapus** — tanda tangan media menolak jalan bila `MEDIA_TOKEN_SECRET`/`JWT_SECRET` kosong.

### ✨ Fitur

- **Manajemen Pengguna di dashboard** (menu **Pengguna**, admin): tambah/edit/hapus akun, ganti nama/role/password, dan **penugasan device** per user. Admin terakhir dilindungi (tidak bisa dihapus/diturunkan), tidak bisa menghapus akun sendiri.
- **Auto-reconnect terbatas dari endpoint QR** — membuka QR / tombol Tautkan pada device offline/terputus memicu retry otomatis maksimal `DEVICE_QR_START_ATTEMPTS` (default **3**) dengan jeda 2 detik, lalu **berhenti total + cooldown 60 detik** (bukan retry tanpa akhir). Response `GET /api/devices/:id/qr` kini memuat `attempts` (progres percobaan) dan `cooldown_ms`. Modal QR menampilkan "percobaan 2/3" dan sisa waktu cooldown.
- **Halaman Dok API** (`/api-docs`) di dashboard: dokumentasi penggunaan `/api/message/*` beserta contoh request/response, tabel kode status, ringkasan kuota anti-ban, dan format webhook (detail lengkap tetap di `RES-API.md`).
- **Input pesan auto-resize di Inbox** — textarea membesar ke atas hingga maksimal ~5 baris, lalu muncul scrollbar vertikal untuk teks panjang (>100 karakter). Mendukung Shift+Enter untuk baris baru, Enter untuk kirim.
- **Pengelolaan akses device per user (Admin & Agent)** — tiga mode pilihan jelas: **Semua device** (hanya admin, akses penuh termasuk device baru), **Tidak ada device** (tidak bisa melihat device manapun), **Pilih device tertentu** (centang device individual). Device bisa dibagikan ke beberapa user sekaligus. Saat ganti role, mode akses otomatis disesuaikan (admin→"all", agent→"none").

### 🛠 Perbaikan bug

- `refreshUrl` pada `mediaStore` memperbaiki parsing URL media — sebelumnya salah mengekstrak `deviceId` dan `filename` menyebabkan URL jadi `/media/media/...` di production (PM2).
- `removeDevice` kini dalam **transaksi database** — kegagalan di tengah tidak lagi menyisakan data setengah terhapus; link ACL ikut dibersihkan.
- **Antrean anti kirim-dobel** — kolom baru `claimed_at` (terpasang otomatis saat start / `npm run db:upgrade`): job `sending` hanya direset bila klaimnya basi (>15 menit), guard `message_id` mencegah pengiriman ulang, dan increment `attempts` dilakukan di SQL agar tidak saling menimpa dengan tombol Ulangi.
- `markRead` di inbox kini **sinkron ke WhatsApp** (`readMessages`) — centang di ponsel ikut berubah, bukan hanya di dashboard.
- `toJid` memvalidasi suffix jid (`@s.whatsapp.net`, `@g.us`, `@lid`, `@broadcast`) — email / string aneh tidak lagi bisa dikirim sebagai jid.
- `createUser` tanpa field `device_ids` tidak lagi gagal 400.

### 📄 Dokumentasi

- `.env.example` dilengkapi opsi yang selama ini tidak terdokumentasi: `GATEWAY_ALLOW_QUERY_KEY`, `GATEWAY_RATE_LIMIT_PER_MINUTE`, `AUTOREPLY_MAX_PER_MINUTE`, `MEDIA_URL_EXPIRY_HOURS`, `DB_DIALECT`/`DB_STORAGE`, `DEVICE_QR_START_ATTEMPTS`. Variabel usang `CLIENT_*` dihapus.
- `RES-API.md`: bagian baru **7b Manajemen Pengguna**, aturan ACL terbaru, dan format URL media berkedaluwarsa.

### 🧪 Tes

- 24 tes lulus (sebelumnya 22): penugasan/ACL admin & agent (termasuk admin terbatas 404 di device lain, auto-assign device buatan admin terbatas, agent tanpa device melihat kosong), proteksi admin terakhir, start terbatas 3x + cooldown, URL media kedaluwarsa ditolak, jid tidak valid ditolak.

### ⬆️ Upgrade dari 2.4

1. Backup database & folder `AUTH_DIR`.
2. `git pull && npm install && npm run build:frontend`.
3. Jalankan `npm run db:upgrade` (menambah kolom `claimed_at` + tabel `device_agents`; juga aman dijalankan berulang).
4. Restart server.
5. **Perilaku baru yang perlu diketahui**: user agent lama tanpa penugasan tidak lagi melihat device apa pun — tugaskan device lewat menu **Pengguna**. Aplikasi klien webhook/media harus memakai `media_url` dari response terbaru (URL media kini berkedaluwarsa).

## [2.4.0] — rilis sebelumnya

- Antrean pesan keluar anti-ban: jeda acak 8–25 detik, kuota rolling per jam/24 jam per device, jam kirim, simulasi mengetik, retry backoff, halaman Antrian. Lihat `QUEUE.md`.
