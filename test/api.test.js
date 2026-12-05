// Tes integrasi: API + DB SQLite in-memory + instance WhatsApp palsu (tanpa koneksi ke WhatsApp).
// Jalankan:  npm i --no-save sqlite3 && npm test
const os = require("os");
const fs = require("fs");
const path = require("path");

const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-auth-"));
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: path.join(authDir, "tidak-ada.env"),
  NODE_ENV: "test",
  DB_DIALECT: "sqlite",
  DB_STORAGE: ":memory:",
  JWT_SECRET: "test-secret-test-secret-test-secret",
  WHATSAPP_ENABLED: "false",
  WA_ARCH: "embedded",
  AUTH_DIR: authDir,
  MEDIA_DIR: path.join(authDir, "media"),
  CONTACT_DIR: path.join(authDir, "contact"),
  WEBHOOK_URL: "",
  PROTECT_ROUTES: "false",
  LOG_LEVEL: "silent",
  QUEUE_ENABLED: "true",
  QUEUE_MIN_DELAY_MS: "0",
  QUEUE_MAX_DELAY_MS: "0",
  QUEUE_HOURLY_LIMIT: "0",
  QUEUE_DAILY_LIMIT: "0",
  QUEUE_ACTIVE_HOURS: "",
  QUEUE_TYPING: "false",
  QUEUE_POLL_MS: "250",
});

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const sequelize = require("../src/config/database");
const { User, Device, Chat, Message, ContactName } = require("../src/api/models");
const app = require("../src/app");
const { initRealtime } = require("../src/api/services/realtime");
const manager = require("../src/api/whatsapp/manager");
const { handleIncoming, handleStatusUpdates } = require("../src/api/services/messageHandler");
const { parseContent, parseMedia, storeMessage } = require("../src/api/services/messageService");
const mediaStore = require("../src/api/services/mediaStore");
const { toJid, normalizePhoneDigits } = require("../src/api/whatsapp/jid");

// PNG 1x1 valid. sendMedia memvalidasi magic bytes sebelum menyerahkan ke Baileys.
const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAANSURBVBhXY/j///9/AAn7A/0FQ0XKAAAAAElFTkSuQmCC", "base64");

let server;
let base;
let adminToken;
let agentToken;
let device;
let instance;
const sent = []; // pesan yang "dikirim" lewat WhatsApp palsu

const call = async (method, url, { token, body } = {}) => {
  const res = await fetch(base + url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const incoming = (text, over = {}) => ({
  key: { remoteJid: "628111111111@s.whatsapp.net", fromMe: false, id: `ID${Math.random()}` },
  pushName: "Budi",
  messageTimestamp: Math.floor(Date.now() / 1000),
  message: { conversation: text },
  ...over,
});

test.before(async () => {
  await sequelize.sync({ force: true });
  await User.create({ name: "Admin", email: "admin@test.id", password: await bcrypt.hash("rahasia123", 4), role: "admin" });
  await User.create({ name: "Agen", email: "agen@test.id", password: await bcrypt.hash("rahasia123", 4), role: "agent" });

  server = http.createServer(app);
  initRealtime(server);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  await sequelize.close();
  fs.rmSync(authDir, { recursive: true, force: true });
});

test("unit: toJid, parseContent, parseMedia", () => {
  assert.equal(toJid("0812-3456-789"), "628123456789@s.whatsapp.net");
  assert.equal(toJid("+62 812 3456 789"), "628123456789@s.whatsapp.net");
  assert.equal(toJid("1203630@g.us"), "1203630@g.us");
  assert.throws(() => toJid("12"), /tidak valid/);
  assert.throws(() => toJid("bukan@jid"), /tidak valid/);
  assert.equal(toJid("628111111111@lid"), "628111111111@lid");

  assert.deepEqual(parseContent({ conversation: "halo" }), { type: "text", body: "halo" });
  assert.deepEqual(parseContent({ extendedTextMessage: { text: "reply" } }), { type: "text", body: "reply" });
  assert.deepEqual(parseContent({ imageMessage: { caption: "foto" } }), { type: "image", body: "[Gambar] foto" });
  assert.deepEqual(parseContent({ stickerMessage: {} }), { type: "sticker", body: "[Stiker]" });
  assert.deepEqual(parseContent({ audioMessage: { ptt: true } }), { type: "audio", body: "[Pesan suara]" });
  assert.equal(parseContent({ reactionMessage: {} }), null);
  assert.equal(parseContent({ protocolMessage: {} }), null);

  const media = parseMedia({ imageMessage: { mimetype: "image/jpeg", caption: "foto", width: 10, height: 20, fileLength: 100 } });
  assert.equal(media.kind, "image");
  assert.equal(media.mimetype, "image/jpeg");
  assert.equal(media.fileLength, 100);
  assert.equal(parseMedia({ audioMessage: { ptt: true, seconds: 3 } }).ptt, true);
  assert.equal(parseMedia({ conversation: "x" }), null);
});

test("health dan 404 JSON", async () => {
  const health = await call("GET", "/api/status");
  assert.equal(health.body.status, "ok");
  assert.equal(health.body.arch, "embedded");
  assert.equal(typeof health.body.workers_total, "number");
  assert.equal(typeof health.body.workers_online, "number");
  const nf = await call("GET", "/api/tidak-ada");
  assert.equal(nf.status, 404);
  assert.equal(nf.body.error, true);
});

test("formulir kontak publik: validasi, honeypot, dan penyimpanan", async () => {
  const invalid = await call("POST", "/api/contact", { body: { name: "A", email: "bukan-email", subject: "x", message: "pendek" } });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.body.fields.length >= 3);

  const bot = await call("POST", "/api/contact", {
    body: { name: "Bot", email: "bot@test.id", subject: "Spam", message: "pesan yang cukup panjang", website: "https://spam.test" },
  });
  assert.equal(bot.status, 400);

  const ok = await call("POST", "/api/contact", {
    body: { name: "Pelanggan", email: "Pelanggan@Test.id", subject: "Pertanyaan layanan", message: "Halo, saya ingin bertanya tentang device WhatsApp." },
  });
  assert.equal(ok.status, 201);
  assert.ok(ok.body.id);
  const stored = fs.readFileSync(path.join(process.env.CONTACT_DIR, "messages.jsonl"), "utf8");
  const record = JSON.parse(stored.trim().split("\n").at(-1));
  assert.equal(record.email, "pelanggan@test.id");
  assert.equal(record.id, ok.body.id);
  assert.ok(record.ipHash && record.ipHash.length === 24);
});

test("robots.txt dan sitemap.xml dapat diakses publik", async () => {
  const robots = await fetch(base + "/robots.txt");
  assert.equal(robots.status, 200);
  const robotsText = await robots.text();
  assert.match(robotsText, /Allow: \//);
  assert.match(robotsText, /Sitemap: .*\/sitemap\.xml/);

  const sitemap = await fetch(base + "/sitemap.xml");
  assert.equal(sitemap.status, 200);
  const xml = await sitemap.text();
  assert.match(xml, /<urlset/);
  assert.match(xml, /\/kebijakan-privasi/);
  assert.match(xml, /\/hubungi-kami/);
});

test("login: salah, benar, dan akses tanpa token", async () => {
  assert.equal((await call("POST", "/api/auth/login", { body: { email: "admin@test.id", password: "salah" } })).status, 401);
  assert.equal((await call("POST", "/api/auth/login", { body: { email: "x@x.id", password: "x" } })).status, 401);
  assert.equal((await call("POST", "/api/auth/login", { body: {} })).status, 400);

  const admin = await call("POST", "/api/auth/login", { body: { email: "Admin@Test.id", password: "rahasia123" } });
  assert.equal(admin.status, 200);
  adminToken = admin.body.token;
  agentToken = (await call("POST", "/api/auth/login", { body: { email: "agen@test.id", password: "rahasia123" } })).body.token;

  assert.equal((await call("GET", "/api/devices")).status, 401);
  assert.equal((await call("GET", "/api/devices", { token: "bukan-jwt" })).status, 401);
});

test("auth: token dengan akun yang sudah dihapus ditolak", async () => {
  // Bug produksi: JWT tetap valid setelah user dihapus -> req.user.id tidak ada di users,
  // sehingga INSERT messages.sent_by_user_id gagal (ER_NO_REFERENCED_ROW_2).
  const stale = jwt.sign(
    { id: "00000000-0000-4000-8000-000000000000", email: "hapus@test.id", role: "admin" },
    "test-secret-test-secret-test-secret",
    { algorithm: "HS256", expiresIn: "1h" },
  );
  const res = await call("GET", "/api/devices", { token: stale });
  assert.equal(res.status, 401);
  assert.match(res.body.message, /Akun tidak ditemukan/);
});

test("monitoring: /api/workers butuh admin, bentuk respons konsisten", async () => {
  assert.equal((await call("GET", "/api/workers")).status, 401);
  assert.equal((await call("GET", "/api/workers", { token: agentToken })).status, 403);

  const res = await call("GET", "/api/workers", { token: adminToken });
  assert.equal(res.status, 200);
  assert.equal(res.body.arch, "embedded");
  assert.equal(typeof res.body.workers_total, "number");
  assert.equal(typeof res.body.workers_online, "number");
  assert.ok(Array.isArray(res.body.workers));
});

test("device: hak akses, pembuatan, dan penyembunyian instance_key", async () => {
  assert.equal((await call("POST", "/api/devices", { token: agentToken, body: { name: "X" } })).status, 403);
  assert.equal((await call("POST", "/api/devices", { token: adminToken, body: {} })).status, 400);

  const created = await call("POST", "/api/devices", { token: adminToken, body: { name: "CS Utama", phone_number: "0812-111" } });
  assert.equal(created.status, 201);
  assert.ok(created.body.data.instance_key);
  const duplicate = await call("POST", "/api/devices", { token: adminToken, body: { name: "CS Duplikat", phone_number: "0812-111" } });
  assert.equal(duplicate.status, 409, "nomor WhatsApp tidak boleh dipakai dua device");
  device = await Device.findByPk(created.body.data.id);

  // Semua user (admin & agent) boleh melihat semua device.
  const asAdmin = await call("GET", "/api/devices", { token: adminToken });
  const asAgent = await call("GET", "/api/devices", { token: agentToken });
  assert.ok(asAdmin.body.data[0].instance_key);
  const agentView0 = asAgent.body.data.find((d) => d.id === device.id);
  assert.ok(agentView0, "agent melihat device");
  assert.equal(agentView0.instance_key, undefined);

  const qr = await call("GET", `/api/devices/${device.id}/qr`, { token: adminToken });
  assert.equal(qr.status, 200);
  assert.equal(qr.body.data.qr, null);
  assert.equal((await call("GET", "/api/devices/tidak-ada/qr", { token: adminToken })).status, 404);

  // Jadikan instance "terhubung" dengan socket palsu
  instance = manager.get(device.instance_key);
  assert.ok(instance);
  instance.status = "connected";
  instance.sock = {
    sendMessage: async (jid, content, opts) => {
      sent.push({ jid, content, opts });
      return { key: { id: `OUT${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    onWhatsApp: async (jid) => {
      // Simulasi lookup USync gagal sementara: kembalikan undefined (bukan "tidak ada").
      if (jid.startsWith("628999")) return undefined;
      return [{ jid, exists: !jid.startsWith("628000") }];
    },
    groupMetadata: async () => ({ subject: "Grup Teknisi" }),
    logout: async () => {},
    end() {},
    ev: { removeAllListeners() {} },
  };
});

test("device: webhook per device disimpan, disembunyikan dari agent, dan bisa diubah", async () => {
  const created = await call("POST", "/api/devices", {
    token: adminToken,
    body: {
      name: "Device Webhook",
      webhook_url: "https://contoh.id/hook",
      webhook_secret: "rahasia-webhook",
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.webhook_url, "https://contoh.id/hook");
  assert.equal(created.body.data.webhook_secret, "rahasia-webhook");
  assert.equal(created.body.data.webhook_configured, true);

  // Agent melihat semua device, tetapi instance_key/webhook disembunyikan.
  const agentView = (await call("GET", "/api/devices", { token: agentToken })).body.data.find(
    (d) => d.id === created.body.data.id,
  );
  assert.ok(agentView, "device terlihat oleh agent");
  assert.equal(agentView.webhook_url, undefined);
  assert.equal(agentView.webhook_secret, undefined);
  assert.equal(agentView.webhook_configured, true);

  const body = { name: "Diubah", webhook_url: "https://contoh.id/baru", webhook_secret: "" };
  assert.equal((await call("PUT", `/api/devices/${created.body.data.id}`, { token: agentToken, body })).status, 403);
  assert.equal(
    (await call("PUT", `/api/devices/${created.body.data.id}`, { token: adminToken, body: { webhook_url: "ftp://x" } })).status,
    400,
  );
  assert.equal(
    (await call("PUT", `/api/devices/${created.body.data.id}`, { token: adminToken, body: { webhook_url: "bukan-url" } })).status,
    400,
  );
  assert.equal((await call("PUT", `/api/devices/${created.body.data.id}`, { token: adminToken, body: { name: "  " } })).status, 400);

  const updated = await call("PUT", `/api/devices/${created.body.data.id}`, { token: adminToken, body });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.name, "Diubah");
  assert.equal(updated.body.data.webhook_url, "https://contoh.id/baru");
  assert.equal(updated.body.data.webhook_secret, null, "secret kosong = dihapus");

  // Instance yang sedang berjalan langsung memakai data device terbaru.
  const live = manager.get(created.body.data.instance_key);
  assert.ok(live);
  assert.equal(live.device.name, "Diubah");
  assert.equal(live.device.webhook_secret, null);

  // webhook_url kosong = webhook device dimatikan.
  const off = await call("PUT", `/api/devices/${created.body.data.id}`, { token: adminToken, body: { webhook_url: "" } });
  assert.equal(off.body.data.webhook_url, null);
  assert.equal(off.body.data.webhook_configured, false);

  await call("DELETE", `/api/devices/${created.body.data.id}`, { token: adminToken });
});

test("webhook: payload standar, header, signature HMAC, dan fallback global", async () => {
  const received = [];
  const receiver = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      received.push({ headers: req.headers, raw });
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
  });
  await new Promise((r) => receiver.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${receiver.address().port}/hook`;

  const config = require("../src/config/config");
  const { notify, sign } = require("../src/api/services/webhook");
  const waitFor = async (n) => {
    for (let i = 0; i < 100 && received.length < n; i++) await new Promise((r) => setTimeout(r, 20));
  };

  try {
    notify(
      "messages",
      { id: "dev-1", name: "Device 1", instance_key: "kunci", webhook_url: url, webhook_secret: "s3cr3t" },
      { body: "halo" },
    );
    await waitFor(1);
    assert.equal(received.length, 1);
    const payload = JSON.parse(received[0].raw);
    assert.equal(payload.version, "1.0");
    assert.equal(payload.event, "messages");
    assert.equal(payload.device_id, "dev-1");
    assert.equal(payload.device_name, "Device 1");
    assert.equal(payload.data.body, "halo");
    assert.ok(payload.id);
    assert.ok(payload.timestamp);
    assert.equal(payload.key, undefined, "instance_key tidak ikut dikirim");
    assert.equal(received[0].headers["x-webhook-event"], "messages");
    assert.equal(received[0].headers["x-webhook-id"], payload.id);
    assert.equal(received[0].headers["x-signature"], sign("s3cr3t", received[0].raw));

    // Fallback global: hanya event yang diizinkan yang dikirim, memakai WEBHOOK_SECRET.
    const oldUrl = config.webhook.url;
    const oldEvents = config.webhook.events;
    const oldSecret = config.webhook.secret;
    config.webhook.url = url;
    config.webhook.events = ["connection"];
    config.webhook.secret = "global-secret";
    try {
      notify("messages", { id: "dev-2", name: "Device 2" }, { body: "tidak boleh" });
      notify("connection", { id: "dev-2", name: "Device 2" }, { status: "connected" });
      await waitFor(2);
      assert.equal(received.length, 2, "event messages disaring untuk webhook global");
      assert.equal(JSON.parse(received[1].raw).event, "connection");
      assert.equal(received[1].headers["x-signature"], sign("global-secret", received[1].raw));
    } finally {
      config.webhook.url = oldUrl;
      config.webhook.events = oldEvents;
      config.webhook.secret = oldSecret;
    }
  } finally {
    receiver.closeAllConnections?.();
    await new Promise((r) => receiver.close(r));
  }
});

test("pesan masuk: tersimpan, dedupe, nama kontak, grup, pesan sistem diabaikan", async () => {
  const msg = incoming("Selamat pagi");
  await handleIncoming(device, instance, msg);
  await handleIncoming(device, instance, msg); // duplikat
  await handleIncoming(device, instance, incoming("", { message: { protocolMessage: {} } }));
  await handleIncoming(device, instance, incoming("status", { key: { remoteJid: "status@broadcast", id: "S1" } }));

  const chats = await Chat.findAll({ where: { device_id: device.id } });
  assert.equal(chats.length, 1);
  assert.equal(chats[0].contact_name, "Budi");
  assert.equal(chats[0].unread_count, 1);
  assert.equal(await Message.count({ where: { chat_id: chats[0].id } }), 1);

  await handleIncoming(device, instance, incoming("tes grup", { key: { remoteJid: "12036300@g.us", id: "G1", participant: "628222@s.whatsapp.net" } }));
  const group = await Chat.findOne({ where: { wa_jid: "12036300@g.us" } });
  assert.equal(group.is_group, true);
  assert.equal(group.contact_name, "Grup Teknisi");

  // Pesan yang dikirim dari ponsel sendiri
  await handleIncoming(device, instance, incoming("dibalas dari HP", { key: { remoteJid: "628111111111@s.whatsapp.net", fromMe: true, id: "ME1" } }));
  const mine = await Message.findOne({ where: { wa_message_id: "ME1" } });
  assert.equal(mine.direction, "outgoing");
  assert.equal(mine.status, "sent");
});

test("webhook: pesan offline/history diteruskan default (is_history=true)", async () => {
  const config = require("../src/config/config");
  const received = [];
  const receiver = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      received.push({ raw, headers: req.headers });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise((r) => receiver.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${receiver.address().port}/hook`;
  const waitFor = async (n) => {
    for (let i = 0; i < 100 && received.length < n; i++) await new Promise((r) => setTimeout(r, 20));
  };
  const oldUrl = device.webhook_url;
  const oldForward = config.webhook.forwardHistory;
  try {
    device.webhook_url = url;
    config.webhook.forwardHistory = true;

    await handleIncoming(
      device,
      instance,
      incoming("pesan saat offline", { key: { remoteJid: "628333333333@s.whatsapp.net", fromMe: false, id: "HIST-1" } }),
      { fromHistory: true },
    );
    await waitFor(1);
    assert.equal(received.length, 1, "pesan offline harus diteruskan ke webhook");
    const payload = JSON.parse(received[0].raw);
    assert.equal(payload.event, "messages");
    assert.equal(payload.data.body, "pesan saat offline");
    assert.equal(payload.data.is_history, true);
    const row = await Message.findOne({ where: { wa_message_id: "HIST-1" } });
    assert.equal(row.is_history, true);

    // forwardHistory=false -> kembali ke perilaku lama: tidak ada webhook.
    const before = received.length;
    config.webhook.forwardHistory = false;
    await handleIncoming(
      device,
      instance,
      incoming("offline kedua", { key: { remoteJid: "628333333333@s.whatsapp.net", fromMe: false, id: "HIST-2" } }),
      { fromHistory: true },
    );
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(received.length, before, "webhook dilewati saat forwardHistory=false");
  } finally {
    device.webhook_url = oldUrl;
    config.webhook.forwardHistory = oldForward;
    receiver.closeAllConnections?.();
    await new Promise((r) => receiver.close(r));
  }
});

test("contact_name: pesan masuk tidak menimpa nama kontak yang sudah terdaftar", async () => {
  const chat = await Chat.findOne({ where: { wa_jid: "628111111111@s.whatsapp.net" } });
  assert.equal(chat.contact_name, "Budi");

  // pushName berbeda pada pesan berikutnya tidak boleh mengubah contact_name
  // maupun nama kontak yang sudah terdaftar.
  await handleIncoming(
    device,
    instance,
    incoming("ganti nama?", { key: { remoteJid: "628111111111@s.whatsapp.net", id: "CN1" }, pushName: "Budi Ganti Nama" }),
  );
  await chat.reload();
  assert.equal(chat.contact_name, "Budi", "contact_name tidak ditimpa oleh pushName");

  const registered = await ContactName.findOne({
    where: { device_id: device.id, from_jid: "628111111111@s.whatsapp.net" },
  });
  assert.equal(registered.notify, "Budi", "kontak terdaftar tidak ditimpa oleh pushName");

  // Nomor baru yang belum terdaftar: kontak dibuat otomatis dari pushName.
  const { storeNumberName } = require("../src/api/services/numberService");
  await storeNumberName("628555000999@s.whatsapp.net", null, "Kontak Baru", device);
  const auto = await ContactName.findOne({
    where: { device_id: device.id, from_jid: "628555000999@s.whatsapp.net" },
  });
  assert.equal(auto?.notify, "Kontak Baru", "kontak baru ditambahkan otomatis");
  await auto.destroy();
});

test("kontak: dedupe nomor/LID dan ubah nama tersinkron ke semua baris identitas", async () => {
  const jidA = "628999000111@s.whatsapp.net";
  const lidA = "111111@lid";
  await ContactName.create({ device_id: device.id, from_jid: jidA, lid_user: lidA, notify: "Nama A" });
  await ContactName.create({ device_id: device.id, lid_user: lidA, notify: "Nama Lama" });
  await ContactName.create({ device_id: device.id, from_jid: "628999000222@s.whatsapp.net", notify: "Nama B" });

  const list = await call("GET", `/api/devices/${device.id}/contacts`, { token: adminToken });
  assert.equal(list.status, 200);
  const dup = list.body.data.filter((c) => c.lid === lidA || c.phone === "628999000111");
  assert.equal(dup.length, 1, "nomor/LID sama hanya tampil sekali di daftar");
  assert.equal(dup[0].merged_count, 2, "baris duplikat digabung");
  assert.equal(dup[0].phone, "628999000111");
  assert.equal(dup[0].lid, lidA);

  // Ubah nama dari dashboard -> semua baris identitas ikut diperbarui.
  const upd = await call("PATCH", `/api/devices/${device.id}/contacts/${dup[0].id}`, {
    token: adminToken,
    body: { notify: "Nama Baru" },
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.data.notify, "Nama Baru");
  assert.equal(upd.body.data.affected, 2, "semua baris identitas ikut diperbarui");
  const rows = await ContactName.findAll({ where: { device_id: device.id, lid_user: lidA } });
  assert.ok(rows.length >= 1);
  assert.ok(rows.every((r) => r.notify === "Nama Baru"), "notify disinkronkan ke semua baris identitas");

  // Validasi
  assert.equal((await call("PATCH", `/api/devices/${device.id}/contacts/${dup[0].id}`, { token: adminToken, body: {} })).status, 400);
  assert.equal((await call("PATCH", `/api/devices/${device.id}/contacts/tidak-ada`, { token: adminToken, body: { notify: "x" } })).status, 404);

  await ContactName.destroy({ where: { device_id: device.id, lid_user: lidA } });
  await ContactName.destroy({ where: { device_id: device.id, from_jid: "628999000222@s.whatsapp.net" } });
});

test("media masuk: diunduh, disimpan, dan disajikan dengan URL bertanda tangan", async () => {
  instance.downloadMedia = async () => Buffer.from("foto-biner");
  const msg = incoming("", {
    key: { remoteJid: "628777777777@s.whatsapp.net", fromMe: false, id: "IMG1" },
    message: {
      imageMessage: { mimetype: "image/jpeg", caption: "Bukti transfer", fileLength: 10, width: 100, height: 50 },
    },
  });
  await handleIncoming(device, instance, msg);

  const stored = await Message.findOne({ where: { wa_message_id: "IMG1" } });
  assert.equal(stored.type, "image");
  assert.equal(stored.media_caption, "Bukti transfer");
  assert.equal(stored.media_width, 100);
  assert.equal(stored.media_height, 50);
  assert.ok(stored.media_url);

  const [, , mediaDevice, mediaFile] = stored.media_url.split("/");
  const [diskFile, query] = mediaFile.split("?");
  const params = new URLSearchParams(query);
  const token = params.get("t");
  const exp = params.get("e");
  assert.equal(mediaStore.verify(mediaDevice, diskFile, token, exp), true);
  assert.ok(mediaStore.resolve(mediaDevice, diskFile));
  assert.equal(mediaStore.verify(mediaDevice, diskFile, "salah", exp), false);
  // URL kedaluwurs ditolak
  assert.equal(mediaStore.verify(mediaDevice, diskFile, token, String(Date.now() - 1000)), false);

  // Polling inbox tidak boleh mengganti URL media yang masih valid (video/GIF kedip).
  assert.equal(mediaStore.refreshUrl(stored.media_url), stored.media_url);
  const hampirKedaluwarsa = stored.media_url.replace(/e=\d+/, `e=${Date.now() + 1000}`);
  assert.notEqual(mediaStore.refreshUrl(hampirKedaluwarsa), hampirKedaluwarsa);

  const served = await fetch(`${base}${stored.media_url}`);
  assert.equal(served.status, 200);
  assert.equal(await served.text(), "foto-biner");
  assert.equal((await fetch(`${base}${stored.media_url.split("?")[0]}`)).status, 403);
});

test("kirim media dari dashboard: multipart, stiker, dan voice note", async () => {
  const chat = await Chat.findOne({ where: { wa_jid: "628777777777@s.whatsapp.net" } });
  const post = (form) =>
    fetch(`${base}/api/chats/${chat.id}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${agentToken}` },
      body: form,
    });

  const image = new FormData();
  image.append("file", new Blob([PNG_1X1], { type: "image/png" }), "foto.png");
  image.append("caption", "Halo");
  const resImage = await post(image);
  assert.equal(resImage.status, 201);
  const imageBody = await resImage.json();
  assert.equal(imageBody.data.type, "image");
  assert.ok(imageBody.data.media_url);
  assert.equal(Buffer.from(sent.at(-1).content.image).equals(PNG_1X1), true);
  assert.equal(sent.at(-1).content.caption, "Halo");

  const sticker = new FormData();
  sticker.append("file", new Blob([Buffer.from("webp")], { type: "image/webp" }), "stiker.webp");
  const resSticker = await post(sticker);
  assert.equal(resSticker.status, 201);
  assert.equal((await resSticker.json()).data.type, "sticker");
  assert.equal(sent.at(-1).content.sticker.toString(), "webp");

  const note = new FormData();
  note.append("file", new Blob([Buffer.from("ogg")], { type: "audio/ogg" }), "suara.ogg");
  note.append("ptt", "true");
  const resNote = await post(note);
  assert.equal(resNote.status, 201);
  const noteData = (await resNote.json()).data;
  assert.equal(noteData.type, "audio");
  assert.equal(noteData.media_ptt, true);
  assert.equal(sent.at(-1).content.ptt, true);
});

test("daftar chat, riwayat pesan (terbaru, urut naik), tandai dibaca", async () => {
  const list = await call("GET", `/api/devices/${device.id}/chats`, { token: agentToken });
  // Empat chat terbentuk dari tes sebelumnya: 628111111111 (privat), grup,
  // 628333333333 (pesan history), dan 628777777777 (media).
  const jids = list.body.data.map((c) => c.wa_jid).sort();
  assert.deepEqual(jids, [
    "12036300@g.us",
    "628111111111@s.whatsapp.net",
    "628333333333@s.whatsapp.net",
    "628777777777@s.whatsapp.net",
  ]);
  const chat = list.body.data.find((c) => c.wa_jid.startsWith("628111111111"));

  for (let i = 0; i < 5; i++) await handleIncoming(device, instance, incoming(`pesan ${i}`));
  const msgs = await call("GET", `/api/chats/${chat.id}/messages?limit=3`, { token: agentToken });
  assert.deepEqual(msgs.body.data.map((m) => m.body), ["pesan 2", "pesan 3", "pesan 4"]);

  const read = await call("POST", `/api/chats/${chat.id}/read`, { token: agentToken });
  assert.equal(read.body.data.unread_count, 0);
});

test("balas dari dashboard: sukses, validasi, dan device offline", async () => {
  const chat = await Chat.findOne({ where: { wa_jid: "628111111111@s.whatsapp.net" } });
  const ok = await call("POST", `/api/chats/${chat.id}/messages`, { token: agentToken, body: { text: "Baik kak" } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.direction, "outgoing");
  assert.equal(ok.body.data.wa_message_id, `OUT${sent.length}`);
  assert.equal(sent.at(-1).content.text, "Baik kak");

  assert.equal((await call("POST", `/api/chats/${chat.id}/messages`, { token: agentToken, body: { text: "  " } })).status, 400);
  assert.equal((await call("POST", `/api/chats/tidak-ada/messages`, { token: agentToken, body: { text: "x" } })).status, 404);

  instance.status = "disconnected";
  assert.equal((await call("POST", `/api/chats/${chat.id}/messages`, { token: agentToken, body: { text: "x" } })).status, 409);
  instance.status = "connected";
});

test("storeMessage: userId tidak dikenal disimpan anonim (tanpa FK error)", async () => {
  const chat = await Chat.findOne({ where: { wa_jid: "628111111111@s.whatsapp.net" } });
  const { message, created } = await storeMessage({
    device,
    chat,
    direction: "outgoing",
    type: "text",
    body: "dari akun yang sudah dihapus",
    waMessageId: "STALE-USER-1",
    userId: "00000000-0000-4000-8000-000000000000",
  });
  assert.equal(created, true);
  assert.equal(message.sent_by_user_id, null, "FK tidak boleh menolak; simpan sebagai anonim");
});

test("kirim kontak: vCard terkirim & tersimpan sebagai pesan [Kontak]", async () => {
  const priv = await Chat.findOne({ where: { wa_jid: "628111111111@s.whatsapp.net" } });
  const before = await Message.count({ where: { chat_id: priv.id } });
  const r = await call("POST", `/api/chats/${priv.id}/messages`, {
    token: agentToken,
    body: { contact: { name: "Test Nomor Baru", phone: "0896123345667" } },
  });
  assert.equal(r.status, 201);
  // Nomor lokal 08... dinormalisasi ke +62 otomatis.
  assert.match(r.body.data.body, /\[Kontak\] Test Nomor Baru \(\+62896123345667\)/);
  assert.equal(await Message.count({ where: { chat_id: priv.id } }), before + 1, "tersimpan di riwayat");
  const last = sent.at(-1);
  assert.ok(last.content?.contacts, "payload contacts Baileys");
  assert.equal(last.content.contacts.displayName, "Test Nomor Baru");
  assert.match(last.content.contacts.contacts[0].vcard, /BEGIN:VCARD/);
  assert.match(last.content.contacts.contacts[0].vcard, /TEL;type=CELL;type=VOICE;waid=62896123345667:\+62896123345667/);
  assert.match(last.content.contacts.contacts[0].vcard, /URL:https:\/\/wa\.me\/62896123345667/);

  // Penerima (di sisi WhatsApp) bisa langsung membalas: simulasi pesan masuk dari
  // nomor yang sama setelah menerima kartu kontak — masuk ke chat yang sama.
  const inst = manager.get(device.instance_key);
  await inst.emit("message", {
    key: { remoteJid: "62896123345667@s.whatsapp.net", fromMe: false, id: "INC_REPLY_CONTACT" },
    pushName: "Test Nomor Baru",
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: { conversation: "halo, saya nomor dari kartu kontak" },
  });
  await new Promise((r2) => setTimeout(r2, 300));
  const chat2 = await Chat.findOne({ where: { wa_jid: "62896123345667@s.whatsapp.net" } });
  assert.ok(chat2, "chat dari penerima vCard terbentuk otomatis");
  const incoming = await Message.findOne({ where: { wa_message_id: "INC_REPLY_CONTACT" } });
  assert.ok(incoming, "balasan penerima tersimpan");
  assert.equal(incoming.body, "halo, saya nomor dari kartu kontak");
});

test("kirim banyak kontak sekaligus: satu pesan berisi daftar vCard", async () => {
  const priv = await Chat.findOne({ where: { wa_jid: "628111111111@s.whatsapp.net" } });
  const r = await call("POST", `/api/chats/${priv.id}/messages`, {
    token: agentToken,
    body: {
      contacts: [
        { name: "Kontak Pertama", phone: "0896123345667" },
        { name: "Kontak Kedua", phone: "628123456789" },
        { name: "", phone: "+62 812-9999-8888" },
      ],
    },
  });
  assert.equal(r.status, 201);
  assert.match(r.body.data.body, /\[Kontak\] 3 kontak: Kontak Pertama, Kontak Kedua, \+6281299998888/);
  const last = sent.at(-1);
  assert.equal(last.content.contacts.displayName, "3 kontak");
  assert.equal(last.content.contacts.contacts.length, 3, "3 vCard dalam 1 pesan");
  assert.match(last.content.contacts.contacts[0].vcard, /TEL;type=CELL;type=VOICE;waid=62896123345667:\+62896123345667/);
  assert.match(last.content.contacts.contacts[2].vcard, /FN:6281299998888/, "tanpa nama pakai nomor");

  // Nomor tidak valid ditolak dengan 400.
  const bad = await call("POST", `/api/chats/${priv.id}/messages`, {
    token: agentToken,
    body: { contacts: [{ name: "Rusak", phone: "123" }] },
  });
  assert.equal(bad.status, 400);
});

test("pesanan masuk berupa reply: info kutipan tersimpan & tampil di Inbox", async () => {
  const priv = await Chat.findOne({ where: { wa_jid: "628111111111@s.whatsapp.net" } });
  // Kirim pesan keluar dulu, lalu penerima membalas dengan reply yang mengutip pesan itu.
  const out = await call("POST", `/api/chats/${priv.id}/messages`, {
    token: agentToken,
    body: { text: "pesan yang dikutip" },
  });
  const outMsg = out.body.data;
  const inst = manager.get(device.instance_key);
  await inst.emit("message", {
    key: { remoteJid: "628111111111@s.whatsapp.net", fromMe: false, id: "INC_REPLY_QUOTE" },
    pushName: "Budi",
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: {
      extendedTextMessage: {
        text: "ini balasan reply",
        contextInfo: {
          stanzaId: outMsg.wa_message_id,
          participant: `${normalizePhoneDigits(device.phone_number)}@s.whatsapp.net`,
          quotedMessage: { conversation: "pesan yang dikutip" },
        },
      },
    },
  });
  await new Promise((r2) => setTimeout(r2, 300));
  const inc = await Message.findOne({ where: { wa_message_id: "INC_REPLY_QUOTE" } });
  assert.ok(inc, "pesan reply tersimpan");
  assert.equal(inc.reply_to_wa_id, outMsg.wa_message_id, "menunjuk pesan yang dikutip");
  assert.equal(inc.reply_to_body, "pesan yang dikutip");
  assert.equal(inc.reply_to_from_me, true, "kutipan adalah pesan kita sendiri");
});

test("edit pesan: body diperbarui, teks sebelum edit tersimpan", async () => {
  const priv = await Chat.findOne({ where: { wa_jid: "628111111111@s.whatsapp.net" } });
  const out = await call("POST", `/api/chats/${priv.id}/messages`, {
    token: agentToken,
    body: { text: "teks asli sebelum edit" },
  });
  const outMsg = out.body.data;
  assert.equal(outMsg.body, "teks asli sebelum edit");
  assert.ok(!outMsg.edited_at, "belum diedit");

  const inst = manager.get(device.instance_key);
  // WhatsApp mengirim edit sebagai protocolMessage dengan editedMessage + key pesan lama.
  await inst.emit("message", {
    key: { remoteJid: "628111111111@s.whatsapp.net", fromMe: false, id: "EDIT_PROTO_1" },
    pushName: "Budi",
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: {
      protocolMessage: {
        key: { remoteJid: "628111111111@s.whatsapp.net", fromMe: true, id: outMsg.wa_message_id },
        type: 3,
        editedMessage: { conversation: "teks yang sudah diedit" },
      },
    },
  });
  await new Promise((r2) => setTimeout(r2, 300));
  const edited = await Message.findOne({ where: { wa_message_id: outMsg.wa_message_id } });
  assert.equal(edited.body, "teks yang sudah diedit", "body memuat teks terbaru");
  assert.equal(edited.edited_from, "teks asli sebelum edit", "teks lama tersimpan");
  assert.ok(edited.edited_at, "edited_at terisi");
  // Edit kedua: teks lama (pertama) tidak tertimpa.
  await inst.emit("message", {
    key: { remoteJid: "628111111111@s.whatsapp.net", fromMe: false, id: "EDIT_PROTO_2" },
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: {
      protocolMessage: {
        key: { remoteJid: "628111111111@s.whatsapp.net", fromMe: true, id: outMsg.wa_message_id },
        editedMessage: { conversation: "teks edit kedua" },
      },
    },
  });
  await new Promise((r2) => setTimeout(r2, 300));
  await edited.reload();
  assert.equal(edited.body, "teks edit kedua");
  assert.equal(edited.edited_from, "teks asli sebelum edit", "edited_from tetap teks asli");
});

test("reply: membalas pesan pribadi & grup menyertakan quoted key yang benar", async () => {
  // --- chat pribadi: balas pesan masuk pertama dari Budi
  const priv = await Chat.findOne({ where: { wa_jid: "628111111111@s.whatsapp.net" } });
  const inc = await Message.findOne({ where: { chat_id: priv.id, direction: "incoming" } });
  const r1 = await call("POST", `/api/chats/${priv.id}/messages`, { token: agentToken, body: { text: "ok kak", replyTo: inc.wa_message_id } });
  assert.equal(r1.status, 201);
  const quoted1 = sent.at(-1).opts?.quoted;
  assert.ok(quoted1, "quoted dikirim ke Baileys");
  // Baileys menuntut objek lengkap: { key, message } — bukan key saja.
  assert.ok(quoted1.message, "quoted menyertakan isi pesan (message)");
  assert.equal(quoted1.key.remoteJid, priv.wa_jid);
  assert.equal(quoted1.key.id, inc.wa_message_id);
  assert.equal(quoted1.key.fromMe, false);
  // Riwayat menyimpan potongan pesan yang dibalas
  assert.equal(r1.body.data.reply_to_wa_id, inc.wa_message_id);
  assert.equal(r1.body.data.reply_to_from_me, false);
  assert.ok(r1.body.data.reply_to_body);

  // --- balasan ke pesan yang tidak ada di chat ini -> 400
  const r2 = await call("POST", `/api/chats/${priv.id}/messages`, { token: agentToken, body: { text: "x", replyTo: "TIDAKADA" } });
  assert.equal(r2.status, 400);

  // --- grup: quoted key harus punya participant pengirim pesan asli
  const grup = await Chat.findOne({ where: { wa_jid: "12036300@g.us" } });
  const incG = await Message.findOne({ where: { chat_id: grup.id, direction: "incoming" } });
  assert.ok(incG.sender_jid, "pesan grup menyimpan participant pengirim");
  const r3 = await call("POST", `/api/chats/${grup.id}/messages`, { token: agentToken, body: { text: "siap", replyTo: incG.wa_message_id } });
  assert.equal(r3.status, 201);
  const quoted3 = sent.at(-1).opts?.quoted;
  assert.equal(quoted3.key.remoteJid, grup.wa_jid);
  assert.equal(quoted3.key.participant, incG.sender_jid);
});

test("history sync (reconnect): pesan lama disimpan tanpa auto-reply", async () => {
  // Riwayat ala Baileys: tipe "append", berisi pesan masuk & keluar saat device offline.
  const historyMsg = (text, jid, fromMe, id) => ({
    key: { remoteJid: jid, fromMe, id },
    pushName: fromMe ? undefined : "Kontak Lama",
    messageTimestamp: Math.floor(Date.now() / 1000) - 86400, // 1 hari lalu
    message: { conversation: text },
  });

  const sentBefore = sent.length;

  const old = historyMsg("halo lama", "628666666666@s.whatsapp.net", false, "HS1");
  const own = historyMsg("dikirim dari HP", "628666666666@s.whatsapp.net", true, "HS2");
  await handleIncoming(device, instance, old, { fromHistory: true });
  await handleIncoming(device, instance, own, { fromHistory: true });

  // Tersimpan di DB (masuk & keluar terbaca di dashboard)
  const chat = await Chat.findOne({ where: { wa_jid: "628666666666@s.whatsapp.net" } });
  assert.ok(chat, "chat dari history tersimpan");
  const msgs = await Message.findAll({ where: { chat_id: chat.id } });
  assert.equal(msgs.length, 2);
  assert.equal(msgs.find((m) => m.wa_message_id === "HS1").direction, "incoming");
  assert.equal(msgs.find((m) => m.wa_message_id === "HS2").direction, "outgoing");

  // Tidak ada auto-reply terkirim. Webhook history mengikuti WEBHOOK_FORWARD_HISTORY
  // (diuji terpisah); di sini device tidak punya URL sehingga tidak ada pengiriman.
  assert.equal(sent.length, sentBefore, "auto-reply tidak terpicu oleh history");

  // Untuk chat BARU dari history: last_message_at = waktu pesan history (sudah benar).
  // Pastikan juga tidak bisa dimundurkan oleh history yang datang belakangan.
  const before = new Date(chat.last_message_at).getTime();
  await handleIncoming(device, instance, historyMsg("lebih tua lagi", "628666666666@s.whatsapp.net", false, "HS3"), { fromHistory: true });
  await chat.reload();
  assert.equal(new Date(chat.last_message_at).getTime(), before, "last_message_at tidak dimundurkan oleh history");
});

test("status pesan keluar naik: sent -> delivered -> read, dan dikirim ke webhook", async () => {
  const received = [];
  const receiver = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      received.push({ headers: req.headers, raw });
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
  });
  await new Promise((r) => receiver.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${receiver.address().port}/hook`;
  const waitFor = async (n) => {
    for (let i = 0; i < 100 && received.length < n; i++) await new Promise((r) => setTimeout(r, 20));
  };

  const previousUrl = device.webhook_url;
  device.webhook_url = url;
  try {
    // Pesan keluar terakhir di chat pribadi (bukan pesan terakhir global — bisa dari grup).
    const privChat = await Chat.findOne({ where: { wa_jid: "628111111111@s.whatsapp.net" } });
    const msg = await Message.findOne({
      where: { chat_id: privChat.id, direction: "outgoing" },
      order: [["createdAt", "DESC"]],
    });
    const key = { id: msg.wa_message_id, fromMe: true };
    await handleStatusUpdates(device, [{ key, update: { status: 4 } }]);
    assert.equal((await msg.reload()).status, "read");
    await handleStatusUpdates(device, [{ key, update: { status: 3 } }]);
    assert.equal((await msg.reload()).status, "read");

    await waitFor(1);
    assert.equal(received.length, 1, "satu update status = satu webhook");
    const payload = JSON.parse(received[0].raw);
    assert.equal(payload.event, "message.update");
    assert.equal(received[0].headers["x-webhook-event"], "message.update");
    assert.equal(payload.data.id, key.id);
    assert.equal(payload.data.jid, "628111111111@s.whatsapp.net");
    assert.equal(payload.data.phone_number, "628111111111", "nomor WhatsApp dilampirkan");
    assert.equal(payload.data.lid, null, "tanpa LID karena nomor sudah diketahui");
    assert.equal(payload.data.from_me, true);
    assert.equal(payload.data.status, "read");
    assert.equal(payload.data.previous_status, "sent");
    assert.equal(payload.data.message_id, msg.id);
    assert.equal(payload.data.chat_id, msg.chat_id);
    assert.ok(payload.data.timestamp > 0, "waktu pesan (epoch detik) ikut dikirim");

    // Status yang tidak naik tidak memicu webhook tambahan.
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(received.length, 1);
  } finally {
    device.webhook_url = previousUrl;
    receiver.closeAllConnections?.();
    await new Promise((r) => receiver.close(r));
  }
});

test("webhook identity: utamakan nomor WhatsApp, @lid hanya bila nomor tidak diketahui", async () => {
  const { resolveWebhookIdentity } = require("../src/api/services/numberService");
  const deviceObj = { id: device.id };

  // 1. Nomor tersedia dari key pesan -> dipakai, LID dilampirkan sebagai referensi.
  let r = await resolveWebhookIdentity(deviceObj, {
    jid: "555@lid",
    contactJid: "628123000111@s.whatsapp.net",
    contactLid: "555@lid",
  });
  assert.equal(r.jid, "628123000111@s.whatsapp.net");
  assert.equal(r.phone_number, "628123000111");
  assert.equal(r.lid, "555@lid");

  // 2. JID berupa @lid yang punya pemetaan di tabel kontak -> dipetakan ke nomor.
  const lid = "777001@lid";
  await ContactName.create({
    device_id: device.id,
    from_jid: "628777000111@s.whatsapp.net",
    lid_user: lid,
    notify: "Tujuh",
  });
  r = await resolveWebhookIdentity(deviceObj, { jid: lid, contactJid: null, contactLid: lid });
  assert.equal(r.jid, "628777000111@s.whatsapp.net");
  assert.equal(r.phone_number, "628777000111");
  assert.equal(r.lid, lid);

  // 3. Tanpa nomor sama sekali -> kirim @lid apa adanya.
  r = await resolveWebhookIdentity(deviceObj, { jid: "999888@lid", contactJid: null, contactLid: "999888@lid" });
  assert.equal(r.jid, "999888@lid");
  assert.equal(r.phone_number, null);
  assert.equal(r.lid, "999888@lid");

  // 4. Grup tidak diganti dengan nomor pengirim.
  r = await resolveWebhookIdentity(deviceObj, {
    jid: "12345@g.us",
    contactJid: "628123000111@s.whatsapp.net",
    contactLid: null,
  });
  assert.equal(r.jid, "12345@g.us");
  assert.equal(r.phone_number, null);

  await ContactName.destroy({ where: { device_id: device.id, lid_user: lid } });
});

test("gateway API: key, normalisasi nomor, nomor tidak terdaftar, device offline", async () => {
  const key = device.instance_key;
  const post = (path, body) => call("POST", `/api/message/${path}?key=${key}`, { body });

  assert.equal((await call("POST", "/api/message/text", { body: { id: "0811", message: "x" } })).status, 403);
  assert.equal((await call("POST", "/api/message/text?key=salah", { body: { id: "0811", message: "x" } })).status, 403);
  assert.equal((await post("text", { message: "tanpa tujuan" })).status, 400);
  assert.equal((await post("text", { id: "081234567890" })).status, 400);

  const ok = await post("text", { id: "081234567890", message: "Tagihan Oktober" });
  assert.equal(ok.status, 201);
  assert.equal(sent.at(-1).jid, "6281234567890@s.whatsapp.net");
  assert.ok(await Chat.findOne({ where: { wa_jid: "6281234567890@s.whatsapp.net" } }), "pesan API muncul di inbox");

  assert.equal((await post("text", { id: "628000000000", message: "x" })).status, 422);
  // Lookup nomor gagal sementara (undefined) BUKAN alasan menolak: kirim tetap dilanjutkan.
  assert.equal((await post("text", { id: "628999000111", message: "x" })).status, 201);

  instance.status = "disconnected";
  assert.equal((await post("text", { id: "0811222333", message: "x" })).status, 409);
  instance.status = "connected";
});

test("gateway API: token bearer saat PROTECT_ROUTES aktif", async () => {
  const config = require("../src/config/config");
  config.gatewayApi.protect = true;
  config.gatewayApi.token = "token-rahasia";
  try {
    const url = `/api/message/text?key=${device.instance_key}`;
    const body = { id: "0811222333", message: "x" };
    assert.equal((await call("POST", url, { body })).status, 403);
    assert.equal((await call("POST", url, { token: "salah", body })).status, 403);
    assert.equal((await call("POST", url, { token: "token-rahasia", body })).status, 201);
  } finally {
    config.gatewayApi.protect = false;
  }
});

test("socket.io: wajib JWT, menerima message:new di room device", async (t) => {
  let io;
  try {
    ({ io } = require("../frontend/node_modules/socket.io-client"));
  } catch {
    return t.skip("socket.io-client tidak terpasang (cd frontend && npm i)");
  }

  const noAuth = io(base, { transports: ["websocket"], reconnection: false });
  await new Promise((resolve, reject) => {
    noAuth.on("connect", () => reject(new Error("seharusnya ditolak")));
    noAuth.on("connect_error", (e) => {
      assert.match(e.message, /unauthorized/);
      resolve();
    });
  });
  noAuth.close();

  const client = io(base, { transports: ["websocket"], auth: { token: agentToken }, reconnection: false });
  await new Promise((r) => client.on("connect", r));
  client.emit("join:device", device.id);
  await new Promise((r) => setTimeout(r, 100));

  const got = new Promise((r) => client.on("message:new", r));
  await handleIncoming(device, instance, incoming("realtime!", { key: { remoteJid: "628444444444@s.whatsapp.net", id: "RT1" } }));
  const payload = await Promise.race([got, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 2000))]);
  assert.equal(payload.message.body, "realtime!");
  client.close();
});

test("restore: sesi lama di folder auth diadopsi menjadi device", async () => {
  fs.mkdirSync(path.join(authDir, "sesi-lama-123"));
  await manager.restoreAll();
  const adopted = await Device.findOne({ where: { instance_key: "sesi-lama-123" } });
  assert.ok(adopted);
  assert.equal(adopted.status, "disconnected");
});

test("reconnect: timer tiap instance terpisah, stop sesi lain tidak membatalkannya", async () => {
  const { WhatsAppInstance } = require("../src/api/whatsapp/instance");
  const a = new WhatsAppInstance({ key: "multi-a" });
  const b = new WhatsAppInstance({ key: "multi-b" });
  let startedA = 0;
  let startedB = 0;
  a.start = () => {
    startedA += 1;
  };
  b.start = () => {
    startedB += 1;
  };

  a._scheduleReconnect(10);
  b._scheduleReconnect(10);
  a.stop(); // hanya instance A yang dihentikan
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(startedA, 0, "timer instance yang dihentikan dibatalkan");
  assert.equal(startedB, 1, "timer instance lain tetap berjalan");
  b.stop();
});

test("start terbatas: retry otomatis maksimal 3x lalu berhenti + cooldown", async () => {
  const { WhatsAppInstance } = require("../src/api/whatsapp/instance");
  const a = new WhatsAppInstance({ key: "bounded-x" });
  a.start = () => Promise.resolve(a); // stub: tidak benar-benar konek
  a.authState = { creds: { registered: false } };

  // Sesi terbatas disiapkan manual (start() asli dinonaktifkan karena WHATSAPP_ENABLED=false di test)
  a.bounded = { max: 3, count: 0 };
  const close = () => a._onClose({ output: { statusCode: 428 } }); // koneksi gagal umum

  await close(); // percobaan 1
  await close(); // percobaan 2
  assert.ok(a.bounded, "masih dalam sesi setelah 2 percobaan");
  assert.ok(a.reconnectTimer, "percobaan ke-3 terjadwal otomatis");

  await close(); // percobaan 3 = batas
  assert.equal(a.bounded, null, "sesi berhenti setelah 3 percobaan");
  assert.equal(a.reconnectTimer, null);
  assert.ok(a.boundedCooldownUntil > Date.now(), "cooldown aktif setelah gagal");

  a.stop(); // bersihkan timer & status
});

test("healing langsung: transisi disconnected langsung menjadwalkan reconnect di worker", async () => {
  const { WhatsAppInstance } = require("../src/api/whatsapp/instance");
  const a = new WhatsAppInstance({ key: "heal-now" });
  a.authState = { creds: { registered: true } };
  let scheduled = 0;
  a._scheduleReconnect = (delay) => {
    scheduled += 1;
    assert.equal(delay, 0, "healing langsung memakai delay 0, bukan backoff lambat");
  };

  a._setStatus("disconnected");
  // _setStatus menjadwalkan evaluasi singkat; jalankan varian tanpa jeda agar tes cepat.
  a._healDisconnected(0);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(scheduled, 1, "device disconnected langsung di-heal tanpa menunggu watchdog");

  a.stop();
});

test("healing langsung: tidak menyentuh replaced/bounded/belum terdaftar/cooldown/stopped", async () => {
  const { WhatsAppInstance } = require("../src/api/whatsapp/instance");
  const make = (key, patch = {}) => {
    const inst = new WhatsAppInstance({ key });
    inst.authState = { creds: { registered: true } };
    inst.status = "disconnected";
    Object.assign(inst, patch);
    let count = 0;
    inst._scheduleReconnect = () => {
      count += 1;
    };
    return { inst, get count() { return count; } };
  };

  const replaced = make("heal-replaced", { replaced: true });
  replaced.inst._healDisconnected(0);

  const bounded = make("heal-bounded", { bounded: { max: 3, count: 3 } });
  bounded.inst._healDisconnected(0);

  const unregistered = make("heal-new");
  unregistered.inst.authState = { creds: { registered: false } };
  unregistered.inst._healDisconnected(0);

  const cooldown = make("heal-cooldown", { boundedCooldownUntil: Date.now() + 60_000 });
  cooldown.inst._healDisconnected(0);

  const stopped = make("heal-stopped", { stopped: true });
  stopped.inst._healDisconnected(0);

  await new Promise((r) => setTimeout(r, 20));
  for (const c of [replaced, bounded, unregistered, cooldown, stopped]) {
    assert.equal(c.count, 0, "kondisi terminal tidak boleh di-heal otomatis");
    c.inst.stop();
  }
});

test("hapus device: hanya admin, membersihkan chat/pesan", async () => {
  assert.equal((await call("DELETE", `/api/devices/${device.id}`, { token: agentToken })).status, 403);
  assert.equal((await call("DELETE", `/api/devices/${device.id}`, { token: adminToken })).status, 200);
  assert.equal(await Device.count({ where: { id: device.id } }), 0);
  assert.equal(await Chat.count({ where: { device_id: device.id } }), 0);
  assert.equal(await Message.count(), 0);
  assert.equal((await call("GET", `/api/devices/${device.id}/qr`, { token: adminToken })).status, 404);
});

test("manajemen user: buat, ubah, dan hapus", async () => {
  const created = await call("POST", "/api/users", {
    token: adminToken,
    body: { name: "Agen Dua", email: "agen2@test.id", password: "rahasia123", role: "agent" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.role, "agent");
  const uid = created.body.data.id;

  // email duplikat ditolak, password pendek ditolak, hanya admin yang boleh mengakses
  assert.equal((await call("POST", "/api/users", { token: adminToken, body: { name: "X", email: "agen2@test.id", password: "rahasia123" } })).status, 409);
  assert.equal((await call("POST", "/api/users", { token: adminToken, body: { name: "X", email: "x@x.id", password: "123" } })).status, 400);
  assert.equal((await call("GET", "/api/users", { token: agentToken })).status, 403);

  // semua user boleh melihat semua device
  const agen2Token = (await call("POST", "/api/auth/login", { body: { email: "agen2@test.id", password: "rahasia123" } })).body.token;
  assert.ok((await call("GET", "/api/devices", { token: agen2Token })).body.data.length > 0);

  // ubah nama dan role
  const updated = await call("PUT", `/api/users/${uid}`, { token: adminToken, body: { name: "Agen Diubah", role: "admin" } });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.name, "Agen Diubah");
  assert.equal(updated.body.data.role, "admin");

  // admin terakhir tidak boleh diturunkan/dihapus
  assert.equal((await call("DELETE", `/api/users/${uid}`, { token: adminToken })).status, 200);
  const adminUser = await User.findOne({ where: { email: "admin@test.id" } });
  assert.equal((await call("PUT", `/api/users/${adminUser.id}`, { token: adminToken, body: { role: "agent" } })).status, 409);
  assert.equal((await call("DELETE", `/api/users/${adminUser.id}`, { token: adminToken })).status, 409);
});

