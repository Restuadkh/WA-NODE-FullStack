/**
 * Sanitasi payload sebelum dikirim lewat IPC (child_process advanced serialization).
 *
 * Masalah: pesan Baileys berisi `Long` (protobufjs) dan `Buffer`/`Uint8Array` pada
 * media key. `Long` bukan objek polos sehingga bisa gagal diserialisasi.
 *
 * Aturan:
 *   - Long (punya .toNumber + .low/.high)  -> Number
 *   - Buffer / Uint8Array                  -> Buffer
 *   - Array/objek                          -> disalin jadi objek polos
 *   - function/symbol/undefined            -> dibuang
 *
 * Objek dibangun ulang sebagai polos agar prototipe (mis. kelas protobuf) tidak
 * ikut terserialisasi. Kedalaman dibatasi agar struktur aneh tidak membuat rekursi
 * tak terbatas.
 */
const MAX_DEPTH = 16;

function isLong(value) {
  return (
    value &&
    typeof value === "object" &&
    typeof value.toNumber === "function" &&
    typeof value.low === "number" &&
    typeof value.high === "number"
  );
}

function sanitize(value, depth = 0) {
  if (value === null) return null;
  const type = typeof value;
  if (type === "number" || type === "string" || type === "boolean") return value;
  if (type === "bigint") return value.toString();
  if (type === "function" || type === "symbol" || type === "undefined") return undefined;
  if (isLong(value)) return value.toNumber();
  if (value instanceof Date) return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.from(value);

  if (depth >= MAX_DEPTH) return null;

  if (Array.isArray(value)) {
    return value.map((item) => {
      const clean = sanitize(item, depth + 1);
      return clean === undefined ? null : clean;
    });
  }

  if (type === "object") {
    const out = {};
    for (const key of Object.keys(value)) {
      const clean = sanitize(value[key], depth + 1);
      if (clean !== undefined) out[key] = clean;
    }
    return out;
  }

  return undefined;
}

// Error yang ramah IPC (Error tidak terserialisasi lengkap).
function serializeError(err) {
  return {
    name: err?.name || "Error",
    message: err?.message || String(err),
    statusCode: err?.statusCode ?? null,
  };
}

module.exports = { sanitize, serializeError, isLong };
