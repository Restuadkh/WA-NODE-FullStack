'use strict';

/**
 * Resolusi path & environment yang tidak bergantung pada current working
 * directory (cwd). Backend sekarang berada langsung di root repo
 * (`src/` + `src/device/`), jadi ROOT = folder repo.
 *
 * `dotenv` dimuat di sini dari root repo secara eksplisit, jadi cukup require
 * modul ini (langsung atau via `../db`) untuk memuat `.env` ada pun cwd-nya.
 */

const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..'); // root repo (backend)
const CONTROLLER_ROOT = ROOT;
const REPO_ROOT = ROOT;

// Muat .env di root apa pun cwd-nya. dotenv tidak menimpa env yang sudah ada,
// jadi aman untuk test yang menyetel process.env lebih dulu.
require('dotenv').config({ path: path.join(ROOT, '.env') });

const STORAGE_ROOT = process.env.STORAGE_ROOT
  ? path.resolve(process.env.STORAGE_ROOT)
  : path.join(ROOT, 'storage');

function resolveFromController(target) {
  if (!target) return null;
  return path.isAbsolute(target) ? target : path.resolve(CONTROLLER_ROOT, target);
}

module.exports = { ROOT, CONTROLLER_ROOT, REPO_ROOT, STORAGE_ROOT, resolveFromController };
