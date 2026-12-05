"use strict";

/**
 * Instrumentasi jalur PESAN MASUK (A -> E) untuk melacak di tahap mana pesan hilang.
 *
 * Dinyalakan dengan `WA_DEBUG_INCOMING=true` (default MATI, biaya ~nol saat mati).
 * Urutan tahap:
 *   A:upsert            worker: Baileys menyerahkan `messages.upsert`
 *   B:worker-emit       worker: instance memancarkan event `message`
 *   C:ws-send           worker: event masuk buffer/kirim transport WS (khusus ws)
 *   D:main-recv         main: proxy WorkerClient menerima event dari worker
 *   E:bridge            main: instanceBridge memanggil handler aplikasi
 *   E:handle-start      main: handleIncoming mulai memproses
 *   E:skip / E:dedupe   main: pesan sengaja/fakta dilewati (beserta alasannya)
 *   E:stored            main: pesan berhasil disimpan ke DB
 *   E:handle-error      main: handler melempar error (mis. DB sibuk)
 *
 * Pakai `msg_id` (key.id dari WhatsApp) untuk mencocokkan satu pesan di semua tahap:
 * id yang muncul di A/D tetapi tidak pernah E:stored berarti gagal di hilir.
 * Catatan: tahap C hanya ada pada transport `ws`; transport `ipc` langsung B -> D.
 *
 * Kegagalan DEKRIPSI Baileys ("Bad MAC"/"Failed to decrypt") tidak memancarkan event,
 * jadi tidak terlihat di sini. Untuk itu set `BAILEYS_LOG_LEVEL=warn`.
 */
const logger = require("./logger");

const MAX_IDS = 20;

function enabled() {
  const raw = process.env.WA_DEBUG_INCOMING;
  return raw === "1" || String(raw || "").toLowerCase() === "true";
}

function isWorker() {
  return process.env.WA_WORKER === "1";
}

function msgId(msg) {
  return msg?.key?.id || null;
}

function trace(stage, id, extra = {}) {
  if (!enabled()) return;
  logger.info(
    { tag: "WA_IN", stage, msg_id: id || null, role: isWorker() ? "worker" : "main", pid: process.pid, ...extra },
    `WA_IN ${stage}`,
  );
}

// Ringkas batch pesan (upsert/history) tanpa membanjiri log dengan payload penuh.
function traceBatch(stage, messages, extra = {}) {
  if (!enabled()) return;
  const list = Array.isArray(messages) ? messages : [];
  logger.info(
    {
      tag: "WA_IN",
      stage,
      count: list.length,
      ids: list.slice(0, MAX_IDS).map(msgId),
      role: isWorker() ? "worker" : "main",
      pid: process.pid,
      ...extra,
    },
    `WA_IN ${stage}`,
  );
}

function traceError(stage, id, err, extra = {}) {
  if (!enabled()) return;
  logger.error(
    {
      tag: "WA_IN",
      stage,
      msg_id: id || null,
      role: isWorker() ? "worker" : "main",
      pid: process.pid,
      err,
      ...extra,
    },
    `WA_IN ${stage}`,
  );
}

// Penanda sekali saat modul dimuat: memastikan env benar-benar sampai ke proses
// yang tepat (main vs worker). Muncul di log PM2 masing-masing.
if (enabled()) {
  logger.info(
    { tag: "WA_IN", stage: "enabled", role: isWorker() ? "worker" : "main", pid: process.pid },
    "WA_IN debug pesan masuk AKTIF (tahap A-E)",
  );
}

module.exports = { enabled, trace, traceBatch, traceError, msgId, MAX_IDS };