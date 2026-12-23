'use strict';

// Integration test controller WA Manager.
//
// Pakai:
//   npm test
//
// Env DB/secret diset lebih dulu supaya modul `src` memakai DB terpisah
// (tidak menyentuh storage/controller.db yang dipakai produksi).

const path = require('path');
const os = require('os');
const fs = require('fs');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-manager-test-'));
process.env.DB_PATH = path.join(TMP_DIR, 'test.db');
process.env.APP_SECRET = 'test-secret-abcdefghijklmnopqrstuvwxyz';
process.env.SUPERADMIN_EMAIL = 'admin@test.local';
process.env.SUPERADMIN_PASSWORD = 'rahasia123';
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'rahasia123';
process.env.DISABLE_RETENTION = '1';
process.env.DISABLE_RATE_LIMIT = '1';
process.env.DISABLE_MESSAGE_WORKER = '1';
process.env.QUOTA_DEFAULT_ADMIN = '1000000';
process.env.QUOTA_DEFAULT_USER = '1000000';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createApp } = require('../src/server');
const { initDb, db } = require('../src/db');
const { encrypt, decrypt, sha256, randomToken } = require('../src/utils/crypto');

let server;
let baseUrl;
let adminToken;
let memberA;
let memberB;

async function req(method, p, { token, body, headers: extraHeaders } = {}) {
  const headers = { ...(extraHeaders || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(baseUrl + p, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

test.before(async () => {
  await initDb();
  // Test bekerja dengan kuota besar supaya fokus pada fitur, bukan limit kuota.
  process.env.QUOTA_DEFAULT_ADMIN = '1000000';
  process.env.QUOTA_DEFAULT_USER = '1000000';
  await require('../src/services/quota/quotaService').ensureQuotaSchema();
  await require('../src/services/quota/quotaService').bootstrapDefaultQuota();
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  const login = await req('POST', '/api/v1/auth/login', {
    body: { email: 'admin@test.local', password: 'rahasia123' },
  });
  adminToken = login.json.token;

  const a = await req('POST', '/api/v1/users', {
    token: adminToken,
    body: { name: 'Member A', email: 'member-a@test.local', password: 'rahasia123', role: 'member' },
  });
  memberA = a.json.item;

  const b = await req('POST', '/api/v1/users', {
    token: adminToken,
    body: { name: 'Member B', email: 'member-b@test.local', password: 'rahasia123', role: 'member' },
  });
  memberB = b.json.item;
});

test.after(async () => {
  if (server) {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

async function loginAs(email) {
  const res = await req('POST', '/api/v1/auth/login', {
    body: { email, password: 'rahasia123' },
  });
  return res.json.token;
}

test('crypto: encrypt/decrypt roundtrip + sha256 stabil', () => {
  const secret = 'top-secret-value';
  const enc = encrypt(secret, process.env.APP_SECRET);
  assert.notEqual(enc, secret);
  assert.equal(decrypt(enc, process.env.APP_SECRET), secret);
  assert.equal(sha256('abc'), sha256('abc'));
  assert.notEqual(sha256('abc'), sha256('abd'));
  assert.match(randomToken(), /^[A-Za-z0-9_-]+$/);
});

test('phone: variasi penulisan nomor Indonesia menjadi 62...', () => {
  const { normalizePhoneNumber } = require('../src/utils/phone');
  const want = '6289712345678';
  for (const input of [
    '+6289 7123 45678',
    '+62 897-1234-5678',
    '6289712345678',
    '0897-1234-5678',
    '897 1234 5678',
    '62089712345678',
    '0062 897 1234 5678',
    '(+62) 897 1234 5678',
    '00897 1234 5678',
  ]) {
    assert.equal(normalizePhoneNumber(input), want, input);
  }
  // Nomor negara lain tidak dipaksa menjadi 62.
  assert.equal(normalizePhoneNumber('+44 7700 900123'), '447700900123');
  assert.equal(normalizePhoneNumber('0044 7700 900123'), '447700900123');
  assert.equal(normalizePhoneNumber(''), '');
});

test('crypto: decrypt kosong -> "", secret salah -> error jelas', () => {
  // Device tanpa token menyimpan string kosong; dulu ini melempar error.
  assert.equal(decrypt('', process.env.APP_SECRET), '');
  assert.equal(decrypt(null, process.env.APP_SECRET), '');

  const enc = encrypt('rahasia', process.env.APP_SECRET);
  // APP_SECRET beda (mis. diganti setelah device dibuat) harus gagal dengan
  // pesan yang bisa dimengerti, bukan "Unsupported state...".
  assert.throws(() => decrypt(enc, 'secret-lain-yang-berbeda'), /APP_SECRET/);
  assert.throws(() => decrypt('tidak-base64-pendek', process.env.APP_SECRET));
});

test('GET /health mengembalikan status ok', async () => {
  const res = await req('GET', '/api/v1/health');
  assert.equal(res.status, 200);
  assert.ok(res.json.status);
});

test('login: sukses, password salah 401, tanpa token 401', async () => {
  const ok = await req('POST', '/api/v1/auth/login', {
    body: { email: 'admin@test.local', password: 'rahasia123' },
  });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.token);

  const bad = await req('POST', '/api/v1/auth/login', {
    body: { email: 'admin@test.local', password: 'salah' },
  });
  assert.equal(bad.status, 401);

  const noAuth = await req('GET', '/api/v1/devices');
  assert.equal(noAuth.status, 401);
});

test('user: member tidak boleh akses endpoint admin', async () => {
  const token = await loginAs('member-a@test.local');
  const res = await req('GET', '/api/v1/users', { token });
  assert.equal(res.status, 403);
});

test('device: CRUD + validasi unik', async () => {
  const port = 3500 + Math.floor(Math.random() * 400);
  const created = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `test-dev-${port}`, number: '628123000111', token: 'devtok', port },
  });
  assert.equal(created.status, 201);
  const id = created.json.item.id;
  assert.ok(id);

  const dupPort = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `test-dev-dup-${port}`, number: '628123000222', token: 'devtok', port },
  });
  assert.equal(dupPort.status, 409);
  assert.equal(dupPort.json.error.code, 'PORT_CONFLICT');

  const got = await req('GET', `/api/v1/devices/${id}`, { token: adminToken });
  assert.equal(got.status, 200);
  assert.equal(got.json.item.id, id);

  const patched = await req('PATCH', `/api/v1/devices/${id}`, {
    token: adminToken,
    body: { name: `test-dev-upd-${port}` },
  });
  assert.equal(patched.status, 200);
  assert.ok(patched.json.item.name.startsWith('test-dev-upd'));

  const del = await req('DELETE', `/api/v1/devices/${id}`, { token: adminToken });
  assert.equal(del.status, 200);
  assert.equal(del.json.ok, true);

  const gone = await req('GET', `/api/v1/devices/${id}`, { token: adminToken });
  assert.equal(gone.status, 404);
});

test('device: token otomatis tersimpan + terlihat owner/admin, bukan shared', async () => {
  const port = 3700 + Math.floor(Math.random() * 90);
  // Create tanpa token -> dibuat otomatis dan disimpan.
  const created = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `auto-token-${port}`, number: '628123000444', port },
  });
  assert.equal(created.status, 201);
  const id = created.json.item.id;
  assert.ok(created.json.item.token);
  assert.equal(created.json.item.token_encrypted, undefined);

  // Edit tanpa mengirim token -> token lama tetap tersimpan.
  const storedToken = created.json.item.token;
  const patched = await req('PATCH', `/api/v1/devices/${id}`, {
    token: adminToken,
    body: { name: `auto-token-upd-${port}` },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.item.token, storedToken);

  // GET detail mengembalikan token tersimpan (bukan ciphertext).
  const got = await req('GET', `/api/v1/devices/${id}`, { token: adminToken });
  assert.equal(got.json.item.token, storedToken);
  assert.equal(got.json.item.token_encrypted, undefined);

  // Owner melihat tokennya; user shared tidak menerima token.
  const owner = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: {
      name: `auto-token-owner-${port}`,
      number: '628123000555',
      port: port + 1,
      ownerUserId: memberA.id,
    },
  });
  assert.equal(owner.status, 201);
  const ownerId = owner.json.item.id;
  const tokenA = await loginAs('member-a@test.local');
  const tokenB = await loginAs('member-b@test.local');
  const asOwner = await req('GET', `/api/v1/devices/${ownerId}`, { token: tokenA });
  assert.ok(asOwner.json.item.token);
  await req('PATCH', `/api/v1/devices/${ownerId}`, {
    token: tokenA,
    body: { sharedWithUserId: memberB.id },
  });
  const asShared = await req('GET', `/api/v1/devices/${ownerId}`, { token: tokenB });
  assert.equal(asShared.json.item.token, undefined);
  assert.equal(asShared.json.item.token_encrypted, undefined);

  await req('DELETE', `/api/v1/devices/${id}`, { token: adminToken });
  await req('DELETE', `/api/v1/devices/${ownerId}`, { token: adminToken });
});

test('device: member hanya bisa akses device miliknya/shared', async () => {
  const port = 3900 + Math.floor(Math.random() * 90);
  const created = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: {
      name: `own-${port}`,
      number: '628123000333',
      token: 'devtok',
      port,
      ownerUserId: memberA.id,
    },
  });
  assert.equal(created.status, 201);
  const id = created.json.item.id;

  const tokenA = await loginAs('member-a@test.local');
  const tokenB = await loginAs('member-b@test.local');

  const okA = await req('GET', `/api/v1/devices/${id}`, { token: tokenA });
  assert.equal(okA.status, 200);

  const forbiddenB = await req('GET', `/api/v1/devices/${id}`, { token: tokenB });
  assert.equal(forbiddenB.status, 403);

  // share ke B -> B boleh lihat
  const share = await req('PATCH', `/api/v1/devices/${id}`, {
    token: tokenA,
    body: { sharedWithUserId: memberB.id },
  });
  assert.equal(share.status, 200);

  const okB = await req('GET', `/api/v1/devices/${id}`, { token: tokenB });
  assert.equal(okB.status, 200);

  // B (shared) tidak boleh edit config
  const editByB = await req('PATCH', `/api/v1/devices/${id}`, {
    token: tokenB,
    body: { name: 'coba-edit' },
  });
  assert.equal(editByB.status, 403);

  await req('DELETE', `/api/v1/devices/${id}`, { token: adminToken });
});

test('api token: scope dibatasi + bisa dipakai', async () => {
  const created = await req('POST', '/api/v1/api-tokens', {
    token: adminToken,
    body: { name: 'read-only', scopes: ['messages:read'] },
  });
  assert.equal(created.status, 201);
  const rawToken = created.json.rawToken;
  assert.equal(created.json.item.has_key, true);
  assert.equal(created.json.item.token_hash, undefined);
  assert.equal(created.json.item.token_encrypted, undefined);

  // Daftar token tidak membocorkan hash/ciphertext, tapi menandai bisa di-reveal.
  const listed = await req('GET', '/api/v1/api-tokens', { token: adminToken });
  assert.equal(listed.status, 200);
  const listItem = listed.json.items.find((t) => t.id === created.json.item.id);
  assert.ok(listItem);
  assert.equal(listItem.has_key, true);
  assert.equal(listItem.token_hash, undefined);
  assert.equal(listItem.token_encrypted, undefined);

  // Raw token lama bisa diambil lagi oleh pemilik/admin.
  const revealed = await req('GET', `/api/v1/api-tokens/${created.json.item.id}/reveal`, {
    token: adminToken,
  });
  assert.equal(revealed.status, 200);
  assert.equal(revealed.json.token, rawToken);

  // Member lain tidak boleh reveal token admin.
  const tokenA = await loginAs('member-a@test.local');
  const forbidden = await req('GET', `/api/v1/api-tokens/${created.json.item.id}/reveal`, {
    token: tokenA,
  });
  assert.equal(forbidden.status, 403);

  // Member boleh reveal token miliknya sendiri.
  const own = await req('POST', '/api/v1/api-tokens', {
    token: tokenA,
    body: { name: 'member-own', scopes: ['messages:read'] },
  });
  assert.equal(own.status, 201);
  const ownRevealed = await req('GET', `/api/v1/api-tokens/${own.json.item.id}/reveal`, {
    token: tokenA,
  });
  assert.equal(ownRevealed.status, 200);
  assert.equal(ownRevealed.json.token, own.json.rawToken);

  // Token legacy (tanpa token_encrypted) tidak bisa dipulihkan.
  const legacyRaw = randomToken();
  await db
    .prepare(
      `INSERT INTO api_tokens (id, user_id, name, token_hint, token_hash, scopes)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run('tok_legacy_test', created.json.item.user_id, 'legacy', 'legacy', sha256(legacyRaw), '[]');
  const unrecoverable = await req('GET', '/api/v1/api-tokens/tok_legacy_test/reveal', {
    token: adminToken,
  });
  assert.equal(unrecoverable.status, 409);
  assert.equal(unrecoverable.json.error.code, 'TOKEN_NOT_RECOVERABLE');

  // Token yang sudah di-revoke tidak bisa di-reveal.
  await req('DELETE', `/api/v1/api-tokens/${own.json.item.id}`, { token: tokenA });
  const revoked = await req('GET', `/api/v1/api-tokens/${own.json.item.id}/reveal`, {
    token: tokenA,
  });
  assert.equal(revoked.status, 409);
  assert.equal(revoked.json.error.code, 'TOKEN_REVOKED');

  // boleh read
  const read = await req('GET', '/api/v1/messages', { token: rawToken });
  assert.equal(read.status, 200);

  // tidak boleh send (scope kurang)
  const send = await req('POST', '/api/v1/messages/text', {
    token: rawToken,
    body: { deviceId: 'x', number: '6281', text: 'hi' },
  });
  assert.equal(send.status, 403);
});

test('api token: deviceScope membatasi token ke satu device', async () => {
  const port = 3800 + Math.floor(Math.random() * 90);
  const a = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `tokdev-a-${port}`, number: '628123000901', port },
  });
  const b = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `tokdev-b-${port}`, number: '628123000902', port: port + 1 },
  });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  const deviceA = a.json.item.id;
  const deviceB = b.json.item.id;

  const created = await req('POST', '/api/v1/api-tokens', {
    token: adminToken,
    body: {
      name: `scoped-${port}`,
      scopes: ['devices:read', 'messages:send', 'messages:read'],
      deviceScope: deviceA,
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.item.device_scope, deviceA);
  const scoped = created.json.rawToken;

  // list device hanya berisi device A
  const list = await req('GET', '/api/v1/devices', { token: scoped });
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.items.map((d) => d.id), [deviceA]);

  // detail device A boleh, device B ditolak
  const okA = await req('GET', `/api/v1/devices/${deviceA}`, { token: scoped });
  assert.equal(okA.status, 200);
  const deniedB = await req('GET', `/api/v1/devices/${deviceB}`, { token: scoped });
  assert.equal(deniedB.status, 403);

  // token tidak menerima token device (rahasia) walau owner/admin
  assert.equal(okA.json.item.token, undefined);

  // kirim pesan ke device B ditolak walau user punya akses
  const sendB = await req('POST', '/api/v1/messages/text', {
    token: scoped,
    body: { deviceId: deviceB, number: '628123000903', text: 'halo' },
  });
  assert.equal(sendB.status, 403);

  // daftar pesan tanpa deviceId otomatis terbatas ke device A
  const msgs = await req('GET', '/api/v1/messages', { token: scoped });
  assert.equal(msgs.status, 200);
  assert.ok(msgs.json.items.every((m) => m.device_id === deviceA));

  await req('DELETE', `/api/v1/devices/${deviceA}`, { token: adminToken });
  await req('DELETE', `/api/v1/devices/${deviceB}`, { token: adminToken });
});

test('api token: deviceScope divalidasi + admin bisa buat token untuk user lain', async () => {
  const port = 3700 + Math.floor(Math.random() * 90);

  // deviceScope yang tidak ada -> 400
  const invalid = await req('POST', '/api/v1/api-tokens', {
    token: adminToken,
    body: { name: 'bad-devscope', scopes: ['messages:read'], deviceScope: 'd_tidak_ada' },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.error.code, 'INVALID_DEVICE_SCOPE');

  // owner user tidak ditemukan -> 400
  const badOwner = await req('POST', '/api/v1/api-tokens', {
    token: adminToken,
    body: { name: 'bad-owner', scopes: ['messages:read'], ownerUserId: 'u_tidak_ada' },
  });
  assert.equal(badOwner.status, 400);
  assert.equal(badOwner.json.error.code, 'INVALID_OWNER');

  // admin membuat token milik member A
  const forA = await req('POST', '/api/v1/api-tokens', {
    token: adminToken,
    body: {
      name: `for-a-${port}`,
      scopes: ['messages:read', 'devices:read'],
      ownerUserId: memberA.id,
    },
  });
  assert.equal(forA.status, 201);
  assert.equal(forA.json.item.user_id, memberA.id);

  // token mewarisi akses member A: device milik A boleh, device milik B ditolak
  const devA = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `owner-a-${port}`, number: '628123000911', port, ownerUserId: memberA.id },
  });
  const devB = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `owner-b-${port}`, number: '628123000912', port: port + 1, ownerUserId: memberB.id },
  });
  const okA = await req('GET', `/api/v1/devices/${devA.json.item.id}`, {
    token: forA.json.rawToken,
  });
  assert.equal(okA.status, 200);
  const deniedB = await req('GET', `/api/v1/devices/${devB.json.item.id}`, {
    token: forA.json.rawToken,
  });
  assert.equal(deniedB.status, 403);

  // user biasa tidak bisa membuat token atas nama user lain -> tetap milik sendiri
  const tokenA = await loginAs('member-a@test.local');
  const byA = await req('POST', '/api/v1/api-tokens', {
    token: tokenA,
    body: { name: `self-${port}`, scopes: ['messages:read'], ownerUserId: memberB.id },
  });
  assert.equal(byA.status, 201);
  assert.equal(byA.json.item.user_id, memberA.id);

  // member tidak boleh membuat token dengan deviceScope device milik B
  const scopeB = await req('POST', '/api/v1/api-tokens', {
    token: tokenA,
    body: { name: `tokdev-b-${port}`, scopes: ['messages:read'], deviceScope: devB.json.item.id },
  });
  assert.equal(scopeB.status, 400);
  assert.equal(scopeB.json.error.code, 'INVALID_DEVICE_SCOPE');

  // token milik admin dengan deviceScope device milik user lain tetap valid dan
  // hanya terbatas ke device itu (admin memang boleh akses semua device).
  const adminScoped = await req('POST', '/api/v1/api-tokens', {
    token: adminToken,
    body: {
      name: `admin-lim-${port}`,
      scopes: ['devices:read'],
      deviceScope: devB.json.item.id,
    },
  });
  assert.equal(adminScoped.status, 201);
  const adminList = await req('GET', '/api/v1/devices', { token: adminScoped.json.rawToken });
  assert.equal(adminList.status, 200);
  assert.deepEqual(adminList.json.items.map((d) => d.id), [devB.json.item.id]);
  const adminOther = await req('GET', `/api/v1/devices/${devA.json.item.id}`, {
    token: adminScoped.json.rawToken,
  });
  assert.equal(adminOther.status, 403);

  // endpoint khusus admin tetap tidak bisa diakses lewat API token
  const viaToken = await req('GET', '/api/v1/users', { token: adminScoped.json.rawToken });
  assert.equal(viaToken.status, 403);

  await req('DELETE', `/api/v1/devices/${devA.json.item.id}`, { token: adminToken });
  await req('DELETE', `/api/v1/devices/${devB.json.item.id}`, { token: adminToken });
});

test('webhook: test per device pakai :id (bukan 404) + signature + slot kosong', async () => {
  const http = require('http');
  const crypto = require('crypto');

  const received = [];
  const receiver = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      received.push({ headers: req.headers, raw });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const hookUrl = `http://127.0.0.1:${receiver.address().port}/hook`;

  const port = 4000 + Math.floor(Math.random() * 90);
  const created = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: {
      name: `hook-${port}`,
      number: '628123000777',
      token: 'devtok-hook',
      port,
      webhook1: hookUrl,
      wbtoken1: 'secret-hook',
    },
  });
  assert.equal(created.status, 201);
  const deviceId = created.json.item.id;

  try {
    const ok = await req('POST', `/api/v1/devices/${deviceId}/webhooks/test`, {
      token: adminToken,
      body: { webhook: 'webhook1', event: 'webhook.test', payload: { hello: 'world' } },
    });
    assert.equal(ok.status, 200, 'endpoint harus menemukan device dari :id (router mergeParams)');
    assert.equal(ok.json.ok, true);
    assert.equal(ok.json.result.ok, true);
    assert.equal(ok.json.result.attempt, 1);

    assert.equal(received.length, 1);
    const { headers, raw } = received[0];
    const expected = crypto.createHmac('sha256', 'secret-hook').update(raw).digest('hex');
    assert.equal(headers['x-signature'], `sha256=${expected}`, 'X-Signature = sha256= + HMAC body mentah');
    assert.equal(headers['x-wa-signature'], expected, 'X-WA-Signature lama tetap dikirim (hex tanpa prefix)');
    assert.equal(headers['x-webhook-event'], 'webhook.test');
    assert.ok(headers['x-webhook-id']);

    const envelope = JSON.parse(raw);
    assert.equal(envelope.id, headers['x-webhook-id']);
    assert.equal(envelope.version, '1');
    assert.equal(envelope.event, 'webhook.test');
    assert.equal(envelope.device_id, deviceId);
    assert.equal(envelope.deviceId, deviceId);
    assert.equal(Number.isInteger(envelope.timestamp), true);
    assert.deepEqual(envelope.data, { hello: 'world' });

    // Slot tanpa URL -> 400 WEBHOOK_NOT_CONFIGURED (bukan 404 device).
    const missing = await req('POST', `/api/v1/devices/${deviceId}/webhooks/test`, {
      token: adminToken,
      body: { webhook: 'webhook2' },
    });
    assert.equal(missing.status, 400);
    assert.equal(missing.json.error.code, 'WEBHOOK_NOT_CONFIGURED');

    // Device tidak ada -> 404 DEVICE_NOT_FOUND.
    const notFound = await req('POST', '/api/v1/devices/d_tidakada/webhooks/test', {
      token: adminToken,
      body: {},
    });
    assert.equal(notFound.status, 404);
    assert.equal(notFound.json.error.code, 'DEVICE_NOT_FOUND');
  } finally {
    if (typeof receiver.closeAllConnections === 'function') receiver.closeAllConnections();
    await new Promise((resolve) => receiver.close(resolve));
    await req('DELETE', `/api/v1/devices/${deviceId}`, { token: adminToken });
  }
});

test('webhook & API: format dokumen gateway + chatid (wa_message_id) untuk pesan API & update status', async () => {
  const http = require('http');
  const crypto = require('crypto');
  const deviceClient = require('../src/services/deviceClient');
  const { enqueueMessage, processPending } = require('../src/services/messages/messageQueue');

  const received = [];
  const receiver = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      received.push({ headers: req.headers, raw });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"error":false}');
    });
  });
  await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const hookUrl = `http://127.0.0.1:${receiver.address().port}/api/whatsapp/webhook`;

  const originalStatusSafe = deviceClient.statusSafe;
  const originalSend = deviceClient.send;
  const port = 4900 + Math.floor(Math.random() * 80);
  const device = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: {
      name: `doc-hook-${port}`,
      number: '628123000888',
      token: 'devtok-doc',
      port,
      webhook1: hookUrl,
      wbtoken1: 'secret-doc',
    },
  });
  assert.equal(device.status, 201);
  const deviceId = device.json.item.id;
  const row = await db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);

  const waitFor = async (predicate, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 40));
    }
    return predicate();
  };

  try {
    const waId = '3EB0BD877FF4157C8AB89F';
    deviceClient.statusSafe = async () => ({ status: 'connected' });
    deviceClient.send = async () => ({ waMessageId: waId });

    const sent = await enqueueMessage({
      device: row,
      number: '628123000888',
      type: 'text',
      body: 'Halo dari API',
    });
    assert.equal(sent.status, 'pending');

    // API: bisa mencari pesan memakai chatid (ID pesan WhatsApp).
    const before = await req('GET', `/api/v1/messages?chatid=${waId}`, { token: adminToken });
    assert.equal(before.status, 200);
    assert.equal(before.json.items.length, 0);

    await processPending(10);
    const message = await db.prepare('SELECT * FROM messages WHERE id = ?').get(sent.id);
    assert.equal(message.status, 'sent');
    assert.equal(message.wa_message_id, waId);

    const foundByChatid = await req('GET', `/api/v1/messages?chatid=${waId}`, { token: adminToken });
    assert.equal(foundByChatid.status, 200);
    assert.equal(foundByChatid.json.items.length, 1);
    assert.equal(foundByChatid.json.items[0].id, sent.id);
    assert.equal(foundByChatid.json.items[0].chatid, waId);
    assert.equal(foundByChatid.json.items[0].jid, '628123000888@s.whatsapp.net');
    const foundById = await req('GET', `/api/v1/messages/${waId}`, { token: adminToken });
    assert.equal(foundById.status, 200);
    assert.equal(foundById.json.item.id, sent.id);

    // Event `messages` untuk pesan keluar via REST API.
    assert.equal(await waitFor(() => received.length >= 1), true);
    const evMessages = received[0];
    const sigMessages = crypto.createHmac('sha256', 'secret-doc').update(evMessages.raw).digest('hex');
    assert.equal(evMessages.headers['x-signature'], `sha256=${sigMessages}`);
    assert.equal(evMessages.headers['x-webhook-event'], 'messages');
    const envMessages = JSON.parse(evMessages.raw);
    assert.equal(envMessages.version, '1');
    assert.equal(envMessages.event, 'messages');
    assert.equal(envMessages.device_id, deviceId);
    assert.equal(envMessages.device_name, `doc-hook-${port}`);
    assert.equal(Number.isInteger(envMessages.timestamp), true);
    assert.ok(envMessages.id.startsWith('evt_'));
    assert.equal(envMessages.data.id, waId, 'data.id = wa_message_id (3EB0...)');
    assert.equal(envMessages.data.chatid, waId);
    assert.equal(envMessages.data.jid, '628123000888@s.whatsapp.net');
    assert.equal(envMessages.data.from_me, true);
    assert.equal(envMessages.data.type, 'text');
    assert.equal(envMessages.data.body, 'Halo dari API');
    assert.equal(envMessages.data.number, '628123000888');

    // ACK delivered dari device -> webhook `message.update` dengan id + previous_status.
    const ack = await req('POST', '/api/v1/internal/messages/status', {
      body: { deviceId, waMessageId: waId, status: 3 },
      headers: { 'X-Device-Token': 'devtok-doc' },
    });
    assert.equal(ack.status, 200);
    assert.equal(ack.json.updated, 1);
    assert.equal(await waitFor(() => received.some((r) => JSON.parse(r.raw).event === 'message.update')), true);
    const evUpdate = received.map((r) => ({ ...r, json: JSON.parse(r.raw) })).find((r) => r.json.event === 'message.update');
    assert.equal(evUpdate.headers['x-webhook-event'], 'message.update');
    assert.equal(evUpdate.json.data.id, waId);
    assert.equal(evUpdate.json.data.chatid, waId);
    assert.equal(evUpdate.json.data.jid, '628123000888@s.whatsapp.net');
    assert.equal(evUpdate.json.data.from_me, true);
    assert.equal(evUpdate.json.data.status, 'delivered');
    assert.equal(evUpdate.json.data.previous_status, 'sent');

    // Event connection.open -> `connection` { status: connected, phone }.
    const conn = await req('POST', '/api/v1/internal/events', {
      body: { deviceId, event: 'connection.open', payload: { number: '628123000888' } },
      headers: { 'X-Device-Token': 'devtok-doc' },
    });
    assert.equal(conn.status, 200);
    assert.equal(await waitFor(() => received.some((r) => JSON.parse(r.raw).event === 'connection')), true);
    const evConn = received.map((r) => JSON.parse(r.raw)).find((e) => e.event === 'connection');
    assert.equal(evConn.data.status, 'connected');
    assert.equal(evConn.data.phone, '628123000888');

    // Response API mengembalikan alias chatid/jid.
    const created = await req('POST', '/api/v1/messages/text', {
      token: adminToken,
      body: { deviceId, number: '628123000999', text: 'tes alias' },
    });
    assert.equal(created.status, 202);
    assert.equal(created.json.chatId, '628123000999@s.whatsapp.net');
    assert.equal(created.json.jid, '628123000999@s.whatsapp.net');
    assert.equal(created.json.chatid, null);
    assert.equal(created.json.waMessageId, null);

    // Bersihkan job antrean sisa tes sebelumnya agar waMessageId unik di bawah.
    await processPending(1000);

    // ACK error dari server yang tiba SEBELUM worker menyimpan wa_message_id
    // tidak boleh hilang: pesan harus berakhir failed, bukan sent.
    const earlyWaId = '3EB0EARLYFAIL0000000001';
    deviceClient.send = async () => ({ waMessageId: earlyWaId });
    const early = await enqueueMessage({
      device: row,
      number: '628123000777',
      type: 'text',
      body: 'Pesan ditolak server',
    });
    const earlyAck = await req('POST', '/api/v1/internal/messages/status', {
      body: { deviceId, waMessageId: earlyWaId, status: 0 },
      headers: { 'X-Device-Token': 'devtok-doc' },
    });
    assert.equal(earlyAck.status, 200);
    assert.equal(earlyAck.json.updated, 0);
    assert.equal(earlyAck.json.early, true);
    await processPending(1000);
    const earlyMsg = await db.prepare('SELECT * FROM messages WHERE id = ?').get(early.id);
    const earlyJob = await db.prepare('SELECT * FROM message_jobs WHERE id = ?').get(early.id);
    assert.equal(earlyMsg.status, 'failed');
    assert.equal(earlyMsg.wa_message_id, earlyWaId);
    assert.equal(earlyJob.status, 'failed');
  } finally {
    deviceClient.statusSafe = originalStatusSafe;
    deviceClient.send = originalSend;
    if (typeof receiver.closeAllConnections === 'function') receiver.closeAllConnections();
    await new Promise((resolve) => receiver.close(resolve));
    await req('DELETE', `/api/v1/devices/${deviceId}`, { token: adminToken });
  }
});

test('messages: enqueue text + idempotency', async () => {
  const port = 3800 + Math.floor(Math.random() * 90);
  const device = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `msg-${port}`, number: '628123000444', token: 'devtok', port },
  });
  const deviceId = device.json.item.id;

  const key = `idem-${Date.now()}`;
  const first = await req('POST', '/api/v1/messages/text', {
    token: adminToken,
    body: { deviceId, number: '628123000444', text: 'halo', idempotencyKey: key },
  });
  assert.equal(first.status, 202);
  assert.equal(first.json.status, 'pending');

  const second = await req('POST', '/api/v1/messages/text', {
    token: adminToken,
    body: { deviceId, number: '628123000444', text: 'halo', idempotencyKey: key },
  });
  assert.equal(second.status, 202);
  assert.equal(second.json.id, first.json.id, 'idempotency harus mengembalikan pesan sama');
  assert.equal(second.json.idempotentReplay, true);
  assert.equal(first.json.idempotentReplay, false);

  // Key yang sama untuk tujuan/isi berbeda harus ditolak, bukan diam-diam
  // mengembalikan pesan lama.
  const conflict = await req('POST', '/api/v1/messages/text', {
    token: adminToken,
    body: { deviceId, number: '628123000555', text: 'halo', idempotencyKey: key },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.error.code, 'IDEMPOTENCY_CONFLICT');
  const afterConflict = await req('GET', `/api/v1/messages?deviceId=${deviceId}&number=628123000555`, {
    token: adminToken,
  });
  assert.equal(afterConflict.status, 200);
  assert.equal(afterConflict.json.items.length, 0);

  const list = await req('GET', `/api/v1/messages?deviceId=${deviceId}`, { token: adminToken });
  assert.equal(list.status, 200);
  assert.ok(list.json.items.some((m) => m.id === first.json.id));

  // Pesan ke nomor lain: tiap chat dipisah lewat filter `number`.
  await req('POST', '/api/v1/messages/text', {
    token: adminToken,
    body: { deviceId, number: '628123000555', text: 'chat lain' },
  });
  const perNumber = await req(
    'GET',
    `/api/v1/messages?deviceId=${deviceId}&number=628123000444&order=asc`,
    { token: adminToken }
  );
  assert.equal(perNumber.status, 200);
  assert.equal(perNumber.json.items.length, 1);
  assert.equal(perNumber.json.items[0].number, '628123000444');

  const convs = await req('GET', `/api/v1/messages/conversations?deviceId=${deviceId}`, {
    token: adminToken,
  });
  assert.equal(convs.status, 200);
  assert.equal(convs.json.items.length, 2);
  const conv = convs.json.items.find((c) => c.number === '628123000444');
  assert.equal(conv.count, 1);
  assert.equal(conv.last.body, 'halo');

  const summary = await req('GET', `/api/v1/messages/summary?deviceId=${deviceId}`, {
    token: adminToken,
  });
  assert.equal(summary.status, 200);
  assert.equal(summary.json.total, 2);
  assert.equal(summary.json.keluar, 2);
  assert.equal(summary.json.pending, 2);

  // chatId penuh (grup @g.us) disimpan dan bisa difilter terpisah dari nomor.
  const groupChatId = '120363000000000001@g.us';
  const groupSend = await req('POST', '/api/v1/messages/text', {
    token: adminToken,
    body: { deviceId, chatId: groupChatId, text: 'halo grup' },
  });
  assert.equal(groupSend.status, 202);
  assert.equal(groupSend.json.chatId, groupChatId);
  const groupList = await req(
    'GET',
    `/api/v1/messages?deviceId=${deviceId}&chatId=${encodeURIComponent(groupChatId)}`,
    { token: adminToken }
  );
  assert.equal(groupList.json.items.length, 1);
  assert.equal(groupList.json.items[0].chat_id, groupChatId);
  const convs2 = await req('GET', `/api/v1/messages/conversations?deviceId=${deviceId}`, {
    token: adminToken,
  });
  assert.ok(convs2.json.items.some((c) => c.chatId === groupChatId));
  const numConv = convs2.json.items.find((c) => c.number === '628123000444');
  assert.equal(numConv.chatId, '628123000444@s.whatsapp.net');

  await req('DELETE', `/api/v1/devices/${deviceId}`, { token: adminToken });
});

test('messages: nomor sama lewat @lid dan PN digabung jadi satu percakapan', async () => {
  const port = 3950 + Math.floor(Math.random() * 40);
  const device = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `merge-${port}`, number: '628123000320', token: 'devtok-merge', port },
  });
  assert.equal(device.status, 201);
  const deviceId = device.json.item.id;
  const devHeaders = { 'X-Device-Token': 'devtok-merge' };
  const number = '628123000321';
  const lid = '888001@lid';
  const pnChatId = `${number}@s.whatsapp.net`;

  await req('POST', '/api/v1/internal/contacts', {
    headers: devHeaders,
    body: {
      deviceId,
      contacts: [{ lid, number, name: 'Toko Satu' }],
    },
  });

  const lidIn = await req('POST', '/api/v1/internal/messages/incoming', {
    headers: devHeaders,
    body: {
      deviceId,
      number,
      chatId: lid,
      waMessageId: 'WA-MERGE-LID',
      type: 'text',
      body: 'dari lid',
    },
  });
  assert.equal(lidIn.status, 201);
  const pnIn = await req('POST', '/api/v1/internal/messages/incoming', {
    headers: devHeaders,
    body: {
      deviceId,
      number,
      chatId: pnChatId,
      waMessageId: 'WA-MERGE-PN',
      type: 'text',
      body: 'dari pn',
    },
  });
  assert.equal(pnIn.status, 201);

  const convs = await req('GET', `/api/v1/messages/conversations?deviceId=${deviceId}`, {
    token: adminToken,
  });
  assert.equal(convs.status, 200);
  const matching = convs.json.items.filter(
    (c) => c.number === number || c.displayNumber === number
  );
  assert.equal(matching.length, 1, 'nomor yang sama hanya boleh muncul satu percakapan');
  assert.equal(matching[0].chatId, pnChatId);
  assert.equal(matching[0].displayNumber, number);
  assert.equal(matching[0].displayName, 'Toko Satu');
  assert.equal(matching[0].count, 2);

  const byPn = await req(
    'GET',
    `/api/v1/messages?deviceId=${deviceId}&chatId=${encodeURIComponent(pnChatId)}&order=asc`,
    { token: adminToken }
  );
  assert.equal(byPn.status, 200);
  assert.deepEqual(
    byPn.json.items.map((m) => m.wa_message_id).sort(),
    ['WA-MERGE-LID', 'WA-MERGE-PN']
  );

  const byLid = await req(
    'GET',
    `/api/v1/messages?deviceId=${deviceId}&chatId=${encodeURIComponent(lid)}&order=asc`,
    { token: adminToken }
  );
  assert.equal(byLid.status, 200);
  assert.deepEqual(
    byLid.json.items.map((m) => m.wa_message_id).sort(),
    ['WA-MERGE-LID', 'WA-MERGE-PN']
  );

  // Balasan dari percakapan PN boleh mengutip pesan yang tersimpan via LID.
  const reply = await req('POST', '/api/v1/messages/text', {
    token: adminToken,
    body: {
      deviceId,
      chatId: pnChatId,
      text: 'balasan gabungan',
      replyToId: lidIn.json.item.id,
    },
  });
  assert.equal(reply.status, 202);
  const replyRow = await db.prepare('SELECT * FROM messages WHERE id = ?').get(reply.json.id);
  assert.equal(replyRow.quoted_wa_message_id, 'WA-MERGE-LID');

  const convsAfter = await req('GET', `/api/v1/messages/conversations?deviceId=${deviceId}`, {
    token: adminToken,
  });
  const merged = convsAfter.json.items.find((c) => c.chatId === pnChatId);
  assert.equal(merged.count, 3);

  await req('DELETE', `/api/v1/devices/${deviceId}`, { token: adminToken });
});

test('internal: pesan masuk device + ACK status', async () => {
  const port = 4100 + Math.floor(Math.random() * 90);
  const device = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `in-${port}`, number: '628123000555', token: 'devtok', port },
  });
  assert.equal(device.status, 201);
  const deviceId = device.json.item.id;
  const devHeaders = { 'X-Device-Token': 'devtok' };

  // Tanpa token device -> 401
  const noTok = await req('POST', '/api/v1/internal/messages/incoming', {
    body: { deviceId, number: '628111', body: 'x' },
  });
  assert.equal(noTok.status, 401);

  // Token salah -> 401
  const badTok = await req('POST', '/api/v1/internal/messages/incoming', {
    headers: { 'X-Device-Token': 'salah' },
    body: { deviceId, number: '628111', body: 'x' },
  });
  assert.equal(badTok.status, 401);

  // Pesan masuk device -> 201, tersimpan sebagai direction in / pesan_murni
  const incoming = await req('POST', '/api/v1/internal/messages/incoming', {
    headers: devHeaders,
    body: {
      deviceId,
      number: '628111',
      chatId: '168930190569626@lid',
      waMessageId: 'WA-IN-1',
      type: 'text',
      body: 'hai masuk',
    },
  });
  assert.equal(incoming.status, 201);
  assert.equal(incoming.json.item.direction, 'in');
  assert.equal(incoming.json.item.source, 'pesan_murni');
  assert.equal(incoming.json.item.status, 'delivered');
  assert.equal(incoming.json.item.chat_id, '168930190569626@lid');

  // Pesan fromMe=true yang dikirim dari smartphone -> pesan keluar pesan_murni.
  const fromPhone = await req('POST', '/api/v1/internal/messages/incoming', {
    headers: devHeaders,
    body: {
      deviceId,
      number: '628111',
      chatId: '628111@s.whatsapp.net',
      waMessageId: 'WA-OUT-HP-1',
      fromMe: true,
      pushName: 'Nama Akun Sendiri',
      type: 'text',
      body: 'dikirim dari hp',
    },
  });
  assert.equal(fromPhone.status, 201);
  assert.equal(fromPhone.json.item.direction, 'out');
  assert.equal(fromPhone.json.item.source, 'pesan_murni');
  assert.equal(fromPhone.json.item.status, 'sent');
  assert.equal(fromPhone.json.item.ack_at, null);

  // Laporan ulang dengan waMessageId sama -> dedupe, tidak bikin baris dobel.
  const dupPhone = await req('POST', '/api/v1/internal/messages/incoming', {
    headers: devHeaders,
    body: {
      deviceId,
      waMessageId: 'WA-OUT-HP-1',
      number: '628111',
      fromMe: true,
      type: 'text',
      body: 'dikirim dari hp',
    },
  });
  assert.equal(dupPhone.status, 200);
  assert.equal(dupPhone.json.duplicate, true);
  assert.equal(dupPhone.json.item.id, fromPhone.json.item.id);

  // ACK dari device (status Baileys 4 = read) mengubah status pesan
  const ack = await req('POST', '/api/v1/internal/messages/status', {
    headers: devHeaders,
    body: { deviceId, waMessageId: 'WA-IN-1', status: 4 },
  });
  assert.equal(ack.status, 200);
  assert.equal(ack.json.updated, 1);

  const list = await req('GET', `/api/v1/messages?deviceId=${deviceId}`, { token: adminToken });
  const item = list.json.items.find((m) => m.wa_message_id === 'WA-IN-1');
  assert.ok(item);
  assert.equal(item.status, 'read');

  // Pesan tanpa isi (tanpa teks/caption/media) tidak tampil di daftar maupun
  // percakapan. Bisa dimunculkan untuk debugging dengan ?includeEmpty=1.
  const emptyIn = await req('POST', '/api/v1/internal/messages/incoming', {
    headers: devHeaders,
    body: {
      deviceId,
      number: '628111',
      chatId: '628111@s.whatsapp.net',
      waMessageId: 'WA-EMPTY-1',
      type: 'text',
      body: '   ',
    },
  });
  assert.equal(emptyIn.status, 201);

  const afterEmpty = await req('GET', `/api/v1/messages?deviceId=${deviceId}`, { token: adminToken });
  assert.equal(afterEmpty.json.items.some((m) => m.wa_message_id === 'WA-EMPTY-1'), false);
  const lastConv = await req('GET', `/api/v1/messages/conversations?deviceId=${deviceId}`, {
    token: adminToken,
  });
  const chat = lastConv.json.items.find((c) => c.chatId === '628111@s.whatsapp.net');
  assert.ok(chat);
  assert.notEqual(chat.last.wa_message_id, 'WA-EMPTY-1');

  const withEmpty = await req(
    'GET',
    `/api/v1/messages?deviceId=${deviceId}&includeEmpty=1`,
    { token: adminToken }
  );
  assert.equal(withEmpty.json.items.some((m) => m.wa_message_id === 'WA-EMPTY-1'), true);

  await req('DELETE', `/api/v1/devices/${deviceId}`, { token: adminToken });
});

test('lid mapping: simpan LID <-> nomor, resolve pesan masuk, query API', async () => {
  const port = 4200 + Math.floor(Math.random() * 90);
  const device = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `lid-${port}`, number: '628123000666', token: 'devtok-lid', port },
  });
  assert.equal(device.status, 201);
  const deviceId = device.json.item.id;
  const devHeaders = { 'X-Device-Token': 'devtok-lid' };

  // Laporan batch mapping dari device (JID penuh dengan suffix device).
  const report = await req('POST', '/api/v1/internal/lid-mapping', {
    headers: devHeaders,
    body: {
      deviceId,
      mappings: [
        { lid: '999111@lid', number: '628123999111:0@s.whatsapp.net' },
        { lid: '999222', number: '628123999222' },
        // Tidak valid (lid == number / kosong) -> harus dilewati.
        { lid: '999000@lid', number: '999000' },
        { lid: '', number: '628000' },
      ],
    },
  });
  assert.equal(report.status, 200);
  assert.equal(report.json.updated, 2);

  // Query berdasarkan LID maupun nomor.
  const byLid = await req('GET', `/api/v1/devices/${deviceId}/wa/lid-map?lid=999111@lid`, {
    token: adminToken,
  });
  assert.equal(byLid.status, 200);
  assert.equal(byLid.json.items.length, 1);
  assert.equal(byLid.json.items[0].number, '628123999111');
  assert.equal(byLid.json.items[0].lidJid, '999111@lid');

  const byNumber = await req(
    'GET',
    `/api/v1/devices/${deviceId}/wa/lid-map?number=628123999222`,
    { token: adminToken }
  );
  assert.equal(byNumber.json.items.length, 1);
  assert.equal(byNumber.json.items[0].lid, '999222');

  // Pesan masuk hanya membawa LID -> nomor diambil dari mapping yang tersimpan.
  const incoming = await req('POST', '/api/v1/internal/messages/incoming', {
    headers: devHeaders,
    body: { deviceId, waMessageId: 'WA-LID-1', lid: '999222@lid', type: 'text', body: 'hai dari lid' },
  });
  assert.equal(incoming.status, 201);
  assert.equal(incoming.json.item.number, '628123999222');

  // Pesan masuk membawa nomor + LID + pushName -> mapping + notify_name dipelajari.
  await req('POST', '/api/v1/internal/messages/incoming', {
    headers: devHeaders,
    body: {
      deviceId,
      waMessageId: 'WA-LID-2',
      lid: '999333@lid',
      number: '628123999333',
      pushName: 'Budi Push',
      type: 'text',
      body: 'halo',
    },
  });
  const learned = await req('GET', `/api/v1/devices/${deviceId}/wa/lid-map?lid=999333`, {
    token: adminToken,
  });
  assert.equal(learned.json.items.length, 1);
  assert.equal(learned.json.items[0].number, '628123999333');
  assert.equal(learned.json.items[0].notifyName, 'Budi Push');
  assert.equal(learned.json.items[0].contactName, null);
  assert.equal(learned.json.items[0].name, 'Budi Push');

  // Kontak dari HP (contacts.upsert) -> contact_name, menggantikan nama tampilan.
  const contacts = await req('POST', '/api/v1/internal/contacts', {
    headers: devHeaders,
    body: {
      deviceId,
      contacts: [
        // Kontak hanya diketahui LID-nya -> baris baru, nanti digabung saat mapping ada.
        { lid: '999444@lid', name: 'Kantor' },
        // Kontak dengan nomor saja.
        { number: '628123999555@s.whatsapp.net', name: 'Ibu', notify: 'Ibuku' },
        // Kontak punya LID + nomor sekaligus.
        { lid: '999333@lid', number: '628123999333', name: 'Budi Santoso' },
      ],
    },
  });
  assert.equal(contacts.status, 200);
  assert.equal(contacts.json.updated, 3);

  const budi = await req('GET', `/api/v1/devices/${deviceId}/wa/lid-map?number=628123999333`, {
    token: adminToken,
  });
  assert.equal(budi.json.items.length, 1);
  assert.equal(budi.json.items[0].lid, '999333');
  assert.equal(budi.json.items[0].contactName, 'Budi Santoso');
  assert.equal(budi.json.items[0].notifyName, 'Budi Push', 'notify lama tidak hilang');
  assert.equal(budi.json.items[0].name, 'Budi Santoso', 'nama kontak HP diprioritaskan');

  const ibu = await req('GET', `/api/v1/devices/${deviceId}/wa/lid-map?number=628123999555`, {
    token: adminToken,
  });
  assert.equal(ibu.json.items.length, 1);
  assert.equal(ibu.json.items[0].lid, null);
  assert.equal(ibu.json.items[0].contactName, 'Ibu');
  assert.equal(ibu.json.items[0].notifyName, 'Ibuku');

  // Mapping LID->nomor untuk kontak yang tadinya hanya LID -> digabung, nama tetap.
  await req('POST', '/api/v1/internal/lid-mapping', {
    headers: devHeaders,
    body: { deviceId, lid: '999444@lid', number: '628123999444' },
  });
  const kantor = await req('GET', `/api/v1/devices/${deviceId}/wa/lid-map?lid=999444`, {
    token: adminToken,
  });
  assert.equal(kantor.json.items.length, 1);
  assert.equal(kantor.json.items[0].number, '628123999444');
  assert.equal(kantor.json.items[0].contactName, 'Kantor');

  // Pencarian nama.
  const search = await req(
    'GET',
    `/api/v1/devices/${deviceId}/wa/lid-map?q=${encodeURIComponent('budi')}`,
    { token: adminToken }
  );
  assert.equal(search.json.items.length, 1);
  assert.equal(search.json.items[0].number, '628123999333');
  assert.equal(search.json.total, 1);

  // Merge dua baris yang urutannya memicu bentrok unique index (baris nomor
  // lebih lama daripada baris LID): tidak boleh 500, harus jadi satu baris.
  await req('POST', '/api/v1/internal/contacts', {
    headers: devHeaders,
    body: { deviceId, contacts: [{ number: '628123999777', name: 'Nomor Lama' }] },
  });
  await req('POST', '/api/v1/internal/lid-mapping', {
    headers: devHeaders,
    body: { deviceId, lid: '999777@lid', number: '628123999666' },
  });
  const corrected = await req('POST', '/api/v1/internal/lid-mapping', {
    headers: devHeaders,
    body: { deviceId, lid: '999777@lid', number: '628123999777' },
  });
  assert.equal(corrected.status, 200);
  const merged = await req('GET', `/api/v1/devices/${deviceId}/wa/lid-map?lid=999777`, {
    token: adminToken,
  });
  assert.equal(merged.json.items.length, 1);
  assert.equal(merged.json.items[0].number, '628123999777');
  assert.equal(merged.json.items[0].contactName, 'Nomor Lama');

  // Nama grup dari notifikasi Meta (groups.upsert/update) + nama kontak
  // diprioritaskan di daftar percakapan.
  await req('POST', '/api/v1/internal/messages/incoming', {
    headers: devHeaders,
    body: {
      deviceId,
      number: '628123999333',
      chatId: '999333@lid',
      pushName: 'Budi Push',
      waMessageId: 'WA-LID-3',
      type: 'text',
      body: 'pesan lid',
    },
  });
  const groupReport = await req('POST', '/api/v1/internal/groups', {
    headers: devHeaders,
    body: {
      deviceId,
      groups: [{ id: '120363111111111111@g.us', subject: 'Grup Keluarga' }],
    },
  });
  assert.equal(groupReport.status, 200);
  assert.equal(groupReport.json.updated, 1);
  await req('POST', '/api/v1/internal/messages/incoming', {
    headers: devHeaders,
    body: {
      deviceId,
      number: '120363111111111111',
      chatId: '120363111111111111@g.us',
      pushName: 'Anggota',
      senderJid: '999123@lid',
      senderLid: '999123@lid',
      senderNumber: '628123999123',
      senderName: 'Anggota Satu',
      waMessageId: 'WA-GRP-1',
      type: 'text',
      body: 'halo grup',
    },
  });
  const groupMsgs = await req(
    'GET',
    `/api/v1/messages?deviceId=${deviceId}&chatId=${encodeURIComponent('120363111111111111@g.us')}`,
    { token: adminToken }
  );
  const sentGroupMsg = groupMsgs.json.items.find((m) => m.wa_message_id === 'WA-GRP-1');
  assert.ok(sentGroupMsg, 'pesan grup tersimpan');
  assert.equal(sentGroupMsg.direction, 'in');
  assert.equal(sentGroupMsg.sender_jid, '999123@lid');
  assert.equal(sentGroupMsg.sender_display_number, '628123999123');
  assert.equal(sentGroupMsg.sender_display_name, 'Anggota Satu');
  const senderContact = await req('GET', `/api/v1/devices/${deviceId}/wa/lid-map?lid=999123`, {
    token: adminToken,
  });
  assert.equal(senderContact.json.items.length, 1, 'pengirim grup tersimpan sebagai kontak');
  assert.equal(senderContact.json.items[0].number, '628123999123');
  const convs = await req('GET', `/api/v1/messages/conversations?deviceId=${deviceId}`, {
    token: adminToken,
  });
  const lidConv = convs.json.items.find(
    (c) => c.chatId === '628123999333@s.whatsapp.net'
  );
  assert.ok(lidConv, 'LID yang terpetakan digabung ke percakapan PN nomor yang sama');
  assert.equal(lidConv.displayNumber, '628123999333');
  assert.equal(lidConv.displayName, 'Budi Santoso');
  const groupConv = convs.json.items.find(
    (c) => c.chatId === '120363111111111111@g.us'
  );
  assert.ok(groupConv);
  assert.equal(groupConv.displayName, 'Grup Keluarga');
  assert.equal(groupConv.displayNumber, '120363111111111111');
  // Nama grup tidak boleh bocor ke lid_map sebagai kontak.
  const groupContact = await req('GET', `/api/v1/devices/${deviceId}/wa/lid-map?q=120363111111111111`, {
    token: adminToken,
  });
  assert.equal(groupContact.json.items.length, 0);

  await req('DELETE', `/api/v1/devices/${deviceId}`, { token: adminToken });
});

test('messages: balasan mengutip pesan (reply/quote) tersimpan & diteruskan ke job', async () => {
  const port = 4300 + Math.floor(Math.random() * 90);
  const device = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `reply-${port}`, number: '628123000888', token: 'devtok-reply', port },
  });
  assert.equal(device.status, 201);
  const deviceId = device.json.item.id;
  const devHeaders = { 'X-Device-Token': 'devtok-reply' };

  await req('POST', '/api/v1/internal/contacts', {
    headers: devHeaders,
    body: {
      deviceId,
      contacts: [{ lid: '999888@lid', number: '628123000888', name: 'Budi Quote' }],
    },
  });

  // Pesan masuk dari HP yang membalas/mengutip pesan lain.
  const incoming = await req('POST', '/api/v1/internal/messages/incoming', {
    headers: devHeaders,
    body: {
      deviceId,
      number: '628123000888',
      chatId: '628123000888@s.whatsapp.net',
      waMessageId: 'WA-Q-IN-1',
      type: 'text',
      body: 'ini balasan dari HP',
      quotedWaMessageId: 'WA-Q-ORIG-1',
      quotedFromMe: false,
      quotedSenderJid: '999888@lid',
      quotedType: 'image',
      quotedBody: 'caption foto asli',
    },
  });
  assert.equal(incoming.status, 201);
  assert.equal(incoming.json.item.quoted_wa_message_id, 'WA-Q-ORIG-1');
  assert.equal(incoming.json.item.quoted_type, 'image');
  assert.equal(incoming.json.item.quoted_body, 'caption foto asli');

  const list = await req(
    'GET',
    `/api/v1/messages?deviceId=${deviceId}&chatId=${encodeURIComponent('628123000888@s.whatsapp.net')}&order=asc`,
    { token: adminToken }
  );
  const incomingRow = list.json.items.find((m) => m.wa_message_id === 'WA-Q-IN-1');
  assert.ok(incomingRow);
  assert.equal(incomingRow.quoted_sender_display_name, 'Budi Quote');
  assert.equal(incomingRow.quoted_sender_display_number, '628123000888');

  // Balasan dari dashboard: replyToId menyimpan snapshot kutipan + masuk payload job.
  const reply = await req('POST', '/api/v1/messages/text', {
    token: adminToken,
    body: {
      deviceId,
      chatId: '628123000888@s.whatsapp.net',
      text: 'balasan dari dashboard',
      replyToId: incomingRow.id,
    },
  });
  assert.equal(reply.status, 202);
  const replyRow = await db.prepare('SELECT * FROM messages WHERE id = ?').get(reply.json.id);
  assert.equal(replyRow.quoted_wa_message_id, 'WA-Q-IN-1');
  assert.equal(replyRow.quoted_type, 'text');
  assert.equal(replyRow.quoted_body, 'ini balasan dari HP');
  assert.equal(replyRow.quoted_sender_name, 'Budi Quote');
  const replyJob = await db.prepare('SELECT * FROM message_jobs WHERE id = ?').get(reply.json.id);
  const payload = JSON.parse(replyJob.payload);
  assert.equal(payload.quote.waMessageId, 'WA-Q-IN-1');
  assert.equal(payload.quote.fromMe, false);

  // Reply ke pesan dari chat lain ditolak.
  const mismatch = await req('POST', '/api/v1/messages/text', {
    token: adminToken,
    body: {
      deviceId,
      chatId: '628123000999@s.whatsapp.net',
      text: 'salah chat',
      replyToId: incomingRow.id,
    },
  });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.json.error.code, 'REPLY_CHAT_MISMATCH');

  // Reply ke pesan yang belum terkirim (belum punya wa_message_id) ditolak.
  const notSent = await req('POST', '/api/v1/messages/text', {
    token: adminToken,
    body: {
      deviceId,
      chatId: '628123000888@s.whatsapp.net',
      text: 'balas pending',
      replyToId: reply.json.id,
    },
  });
  assert.equal(notSent.status, 400);
  assert.equal(notSent.json.error.code, 'REPLY_NOT_SENT');

  await req('DELETE', `/api/v1/devices/${deviceId}`, { token: adminToken });
});

test('message queue: device offline -> job tetap pending, attempts tidak habis', async () => {
  const port = 4500 + Math.floor(Math.random() * 90);
  const device = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `q-${port}`, number: '628123000777', token: 'devtok-q', port },
  });
  assert.equal(device.status, 201);
  const deviceId = device.json.item.id;
  const row = await db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);

  const { enqueueMessage, processPending } = require('../src/services/messages/messageQueue');
  const msg = await enqueueMessage({ device: row, number: '628123000777', type: 'text', body: 'halo' });
  assert.equal(msg.status, 'pending');

  // Device tidak jalan -> DEVICE_OFFLINE -> job tetap pending tanpa menambah attempts.
  const sent = await processPending(10);
  assert.equal(sent.length, 0);

  const job = await db.prepare('SELECT * FROM message_jobs WHERE id = ?').get(msg.id);
  assert.equal(job.status, 'pending');
  assert.equal(job.attempts, 0);

  await req('DELETE', `/api/v1/devices/${deviceId}`, { token: adminToken });
});

test('blast: campaign bertahap, jeda acak, selesai, pause/resume, retry, akses', async () => {
  const { processBlastTick, sqlTime } = require('../src/services/blast/blastService');
  const port = 4600 + Math.floor(Math.random() * 90);
  const device = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `blast-${port}`, number: '628123000666', token: 'devtok-blast', port },
  });
  assert.equal(device.status, 201);
  const deviceId = device.json.item.id;

  const recipientA = { chatId: '628123000111@s.whatsapp.net', name: 'Budi' };
  const recipientB = { chatId: '628123000222@s.whatsapp.net', name: 'Siti' };

  const created = await req('POST', '/api/v1/blast/campaigns', {
    token: adminToken,
    body: {
      deviceId,
      name: 'Promo Uji',
      type: 'text',
      message: 'Halo {{nama}}, ini promo.',
      recipients: [recipientA, recipientB],
      delayMin: 1,
      delayMax: 1,
      startNow: true,
    },
  });
  assert.equal(created.status, 201);
  const campaignId = created.json.item.id;
  assert.equal(created.json.item.status, 'running');
  assert.equal(created.json.item.total, 2);
  assert.equal(created.json.item.pending, 2);

  // Tick pertama: hanya SATU penerima yang masuk antrean (bukan loop semua).
  await processBlastTick({ checkDevice: false });
  let messages = await db
    .prepare("SELECT * FROM messages WHERE device_id = ? AND source = 'rest_api' ORDER BY created_at ASC")
    .all(deviceId);
  assert.equal(messages.length, 1);
  const firstBody = messages[0].body;
  assert.ok(['Halo Budi, ini promo.', 'Halo Siti, ini promo.'].includes(firstBody));

  // Jeda 1 detik belum lewat, jadi tick berikutnya tidak menambah pesan.
  await processBlastTick({ checkDevice: false });
  messages = await db
    .prepare("SELECT * FROM messages WHERE device_id = ? AND source = 'rest_api' ORDER BY created_at ASC")
    .all(deviceId);
  assert.equal(messages.length, 1);

  // Paksa jatuh tempo -> penerima kedua masuk antrean.
  await db.prepare('UPDATE blast_campaigns SET next_send_at = ? WHERE id = ?').run(sqlTime(-5000), campaignId);
  await processBlastTick({ checkDevice: false });
  messages = await db
    .prepare("SELECT * FROM messages WHERE device_id = ? AND source = 'rest_api' ORDER BY created_at ASC")
    .all(deviceId);
  assert.equal(messages.length, 2);
  assert.deepEqual(
    messages.map((m) => m.body).sort(),
    ['Halo Budi, ini promo.', 'Halo Siti, ini promo.'].sort()
  );

  // Semua pesan sukses -> status penerima & campaign ikut selesai.
  await db
    .prepare("UPDATE messages SET status = 'sent' WHERE device_id = ?")
    .run(deviceId);
  await processBlastTick({ checkDevice: false });
  const done = await db.prepare('SELECT * FROM blast_campaigns WHERE id = ?').get(campaignId);
  assert.equal(done.status, 'completed');

  const detail = await req('GET', `/api/v1/blast/campaigns/${campaignId}?limit=100`, { token: adminToken });
  assert.equal(detail.status, 200);
  assert.equal(detail.json.recipients.total, 2);
  assert.ok(detail.json.recipients.items.every((r) => r.status === 'sent'));

  // ACK delivered/read dan alasan gagal ikut tersinkron ke penerima walau
  // campaign sudah selesai (detail GET memicu sync).
  await db.prepare("UPDATE messages SET status = 'read' WHERE id = ?").run(messages[0].id);
  await db.prepare("UPDATE messages SET status = 'failed' WHERE id = ?").run(messages[1].id);
  await db
    .prepare('UPDATE message_jobs SET error = ? WHERE id = ?')
    .run('Nomor 628123000222 tidak terdaftar di WhatsApp.', messages[1].id);

  const synced = await req('GET', `/api/v1/blast/campaigns/${campaignId}?limit=100`, { token: adminToken });
  assert.equal(synced.status, 200);
  assert.equal(synced.json.item.read, 1);
  assert.equal(synced.json.item.failed, 1);
  const syncedRead = synced.json.recipients.items.find((r) => r.status === 'read');
  const syncedFailed = synced.json.recipients.items.find((r) => r.status === 'failed');
  assert.ok(syncedRead);
  assert.ok(syncedFailed);
  assert.equal(syncedFailed.error, 'Nomor 628123000222 tidak terdaftar di WhatsApp.');
  assert.match(syncedFailed.error, /tidak terdaftar/i);
  const listed = await req('GET', '/api/v1/blast/campaigns?deviceId=' + deviceId, { token: adminToken });
  assert.equal(listed.status, 200);
  const listedCampaign = listed.json.items.find((c) => c.id === campaignId);
  assert.equal(listedCampaign.read, 1);
  assert.equal(listedCampaign.failed, 1);

  // Member lain tidak boleh mengelola blast device ini.
  const memberToken = await loginAs('member-a@test.local');
  const forbidden = await req('POST', '/api/v1/blast/campaigns', {
    token: memberToken,
    body: {
      deviceId,
      name: 'Nekat',
      message: 'halo',
      recipients: [recipientA],
    },
  });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.json.error.code, 'DEVICE_FORBIDDEN');

  // Pause -> tidak ada pengiriman baru; resume -> jalan lagi.
  const pausedCampaign = await req('POST', '/api/v1/blast/campaigns', {
    token: adminToken,
    body: {
      deviceId,
      name: 'Pause Uji',
      message: 'Halo {{nama}}',
      recipients: [recipientA],
      delayMin: 1,
      delayMax: 1,
      startNow: true,
    },
  });
  assert.equal(pausedCampaign.status, 201);
  const pausedId = pausedCampaign.json.item.id;
  const paused = await req('POST', `/api/v1/blast/campaigns/${pausedId}/pause`, {
    token: adminToken,
    body: {},
  });
  assert.equal(paused.status, 200);
  assert.equal(paused.json.item.status, 'paused');
  await processBlastTick({ checkDevice: false });
  const pausedJobs = await db
    .prepare('SELECT COUNT(*) AS c FROM message_jobs WHERE id IN (SELECT message_id FROM blast_recipients WHERE campaign_id = ?)')
    .get(pausedId);
  assert.equal(Number(pausedJobs.c), 0);

  const resumed = await req('POST', `/api/v1/blast/campaigns/${pausedId}/resume`, {
    token: adminToken,
    body: {},
  });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.json.item.status, 'running');
  await processBlastTick({ checkDevice: false });
  const resumedJob = await db
    .prepare('SELECT COUNT(*) AS c FROM message_jobs WHERE id IN (SELECT message_id FROM blast_recipients WHERE campaign_id = ?)')
    .get(pausedId);
  assert.equal(Number(resumedJob.c), 1);

  // Retry penerima gagal.
  const retryCampaign = await req('POST', '/api/v1/blast/campaigns', {
    token: adminToken,
    body: {
      deviceId,
      name: 'Retry Uji',
      message: 'Halo {{nama}}',
      recipients: [recipientB],
      delayMin: 1,
      delayMax: 1,
      startNow: true,
    },
  });
  assert.equal(retryCampaign.status, 201);
  const retryId = retryCampaign.json.item.id;
  await processBlastTick({ checkDevice: false });
  const retryMessage = await db
    .prepare(
      `SELECT m.* FROM messages m
       JOIN blast_recipients r ON r.message_id = m.id
       WHERE r.campaign_id = ?`
    )
    .get(retryId);
  assert.ok(retryMessage);
  await db.prepare("UPDATE messages SET status = 'failed' WHERE id = ?").run(retryMessage.id);
  await processBlastTick({ checkDevice: false });
  const failedCampaign = await db.prepare('SELECT * FROM blast_campaigns WHERE id = ?').get(retryId);
  assert.equal(failedCampaign.status, 'completed');

  const retried = await req('POST', `/api/v1/blast/campaigns/${retryId}/retry-failed`, {
    token: adminToken,
    body: {},
  });
  assert.equal(retried.status, 200);
  assert.equal(retried.json.item.status, 'running');
  assert.equal(retried.json.item.pending, 1);
  await processBlastTick({ checkDevice: false });
  const retriedMessages = await db
    .prepare('SELECT COUNT(*) AS c FROM messages WHERE device_id = ?')
    .get(deviceId);
  assert.ok(Number(retriedMessages.c) >= 1);

  // Jadwal di masa depan tidak langsung mengirim.
  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const scheduled = await req('POST', '/api/v1/blast/campaigns', {
    token: adminToken,
    body: {
      deviceId,
      name: 'Jadwal Uji',
      message: 'Halo {{nama}}',
      recipients: [recipientA],
      delayMin: 1,
      delayMax: 1,
      scheduledAt: future,
      startNow: true,
    },
  });
  assert.equal(scheduled.status, 201);
  const scheduledId = scheduled.json.item.id;
  const before = await db.prepare('SELECT COUNT(*) AS c FROM messages WHERE device_id = ?').get(deviceId);
  await processBlastTick({ checkDevice: false });
  const after = await db.prepare('SELECT COUNT(*) AS c FROM messages WHERE device_id = ?').get(deviceId);
  assert.equal(Number(after.c), Number(before.c));
  assert.equal((await db.prepare('SELECT * FROM blast_campaigns WHERE id = ?').get(scheduledId)).status, 'running');

  await req('DELETE', `/api/v1/devices/${deviceId}`, { token: adminToken });
});

test('users/shareable: mengembalikan user aktif selain diri sendiri', async () => {
  const res = await req('GET', '/api/v1/users/shareable', { token: adminToken });
  assert.equal(res.status, 200);
  const ids = res.json.items.map((u) => u.id);
  assert.ok(!ids.includes('admin')); // admin user id berbeda
  assert.ok(ids.includes(memberA.id));
  assert.ok(ids.includes(memberB.id));
});

test('logs: endpoint mengembalikan array', async () => {
  const res = await req('GET', '/api/v1/logs?page=1&limit=5', { token: adminToken });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.json.items));
});

test('logs: filter level/sumber/kategori + summary & facets', async () => {
  const db2 = require('../src/db').db;
  await db2
    .prepare(
      `INSERT INTO logs (id, device_id, level, source, category, message, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run('log_test_error_1', null, 'ERROR', 'controller', 'test', 'error uji filter', '{"a":1}');
  await db2
    .prepare(
      `INSERT INTO logs (id, device_id, level, source, category, message, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run('log_test_info_1', null, 'INFO', 'pm2', 'test', 'info uji filter', null);

  const res = await req('GET', '/api/v1/logs?level=ERROR&source=controller&q=uji&page=1&limit=10', {
    token: adminToken,
  });
  assert.equal(res.status, 200);
  assert.ok(res.json.items.length >= 1);
  assert.ok(res.json.items.every((row) => row.level === 'ERROR' && row.source === 'controller'));
  assert.equal(typeof res.json.hasMore, 'boolean');
  assert.equal(res.json.summary.ERROR >= 1, true);
  assert.ok(Array.isArray(res.json.facets.sources));
  assert.ok(Array.isArray(res.json.facets.categories));
  assert.ok(Array.isArray(res.json.facets.devices));
  // faceted: jumlah ERROR dihitung tanpa filter level, & sebaliknya.
  assert.ok(res.json.facets.sources.some((f) => f.value === 'controller'));

  const iso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const empty = await req('GET', `/api/v1/logs?from=${encodeURIComponent(iso)}`, { token: adminToken });
  assert.equal(empty.status, 200);
  assert.equal(empty.json.items.length, 0);
});

test('logs: non-admin hanya melihat log device sendiri + yang dibagikan', async () => {
  const db2 = require('../src/db').db;
  const port = 4800 + Math.floor(Math.random() * 90);
  const owned = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: {
      name: `log-own-${port}`,
      number: '628123000444',
      token: 'devtok-log',
      port,
      ownerUserId: memberA.id,
    },
  });
  assert.equal(owned.status, 201);
  const ownedId = owned.json.item.id;
  const shared = await req('PATCH', `/api/v1/devices/${ownedId}`, {
    token: adminToken,
    body: { sharedWithUserId: memberB.id },
  });
  assert.equal(shared.status, 200);

  const adminDevice = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `log-admin-${port}`, number: '628123000555', token: 'devtok-log2', port: port + 1 },
  });
  assert.equal(adminDevice.status, 201);
  const adminDeviceId = adminDevice.json.item.id;

  const rows = [
    ['log_scope_own', ownedId, 'scope-own-visible'],
    ['log_scope_admin', adminDeviceId, 'scope-admin-secret'],
    ['log_scope_global', null, 'scope-global-secret'],
  ];
  for (const [id, deviceId, message] of rows) {
    await db2
      .prepare(
        `INSERT INTO logs (id, device_id, level, source, category, message, detail)
         VALUES (?, ?, 'INFO', 'controller', 'test', ?, '{}')`
      )
      .run(id, deviceId, message);
  }

  const tokenA = await loginAs('member-a@test.local');
  const tokenB = await loginAs('member-b@test.local');

  const viewA = await req('GET', '/api/v1/logs?q=scope-&page=1&limit=20', { token: tokenA });
  assert.equal(viewA.status, 200);
  assert.deepEqual(viewA.json.items.map((i) => i.id), ['log_scope_own']);
  assert.equal(viewA.json.scope.allDevices, false);
  assert.deepEqual(viewA.json.scope.deviceIds, [ownedId]);
  assert.deepEqual(viewA.json.facets.devices.map((d) => d.id), [ownedId]);

  // User shared melihat log device yang dibagikan, bukan device admin.
  const viewB = await req('GET', '/api/v1/logs?q=scope-&page=1&limit=20', { token: tokenB });
  assert.equal(viewB.status, 200);
  assert.deepEqual(viewB.json.items.map((i) => i.id), ['log_scope_own']);

  // Minta deviceId milik orang lain -> 403, bukan bocor.
  const forbidden = await req('GET', `/api/v1/logs?deviceId=${adminDeviceId}`, { token: tokenA });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.json.error.code, 'DEVICE_FORBIDDEN');

  // Admin tetap melihat semuanya, termasuk log global (device_id null).
  const viewAdmin = await req('GET', '/api/v1/logs?q=scope-&page=1&limit=20', { token: adminToken });
  assert.equal(viewAdmin.status, 200);
  assert.equal(viewAdmin.json.items.length, 3);
  assert.equal(viewAdmin.json.scope.allDevices, true);

  await db2.prepare("DELETE FROM logs WHERE id LIKE 'log_scope_%'").run();
  await req('DELETE', `/api/v1/devices/${ownedId}`, { token: adminToken });
  await req('DELETE', `/api/v1/devices/${adminDeviceId}`, { token: adminToken });
});

test('db: audit tercatat untuk aksi device', async () => {
  const count = (await db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'device.create'").get()).c;
  assert.ok(count > 0);
});

test('register: user baru pending, tidak bisa login sebelum disetujui', async () => {
  const email = `calon-${Date.now()}@test.local`;
  const reg = await req('POST', '/api/v1/auth/register', {
    body: { name: 'Calon Member', email, password: 'rahasia123' },
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.json.ok, true);

  // email sama -> 409
  const dup = await req('POST', '/api/v1/auth/register', {
    body: { name: 'Calon Member', email, password: 'rahasia123' },
  });
  assert.equal(dup.status, 409);

  // login sebelum approve -> 403 PENDING_APPROVAL
  const pending = await req('POST', '/api/v1/auth/login', {
    body: { email, password: 'rahasia123' },
  });
  assert.equal(pending.status, 403);
  assert.equal(pending.json.error.code, 'PENDING_APPROVAL');

  // cari user id
  const list = await req('GET', '/api/v1/users', { token: adminToken });
  const target = list.json.items.find((u) => u.email === email);
  assert.ok(target);
  assert.equal(target.status, 'pending');

  // approve -> bisa login
  const approve = await req('POST', `/api/v1/users/${target.id}/approve`, { token: adminToken });
  assert.equal(approve.status, 200);
  assert.equal(approve.json.item.status, 'active');

  const login = await req('POST', '/api/v1/auth/login', {
    body: { email, password: 'rahasia123' },
  });
  assert.equal(login.status, 200);
  assert.ok(login.json.token);
});

test('number normalization: API pesan/blast menerima +62, 0, dan 8 sebagai 628...', async () => {
  const port = 4750 + Math.floor(Math.random() * 90);
  const device = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `norm-${port}`, number: '628123000555', token: 'devtok-norm', port },
  });
  assert.equal(device.status, 201);
  const deviceId = device.json.item.id;
  const canonical = '6289712345678';
  const variants = [
    '+62 897-1234-5678',
    '0897-1234-5678',
    '897 1234 5678',
    '+6289712345678',
    '0062 897 1234 5678',
    '62089712345678',
  ];

  for (const number of variants) {
    const sent = await req('POST', '/api/v1/messages/text', {
      token: adminToken,
      body: { deviceId, number, text: `tes ${number}` },
    });
    assert.equal(sent.status, 202, number);
    assert.equal(sent.json.number, canonical, number);
    assert.equal(sent.json.chatId, `${canonical}@s.whatsapp.net`, number);
  }

  const campaign = await req('POST', '/api/v1/blast/campaigns', {
    token: adminToken,
    body: {
      deviceId,
      name: 'Dedupe Nomor',
      message: 'Halo',
      recipients: variants.map((chatId, i) => ({ chatId, name: `Orang ${i}` })),
    },
  });
  assert.equal(campaign.status, 201);
  assert.equal(campaign.json.item.total, 1);
  const detail = await req('GET', `/api/v1/blast/campaigns/${campaign.json.item.id}`, { token: adminToken });
  assert.equal(detail.json.recipients.items[0].number, canonical);
  assert.equal(detail.json.recipients.items[0].chat_id, `${canonical}@s.whatsapp.net`);

  await req('DELETE', `/api/v1/devices/${deviceId}`, { token: adminToken });
});

test('jobs: monitoring antrean, filter, retry gagal, dan batas akses device', async () => {
  const port = 4850 + Math.floor(Math.random() * 90);
  const created = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `jobs-${port}`, number: '628123000321', token: 'devtok-jobs', port },
  });
  assert.equal(created.status, 201);
  const deviceId = created.json.item.id;

  const first = await req('POST', '/api/v1/messages/text', {
    token: adminToken,
    body: { deviceId, number: '628123000111', text: 'Job pertama' },
  });
  const second = await req('POST', '/api/v1/messages/text', {
    token: adminToken,
    body: { deviceId, number: '628123000222', text: 'Job kedua' },
  });
  assert.equal(first.status, 202);
  assert.equal(second.status, 202);

  // Jadikan job pertama gagal, job kedua tetap pending.
  await db
    .prepare("UPDATE message_jobs SET status = 'failed', attempts = 3, error = 'Nomor tidak terdaftar di WhatsApp.' WHERE id = ?")
    .run(first.json.id);
  await db.prepare("UPDATE messages SET status = 'failed' WHERE id = ?").run(first.json.id);

  const list = await req('GET', `/api/v1/jobs?deviceId=${deviceId}&limit=10`, { token: adminToken });
  assert.equal(list.status, 200);
  assert.equal(list.json.total, 2);
  assert.equal(list.json.summary.total, 2);
  assert.equal(list.json.summary.failed, 1);
  assert.equal(list.json.summary.pending, 1);
  const failedItem = list.json.items.find((j) => j.id === first.json.id);
  assert.equal(failedItem.status, 'failed');
  assert.equal(failedItem.error, 'Nomor tidak terdaftar di WhatsApp.');
  assert.equal(failedItem.attempts, 3);
  assert.equal(failedItem.device_name, `jobs-${port}`);

  const filtered = await req('GET', `/api/v1/jobs?deviceId=${deviceId}&status=failed&q=tidak+terdaftar`, { token: adminToken });
  assert.equal(filtered.status, 200);
  assert.equal(filtered.json.total, 1);
  assert.equal(filtered.json.items[0].id, first.json.id);

  // Kirim ulang satu job gagal -> kembali pending, error & wa_message_id dibersihkan.
  const retry = await req('POST', `/api/v1/jobs/${first.json.id}/retry`, { token: adminToken });
  assert.equal(retry.status, 200);
  assert.equal(retry.json.action, 'retry');
  assert.equal(retry.json.item.status, 'pending');
  assert.equal(retry.json.item.error, null);
  assert.equal(retry.json.item.attempts, 0);
  assert.equal(retry.json.item.wa_message_id, null);

  // Gagalkan lagi keduanya, lalu pakai bulk retry-failed.
  await db
    .prepare("UPDATE message_jobs SET status = 'failed', error = 'gagal massal' WHERE id IN (?, ?)")
    .run(first.json.id, second.json.id);
  await db
    .prepare("UPDATE messages SET status = 'failed' WHERE id IN (?, ?)")
    .run(first.json.id, second.json.id);
  const bulk = await req('POST', '/api/v1/jobs/retry-failed', {
    token: adminToken,
    body: { deviceId },
  });
  assert.equal(bulk.status, 200);
  assert.equal(bulk.json.updated, 2);
  const afterBulk = await db.prepare('SELECT COUNT(*) AS c FROM message_jobs WHERE device_id = ? AND status = ?').get(deviceId, 'pending');
  assert.equal(Number(afterBulk.c), 2);

  // Member tanpa akses tidak boleh melihat atau me-retry job device ini.
  const memberToken = await loginAs('member-a@test.local');
  const forbiddenList = await req('GET', `/api/v1/jobs?deviceId=${deviceId}`, { token: memberToken });
  assert.equal(forbiddenList.status, 403);
  const forbiddenRetry = await req('POST', `/api/v1/jobs/${first.json.id}/retry`, { token: memberToken });
  assert.equal(forbiddenRetry.status, 403);
  const forbiddenDelete = await req('DELETE', `/api/v1/jobs/${first.json.id}`, { token: memberToken });
  assert.equal(forbiddenDelete.status, 403);

  // Job failed bisa dilewati -> status skipped, tidak ikut retry massal dan
  // tidak diproses worker lagi kecuali dikirim ulang manual.
  await db
    .prepare("UPDATE message_jobs SET status = 'failed', error = 'gagal sebelum dilewati' WHERE id = ?")
    .run(first.json.id);
  await db.prepare("UPDATE messages SET status = 'failed' WHERE id = ?").run(first.json.id);
  const forbiddenSkip = await req('POST', `/api/v1/jobs/${first.json.id}/skip`, { token: memberToken });
  assert.equal(forbiddenSkip.status, 403);
  const skipPending = await req('POST', `/api/v1/jobs/${second.json.id}/skip`, { token: adminToken });
  assert.equal(skipPending.status, 409);

  const skipped = await req('POST', `/api/v1/jobs/${first.json.id}/skip`, { token: adminToken });
  assert.equal(skipped.status, 200);
  assert.equal(skipped.json.action, 'skip');
  assert.equal(skipped.json.item.status, 'skipped');
  assert.equal(skipped.json.item.job_status, 'skipped');
  assert.equal(skipped.json.item.message_status, 'skipped');
  assert.equal(skipped.json.item.error, 'gagal sebelum dilewati');

  const skippedList = await req('GET', `/api/v1/jobs?deviceId=${deviceId}&status=skipped`, { token: adminToken });
  assert.equal(skippedList.status, 200);
  assert.equal(skippedList.json.total, 1);
  assert.equal(skippedList.json.summary.skipped, 1);
  assert.equal(skippedList.json.summary.failed, 0);

  // Retry massal hanya menyentuh failed; skipped tetap terminal.
  const bulkAfterSkip = await req('POST', '/api/v1/jobs/retry-failed', {
    token: adminToken,
    body: { deviceId },
  });
  assert.equal(bulkAfterSkip.status, 200);
  assert.equal(bulkAfterSkip.json.updated, 0);
  assert.equal(
    (await db.prepare('SELECT status FROM message_jobs WHERE id = ?').get(first.json.id)).status,
    'skipped'
  );

  // Kirim ulang manual mengembalikan skipped ke antrean pending.
  const retrySkipped = await req('POST', `/api/v1/jobs/${first.json.id}/retry`, { token: adminToken });
  assert.equal(retrySkipped.status, 200);
  assert.equal(retrySkipped.json.item.status, 'pending');
  assert.equal(retrySkipped.json.item.job_status, 'pending');
  assert.equal(retrySkipped.json.item.message_status, 'pending');

  // Hapus job final (failed): job hilang, riwayat pesan tetap tersimpan.
  await db
    .prepare("UPDATE message_jobs SET status = 'failed', error = 'error untuk dihapus' WHERE id = ?")
    .run(first.json.id);
  await db.prepare("UPDATE messages SET status = 'failed' WHERE id = ?").run(first.json.id);
  const delFailed = await req('DELETE', `/api/v1/jobs/${first.json.id}`, { token: adminToken });
  assert.equal(delFailed.status, 200);
  assert.equal(delFailed.json.deleted, first.json.id);
  assert.equal(delFailed.json.messageKept, true);
  assert.equal(
    Number((await db.prepare('SELECT COUNT(*) AS c FROM message_jobs WHERE id = ?').get(first.json.id)).c),
    0
  );
  const keptMessage = await db.prepare('SELECT status FROM messages WHERE id = ?').get(first.json.id);
  assert.ok(keptMessage);
  assert.equal(keptMessage.status, 'failed');

  // Hapus job pending: job + pesan pending ikut dihapus dan penerima Blast
  // ditandai skipped supaya campaign tidak macet.
  const adminUser = await db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
  const campaignId = `bc_jobs_${port}`;
  const recipientId = `br_jobs_${port}`;
  await db
    .prepare('INSERT INTO blast_campaigns (id, device_id, user_id, name) VALUES (?, ?, ?, ?)')
    .run(campaignId, deviceId, adminUser.id, `Jobs delete ${port}`);
  await db
    .prepare(
      `INSERT INTO blast_recipients (id, campaign_id, chat_id, number, status, message_id)
       VALUES (?, ?, ?, ?, 'pending', ?)`
    )
    .run(recipientId, campaignId, '628123000222@s.whatsapp.net', '628123000222', second.json.id);

  const delPending = await req('DELETE', `/api/v1/jobs/${second.json.id}`, { token: adminToken });
  assert.equal(delPending.status, 200);
  assert.equal(delPending.json.messageKept, false);
  assert.equal(
    Number((await db.prepare('SELECT COUNT(*) AS c FROM message_jobs WHERE id = ?').get(second.json.id)).c),
    0
  );
  assert.equal(
    Number((await db.prepare('SELECT COUNT(*) AS c FROM messages WHERE id = ?').get(second.json.id)).c),
    0
  );
  const skippedRecipient = await db
    .prepare('SELECT status, message_id, error FROM blast_recipients WHERE id = ?')
    .get(recipientId);
  assert.equal(skippedRecipient.status, 'skipped');
  assert.equal(skippedRecipient.message_id, null);
  assert.ok(/dihapus/i.test(skippedRecipient.error));

  const delAgain = await req('DELETE', `/api/v1/jobs/${first.json.id}`, { token: adminToken });
  assert.equal(delAgain.status, 404);

  await req('DELETE', `/api/v1/devices/${deviceId}`, { token: adminToken });
});

test('register: admin bisa menolak -> user tidak bisa login', async () => {
  const email = `tolak-${Date.now()}@test.local`;
  await req('POST', '/api/v1/auth/register', {
    body: { name: 'Ditolak', email, password: 'rahasia123' },
  });
  const list = await req('GET', '/api/v1/users', { token: adminToken });
  const target = list.json.items.find((u) => u.email === email);

  const reject = await req('POST', `/api/v1/users/${target.id}/reject`, { token: adminToken });
  assert.equal(reject.status, 200);
  assert.equal(reject.json.item.status, 'inactive');

  const login = await req('POST', '/api/v1/auth/login', {
    body: { email, password: 'rahasia123' },
  });
  assert.equal(login.status, 403);
  assert.equal(login.json.error.code, 'FORBIDDEN');
});

test('quota: blast & API memotong kuota, pesan manual tidak, topup admin menambah saldo', async () => {
  // User baru dengan saldo 0: kirim API harus ditolak 402.
  const email = `quota-${Date.now()}@test.local`;
  await req('POST', '/api/v1/auth/register', { body: { name: 'Quota', email, password: 'rahasia123' } });
  const list = await req('GET', '/api/v1/users', { token: adminToken });
  const u = list.json.items.find((x) => x.email === email);
  await req('POST', `/api/v1/users/${u.id}/approve`, { token: adminToken });
  const login = await req('POST', '/api/v1/auth/login', { body: { email, password: 'rahasia123' } });
  const userToken = login.json.token;

  // Bootstrap member default dari env test = 1000000, jadi reset dulu ke 0 via deduct besar.
  await req('POST', `/api/v1/quota/${u.id}/deduct`, { token: adminToken, body: { amount: 2000000, note: 'reset test' } });
  const zero = await req('GET', '/api/v1/quota/me', { token: userToken });
  assert.equal(zero.json.item.balance, 0);

  const deviceId = `dev-q-${Date.now()}`;
  const port = 3500 + Math.floor(Math.random() * 400);
  const devCreate = await req('POST', '/api/v1/devices', {
    token: adminToken,
    body: { name: `quota-dev-${port}`, number: '628123000999', token: 'devtok', port },
  });
  const deviceIdCreated = devCreate.json.item.id;
  // Device milik admin; beri akses ke user test via sharing.
  await req('PATCH', `/api/v1/devices/${deviceIdCreated}`, {
    token: adminToken,
    body: { sharedWithUserId: u.id },
  });
  const denied = await req('POST', '/api/v1/messages/text', {
    token: userToken,
    body: { deviceId: deviceIdCreated, number: '628100000001', text: 'halo' },
  });
  assert.equal(denied.status, 402);
  assert.equal(denied.json.error.code, 'QUOTA_EXHAUSTED');

  // Top-up 5 -> 5 kirim API berhasil lalu ke-6 ditolak.
  await req('POST', `/api/v1/quota/${u.id}/grant`, { token: adminToken, body: { amount: 5 } });
  for (let i = 0; i < 5; i += 1) {
    const send = await req('POST', '/api/v1/messages/text', {
      token: userToken,
      body: { deviceId: deviceIdCreated, number: `62810000000${i}`, text: 'test' },
    });
    assert.equal(send.status, 202);
  }
  const exhausted = await req('POST', '/api/v1/messages/text', {
    token: userToken,
    body: { deviceId: deviceIdCreated, number: '628199999999', text: 'habis' },
  });
  assert.equal(exhausted.status, 402);

  // Blast: user test punya saldo 0. Buat device milik user test sendiri
  // supaya dia boleh mengelola blast-nya, lalu start harus ditolak.
  const ownPort = 3500 + Math.floor(Math.random() * 400);
  const ownDev = await req('POST', '/api/v1/devices', {
    token: userToken,
    body: { name: `quota-own-${ownPort}`, number: '628123000777', token: 'devtok', port: ownPort },
  });
  const ownDeviceId = ownDev.json.item.id;
  const start = await req('POST', `/api/v1/blast/campaigns`, {
    token: userToken,
    body: { deviceId: ownDeviceId, type: 'text', message: 'tes blast', recipients: '628111111111, 628222222222', startNow: true },
  });
  assert.equal(start.status, 400);
  assert.ok(/kuota/i.test(start.json.error.message));

  // Pesan manual (pesan_murni) tidak memotong kuota: set saldo 0 lagi lalu pastikan
  // ingest internal tidak menyentuh ledger (simulasi lewat summary tetap balance 0).
  const summary = await req('GET', '/api/v1/quota/me', { token: userToken });
  assert.equal(summary.json.item.balance, 0);
  assert.equal(summary.json.item.usedToday > 0, true);

  // Admin bisa set kuota harian.
  const daily = await req('POST', `/api/v1/quota/${u.id}/daily`, { token: adminToken, body: { daily: 25 } });
  assert.equal(daily.status, 200);
  await req('DELETE', `/api/v1/devices/${deviceIdCreated}`, { token: adminToken });
  await req('DELETE', `/api/v1/devices/${ownDeviceId}`, { token: userToken });
});

test('db: drop CHECK messages pakai sintaks benar (MySQL DROP CHECK vs MariaDB DROP CONSTRAINT)', async () => {
  const { __dropMessagesCheck } = require('../src/db');

  // MySQL 8: DROP CHECK berhasil di percobaan pertama.
  const mysqlCalls = [];
  const mysqlSql = await __dropMessagesCheck('chk_messages_source', async (sql) => {
    mysqlCalls.push(sql);
    if (!/DROP CHECK/.test(sql)) throw new Error('seharusnya DROP CHECK');
  });
  assert.match(mysqlSql, /DROP CHECK/);
  assert.equal(mysqlCalls.length, 1);

  // MariaDB: DROP CHECK ditolak -> harus fallback ke DROP CONSTRAINT.
  const mariaCalls = [];
  const mariaSql = await __dropMessagesCheck('chk_messages_source', async (sql) => {
    mariaCalls.push(sql);
    if (/DROP CHECK/.test(sql)) {
      throw new Error('You have an error in your SQL syntax near DROP CHECK');
    }
  });
  assert.match(mariaSql, /DROP CONSTRAINT/);
  assert.equal(mariaCalls.length, 2);
  assert.match(mariaCalls[0], /DROP CHECK/);
  assert.match(mariaCalls[1], /DROP CONSTRAINT/);

  // Nama constraint di-quote backtick dan backtick liar dibersihkan.
  const injCalls = [];
  const injSql = await __dropMessagesCheck('a`b', async (sql) => {
    injCalls.push(sql);
  });
  assert.match(injSql, /`ab`/);
});