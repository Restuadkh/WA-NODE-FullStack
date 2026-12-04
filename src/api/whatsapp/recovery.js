"use strict";

/**
 * Jaring pengaman pemulihan instance yang "nyangkut" di kondisi terputus.
 *
 * Ada dua lapis di modul ini:
 *
 * 1. **Event-driven (cepat)** — `scheduleReinit()` dipanggil `instanceBridge` begitu
 *    ada status `disconnected` dari instance/worker. Setelah jeda singkat (default
 *    10 detik, memberi worker kesempatan healing sendiri) main memeriksa ulang dan
 *    meng-`ensure()` device bila masih terputus. Bila belum pulih, dicoba lagi
 *    dengan jeda menaik (ladder terbatas). Jadi tidak perlu menunggu polling 120
 *    detik hanya untuk memulai healing.
 * 2. **Reconciler berkala (lambat)** — `startRecovery()` tetap berjalan sebagai
 *    jaring terakhir, mis. untuk device yang belum punya instance sama sekali.
 *
 * Kedua lapis hanya memanggil `start()` ulang (tanpa opsi bounded) untuk instance
 * yang memang tidak punya socket aktif. Tidak menyentuh sesi logged_out, socket yang
 * masih hidup (QR menunggu scan), maupun sesi start-terbatas yang sedang retry /
 * cooldown dari endpoint QR.
 *
 * Satu device tetap ditangani oleh satu instance/proses: `ensure()` idempoten dan
 * `WhatsAppInstance.start()` punya guard `starting`/`sock`, jadi tidak ada socket
 * ganda walau healing berbarengan dengan event reconnect.
 */
const config = require("../../config/config");
const logger = require("../services/logger");

// Batas bawah 30 detik: mencegah interval agresif membanjiri worker dengan RPC.
const INTERVAL_MS = Math.max(30_000, config.whatsapp.recoverIntervalMs);

// Jeda sebelum healing event-driven dievaluasi. Cukup untuk memberi worker
// kesempatan reconnect sendiri (backoff awal ~1 detik) sehingga main tidak
// memotong backoff normal pada setiap putus koneksi sesaat.
const HEAL_GRACE_MS = Math.max(1_000, config.whatsapp.healGraceMs || 10_000);

// Ladder percobaan event-driven: 10s, 20s, 40s, 60s lalu menyerahkan sisanya ke
// reconciler berkala. Terbatas agar tidak menjadi loop restart agresif.
const HEAL_DELAYS_MS = [HEAL_GRACE_MS, 20_000, 40_000, 60_000];

// Jeda minimum antar-reinit event-driven per device (anti loop): state yang
// berfluktuasi (mis. worker baru start lalu melapor disconnected lagi) tidak
// memicu ensure berulang tiap beberapa detik.
const MIN_REINIT_GAP_MS = Math.max(HEAL_GRACE_MS, 60_000);

const DEVICE_STATUSES = ["connected", "disconnected", "pending_qr"];

let timer = null;
let running = false;

// key -> { timer, attempt }
const healTimers = new Map();
// key -> timestamp reinit terakhir yang benar-benar dijalankan event-driven.
const lastHealAt = new Map();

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
  // Instance (worker) sudah punya upaya reconnect terjadwal/berjalan: hormati
  // backoff-nya. Memaksa start di sini akan memotong backoff dan bisa membanjiri
  // jaringan. Bila healing internal macet, flag ini tidak terpasang lagi.
  if (info.reconnect_pending) return false;
  // Sesi digantikan koneksi WhatsApp lain: start otomatis hanya memicu rebutan 440.
  if (info.replaced) return false;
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

async function reinit(manager, device) {
  const key = device.instance_key;
  if (!key) return false;
  try {
    if (!shouldReinit(manager.get(key))) return false;
    await manager.ensure(device);
    logger.info({ key, device: device.id }, "Re-init instance yang terputus");
    return true;
  } catch (err) {
    logger.warn({ err, key, device: device.id }, "Gagal re-init instance");
    return false;
  }
}

/**
 * Satu putaran reconciler. `mgr`/`devices` boleh disuntik untuk pengujian.
 * Mengembalikan jumlah instance yang dicoba di-init ulang.
 */
async function reconcileOnce(mgr, devices) {
  if (running) return 0;
  running = true;
  const manager = mgr || require("./manager");
  let reinitCount = 0;
  try {
    const list = devices || (await loadDevices());
    for (const device of list) {
      if (await reinit(manager, device)) reinitCount += 1;
    }
  } catch (err) {
    logger.error({ err }, "Gagal memuat device untuk pemulihan berkala");
  } finally {
    running = false;
  }
  return reinitCount;
}

function clearHeal(key) {
  const entry = healTimers.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  healTimers.delete(key);
}

function cancelReinit(key) {
  clearHeal(key);
  // Putus lagi setelah benar-benar tersambung = kondisi baru; boleh healing segera.
  lastHealAt.delete(key);
}

function isTerminal(inst) {
  const info = snapshot(inst);
  return info.status === "logged_out" || inst?.status === "logged_out";
}

/**
 * Jadwalkan healing event-driven untuk satu device. Idempoten per `instance_key`:
 * panggilan berulang (mis. beberapa event `disconnected`) tidak menumpuk timer.
 * `attempt` internal dipakai untuk ladder jeda; pemanggil cukup memberi `reset`.
 */
function scheduleReinit(device, { reset = false, manager: mgr = null } = {}) {
  if (!config.whatsapp.enabled) return null;
  const key = device?.instance_key;
  if (!key) return null;

  const existing = healTimers.get(key);
  if (existing && !reset) return existing.timer;
  if (existing) clearHeal(key);

  const attempt = 0;
  const delay = HEAL_DELAYS_MS[attempt];
  const timerHandle = setTimeout(() => {
    healTimers.delete(key);
    runHeal(device, attempt, mgr).catch((err) => logger.warn({ err, key }, "Healing event-driven gagal"));
  }, delay);
  timerHandle.unref?.();
  healTimers.set(key, { timer: timerHandle, attempt });
  logger.debug({ key, delayMs: delay }, "Healing event-driven dijadwalkan");
  return timerHandle;
}

/**
 * Jadwalkan langkah ladder berikutnya. `reason` hanya untuk log.
 */
function scheduleNext(device, attempt, mgr, reason) {
  const key = device.instance_key;
  const next = attempt + 1;
  if (next >= HEAL_DELAYS_MS.length) {
    logger.warn({ key, reason }, "Healing event-driven mencapai batas, diserahkan ke reconciler berkala");
    return null;
  }
  const delay = HEAL_DELAYS_MS[next];
  const timerHandle = setTimeout(() => {
    healTimers.delete(key);
    runHeal(device, next, mgr).catch((err) => logger.warn({ err, key }, "Healing event-driven gagal"));
  }, delay);
  timerHandle.unref?.();
  healTimers.set(key, { timer: timerHandle, attempt: next });
  return timerHandle;
}

async function runHeal(device, attempt, mgr) {
  const key = device.instance_key;
  const manager = mgr || require("./manager");
  const inst = manager.get(key);

  if (inst?.online) return; // sudah pulih
  if (inst && isTerminal(inst)) return; // logged_out/stop: butuh aksi pengguna

  // Tidak perlu reinit: socket masih ada / worker sedang healing sendiri /
  // bounded/cooldown/replaced. Ladder berhenti; bila healing internal macet,
  // event `disconnected` berikutnya atau reconciler berkala akan menanganinya.
  const info = snapshot(inst);
  const lastChance = attempt >= HEAL_DELAYS_MS.length - 1;
  if (info.reconnect_pending && !lastChance) {
    // Worker masih healing sendiri: jangan potong backoff, tapi jangan berhenti
    // permanen juga. Periksa lagi di langkah ladder berikutnya; pada percobaan
    // terakhir paksa start karena healing internal dianggap macet.
    return scheduleNext(device, attempt, mgr, "Worker masih healing sendiri");
  }
  if (!shouldReinit(inst) && !(lastChance && info.reconnect_pending)) {
    // Terminal (logged_out / replaced / bounded / cooldown / socket QR): berhenti.
    return;
  }

  // Anti-loop: jangan reinit device yang sama lebih cepat dari MIN_REINIT_GAP_MS.
  // Hanya untuk percobaan awal (event baru); ladder internal (attempt > 0) justru
  // perlu berjalan sesuai jeda menaiknya.
  if (attempt === 0 && Date.now() - (lastHealAt.get(key) || 0) < MIN_REINIT_GAP_MS) return;
  lastHealAt.set(key, Date.now());

  try {
    await manager.ensure(device);
    logger.info({ key, device: device.id, attempt }, "Healing event-driven: start ulang instance terputus");
  } catch (err) {
    logger.warn({ err, key, device: device.id }, "Healing event-driven gagal memulai instance");
  }

  // Periksa hasilnya; bila masih terputus lanjutkan ladder (terbatas).
  const after = manager.get(key);
  if (after?.online || (after && isTerminal(after))) return;
  if (!shouldReinit(after)) return; // worker mulai healing sendiri
  scheduleNext(device, attempt, mgr, "Instance belum pulih");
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
  for (const key of [...healTimers.keys()]) clearHeal(key);
  lastHealAt.clear();
}

module.exports = {
  startRecovery,
  stopRecovery,
  reconcileOnce,
  shouldReinit,
  scheduleReinit,
  cancelReinit,
  // Diekspor untuk pengujian tanpa menunggu timer sungguhan.
  _internal: { runHeal, HEAL_DELAYS_MS, MIN_REINIT_GAP_MS },
};