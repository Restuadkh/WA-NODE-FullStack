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
  // Rentang port khusus tes agar tidak bentrok dengan worker/dev di mesin ini.
  WA_WORKER_PORT_BASE: "56000",
  WA_WORKER_PORT_RANGE: "50",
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

test("ws transport: bind gagal (EADDRINUSE) ditolak lewat ready()", async () => {
  // Worker tidak boleh "hidup" tanpa listening: ready() harus reject agar worker
  // bisa fail-fast dan di-restart PM2.
  const first = ws.createServer({ token: "x", host: "127.0.0.1", port: 0 });
  const address = await first.ready();
  const second = ws.createServer({ token: "x", host: "127.0.0.1", port: address.port });
  try {
    await assert.rejects(second.ready(), /EADDRINUSE/);
  } finally {
    second.close();
    first.close();
  }
});

test("ws transport: event tidak hilang saat main putus & berhenti diulang setelah di-ack", async () => {
  const server = ws.createServer({ token: "t", host: "127.0.0.1", port: 0 });
  const address = await server.ready();
  const url = `ws://127.0.0.1:${address.port}`;
  const clients = [];

  const connect = () => {
    const events = [];
    const client = ws.createClient({ url, token: "t", reconnect: false });
    client.on("message", (message) => {
      if (message?.t === "event") events.push(message);
    });
    clients.push(client);
    return { client, events };
  };

  try {
    // Event terjadi saat belum ada main yang tersambung (mis. main sedang restart).
    server.send({ t: "event", name: "message", payload: { id: "EV1" } });

    const first = connect();
    assert.ok(await waitFor(() => first.events.length === 1), "event terkirim setelah client tersambung");
    assert.equal(first.events[0].seq, 1);
    assert.equal(first.events[0].payload.id, "EV1");

    // Tanpa ack, event harus dikirim ulang ke koneksi berikutnya.
    first.client.close();
    await delay(150);

    const second = connect();
    assert.ok(await waitFor(() => second.events.length === 1), "event tanpa ack dikirim ulang");
    assert.equal(second.events[0].payload.id, "EV1");
    second.client.send({ t: "event:ack", seq: second.events[0].seq });
    await delay(150);
    second.client.close();
    await delay(150);

    // Sudah di-ack: koneksi baru tidak boleh menerima event lama lagi.
    const third = connect();
    await delay(300);
    assert.equal(third.events.length, 0, "event yang sudah di-ack tidak dikirim ulang");
  } finally {
    for (const client of clients) client.close();
    server.close();
  }
});

test("ws transport: balasan RPC saat koneksi putus dikirim setelah tersambung", async () => {
  // Kasus nyata: worker selesai memproses sendText, tetapi koneksi WS putus sebelum
  // rpc:ok terkirim. Tanpa buffer, main timeout dan pesan yang sudah terkirim ke
  // WhatsApp tidak pernah tersimpan ke inbox.
  const server = ws.createServer({ token: "t", host: "127.0.0.1", port: 0 });
  const address = await server.ready();
  server.send({ t: "rpc:ok", id: 77, result: { key: { id: "OUT-RPC" } } });

  const client = ws.createClient({ url: `ws://127.0.0.1:${address.port}`, token: "t", reconnect: false });
  let received = null;
  client.on("message", (message) => {
    if (message?.id === 77) received = message;
  });
  try {
    assert.ok(await waitFor(() => !!received), "balasan RPC tertunda akhirnya diterima");
    assert.equal(received.t, "rpc:ok");
    assert.equal(received.result.key.id, "OUT-RPC");
  } finally {
    client.close();
    server.close();
  }
});

test("workerLauncher: nama app PM2 & alokasi port unik", async () => {
  const { appName, _internal } = require("../src/api/whatsapp/workerLauncher");
  assert.match(appName("62812/../x"), /^wa-worker-62812_\.\._x$/);

  const a = {};
  const b = {};
  const pa = await _internal.resolvePort(a);
  const pb = await _internal.resolvePort(b);
  assert.notEqual(pa, pb, "port berbeda untuk worker berbeda");
  assert.equal(await _internal.resolvePort(a), pa, "port stabil untuk worker yang sama");

  // Port yang dilepas boleh dipakai ulang.
  _internal.releasePort(a);
  _internal.releasePort(b);
  const c = {};
  assert.equal(await _internal.resolvePort(c), pa);
  _internal.releasePort(c);
});

test("workerLauncher: port yang dipegang proses lain dilewati (probe OS)", async () => {
  const { _internal } = require("../src/api/whatsapp/workerLauncher");
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const busy = srv.address().port;
  try {
    assert.equal(await _internal.isPortFree(busy, "127.0.0.1"), false, "port sibuk terdeteksi");
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
  assert.equal(await _internal.isPortFree(busy, "127.0.0.1"), true, "port bebas setelah ditutup");
});

test("workerLauncher: deteksi aplikasi PM2 salah arah (script berbeda)", () => {
  const { _internal } = require("../src/api/whatsapp/workerLauncher");
  const script = "D:/repo/src/worker/whatsappWorker.js";
  const ok = { pm2_env: { pm_exec_path: "D:/repo/src/worker/whatsappWorker.js", WA_WORKER_PORT: "41000" } };
  const wrongScript = { pm2_env: { pm_exec_path: "D:/repo/src/server.js", WA_WORKER_PORT: "41000" } };
  const wrongPort = { pm2_env: { pm_exec_path: "D:/repo/src/worker/whatsappWorker.js", WA_WORKER_PORT: "41001" } };
  const watchOn = { pm2_env: { pm_exec_path: "D:/repo/src/worker/whatsappWorker.js", WA_WORKER_PORT: "41000", watch: true } };

  assert.equal(_internal.appMatches(ok, script, 41000), true);
  assert.equal(_internal.appMatches(wrongScript, script, 41000), false, "script beda -> dibuat ulang");
  assert.equal(_internal.appMatches(wrongPort, script, 41000), false, "port beda -> dibuat ulang");
  assert.equal(_internal.appMatches(watchOn, script, 41000), false, "watch aktif -> dibuat ulang");
  assert.equal(_internal.appMatches(null, script, 41000), false);
});

test("workerLauncher: aplikasi watch / baru restart tidak dipakai ulang", async () => {
  const { _internal } = require("../src/api/whatsapp/workerLauncher");
  const script = "D:/repo/src/worker/whatsappWorker.js";
  const base = { pm_exec_path: script, WA_WORKER_PORT: "56000", pm_uptime: Date.now() - 60_000 };

  const watchOn = { pm2_env: { ...base, status: "online", watch: true } };
  assert.equal(await _internal.canReuse(watchOn, script, 56000, "127.0.0.1"), false, "watch aktif");

  // Baru saja restart: uptime < MIN_REUSE_UPTIME_MS -> jangan dipakai ulang.
  const fresh = { pm2_env: { ...base, status: "online", pm_uptime: Date.now() } };
  assert.equal(await _internal.canReuse(fresh, script, 56000, "127.0.0.1"), false, "uptime pendek");

  // Bukan online -> jangan dipakai ulang.
  const stopped = { pm2_env: { ...base, status: "stopped" } };
  assert.equal(await _internal.canReuse(stopped, script, 56000, "127.0.0.1"), false, "tidak online");
});

test("orphans: hanya proses worker dengan key sama yang direklamasi", () => {
  const { matchOrphanWorkers, _internal } = require("../src/api/whatsapp/orphans");
  const procs = [
    { pid: 10, key: "key-a" },
    { pid: 11, key: "key-a" },
    { pid: 12, key: "key-b" },
    { pid: 13, key: null },
  ];
  assert.deepEqual(matchOrphanWorkers(procs, "key-a").map((p) => p.pid), [10, 11]);
  assert.deepEqual(
    matchOrphanWorkers(procs, "key-a", 11).map((p) => p.pid),
    [10],
    "proses PM2 yang dipakai ulang tidak boleh dimatikan",
  );
  assert.deepEqual(matchOrphanWorkers(procs, "key-c"), []);

  assert.equal(_internal.isWorkerCommandLine("node /www/app/src/worker/whatsappWorker.js"), true);
  assert.equal(_internal.isWorkerCommandLine("node C:\\app\\src\\worker\\whatsappWorker.js"), true);
  assert.equal(_internal.isWorkerCommandLine("node /www/app/src/server.js"), false);
  assert.equal(_internal.envValue("A=1\0WA_WORKER_KEY=abc\0", "WA_WORKER_KEY"), "abc");
  assert.equal(_internal.envValue("A=1", "WA_WORKER_KEY"), null);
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

test("isOnWhatsApp: tri-state (true / false / undefined) agar gangguan lookup tidak menolak nomor valid", async () => {
  // Bug produksi: Baileys onWhatsApp() mengembalikan undefined saat respons USync
  // bukan bertipe result. Instance dulu mengubahnya jadi false -> gateway membalas
  // 422 "Nomor tidak terdaftar" secara acak padahal nomor valid (pesan bot gagal kirim).
  const { WhatsAppInstance } = require("../src/api/whatsapp/instance");
  const inst = new WhatsAppInstance({ key: "precheck-key" });
  inst.status = "connected";

  inst.sock = { onWhatsApp: async () => [{ exists: true, jid: "628111@s.whatsapp.net" }] };
  assert.equal(await inst.isOnWhatsApp("628111@s.whatsapp.net"), true, "terdaftar");

  inst.sock = { onWhatsApp: async () => [] };
  assert.equal(await inst.isOnWhatsApp("628222@s.whatsapp.net"), false, "daftar kosong = tidak terdaftar");

  inst.sock = { onWhatsApp: async () => undefined };
  assert.equal(await inst.isOnWhatsApp("628333@s.whatsapp.net"), undefined, "lookup gagal = tidak pasti");

  inst.sock = { onWhatsApp: async () => [{ exists: false, jid: "628444@s.whatsapp.net" }] };
  assert.equal(await inst.isOnWhatsApp("628444@s.whatsapp.net"), false, "exists=false eksplisit");
});

test("recovery.shouldReinit: hanya re-init bila benar-benar perlu", () => {
  // Jaring pengaman: jangan mengganggu sesi yang masih jalan atau dalam batasan QR.
  const { shouldReinit } = require("../src/api/whatsapp/recovery");
  assert.equal(shouldReinit(null), true, "instance belum ada -> perlu init");

  const online = { online: true, info: () => ({}) };
  assert.equal(shouldReinit(online), false);

  const loggedOut = { online: false, status: "logged_out", info: () => ({ status: "logged_out", has_socket: false }) };
  assert.equal(shouldReinit(loggedOut), false, "logged_out tidak di-init ulang");

  const hasSocket = { online: false, info: () => ({ status: "pending_qr", has_socket: true }) };
  assert.equal(shouldReinit(hasSocket), false, "socket masih ada (mis. menunggu QR)");

  const bounded = { online: false, info: () => ({ status: "disconnected", has_socket: false, bounded: { attempts_used: 1, attempts_max: 3 } }) };
  assert.equal(shouldReinit(bounded), false, "jangan ganggu sesi QR terbatas");

  const cooldown = { online: false, info: () => ({ status: "disconnected", has_socket: false, cooldown_ms: 5000 }) };
  assert.equal(shouldReinit(cooldown), false, "jangan ganggu cooldown QR");

  const dead = { online: false, status: "disconnected", info: () => ({ status: "disconnected", has_socket: false }) };
  assert.equal(shouldReinit(dead), true, "disconnected tanpa socket -> perlu init");

  // Worker masih healing sendiri (backoff/heal timer/starting): jangan dipotong.
  const pending = {
    online: false,
    status: "disconnected",
    info: () => ({ status: "disconnected", has_socket: false, reconnect_pending: true }),
  };
  assert.equal(shouldReinit(pending), false, "hormati healing internal worker");

  // Sesi digantikan koneksi lain: start otomatis memicu rebutan 440.
  const replaced = {
    online: false,
    status: "disconnected",
    info: () => ({ status: "disconnected", has_socket: false, replaced: true }),
  };
  assert.equal(shouldReinit(replaced), false, "replaced butuh aksi pengguna (Tautkan/redial)");
});

test("recovery event-driven: status disconnected langsung memicu ensure tanpa menunggu polling", async () => {
  const { _internal } = require("../src/api/whatsapp/recovery");
  const calls = [];
  let online = false;
  const inst = {
    get online() {
      return online;
    },
    status: "disconnected",
    info: () => ({ status: online ? "connected" : "disconnected", has_socket: false }),
  };
  const mgr = {
    get: () => inst,
    ensure: async (device) => {
      calls.push(device.instance_key);
      online = true;
    },
  };
  const device = { id: 7, instance_key: "heal-event" };

  await _internal.runHeal(device, 0, mgr);
  assert.deepEqual(calls, ["heal-event"], "ensure dipanggil segera (event-driven), bukan lewat interval");
  assert.equal(online, true);
});

test("recovery event-driven: tidak memanggil ensure saat worker masih healing sendiri", async () => {
  const { _internal } = require("../src/api/whatsapp/recovery");
  const calls = [];
  const inst = {
    online: false,
    status: "disconnected",
    info: () => ({ status: "disconnected", has_socket: false, reconnect_pending: true }),
  };
  const mgr = { get: () => inst, ensure: async (device) => calls.push(device.instance_key) };
  await _internal.runHeal({ id: 8, instance_key: "heal-pending" }, 0, mgr);
  assert.deepEqual(calls, [], "backoff internal worker tidak boleh dipotong");
});

test("recovery.reconcileOnce: ensure hanya dipanggil untuk instance yang perlu di-init", async () => {
  const { reconcileOnce } = require("../src/api/whatsapp/recovery");
  const calls = [];
  const dead = { online: false, status: "disconnected", info: () => ({ status: "disconnected", has_socket: false }) };
  const live = { online: true, info: () => ({ status: "connected", has_socket: true }) };
  const mgr = {
    get: (key) => ({ dead, live }[key] || null),
    ensure: async (device) => {
      calls.push(device.instance_key);
    },
  };
  const devices = [
    { id: 1, instance_key: "dead" },
    { id: 2, instance_key: "live" },
    { id: 3, instance_key: "missing" }, // instance belum ada -> ensure membuat + start
  ];
  const reinit = await reconcileOnce(mgr, devices);
  assert.deepEqual(calls, ["dead", "missing"]);
  assert.equal(reinit, 2);
});

test("WorkerClient: snapshot state/RPC memperbarui info dan diteruskan ke handler", async () => {
  const { WorkerClient } = require("../src/api/whatsapp/workerClient");
  const transport = { closed: false, on: () => {}, send: () => true };
  const client = new WorkerClient({ key: "state-key", device: { instance_key: "state-key" }, transport });
  const seen = [];
  client.on("state", (info) => seen.push(info.status));

  client.handleMessage({
    t: "event",
    name: "state",
    payload: { status: "disconnected", has_socket: false, reconnect_pending: true },
  });
  assert.equal(client.status, "disconnected");
  assert.equal(client.hasSocket, false);
  assert.deepEqual(seen, ["disconnected"], "snapshot state harus diteruskan ke instanceBridge");

  // Balasan RPC start juga snapshot: tanpa ini main tetap melihat state lama.
  const sent = [];
  transport.send = (m) => sent.push(m);
  const pending = client.start();
  client.handleMessage({
    t: "rpc:ok",
    id: sent[0].id,
    result: { status: "pending_qr", has_socket: true },
  });
  await pending;
  assert.equal(client.status, "pending_qr");
  assert.equal(client.hasSocket, true, "snapshot dari RPC start harus disimpan");
  client.close();
});

test("instance: kegagalan start saat status sudah disconnected tetap mengirim snapshot", async () => {
  const { WhatsAppInstance } = require("../src/api/whatsapp/instance");
  const config = require("../src/config/config");
  const prev = config.whatsapp.enabled;
  config.whatsapp.enabled = true; // tes mengeset false secara global
  const inst = new WhatsAppInstance({ key: "silent-fail" });
  inst.authState = { creds: { registered: true } };
  inst.status = "disconnected"; // nilai awal instance/DB
  inst._connect = () => Promise.reject(new Error("gagal konek"));
  inst._scheduleReconnect = () => {}; // jangan benar-benar menjadwalkan

  const states = [];
  inst.on("state", (info) => states.push(info.status));
  try {
    await inst.start();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(states, ["disconnected"], "state harus tetap dilaporkan agar main memicu healing");
  } finally {
    config.whatsapp.enabled = prev;
    inst.stop();
  }
});

test("WorkerClient: ws reconnect mengirim RPC start ke worker yang baru", async () => {
  // Worker PM2 yang di-restart boots tanpa instance. Main tinggal reconnect WS;
  // tanpa init ulang, device diam di disconnected walau transport sehat.
  const { WorkerClient } = require("../src/api/whatsapp/workerClient");
  const sent = [];
  const handlers = {};
  const transport = {
    closed: false,
    on: (name, handler) => {
      handlers[name] = handler;
    },
    send: (message) => {
      sent.push(message);
      return true;
    },
  };
  const client = new WorkerClient({
    key: "rec-key",
    device: { instance_key: "rec-key", link_mode: "qr" },
    transport,
  });
  client.hasSocket = true;
  client._info = { status: "connected", has_socket: true };

  assert.equal(typeof handlers.reconnect, "function");
  handlers.reconnect();
  await delay(10);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, "start");
  assert.equal(sent[0].args[0].key, "rec-key");
  assert.equal(client.hasSocket, false, "snapshot lama harus dibuang");

  client.handleMessage({ t: "rpc:ok", id: sent[0].id, result: {} });
  client.close();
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
