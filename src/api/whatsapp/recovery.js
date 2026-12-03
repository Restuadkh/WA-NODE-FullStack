"use strict";

/**
 * Jaring pengaman pemulihan instance yang "nyangkut" di kondisi terputus.
 *
 * Reconnect normal sudah ada di dalam WhatsAppInstance (backoff + watchdog), dan
 * worker yang crash sudah dihidupkan ulang supervisor/PM2. Namun ada kondisi yang
 * tidak tertutup keduanya, misalnya worker PM2 dimulai ulang: proses baru tidak
 * punya instance Baileys, sementara koneksi WS main↔worker sudah sehat kembali.
 *
 * Modul ini menjalankan reconciler berkala di main. Ia HANYA mengirim `start()`
 * ulang (tanpa opsi bounded) untuk instance yang memang tidak punya socket aktif.
 * Tidak menyentuh sesi logged_out, socket yang masih hidup (QR menunggu scan),
 * maupun sesi start-terbatas yang sedang retry / cooldown dari endpoint QR.
 *
 * Satu device tetap ditangani oleh satu instance/proses: `ensure()` idempoten dan
 * `WhatsAppInstance.start()` punya guard `starting`/`sock`, jadi tidak ada socket
 * ganda walau reconciler berbarengan dengan event reconnect.
 */
const config = require("../../config/config");
const logger = require("../services/logger");

// Batas bawah 30 detik: mencegah interval agresif membanjiri worker dengan RPC.
const INTERVAL_MS = Math.max(30_000, config.whatsapp.recoverIntervalMs);
const DEVICE_STATUSES = ["connected", "disconnected", "pending_qr"];

let timer = null;
let running = false;

function snapshot(inst) {
  if (!inst || typeof inst.info !== "function") return {};
  try {
    return inst.info() || {};
  } catch {
    return {};
  }
}

// Putuskan apakah instance perlu di-init ulang. Diekspor untuk diuji tanpa DB.
function shouldReinit(inst) {
  if (!inst) return true; // belum ada instance -> ensure() akan membuat + start
  if (inst.online) return false;

  const info = snapshot(inst);
  if (info.status === "logged_out" || inst.status === "logged_out") return false;
  // Socket masih hidup (mis. pending_qr menunggu scan): jangan ganggu.
  if (info.has_socket) return false;
  // Retry terbatas dari endpoint QR masih berjalan / sedang cooldown.
  if (info.bounded) return false;
  if (Number(info.cooldown_ms) > 0) return false;

  return true;
}

async function loadDevices() {
  // Dimuat lambat agar modul ini tetap bisa dipakai/ diuji tanpa membuka DB.
  const { Op } = require("sequelize");
  const { Device } = require("../models");
  return Device.findAll({ where: { status: { [Op.in]: DEVICE_STATUSES } } });
}

/**
 * Satu putaran reconciler. `mgr`/`devices` boleh disuntik untuk pengujian.
 * Mengembalikan jumlah instance yang dicoba di-init ulang.
 */
async function reconcileOnce(mgr, devices) {
  if (running) return 0;
  running = true;
  const manager = mgr || require("./manager");
  let reinit = 0;
  try {
    const list = devices || (await loadDevices());
    for (const device of list) {
      const key = device.instance_key;
      if (!key) continue;
      try {
        if (!shouldReinit(manager.get(key))) continue;
        await manager.ensure(device);
        reinit += 1;
        logger.info({ key, device: device.id }, "Re-init instance yang terputus");
      } catch (err) {
        logger.warn({ err, key, device: device.id }, "Gagal re-init instance");
      }
    }
  } catch (err) {
    logger.error({ err }, "Gagal memuat device untuk pemulihan berkala");
  } finally {
    running = false;
  }
  return reinit;
}

async function tick() {
  if (!config.whatsapp.enabled) return;
  const devices = await loadDevices().catch((err) => {
    logger.error({ err }, "Gagal memuat device untuk pemulihan berkala");
    return null;
  });
  if (devices) await reconcileOnce(null, devices);
}

function startRecovery() {
  if (timer || INTERVAL_MS <= 0 || !config.whatsapp.enabled) return timer;
  timer = setInterval(() => {
    tick().catch((err) => logger.error({ err }, "Pemulihan berkala gagal"));
  }, INTERVAL_MS);
  timer.unref?.();
  logger.info(`Pemulihan instance berkala aktif (setiap ${Math.round(INTERVAL_MS / 1000)} detik)`);
  return timer;
}

function stopRecovery() {
  if (timer) clearInterval(timer);
  timer = null;
  running = false;
}

module.exports = { startRecovery, stopRecovery, reconcileOnce, shouldReinit };
