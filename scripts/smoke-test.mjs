// Smoke test endpoint WA Manager Controller.
//
// Pakai:
//   node scripts/smoke-test.mjs
//
// Env opsional:
//   BASE_URL=http://localhost:3000
//   ADMIN_EMAIL=admin@wa.local
//   ADMIN_PASSWORD=rahasia123
//
// Script ini membuat device uji lalu menghapusnya lagi di akhir.

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const EMAIL = process.env.ADMIN_EMAIL || 'admin@wa.local';
const PASSWORD = process.env.ADMIN_PASSWORD || 'rahasia123';

let passed = 0;
let failed = 0;

function ok(name, detail = '') {
  passed++;
  console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

function fail(name, detail = '') {
  failed++;
  console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function call(method, path, { token, body, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload = body;
  if (body && !raw) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

async function expect(name, res, status, extra) {
  if (res.status !== status) {
    fail(name, `status ${res.status} (harap ${status}) ${res.text.slice(0, 120)}`);
    return false;
  }
  if (typeof extra === 'function' && !extra(res.json)) {
    fail(name, 'assertion gagal');
    return false;
  }
  ok(name);
  return true;
}

async function main() {
  console.log(`\nSmoke test WA Manager Controller\nBASE_URL=${BASE}\n`);

  // Health
  const health = await call('GET', '/api/v1/health');
  await expect('GET /health', health, 200, (j) => j && j.status);

  // Login
  const login = await call('POST', '/api/v1/auth/login', {
    body: { email: EMAIL, password: PASSWORD },
  });
  const loggedIn = await expect('POST /auth/login', login, 200, (j) => j && j.token);
  if (!loggedIn) {
    console.log('\nLogin gagal, smoke test dihentikan.\n');
    process.exit(1);
  }
  const token = login.json.token;

  // Login salah harus 401
  const badLogin = await call('POST', '/api/v1/auth/login', {
    body: { email: EMAIL, password: 'salah-sekali' },
  });
  await expect('POST /auth/login (password salah) => 401', badLogin, 401);

  // me
  const me = await call('GET', '/api/v1/auth/me', { token });
  await expect('GET /auth/me', me, 200, (j) => j && j.user && j.user.id);

  // devices list
  const list = await call('GET', '/api/v1/devices?page=1&limit=5', { token });
  await expect('GET /devices', list, 200, (j) => j && Array.isArray(j.items));

  // users shareable
  const shareable = await call('GET', '/api/v1/users/shareable', { token });
  await expect('GET /users/shareable', shareable, 200, (j) => j && Array.isArray(j.items));

  // logs
  const logs = await call('GET', '/api/v1/logs?page=1&limit=5', { token });
  await expect('GET /logs', logs, 200, (j) => j && Array.isArray(j.items));

  // retention status
  const retention = await call('GET', '/api/v1/system/retention/status', { token });
  await expect('GET /system/retention/status', retention, 200, (j) => j && j.logDays !== undefined);

  // create device
  const port = 3400 + Math.floor(Math.random() * 100);
  const create = await call('POST', '/api/v1/devices', {
    token,
    body: {
      name: `smoke-${Date.now().toString(36)}`,
      number: '6280000000000',
      token: 'smoke-token',
      port,
      autoStart: false,
    },
  });
  const created = await expect('POST /devices', create, 201, (j) => j && j.item && j.item.id);
  if (!created) {
    console.log('\nGagal buat device uji.\n');
    process.exit(1);
  }
  const deviceId = create.json.item.id;

  // duplicate port => 409
  const dup = await call('POST', '/api/v1/devices', {
    token,
    body: {
      name: `smoke-dup-${Date.now().toString(36)}`,
      number: '6280000000001',
      token: 'smoke-token',
      port,
    },
  });
  await expect('POST /devices (port duplikat) => 409', dup, 409);

  // process status
  const proc = await call('GET', `/api/v1/devices/${deviceId}/process`, { token });
  await expect('GET /devices/:id/process', proc, 200, (j) => j && j.status);

  // patch
  const patch = await call('PATCH', `/api/v1/devices/${deviceId}`, {
    token,
    body: { name: `${create.json.item.name}-upd` },
  });
  await expect('PATCH /devices/:id', patch, 200, (j) => j && j.item.name.endsWith('-upd'));

  // unauthorized tanpa token
  const noAuth = await call('GET', '/api/v1/devices');
  await expect('GET /devices (tanpa token) => 401', noAuth, 401);

  // delete
  const del = await call('DELETE', `/api/v1/devices/${deviceId}`, { token });
  await expect('DELETE /devices/:id', del, 200, (j) => j && j.ok === true);

  console.log(`\nSelesai. ${passed} pass, ${failed} fail.\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Smoke test error:', err);
  process.exit(1);
});
