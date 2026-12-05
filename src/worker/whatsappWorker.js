/**
 * Entry proses WORKER (mode `WA_ARCH=separated`).
 *
 * Satu proses worker meng-host TEPAT SATU WhatsAppInstance (Baileys). Worker hanya
 * memegang koneksi WhatsApp + state auth; DB, socket.io, dan webhook tetap di main.
 * Komunikasi lewat IPC `child_process.fork` (advanced serialization) memakai protokol
 * di ROADMAP-WORKER.md.
 */
const { WhatsAppInstance } = require("../api/whatsapp/instance");
const logger = require("../api/services/logger");
const incomingDebug = require("../api/services/incomingDebug");
const { sanitize, serializeError } = require("../api/whatsapp/serialize");
const { createServerTransport } = require("./transport");

let instance = null;
const deviceInfo = { link_mode: "qr" };

// Transport dipilih lewat WA_WORKER_TRANSPORT ("ipc" default / "ws"). Token diverifikasi
// saat handshake oleh transport server. Lihat src/worker/transport/index.js.
const transport = createServerTransport({ token: process.env.WA_WORKER_TOKEN || "" });

// Transport WS membuka server TCP. Bila bind gagal (mis. EADDRINUSE karena port
// masih dipegang proses lama), JANGAN biarkan proses tampak online padahal tidak
// mendengarkan (zombie). Keluar agar PM2 me-restart worker di port yang bersih.
if (typeof transport.ready === "function") {
  transport.ready().catch((err) => {
    logger.fatal({ err }, "worker: gagal membuka server transport, proses keluar agar di-restart");
    process.exit(1);
  });
}

function send(message) {
  transport.send(message);
}

const sendEvent = (name, payload) => send({ t: "event", name, payload: sanitize(payload) });
const sendInfo = () => sendEvent("state", instance ? instance.info() : {});

function createInstance(key) {
  const inst = new WhatsAppInstance({ key });
  inst.device = { link_mode: deviceInfo.link_mode };
  inst.on("status", (payload) => sendEvent("status", payload));
  inst.on("state", (payload) => sendEvent("state", payload));
  inst.on("message", (msg) => {
    // Debug B: instance memancarkan pesan (lolos dari instance.js) sebelum transport.
    incomingDebug.trace("B:worker-emit", msg?.key?.id, {
      jid: msg?.key?.remoteJid,
      from_me: !!msg?.key?.fromMe,
      has_body: !!msg?.message,
    });
    sendEvent("message", msg);
  });
  inst.on("message:history", (messages) => sendEvent("message:history", messages));
  inst.on("message.update", (updates) => sendEvent("message.update", updates));
  inst.on("contacts:set", (contacts) => sendEvent("contacts:set", contacts));
  inst.on("contacts:upsert", (contacts) => sendEvent("contacts:upsert", contacts));
  inst.on("contacts:update", (updates) => sendEvent("contacts:update", updates));
  return inst;
}

function requireInstance() {
  if (!instance) {
    const err = new Error("Worker belum diinisialisasi (panggil start lebih dulu)");
    err.statusCode = 409;
    throw err;
  }
  return instance;
}

// Pemetaan method RPC -> aksi di worker. Semua nilai balik disanitasi sebelum dikirim.
const methods = {
  async start(opts = {}) {
    const key = opts.key || process.env.WA_WORKER_KEY;
    if (!key) throw new Error("worker: instance key tidak diberikan");
    if (opts.linkMode) deviceInfo.link_mode = opts.linkMode;
    if (!instance) instance = createInstance(key);
    instance.device = { link_mode: deviceInfo.link_mode };

    const startOpts = {};
    if (Number(opts.maxAttempts) > 0) startOpts.maxAttempts = Number(opts.maxAttempts);
    await instance.start(startOpts);
    return instance.info();
  },

  configure(opts = {}) {
    if (opts.linkMode) deviceInfo.link_mode = opts.linkMode;
    if (instance) instance.device = { link_mode: deviceInfo.link_mode };
    return instance ? instance.info() : null;
  },

  async stop() {
    if (instance) await instance.stop();
    return true;
  },

  async logout() {
    if (instance) await instance.logout();
    return true;
  },

  async redial() {
    if (!instance) return null;
    await instance.redial();
    return instance.info();
  },

  info() {
    return instance ? instance.info() : {};
  },

  sendText(jid, text, opts) {
    return requireInstance().sendText(jid, text, opts);
  },

  sendMedia(jid, file, type, caption, opts) {
    return requireInstance().sendMedia(jid, file, type, caption, opts);
  },

  sendContact(jid, payload, opts) {
    return requireInstance().sendContact(jid, payload, opts);
  },

  sendPresence(jid, state) {
    return requireInstance().sendPresence(jid, state);
  },

  isOnWhatsApp(jid) {
    return requireInstance().isOnWhatsApp(jid);
  },

  downloadMedia(msg) {
    return requireInstance().downloadMedia(msg);
  },

  groupName(jid) {
    return requireInstance().groupName(jid);
  },

  readMessages(keys) {
    return requireInstance().readMessages(keys);
  },

  requestPairingCode(phone) {
    return requireInstance().requestPairingCode(phone);
  },
};

let shuttingDown = false;

transport.on("message", (message) => {
  if (!message || typeof message !== "object") return;

  if (message.t === "shutdown") {
    shuttingDown = true;
    Promise.resolve(instance?.stop()).finally(() => process.exit(0));
    return;
  }

  if (message.t !== "rpc") return;
  const { id, method } = message;
  const args = Array.isArray(message.args) ? message.args : [];
  const fn = methods[method];
  if (typeof fn !== "function") {
    send({ t: "rpc:err", id, error: { name: "Error", message: `Method tidak dikenal: ${method}`, statusCode: 400 } });
    return;
  }
  Promise.resolve()
    .then(() => fn(...args))
    .then((result) => send({ t: "rpc:ok", id, result: sanitize(result) }))
    .catch((err) => {
      logger.warn({ err, method }, "worker: method gagal");
      send({ t: "rpc:err", id, error: serializeError(err) });
    });
});

// IPC: main mati => worker tidak boleh hidup sendiri (input RPC hilang).
// WS: worker adalah app PM2 mandiri; tetap hidup menunggu main menyambung ulang
// (sesi WhatsApp tidak di-restart) — lihat ROADMAP-WORKER.md F6c.
transport.on("disconnect", () => {
  if (transport.kind === "ws") {
    logger.warn("worker: koneksi ke main terputus, worker tetap hidup menunggu sambungan ulang");
    return;
  }
  if (!shuttingDown) logger.warn("worker: koneksi ke main terputus, proses keluar");
  process.exit(0);
});

process.on("uncaughtException", (err) => {
  logger.fatal({ err, stack: err?.stack }, "worker: uncaught exception (proses keluar agar di-restart)");
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  logger.error({ err }, "worker: unhandled rejection (proses tetap berjalan)");
  sendInfo();
});

logger.info({ pid: process.pid }, "Worker WhatsApp siap");
