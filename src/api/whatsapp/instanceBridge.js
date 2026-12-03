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

  instance.on("message", (msg) => handleIncoming(instance.device, instance, msg));
  // History sync (reconnect): simpan pesan lama/missed tanpa memicu auto-reply & webhook.
  instance.on("message:history", (messages) => {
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
