// Tes mode TERPISAH (`WA_ARCH=separated`): flow data + multi-worker.
//
// Memakai worker palsu (test/fixtures/fakeWorker.js) lewat WA_WORKER_ENTRY — tanpa
// Baileys/WhatsApp. Memverifikasi: fork 1 worker/device, event worker -> DB (flow data),
// RPC kirim, isolasi antar-worker, dan penghentian worker.
//
// Jalankan: npm test  (butuh sqlite3 untuk DB in-memory)
const os = require("os");
const fs = require("fs");
const path = require("path");

const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-worker-auth-"));
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: path.join(authDir, "tidak-ada.env"),
  NODE_ENV: "test",
  DB_DIALECT: "sqlite",
  DB_STORAGE: ":memory:",
  JWT_SECRET: "test-secret-test-secret-test-secret",
  WHATSAPP_ENABLED: "true",
  WA_ARCH: "separated",
  WA_WORKER_ENTRY: path.join(__dirname, "fixtures", "fakeWorker.js"),
  WA_WORKER_RESTART_DELAY_MS: "50",
  AUTH_DIR: authDir,
  MEDIA_DIR: path.join(authDir, "media"),
  CONTACT_DIR: path.join(authDir, "contact"),
  WEBHOOK_URL: "",
  PROTECT_ROUTES: "false",
  LOG_LEVEL: "silent",
});

const test = require("node:test");
const assert = require("node:assert/strict");

const sequelize = require("../src/config/database");
const { Device, Message, Chat } = require("../src/api/models");
const manager = require("../src/api/whatsapp/manager");

const incoming = (text, jid = "628111111111@s.whatsapp.net") => ({
  key: { remoteJid: jid, fromMe: false, id: `WID${Math.random()}` },
  pushName: "Budi",
  messageTimestamp: Math.floor(Date.now() / 1000),
  message: { conversation: text },
});

async function waitFor(fn, { tries = 80, delay = 50 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, delay));
  }
  throw new Error("timeout menunggu kondisi");
}

let deviceA;
let deviceB;

test.before(async () => {
  await sequelize.sync({ force: true });
  deviceA = await Device.create({ name: "Worker A", instance_key: "key-a", status: "pending_qr", link_mode: "qr" });
  deviceB = await Device.create({ name: "Worker B", instance_key: "key-b", status: "pending_qr", link_mode: "qr" });
});

test.after(async () => {
  await manager.stopAll();
  await sequelize.close().catch(() => {});
  fs.rmSync(authDir, { recursive: true, force: true });
});

test("arsitektur terpisah aktif", () => {
  assert.equal(manager.arch, "separated");
});

test("ensure(device) men-fork worker dan get() mengembalikan proxy", async () => {
  const client = await manager.ensure(deviceA);
  assert.ok(client, "client proxy ada");
  assert.equal(manager.get("key-a"), client);

  await waitFor(() => client.online);
  assert.equal(client.status, "connected");
  assert.equal(client.hasSocket, true);
  assert.equal(client.registered, true);
});

test("flow data: event 'message' dari worker tersimpan ke DB", async () => {
  const client = manager.get("key-a");
  await client.send("emit", ["message", incoming("halo dari worker A")]);

  const jid = "628111111111@s.whatsapp.net";
  const chat = await waitFor(() => Chat.findOne({ where: { device_id: deviceA.id, wa_jid: jid } }));
  const stored = await waitFor(() => Message.findOne({ where: { chat_id: chat.id } }));
  assert.match(stored.body, /halo dari worker A/);
});

test("RPC kirim: sendText mengembalikan hasil dari worker", async () => {
  const client = manager.get("key-a");
  const result = await client.sendText("628123456789@s.whatsapp.net", "pesan keluar");
  assert.ok(result?.key?.id?.startsWith("fake-out-"), "hasil RPC sendText dari worker");
});

test("multi-worker: 2 device -> 2 worker, event tidak tercampur", async () => {
  const clientB = await manager.ensure(deviceB);
  await waitFor(() => clientB.online);
  assert.notEqual(manager.get("key-a"), manager.get("key-b"), "worker berbeda per device");

  const jidB = "628222222222@s.whatsapp.net";
  await clientB.send("emit", ["message", incoming("pesan untuk B", jidB)]);

  const chatB = await waitFor(() => Chat.findOne({ where: { device_id: deviceB.id, wa_jid: jidB } }));
  const storedB = await waitFor(() => Message.findOne({ where: { chat_id: chatB.id } }));
  assert.match(storedB.body, /pesan untuk B/);

  // Pesan B tidak boleh masuk ke device A.
  const leakedChat = await Chat.findOne({ where: { device_id: deviceA.id, wa_jid: jidB } });
  assert.equal(leakedChat, null, "event worker B tidak bocor ke worker A");
});

test("stats(): snapshot worker (arch, pid, online) per device", () => {
  const s = manager.stats();
  assert.equal(s.arch, "separated");
  assert.equal(s.workers_total, 2);
  assert.equal(s.workers_online, 2);
  assert.deepEqual(
    s.workers.map((w) => w.name).sort(),
    ["Worker A", "Worker B"],
  );
  for (const w of s.workers) {
    assert.ok(w.pid > 0, "pid proses worker anak ada");
    assert.notEqual(w.pid, process.pid, "worker hidup di proses terpisah");
    assert.equal(w.connected, true);
    assert.equal(w.online, true);
    assert.equal(w.status, "connected");
  }
});

test("restart: worker yang crash dihidupkan ulang otomatis", async () => {
  const clientB = manager.get("key-b");
  assert.ok(clientB?.child);
  const oldChild = clientB.child;
  clientB.send("crash").catch(() => {}); // worker keluar tanpa membalas RPC

  const revived = await waitFor(
    () => {
      const client = manager.get("key-b");
      return client && client.child && client.child !== oldChild && client.online ? client : null;
    },
    { tries: 150, delay: 100 },
  );
  assert.notEqual(revived.child, oldChild, "worker baru di-fork");
  assert.equal(revived.online, true, "worker kembali online");
});

test("remove(device) mematikan worker dan menghapus entri", async () => {
  const clientA = manager.get("key-a");
  assert.ok(clientA);
  await manager.remove(deviceA);
  assert.equal(manager.get("key-a"), null, "entri worker A dibersihkan");
  // Worker B tetap hidup.
  assert.ok(manager.get("key-b"), "worker lain tidak ikut mati");
});
