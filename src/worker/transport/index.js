"use strict";

const config = require("../../config/config");

/**
 * Factory transport worker <-> main. Implementasi dipilih lewat `WA_WORKER_TRANSPORT`
 * (atau argumen `kind`):
 *   - "ipc" (default): `child_process.fork` + advanced serialization. Worker adalah
 *     proses anak yang di-fork main (`src/worker/transport/ipc.js`).
 *   - "ws"           : WebSocket over TCP. Worker dijalankan sebagai aplikasi PM2
 *     mandiri, main menyambung sebagai client (`src/worker/transport/ws.js`).
 *
 * Modul transport wajib menyediakan (lihat ROADMAP-WORKER.md §3):
 *   createClient({ child|url, token }) -> { kind, pid, connected, closed, on, send, close }
 *   createServer({ token, port })      -> { kind, connected, closed, on, send, close, address }
 */
function normalizeKind(kind) {
  return String(kind || config.whatsapp.workerTransport || "ipc").toLowerCase() === "ws" ? "ws" : "ipc";
}

function createClientTransport(opts = {}) {
  const kind = normalizeKind(opts.kind);
  if (kind === "ws") return require("./ws").createClient(opts);
  return require("./ipc").createClient(opts);
}

// Sisi server (worker): pada transport "ws" alamat dengar diambil dari env karena
// worker dijalankan PM2 sebagai proses mandiri tanpa argumen. Token selalu dari env.
function createServerTransport(opts = {}) {
  const kind = normalizeKind(opts.kind);
  const token = opts.token ?? (process.env.WA_WORKER_TOKEN || "");
  if (kind === "ws") {
    return require("./ws").createServer({
      host: process.env.WA_WORKER_HOST || "127.0.0.1",
      port: Number(process.env.WA_WORKER_PORT) || 0,
      ...opts,
      token,
    });
  }
  return require("./ipc").createServer({ ...opts, token });
}

module.exports = { createClientTransport, createServerTransport, normalizeKind };
