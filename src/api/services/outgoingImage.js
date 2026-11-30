const logger = require("./logger");

// Placeholder thumbnail dipakai bila tidak ada pustaka gambar murni-JS (jimp) terpasang.
//
// PENTING: Baileys selalu membuat thumbnail sendiri dengan sharp/libvips bila
// `jpegThumbnail` TIDAK kita sediakan. Decoder native itu bisa memicu crash keras
// (SIGILL/SIGSEGV) pada sebagian VPS sehingga PM2 me-restart proses dan request
// "socket hang up". Karena itu kita SELALU menyediakan `jpegThumbnail` sendiri.
// Thumbnail 8x8 ini hanya pratinjau; gambar aslinya tetap dikirim utuh.
const FALLBACK_THUMBNAIL = Buffer.from(
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD9EKKKKAP/2Q==",
  "base64",
);

const httpError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

function detectMime(b) {
  if (!Buffer.isBuffer(b) || b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.toString("hex", 0, 8) === "89504e470d0a1a0a") return "image/png";
  if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (b.toString("ascii", 0, 6).startsWith("GIF8")) return "image/gif";
  if (b.toString("ascii", 0, 2) === "II" || b.toString("ascii", 0, 2) === "MM") return "image/tiff";
  if (b.toString("ascii", 4, 8) === "ftyp") return "image/heic";
  return null;
}

function jpegSize(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let off = 2;
  while (off + 9 < b.length) {
    if (b[off] !== 0xff) {
      off += 1;
      continue;
    }
    while (b[off] === 0xff) off += 1;
    const marker = b[off++];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xda || marker === 0xd9) break;
    const len = b.readUInt16BE(off);
    if (len < 2 || off + len > b.length) break;
    const sof = [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf];
    if (sof.includes(marker)) {
      return { width: b.readUInt16BE(off + 5), height: b.readUInt16BE(off + 3) };
    }
    off += len;
  }
  return null;
}

// Baca dimensi gambar tanpa decode (murni JS, aman untuk semua platform).
function parseImageSize(b) {
  if (!Buffer.isBuffer(b) || b.length < 16) return null;

  if (b[0] === 0xff && b[1] === 0xd8) return jpegSize(b);

  if (b.toString("hex", 0, 8) === "89504e470d0a1a0a") {
    if (b.toString("ascii", 12, 16) !== "IHDR") return null;
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }

  if (b.toString("ascii", 0, 6).startsWith("GIF8")) {
    return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  }

  if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
    const chunk = b.toString("ascii", 12, 16);
    if (chunk === "VP8X" && b.length >= 30) {
      return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    }
    if (chunk === "VP8 " && b.length >= 30) {
      return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === "VP8L" && b.length >= 25) {
      const b1 = b[21], b2 = b[22], b3 = b[23], b4 = b[24];
      return {
        width: 1 + (((b2 & 0x3f) << 8) | b1),
        height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)),
      };
    }
  }

  return null;
}

// jimp bersifat opsional (murni JS, bukan native). Bila terpasang, thumbnail
// dibuat dari gambar asli; bila tidak, memakai placeholder di atas.
let jimpModule;
let jimpChecked = false;

function loadJimp() {
  if (jimpChecked) return jimpModule;
  jimpChecked = true;
  try {
    jimpModule = require("jimp");
  } catch {
    jimpModule = null;
  }
  return jimpModule;
}

async function makeThumbnail(buffer) {
  const jimp = loadJimp();
  if (!jimp?.Jimp) return FALLBACK_THUMBNAIL;
  try {
    const img = await jimp.Jimp.read(buffer);
    return await img.resize({ w: 64 }).getBuffer("image/jpeg", { quality: 50 });
  } catch (err) {
    logger.warn({ err: err.message }, "Gagal membuat thumbnail gambar, memakai placeholder");
    return FALLBACK_THUMBNAIL;
  }
}

/**
 * Siapkan gambar keluar sebelum dikirim ke Baileys.
 *
 * Baileys membuat thumbnail dengan sharp/libvips bila `jpegThumbnail` tidak disediakan;
 * decoder native itu bisa mematikan proses. Di sini kita:
 *   1. menolak file yang bukan gambar (magic bytes),
 *   2. membaca dimensi murni-JS (agar Baileys tidak perlu decode),
 *   3. menyediakan `jpegThumbnail` sendiri agar Baileys TIDAK menyentuh decoder gambar.
 *
 * Tidak ada resize (sesuai kebijakan v3.0): gambar dikirim apa adanya.
 */
async function prepareOutgoingImage(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length) {
    throw httpError("File gambar kosong/tidak terbaca");
  }

  const detected = detectMime(file.buffer);
  if (!detected) {
    throw httpError("File bukan gambar yang dikenali (JPEG, PNG, WebP, GIF, TIFF, atau HEIC)");
  }

  let mimetype = String(file.mimetype || "").split(";")[0].trim().toLowerCase();
  if (!mimetype.startsWith("image/")) mimetype = detected;
  file.mimetype = mimetype;

  const size = parseImageSize(file.buffer);
  if (size?.width && size?.height) {
    file.width = size.width;
    file.height = size.height;
  }

  file.jpegThumbnail = await makeThumbnail(file.buffer);
  return file;
}

module.exports = { prepareOutgoingImage, parseImageSize, detectMime, FALLBACK_THUMBNAIL };
