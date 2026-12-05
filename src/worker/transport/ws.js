"use strict";

const { WebSocket, WebSocketServer } = require("ws");
const { encode, decode } = require("./wire");
const logger = require("../../api/services/logger");
const incomingDebug = require("../../api/services/incomingDebug");

/**
 * Transport jaringan WebSocket (mode `WA_WORKER_TRANSPORT=ws`, F6c).
 *
 * Worker dijalankan sebagai APLIKASI PM2 mandiri yang membuka server WS; main
 * menyambung sebagai client. Karena lewat TCP, Buffer/TypedArray dikodekan oleh
 * `wire.js` (bukan advanced serialization V8 seperti transport IPC).
 *
 * Handshake token sama dengan IPC: client mengirim `{ t: "hello", token }` lebih dulu;
 * server menjawab `hello:ok` atau menutup koneksi bila token salah.
 */

const HANDSHAKE_TIMEOUT_MS = Math.max(3_000, Number(process.env.WA_WORKER_WS_TIMEOUT_MS) || 15_000);

// Event worker (mis. `message`) tidak boleh hilang saat main sedang restart/reconnect.
// Worker menyimpannya sampai main meng-ack; kirim ulang saat koneksi pulih. Dedupe di
// main (wa_message_id / rank status) membuat pengiriman ulang aman.
const MAX_PENDING_EVENTS = Math.max(50, Number(process.env.WA_WORKER_EVENT_BUFFER) || 1000);
// Balasan RPC yang gagal terkirim (koneksi putus tepat setelah worker selesai memproses).
// Disimpan terbatas agar permintaan main yang masih menunggu bisa diselesaikan.
const MAX_DEFERRED_MESSAGES = Math.max(10, Number(process.env.WA_WORKER_DEFERRED_BUFFER) || 200);

function createRegistry() {
  const listeners = { message: [], close: [], disconnect: [] };
  return {
    listeners,
    on(name, handler) {
      if (listeners[name] && typeof handler === "function") listeners[name].push(handler);
    },
    emit(name, ...args) {
      for (const handler of listeners[name] || []) handler(...args);
    },
  };
}

const encodeFrame = (message) => JSON.stringify(encode(message));
function decodeFrame(data) {
  return decode(JSON.parse(data.toString()));
}

// ---------------------------------------------------------------------------
// Client (main side): connects to a worker WS server.
//
// Worker hidup sebagai aplikasi PM2 mandiri; PM2 yang me-restart bila crash. Karena
// itu client TIDAK sekali pakai: bila koneksi putus (mis. main sempat restart, atau
// worker sedang dimulai), client menyambung ulang dengan backoff. Event "close" hanya
// dipancarkan saat `close()` dipanggil eksplisit (supervisor memakainya untuk respawn).
// Selama putus sementara, RPC yang dikirim masuk antrean dan dikirim setelah siap.
// ---------------------------------------------------------------------------
function createClient({ url, host = "127.0.0.1", port, token, connectTimeoutMs, reconnect = true } = {}) {
  const reg = createRegistry();
  const target = url || `ws://${host}:${port}`;
  const timeoutMs = connectTimeoutMs || HANDSHAKE_TIMEOUT_MS;

  let ws = null;
  let ready = false;
  let closed = false;
  let everReady = false;
  let attempt = 0;
  let retryTimer = null;
  let handshakeTimer = null;
  const queue = [];

  const clearTimers = () => {
    clearTimeout(handshakeTimer);
    clearTimeout(retryTimer);
    retryTimer = null;
  };

  const flush = () => {
    while (queue.length && ready && ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(queue.shift());
      } catch {
        break;
      }
    }
  };

  const scheduleReconnect = () => {
    if (closed || !reconnect || retryTimer) return;
    attempt += 1;
    const delay = Math.min(30_000, 250 * 2 ** Math.min(attempt, 7));
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
    retryTimer.unref?.();
  };

  // Koneksi terputus / gagal: beri tahu sisi main (monitoring) lalu coba lagi.
  const onDrop = (reason) => {
    if (closed) return;
    const wasReady = ready;
    ready = false;
    try {
      ws?.terminate?.();
    } catch {
      /* abaikan */
    }
    if (wasReady) reg.emit("disconnect", { reason });
    scheduleReconnect();
  };

  const connect = () => {
    if (closed) return;
    try {
      ws = new WebSocket(target, { handshakeTimeout: timeoutMs });
    } catch (err) {
      onDrop(err.message);
      return;
    }

    handshakeTimer = setTimeout(() => {
      if (!ready) onDrop("handshake timeout");
    }, timeoutMs);
    handshakeTimer.unref?.();

    ws.on("open", () => {
      try {
        ws.send(encodeFrame({ t: "hello", token }));
      } catch (err) {
        onDrop(err.message);
      }
    });

    ws.on("message", (data) => {
      let message;
      try {
        message = decodeFrame(data);
      } catch {
        return;
      }
      if (message && message.t === "hello:ok") {
        ready = true;
        attempt = 0;
        clearTimeout(handshakeTimer);
        if (everReady) reg.emit("reconnect");
        everReady = true;
        flush();
        return;
      }
      // Handshake ditolak (token salah) diperlakukan seperti putus: coba ulang.
      // Token bersifat deterministik (lihat workerSupervisor.resolveToken), jadi
      // penolakan umumnya hanya karena worker belum/tidak siap.
      if (message && message.t === "hello:err") {
        onDrop("handshake ditolak");
        return;
      }
      reg.emit("message", message);
    });

    ws.on("close", () => onDrop("koneksi tertutup"));
    ws.on("error", () => {
      /* ditangani oleh "close" */
    });
  };

  connect();

  return {
    kind: "ws",
    url: target,
    get pid() {
      return null;
    },
    get connected() {
      return !closed && ready;
    },
    get closed() {
      return closed;
    },
    on: reg.on,
    // Antre sampai handshake selesai; lempar bila transport ditutup permanen.
    send(message) {
      if (closed) throw Object.assign(new Error("Worker tidak aktif"), { statusCode: 503 });
      const frame = encodeFrame(message);
      if (!ready || !ws || ws.readyState !== WebSocket.OPEN) {
        queue.push(frame);
        return;
      }
      try {
        ws.send(frame);
      } catch {
        queue.push(frame);
      }
    },
    close() {
      closed = true;
      ready = false;
      clearTimers();
      try {
        ws?.close();
      } catch {
        /* abaikan */
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Server (worker side): listens for the main client.
// ---------------------------------------------------------------------------
function createServer({ token, host = "127.0.0.1", port = 0 } = {}) {
  const reg = createRegistry();
  let socket = null;
  let closed = false;
  let nextSeq = 0;

  // Event yang belum di-ack main. Disimpan agar bisa dikirim ulang saat main
  // menyambung kembali (mis. main restart) tanpa kehilangan pesan.
  const pendingEvents = new Map(); // seq -> frame JSON
  // Balasan RPC (rpc:ok/rpc:err) yang gagal terkirim saat koneksi putus.
  const deferred = []; // frame JSON, terbatas

  const wss = new WebSocketServer({ host, port });

  const ready = new Promise((resolve, reject) => {
    wss.on("listening", () => {
      const address = wss.address();
      logger.info({ host: address.address, port: address.port }, "worker: server WS siap");
      resolve(address);
    });
    wss.on("error", reject);
  });

  const write = (frame) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(frame);
      return true;
    } catch {
      return false;
    }
  };

  // Kirim ulang semua yang tertunda setelah handshake berhasil.
  const flush = () => {
    for (const frame of deferred.splice(0)) write(frame);
    for (const frame of pendingEvents.values()) write(frame);
  };

  // Ack bersifat kumulatif (urutan TCP): semua seq <= ack dianggap sudah diterima.
  const ack = (seq) => {
    const upto = Number(seq);
    if (!Number.isFinite(upto)) return;
    for (const key of pendingEvents.keys()) {
      if (key <= upto) pendingEvents.delete(key);
    }
  };

  wss.on("connection", (ws) => {
    if (socket) {
      // Hanya satu main yang boleh menyambung ke satu worker.
      try {
        ws.close(4000, "sudah ada koneksi");
      } catch {
        /* abaikan */
      }
      return;
    }
    let authed = false;

    ws.on("message", (data) => {
      let message;
      try {
        message = decodeFrame(data);
      } catch {
        return;
      }
      if (!authed) {
        if (message?.t === "hello" && (!token || message.token === token)) {
          authed = true;
          socket = ws;
          try {
            ws.send(encodeFrame({ t: "hello:ok" }));
          } catch {
            /* abaikan */
          }
          // Kirim event/balasan yang tertunda selama main tidak tersambung.
          flush();
        } else {
          try {
            ws.send(encodeFrame({ t: "hello:err", error: { message: "Handshake worker gagal" } }));
            ws.close(4001, "unauthorized");
          } catch {
            /* abaikan */
          }
        }
        return;
      }
      if (message?.t === "event:ack") {
        ack(message.seq);
        return;
      }
      reg.emit("message", message);
    });

    ws.on("close", () => {
      if (socket === ws) {
        socket = null;
        reg.emit("disconnect");
      }
    });
    ws.on("error", () => {
      /* ditangani oleh close */
    });
  });

  return {
    kind: "ws",
    get connected() {
      return !closed && !!socket;
    },
    get closed() {
      return closed;
    },
    on: reg.on,
    send(message) {
      if (closed || !message || typeof message !== "object") return;

      // Event diberi sequence + disimpan sampai di-ack main.
      if (message.t === "event") {
        // Debug C (khusus transport ws): event benar-benar masuk buffer kirim ke main.
        // Bila D tidak muncul di main padahal C ada, masalahnya di koneksi/ack, bukan Baileys.
        if (incomingDebug.enabled() && (message.name === "message" || message.name === "message:history")) {
          const payload = message.payload;
          const ids = Array.isArray(payload)
            ? payload.map((m) => m?.key?.id)
            : payload?.key?.id;
          incomingDebug.trace("C:ws-send", Array.isArray(ids) ? ids[0] : ids, {
            event: message.name,
            ids: Array.isArray(ids) ? ids.slice(0, incomingDebug.MAX_IDS) : undefined,
            count: Array.isArray(payload) ? payload.length : undefined,
            pending: pendingEvents.size,
          });
        }
        const seq = ++nextSeq;
        const frame = encodeFrame({ ...message, seq });
        pendingEvents.set(seq, frame);
        while (pendingEvents.size > MAX_PENDING_EVENTS) {
          const oldest = pendingEvents.keys().next().value;
          pendingEvents.delete(oldest);
          logger.warn({ seq: oldest }, "worker: buffer event penuh, event tertua dibuang");
        }
        write(frame); // bila gagal, tetap dikirim saat reconnect
        return;
      }

      // Balasan RPC: bila koneksi sedang putus, tahan sampai tersambung lagi agar
      // permintaan main yang masih menunggu tidak berakhir timeout tanpa hasil.
      const frame = encodeFrame(message);
      if (write(frame)) return;
      deferred.push(frame);
      if (deferred.length > MAX_DEFERRED_MESSAGES) deferred.shift();
    },
    close() {
      closed = true;
      try {
        wss.close();
      } catch {
        /* abaikan */
      }
      try {
        socket?.close();
      } catch {
        /* abaikan */
      }
    },
    // Alamat aktual (berguna saat port=0) — tersedia setelah server listening.
    ready: () => ready,
    address: () => wss.address(),
  };
}

module.exports = { createClient, createServer };
