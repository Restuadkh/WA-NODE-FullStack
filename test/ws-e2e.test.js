// Tes end-to-end jalur WebSocket (F6c) TANPA PM2: worker palsu membuka server WS,
// main menyambung sebagai client, lalu memastikan:
//   1. RPC kirim (sendText) -> sendAndStore -> baris pesan keluar tersimpan,
//   2. event masuk dari worker -> baris pesan masuk tersimpan.
//
// Ini menutup celah "pesan dikirim dari dashboard tetapi tidak terekam", yang tidak
// tercakup tes transport murni (hanya handshake/RPC) maupun tes mode embedded.
const os = require("os");
const fs = require("fs");
const path = require("path");
const { fork } = require("child_process");

const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-ws-e2e-"));
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: path.join(authDir, "tidak-ada.env"),
  NODE_ENV: "test",
  DB_DIALECT: "sqlite",
  DB_STORAGE: ":memory:",
  JWT_SECRET: "test-secret-test-secret-test-secret",
  WHATSAPP_ENABLED: "true",
  WA_ARCH: "separated",
  WA_WORKER_TRANSPORT: "ws",
  AUTH_DIR: authDir,
  MEDIA_DIR: path.join(authDir, "media"),
  CONTACT_DIR: path.join(authDir, "contact"),
  WEBHOOK_URL: "",
  LOG_LEVEL: "silent",
});

const test = require("node:test");
const assert = require("node:assert/strict");

const sequelize = require("../src/config/database");
const { Device, Message, Chat } = require("../src/api/models");
const { WorkerClient } = require("../src/api/whatsapp/workerClient");
const { attachHandlers } = require("../src/api/whatsapp/instanceBridge");
const { sendAndStore } = require("../src/api/services/messageService");
const { createClientTransport } = require("../src/worker/transport");
const { probePort } = require("../src/api/whatsapp/workerLauncher")._internal;

const FAKE_WORKER = path.join(__dirname, "fixtures", "fakeWorker.js");
const TOKEN = "token-ws-e2e";
const KEY = "ws-e2e-key";

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, { tries = 100, every = 50 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const value = await fn();
    if (value) return value;
    await delay(every);
  }
  throw new Error("timeout menunggu kondisi");
}

const incoming = (text, jid = "628111111111@s.whatsapp.net") => ({
  key: { remoteJid: jid, fromMe: false, id: `WSIN${Math.random()}` },
  pushName: "Budi",
  messageTimestamp: Math.floor(Date.now() / 1000),
  message: { conversation: text },
});

let child;
let transport;
let client;
let device;

test.before(async () => {
  await sequelize.sync({ force: true });
  device = await Device.create({ name: "WS E2E", instance_key: KEY, status: "pending_qr", link_mode: "qr" });

  const port = await probePort(0, "127.0.0.1");
  assert.ok(port, "port ephemeral tersedia");

  child = fork(FAKE_WORKER, [], {
    serialization: "advanced",
    env: {
      ...process.env,
      WA_WORKER_KEY: KEY,
      WA_WORKER_TOKEN: TOKEN,
      WA_WORKER_TRANSPORT: "ws",
      WA_WORKER_HOST: "127.0.0.1",
      WA_WORKER_PORT: String(port),
    },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });

  transport = createClientTransport({ kind: "ws", host: "127.0.0.1", port, token: TOKEN });
  client = new WorkerClient({ device, transport, key: KEY });
  attachHandlers(client);

  // Wiring yang sama dengan workerSupervisor: teruskan frame ke client lalu ack event.
  // Tanpa ini balasan RPC tidak pernah diselesaikan (start() akan timeout).
  transport.on("message", (message) => {
    try {
      client.handleMessage(message);
    } finally {
      if (message?.t === "event" && message.seq != null) {
        try {
          transport.send({ t: "event:ack", seq: message.seq });
        } catch {
          /* abaikan */
        }
      }
    }
  });

  // start() masuk antrean sampai handshake WS selesai.
  await client.start();
  await waitFor(() => client.online);
});

test.after(async () => {
  try {
    client?.close();
  } catch {
    /* abaikan */
  }
  try {
    transport?.close();
  } catch {
    /* abaikan */
  }
  try {
    child?.kill();
  } catch {
    /* abaikan */
  }
  await sequelize.close().catch(() => {});
  await delay(100);
  fs.rmSync(authDir, { recursive: true, force: true });
});

test("WS: RPC sendText lewat worker tersimpan sebagai pesan keluar", async () => {
  const jid = "628123456789@s.whatsapp.net";
  const { result, storageFailed, message } = await sendAndStore({
    device,
    instance: client,
    to: jid,
    send: (inst, target) => inst.sendText(target, "halo lewat WS"),
    preview: { type: "text", body: "halo lewat WS" },
  });

  assert.equal(storageFailed, false, "pesan tidak boleh dianggap gagal simpan");
  assert.ok(result?.key?.id?.startsWith("fake-out-"), "hasil RPC dari worker WS");
  assert.ok(message?.id, "baris pesan keluar tersimpan");

  const chat = await Chat.findOne({ where: { device_id: device.id, wa_jid: jid } });
  assert.ok(chat, "chat tujuan terbentuk");
  const stored = await Message.findOne({ where: { wa_message_id: result.key.id } });
  assert.ok(stored, "pesan keluar ada di DB");
  assert.equal(stored.direction, "outgoing");
  assert.equal(stored.body, "halo lewat WS");
  assert.equal(stored.chat_id, chat.id);
});

test("WS: event pesan masuk dari worker tersimpan ke chat yang sama", async () => {
  const jid = "628123456789@s.whatsapp.net";
  const msg = incoming("balasan masuk via WS", jid);
  await client.send("emit", ["message", msg]);

  const chat = await Chat.findOne({ where: { device_id: device.id, wa_jid: jid } });
  const stored = await waitFor(() => Message.findOne({ where: { chat_id: chat.id, wa_message_id: msg.key.id } }));
  assert.equal(stored.direction, "incoming");
  assert.equal(stored.body, "balasan masuk via WS");

  // Chat yang sama menampung dua arah.
  const count = await Message.count({ where: { chat_id: chat.id } });
  assert.ok(count >= 2);
});

test("WS: event yang sama dikirim ulang tidak membuat duplikat", async () => {
  const jid = "628123456789@s.whatsapp.net";
  const msg = incoming("dedupe via WS", jid);
  await client.send("emit", ["message", msg]);
  await client.send("emit", ["message", msg]);

  const chat = await Chat.findOne({ where: { device_id: device.id, wa_jid: jid } });
  await waitFor(async () => (await Message.count({ where: { chat_id: chat.id, wa_message_id: msg.key.id } })) === 1);
  const count = await Message.count({ where: { chat_id: chat.id, wa_message_id: msg.key.id } });
  assert.equal(count, 1, "unique wa_message_id mencegah duplikat");
});