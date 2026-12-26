'use strict';

/**
 * Uji coba Baileys paling sederhana — SATU FILE.
 * + keepAliveIntervalMs (modem keep-alive) & auto-healing saat disconnect.
 *
 * Cara pakai:
 *   1) Jalankan:  node index.js
 *   2) Scan QR yang muncul di terminal dari WhatsApp HP:
 *      Perangkat tertaut > Tautkan perangkat.
 *   3) Session disimpan di folder ./auth_test (jangan di-commit / dibagikan).
 *      Setelah pernah scan, menjalankan ulang tidak perlu scan lagi.
 *   4) Kirim pesan "ping" ke nomor bot -> bot membalas "pong".
 *
 * Env opsional (semua punya default aman):
 *   AUTH_DIR=./auth_test
 *   KEEP_ALIVE_INTERVAL_MS=30000   # interval ping keep-alive Baileys (ms)
 *   CONNECT_TIMEOUT_MS=60000       # batas waktu menunggu koneksi open sebelum heal (ms)
 *   HEAL_STALE_MS=180000           # jika tak ada aktivitas/keep-alive selama ini -> heal (ms), 0 = nonaktif
 *   LOG_LEVEL=warn
 */

const path = require('path');
const fs = require('fs');
const pino = require('pino');
const QRCode = require('qrcode');
const {
  makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers,
} = require('@whiskeysockets/baileys');

const AUTH_DIR = path.resolve(process.env.AUTH_DIR || path.join(__dirname, 'auth_test'));
const KEEP_ALIVE_INTERVAL_MS = Math.max(5000, Number(process.env.KEEP_ALIVE_INTERVAL_MS || 20000));
const CONNECT_TIMEOUT_MS = Math.max(10000, Number(process.env.CONNECT_TIMEOUT_MS || 60000));
const HEAL_STALE_MS = Math.max(0, Number(process.env.HEAL_STALE_MS ?? 180000));

/**
 * Logger Baileys dengan filter noise "status@broadcast":
 * error `no sender key record` / `failed to decrypt message` untuk WA Status
 * memang wajar (kunci grup status tidak tersedia di linked device). Tidak
 * mengganggu koneksi, jadi cukup dibuang dari log agar tidak membanjiri.
 */
function makeBaileysLogger(level) {
  const dest = pino.destination({ dest: 1, sync: false });
  const noisy = (obj) => {
    const jid = String(obj?.key?.remoteJid || obj?.sender || '');
    const msg = String(obj?.msg || obj?.message || '');
    const err = String(obj?.err?.message || obj?.error?.message || '');
    return (
      jid.includes('status@broadcast') ||
      /failed to decrypt message/i.test(msg) ||
      /no sender key record/i.test(err) ||
      /transactWith failed/i.test(msg)
    );
  };
  return pino(
    { level: level || 'warn' },
    {
      write(line) {
        try {
          const obj = JSON.parse(line);
          if (noisy(obj)) return;
        } catch {
          /* bukan JSON -> teruskan */
        }
        dest.write(line);
      },
    }
  );
}

const logger = makeBaileysLogger(process.env.LOG_LEVEL || 'warn');

let sock = null;
let generations = 0; // token tiap koneksi untuk mengabaikan event dari socket lama
let starting = false;
let stopping = false;
let reconnectAttempts = 0;

let reconnectTimer = null;
let connectTimeoutTimer = null;
let healIntervalTimer = null;
let lastSeenAt = Date.now();

/** Ambil teks dari message Baileys (format lama & baru). */
function extractText(msg) {
  const m = msg?.message;
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  ).trim();
}

/** JID pengirim yang aman untuk membalas. */
function replyJid(msg) {
  const chat = msg?.key?.remoteJid;
  if (!chat || chat === 'status@broadcast' || chat.endsWith('@g.us') || chat.endsWith('@newsletter')) return null;
  return chat;
}

function clearTimers() {
  clearTimeout(reconnectTimer);
  clearTimeout(connectTimeoutTimer);
  clearInterval(healIntervalTimer);
  reconnectTimer = null;
  connectTimeoutTimer = null;
  healIntervalTimer = null;
}

/** Tutup socket lama tanpa memicu reconnect ganda. */
function destroySocket() {
  const s = sock;
  sock = null;
  generations += 1; // semua event dari socket lama sekarang diabaikan
  clearTimers();
  try {
    s?.end?.(undefined);
  } catch {}
  try {
    s?.ws?.close?.();
  } catch {}
}

/**
 * Auto-healing: jadwalkan start ulang koneksi.
 * - `immediate` dipakai untuk restartRequired (515) agar cepat pulih.
 * - Selain itu pakai exponential backoff maks 15 detik.
 */
function scheduleHeal(reason, immediate = false) {
  if (stopping) return;
  destroySocket();
  reconnectAttempts += 1;
  const delay = immediate ? 1500 : Math.min(15000, 1000 * Math.pow(2, Math.min(4, reconnectAttempts - 1)));
  console.log(`[heal] ${reason}. Reconnect dalam ${(delay / 1000).toFixed(1)}s (percobaan ${reconnectAttempts})...`);
  reconnectTimer = setTimeout(() => {
    start().catch((e) => console.error('[wa] Gagal start ulang:', e?.message || e));
  }, delay);
}

function armWatchers(sockGen) {
  // 1) Timeout jika koneksi tidak kunjung 'open' (QR belum discan / jaringan macet).
  clearTimeout(connectTimeoutTimer);
  connectTimeoutTimer = setTimeout(() => {
    if (sockGen !== generations || !sock) return;
    scheduleHeal(`tidak terhubung dalam ${Math.round(CONNECT_TIMEOUT_MS / 1000)}s`);
  }, CONNECT_TIMEOUT_MS);

  // 2) Watchdog stale: kalau koneksi dianggap open tapi tidak ada aktivitas apa pun.
  //    keepAliveIntervalMs akan memicu traffic/ping di level Baileys; event
  //    'connection.update' / 'messages.upsert' menyegarkan lastSeenAt.
  clearInterval(healIntervalTimer);
  if (HEAL_STALE_MS > 0) {
    const tick = Math.max(10000, Math.floor(Math.min(HEAL_STALE_MS / 2, 60000)));
    healIntervalTimer = setInterval(() => {
      if (sockGen !== generations || !sock) return;
      if (stopping) return;
      if (Date.now() - lastSeenAt > HEAL_STALE_MS) {
        scheduleHeal(`koneksi tidak aktif > ${Math.round(HEAL_STALE_MS / 1000)}s`);
      }
    }, tick);
  }
}

async function start() {
  if (stopping || starting || sock) return sock;
  starting = true;

  try {
    fs.mkdirSync(AUTH_DIR, { recursive: true });

    // State tersimpan di folder (multi-file). Jangan pakai single file untuk produksi.
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

    // Versi WhatsApp Web terbaru agar tidak cepat ditolak server.
    const { version } = await fetchLatestBaileysVersion();

    const gen = ++generations;
    lastSeenAt = Date.now();

    const s = makeWASocket({
      version,
      auth: state,
      logger,
      browser: Browsers.ubuntu('Chrome'),
      syncFullHistory: false,
      markOnlineOnConnect: false,

      // Abaikan stanza WA Status (status@broadcast) & newsletter sebelum didekripsi.
      // Ini yang memicu log "no sender key record" / "failed to decrypt message".
      shouldIgnoreJid: (jid) =>
        String(jid || '').includes('status@broadcast') || String(jid || '').endsWith('@newsletter'),

      // === Keep-alive / zona modem =========================================
      // Interval ping WebSocket/Noise protocol. Default Baileys 30000ms.
      // Untuk jaringan tidak stabil (modem), 20-30s biasanya lebih awet.
      keepAliveIntervalMs: KEEP_ALIVE_INTERVAL_MS,
      // Timeout open koneksi awal (default Baileys 20000ms); beri sedikit lebih longgar.
      connectTimeoutMs: Math.min(CONNECT_TIMEOUT_MS, 60000),
      // Kompresi & retry default Baileys dipertahankan (tidak dioverride).
      // ======================================================================
    });

    sock = s;
    armWatchers(gen);

    s.ev.on('creds.update', () => {
      if (gen !== generations) return;
      saveCreds().catch(() => {});
    });

    s.ev.on('connection.update', async (update) => {
      if (gen !== generations) return; // abaikan event socket lama
      const { connection, lastDisconnect, qr } = update;
      lastSeenAt = Date.now();

      if (qr) {
        // Reset timeout tiap QR baru: selama pengguna masih memindai, jangan di-heal.
        if (connectTimeoutTimer) {
          clearTimeout(connectTimeoutTimer);
          connectTimeoutTimer = setTimeout(() => {
            if (gen !== generations || !sock) return;
            scheduleHeal(`tidak terhubung dalam ${Math.round(CONNECT_TIMEOUT_MS / 1000)}s`);
          }, CONNECT_TIMEOUT_MS);
        }
        try {
          const ascii = await QRCode.toString(qr, { type: 'terminal', small: true });
          console.log('\n=== SCAN QR DI WHATSAPP (Perangkat tertaut > Tautkan perangkat) ===\n');
          console.log(ascii);
        } catch (e) {
          console.error('[qr] gagal render QR:', e.message);
        }
      }

      if (connection === 'open') {
        reconnectAttempts = 0;
        clearTimeout(connectTimeoutTimer);
        connectTimeoutTimer = null;
        console.log('[wa] Terhubung! Nomor bot:', s.user?.id || '(unknown)');
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const reason =
          lastDisconnect?.error?.output?.payload?.message || lastDisconnect?.error?.message || '';
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        // 515 = restartRequired (WhatsApp minta koneksi baru) -> heal cepat.
        const restartRequired = statusCode === DisconnectReason.restartRequired;

        console.log(`[wa] Koneksi tertutup. code=${statusCode ?? '-'} alasan="${reason}"`);

        if (stopping) return;

        if (loggedOut) {
          console.log('[wa] Logged out / sesi tidak valid. Menghapus auth dan berhenti.');
          destroySocket();
          try {
            fs.rmSync(AUTH_DIR, { recursive: true, force: true });
          } catch {}
          process.exit(0);
        }

        // Semua alasan lain (timeout, connectionClosed, connectionLost,
        // restartRequired, dll) -> auto-healing via scheduleHeal().
        if (restartRequired) {
          // restartRequired bukan error: jangan hitung sebagai backoff panjang.
          reconnectAttempts = Math.max(0, reconnectAttempts - 1);
        }
        scheduleHeal(`disconnect code=${statusCode ?? '-'}${restartRequired ? ' (restart required)' : ''}`, restartRequired);
      }
    });

    s.ev.on('messages.upsert', async (event) => {
      if (gen !== generations) return;
      lastSeenAt = Date.now();
      if (event.type !== 'notify') return;

      for (const msg of event.messages || []) {
        try {
          const fromMe = msg.key?.fromMe;
          const jid = replyJid(msg);
          const text = extractText(msg);

          if (!fromMe && jid && text) {
            console.log(`[pesan masuk] ${jid}: ${text}`);

            // Contoh auto-reply aman (hanya personal).
            if (text.toLowerCase() === 'ping') {
              await s.sendMessage(jid, { text: 'pong' });
              console.log(`[balas] ${jid}: pong`);
            }
          }
        } catch (e) {
          console.error('[pesan] gagal diproses:', e.message);
        }
      }
    });

    return s;
  } finally {
    starting = false;
  }
}

// Graceful shutdown
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    stopping = true;
    destroySocket();
    console.log('\n[wa] Dihentikan.');
    process.exit(0);
  });
}

process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err?.message || err);
});

console.log(
  `[wa] Auth dir: ${AUTH_DIR} | keepAlive=${KEEP_ALIVE_INTERVAL_MS}ms | connectTimeout=${CONNECT_TIMEOUT_MS}ms | stale=${HEAL_STALE_MS}ms`
);
start().catch((e) => {
  console.error('[wa] Gagal start:', e?.message || e);
  // Jangan exit langsung: biarkan auto-healing mencoba lagi.
  scheduleHeal('gagal start awal');
});
