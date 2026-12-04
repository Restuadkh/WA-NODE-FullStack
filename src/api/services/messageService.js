const { Op } = require("sequelize");
const { Chat, Message, User } = require("../models");
const { emitToDevice } = require("./realtime");
const logger = require("./logger");
const mediaStore = require("./mediaStore");
const cache = require("./cache");
const { toJid, isPhoneNumber } = require("../whatsapp/jid");

const httpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

const waTimestamp = (ts) => {
  const n = Number(ts);
  return n > 0 ? new Date(n * 1000) : new Date();
};

const PREVIEW = {
  image: "[Gambar]",
  video: "[Video]",
  audio: "[Audio]",
  document: "[Dokumen]",
  sticker: "[Stiker]",
};

const MEDIA_LABEL = (type, content) => {
  if (type === "document" && content?.fileName) return `[Dokumen] ${content.fileName}`;
  if (type === "audio" && content?.ptt) return "[Pesan suara]";
  return PREVIEW[type];
};

function parseContactBody(content) {
  const cards = [];
  if (content.contactMessage) cards.push(content.contactMessage);
  if (Array.isArray(content.contactsArrayMessage?.contacts)) cards.push(...content.contactsArrayMessage.contacts);
  const entries = [];
  for (const c of cards) {
    const vcard = String(c?.vcard || "");
    const fn = vcard.match(/^FN[^:]*:(.+)$/im)?.[1]?.replace(/\\,/g, ",").replace(/\\;/g, ";").trim() || c?.displayName || "";
    const waid = vcard.match(/waid=(\d+)/i)?.[1] || "";
    const tel = vcard.match(/TEL[^:]*:([+\d][\d\s\-().]+)/i)?.[1] || "";
    const digits = String(waid || tel || "").replace(/\D/g, "");
    const phone = digits ? `+${digits}` : "";
    const name = fn && fn !== digits && fn !== phone ? fn : "";
    if (name || phone) entries.push({ name, phone, digits });
  }
  if (!entries.length) return "[Kontak]";
  if (entries.length === 1) {
    const e = entries[0];
    const label = e.name || e.phone || "Kontak";
    const detail = e.name && e.phone ? `${e.name} (${e.phone})` : label;
    return e.digits ? `[Kontak] ${detail} - https://wa.me/${e.digits}` : `[Kontak] ${detail}`;
  }
  const list = entries.map((e) => e.name || e.phone || "Kontak").join(", ");
  return `[Kontak] ${entries.length} kontak: ${list}`;
}

// Ambil jenis & isi teks dari pesan Baileys. Return null untuk pesan sistem (diabaikan).
function parseContent(rawMessage) {
  const { normalizeMessageContent } = require("@whiskeysockets/baileys");
  const content = normalizeMessageContent(rawMessage);
  if (!content) return null;

  if (content.conversation) return { type: "text", body: content.conversation };
  if (content.extendedTextMessage) return { type: "text", body: content.extendedTextMessage.text || "" };

  const media = [
    ["imageMessage", "image"],
    ["videoMessage", "video"],
    ["audioMessage", "audio"],
    ["documentMessage", "document"],
    ["stickerMessage", "sticker"],
  ];
  for (const [field, type] of media) {
    const m = content[field];
    if (m) {
      const label = MEDIA_LABEL(type, m);
      return { type, body: m.caption ? `${label} ${m.caption}` : label };
    }
  }
  if (content.contactMessage || content.contactsArrayMessage) return { type: "other", body: parseContactBody(content) };
  if (content.locationMessage || content.liveLocationMessage) return { type: "other", body: "[Lokasi]" };
  return null; // reaction, protocol, poll update, dll.
}

// Metadata media (termasuk caption/durasi/dimensi) untuk pesan masuk.
// Null bila pesan bukan media.
function parseMedia(rawMessage) {
  const { normalizeMessageContent } = require("@whiskeysockets/baileys");
  const content = normalizeMessageContent(rawMessage);
  if (!content) return null;

  const common = (type, contentField, extra = {}) => ({
    kind: type,
    mimetype: contentField?.mimetype || null,
    filename: contentField?.fileName || null,
    caption: contentField?.caption || null,
    fileLength: Number(contentField?.fileLength) || null,
    ...extra,
  });

  if (content.imageMessage) {
    return common("image", content.imageMessage, {
      width: content.imageMessage.width || null,
      height: content.imageMessage.height || null,
    });
  }
  if (content.videoMessage) {
    return common("video", content.videoMessage, {
      width: content.videoMessage.width || null,
      height: content.videoMessage.height || null,
      seconds: content.videoMessage.seconds || null,
      gifPlayback: !!content.videoMessage.gifPlayback,
    });
  }
  if (content.audioMessage) {
    return common("audio", content.audioMessage, {
      ptt: !!content.audioMessage.ptt,
      seconds: content.audioMessage.seconds || null,
    });
  }
  if (content.stickerMessage) {
    return common("sticker", content.stickerMessage, {
      mimetype: content.stickerMessage.mimetype || "image/webp",
      width: content.stickerMessage.width || null,
      height: content.stickerMessage.height || null,
      animated: !!content.stickerMessage.isAnimated,
    });
  }
  if (content.documentMessage) {
    return common("document", content.documentMessage);
  }
  return null;
}


async function resolveCanonicalJid(device, jid) {
  if (!jid || String(jid).endsWith("@g.us") || String(jid).endsWith("@s.whatsapp.net")) return jid;
  if (!String(jid).endsWith("@lid")) return jid;
  try {
    const { ContactName } = require("../models");
    const { phoneFromJid, normalizePhoneDigits } = require("../whatsapp/jid");
    const row = await ContactName.findOne({
      where: { device_id: device.id, lid_user: jid, from_jid: { [Op.ne]: null } },
      attributes: ["from_jid"],
    });
    const phone = normalizePhoneDigits(phoneFromJid(row?.from_jid));
    if (phone) return `${phone}@s.whatsapp.net`;
  } catch {
    // fallback ke jid asli
  }
  return jid;
}

async function findOrCreateChat(device, jid, defaults = {}) {
  const canonical = await resolveCanonicalJid(device, jid);
  let chat = await Chat.findOne({ where: { device_id: device.id, wa_jid: canonical } });
  if (!chat && canonical !== jid) {
    // Jika chat lama masih pakai LID, pakai itu agar riwayat tidak terpisah.
    chat = await Chat.findOne({ where: { device_id: device.id, wa_jid: jid } });
    if (chat && !chat.is_group) {
      const existingCanonical = await Chat.findOne({ where: { device_id: device.id, wa_jid: canonical } });
      if (!existingCanonical) {
        await chat.update({ wa_jid: canonical }).catch(() => {});
      }
    }
  }
  if (!chat) {
    const [created] = await Chat.findOrCreate({
      where: { device_id: device.id, wa_jid: canonical },
      defaults: { is_group: String(canonical).endsWith("@g.us"), ...defaults },
    });
    chat = created;
  }
  return chat;
}

// Simpan pesan ke DB, perbarui chat, dan siarkan ke dashboard.
async function storeMessage({
  device,
  chat,
  direction,
  type,
  body,
  media,
  waMessageId,
  senderJid,
  isHistory,
  status,
  userId,
  isAutoReply,
  at,
  replyTo,
}) {
  if (waMessageId) {
    const exists = await Message.findOne({ where: { chat_id: chat.id, wa_message_id: waMessageId } });
    if (exists) return { message: exists, created: false };
  }

  const mediaPatch = media
    ? {
        media_url: media.url || null,
        media_mimetype: media.mimetype || null,
        media_filename: media.filename || null,
        media_size: media.size || null,
        media_width: media.width || null,
        media_height: media.height || null,
        media_seconds: media.seconds || null,
        media_ptt: !!media.ptt,
        media_caption: media.caption || null,
      }
    : {};

  const replyPatch = replyTo
    ? {
        reply_to_wa_id: replyTo.waId || null,
        reply_to_body: replyTo.body || "",
        reply_to_from_me: !!replyTo.fromMe,
      }
    : {};

  // Pertahanan terakhir: userId bisa berasal dari JWT lama/akun terhapus. FK
  // `messages.sent_by_user_id -> users.id` akan menolak INSERT dan pesan yang sudah
  // terkirim ke WhatsApp gagal masuk riwayat. Simpan sebagai anonim (null) bila tidak ada.
  let safeUserId = userId || null;
  if (safeUserId) {
    const sender = await User.findByPk(safeUserId, { attributes: ["id"] }).catch(() => null);
    if (!sender) {
      logger.warn({ userId: safeUserId, chat_id: chat.id }, "Pengirim tidak ditemukan, pesan disimpan anonim");
      safeUserId = null;
    }
  }

  let message;
  try {
    message = await Message.create({
      chat_id: chat.id,
      wa_message_id: waMessageId || null,
      sender_jid: senderJid || null,
      is_history: !!isHistory,
      direction,
      type,
      body,
      ...mediaPatch,
      ...replyPatch,
      status,
      sent_by_user_id: safeUserId,
      is_auto_reply: !!isAutoReply,
      ...(at ? { createdAt: at } : {}),
    });
  } catch (err) {
    // Event yang sama diproses dua kali bersamaan: unique index menolak yang kedua
    if (waMessageId && err.name === "SequelizeUniqueConstraintError") {
      const existing = await Message.findOne({ where: { chat_id: chat.id, wa_message_id: waMessageId } });
      if (existing) return { message: existing, created: false };
    }
    throw err;
  }

  // Pesan history bisa berumur lama: jangan mundurkan last_message_at ke waktu lebih tua,
  // agar urutan daftar chat (DESC) tidak berantakan oleh sync saat reconnect.
  const atDate = at ? new Date(at) : new Date();
  const patch = {
    last_message_at:
      chat.last_message_at && new Date(chat.last_message_at) > atDate ? chat.last_message_at : atDate,
  };
  if (direction === "incoming") patch.unread_count = (chat.unread_count || 0) + 1;
  // Metadata chat gagal diperbarui (mis. lock timeout sesaat) TIDAK boleh membuat pesan
  // yang sudah tersimpan dianggap gagal. Pesan tetap disiarkan ke dashboard.
  try {
    await chat.update(patch);
  } catch (err) {
    logger.warn({ err, chat_id: chat.id }, "Gagal memperbarui metadata chat setelah pesan tersimpan");
  }

  cache.invalidate(`chats:${device.id}`);
  cache.invalidateMatching((k) => k.startsWith("messages:") && k.includes(chat.id));
  emitToDevice(device.id, "message:new", { chat_id: chat.id, message });
  return { message, created: true };
}

/**
 * Kirim pesan lewat instance lalu simpan ke inbox.
 *   to       : nomor atau jid
 *   send     : (instance, jid) => Promise<waResult>   (mis. instance.sendText)
 *   preview  : { type, body }  yang disimpan di riwayat
 *   attachment: { buffer, mimetype, filename, width, height, seconds, ptt, caption }
 *              media yang ikut dikirim; disalin ke MEDIA_DIR setelah berhasil terkirim
 *
 * Bila pesan SUDAH terkirim ke WhatsApp tetapi gagal disimpan, kegagalan dicatat di log dan
 * { storageFailed: true, message: null } dikembalikan — pesan tidak dianggap gagal terkirim,
 * sehingga klien tidak mengirim ulang (pesan ganda ke pelanggan).
 */
async function sendAndStore({ device, instance, to, send, preview, attachment, userId, isAutoReply, replyTo, chat: existingChat }) {
  const jid = toJid(to);

  // Precheck nomor hanya MEMBLOKIR bila WhatsApp memastikan nomor tidak terdaftar.
  // `isOnWhatsApp` bisa mengembalikan undefined saat lookup USync gagal sementara;
  // memperlakukannya sebagai "tidak terdaftar" membuat pengiriman ke nomor valid
  // gagal acak (422) padahal jalur masuk tetap normal. Bila tidak pasti, teruskan:
  // sendMessage WhatsApp sendiri yang akan memutuskan berhasil/gagal.
  if (isPhoneNumber(to)) {
    let exists;
    try {
      exists = await instance.isOnWhatsApp(jid);
    } catch (err) {
      logger.warn({ err: err.message, device: device.id, jid }, "Cek nomor WhatsApp gagal, pengiriman dilanjutkan");
      exists = undefined;
    }
    if (exists === false) {
      throw httpError("Nomor tidak terdaftar di WhatsApp", 422);
    }
  }

  const result = await send(instance, jid);

  let media = preview?.media || null;
  if (attachment?.buffer?.length) {
    try {
      const saved = await mediaStore.save({
        deviceId: device.id,
        messageId: result?.key?.id,
        buffer: attachment.buffer,
        mimetype: attachment.mimetype,
        filename: attachment.filename,
        type: attachment.type || preview?.type,
      });
      media = {
        ...saved,
        width: attachment.width || null,
        height: attachment.height || null,
        seconds: attachment.seconds || null,
        ptt: !!attachment.ptt,
        caption: attachment.caption || null,
      };
    } catch (err) {
      logger.error({ err, device: device.id, jid }, "Gagal menyimpan file media ke disk");
    }
  }

  // Penyimpanan bisa gagal sesaat (lock timeout MySQL, koneksi DB putus singkat).
  // Pesan SUDAH terkirim ke WhatsApp; coba lagi beberapa kali sebelum menyerah agar
  // pesan tidak hilang dari riwayat hanya karena gangguan sesaat.
  const attempts = Math.max(1, Number(process.env.WA_STORE_RETRIES) || 3);
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const chat = existingChat || (await findOrCreateChat(device, jid));
      const { message } = await storeMessage({
        device,
        chat,
        direction: "outgoing",
        type: preview.type,
        body: preview.body,
        media,
        waMessageId: result?.key?.id,
        status: "sent",
        userId,
        isAutoReply,
        replyTo,
      });
      return { result, chat, message, storageFailed: false };
    } catch (err) {
      lastError = err;
      if (attempt < attempts) {
        logger.warn(
          { err, device: device.id, jid, wa_message_id: result?.key?.id, attempt },
          "Gagal menyimpan pesan keluar, mencoba lagi",
        );
        await new Promise((r) => setTimeout(r, 200 * attempt));
      }
    }
  }

  logger.error(
    { err: lastError, device: device.id, jid, wa_message_id: result?.key?.id },
    "Pesan terkirim ke WhatsApp tetapi gagal disimpan ke riwayat",
  );
  return { result, chat: null, message: null, storageFailed: true };
}

module.exports = { parseContent, parseMedia, waTimestamp, findOrCreateChat, storeMessage, sendAndStore, PREVIEW };
