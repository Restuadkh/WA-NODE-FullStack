// Tes lapisan transport worker (F6b): codec jaringan + handshake token IPC.
//
// Memakai worker palsu (test/fixtures/fakeWorker.js) yang memakai transport server
// yang sama dengan worker sungguhan — jadi kontrak handshake + RPC ikut teruji.
//
// Jalankan: npm test
const os = require("os");
const fs = require("fs");
const path = require("path");
const { fork } = require("child_process");

const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-transport-auth-"));
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: path.join(authDir, "tidak-ada.env"),
  NODE_ENV: "test",
  JWT_SECRET: "test-secret-test-secret-test-secret",
  WHATSAPP_ENABLED: "false",
  AUTH_DIR: authDir,
  LOG_LEVEL: "silent",
});

const test = require("node:test");
const assert = require("node:assert/strict");

const { encode, decode } = require("../src/worker/transport/wire");
const { createClientTransport } = require("../src/worker/transport");

const FAKE_WORKER = path.join(__dirname, "fixtures", "fakeWorker.js");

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
