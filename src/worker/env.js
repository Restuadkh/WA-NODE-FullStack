"use strict";

/**
 * Sanitasi environment untuk proses worker.
 *
 * PM2 menyuntikkan metadata aplikasi yang dikelolanya ke `process.env`
 * (`pm_exec_path`, `pm_id`, `name`, `exec_interpreter`, ...). Bila variabel itu
 * ikut diteruskan ke env worker, PM2 dapat keliru memakai metadata aplikasi
 * PEMANGGIL (mis. `pm_exec_path` = `src/server.js`) saat membuat aplikasi worker,
 * sehingga worker menjalankan server HTTP dan bentrok port (EADDRINUSE).
 *
 * Karena itu metadata PM2 dibuang; worker selalu memakai `script` yang kita
 * tentukan sendiri. Variabel aplikasi lainnya (mis. dari `.env`/env PM2) tetap
 * diteruskan.
 */
const STRIP_KEYS = [
  "name",
  "pm_id",
  "pm_exec_path",
  "exec_interpreter",
  "NODE_APP_INSTANCE",
  "instance_var",
  "PM2_USAGE",
];

function sanitizeWorkerEnv(base) {
  const env = { ...(base || {}) };
  for (const key of STRIP_KEYS) delete env[key];
  return env;
}

module.exports = { sanitizeWorkerEnv, STRIP_KEYS };
