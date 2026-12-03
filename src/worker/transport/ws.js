"use strict";

const { WebSocket, WebSocketServer } = require("ws");
const { encode, decode } = require("./wire");
const logger = require("../../api/services/logger");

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

  const wss = new WebSocketServer({ host, port });

  const ready = new Promise((resolve, reject) => {
    wss.on("listening", () => {
      const address = wss.address();
      logger.info({ host: address.address, port: address.port }, "worker: server WS siap");
      resolve(address);
    });
    wss.on("error", reject);
  });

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
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      try {
        socket.send(encodeFrame(message));
      } catch {
        /* abaikan */
      }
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
