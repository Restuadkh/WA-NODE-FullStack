'use strict';

const path = require('path');
const fs = require('fs/promises');
const { db } = require('../../db');
const { STORAGE_ROOT } = require('../../config/paths');

const BACKUP_DIR = path.join(STORAGE_ROOT, 'backups');

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

async function createBackup() {
  if (db.dialect !== 'sqlite') {
    // eslint-disable-next-line global-require
    const { ApiError } = require('../../utils/errors');
    throw new ApiError(
      501,
      'BACKUP_UNSUPPORTED',
      'Backup file .db hanya untuk DB_CLIENT=sqlite. Untuk MySQL gunakan mysqldump di server database.'
    );
  }
  await fs.mkdir(BACKUP_DIR, { recursive: true });
  const file = path.join(BACKUP_DIR, `controller-backup-${stamp()}.db`);

  // better-sqlite3 exposes .backup() untuk snapshot konsisten.
  await db.backup(file);

  const stat = await fs.stat(file);
  return {
    file,
    fileName: path.basename(file),
    size: stat.size,
    createdAt: new Date().toISOString(),
  };
}

async function listBackups() {
  try {
    const files = await fs.readdir(BACKUP_DIR, { withFileTypes: true });
    const items = [];
    for (const f of files) {
      if (!f.isFile()) continue;
      const file = path.join(BACKUP_DIR, f.name);
      const stat = await fs.stat(file);
      items.push({
        fileName: f.name,
        file,
        size: stat.size,
        createdAt: stat.mtime.toISOString(),
      });
    }
    items.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return items;
  } catch (e) {
    return [];
  }
}

module.exports = { createBackup, listBackups, BACKUP_DIR };
