const { Op } = require("sequelize");
const { Device } = require("../models");
const logger = require("../services/logger");
const config = require("../../config/config");
const manager = require("./manager");

// Reconciler healing di level proses: restoreAll() hanya berjalan sekali saat startup,
// sehingga device yang macet "disconnected" setelah itu tidak pernah dicoba ulang.
// Interval ini memindai device yang PERNAH tertaut (last_connected_at terisi) dan
// memastikan instance-nya punya upaya reconnect yang hidup.
let timer = null;
let running = false;

// Batas bawah agar nilai env yang terlalu kecil tidak membanjiri DB/jaringan.
const MIN_INTERVAL_MS = 30_000;

/**
 * Apakah device layak di-heal? Semua guard ada di sini agar mudah diuji.
 * `info` = instance.info() atau null bila instance belum ada.
 */
function shouldRecover(device, info) {
  if (!config.whatsapp.enabled) return false;
  if (!device) return false;
  if (device.status !== "connected" && device.status !== "disconnected") return false;
  // Hanya device yang pernah tertaut; jangan membuka QR sendiri untuk device baru.
  if (!device.last_connected_at) return false;
  if (!info) return true; // belum ada instance di memori -> ensure() akan membuatnya
  if (info.stopped) return false; // sengaja dihentikan (shutdown)
  if (info.status === "connected" || info.has_socket) return false; // sudah hidup / menunggu QR
  if (info.reconnect_pending) return false; // backoff instance masih berjalan
  if (info.replaced) return false; // digantikan koneksi lain (anti ping-pong 440)
  if (info.bounded) return false; // sesi start terbatas (tombol Tautkan)
  if (info.status !== "disconnected") return false;
  if (!info.registered) return false; // belum pernah scan QR
  return true;
}

async function tick() {
  if (running) return;
  if (!config.whatsapp.enabled) return;
  running = true;
  try {
    const devices = await Device.findAll({
      where: {
        status: { [Op.in]: ["connected", "disconnected"] },
        last_connected_at: { [Op.ne]: null },
      },
    });
    for (const device of devices) {
      const info = manager.get(device.instance_key)?.info() ?? null;
      if (!shouldRecover(device, info)) continue;
      logger.warn(
        { device: device.id, key: device.instance_key, status: device.status },
        "Reconciler healing: device tidak punya upaya reconnect, memulai ulang",
      );
      try {
        await manager.ensure(device);
      } catch (err) {
        logger.error({ err, device: device.id }, "Reconciler healing gagal memulai device");
      }
    }
  } catch (err) {
    logger.error({ err }, "Reconciler healing gagal memindai device");
  } finally {
    running = false;
  }
}

function start() {
  if (timer) return;
  if (!config.whatsapp.enabled) return;
  // 0 = reconciler dimatikan secara eksplisit.
  if (!(config.whatsapp.recoverIntervalMs > 0)) return;
  const intervalMs = Math.max(MIN_INTERVAL_MS, config.whatsapp.recoverIntervalMs);
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  logger.info({ intervalMs }, "Reconciler healing device aktif");
}

function stop() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, tick, shouldRecover };