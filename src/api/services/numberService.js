/**
 * Pemetaan & sinkron kontak WhatsApp per device.
 * Menyimpan: nomor (@s.whatsapp.net), LID (@lid), dan nama/notify.
 * Dedupe: nomor/LID yang sama tidak membuat baris baru; notify di-update bila berubah.
 */
const { Op } = require("sequelize");
const { ContactName, Chat } = require("../models");
const cache = require("./cache");
const { phoneFromJid, normalizePhoneDigits } = require("../whatsapp/jid");

function pickJid(key, suffix) {
  if (!key) return null;
  const { remoteJid, remoteJidAlt, participant, participantAlt } = key;
  const candidates = [remoteJidAlt, remoteJid, participantAlt, participant];
  return candidates.find((jid) => typeof jid === "string" && jid.endsWith(suffix)) || null;
}

const getWhatsappJid = (key) => pickJid(key, "@s.whatsapp.net");
const getWhatsappLid = (key) => pickJid(key, "@lid");

function getWhatsappName(message) {
  if (!message) return null;
  const { pushName, verifiedBizName } = message;
  return [pushName, verifiedBizName].find((n) => typeof n === "string" && n.trim().length > 0) || null;
}

const clean = (v) => {
  const s = typeof v === "string" ? v.trim() : "";
  return s || null;
};

const digitsOfJid = (jid) => String(jid || "").split("@")[0].replace(/\D/g, "");

function sameDigits(a, b) {
  const da = digitsOfJid(a);
  const db = digitsOfJid(b);
  return !!da && da === db;
}

async function mergeInto(target, source) {
  if (!target || !source || target.id === source.id) return target;
  const patch = {};
  if (!target.from_jid && source.from_jid) patch.from_jid = source.from_jid;
  if (!target.lid_user && source.lid_user) patch.lid_user = source.lid_user;
  if (!target.notify && source.notify) patch.notify = source.notify;
  if (Object.keys(patch).length) await target.update(patch);
  await source.destroy().catch(() => {});
  return target;
}

// --- Dedupe/grouping kontak -------------------------------------------------
// Satu nomor (@s.whatsapp.net) atau satu LID (@lid) tidak boleh tampil/bangkit
// sebagai baris ganda. Baris yang berbagi nomor atau LID digabung jadi satu
// identitas memakai union-find (baris {nomor+lid} menjembatani keduanya).
function contactIdentityTokens(row) {
  const tokens = [];
  if (row?.from_jid) {
    const digits = digitsOfJid(row.from_jid);
    if (digits) tokens.push(`p:${digits}`);
  }
  if (row?.lid_user) tokens.push(`l:${row.lid_user}`);
  return tokens;
}

// Urutan pemilihan baris "utama": paling lengkap (punya from_jid & lid), lalu terbaru.
function contactPrimarySort(a, b) {
  const ca = (a.from_jid ? 1 : 0) + (a.lid_user ? 1 : 0);
  const cb = (b.from_jid ? 1 : 0) + (b.lid_user ? 1 : 0);
  if (cb !== ca) return cb - ca;
  return new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime();
}

function groupContactRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const parent = new Map();
  const find = (x) => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    while (parent.get(x) !== root) {
      const next = parent.get(x);
      parent.set(x, root);
      x = next;
    }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const row of list) {
    const tokens = contactIdentityTokens(row);
    const keys = tokens.length ? tokens : [`id:${row.id}`];
    for (const k of keys) if (!parent.has(k)) parent.set(k, k);
    for (let i = 1; i < keys.length; i++) union(keys[0], keys[i]);
  }
  const groups = new Map();
  for (const row of list) {
    const tokens = contactIdentityTokens(row);
    const key = tokens.length ? find(tokens[0]) : `id:${row.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()];
}

// Gabungkan baris duplikat di DB menjadi satu per identitas. Kembalikan jumlah baris yang dihapus.
async function consolidateContacts(deviceId) {
  if (!deviceId) return 0;
  const rows = await ContactName.findAll({ where: { device_id: deviceId } });
  let removed = 0;
  for (const group of groupContactRows(rows)) {
    if (group.length < 2) continue;
    const sorted = [...group].sort(contactPrimarySort);
    let target = sorted[0];
    for (const other of sorted.slice(1)) {
      target = await mergeInto(target, other);
      removed += 1;
    }
  }
  if (removed) cache.invalidate(`chats:${deviceId}`);
  return removed;
}

// overwriteName=false dipakai untuk sumber yang tidak berwenang menimpa nama
// (mis. pushName pesan masuk): hanya mengisi bila kontak/chat belum punya nama.
async function upsertContact(device, { jid, lid, notify, overwriteName = true }) {
  const deviceId = device?.id;
  if (!deviceId) return null;
  const fromJid = clean(jid);
  const lidUser = clean(lid);
  const name = clean(notify);
  if (!fromJid && !lidUser) return null;

  const cacheKey = `num:${deviceId}:${lidUser || ""}:${fromJid || ""}:${name || ""}`;
  if (cache.get(cacheKey)) return null;

  const or = [];
  if (fromJid) or.push({ from_jid: fromJid });
  if (lidUser) or.push({ lid_user: lidUser });
  const rows = or.length
    ? await ContactName.findAll({ where: { device_id: deviceId, [Op.or]: or }, order: [["updatedAt", "DESC"]] })
    : [];

  let row = rows[0] || null;
  for (let i = 1; i < rows.length; i++) row = await mergeInto(row, rows[i]);

  if (!row && fromJid) {
    // Fallback: kadang LID berubah/berbeda bentuk; cocokkan berdasarkan nomor yang sama.
    const candidates = await ContactName.findAll({
      where: { device_id: deviceId, from_jid: { [Op.ne]: null } },
      limit: 200,
      order: [["updatedAt", "DESC"]],
    });
    const same = candidates.find((c) => sameDigits(c.from_jid, fromJid));
    if (same) row = same;
  }

  if (row) {
    const patch = {};
    if (fromJid && row.from_jid !== fromJid) patch.from_jid = fromJid;
    if (lidUser && row.lid_user !== lidUser) patch.lid_user = lidUser;
    if (name && row.notify !== name && (overwriteName || !row.notify)) patch.notify = name;
    if (Object.keys(patch).length) await row.update(patch);
  } else {
    try {
      row = await ContactName.create({ device_id: deviceId, from_jid: fromJid, lid_user: lidUser, notify: name });
    } catch (err) {
      if (err.name !== "SequelizeUniqueConstraintError") throw err;
      row = await ContactName.findOne({ where: { device_id: deviceId, ...(lidUser ? { lid_user: lidUser } : { from_jid: fromJid }) } });
      if (row) {
        const patch = {};
        if (fromJid && row.from_jid !== fromJid) patch.from_jid = fromJid;
        if (lidUser && row.lid_user !== lidUser) patch.lid_user = lidUser;
        if (name && row.notify !== name && (overwriteName || !row.notify)) patch.notify = name;
        if (Object.keys(patch).length) await row.update(patch);
      }
    }
  }

  // Sinkronkan nama ke chat agar tampil di inbox (termasuk LID/nomor terkait).
  // Sumber non-authoritative hanya mengisi chat yang belum punya contact_name.
  if (row?.notify) {
    const jids = [row.from_jid, row.lid_user].filter(Boolean);
    if (jids.length) {
      const where = { device_id: deviceId, wa_jid: { [Op.in]: jids }, is_group: false };
      if (!overwriteName) where.contact_name = null;
      await Chat.update({ contact_name: row.notify }, { where }).catch(() => {});
    }
  }

  cache.set(cacheKey, true, 60_000);
  cache.invalidate(`chats:${deviceId}`);
  return row;
}

async function storeNumberName(jid, lid, name, device) {
  return upsertContact(device, { jid, lid, notify: name, overwriteName: false });
}

// Nama kontak terdaftar (tabel ContactName) untuk sekumpulan JID/LID.
// Dipakai agar contact_name chat hanya bersumber dari kontak terdaftar.
async function getRegisteredName(deviceId, ...jids) {
  if (!deviceId) return null;
  const list = [...new Set(jids.map(clean).filter(Boolean))];
  if (!list.length) return null;
  const or = list.flatMap((j) => [{ from_jid: j }, { lid_user: j }]);
  let row = await ContactName.findOne({
    where: { device_id: deviceId, [Op.or]: or },
    order: [["updatedAt", "DESC"]],
  });
  if (!row) {
    const phoneJid = list.find((j) => j.endsWith("@s.whatsapp.net"));
    if (phoneJid) {
      const candidates = await ContactName.findAll({
        where: { device_id: deviceId, from_jid: { [Op.ne]: null } },
        limit: 200,
        order: [["updatedAt", "DESC"]],
      });
      row = candidates.find((c) => sameDigits(c.from_jid, phoneJid)) || null;
    }
  }
  return row?.notify || null;
}

function contactFromBaileys(c) {
  const jid = c?.id?.endsWith?.("@s.whatsapp.net") ? c.id : c?.jid?.endsWith?.("@s.whatsapp.net") ? c.jid : null;
  const lid = c?.lid?.endsWith?.("@lid") ? c.lid : c?.id?.endsWith?.("@lid") ? c.id : null;
  const notify = clean(c?.notify || c?.name || c?.verifiedName || c?.pushName);
  return { jid, lid, notify };
}

async function syncContacts(device, contacts = []) {
  const list = Array.isArray(contacts) ? contacts : [];
  let saved = 0;
  for (const c of list) {
    const payload = contactFromBaileys(c);
    if (!payload.jid && !payload.lid) continue;
    const row = await upsertContact(device, payload);
    if (row) saved += 1;
  }
  return saved;
}

function jidPhone(jid) {
  const phone = phoneFromJid(jid);
  return phone || null;
}

/**
 * Identitas untuk webhook (nomor <-> LID).
 *
 * Aturan: utamakan nomor asli (`@s.whatsapp.net`); pakai `@lid` hanya bila
 * nomornya tidak diketahui. Grup (`@g.us`) selalu dikembalikan apa adanya.
 *
 * Mengembalikan:
 *   jid          -> nomor bila ada, jika tidak `@lid`/jid asli (grup tetap grup)
 *   phone_number -> digit nomor (mis. "628123456789") atau null
 *   lid          -> jid `@lid` terkait atau null
 */
async function resolveWebhookIdentity(device, { jid, contactJid, contactLid } = {}) {
  const deviceId = device?.id;
  const raw = clean(jid) || "";
  const phone = clean(contactJid);
  const lid = clean(contactLid);

  // Grup: jangan ganti dengan nomor pengirim, biarkan jid grup.
  if (raw.endsWith("@g.us")) return { jid: raw, phone_number: null, lid: null };

  const withPhone = (phoneJid, lidJid) => ({
    jid: phoneJid,
    phone_number: normalizePhoneDigits(phoneFromJid(phoneJid)) || null,
    lid: lidJid || null,
  });

  // 1. Nomor sudah tersedia dari key pesan (remoteJidAlt/participant).
  if (phone) return withPhone(phone, lid);
  // 2. JID asli sudah berupa nomor.
  if (raw.endsWith("@s.whatsapp.net")) return withPhone(raw, lid);

  // 3. JID berupa `@lid`: cari nomornya di tabel kontak.
  const lookup = lid || (raw.endsWith("@lid") ? raw : null);
  if (deviceId && lookup) {
    try {
      const row = await ContactName.findOne({
        where: { device_id: deviceId, lid_user: lookup, from_jid: { [Op.ne]: null } },
        attributes: ["from_jid"],
      });
      const digits = normalizePhoneDigits(phoneFromJid(row?.from_jid));
      if (digits) return { jid: `${digits}@s.whatsapp.net`, phone_number: digits, lid: lookup };
    } catch {
      // abaikan: fallback ke lid
    }
  }

  // 4. Tidak ada nomor: kirim `@lid` (atau jid asli bila bukan lid).
  return { jid: raw || null, phone_number: null, lid: lookup || null };
}

module.exports = {
  getWhatsappJid,
  getWhatsappLid,
  getWhatsappName,
  storeNumberName,
  upsertContact,
  syncContacts,
  getRegisteredName,
  resolveWebhookIdentity,
  groupContactRows,
  contactPrimarySort,
  consolidateContacts,
  mergeContactInto: mergeInto,
  jidPhone,
};
