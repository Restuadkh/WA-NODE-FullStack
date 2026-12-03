// Tes lapisan transport worker (F6b): codec jaringan + handshake token IPC.
//
// Memakai worker palsu (test/fixtures/fakeWorker.js) yang memakai transport server
// yang sama dengan worker sungguhan — jadi kontrak handshake + RPC ikut teruji.
//
// Jalankan: npm test
const os = require("os");
const fs = require("fs");
const path = require("path");
const net = require("net");
const { fork } = require("child_process");

const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-transport-auth-"));
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: path.join(authDir, "tidak-ada.env"),
  NODE_ENV: "test",
  JWT_SECRET: "test-secret-test-secret-test-secret",
  WHATSAPP_ENABLED: "false",
  WA_WORKER_TRANSPORT: "ipc", // tes default ipc; tes ws menyetel kind secara eksplisit
  AUTH_DIR: authDir,
  LOG_LEVEL: "silent",
});

const test = require("node:test");
const assert = require("node:assert/strict");

const { encode, decode } = require("../src/worker/transport/wire");
const { createClientTransport } = require("../src/worker/transport");
const { sanitizeWorkerEnv } = require("../src/worker/env");
const ws = require("../src/worker/transport/ws");

const FAKE_WORKER = path.join(__dirname, "fixtures", "fakeWorker.js");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await delay(20);
  }
  return predicate();
}

function forkFake(token, key = "transport-key") {
  return fork(FAKE_WORKER, [], {
    serialization: "advanced",
    env: { ...process.env, WA_WORKER_KEY: key, WA_WORKER_TOKEN: token },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
}

function rpc(transport, method, args = []) {
  const id = Math.floor(Math.random() * 1e9);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout RPC")), 5000);
    const onMessage = (message) => {
      if (!message || message.id !== id) return;
      clearTimeout(timer);
      if (message.t === "rpc:ok") resolve(message.result);
      else reject(Object.assign(new Error(message.error?.message || "rpc:err"), { statusCode: message.error?.statusCode }));
    };
    transport.on("message", onMessage);
    transport.send({ t: "rpc", id, method, args });
  });
}

test.after(() => fs.rmSync(authDir, { recursive: true, force: true }));

test("wire: Buffer & struktur bersarang bertahan lewat encode/decode", () => {
  const original = {
    text: "halo",
    n: 42,
    buf: Buffer.from("media-key", "utf8"),
    nested: { arr: [1, Buffer.from([0, 255, 128])], nil: null },
  };
  const round = decode(JSON.parse(JSON.stringify(encode(original))));
  assert.equal(round.text, "halo");
  assert.equal(round.n, 42);
  assert.ok(Buffer.isBuffer(round.buf));
  assert.equal(round.buf.toString("utf8"), "media-key");
  assert.ok(Buffer.isBuffer(round.nested.arr[1]));
  assert.deepEqual([...round.nested.arr[1]], [0, 255, 128]);
  assert.equal(round.nested.nil, null);
});

test("ipc transport: handshake token benar -> RPC berhasil", async () => {
  const child = forkFake("token-benar");
  const transport = createClientTransport({ kind: "ipc", child, token: "token-benar" });
  try {
    const info = await rpc(transport, "start", [{ key: "transport-key" }]);
    assert.equal(info.status, "connected");
  } finally {
    transport.close();
    child.kill();
  }
});

test("ipc transport: token salah -> worker menolak & keluar", async () => {
  const child = forkFake("token-server");
  const transport = createClientTransport({ kind: "ipc", child, token: "token-salah" });
  const exit = await new Promise((resolve) => child.once("exit", (code) => resolve(code)));
  transport.close();
  assert.notEqual(exit, 0, "worker keluar karena handshake gagal");
});

test("ws transport: handshake + echo lewat jaringan (Buffer aman)", async () => {
  const server = ws.createServer({ token: "rahasia", host: "127.0.0.1", port: 0 });
  const address = await server.ready();
  const client = ws.createClient({ url: `ws://127.0.0.1:${address.port}`, token: "rahasia" });
  try {
    assert.ok(await waitFor(() => client.connected), "client tersambung setelah handshake");

    // Worker (server) membalas tiap pesan; verifikasi codec `wire.js` untuk Buffer.
    server.on("message", (message) => server.send({ t: "echo", payload: message.payload }));
    const echoed = new Promise((resolve) => client.on("message", (m) => m.t === "echo" && resolve(m)));

    client.send({ t: "rpc", id: 1, payload: { buf: Buffer.from([1, 2, 3]), n: 7, s: "halo" } });
    const result = await echoed;
    assert.ok(Buffer.isBuffer(result.payload.buf));
    assert.deepEqual([...result.payload.buf], [1, 2, 3]);
    assert.equal(result.payload.n, 7);
    assert.equal(result.payload.s, "halo");
  } finally {
    client.close();
    server.close();
  }
});

test("ws transport: token salah -> client tidak tersambung", async () => {
  const server = ws.createServer({ token: "benar", host: "127.0.0.1", port: 0 });
  const address = await server.ready();
  const client = ws.createClient({
    url: `ws://127.0.0.1:${address.port}`,
    token: "salah",
    reconnect: false,
  });
  try {
    await delay(400);
    assert.equal(client.connected, false, "handshake ditolak");
  } finally {
    client.close();
    server.close();
  }
});

test("workerLauncher: nama app PM2 & alokasi port unik", () => {
  const { appName, _internal } = require("../src/api/whatsapp/workerLauncher");
  assert.match(appName("62812/../x"), /^wa-worker-62812_\.\._x$/);

  const a = {};
  const b = {};
  const pa = _internal.resolvePort(a);
  const pb = _internal.resolvePort(b);
  assert.notEqual(pa, pb, "port berbeda untuk worker berbeda");
  assert.equal(_internal.resolvePort(a), pa, "port stabil untuk worker yang sama");

  // Port yang dilepas boleh dipakai ulang.
  _internal.releasePort(a);
  _internal.releasePort(b);
  const c = {};
  assert.equal(_internal.resolvePort(c), pa);
  _internal.releasePort(c);
});

test("workerLauncher: deteksi aplikasi PM2 salah arah (script berbeda)", () => {
  const { _internal } = require("../src/api/whatsapp/workerLauncher");
  const script = "D:/repo/src/worker/whatsappWorker.js";
  const ok = { pm2_env: { pm_exec_path: "D:/repo/src/worker/whatsappWorker.js", WA_WORKER_PORT: "41000" } };
  const wrongScript = { pm2_env: { pm_exec_path: "D:/repo/src/server.js", WA_WORKER_PORT: "41000" } };
  const wrongPort = { pm2_env: { pm_exec_path: "D:/repo/src/worker/whatsappWorker.js", WA_WORKER_PORT: "41001" } };

  assert.equal(_internal.appMatches(ok, script, 41000), true);
  assert.equal(_internal.appMatches(wrongScript, script, 41000), false, "script beda -> dibuat ulang");
  assert.equal(_internal.appMatches(wrongPort, script, 41000), false, "port beda -> dibuat ulang");
  assert.equal(_internal.appMatches(null, script, 41000), false);
});

test("worker env: metadata PM2 dibuang agar worker tidak mewarisi script main", () => {
  const base = {
    PATH: "/usr/bin",
    NODE_ENV: "production",
    name: "wa-dashboard",
    pm_id: "0",
    pm_exec_path: "/www/repo/src/server.js",
    exec_interpreter: "node",
    NODE_APP_INSTANCE: "0",
    PM2_USAGE: "CLI",
    WA_ARCH: "separated",
  };
  const env = sanitizeWorkerEnv(base);
  for (const key of ["name", "pm_id", "pm_exec_path", "exec_interpreter", "NODE_APP_INSTANCE", "PM2_USAGE"]) {
    assert.equal(key in env, false, `${key} harus dibuang`);
  }
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.NODE_ENV, "production");
  assert.equal(env.WA_ARCH, "separated");
});

test("buildSendOpts: toleran undefined/null (ws/JSON mengubah undefined jadi null)", () => {
  // Bug produksi: gateway memanggil sendText(jid, text) tanpa opts -> undefined; lewat
  // transport ws, JSON.stringify mengubahnya jadi null, dan `null.quoted` melempar.
  const { buildSendOpts } = require("../src/api/whatsapp/instance");
  assert.deepEqual(buildSendOpts(undefined), {});
  assert.deepEqual(buildSendOpts(null), {}, "null (dari JSON ws) tidak boleh melempar");
  assert.deepEqual(buildSendOpts({}), {});
  const quoted = { key: { id: "x", remoteJid: "628@s.whatsapp.net", fromMe: true } };
  assert.deepEqual(buildSendOpts({ quoted }), { quoted });
});

test("info(): menyertakan qr agar proxy worker (separated) bisa menampilkan QR", () => {
  // Bug produksi: info() hanya punya has_qr, bukan qr. workerClient mengisi client.qr
  // dari event `state` (payload = info()) sehingga QR selalu null di mode terpisah.
  const { WhatsAppInstance } = require("../src/api/whatsapp/instance");
  const inst = new WhatsAppInstance({ key: "qr-key" });
  assert.equal(inst.info().qr, null);
  inst.qr = "data:image/png;base64,AAA";
  assert.equal(inst.info().qr, "data:image/png;base64,AAA", "qr harus ikut di snapshot state");
  assert.equal(inst.info().has_qr, true);
});

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

test("ws transport end-to-end: worker proses terpisah (fakeWorker) + RPC", async () => {
  const port = await freePort();
  const token = "e2e-token";
  const child = fork(FAKE_WORKER, [], {
    env: {
      ...process.env,
      WA_WORKER_KEY: "ws-e2e",
      WA_WORKER_TOKEN: token,
      WA_WORKER_TRANSPORT: "ws",
      WA_WORKER_HOST: "127.0.0.1",
      WA_WORKER_PORT: String(port),
    },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const transport = createClientTransport({ kind: "ws", host: "127.0.0.1", port, token });
  try {
    const info = await rpc(transport, "start", [{ key: "ws-e2e" }]);
    assert.equal(info.status, "connected");
  } finally {
    transport.close();
    child.kill();
  }
});
