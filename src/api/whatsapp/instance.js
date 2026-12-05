const EventEmitter = require("events");
const QRCode = require("qrcode");
const pino = require("pino");
const {
  default: makeWASocket,
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  downloadMediaMessage,
} = require("@whiskeysockets/baileys");
const config = require("../../config/config");
const logger = require("../services/logger");
const { prepareOutgoingImage } = require("../services/outgoingImage");
const { loadAuthState, removeAuthState } = require("./authStore");
const { phoneFromJid } = require("./jid");
const incomingDebug = require("../services/incomingDebug");

// Log internal Baileys sangat berisik; tampilkan warn ke atas saja.
const baileysLogger = pino({ level: process.env.BAILEYS_LOG_LEVEL || "silent" });
const consolelog =
  process.env.LOG_CONSOLE === "1" || String(process.env.LOG_CONSOLE || "").toLowerCase() === "true";

// Debug mentah event Baileys. WAJIB try/catch: payload event bisa memuat Buffer/
// struktur melingkar sehingga JSON.stringify melempar — dan dulu error itu menjalar
// ke handler `connection.update`, membuat `_onConnection` gagal SEBELUM menandai
// device "connected" (device tampak punya socket tetapi tidak pernah online).
function clog(key, label, value) {
  if (!consolelog) return;
  try {
    console.log(`[${key}] ${label}: ${JSON.stringify(value)}`);
  } catch (err) {
    console.log(`[${key}] ${label}: <tidak bisa diserialisasi: ${err.message}>`);
  }
}

const httpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

// Jeda singkat sebelum healing langsung dievaluasi: memberi kesempatan _onClose
// menandai kondisi terminal (replaced/bounded) dan memasang timer backoff normal.
const HEAL_DELAY_MS = 1000;

// Opsi kirim Baileys (arg ke-3 sendMessage). Hanya relevan bila membalas pesan (quote).
// Toleran `null`: transport jaringan (ws) mengirim lewat JSON, sehingga argumen `undefined`
// (mis. sendText tanpa opts) tiba sebagai `null` di worker. Default parameter saja tidak cukup
// karena hanya berlaku untuk `undefined`.
function buildSendOpts(opts) {
  return opts && opts.quoted ? { quoted: opts.quoted } : {};
}

// Versi WhatsApp diambil sekali lalu dipakai bersama SEMUA instance. Sebelumnya setiap sesi
// memanggil fetchLatestBaileysVersion() sendiri; saat banyak sesi dipulihkan/terhubung ulang,
// permintaan yang menumpuk membuat proses lambat dan reconnect sesi lain ikut tertunda.
let versionCache = { at: 0, version: null, source: null };
let versionPromise = null;
const VERSION_TTL_MS = 6 * 60 * 60 * 1000;

function isUsableVersion(version) {
  return Array.isArray(version) && version.length >= 3 && version.every((n) => Number.isInteger(n) && n >= 0);
}

async function fetchVersionWithTimeout(fn, timeoutMs = 8000) {
  const result = await Promise.race([
    fn(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs)),
  ]);
  if (!isUsableVersion(result?.version)) throw new Error("Versi WA Web tidak valid");
  return result.version;
}

// Error kecil untuk validasi kirim media (statusCode 400, ditangkap errorHandler).
function httpError400(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

async function resolveVersion() {
  if (versionCache.version && Date.now() - versionCache.at < VERSION_TTL_MS) {
    return versionCache.version;
  }
  // Satu permintaan versi untuk semua sesi yang start bersamaan.
  versionPromise ??= (async () => {
    const errors = [];
    for (const [source, fn] of [
      ["wa-web", fetchLatestWaWebVersion],
      ["baileys", fetchLatestBaileysVersion],
    ]) {
      try {
        const version = await fetchVersionWithTimeout(fn);
        versionCache = { at: Date.now(), version, source };
        logger.info({ version: version.join("."), source }, "Memakai versi WA Web");
        return version;
      } catch (err) {
        errors.push(`${source}: ${err.message}`);
      }
    }
    throw new Error(errors.join("; ") || "Tidak bisa mengambil versi WA");
  })().finally(() => {
    versionPromise = null;
  });
  return versionPromise;
}

/**
 * Satu koneksi WhatsApp (Baileys).
 *
 * Event:
 *   "status"         ({ status, phone })      pending_qr | connected | disconnected | logged_out
 *   "message"        (waMessage)              pesan baru (type "notify")
 *   "message.update" (updates[])              perubahan status pesan (delivered/read)
 */
class WhatsAppInstance extends EventEmitter {
  constructor({ key }) {
    super();
    this.key = key;

    this.sock = null;
    this.authState = null;
    this.status = "disconnected";
    this.phone = null;
    this.qr = null; // data URL PNG
    this.pairingCode = null;

    this.stopped = false;
    this.starting = null;
    this.generation = 0; // mencegah timer/generation lama menutup socket yang baru
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.watchdog = null; // interval "healing" escrow: menghidupkan ulang reconnect yang mati
    this.healTimer = null; // transisi ke "disconnected" -> healing langsung (lihat _setStatus)
    this.replaced = false; // sesi digantikan koneksi lain (connectionReplaced) -> tidak di-heal otomatis
    // Sesi start TERBATAS (mis. dari tombol Tautkan / endpoint QR): retry otomatis
    // dibatasi N percobaan, setelah itu berhenti total sampai pengguna mencoba lagi.
    this.bounded = null; // { max, count } | null
    this.boundedCooldownUntil = 0; // jeda setelah sesi terbatas gagal (anti retry tanpa akhir)
    this.BOUNDED_COOLDOWN_MS = 60_000;
    this.groupNames = new Map();
  }

  get online() {
    return this.status === "connected" && !!this.sock;
  }

  // Dipakai controller agar tidak perlu mengintip `sock`/`authState` langsung —
  // penting di mode terpisah (worker), di mana keduanya hidup di proses lain.
  get hasSocket() {
    return !!this.sock;
  }

  get registered() {
    return !!this.authState?.creds?.registered;
  }

  // Kirim snapshot ringkas state (status/qr/pairing/info) agar proxy di main bisa
  // menyegarkan atributnya tanpa memanggil info() secara sinkron.
  _emitState() {
    this.emit("state", this.info());
  }

  // ---------------------------------------------------------------- lifecycle

  /**
   * Mulai instance.
   * Tanpa opsi: perilaku normal (reconnect otomatis mengikuti WA_RECONNECT_*).
   * { maxAttempts: N }: sesi start TERBATAS — bila koneksi terus gagal, diulang
   * otomatis maksimal N kali (jeda singkat), lalu berhenti total (tanpa watchdog).
   * Dipanggil berulang selama sesi masih berjalan TIDAK mengulang penghitung.
   */
  start(opts = {}) {
    this.stopped = false;
    if (!config.whatsapp.enabled) return Promise.resolve(this);

    if (opts.maxAttempts > 0) {
      // Sesi sebelumnya baru saja gagal sampai batas percobaan: beri jeda (cooldown)
      // agar polling QR tidak memulai sesi retry baru terus-menerus.
      if (Date.now() < this.boundedCooldownUntil) return Promise.resolve(this);
      // Sesi baru hanya bila sesi terbatas sebelumnya sudah selesai.
      if (!this.bounded || this.bounded.count >= this.bounded.max) {
        this.bounded = { max: opts.maxAttempts, count: 0 };
      }
      this.replaced = false;
    }

    // Jangan membuat socket ganda untuk satu instance. Pemanggilan berulang (polling QR,
    // reconnect, restore) memakai proses yang sedang berjalan / socket yang sudah ada.
    if (this.starting) return this.starting;
    if (this.sock) return Promise.resolve(this);

    // Watchdog dipasang sejak start() (bukan hanya di _scheduleReconnect): instance
    // yang berjalan tetapi tidak pernah masuk jalur reconnect tetap punya jaring
    // pengaman lambat bila nanti nyangkut "disconnected". Sesi start TERBATAS tetap
    // dikecualikan agar batas percobaan + cooldown benar-benar dihormati.
    if (!this.bounded) this._ensureWatchdog();

    const generation = ++this.generation;
    this.starting = this._connect(generation)
      .catch((err) => {
        if (this.stopped || generation !== this.generation) return;
        logger.error({ err, key: this.key }, "Gagal memulai instance");
        this._closeSocket();
        this._setStatus("disconnected");
        // Kegagalan saat membuka socket (bukan logout) tetap dijadwalkan ulang.
        this._scheduleReconnect(undefined, generation);
        // Status mungkin SUDAH "disconnected" (nilai awal instance/DB), sehingga
        // _setStatus di atas tidak memancarkan event apa pun. Kirim snapshot state
        // secara eksplisit agar main tahu ada yang perlu di-heal — tanpa memicu
        // webhook `connection` berulang seperti bila event status dipancarkan ulang.
        this._emitState();
      })
      .finally(() => {
        if (generation === this.generation) this.starting = null;
      })
      .then(() => this);
    return this.starting;
  }

  // Hentikan tanpa logout (dipakai saat server shutdown). Sesi tetap tersimpan.
  async stop() {
    this.stopped = true;
    this.generation++;
    this.starting = null;
    this.bounded = null;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    clearTimeout(this.healTimer);
    this.healTimer = null;
    clearInterval(this.watchdog);
    this.watchdog = null;
    this._closeSocket();
  }

  // Logout dari WhatsApp dan hapus kredensial
  async logout() {
    this.stopped = true;
    this.generation++;
    this.starting = null;
    this.bounded = null;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    clearTimeout(this.healTimer);
    this.healTimer = null;
    clearInterval(this.watchdog);
    this.watchdog = null;
    const sock = this.sock;
    if (sock) {
      try {
        await sock.logout();
      } catch (err) {
        logger.warn({ err: err.message, key: this.key }, "Logout WhatsApp gagal, sesi lokal tetap dihapus");
      }
      this._closeSocket();
    }
    await removeAuthState(this.key);
    this._setStatus("logged_out");
  }

  async _connect(generation) {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    clearTimeout(this.healTimer);
    this.healTimer = null;

    const { state, saveCreds } = await loadAuthState(this.key);
    this.authState = state;

    const options = {
      auth: state,
      // Pairing code hanya diterima WhatsApp untuk profil browser yang dikenal, jadi dikunci
      // ke Chrome/Ubuntu (variabel CLIENT_* lama sudah dihapus karena tidak pernah dipakai).
      browser: Browsers.ubuntu("Chrome"),
      logger: baileysLogger,
      printQRInTerminal: false,
      defaultQueryTimeoutMs: 60_000,
      markOnlineOnConnect: false,
      syncFullHistory: false,
    };
    try {
      options.version = await resolveVersion();
    } catch (err) {
      logger.warn({ err: err.message }, "Tidak bisa mengambil versi WA terbaru, memakai versi bawaan Baileys");
    }

    // stop()/logout() dipanggil selama menunggu auth/versi
    if (this.stopped || generation !== this.generation) return;

    this.replaced = false; // start manual (tombol Tautkan) boleh mencoba lagi walau sempat digantikan
    const sock = makeWASocket(options);
    this.sock = sock;

    sock.ev.on("creds.update", saveCreds);
    sock.ev.on("connection.update", (update) => {
      if (consolelog) {
        clog(this.key, "connection.update", update);
      }
      this._onConnection(sock, update).catch((err) =>
        logger.error({ err, key: this.key }, "Error saat memproses connection.update"),
      );
    });
    sock.ev.on("messages.upsert", ({ type, messages }) => {
      // Debug A: apakah Baileys benar-benar menyerahkan pesan masuk? `has_body:false`
      // menandakan pesan tiba tetapi gagal didekripsi/isi kosong -> tidak akan tersimpan.
      if (consolelog) {
        clog(this.key, "messages.upsert", { type, count: messages.length, has_body: messages.map((m) => !!(m && m.message)) });
      }
      incomingDebug.traceBatch("A:upsert", messages, {
        type,
        key: this.key,
        has_body: (Array.isArray(messages) ? messages : []).map((m) => !!(m && m.message)),
      });
      if (type === "notify") {
        // _markRead hanya bila keduanya aktif: flag auto-ack DAN receipt tidak disenyapkan.
        if (config.whatsapp.markMessagesRead && config.whatsapp.sendReadReceipts) this._markRead(messages);
        for (const msg of messages) this.emit("message", msg); // Emit event untuk setiap pesan baru
      } else if (type === "append") {
        // History sync saat reconnect: pesan yang terjadi saat device offline (masuk & keluar).
        // Disimpan tanpa auto-reply/webhook — diteruskan ke messageHandler lewat event khusus.
        this.emit("message:history", messages);
      }
    });
    sock.ev.on("messages.update", (updates) => {
      if (consolelog) {
        clog(this.key, "messages.update", updates);
      }
      this.emit("message.update", updates);
    });
    // Sync kontak dari WhatsApp (yang tersedia ke linked device). Bisa datang saat connect/sync.
    sock.ev.on("messaging-history.set", ({ contacts }) => {
      if (consolelog) {
        clog(this.key, "messaging-history.set", contacts);
      }
      this.emit("contacts:set", contacts || []);
    });
    sock.ev.on("contacts.upsert", (contacts) => {
      if (consolelog) {
        clog(this.key, "contacts.upsert", contacts);
      }
      this.emit("contacts:upsert", contacts || []);
    });
    sock.ev.on("contacts.update", (updates) => {
      if (consolelog) {
        clog(this.key, "contacts.update", updates);
      }
      this.emit("contacts:update", updates || []);
    });

    if (!state.creds.registered) this._setStatus("pending_qr");
  }

  async _onConnection(sock, { connection, lastDisconnect, qr }) {
    if (sock !== this.sock) return; // event dari socket lama

    if (consolelog) {
      clog(this.key, "connection.update(handler)", { connection, has_lastDisconnect: !!lastDisconnect, has_qr: !!qr });
    }
    if (qr && !this.authState.creds.registered) await this._onQr(sock, qr);

    if (connection === "open") {
      this.reconnectAttempts = 0;
      this.qr = null;
      this.pairingCode = null;
      this.bounded = null; // koneksi sukses: sesi start terbatas selesai
      this.phone = phoneFromJid(sock.user?.id);
      this._setStatus("connected");
    } else if (connection === "close") {
      await this._onClose(lastDisconnect?.error);
    }
  }

  async _onQr(sock, qr) {
    this.qr = await QRCode.toDataURL(qr, { margin: 1, width: 320 });
    // Pada mode pairing code, Baileys tetap bisa mengirim event QR berkala.
    // Jangan hapus pairingCode yang sudah aktif agar kode tidak cepat berganti
    // sebelum user sempat memasukkannya di WhatsApp.
    if (this.device?.link_mode !== "code") this.pairingCode = null;
    this._setStatus("pending_qr");
    // QR bisa berganti tanpa perubahan status → pastikan snapshot tetap dikirim.
    this._emitState();
  }

  async requestPairingCode(phoneNumber) {
    if (!this.sock) throw httpError("Socket belum siap, coba lagi sesaat", 409);
    if (this.authState?.creds?.registered) {
      throw httpError("Device sudah terhubung/terdaftar, logout dulu untuk pairing ulang", 409);
    }

    const phone = String(phoneNumber || "").replace(/\D/g, "");
    if (!phone) throw httpError("Nomor WhatsApp wajib diisi untuk pairing code", 400);

    const code = await this.sock.requestPairingCode(phone);
    this.pairingCode = code;
    this.qr = null;
    this._setStatus("pending_qr");
    this._emitState();
    return code;
  }

  async _onClose(error) {
    const code = error?.output?.statusCode;
    // Log setiap putus koneksi lengkap dengan kodenya; tanpa ini penyebab sessi
    // yang berhenti healing tidak akan pernah terlihat di log.
    logger.info({ key: this.key, code, reason: error?.message?.slice(0, 200) }, "Koneksi WhatsApp terputus");
    this._closeSocket();
    this.qr = null;
    this.pairingCode = null;

    if (this.stopped) return;

    if (code === DisconnectReason.loggedOut) {
      await removeAuthState(this.key);
      this.reconnectAttempts = 0;
      this._setStatus("logged_out");
      return;
    }

    this._setStatus("disconnected");

    // Sesi yang sama dibuka di tempat lain: jangan berebut dan memutus sesi lain terus-menerus.
    // Pengguna harus logout/tautkan ulang secara sadar.
    if (code === DisconnectReason.connectionReplaced) {
      // Tandai agar watchdog TIDAK otomatis menghidupkan ulang (memulihkan koneksi
      // terus-menerus hanya membuat dua koneksi saling menendang - ping-pong 440).
      // Pemulihan tetap mungkin lewat tombol "Tautkan" (start manual) di dashboard.
      this.replaced = true;
      logger.warn({ key: this.key }, "Sesi digantikan koneksi WhatsApp lain; reconnect otomatis dihentikan");
      return;
    }

    // QR kedaluwarsa / pairing batal: pada sesi start terbatas, ulangi otomatis
    // (membuat QR baru) sampai batas percobaan, lalu berhenti sampai pengguna mencoba lagi.
    if (this.bounded) {
      this.bounded.count += 1;
      if (this.bounded.count >= this.bounded.max) {
        logger.warn(
          { key: this.key, attempts: this.bounded.count },
          `Batas ${this.bounded.max} percobaan koneksi tercapai, berhenti (tombol Tautkan untuk mencoba lagi)`,
        );
        // Batalkan timer percobaan yang mungkin masih terjadwal.
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.bounded = null;
        this.boundedCooldownUntil = Date.now() + this.BOUNDED_COOLDOWN_MS;
        return;
      }
      // Timer langsung (tanpa watchdog healing) agar batas benar-benar dihormati.
      const generation = this.generation;
      const delay = 2000;
      clearTimeout(this.reconnectTimer);
      logger.info({ key: this.key, attempt: this.bounded.count, delayMs: delay }, "Menjadwalkan koneksi ulang (terbatas)");
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (this.stopped || generation !== this.generation || this.sock) return;
        this.start();
      }, delay);
      return;
    }

    // QR kedaluwarsa / pairing batal: tunggu aksi pengguna (belum terdaftar).
    const registered = !!this.authState?.creds?.registered;
    if (!registered) return;

    // Setelah scan QR, WhatsApp meminta koneksi diulang (normal)
    if (code === DisconnectReason.restartRequired) {
      this._scheduleReconnect(0);
      return;
    }

    this._scheduleReconnect();
  }

  /**
   * Jadwalkan reconnect untuk instance INI saja. Timer terpisah per instance, sehingga
   * reconnect satu sesi tidak pernah menyentuh socket sesi lain.
   * `generation` mencegah timer lama (mis. setelah stop/logout) menghidupkan socket baru.
   * Watchdog (`_ensureWatchdog`) dipasang di sini sebagai jaring pengaman: bila timer
   * hilang atau batas percobaan tercapai, device tidak diam di status disconnected
   * selamanya melainkan tetap di-heal dengan ritme lambat (reconnectMaxDelayMs).
   */
  _scheduleReconnect(delayMs, generation = this.generation) {
    if (this.stopped) return;

    const { reconnectBaseDelayMs, reconnectMaxDelayMs, reconnectMaxAttempts } = config.whatsapp;
    this._ensureWatchdog();
    this.reconnectAttempts += 1;

    if (reconnectMaxAttempts > 0 && this.reconnectAttempts > reconnectMaxAttempts) {
      // Tidak berhenti total (dulu mati total -> device menggantung di "disconnected").
      // Healing dilanjutkan perlahan oleh watchdog: maksimal 1 percobaan per
      // reconnectMaxDelayMs, jadi tetap tidak membanjiri jaringan.
      logger.warn(
        { key: this.key, attempts: this.reconnectAttempts },
        "Batas cepat reconnect tercapai, percobaan lanjutan dipindah ke watchdog (lambat)",
      );
      return;
    }

    const exponential = Math.min(
      reconnectMaxDelayMs,
      reconnectBaseDelayMs * 2 ** Math.min(this.reconnectAttempts - 1, 10),
    );
    // Jitter kecil mencegah semua sesi reconnect pada milidetik yang sama.
    const delay =
      delayMs === 0 ? 0 : delayMs != null ? delayMs : Math.round(exponential * (0.85 + Math.random() * 0.3));

    clearTimeout(this.reconnectTimer);
    logger.info(
      { key: this.key, delayMs: delay, attempt: this.reconnectAttempts },
      "Menjadwalkan koneksi ulang",
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped || generation !== this.generation || this.sock) return;
      this.start();
    }, delay);
  }

  /**
   * Redial paksa (API/crontab): putus koneksi yang ada lalu mulai ulang dari nol.
   * Memulihkan kondisi yang TIDAK bisa di-heal watchdog:
   *   - sesi digantikan koneksi lain (replaced = true),
   *   - sesi start terbatas yang habis percobaannya,
   *   - timer reconnect/watchdog yang hilang.
   * Aman dipanggil kapan saja; tidak mengganggu sesi lain (seperti timer reconnect).
   */
  async redial() {
    logger.info({ key: this.key }, "Redial paksa: memulai ulang koneksi WhatsApp");
    this.generation += 1; // batalkan timer/socket dari generasi sebelumnya
    this.starting = null;
    this.stopped = false;
    this.bounded = null;
    this.boundedCooldownUntil = 0;
    this.replaced = false; // redial = aksi sadar, boleh mencoba lagi walau sempat digantikan
    this.reconnectAttempts = 0;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    clearTimeout(this.healTimer);
    this.healTimer = null;
    clearInterval(this.watchdog);
    this.watchdog = null;
    if (this.sock) {
      this._closeSocket();
      this._setStatus("disconnected");
    }
    return this.start();
  }

  /**
   * Jaring pengaman healing ("max healing tetapi lambat"): interval ringan per instance
   * yang memastikan device tidak menggantung di status "disconnected" tanpa upaya reconnect
   * (mis. timer hilang, exception di jalur yang tidak diperhitungkan, atau batas percobaan
   * tercapai). Ritmenya lambat = reconnectMaxDelayMs, sehingga ikut tetap hemat jaringan.
   * Tidak aktif untuk: stop/logout, sesi yang menunggu QR, dan sesi yang digantikan
   * koneksi lain (connectionReplaced) karena menghidupkannya memicu rebutan 440.
   */
  _ensureWatchdog() {
    if (this.watchdog) return;
    const { reconnectMaxDelayMs } = config.whatsapp;
    const interval = Math.max(60_000, reconnectMaxDelayMs);
    this.watchdog = setInterval(() => {
      if (this.stopped || this.sock || this.reconnectTimer || this.starting) return;
      if (this.status !== "disconnected") return;
      if (this.replaced) return; // butuh aksi pengguna (Tautkan), bukan healing otomatis
      if (!this.authState?.creds?.registered) return; // belum pernah ter-scan QR
      logger.warn(
        { key: this.key, attempts: this.reconnectAttempts },
        "Watchdog healing: device masih disconnected, memaksa percobaan koneksi ulang",
      );
      this.start();
    }, interval);
    this.watchdog.unref?.();
  }

  _closeSocket() {
    const sock = this.sock;
    this.sock = null;
    if (!sock) return;
    try {
      sock.ev.removeAllListeners();
      sock.end(undefined);
    } catch {
      /* socket sudah tertutup */
    }
  }

  _setStatus(status) {
    if (this.status === status) return;
    const previous = this.status;
    this.status = status;
    // Healing langsung: setiap transisi ke "disconnected" harus punya upaya
    // reconnect di proses ini, bukan menunggu watchdog (menit) atau reconciler
    // main. Dijadwalkan sebagai timer singkat agar _onClose sempat menandai
    // kondisi terminal (replaced/bounded) dan memasang timer backoff normal.
    // Dipanggil SEBELUM emit state supaya snapshot `reconnect_pending` yang
    // dikirim ke main sudah mencerminkan healing yang baru dijadwalkan.
    if (status === "disconnected" && previous !== "disconnected") {
      this._healDisconnected(HEAL_DELAY_MS);
    }
    this.emit("status", { status, phone: this.phone });
    this._emitState();
  }

  /**
   * Pastikan device yang berstatus "disconnected" segera di-heal di dalam worker.
   *
   * Semua jalur normal (socket close, gagal connect) sudah memasang `reconnectTimer`;
   * metode ini menutup jalur yang kehilangan timer/terlewat (mis. status diset ulang
   * setelah restore, exception di luar jalur reconnect, atau timer yang terhapus).
   * Tidak menyentuh kondisi yang memang butuh aksi pengguna:
   *   - stopped / logout,
   *   - sesi digantikan koneksi lain (replaced) -> memicu rebutan 440,
   *   - sesi start terbatas (bounded) atau masih cooldown,
   *   - belum pernah ter-scan QR (belum registered).
   * Bila batas percobaan cepat sudah habis, `_scheduleReconnect` tetap menyerahkan
   * ritme lambat ke watchdog, jadi tidak ada loop restart agresif.
   */
  _healDisconnected(delayMs = 0) {
    clearTimeout(this.healTimer);
    this.healTimer = null;
    if (this.stopped || this.starting || this.sock || this.reconnectTimer) return;
    if (this.status !== "disconnected") return;
    if (this.replaced || this.bounded) return;
    if (Date.now() < this.boundedCooldownUntil) return;
    if (!this.authState?.creds?.registered) return;

    const generation = this.generation;
    this.healTimer = setTimeout(() => {
      this.healTimer = null;
      if (this.stopped || generation !== this.generation) return;
      if (this.starting || this.sock || this.reconnectTimer) return;
      if (this.status !== "disconnected" || this.replaced || this.bounded) return;
      logger.info({ key: this.key }, "Healing langsung: device disconnected tanpa timer reconnect");
      this._scheduleReconnect(0, generation);
    }, Math.max(0, delayMs));
    this.healTimer.unref?.();
  }

  _markRead(messages) {
    const keys = messages.filter((m) => !m.key.fromMe && m.key.id).map((m) => m.key);
    if (keys.length) this.sock?.readMessages(keys).catch(() => {});
  }

  // Tandai pesan dibaca di WhatsApp (dipakai dashboard). Dipusatkan di sini agar
  // mode terpisah bisa meneruskan lewat RPC tanpa mengakses `sock` langsung.
  readMessages(keys) {
    return this._ensureOnline().readMessages(keys);
  }

  // ---------------------------------------------------------------- media

  // Unduh media dari pesan masuk (gambar, video, stiker, audio, dokumen).
  async downloadMedia(msg) {
    // Media masuk diproses di main (handler aplikasi), sedangkan socket Baileys hidup
    // di worker. Saat reconnect berlangsung (status belum "connected") atau socket sudah
    // dilepas `_onClose`, panggilan ini bisa tiba ketika belum ada socket -> dulu melempar
    // 409 dan SELURUH pesan (bukan hanya medianya) ikut gagal tersimpan karena error
    // menjalar ke handler. Sekarang tanpa socket, kembalikan null: media dilewati,
    // pesan teksnya tetap tersimpan.
    if (!this.sock) return null;
    const sock = this.sock;
    return downloadMediaMessage(msg, "buffer", {}, {
      logger: baileysLogger,
      reuploadRequest: sock.updateMediaMessage.bind(sock),
    });
  }

  // ---------------------------------------------------------------- sending

  _ensureOnline() {
    if (!this.online) throw httpError("Device belum terhubung ke WhatsApp", 409);
    return this.sock;
  }

  // Cek nomor terdaftar. Mengembalikan TRI-STATE:
  //   true      -> dipastikan terdaftar
  //   false     -> dipastikan tidak terdaftar (query sukses, daftar kosong)
  //   undefined -> tidak dapat dipastikan (query USync gagal / respons tak terduga)
  //
  // Baileys mengembalikan `undefined` bila respons USync bukan bertipe `result`
  // (mis. gangguan sementara). Dulu nilai itu diperlakukan sebagai `false` sehingga
  // nomor yang VALID ditolak "tidak terdaftar" secara acak. Pemanggil harus membedakan
  // `false` (blokir) dari `undefined` (jangan blokir, biarkan pengiriman yang memutuskan).
  async isOnWhatsApp(jid) {
    const results = await this._ensureOnline().onWhatsApp(jid);
    if (!Array.isArray(results)) return undefined;
    const [result] = results;
    if (!result) return false; // hasil valid tetapi daftar kosong = tidak terdaftar
    return !!result.exists;
  }

  /**
   * Kirim teks. `opts.quoted`: objek pesan yang dibalas (reply/quote) sesuai tuntutan Baileys —
   * bentuknya { key: { remoteJid, id, fromMe, participant? }, message: { ... } }.
   */
  sendText(jid, text, opts = {}) {
    return this._ensureOnline().sendMessage(jid, { text }, buildSendOpts(opts));
  }

  /**
   * Kirim kontak (vCard). `vcards` = array string vCard — bisa BANYAK kontak dalam
   * satu pesan (penerima melihat daftar kontak yang bisa di-tap satu per satu).
   * `opts.quoted` sama seperti sendText.
   */
  async sendContact(jid, { displayName, vcards }, opts = {}) {
    const list = Array.isArray(vcards) ? vcards : vcards ? [vcards] : [];
    if (!list.length) throw new Error("vCard kosong");
    const sock = this._ensureOnline();
    return await sock.sendMessage(
      jid,
      { contacts: { displayName, contacts: list.map((vcard) => ({ vcard })) } },
      buildSendOpts(opts),
    );
  }

  // Status "composing"/"paused" untuk simulasi manusia (opsional, dipakai antrean).
  sendPresence(jid, state) {
    return this._ensureOnline().sendPresenceUpdate(state, jid);
  }

  /**
   * Kirim media. `type`: image | video | audio | sticker | document.
   * Opsi: { ptt (audio voice note), seconds, width, height, gifPlayback }
   */
  async sendMedia(jid, file, type, caption = "", opts = {}) {
    opts = opts || {}; // ws/JSON mengubah `undefined` menjadi `null` (lihat buildSendOpts)
    // Validasi dini: buffer kosong atau type tidak dikenal jangan sampai sampai ke Baileys
    // (error aneh dari Baileys bisa mematikan proses). Lebih baik 400 ke pemanggil.
    const KNOWN = ["image", "video", "audio", "sticker", "document"];
    if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length) {
      throw httpError400("File media kosong/tidak terbaca");
    }
    if (!KNOWN.includes(type)) throw httpError400(`Jenis media tidak dikenal: ${type}`);

    // Untuk gambar, siapkan thumbnail sendiri agar Baileys TIDAK memanggil decoder
    // native (sharp/libvips) yang bisa crash dan memicu PM2 restart ("socket hang up").
    const prepared = type === "image" ? await prepareOutgoingImage(file) : file;

    const {
      buffer,
      mimetype,
      filename,
      seconds,
      width,
      height,
    } = prepared;

    const content = {};
    if (type === "sticker") {
      content.sticker = buffer;
    } else if (type === "audio") {
      content.audio = buffer;
      content.mimetype = mimetype || "audio/ogg; codecs=opus";
      content.ptt = opts.ptt ?? true;
      if (seconds) content.seconds = Number(seconds);
    } else if (type === "document") {
      content.document = buffer;
      content.mimetype = mimetype || "application/octet-stream";
      content.fileName = filename || "file";
      if (caption) content.caption = caption;
    } else {
      // image / video
      content[type] = buffer;
      content.mimetype = mimetype || (type === "image" ? "image/jpeg" : "video/mp4");
      if (caption) content.caption = caption;
      if (filename) content.fileName = filename;
      if (type === "video") {
        if (seconds) content.seconds = Number(seconds);
        if (opts.gifPlayback) content.gifPlayback = true;
      }
      if (width) content.width = Number(width);
      if (height) content.height = Number(height);
      // Thumbnail buatan sendiri -> Baileys melewati extractImageThumb()/sharp-nya.
      // Ini mencegah native decoder dipanggil dan mencegah crash pada gambar ekstrem.
      if (prepared.jpegThumbnail) content.jpegThumbnail = prepared.jpegThumbnail;
    }
    return this._ensureOnline().sendMessage(jid, content, buildSendOpts(opts));
  }

  // Nama grup (di-cache) untuk ditampilkan di inbox
  async groupName(jid) {
    if (this.groupNames.has(jid)) return this.groupNames.get(jid);
    try {
      const meta = await this._ensureOnline().groupMetadata(jid);
      this.groupNames.set(jid, meta.subject);
      return meta.subject;
    } catch {
      return null;
    }
  }

  info() {
    return {
      key: this.key,
      status: this.status,
      phone: this.phone,
      // QR (data URL) HARUS ikut: di mode terpisah, proxy di main mengisi `client.qr`
      // dari snapshot `state` ini. Tanpa ini, QR tidak pernah tampil di dashboard.
      qr: this.qr,
      has_qr: !!this.qr,
      has_socket: !!this.sock,
      // Ada upaya koneksi yang sedang berjalan/terjadwal di dalam proses ini.
      // Dipakai main agar TIDAK memaksa start ulang saat worker masih healing sendiri
      // (backoff/heal langsung/watchdog), sehingga recovery event-driven tidak
      // memotong backoff dan tidak membanjiri jaringan.
      reconnect_pending: !!(this.reconnectTimer || this.healTimer || this.starting),
      // Sesi digantikan koneksi WhatsApp lain: healing otomatis harus berhenti
      // (anti ping-pong 440) sampai pengguna menekan Tautkan/redial.
      replaced: !!this.replaced,
      registered: !!this.authState?.creds?.registered,
      pairing_code: this.pairingCode,
      // Sesi start terbatas aktif: { attempts_used, attempts_max } — null bila tidak ada.
      bounded: this.bounded ? { attempts_used: this.bounded.count, attempts_max: this.bounded.max } : null,
      // Bila sesi terbatas baru gagal: berapa lama lagi endpoint QR boleh mulai sesi baru.
      cooldown_ms: Math.max(0, this.boundedCooldownUntil - Date.now()) || null,
    };
  }
}

module.exports = { WhatsAppInstance, buildSendOpts };
