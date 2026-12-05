"use strict";

const fs = require("fs");

/**
 * Reklamasi proses worker yatim (orphan).
 *
 * Masalah: `pm2 delete` hanya menghapus aplikasi dari daftar PM2. Bila prosesnya
 * tidak ikut mati (mis. daemon PM2 sempat mati/restart, aplikasi dibuat ulang, atau
 * worker dijalankan manual), proses `whatsappWorker.js` lama tetap hidup di latar
 * belakang dan **memegang port WS + sesi WhatsApp**. Worker baru lalu bentrok port.
 *
 * Solusi: sebelum menjalankan worker WS untuk sebuah device, main mencari proses
 * `whatsappWorker.js` yang env-nya `WA_WORKER_KEY=<key>` dan **tidak** sedang
 * dikelola aplikasi PM2 yang dipakai ulang, lalu menghentikannya. Setelah proses
 * benar-benar keluar, port lamanya bebas dipakai kembali (tidak ada port creep).
 *
 * Implementasi detail proses berbasis Linux (`/proc`). Di platform lain fungsi ini
 * no-op; di sana bentrok port tetap dicegah oleh probe port OS di `workerLauncher`.
 * Hanya proses milik user yang sama yang bisa dibaca/dihentikan.
 */

const WORKER_ENTRY = "worker/whatsappWorker.js";

function normalizePath(value) {
  return String(value || "").replace(/\\/g, "/");
}

function isWorkerCommandLine(cmdline) {
  return normalizePath(cmdline).includes(WORKER_ENTRY);
}

// /proc/<pid>/cmdline & environ memakai pemisah NUL.
function splitNul(text) {
  return String(text || "").split("\0").filter(Boolean);
}

function envValue(environ, name) {
  const prefix = `${name}=`;
  for (const entry of splitNul(environ)) {
    if (entry.startsWith(prefix)) return entry.slice(prefix.length);
  }
  return null;
}

function readFileSafe(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

// Daftar proses worker WhatsApp yang terlihat di OS (khusus Linux).
function listWorkerProcesses({ procRoot = "/proc" } = {}) {
  if (process.platform !== "linux") return [];
  let entries;
  try {
    entries = fs.readdirSync(procRoot);
  } catch {
    return [];
  }

  const processes = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (pid === process.pid) continue;

    const cmdline = readFileSafe(`${procRoot}/${entry}/cmdline`);
    if (!cmdline || !isWorkerCommandLine(cmdline)) continue;

    const environ = readFileSafe(`${procRoot}/${entry}/environ`);
    processes.push({
      pid,
      key: environ ? envValue(environ, "WA_WORKER_KEY") : null,
      transport: environ ? envValue(environ, "WA_WORKER_TRANSPORT") : null,
    });
  }
  return processes;
}

// Pilih proses yatim untuk `key`. `keepPid` = proses yang sedang dipakai ulang
// (aplikasi PM2 sehat) sehingga tidak boleh dimatikan. Diekspor untuk diuji murni.
function matchOrphanWorkers(processes, key, keepPid = null) {
  const wanted = String(key);
  return (processes || []).filter(
    (proc) => proc && proc.key === wanted && proc.pid !== keepPid,
  );
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM = proses ada tetapi milik user lain (jangan dianggap mati).
    return err && err.code === "EPERM";
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForExit(pids, timeoutMs) {
  const end = Date.now() + timeoutMs;
  let alive = pids.filter(isAlive);
  while (alive.length && Date.now() < end) {
    await delay(50);
    alive = alive.filter(isAlive);
  }
  return alive;
}

/**
 * Hentikan proses worker yatim milik `key`. Mengembalikan daftar PID yang dihentikan.
 * SIGTERM dulu; proses yang belum keluar dipaksa SIGKILL setelah `timeoutMs`.
 */
async function killOrphanWorkers(key, { keepPid = null, timeoutMs = 3000 } = {}) {
  const orphans = matchOrphanWorkers(listWorkerProcesses(), key, keepPid);
  if (!orphans.length) return [];

  const pids = orphans.map((proc) => proc.pid);
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* sudah mati / tidak bisa diakses */
    }
  }

  const alive = await waitForExit(pids, timeoutMs);
  if (alive.length) {
    for (const pid of alive) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* abaikan */
      }
    }
    await waitForExit(alive, 1000);
  }

  return pids;
}

module.exports = {
  killOrphanWorkers,
  listWorkerProcesses,
  matchOrphanWorkers,
  isAlive,
  _internal: { isWorkerCommandLine, envValue, WORKER_ENTRY },
};
