"use strict";

/**
 * Transport IPC (mode default `WA_WORKER_TRANSPORT=ipc`).
 *
 *   Client (sisi main)  = membungkus satu ChildProcess hasil `child_process.fork`
 *                         dengan `serialization: "advanced"` (Buffer/Long lolos apa adanya).
 *   Server (sisi worker) = membungkus channel IPC `process`.
 *
 * Kontrak pesan (lihat ROADMAP-WORKER.md §3):
 *   client -> server : { t: "hello", token } dulu, lalu { t: "rpc", ... } / { t: "shutdown" }
 *   server -> client : { t: "hello:ok" } lalu { t: "rpc:ok"|"rpc:err"|"event", ... }
 *
 * Token diverifikasi di awal agar kontrak transport seragam dengan transport jaringan (ws).
 */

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

// ---------------------------------------------------------------------------
// Client (main side): wraps a forked ChildProcess.
// ---------------------------------------------------------------------------
function createClient({ child, token } = {}) {
  const reg = createRegistry();
  let closed = false;

  const onExit = (why) => {
    if (closed) return;
    closed = true;
    reg.emit("close", why);
  };

  child.on("message", (raw) => {
    if (closed) return;
    // "hello:ok"/"hello:err" hanyalah penanda handshake; tidak diteruskan ke WorkerClient.
    if (raw && raw.t === "hello:ok") return;
    reg.emit("message", raw);
  });
  child.on("error", onExit);
  child.on("exit", (code, signal) => onExit({ code, signal }));

  // Handshake: kirim token sebagai pesan pertama. IPC menjamin urutan, jadi RPC
  // berikutnya (dikirim segera setelah ini) akan diproses worker setelah hello.
  try {
    child.send({ t: "hello", token });
  } catch {
    /* channel belum siap; worker akan menolak koneksi tanpa token */
  }

  return {
    kind: "ipc",
    child,
    get pid() {
      return child.pid ?? null;
    },
    get connected() {
      return !closed && !!child.connected;
    },
    get closed() {
      return closed;
    },
    on: reg.on,
    send(message) {
      if (closed || !child.connected) {
        throw Object.assign(new Error("Proses worker tidak aktif"), { statusCode: 503 });
      }
      child.send(message);
    },
    close() {
      closed = true;
    },
  };
}

// ---------------------------------------------------------------------------
// Server (worker side): wraps the process IPC channel.
// ---------------------------------------------------------------------------
function createServer({ token, proc = process } = {}) {
  const reg = createRegistry();
  let authed = false;
  let closed = false;

  const send = (message) => {
    if (closed) return;
    try {
      proc.send(message);
    } catch {
      /* channel tertutup */
    }
  };

  proc.on("message", (raw) => {
    if (closed || !raw || typeof raw !== "object") return;
    if (!authed) {
      if (raw.t === "hello" && (!token || raw.token === token)) {
        authed = true;
        send({ t: "hello:ok" });
      } else {
        // Token salah atau bukan hello: tutup proses agar di-restart/diperiksa.
        send({ t: "hello:err", error: { message: "Handshake worker gagal" } });
        process.exit(1);
      }
      return;
    }
    reg.emit("message", raw);
  });

  proc.on("disconnect", () => {
    if (closed) return;
    closed = true;
    reg.emit("disconnect");
  });

  return {
    kind: "ipc",
    get connected() {
      return !closed && proc.connected !== false;
    },
    get closed() {
      return closed;
    },
    on: reg.on,
    send,
    close() {
      closed = true;
      try {
        proc.disconnect?.();
      } catch {
        /* sudah terputus */
      }
    },
  };
}

module.exports = { createClient, createServer };
