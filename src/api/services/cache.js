// Cache baca in-process (TTL sederhana berbasis Map) — mempercepat query panas
// yang sama berulang-ulang (ACL device, izin role/user, pemetaan nomor).
// Tidak butuh dependency tambahan seperti Redis; cocok untuk 1 proses Node.
//   wrap(key, ttlMs, fn)  -> ambil dari cache, atau jalankan fn() lalu simpan
//   invalidate(key)       -> hapus satu entri (dipakai setelah tulis yang terkait)
//   invalidatePrefix(pfx) -> hapus semua entri dengan awalan tertentu
//   stats()               -> jumlah entri (debug)

const store = new Map(); // key -> { value, expires }
const MAX_ENTRIES = 5000;

// Epoch invalidasi global. Query yang dimulai SEBELUM sebuah invalidasi tidak boleh
// menyimpan hasilnya: snapshot lama bisa menimpa data baru (mis. pesan yang baru
// dikirim "hilang" dari inbox sampai TTL cache habis).
let epoch = 0;

function get(key) {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expires < Date.now()) {
    store.delete(key);
    return undefined;
  }
  return entry.value;
}

function set(key, value, ttlMs) {
  if (store.size >= MAX_ENTRIES) {
    // Buang entri kedaluwarsa dulu; kalau masih penuh, kosongkan (cache, bukan data).
    const now = Date.now();
    for (const [k, e] of store) if (e.expires < now) store.delete(k);
    if (store.size >= MAX_ENTRIES) store.clear();
  }
  store.set(key, { value, expires: Date.now() + ttlMs });
}

// Undefined dianggap "tidak ada" — nilai ter-cache yang valid tidak boleh undefined.
async function wrap(key, ttlMs, fn) {
  const hit = get(key);
  if (hit !== undefined) return hit;
  const startedAt = epoch;
  const value = await fn();
  // Jangan simpan hasil query yang sudah kedaluwarsa oleh invalidasi selama query
  // berjalan; nilai tetap dikembalikan ke pemanggil, hanya tidak di-cache.
  if (value !== undefined && startedAt === epoch) set(key, value, ttlMs);
  return value;
}

function invalidate(key) {
  epoch += 1;
  store.delete(key);
}

function invalidatePrefix(prefix) {
  epoch += 1;
  for (const k of store.keys()) if (k.startsWith(prefix)) store.delete(k);
}

function invalidateMatching(predicate) {
  epoch += 1;
  for (const k of store.keys()) if (predicate(k)) store.delete(k);
}

function stats() {
  return { entries: store.size };
}

module.exports = { get, set, wrap, invalidate, invalidatePrefix, invalidateMatching, stats };
