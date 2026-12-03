/**
 * Worker palsu untuk tes mode terpisah (`WA_ARCH=separated`).
 *
 * Meniru kontrak `src/worker/whatsappWorker.js` tanpa Baileys/WhatsApp:
 *   - menjawab RPC standar (start/sendText/isOnWhatsApp/...)
 *   - mengirim event (status/message/...) ke main
 *   - method tambahan `emit` agar tes bisa memicu event apa pun secara deterministik
 *
 * Dipasang lewat env WA_WORKER_ENTRY (lihat test/worker.test.js).
 */
let key = process.env.WA_WORKER_KEY || "fake-key";
let started = false;

// Pakai transport server yang sama dengan worker sungguhan sehingga handshake token
// (ipc/ws) ikut teruji.
const { createServerTransport } = require("../../src/worker/transport");
const transport = createServerTransport({ token: process.env.WA_WORKER_TOKEN || "" });

function send(message) {
  transport.send(message);
}
const sendEvent = (name, payload) => send({ t: "event", name, payload });
const info = () => ({
  key,
  status: started ? "connected" : "disconnected",
  phone: null,
  has_qr: false,
  has_socket: started,
  registered: started,
  pairing_code: null,
  bounded: null,
  cooldown_ms: null,
});

const methods = {
  start(opts = {}) {
    if (opts.key) key = opts.key;
    started = true;
    // Emit snapshot + status setelah start, meniru worker sungguhan.
    setImmediate(() => {
      sendEvent("state", info());
      sendEvent("status", { status: "connected", phone: null });
    });
    return info();
  },
  stop() {
    started = false;
    return true;
  },
  logout() {
    started = false;
    return true;
  },
  redial() {
    started = true;
    return info();
  },
  info,
  sendText(jid, text) {
    return { key: { id: `fake-out-${Date.now()}`, remoteJid: jid }, text };
  },
  sendMedia(jid) {
    return { key: { id: `fake-media-${Date.now()}`, remoteJid: jid } };
  },
  sendContact(jid) {
    return { key: { id: `fake-contact-${Date.now()}`, remoteJid: jid } };
  },
  async isOnWhatsApp() {
    return true;
  },
  // Hook tes: paksa worker mengirim event apa pun ke main.
  emit(name, payload) {
    sendEvent(name, payload);
    return true;
  },
  // Hook tes: membuat worker keluar paksa (menguji auto-restart supervisor).
  crash() {
    process.exit(1);
  },
};

transport.on("message", (message) => {
  if (!message || typeof message !== "object") return;

  if (message.t === "shutdown") {
    process.exit(0);
    return;
  }
  if (message.t !== "rpc") return;

  const fn = methods[message.method];
  const args = Array.isArray(message.args) ? message.args : [];
  if (typeof fn !== "function") {
    send({ t: "rpc:err", id: message.id, error: { name: "Error", message: `Method tidak dikenal: ${message.method}`, statusCode: 400 } });
    return;
  }
  Promise.resolve()
    .then(() => fn(...args))
    .then((result) => send({ t: "rpc:ok", id: message.id, result }))
    .catch((err) => send({ t: "rpc:err", id: message.id, error: { name: err.name, message: err.message, statusCode: err.statusCode ?? 500 } }));
});

transport.on("disconnect", () => process.exit(0));
