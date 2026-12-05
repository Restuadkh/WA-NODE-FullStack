// Tes cache baca in-process: hasil query yang dimulai sebelum invalidasi tidak boleh
// disimpan kembali (mencegah data lama menimpa data baru).
const test = require("node:test");
const assert = require("node:assert/strict");

const cache = require("../src/api/services/cache");

test("cache.wrap: hasil query lama tidak menimpa data baru setelah invalidasi", async () => {
  const key = `cache-test:${Date.now()}`;
  let release;
  let started;
  const gate = new Promise((resolve) => (release = resolve));
  const startedSignal = new Promise((resolve) => (started = resolve));

  // Query "lama" mulai berjalan, lalu tertahan sebelum selesai.
  const pending = cache.wrap(key, 60_000, async () => {
    started();
    await gate;
    return "snapshot-lama";
  });

  await startedSignal;
  cache.invalidate(key); // mis. pesan baru selesai disimpan
  release();

  assert.equal(await pending, "snapshot-lama", "pemanggil tetap menerima hasil query-nya");
  assert.equal(cache.get(key), undefined, "hasil basi tidak boleh masuk cache");

  const fresh = await cache.wrap(key, 60_000, async () => "data-baru");
  assert.equal(fresh, "data-baru");
  assert.equal(cache.get(key), "data-baru");
});
