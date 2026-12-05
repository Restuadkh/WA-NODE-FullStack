const { Message, Chat } = require("../models");
const logger = require("./logger");
const { emitToDevice } = require("./realtime");
const { notify } = require("./webhook");
const mediaStore = require("./mediaStore");
const cache = require("./cache");
const config = require("../../config/config");
const { parseContent, parseMedia, waTimestamp, findOrCreateChat, storeMessage } = require("./messageService");
const { getWhatsappJid, getWhatsappLid, getWhatsappName, storeNumberName, getRegisteredName, resolveWebhookIdentity } = require("./numberService");
const { normalizePhoneDigits } = require("../whatsapp/jid");
const incomingDebug = require("./incomingDebug");

const IGNORED_JID = (jid) =>
  !jid || jid === "status@broadcast" || jid.endsWith("@broadcast") || jid.endsWith("@newsletter");

// Unduh media dari WhatsApp lalu simpan ke disk. Kegagalan unduh tidak menggagalkan pesan:
// riwayat tetap tersimpan dengan label teks (mis. "[Gambar]") agar agent tahu ada media.
async function saveIncomingMedia(device, instance, msg, media) {
  if (!media) return null;
  if (media.fileLength && media.fileLength > config.media.maxIncomingBytes) {
    logger.warn(
      { device: device.id, size: media.fileLength, limit: config.media.maxIncomingBytes },
      "Media masuk melebihi batas, tidak diunduh",
    );
    return null;
  }

  try {
    const buffer = await instance.downloadMedia(msg);
    if (!buffer?.length) return null;
    const saved = await mediaStore.save({
      deviceId: device.id,
      messageId: msg.key?.id,
      buffer,
      mimetype: media.mimetype,
      filename: media.filename,
      type: media.kind,
    });
    return {
      ...saved,
      width: media.width,
      height: media.height,
      seconds: media.seconds,
      ptt: media.ptt,
      caption: media.caption,
    };
  } catch (err) {
    logger.warn({ err: err.message, device: device.id, type: media.kind }, "Gagal mengunduh media masuk");
    return null;
  }
}

// Reply/quote pada pesan masuk: contextInfo bisa berada di komponen pesan mana pun
// (extendedTextMessage, imageMessage, dst). Dipakai untuk menampilkan kotak kutipan di Inbox.
function extractIncomingReply(msg, device) {
  const parts = Object.values(msg.message || {}).filter(
    (p) => p && typeof p === "object" && !Array.isArray(p) && p.contextInfo,
  );
  const ctx = parts[0]?.contextInfo;
  if (!ctx?.stanzaId) return null;
  const qm = ctx.quotedMessage || {};
  const inner = Object.values(qm).find((v) => v && typeof v === "object") || {};
  const body =
    qm.conversation ||
    inner.text ||
    inner.caption ||
    (qm.imageMessage ? "[Gambar]" : qm.videoMessage ? "[Video]" : qm.audioMessage ? "[Audio]" : qm.stickerMessage ? "[Stiker]" : qm.documentMessage ? "[Dokumen]" : "");
  // participant = pengirim pesan yang dikutip. fromMe jika itu nomor device sendiri.
  const selfDigits = normalizePhoneDigits(device?.phone_number);
  const participantDigits = ctx.participant ? normalizePhoneDigits(ctx.participant) : "";
  return {
    waId: ctx.stanzaId,
    body: body || "",
    fromMe: !!selfDigits && participantDigits === selfDigits,
  };
}

// Pesan masuk dari WhatsApp (termasuk yang Anda kirim dari ponsel) -> DB -> dashboard
async function handleIncoming(device, instance, msg, { fromHistory = false } = {}) {
  const debugId = incomingDebug.msgId(msg);
  incomingDebug.trace("E:handle-start", debugId, {
    device: device?.id,
    from_history: fromHistory,
    from_me: !!msg?.key?.fromMe,
  });
  const jid = msg?.key?.remoteJid;
  if (IGNORED_JID(jid) || !msg.message) {
    incomingDebug.trace("E:skip", debugId, {
      device: device?.id,
      reason: IGNORED_JID(jid) ? "ignored_jid" : "empty_message",
      jid,
    });
    return;
  }

  // Edit pesan: WhatsApp mengirim protocolMessage berisi editedMessage + key pesan
  // lama. Simpan teks lama ke edited_from (sekali, saat edit pertama), perbarui body,
  // lalu catat edited_at agar UI bisa menampilkan penanda "diedit".
  const protoEdit = msg.message.protocolMessage;
  if (protoEdit?.editedMessage) {
    const editId = protoEdit.key?.id;
    const inner = protoEdit.editedMessage?.message || protoEdit.editedMessage || {};
    const parsedEdit = parseContent(inner);
    if (editId && parsedEdit?.body) {
      const editChat = await findOrCreateChat(device, jid);
      const row = await Message.findOne({ where: { chat_id: editChat.id, wa_message_id: editId } });
      if (row && row.body !== parsedEdit.body) {
        const patch = { body: parsedEdit.body, edited_at: new Date() };
        if (row.edited_from == null) patch.edited_from = row.body;
        if (row.media_caption) patch.media_caption = parsedEdit.body;
        await row.update(patch);
        cache.invalidateMatching((k) => k.startsWith("messages:") && k.includes(editChat.id));
        emitToDevice(device.id, "message:update", {
          chat_id: editChat.id,
          message_id: row.id,
          status: row.status,
          edited: { edited_at: patch.edited_at, edited_from: row.edited_from ?? patch.edited_from },
        });
      }
    }
    return; // protocol message tidak disimpan sebagai pesan biasa
  }

  const parsed = parseContent(msg.message);
  if (!parsed) {
    incomingDebug.trace("E:skip", debugId, { device: device?.id, reason: "unsupported_content" });
    return;
  }

  // Pemetaan nomor <-> LID + nama kontak. Kegagalan di sini tidak boleh menghentikan penyimpanan pesan.
  // pushName hanya dipakai untuk menambah kontak baru, tidak menimpa kontak yang sudah terdaftar.
  let contactJid = null;
  let contactLid = null;
  try {
    const key = msg.message?.key ?? msg.key;
    contactJid = getWhatsappJid(key);
    contactLid = getWhatsappLid(key);
    const nameContact = getWhatsappName(msg);
    await storeNumberName(contactJid, contactLid, nameContact, device);
    // Sumber nama notify tambahan dari history sync/contact sync juga akan mengisi tabel numbers.
  } catch (err) {
    logger.warn({ err: err.message, device: device.id }, "Gagal menyimpan nama kontak");
  }

  const fromMe = !!msg.key.fromMe;
  const isGroup = jid.endsWith("@g.us");


  const chat = await findOrCreateChat(device, jid);

  // Nama chat hanya bersumber dari kontak terdaftar (tabel ContactName).
  // Pesan masuk tidak menimpa contact_name yang sudah ada; hanya mengisi bila belum ada.
  if (isGroup) {
    if (!chat.contact_name) {
      const groupName = await instance.groupName(jid);
      if (groupName) await chat.update({ contact_name: groupName });
    }
  } else if (!chat.contact_name) {
    const registeredName = await getRegisteredName(device.id, chat.wa_jid, jid, contactJid, contactLid);
    if (registeredName) await chat.update({ contact_name: registeredName });
  }

  const media = await saveIncomingMedia(device, instance, msg, parseMedia(msg.message));

  const { created } = await storeMessage({
    device,
    chat,
    direction: fromMe ? "outgoing" : "incoming",
    type: parsed.type,
    body: parsed.body,
    media,
    waMessageId: msg.key.id,
    senderJid: isGroup ? msg.key.participant || null : null,
    isHistory: fromHistory,
    status: fromMe ? "sent" : "delivered",
    at: waTimestamp(msg.messageTimestamp),
    replyTo: fromMe ? null : extractIncomingReply(msg, device),
  });
  if (!created) {
    incomingDebug.trace("E:dedupe", debugId, { device: device?.id, chat: chat.id });
    return;
  }
  incomingDebug.trace("E:stored", debugId, {
    device: device?.id,
    chat: chat.id,
    type: parsed.type,
    from_history: fromHistory,
  });

  // Pesan yang datang saat device sempat offline dikirim Baileys dengan type "append"
  // dan sampai ke sini sebagai fromHistory. Pesan tetap disimpan sebagai is_history,
  // tetapi webhook HANYA dilewati bila forwardHistory dimatikan. Secara default pesan
  // offline tetap diteruskan ke webhook (data.is_history=true) supaya gateway tidak
  // kehilangan pesan — lihat WEBHOOK_FORWARD_HISTORY.
  if (fromHistory && !config.webhook.forwardHistory) return;

  // Identitas webhook: kirim nomor WhatsApp bila diketahui, `@lid` hanya sebagai fallback.
  const identity = await resolveWebhookIdentity(device, { jid, contactJid, contactLid });

  notify("messages", device, {
    id: msg.key.id,
    jid: identity.jid,
    phone_number: identity.phone_number,
    lid: identity.lid,
    from_me: fromMe,
    is_history: fromHistory,
    push_name: msg.pushName || null,
    type: parsed.type,
    body: parsed.body,
    media_url: media?.url || null,
    media_mimetype: media?.mimetype || null,
    media_filename: media?.filename || null,
    media_ptt: !!media?.ptt,
    timestamp: Number(msg.messageTimestamp) || null,
  });
  console.debug({ id: msg.key.id, jid, from_me: fromMe }, "Pesan masuk diproses");
}

// Status pesan keluar: sent -> delivered -> read
const STATUS_BY_CODE = { 0: "failed", 1: "pending", 2: "sent", 3: "delivered", 4: "read", 5: "read" };
const RANK = { failed: 0, pending: 1, sent: 2, delivered: 3, read: 4 };

async function handleStatusUpdates(device, updates) {
  for (const { key, update } of updates) {
    const status = STATUS_BY_CODE[update?.status];
    if (!status || !key?.fromMe || !key.id) continue;

    const message = await Message.findOne({
      where: { wa_message_id: key.id, direction: "outgoing" },
      include: [{ model: Chat, where: { device_id: device.id }, attributes: ["id", "wa_jid"] }],
    });
    if (!message || RANK[status] <= RANK[message.status]) continue;

    const previousStatus = message.status;
    await message.update({ status });
    cache.invalidateMatching((k) => k.startsWith("messages:") && k.includes(message.chat_id));
    emitToDevice(device.id, "message:update", {
      chat_id: message.chat_id,
      message_id: message.id,
      status,
    });

    // Status pesan juga dikirim ke webhook agar aplikasi lain bisa melacak
    // terkirim/dibaca tanpa polling. Hanya transisi naik (tidak ada duplikat).
    // Identitas: nomor WhatsApp bila diketahui, `@lid` hanya sebagai fallback.
    const identity = await resolveWebhookIdentity(device, {
      jid: message.Chat?.wa_jid || key.remoteJid || null,
      contactJid: getWhatsappJid(key),
      contactLid: getWhatsappLid(key),
    });
    notify("message.update", device, {
      id: key.id,
      jid: identity.jid,
      phone_number: identity.phone_number,
      lid: identity.lid,
      from_me: true,
      status,
      previous_status: previousStatus,
      message_id: message.id,
      chat_id: message.chat_id,
      type: message.type,
      body: message.body,
      media_url: message.media_url || null,
      media_mimetype: message.media_mimetype || null,
      media_filename: message.media_filename || null,
      media_ptt: !!message.media_ptt,
      timestamp: Math.floor(new Date(message.createdAt).getTime() / 1000) || null,
    });
  }
}

const safe = (fn) =>
  (...args) =>
    fn(...args).catch((err) => {
      // Debug E: error di handler (mis. pool DB habis saat burst) TIDAK di-retry,
      // sehingga pesan ini hilang permanen. msg_id dicetak agar bisa dicocokkan.
      incomingDebug.traceError("E:handle-error", incomingDebug.msgId(args[2]), err, {
        device: args[0]?.id,
      });
      logger.error({ err }, "Gagal memproses event WhatsApp");
    });

module.exports = {
  handleIncoming: safe(handleIncoming),
  handleStatusUpdates: safe(handleStatusUpdates),
};
