const { EventEmitter } = require("events");
const logger = require("../services/logger");
const incomingDebug = require("../services/incomingDebug");

/**
 * Proxy instance WhatsApp di sisi main untuk mode terpisah.
 *
 * Meniru API `WhatsAppInstance` yang dipakai aplikasi (online/status/qr/pairingCode,
 * sendText/sendMedia/... , info()) tetapi semua aksi diteruskan ke proses worker
 * lewat transport (IPC atau WebSocket). Event dari worker (status/message/...)
 * diteruskan sebagai event EventEmitter sehingga `instanceBridge.attachHandlers`
 * bisa memakai objek ini transparan.
 *
 * Transport dapat diganti (`setTransport`) saat worker di-restart tanpa melepas
 * listener aplikasi — handler cukup dipasang sekali.
 */
const RPC_TIMEOUT_MS = Math.max(10_000, Number(process.env.WA_WORKER_RPC_TIMEOUT_MS) || 120_000);

class WorkerClient extends EventEmitter {
  constructor({ device, transport = null, child = null, key }) {
    super();
    this.device = device;
    this.key = key || device?.instance_key;
    this.status = device?.status || "disconnected";
    this.phone = device?.phone_number || null;
    this.qr = null;
    this.pairingCode = null;
    this.hasSocket = false;
    this.registered = false;
    this._info = {};
    this._seq = 0;
    this._pending = new Map();
    this._closed = false;
    this.transport = null;
    this.child = null;
    if (transport) this.setTransport(transport);
    else if (child) this.child = child; // kompatibilitas: child tanpa transport (jarang)
  }

  get online() {
    return this.status === "connected" && this.hasSocket;
  }

  // Pasang/ganti transport (dipanggil supervisor saat worker di-fork/disambung).
  setTransport(transport) {
    this.transport = transport || null;
    // Simpan ChildProcess bila ada agar kode lama/tes yang membaca `client.child` tetap jalan.
    this.child = transport?.child || null;
    // Transport ws menyambung ulang ke worker yang MUNGKIN sudah baru (PM2 restart).
    // Proses baru belum punya instance Baileys, jadi kirim start() lagi. RPC ini
    // idempoten: di worker lama `start()` langsung return bila socket masih ada.
    if (transport && transport !== this._reconnectTransport && typeof transport.on === "function") {
      this._reconnectTransport = transport;
      transport.on("reconnect", () => this._onReconnect());
    }
    return transport;
  }

  _onReconnect() {
    if (this._closed) return;
    // Snapshot lama tidak lagi mewakili proses worker yang baru.
    this.hasSocket = false;
    this._info = {};
    return this.start().catch((err) => {
      logger.warn({ err, key: this.key }, "Gagal init ulang instance setelah worker reconnect");
    });
  }

  setChild(child) {
    this.child = child;
  }

  // Kirim RPC ke worker; reject bila channel tertutup / timeout.
  send(method, args = []) {
    const transport = this.transport;
    if (this._closed || !transport || transport.closed) {
      return Promise.reject(Object.assign(new Error("Proses worker tidak aktif"), { statusCode: 503 }));
    }
    const id = ++this._seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(Object.assign(new Error(`Worker timeout: ${method}`), { statusCode: 504 }));
      }, RPC_TIMEOUT_MS);
      this._pending.set(id, { resolve, reject, timer, method });
      try {
        // Transport jaringan boleh mengantre sampai koneksi siap.
        transport.send({ t: "rpc", id, method, args });
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(err);
      }
    });
  }

  // Dipanggil supervisor saat ada pesan dari child.
  handleMessage(message) {
    if (!message || typeof message !== "object") return;

    if (message.t === "rpc:ok" || message.t === "rpc:err") {
      const pending = this._pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this._pending.delete(message.id);
      if (message.t === "rpc:ok") {
        // Balasan start/redial/info adalah snapshot; simpan agar `info()` tidak
        // basi ketika tidak ada event state yang menyusul.
        if (["start", "redial", "info", "configure"].includes(pending.method)) {
          this._applyInfo(message.result);
        }
        pending.resolve(message.result);
      } else {
        pending.reject(
          Object.assign(new Error(message.error?.message || "Worker error"), {
            statusCode: message.error?.statusCode ?? 500,
            name: message.error?.name || "Error",
          }),
        );
      }
      return;
    }

    if (message.t === "event") this._onEvent(message.name, message.payload);
  }

  _onEvent(name, payload) {
    if (name === "status") {
      if (payload?.status) this.status = payload.status;
      if (payload?.phone) this.phone = payload.phone;
      this.emit("status", payload || {});
      return;
    }

    if (name === "state") {
      this._applyInfo(payload);
      this.emit("state", payload || {});
      return;
    }

    // message / message:history / message.update / contacts:* -> teruskan ke handler.
    // Debug D: proxy main melihat event pesan dari worker (jalur transport selesai).
    if (name === "message" || name === "message:history") {
      const list = name === "message" ? [payload] : Array.isArray(payload) ? payload : [];
      incomingDebug.traceBatch("D:main-recv", list, { event: name, key: this.key });
    }
    this.emit(name, payload);
  }

  // Simpan snapshot `info()` (dari event state maupun balasan RPC) agar atribut
  // proxy selalu mencerminkan kondisi worker. Tanpa ini, RPC start/redial berhasil
  // tetapi main tetap melihat status lama tanpa socket.
  _applyInfo(info) {
    if (!info || typeof info !== "object") return;
    this._info = info;
    if (info.status) this.status = info.status;
    if (info.phone !== undefined) this.phone = info.phone;
    this.qr = info.qr ?? null;
    this.pairingCode = info.pairing_code ?? null;
    this.hasSocket = !!info.has_socket;
    this.registered = !!info.registered;
  }

  // Tolak semua RPC yang menggantung (mis. worker mati) TANPA melepas listener,
  // sehingga client bisa dipakai ulang saat worker di-restart.
  failPending(reason = "Worker berhenti") {
    for (const [, pending] of this._pending) {
      clearTimeout(pending.timer);
      pending.reject(Object.assign(new Error(reason), { statusCode: 503 }));
    }
    this._pending.clear();
    // Tandai socket hilang sampai worker baru melaporkan state lagi.
    this.hasSocket = false;
  }

  // Menutup client secara permanen: tolak RPC menggantung + lepas listener.
  close() {
    this._closed = true;
    this.failPending("Worker dihentikan");
    this.removeAllListeners();
  }

  // ---- API yang meniru WhatsAppInstance -------------------------------------

  start(opts = {}) {
    return this.send("start", [{ key: this.key, linkMode: this.device?.link_mode, ...opts }]);
  }

  configure() {
    return this.send("configure", [{ linkMode: this.device?.link_mode }]);
  }

  stop() {
    return this.send("stop");
  }

  logout() {
    return this.send("logout");
  }

  redial() {
    return this.send("redial");
  }

  info() {
    return this._info;
  }

  sendText(jid, text, opts) {
    return this.send("sendText", [jid, text, opts]);
  }

  sendMedia(jid, file, type, caption, opts) {
    return this.send("sendMedia", [jid, file, type, caption, opts]);
  }

  sendContact(jid, payload, opts) {
    return this.send("sendContact", [jid, payload, opts]);
  }

  sendPresence(jid, state) {
    return this.send("sendPresence", [jid, state]);
  }

  isOnWhatsApp(jid) {
    return this.send("isOnWhatsApp", [jid]);
  }

  downloadMedia(msg) {
    return this.send("downloadMedia", [msg]);
  }

  groupName(jid) {
    return this.send("groupName", [jid]);
  }

  readMessages(keys) {
    return this.send("readMessages", [keys]);
  }

  requestPairingCode(phone) {
    return this.send("requestPairingCode", [phone]);
  }
}

module.exports = { WorkerClient };
