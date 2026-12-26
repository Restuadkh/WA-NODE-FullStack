'use strict';

/**
 * Session Baileys untuk SATU device.
 *
 * Satu proses PM2 = satu device = satu koneksi WhatsApp. Controller tidak lagi
 * memegang koneksi Baileys in-process supaya tidak ada dua koneksi ke akun yang
 * sama (yang membuat session saling menendang).
 *
 * State:
 *   disconnected | connecting | waiting_qr | pairing | connected | logged_out
 */

const path = require('path');
const fs = require('fs/promises');
const crypto = require('crypto');
const baileys = require('@whiskeysockets/baileys');
const QRCode = require('qrcode');
const pino = require('pino');

const config = require('./config');
const controller = require('./controller');
const { normalizeChatId } = require('../utils/chatId');

const {
  makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  normalizeMessageContent,
  DisconnectReason,
  Browsers,
} = baileys;

/**
 * Logger Baileys dengan filter noise WhatsApp Status (`status@broadcast`).
 * Error `no sender key record` / `failed to decrypt message` untuk status
 * memang wajar di linked device dan tidak mengganggu koneksi; dibuang agar
 * log PM2 tidak dibanjiri. Log penting lain tetap diteruskan.
 */
function makeBaileysLogger(level) {
  const dest = pino.destination({ dest: 1, sync: false });
  const isNoise = (obj) => {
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
          if (isNoise(JSON.parse(line))) return;
        } catch {
          /* bukan JSON -> teruskan */
        }
        dest.write(line);
      },
    }
  );
}

const logger = makeBaileysLogger(config.logLevel);

let session = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let watchdogTimer = null;
let lastForceReconnectAt = 0;
let sendFailures = 0;
let stopped = false;

/**
 * Cache pesan keluar supaya Baileys bisa mengirim ulang saat penerima gagal
 * mendekripsi (opsi `getMessage`). Simpan N pesan terakhir saja.
 */
const sentMessages = new Map();
const SENT_CACHE_MAX = 256;

function cacheSentMessage(id, message) {
  if (!id || !message) return;
  sentMessages.set(id, message);
  if (sentMessages.size > SENT_CACHE_MAX) {
    sentMessages.delete(sentMessages.keys().next().value);
  }
}

const WATCHDOG_INTERVAL_MS = Number(process.env.WATCHDOG_INTERVAL_MS || 45000);
const WATCHDOG_GRACE_MS = 20000;
const FORCE_RECONNECT_COOLDOWN_MS = Number(process.env.RECONNECT_COOLDOWN_MS || 15000);
const MAX_SEND_FAILURES = Number(process.env.MAX_SEND_FAILURES || 5);

/** Error yang membawa kode supaya route/controller bisa membedakan penyebabnya. */
function deviceError(code, message, status = 503) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

/** Error yang pasti level-koneksi (tanpa perlu probe). */
function isHardConnectionError(message) {
  return /timed out|not authenticated|connection closed|connection terminated|stream errored|conflict|device removed|socket closed/i.test(
    String(message || '')
  );
}

/**
 * Probe ringan: pastikan socket benar-benar masih bisa melayani query. Dipakai
 * untuk membedakan `bad-request` per-pesan dari socket yang sudah "deaf".
 */
async function probeUsable(socket, timeoutMs = 6000) {
  try {
    const own = socket?.user?.id;
    if (!own) return false;
    await Promise.race([
      socket.onWhatsApp(own),
      new Promise((_, reject) => setTimeout(() => reject(new Error('probe timeout')), timeoutMs)),
    ]);
    return true;
  } catch {
    return false;
  }
}

/* --------------------------- Mapping LID <-> nomor -------------------------- */

/** Ambil bagian user dari JID: "62812:3@s.whatsapp.net" -> "62812". */
function jidUser(jid) {
  if (!jid) return '';
  return String(jid)
    .split('@')[0]
    .split(':')[0]
    .replace(/[^0-9]/g, '');
}

function isLidJid(jid) {
  return /@(lid|hosted\.lid)$/i.test(String(jid || ''));
}

function isPnJid(jid) {
  return /@(s\.whatsapp\.net|c\.us)$/i.test(String(jid || ''));
}

// Cache di memori (LID user <-> nomor) untuk lookup cepat.
const lidToNumber = new Map();
const numberToLid = new Map();
const LID_CACHE_MAX = 5000;
const pendingMappings = new Map(); // lid -> number (di-batch ke controller)
let mappingFlushTimer = null;

function rememberMapping(lidJid, pnJid) {
  const lid = jidUser(lidJid);
  const number = jidUser(pnJid);
  if (!lid || !number || lid === number) return null;

  lidToNumber.set(lid, number);
  numberToLid.set(number, lid);
  if (lidToNumber.size > LID_CACHE_MAX) {
    lidToNumber.delete(lidToNumber.keys().next().value);
  }
  if (numberToLid.size > LID_CACHE_MAX) {
    numberToLid.delete(numberToLid.keys().next().value);
  }

  // Kumpulkan lalu kirim ke controller sekali per detik (hindari spam saat sync).
  pendingMappings.set(lid, number);
  if (!mappingFlushTimer) {
    mappingFlushTimer = setTimeout(() => {
      mappingFlushTimer = null;
      const mappings = [...pendingMappings.entries()].map(([lidUser, numberUser]) => ({
        lid: lidUser,
        number: numberUser,
      }));
      pendingMappings.clear();
      if (mappings.length) {
        controller.reportLidMapping({ mappings }).catch(() => {});
      }
    }, 1000);
    if (typeof mappingFlushTimer.unref === 'function') mappingFlushTimer.unref();
  }
  return { lid, number };
}

/**
 * Tentukan nomor (PN) + LID dari sebuah pesan masuk.
 *
 * Urutan resolusi saat `remoteJid` berupa `@lid`:
 *   1. `key.remoteJidAlt` — biasanya berisi nomor asli (PN) dari server.
 *   2. Cache memori hasil mapping yang pernah dipelajari.
 *   3. `signalRepository.lidMapping.getPNForLID` (mapping tersimpan di Baileys).
 *   4. Fallback: pakai user LID apa adanya supaya pesan tidak hilang.
 */
async function resolveChatIdentity(socket, message) {
  const key = message?.key || {};
  const remote = key.remoteJid || '';
  const alt = key.remoteJidAlt || '';
  const remoteUser = jidUser(remote);

  if (isLidJid(remote)) {
    const lid = remoteUser;
    let number = isPnJid(alt) ? jidUser(alt) : lidToNumber.get(lid) || '';
    if (number) {
      rememberMapping(remote, `${number}@s.whatsapp.net`);
      return { number, lid };
    }
    try {
      const pn = await socket?.signalRepository?.lidMapping?.getPNForLID?.(remote);
      const pnUser = pn ? jidUser(pn) : '';
      if (pnUser) {
        rememberMapping(remote, pn);
        return { number: pnUser, lid };
      }
    } catch (e) {
      logger.debug({ err: e.message }, 'getPNForLID gagal');
    }
    return { number: lid, lid };
  }

  // remote berupa nomor (PN): pelajari LID-nya kalau key membawa alt LID.
  if (isPnJid(remote)) {
    const lid = isLidJid(alt) ? jidUser(alt) : numberToLid.get(remoteUser) || '';
    if (lid) rememberMapping(`${lid}@lid`, remote);
    return { number: remoteUser, lid: lid || null };
  }

  return { number: remoteUser, lid: null };
}

/**
 * Tentukan identitas pengirim di pesan grup (`key.participant`).
 * Pesan grup dari server sering memakai LID; `participantAlt` biasanya berisi
 * nomor asli (PN) pengirim. Fallback ke cache mapping / getPNForLID.
 */
async function resolveSenderIdentity(socket, message) {
  const key = message?.key || {};
  const participant = key.participant || '';
  const alt = key.participantAlt || '';
  if (!participant) return { senderJid: null, senderNumber: null, senderLid: null };

  if (isLidJid(participant)) {
    const lid = jidUser(participant);
    let number = isPnJid(alt) ? jidUser(alt) : lidToNumber.get(lid) || '';
    if (!number) {
      try {
        const pn = await socket?.signalRepository?.lidMapping?.getPNForLID?.(participant);
        number = pn ? jidUser(pn) : '';
      } catch (e) {
        logger.debug({ err: e.message }, 'getPNForLID pengirim gagal');
      }
    }
    if (number) rememberMapping(participant, `${number}@s.whatsapp.net`);
    return { senderJid: participant, senderNumber: number || null, senderLid: lid || null };
  }

  if (isPnJid(participant)) {
    const number = jidUser(participant);
    const lid = isLidJid(alt) ? jidUser(alt) : numberToLid.get(number) || null;
    if (lid) rememberMapping(`${lid}@lid`, participant);
    return { senderJid: participant, senderNumber: number || null, senderLid: lid || null };
  }

  return { senderJid: participant, senderNumber: null, senderLid: isLidJid(participant) ? jidUser(participant) : null };
}

const EXT_BY_MIME = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/wav': 'wav',
  'application/pdf': 'pdf',
};

function snapshot() {
  if (!session) {
    return {
      deviceId: config.deviceId,
      status: 'disconnected',
      qr: null,
      pairingCode: null,
      number: null,
      updatedAt: null,
    };
  }
  return {
    deviceId: config.deviceId,
    status: session.status,
    qr: session.qr || null,
    pairingCode: session.pairingCode || null,
    number: session.number || null,
    note: session.note || null,
    updatedAt: session.updatedAt || null,
  };
}

function set(patch) {
  const current = session || { deviceId: config.deviceId };
  session = { ...current, ...patch, deviceId: config.deviceId, updatedAt: new Date().toISOString() };
  return session;
}

async function sessionExists() {
  try {
    await fs.access(path.join(config.sessionDir, 'creds.json'));
    return true;
  } catch {
    return false;
  }
}

async function removeSessionFiles() {
  // Windows bisa menolak hapus karena file masih terkunci sesaat setelah socket
  // ditutup; ulangi beberapa kali dan laporkan kalau benar-benar gagal.
  for (let i = 0; i < 5; i += 1) {
    try {
      await fs.rm(config.sessionDir, { recursive: true, force: true });
      if (!(await sessionExists())) return true;
    } catch {
      // coba lagi
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  const stillThere = await sessionExists();
  if (stillThere) {
    logger.error({ dir: config.sessionDir }, 'gagal menghapus file session');
  }
  return !stillThere;
}

/**
 * Tutup socket lalu buka ulang. Dipakai saat koneksi terbukti rusak (send gagal,
 * probe gagal, atau "deaf" setelah init queries timeout tanpa event `close`).
 */
async function forceReconnect(reason) {
  if (stopped) return;
  const now = Date.now();
  if (now - lastForceReconnectAt < FORCE_RECONNECT_COOLDOWN_MS) {
    logger.warn({ reason }, 'force reconnect dilewati (cooldown)');
    return;
  }
  lastForceReconnectAt = now;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const old = session?.socket;
  try {
    old?.end?.(undefined);
  } catch {
    // ignore
  }
  try {
    old?.ws?.close?.();
  } catch {
    // ignore
  }
  session = null;
  logger.warn({ reason }, 'force reconnect');
  try {
    await ensureSocket();
  } catch (e) {
    logger.error({ err: e.message }, 'force reconnect gagal');
    controller.reportEvent('device.error', { error: `reconnect: ${e.message}` });
  }
}

/**
 * Koneksi sudah berkali-kali gagal dipakai. Berhenti reconnect supaya tidak
 * jadi loop, dan tandai perlu pairing ulang. File session TIDAK dihapus —
 * user memutuskan lewat Logout/Pairing.
 */
function giveUpSession(reason) {
  stopped = true;
  stopWatchdog();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempts = 0;
  sendFailures = 0;
  const old = session?.socket;
  try {
    old?.end?.(undefined);
  } catch {
    // ignore
  }
  try {
    old?.ev?.removeAllListeners?.();
  } catch {
    // ignore
  }
  session = null;
  set({ status: 'disconnected', qr: null, pairingCode: null, connectedAt: null, note: 'Perlu pairing ulang.' });
  logger.error({ reason }, 'menyerah reconnect, perlu pairing ulang');
  controller.reportEvent('device.error', { error: `reconnect_give_up: ${reason}` });
}

/**
 * Tutup & lepas socket yang sedang aktif TANPA menyentuh file session.
 * Dipakai saat user minta QR/pairing lagi tapi socket lama macet (mis. stuck
 * di `connecting` tanpa QR) — kalau tidak dibuang, `ensureSocket` hanya
 * mengembalikan socket mati yang sama sehingga QR tak pernah muncul.
 */
function teardownSocket() {
  const old = session?.socket;
  if (old) {
    try {
      old.ev?.removeAllListeners?.();
    } catch {
      // ignore
    }
    try {
      old.end?.(undefined);
    } catch {
      // ignore
    }
  }
  session = null;
}

/**
 * Baileys kadang "deaf": connection.update tidak pernah mengirim `close`
 * (mis. setelah 408 "init queries"), padahal socket sudah tidak bisa dipakai.
 * Watchdog mengirim probe ringan; kalau gagal, paksa reconnect.
 */
function startWatchdog() {
  if (watchdogTimer) return;
  watchdogTimer = setInterval(async () => {
    const s = session;
    if (!s?.socket || s.status !== 'connected') return;
    if (s.connectedAt && Date.now() - new Date(s.connectedAt).getTime() < WATCHDOG_GRACE_MS) return;

    const ws = s.socket.ws;
    if (ws && ws.isOpen === false) {
      await forceReconnect('watchdog:ws-closed');
      return;
    }
    // Probe query sungguhan: kalau socket "deaf" (init queries timeout tanpa event
    // close), query ini akan gagal/Timeout sehingga kita paksa reconnect.
    try {
      const own = s.socket.user?.id;
      if (!own) throw new Error('belum terautentikasi');
      await s.socket.onWhatsApp(own);
    } catch (e) {
      await forceReconnect(`watchdog:${e.message}`);
    }
  }, WATCHDOG_INTERVAL_MS);
  if (typeof watchdogTimer.unref === 'function') watchdogTimer.unref();
}

function stopWatchdog() {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
}

/**
 * Pesan dari HP/WA Web sering dibungkus beberapa lapis: `deviceSentMessage`,
 * `ephemeralMessage` (pesan sementara), `viewOnceMessage`, `editedMessage`,
 * dsb. Buka semua lapisan supaya teks/caption-nya terbaca, bukan tersimpan kosong.
 */
const MESSAGE_WRAPPERS = [
  'deviceSentMessage',
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
  'editedMessage',
  'groupStatusMessage',
  'groupStatusMessageV2',
  'associatedChildMessage',
  'pollCreationOptionImageMessage',
  'audioStickerMessage',
  'botInvokeMessage',
  'groupMentionedMessage',
  'spoilerMessage',
];

function unwrapMessageContent(content) {
  let current = content || {};
  for (let i = 0; i < 10; i += 1) {
    const wrapper = MESSAGE_WRAPPERS.find((key) => current?.[key]?.message);
    if (!wrapper) break;
    current = current[wrapper].message;
  }
  // Masih ada wrapper yang ditangani Baileys sendiri (mis. viewOnce V2 lain).
  try {
    return normalizeMessageContent(current) || current;
  } catch (e) {
    return current;
  }
}

/**
 * Ambil teks + tipe dari node pesan Baileys.
 */
function extractContent(message) {
  const m = unwrapMessageContent(message?.message);
  if (m.imageMessage) {
    return { type: 'image', body: '', caption: m.imageMessage.caption || '', mime: m.imageMessage.mimetype || 'image/jpeg' };
  }
  if (m.videoMessage) {
    return { type: 'video', body: '', caption: m.videoMessage.caption || '', mime: m.videoMessage.mimetype || 'video/mp4' };
  }
  if (m.audioMessage) {
    return { type: 'audio', body: '', caption: '', mime: m.audioMessage.mimetype || 'audio/ogg' };
  }
  if (m.documentMessage) {
    return {
      type: 'document',
      body: '',
      caption: m.documentMessage.caption || '',
      mime: m.documentMessage.mimetype || 'application/octet-stream',
      fileName: m.documentMessage.fileName || null,
    };
  }
  if (m.extendedTextMessage) return { type: 'text', body: m.extendedTextMessage.text || '', caption: '' };
  if (typeof m.conversation === 'string') return { type: 'text', body: m.conversation, caption: '' };
  return { type: 'text', body: '', caption: '' };
}

/**
 * Ambil konteks pesan yang dikutip (reply) dari contextInfo salah satu node
 * pesan Baileys. Mengembalikan snapshot yang cukup untuk disimpan di DB dan
 * ditampilkan di UI, termasuk ketika pesan aslinya tidak ada di riwayat lokal.
 */
function extractQuotedInfo(message, socket) {
  const content = unwrapMessageContent(message?.message) || {};
  let ctx = null;
  for (const value of Object.values(content)) {
    if (!value || typeof value !== 'object') continue;
    const ci = value.contextInfo;
    if (ci && (ci.quotedMessage || ci.stanzaId)) {
      ctx = ci;
      break;
    }
  }
  if (!ctx || (!ctx.stanzaId && !ctx.quotedMessage)) return null;

  let quoted = { type: 'text', body: '', caption: '' };
  if (ctx.quotedMessage) {
    const quotedRaw = unwrapMessageContent(ctx.quotedMessage);
    quoted = extractContent({ message: quotedRaw });
  }
  const senderJid = ctx.participant || null;
  let fromMe = false;
  if (senderJid) {
    const senderUser = jidUser(senderJid);
    const selfUsers = [socket?.user?.id, socket?.user?.lid].map(jidUser).filter(Boolean);
    fromMe = Boolean(senderUser && selfUsers.includes(senderUser));
  }
  return {
    quotedWaMessageId: ctx.stanzaId || null,
    quotedFromMe: fromMe,
    quotedSenderJid: senderJid,
    quotedType: quoted.type || 'text',
    quotedBody: quoted.body || quoted.caption || '',
  };
}

/**
 * Susun ulang WAMessage minimal untuk opsi `quoted` Baileys dari snapshot DB.
 */
function buildQuotedWAMessage(quote, remoteJid) {
  if (!quote?.waMessageId) return null;
  const type = String(quote.type || 'text').toLowerCase();
  const body = quote.body || '';
  let message;
  switch (type) {
    case 'image':
      message = { imageMessage: { caption: body, mimetype: quote.mediaMime || 'image/jpeg' } };
      break;
    case 'video':
      message = { videoMessage: { caption: body, mimetype: quote.mediaMime || 'video/mp4' } };
      break;
    case 'audio':
      message = { audioMessage: { mimetype: quote.mediaMime || 'audio/ogg' } };
      break;
    case 'document':
      message = {
        documentMessage: {
          caption: body,
          fileName: quote.fileName || 'Dokumen',
          mimetype: quote.mediaMime || 'application/octet-stream',
        },
      };
      break;
    default:
      message = { conversation: body };
      break;
  }
  const key = {
    remoteJid,
    fromMe: Boolean(quote.fromMe),
    id: quote.waMessageId,
  };
  if (quote.senderJid) key.participant = quote.senderJid;
  return { key, message };
}

/**
 * Simpan media pesan masuk ke folder media bersama (dibaca controller).
 * Return { mediaPath, mediaMime, mediaSize, fileName } atau null.
 */
async function saveIncomingMedia(message, type, mime) {
  if (!config.mediaRoot || type === 'text') return null;
  try {
    // `downloadMediaMessage` membaca lapisan terluar; bungkus ulang dengan
    // konten yang sudah dibuka supaya media dari HP (deviceSent/ephemeral) ikut terunduh.
    const normalizedMessage = { ...message, message: unwrapMessageContent(message?.message) };
    const buffer = await downloadMediaMessage(normalizedMessage, 'buffer', {}, { logger, reuploadRequest: session?.socket?.updateMediaMessage });
    const dir = path.join(config.mediaRoot, config.deviceId);
    await fs.mkdir(dir, { recursive: true });
    const ext = EXT_BY_MIME[mime] || 'bin';
    const name = `in-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    const dest = path.join(dir, name);
    await fs.writeFile(dest, buffer);
    return {
      mediaPath: dest,
      mediaMime: mime,
      mediaSize: buffer.length,
      fileName: extractContent(message).fileName || name,
    };
  } catch (e) {
    logger.warn({ err: e.message }, 'gagal unduh media masuk');
    return null;
  }
}

async function handleIncoming(message, socket) {
  try {
    if (!message?.key) return;
    // fromMe=true = pesan dikirim dari perangkat lain di akun yang sama
    // (smartphone / WA Web). Tetap dicatat sebagai pesan keluar.
    const fromMe = Boolean(message.key.fromMe);
    const remoteJid = message.key.remoteJid || '';
    if (remoteJid === 'status@broadcast') return;
    if (!remoteJid) return;

    const identity = await resolveChatIdentity(socket, message);
    const number = identity.number;
    const lid = identity.lid;
    const content = extractContent(message);
    const quoted = extractQuotedInfo(message, socket);
    const isGroupChat = /@(g\.us|newsletter)$/i.test(remoteJid);
    const sender = isGroupChat
      ? await resolveSenderIdentity(socket, message)
      : { senderJid: null, senderNumber: null, senderLid: null };
    // Jangan simpan pesan yang tidak punya isi tampil sama sekali (bukan teks,
    // tanpa caption, dan bukan media). Tipe seperti reaction/protocol/poll yang
    // belum didukung jatuh ke sini. Baris kosong hanya membuat bubble kosong.
    if (
      content.type === 'text' &&
      !String(content.body || '').trim() &&
      !String(content.caption || '').trim()
    ) {
      logger.info(
        {
          fromMe,
          stub: message.messageStubType || null,
          keys: Object.keys(unwrapMessageContent(message?.message) || {}),
        },
        'pesan tanpa teks/caption dilewati'
      );
      return;
    }
    const media = await saveIncomingMedia(message, content.type, content.mime);

    await controller.reportIncoming({
      deviceId: config.deviceId,
      waMessageId: message.key.id || null,
      number,
      chatId: remoteJid,
      lid,
      fromMe,
      ...sender,
      senderName: isGroupChat ? message.pushName || null : null,
      pushName: message.pushName || null,
      type: content.type,
      body: content.body,
      caption: content.caption,
      mediaPath: media?.mediaPath || null,
      mediaMime: media?.mediaMime || null,
      mediaSize: media?.mediaSize || null,
      fileName: media?.fileName || null,
      ...(quoted || {}),
      timestamp: message.messageTimestamp
        ? new Date(Number(message.messageTimestamp) * 1000).toISOString()
        : new Date().toISOString(),
    });
  } catch (e) {
    logger.error({ err: e.message }, 'handleIncoming error');
  }
}

function scheduleReconnect(expectedSocket) {
  if (stopped) return;
  if (reconnectTimer) return;
  if (reconnectAttempts >= 5) {
    logger.error('reconnect dihentikan setelah 5 percobaan');
    // Jangan biarkan status nyangkut di `connecting`. Tandai supaya UI bisa
    // menjelaskan, dan user bisa memicu QR/pairing lagi (yang mereset budget).
    set({
      status: 'disconnected',
      qr: null,
      pairingCode: null,
      connectedAt: null,
      note: 'Koneksi ke WhatsApp gagal berulang. Klik Refresh QR / Pairing ulang.',
    });
    controller.reportEvent('device.error', { error: 'reconnect_exhausted' });
    return;
  }
  reconnectAttempts += 1;
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (session?.socket && session.socket !== expectedSocket) return;
    try {
      expectedSocket?.end?.(undefined);
    } catch {
      // ignore
    }
    session = null;
    try {
      await ensureSocket();
    } catch (e) {
      logger.error({ err: e.message }, 'reconnect gagal');
      controller.reportEvent('device.error', { error: e.message });
    }
  }, 1500);
}

async function handleConnectionUpdate(update) {
  if (stopped) return;
  const { connection, lastDisconnect, qr } = update;

  if (qr) {
    // Jangan timpa proses pairing (baik saat meminta kode maupun saat kode tampil).
    if (session?.status === 'pairing') return;
    try {
      const qrDataUrl = await QRCode.toDataURL(qr);
      set({ status: 'waiting_qr', qr: qrDataUrl, pairingCode: null });
    } catch (e) {
      logger.error({ err: e.message }, 'QR encode gagal');
    }
    return;
  }

  if (connection === 'connecting') {
    set({ status: 'connecting', connectedAt: null });
    return;
  }

  if (connection === 'open') {
    reconnectAttempts = 0;
    set({ status: 'connected', qr: null, pairingCode: null, connectedAt: new Date().toISOString() });
    startWatchdog();
    // Resync paksa koleksi kontak hanya jika diminta lewat env. Default mati
    // karena untuk session lama snapshot app-state bisa gagal didekripsi
    // (decryption failed) dan hanya menambah noise log; kontak tetap
    // tersinkron lewat event contacts.upsert/update saat tersedia.
    if (process.env.WA_CONTACT_RESYNC === '1') triggerContactResync(session?.socket);
    seedGroupsFromSocket(session?.socket);
    await controller.reportEvent('connection.open', { number: config.number });
    return;
  }

  if (connection === 'close') {
    const statusCode = lastDisconnect?.error?.output?.statusCode;
    const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
    set({ status: shouldReconnect ? 'connecting' : 'logged_out', qr: null, pairingCode: null, connectedAt: null });
    await controller.reportEvent('connection.close', { statusCode, shouldReconnect });

    if (!shouldReconnect) {
      reconnectAttempts = 0;
      stopWatchdog();
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      await removeSessionFiles();
      session = null;
      return;
    }

    // 515 "restart required" normal terjadi tepat setelah pairing code dipakai.
    scheduleReconnect(session?.socket);
  }
}

const pendingContacts = new Map(); // key -> { lid, number, name, notify }
let contactsFlushTimer = null;

// Koleksi app-state tempat WhatsApp menyimpan perubahan buku kontak HP.
const CONTACT_COLLECTIONS = ['critical_unblock_low'];
const contactResyncedSockets = new WeakSet();

/**
 * Minta Baileys menyinkronkan ulang koleksi kontak dari server. Kalau koleksi
 * ini belum pernah tersinkron (mis. session lama sebelum fitur ini ada),
 * server mengirim snapshot penuh dan Baileys memancarkan `contacts.upsert`
 * dengan nama kontak dari HP.
 */
function triggerContactResync(socket) {
  if (!socket || contactResyncedSockets.has(socket)) return;
  contactResyncedSockets.add(socket);
  if (typeof socket.resyncAppState !== 'function') return;
  const timer = setTimeout(() => {
    try {
      Promise.resolve(socket.resyncAppState(CONTACT_COLLECTIONS, false))
        .then(() =>
          logger.info({ collections: CONTACT_COLLECTIONS }, 'resync kontak (app state) selesai')
        )
        .catch((e) => logger.warn({ err: e.message }, 'resync kontak gagal'));
    } catch (e) {
      logger.warn({ err: e.message }, 'resync kontak gagal dipanggil');
    }
  }, 1500);
  if (typeof timer.unref === 'function') timer.unref();
}

/**
 * Ubah kontak Baileys ({ id, lid?, phoneNumber?, name?, notify?, verifiedName? })
 * menjadi payload untuk controller, lalu kirim per batch.
 *   name   = nama dari buku kontak HP (contacts.upsert / messaging-history)
 *   notify = nama yang dipakai kontak sendiri di WA
 */
function reportContacts(contacts) {
  let added = 0;
  for (const c of contacts || []) {
    if (!c) continue;
    const id = c.id || '';
    let lid = null;
    let number = null;
    if (isLidJid(id)) lid = jidUser(id);
    else if (isPnJid(id)) number = jidUser(id);
    if (c.lid) lid = jidUser(c.lid) || lid;
    if (c.phoneNumber) number = jidUser(c.phoneNumber) || number;
    if (lid && number && lid === number) number = null;
    if (!lid && !number) continue;
    const name = c.name || null;
    const notify = c.notify || c.verifiedName || null;
    if (lid && number) rememberMapping(`${lid}@lid`, `${number}@s.whatsapp.net`);
    if (!name && !notify) continue;
    pendingContacts.set(`${lid || ''}|${number || ''}`, { lid, number, name, notify });
    added += 1;
  }
  if (!added || contactsFlushTimer) return;
  contactsFlushTimer = setTimeout(() => {
    contactsFlushTimer = null;
    const items = [...pendingContacts.values()];
    pendingContacts.clear();
    (async () => {
      for (let i = 0; i < items.length; i += 200) {
        await controller.reportContacts({ contacts: items.slice(i, i + 200) }).catch(() => {});
      }
    })();
  }, 1000);
  if (typeof contactsFlushTimer.unref === 'function') contactsFlushTimer.unref();
}

const pendingGroups = new Map(); // group_id -> { id, subject }
let groupsFlushTimer = null;

/**
 * Kumpulkan nama/subjek grup dari notifikasi Meta/Baileys
 * (groups.upsert/update, chats.upsert/update, messaging-history.set) lalu
 * laporkan ke controller per batch.
 */
function reportGroups(groups) {
  let changed = 0;
  for (const g of groups || []) {
    if (!g) continue;
    const rawId = g.id || g.jid || g.groupId;
    if (!rawId) continue;
    const id = String(rawId).trim().toLowerCase();
    if (!id.endsWith('@g.us') && !id.endsWith('@newsletter')) continue;
    const subject = String(g.subject ?? g.name ?? g.title ?? '').trim().slice(0, 200);
    if (!subject) continue;
    pendingGroups.set(id, { id, subject });
    changed += 1;
  }
  if (!changed || groupsFlushTimer) return;
  groupsFlushTimer = setTimeout(() => {
    groupsFlushTimer = null;
    const items = [...pendingGroups.values()];
    pendingGroups.clear();
    (async () => {
      for (let i = 0; i < items.length; i += 200) {
        await controller.reportGroups({ groups: items.slice(i, i + 200) }).catch(() => {});
      }
    })();
  }, 1000);
  if (typeof groupsFlushTimer.unref === 'function') groupsFlushTimer.unref();
}

const groupSeedSockets = new WeakSet();

/**
 * Ambil daftar grup yang diikuti sekali saat koneksi terbuka supaya nama grup
 * yang sudah ada langsung terisi walau belum ada notifikasi perubahan grup.
 */
function seedGroupsFromSocket(socket) {
  if (!socket || groupSeedSockets.has(socket)) return;
  groupSeedSockets.add(socket);
  if (typeof socket.groupFetchAllParticipating !== 'function') return;
  const timer = setTimeout(() => {
    Promise.resolve(socket.groupFetchAllParticipating())
      .then((groups) => {
        const list = Object.values(groups || {}).map((g) => ({
          id: g.id,
          subject: g.subject,
        }));
        if (list.length) reportGroups(list);
      })
      .catch((e) => logger.debug({ err: e.message }, 'gagal ambil daftar grup'));
  }, 2000);
  if (typeof timer.unref === 'function') timer.unref();
}

let lidSeedStarted = false;

/**
 * Kirim mapping LID <-> nomor yang sudah tersimpan Baileys di folder session
 * (`lid-mapping-<lid>_reverse.json` berisi nomor) ke controller sekali saat
 * proses device mulai. Ini mengisi tabel `lid_map` tanpa menunggu sinkronisasi
 * atau pesan baru.
 */
async function seedLidMappingsFromSession() {
  if (lidSeedStarted) return;
  lidSeedStarted = true;
  try {
    const entries = await fs.readdir(config.sessionDir);
    const mappings = [];
    for (const name of entries) {
      const match = /^lid-mapping-(\d+)_reverse\.json$/.exec(name);
      if (!match) continue;
      try {
        const raw = JSON.parse(await fs.readFile(path.join(config.sessionDir, name), 'utf8'));
        const number = jidUser(raw);
        const lid = match[1];
        if (!number || !lid || number === lid) continue;
        lidToNumber.set(lid, number);
        numberToLid.set(number, lid);
        mappings.push({ lid, number });
      } catch (e) {
        logger.debug({ file: name, err: e.message }, 'skip file mapping LID rusak');
      }
    }
    for (let i = 0; i < mappings.length; i += 200) {
      await controller
        .reportLidMapping({ mappings: mappings.slice(i, i + 200) })
        .catch(() => {});
    }
    if (mappings.length) {
      logger.info({ count: mappings.length }, 'mapping LID dari session dikirim ke controller');
    }
  } catch (e) {
    logger.debug({ err: e.message }, 'gagal membaca mapping LID dari session');
  }
}

async function ensureSocket() {
  if (session?.socket) return session;

  await fs.mkdir(config.sessionDir, { recursive: true });
  seedLidMappingsFromSession().catch(() => {});
  const { state, saveCreds } = await useMultiFileAuthState(config.sessionDir);
  // Versi WA Web terbaru dari server; kalau gagal (offline), biarkan undefined
  // supaya Baileys memakai versi default bawaannya.
  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch (e) {
    logger.warn({ err: e.message }, 'gagal ambil versi Baileys, pakai default');
  }

  const socket = makeWASocket({
    version,
    auth: state,
    logger,
    syncFullHistory: false,
    // Browser modern supaya handshake diterima WhatsApp Web versi terbaru.
    browser: Browsers.ubuntu('Chrome'),
    // Timeout lebih longgar supaya query tidak gampang "Timed Out" (408) di
    // jaringan lambat, dan pesan error lebih jelas saat memang putus.
    defaultQueryTimeoutMs: Number(process.env.WA_QUERY_TIMEOUT_MS || 60000),
    connectTimeoutMs: Number(process.env.WA_CONNECT_TIMEOUT_MS || 60000),
    keepAliveIntervalMs: Number(process.env.WA_KEEPALIVE_MS || 30000),
    // Status/Story (`status@broadcast`) tidak dipakai di dashboard. Kunci
    // pengirim status (sender key) sering tidak tersedia sehingga Baileys
    // mencatat error "no sender key record" berulang. `shouldIgnoreJid`
    // membuat node dari JID ini di-ACK lalu dibuang SEBELUM didekripsi.
    // Hanya status@broadcast; @newsletter tetap diproses karena dipakai untuk
    // sinkron nama/chat channel di dashboard.
    shouldIgnoreJid: (jid) => jid === 'status@broadcast',
    // Baileys 7 memakai getMessage untuk retry/decrypt pesan. Tanpa ini, pesan
    // retry (termasuk yang masuk) gagal didekripsi ("error in handling message").
    getMessage: async (key) => sentMessages.get(key.id) || undefined,
  });

  let markReady;
  const ready = new Promise((resolve) => {
    markReady = resolve;
  });

  socket.ev.on('connection.update', (update) => {
    // Abaikan event dari socket lama yang sudah digantikan / sudah dibuang.
    if (session?.socket !== socket) return;
    if (update.qr || update.connection === 'open') markReady();
    handleConnectionUpdate(update).catch((e) => logger.error({ err: e.message }, 'connection.update error'));
  });

  socket.ev.on('creds.update', () => {
    // Jangan tulis ulang kredensial dari socket lama (mis. sesudah logout),
    // karena itu akan menghidupkan kembali session yang sedang dibuang.
    if (stopped || session?.socket !== socket) return;
    saveCreds().catch((e) => logger.error({ err: e.message }, 'creds.update error'));
  });

  socket.ev.on('messages.upsert', ({ messages, type }) => {
    if (session?.socket !== socket) return;
    // `notify` = pesan real-time (termasuk fromMe dari HP/WA Web);
    // `append` = pesan yang masuk saat offline/sinkronisasi terbaru.
    if (type !== 'notify' && type !== 'append') return;
    for (const msg of messages || []) handleIncoming(msg, socket);
  });

  // Mapping LID <-> nomor yang dipelajari Baileys dari sinkronisasi server.
  socket.ev.on('lid-mapping.update', (mapping) => {
    if (session?.socket !== socket) return;
    rememberMapping(mapping?.lid, mapping?.pn);
  });

  // Kontak dari HP / sinkronisasi server -> simpan nama + mapping ke controller.
  socket.ev.on('contacts.upsert', (contacts) => {
    if (session?.socket !== socket) return;
    reportContacts(contacts);
  });
  socket.ev.on('contacts.update', (contacts) => {
    if (session?.socket !== socket) return;
    reportContacts(contacts);
  });
  socket.ev.on('messaging-history.set', (data) => {
    if (session?.socket !== socket) return;
    if (data?.contacts?.length) reportContacts(data.contacts);
    if (data?.chats?.length) reportGroups(data.chats);
  });

  // Nama/subjek grup dari notifikasi Meta (buat grup, ganti nama, dll).
  socket.ev.on('groups.upsert', (groups) => {
    if (session?.socket !== socket) return;
    reportGroups(groups);
  });
  socket.ev.on('groups.update', (groups) => {
    if (session?.socket !== socket) return;
    reportGroups(groups);
  });
  socket.ev.on('chats.upsert', (chats) => {
    if (session?.socket !== socket) return;
    reportGroups(chats);
  });
  socket.ev.on('chats.update', (chats) => {
    if (session?.socket !== socket) return;
    reportGroups(chats);
  });

  socket.ev.on('messages.update', (updates) => {
    if (session?.socket !== socket) return;
    for (const u of updates || []) {
      const status = u.update?.status;
      if (status === undefined || status === null) continue;
      controller.reportStatus({
        deviceId: config.deviceId,
        waMessageId: u.key?.id || null,
        status,
      });
    }
  });

  session = {
    deviceId: config.deviceId,
    socket,
    ready,
    status: 'connecting',
    qr: null,
    pairingCode: null,
    number: null,
    updatedAt: new Date().toISOString(),
  };
  return session;
}

function waitForReady(target, timeoutMs = 20000) {
  if (!target?.ready) return Promise.resolve();
  return Promise.race([
    target.ready,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Timeout menunggu koneksi ke WhatsApp.')), timeoutMs)
    ),
  ]);
}

async function requestQr() {
  // Aksi user eksplisit: reset semua penghitung supaya device yang tadinya
  // menyerah reconnect bisa mencoba lagi dari nol.
  stopped = false;
  reconnectAttempts = 0;
  sendFailures = 0;
  lastForceReconnectAt = 0;

  const current = snapshot();
  if (current.status === 'connected') {
    return { wa: current, note: 'Device sudah connected, QR tidak dibutuhkan.' };
  }
  // Buang socket yang macet (connecting tanpa QR, atau sisa mode pairing)
  // supaya dibuat socket baru yang bersih.
  if (session?.socket && current.status !== 'waiting_qr') {
    teardownSocket();
  }

  const s = await ensureSocket();
  try {
    await waitForReady(s, 15000);
  } catch {
    // biarkan; frontend polling status
  }
  const state = snapshot();
  return { wa: state, note: state.qr ? 'QR siap dipindai.' : 'Menunggu QR dari Baileys.' };
}

async function requestPairingCode(rawNumber) {
  stopped = false;
  reconnectAttempts = 0;
  sendFailures = 0;
  lastForceReconnectAt = 0;

  const current = snapshot();
  if (current.status === 'connected') {
    return { wa: current, note: 'Device sudah connected, pairing code tidak dibutuhkan.' };
  }

  // Normalisasi nomor: hanya digit (buang +, spasi, tanda hubung, dll).
  const number = String(rawNumber || '').replace(/[^0-9]/g, '');
  if (number.length < 8 || number.length > 15) {
    throw deviceError(
      'INVALID_NUMBER',
      'Nomor WA tidak valid. Gunakan format internasional tanpa +, contoh 6281234567890.'
    );
  }

  // Selalu pakai socket BARU untuk pairing. Socket QR yang sudah terlanjur
  // terbuka/kedaluwarsa (atau macet di init queries) sering membuat
  // companion_hello timeout sehingga kode tidak pernah muncul.
  teardownSocket();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  // Tandai `pairing` lebih awal supaya event QR dari socket baru tidak menimpa
  // status/kode yang sedang diminta.
  set({ status: 'pairing', pairingCode: null, qr: null, number, note: 'Meminta pairing code...' });

  let s;
  try {
    s = await ensureSocket();
    // Tunggu socket benar-benar siap (QR pertama / open) sebelum mengirim
    // companion_hello; kalau dipanggil saat ws belum tersambung, Baileys
    // langsung melempar "Connection Closed".
    await waitForReady(s, 20000);
    const code = await s.socket.requestPairingCode(number);
    set({ status: 'pairing', pairingCode: code, qr: null, number, note: null });
    controller.reportEvent('pairing.code', { number }).catch(() => {});
    return { wa: snapshot(), note: 'Pairing code dibuat oleh Baileys.' };
  } catch (e) {
    // Hapus state pairing yang gagal supaya QR/pairing berikutnya mulai bersih.
    set({ status: 'connecting', pairingCode: null, qr: null, note: null });
    logger.warn({ err: e.message }, 'requestPairingCode gagal');
    throw new Error(e.message || 'Gagal meminta pairing code dari Baileys.');
  }
}

async function logout() {
  // Hentikan semua auto-reconnect SEBELUM menutup socket. Kalau tidak, event
  // `close` dari socket lama akan memicu scheduleReconnect dan menghidupkan lagi
  // session (kredensial lama) yang justru sedang kita buang. `stopped` baru
  // direset ke false saat user minta QR / pairing code.
  stopped = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  stopWatchdog();
  reconnectAttempts = 0;
  sendFailures = 0;
  lastForceReconnectAt = 0;
  const old = session?.socket;
  if (old) {
    try {
      await old.logout();
    } catch {
      // ignore
    }
    try {
      old.end(undefined);
    } catch {
      // ignore
    }
    // Lepas semua listener socket lama supaya tidak ada event susulan yang
    // menghidupkan kembali session yang sedang dibuang.
    try {
      old.ev?.removeAllListeners?.();
    } catch {
      // ignore
    }
  }
  session = null;
  await removeSessionFiles();
  return { wa: snapshot(), note: 'Session diputus dan file session dihapus.' };
}

/** Pastikan socket benar-benar siap dipakai (bukan sekadar status connected). */
function assertUsable() {
  const s = session;
  if (!s?.socket || s.status !== 'connected') {
    throw deviceError('DEVICE_NOT_CONNECTED', 'Device WhatsApp belum connected.');
  }
  const ws = s.socket.ws;
  if (ws && ws.isOpen === false) {
    throw deviceError('DEVICE_NOT_CONNECTED', 'Koneksi WhatsApp terputus. Menunggu reconnect.');
  }
  if (!s.socket.user?.id) {
    throw deviceError('DEVICE_NOT_CONNECTED', 'Session WhatsApp belum terautentikasi. Pairing ulang.');
  }
}

async function resolveOutboundTarget(socket, target) {
  let jid = target;
  const user = jidUser(jid);

  // Target @lid: utamakan kirim ke PN kalau mapping LID->PN tersedia/dikenal.
  // Kalau tidak ada, tetap kirim langsung ke JID @lid (didukung Baileys 7).
  if (isLidJid(jid)) {
    let pn = lidToNumber.get(user) || '';
    if (!pn) {
      try {
        const resolved = await socket?.signalRepository?.lidMapping?.getPNForLID?.(jid);
        pn = resolved ? jidUser(resolved) : '';
        if (pn) rememberMapping(jid, `${pn}@s.whatsapp.net`);
      } catch (e) {
        logger.debug({ err: e.message, lid: user }, 'getPNForLID gagal saat kirim');
      }
    }
    return pn ? `${pn}@s.whatsapp.net` : jid;
  }

  // Kompatibilitas data lama: angka LID yang tersimpan di kolom number dan
  // dikirim tanpa suffix @lid. Kalau dikenal sebagai LID, pakai nomor PN-nya.
  if (isPnJid(jid)) {
    const pn = lidToNumber.get(user);
    if (pn) return `${pn}@s.whatsapp.net`;
  }

  return jid;
}

async function sendMessage(payload) {
  assertUsable();
  const s = session;

  const rawTarget = payload.chatId || payload.jid || payload.to || payload.number;
  const parsedJid = normalizeChatId(rawTarget);
  if (!parsedJid) {
    throw deviceError('INVALID_NUMBER', 'Nomor atau chatId tujuan tidak valid.', 400);
  }
  const jid = await resolveOutboundTarget(s.socket, parsedJid);
  const number = jidUser(jid);
  const type = String(payload.type || 'text').toLowerCase();
  const content = {};

  let buffer = null;
  if (type !== 'text') {
    if (payload.mediaBase64) {
      buffer = Buffer.from(payload.mediaBase64, 'base64');
    } else if (payload.mediaPath) {
      try {
        buffer = await fs.readFile(payload.mediaPath);
      } catch (e) {
        throw deviceError(
          'MEDIA_NOT_FOUND',
          `File media tidak bisa dibaca di proses device: ${path.basename(payload.mediaPath)} (${e.code || e.message}).`,
          422
        );
      }
    }
    if (!buffer || buffer.length === 0) {
      throw deviceError('MEDIA_REQUIRED', 'File media kosong atau belum tersedia untuk dikirim.', 422);
    }
  }

  switch (type) {
    case 'image':
      content.image = buffer;
      content.caption = payload.caption || '';
      if (payload.mediaMime) content.mimetype = payload.mediaMime;
      break;
    case 'video':
      content.video = buffer;
      content.caption = payload.caption || '';
      if (payload.mediaMime) content.mimetype = payload.mediaMime;
      break;
    case 'audio':
      content.audio = buffer;
      content.mimetype = payload.mediaMime || 'audio/ogg';
      if (payload.mediaMime === 'audio/ogg' || !payload.mediaMime) content.ptt = false;
      break;
    case 'document':
    case 'file':
      content.document = buffer;
      content.mimetype = payload.mediaMime || 'application/octet-stream';
      content.fileName = payload.fileName || path.basename(payload.mediaPath || 'file');
      if (payload.caption) content.caption = payload.caption;
      break;
    case 'text':
    default:
      // Penting: JANGAN isi content.text untuk media. Baileys memprioritaskan
      // `text` di atas image/video/audio/document sehingga media tidak terkirim.
      content.text = payload.body || payload.caption || '';
      break;
  }

  // Cek nomor terdaftar di WhatsApp hanya untuk chat pribadi (PN). Grup, LID,
  // dan newsletter punya JID sendiri yang tidak bisa dicek dengan onWhatsApp.
  if (isPnJid(jid)) {
    let check;
    try {
      check = await Promise.race([
        s.socket.onWhatsApp(jid),
        new Promise((_, reject) => setTimeout(() => reject(new Error('preflight timeout')), 8000)),
      ]);
    } catch (e) {
      // Gagal cek nomor (timeout/jaringan): jangan blokir pengiriman.
      check = null;
    }
    // Baileys 7 mengembalikan array yang hanya berisi kontak yang terdaftar.
    // Nomor tidak terdaftar -> array kosong (bukan [{ exists: false }]).
    if (Array.isArray(check)) {
      const onWa = check[0];
      if (!onWa || onWa.exists === false) {
        throw deviceError('NUMBER_NOT_ON_WHATSAPP', `Nomor ${number} tidak terdaftar di WhatsApp.`, 422);
      }
    }
  }

  try {
    const quoted = buildQuotedWAMessage(payload.quote, jid);
    const result = quoted
      ? await s.socket.sendMessage(jid, content, { quoted })
      : await s.socket.sendMessage(jid, content);
    sendFailures = 0;
    const waMessageId = result?.key?.id || null;
    cacheSentMessage(waMessageId, result?.message || content);
    return { waMessageId };
  } catch (e) {
    const message = String(e.message || '');
    // Log detail error dari server WhatsApp supaya akar masalah (kode + node)
    // bisa dilihat tanpa menebak-nebak.
    logger.error(
      {
        to: jid,
        type: payload.type || 'text',
        code: e.code,
        data: e.data,
        statusCode: e.output?.statusCode,
        payload: e.output?.payload,
        isBoom: e.isBoom,
      },
      `send gagal: ${message}`
    );
    // Error level-koneksi yang pasti (socket putus/deaf) langsung reconnect.
    let connectionBroken = isHardConnectionError(message);

    // `bad-request` bisa berarti pesan ditolak (per-pesan), bukan koneksi rusak.
    // Probe ringan dulu supaya satu penolakan pesan tidak membuang session yang
    // sebenarnya sehat (penyebab "sudah pairing ulang, masih error").
    if (!connectionBroken && /bad-request/i.test(message)) {
      connectionBroken = !(await probeUsable(s.socket));
    }

    if (connectionBroken) {
      // Koneksi rusak -> paksa reconnect dan minta controller retry (jangan fail).
      sendFailures += 1;
      if (sendFailures >= MAX_SEND_FAILURES) {
        giveUpSession(`send gagal ${sendFailures}x: ${message}`);
      } else {
        forceReconnect(`send:${message}`).catch(() => {});
      }
      throw deviceError(
        'DEVICE_NOT_CONNECTED',
        `Gagal kirim: koneksi WhatsApp bermasalah (${message}). Sedang reconnect, coba lagi.`
      );
    }
    // Pesan ditolak server WhatsApp (mis. nomor tidak valid / konten ditolak).
    throw deviceError('MESSAGE_REJECTED', `Pesan ditolak WhatsApp: ${message}`, 422);
  }
}

/** Reconnect otomatis saat proses device boot dan session lama masih ada. */
async function restoreIfSessionExists() {
  stopped = false;
  if (await sessionExists()) {
    logger.info('session lama ditemukan, reconnect...');
    await ensureSocket();
    return true;
  }
  return false;
}

module.exports = {
  snapshot,
  set,
  ensureSocket,
  forceReconnect,
  requestQr,
  requestPairingCode,
  logout,
  sendMessage,
  restoreIfSessionExists,
  removeSessionFiles,
};
