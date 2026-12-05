// `DOTENV_CONFIG_PATH` dihormati agar tes dapat menunjuk file env yang tidak ada
// (isolasi dari `.env` repo). Produksi tidak menyetelnya -> tetap memakai `.env`.
require("dotenv").config({ path: process.env.DOTENV_CONFIG_PATH || undefined, quiet: true });
const path = require("path");

const bool = (value, fallback = false) =>
  value === undefined || value === "" ? fallback : String(value).toLowerCase() === "true";

const int = (value, fallback) => {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const list = (value, fallback = []) =>
  value ? String(value).split(",").map((s) => s.trim()).filter(Boolean) : fallback;

const env = process.env.NODE_ENV || "development";

module.exports = {
  env,
  isProduction: env === "production",
  port: Number(process.env.PORT) || 3000,
  logLevel: process.env.LOG_LEVEL || "info",
  corsOrigin: list(process.env.CORS_ORIGIN).length ? list(process.env.CORS_ORIGIN) : "*",
  trustProxy: process.env.TRUST_PROXY || "loopback",

  jwt: {
    secret: process.env.JWT_SECRET,
    expiresIn: process.env.JWT_EXPIRES_IN || "8h",
  },

  db: {
    dialect: process.env.DB_DIALECT || "mysql", // "sqlite" hanya untuk development/test
    storage: process.env.DB_STORAGE || ":memory:",
    host: process.env.MYSQL_HOST || "localhost",
    port: Number(process.env.MYSQL_PORT) || 3306,
    name: process.env.MYSQL_DATABASE || "whatsapp_api",
    user: process.env.MYSQL_USER || "root",
    password: process.env.MYSQL_PASSWORD || "",
    autoSync: bool(process.env.DB_AUTO_SYNC, true),
  },

  whatsapp: {
    // false = jalankan API/dashboard tanpa membuka koneksi WhatsApp (development / test)
    enabled: bool(process.env.WHATSAPP_ENABLED, true),
    // Arsitektur proses:
    //   "embedded"  = instance Baileys di proses yang sama dengan dashboard (perilaku lama).
    //   "separated" = main (dashboard) mem-fork 1 proses worker per device. Lihat ROADMAP-WORKER.md.
    arch: String(process.env.WA_ARCH || "embedded").toLowerCase() === "separated" ? "separated" : "embedded",
    // Transport worker <-> main:
    //   "ipc" (default) = child_process.fork + advanced serialization (worker anak main).
    //   "ws"            = worker jadi aplikasi PM2 mandiri, dihubungi main via WebSocket.
    workerTransport: String(process.env.WA_WORKER_TRANSPORT || "ipc").toLowerCase() === "ws" ? "ws" : "ipc",
    // Override path entry worker (dipakai tes). Kosong = src/worker/whatsappWorker.js.
    workerEntry: process.env.WA_WORKER_ENTRY || "",
    // Token handshake worker <-> main. Kosong = dibuat otomatis per worker oleh main.
    workerToken: process.env.WA_WORKER_TOKEN || "",
    // Host/port dasar untuk transport jaringan. Port worker = base + indeks (lihat supervisor).
    workerHost: process.env.WA_WORKER_HOST || "127.0.0.1",
    workerPortBase: int(process.env.WA_WORKER_PORT_BASE, 41000),
    workerPortRange: int(process.env.WA_WORKER_PORT_RANGE, 1000),
    // Prefix nama aplikasi PM2 untuk worker mandiri (transport "ws").
    workerPm2Prefix: process.env.WA_WORKER_PM2_PREFIX || "wa-worker-",
    workerRestartDelayMs: int(process.env.WA_WORKER_RESTART_DELAY_MS, 3000),
    // Batas restart otomatis worker yang crash (0 = tanpa batas).
    workerRestartMax: int(process.env.WA_WORKER_RESTART_MAX, 0),
    authDir: process.env.AUTH_DIR || path.join(__dirname, "../auth"),
    restoreOnStartup: bool(process.env.RESTORE_SESSIONS_ON_START_UP, true),
    markMessagesRead: bool(process.env.MARK_MESSAGES_READ),
    // false = membuka chat di dashboard TIDAK mengirim "terbaca" (centang biru).
    sendReadReceipts: bool(process.env.SEND_READ_RECEIPTS, true),
    defaultCountryCode: process.env.DEFAULT_COUNTRY_CODE ?? "62",
    // Penjadwalan koneksi ulang per instance. 0 = percobaan tanpa batas.
    reconnectBaseDelayMs: int(process.env.WA_RECONNECT_BASE_MS, 1000),
    reconnectMaxDelayMs: int(process.env.WA_RECONNECT_MAX_MS, 5 * 60 * 1000),
    reconnectMaxAttempts: int(process.env.WA_RECONNECT_MAX_ATTEMPTS, 0),
    // Sesi start dari endpoint QR: retry otomatis dibatasi N percobaan (0 = tanpa batas).
    qrStartMaxAttempts: int(process.env.DEVICE_QR_START_ATTEMPTS, 3),
    // Reconciler berkala di main: init ulang instance yang terputus (0 = mati).
    // Melengkapi reconnect per-instance & restart worker; Berguna terutama saat worker
    // PM2 di-restart sehingga proses baru tidak punya instance Baileys aktif.
    recoverIntervalMs: int(process.env.WA_RECOVER_INTERVAL_MS, 120_000),
    // Healing event-driven di main: jeda awal setelah status `disconnected` sebelum
    // main memaksa `start()` ulang. Memberi worker kesempatan reconnect sendiri dulu.
    healGraceMs: int(process.env.WA_HEAL_GRACE_MS, 10_000),
  },

  gatewayApi: {
    protect: bool(process.env.PROTECT_ROUTES),
    token: process.env.TOKEN || "",
    // true = key juga boleh lewat ?key= (lama). false = wajib header X-Api-Key.
    allowQueryKey: bool(process.env.GATEWAY_ALLOW_QUERY_KEY, true),
    // Batas request per menit per IP untuk /api/message/* (0 = tanpa batas)
    rateLimitPerMinute: int(process.env.GATEWAY_RATE_LIMIT_PER_MINUTE, 120),
  },

  // Penyimpanan media masuk/keluar (gambar, video, stiker, audio, dokumen)
  media: {
    dir: process.env.MEDIA_DIR || path.join(__dirname, "../media"),
    // Batas ukuran media yang diunduh dari pesan masuk WhatsApp
    maxIncomingBytes: int(process.env.MEDIA_MAX_MB, 25) * 1024 * 1024,
    // Rahasia tanda tangan URL media. Default memakai JWT_SECRET.
    tokenSecret: process.env.MEDIA_TOKEN_SECRET || process.env.JWT_SECRET || "",
    // Masa berlaku URL media (jam). URL dipakai ulang sampai hampir kedaluwarsa
    // agar polling inbox tidak mengganti src media (video/GIF jadi kedip).
    urlExpiryMs: int(process.env.MEDIA_URL_EXPIRY_HOURS, 168) * 60 * 60 * 1000,
  },

  // Formulir kontak publik: pesan disimpan sebagai JSONL di luar folder statis.
  contact: {
    dir: process.env.CONTACT_DIR || path.join(__dirname, "../data/contact"),
    hashSecret: process.env.JWT_SECRET || "",
  },

  webhook: {
    url: process.env.WEBHOOK_URL || "",
    events: list(process.env.WEBHOOK_ALLOWED_EVENTS, ["all"]),
    // Bila diisi, body webhook ditandatangani HMAC-SHA256 (header X-Signature: sha256=<hex>)
    secret: process.env.WEBHOOK_SECRET || "",
    // true = sertakan instance_key di payload (perilaku lama, TIDAK disarankan)
    includeKey: bool(process.env.WEBHOOK_INCLUDE_KEY),
    // Batas waktu request webhook (ms). Integrasi harus membalas 2xx secepat mungkin.
    timeoutMs: int(process.env.WEBHOOK_TIMEOUT_MS, 5000),
    // true = pesan yang datang saat device sempat offline (Baileys "append") juga
    // diteruskan ke webhook dengan penanda data.is_history=true. Ini penting untuk
    // gateway: tanpa ini pesan offline hanya muncul di Inbox tetapi webhook tidak
    // pernah dikirim. Set false untuk kembali ke perilaku lama (lewati pesan offline).
    forwardHistory: bool(process.env.WEBHOOK_FORWARD_HISTORY, true),
  },
};
