/**
 * Wiring event WhatsAppInstance -> handler aplikasi (DB, socket.io, webhook).
 *
 * Fungsi ini menjadi SATU-SATUNYA tempat pemetaan event instance ke aksi aplikasi,
 * dipakai baik oleh manager embedded (satu proses) maupun supervisor mode terpisah
 * (main memegang proxy worker). Dengan begitu perilaku kedua mode identik.
 */
const logger = require("../services/logger");
const { emitAll } = require("../services/realtime");
const { notify } = require("../services/webhook");
const { handleIncoming, handleStatusUpdates } = require("../services/messageHandler");
const { syncContacts, upsertContact } = require("../services/numberService");
const { scheduleReinit, cancelReinit } = require("./recovery");
const incomingDebug = require("../services/incomingDebug");

// Daftar nama event dari instance yang perlu diteruskan ke handler. Dipakai oleh
// supervisor untuk tahu event mana yang harus dikirim worker ke main.
const FORWARDED_EVENTS = [
  "state",
  "status",
  "message",
  "message:history",
  "message.update",
  "contacts:set",
  "contacts:upsert",
  "contacts:update",
];

function attachHandlers(instance) {
  instance.on("status", async ({ status, phone }) => {
    const current = instance.device;
    // Healing event-driven: begitu device terlihat disconnected, main langsung
    // menjadwalkan re-init singkat (tidak menunggu reconciler 120 detik). Worker
    // diberi kesempatan healing sendiri lebih dulu lewat `reconnect_pending`.
    // Dijadwalkan SEBELUM menulis DB agar tidak tertunda I/O database.
    if (current) {
      if (status === "disconnected") scheduleReinit(current);
      else if (status === "connected") cancelReinit(current.instance_key);
    }

    const patch = { status };
    if (status === "connected") {
      patch.last_connected_at = new Date();
      if (phone) patch.phone_number = phone;
    }
    try {
      await current.update(patch);
    } catch (err) {
      logger.error({ err, device: current?.id }, "Gagal menyimpan status device");
    }
    emitAll("device:status", { device_id: current?.id, status });
    notify("connection", current, { status, phone });
  });

  instance.on("state", (info) => {
    if (!info || !instance.device) return;
    // Snapshot bisa datang tanpa transisi `status` (mis. worker baru melapor state
    // setelah restart). Bila terlihat disconnected dan tidak ada healing internal,
    // jadwalkan healing yang sama (idempoten per instance_key).
    if (info.status === "connected") {
      cancelReinit(instance.device.instance_key);
    } else if (
      info.status === "disconnected" &&
      !info.has_socket &&
      !info.reconnect_pending &&
      !info.replaced &&
      !info.bounded
    ) {
      scheduleReinit(instance.device);
    }
  });

  instance.on("message", (msg) => {
    // Debug E: bridge memanggil handler aplikasi (DB/socket/webhook).
    incomingDebug.trace("E:bridge", msg?.key?.id, { device: instance.device?.id });
    handleIncoming(instance.device, instance, msg);
  });
  // History sync (reconnect): simpan pesan lama/missed tanpa memicu auto-reply & webhook.
  instance.on("message:history", (messages) => {
    incomingDebug.traceBatch("E:bridge-history", messages, { device: instance.device?.id });
    for (const msg of messages) handleIncoming(instance.device, instance, msg, { fromHistory: true });
  });
  instance.on("message.update", (updates) => handleStatusUpdates(instance.device, updates));

  const syncContactSafe = (payload, source) => {
    Promise.resolve(syncContacts(instance.device, payload)).catch((err) =>
      logger.warn({ err: err.message, device: instance.device?.id, source }, "Gagal sync kontak WhatsApp"),
    );
  };
  instance.on("contacts:set", (contacts) => syncContactSafe(contacts, "history.set"));
  instance.on("contacts:upsert", (contacts) => syncContactSafe(contacts, "upsert"));
  instance.on("contacts:update", (updates) => {
    // contacts.update biasanya berisi patch parsial; upsert per item agar notify/jid/lid terbarui.
    const list = Array.isArray(updates) ? updates : [];
    for (const c of list) {
      const jid = c?.id?.endsWith?.("@s.whatsapp.net") ? c.id : c?.jid?.endsWith?.("@s.whatsapp.net") ? c.jid : null;
      const lid = c?.lid?.endsWith?.("@lid") ? c.lid : c?.id?.endsWith?.("@lid") ? c.id : null;
      const nameNotify = c?.notify || c?.name || c?.verifiedName || c?.pushName || null;
      if (!jid && !lid && !nameNotify) continue;
      Promise.resolve(upsertContact(instance.device, { jid, lid, notify: nameNotify })).catch((err) =>
        logger.warn({ err: err.message, device: instance.device?.id, source: "update" }, "Gagal update kontak WhatsApp"),
      );
    }
  });

  return instance;
}

module.exports = { attachHandlers, FORWARDED_EVENTS };
