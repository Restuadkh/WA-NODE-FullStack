'use strict';

const path = require('path');
const fs = require('fs/promises');
const { db } = require('../../db');
const { logEvent } = require('../logs/logger');
const { STORAGE_ROOT } = require('../../config/paths');

const MEDIA_ROOT = path.join(STORAGE_ROOT, 'media');

function isoDaysAgo(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

async function removeDirectoryIfEmpty(dir) {
  try {
    const entries = await fs.readdir(dir);
    if (!entries.length) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  } catch (e) {
    // ignore
  }
}

async function purgeOldMedia(mediaDays) {
  if (!mediaDays || mediaDays <= 0) return { removed: 0 };
  const cutoff = new Date(Date.now() - mediaDays * 24 * 60 * 60 * 1000);
  const removed = { files: 0, dirs: [] };

  let deviceDirs = [];
  try {
    deviceDirs = await fs.readdir(MEDIA_ROOT, { withFileTypes: true });
  } catch (e) {
    return { removed: 0 };
  }

  for (const entry of deviceDirs) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(MEDIA_ROOT, entry.name);
    const files = await fs.readdir(dir, { withFileTypes: true });
    for (const file of files) {
      if (!file.isFile()) continue;
      const filePath = path.join(dir, file.name);
      const stat = await fs.stat(filePath);
      if (stat.mtime < cutoff) {
        await fs.rm(filePath, { force: true });
        removed.files += 1;
      }
    }
    await removeDirectoryIfEmpty(dir);
    removed.dirs.push(dir);
  }

  return removed;
}

async function purgeOldLogs(logDays) {
  if (!logDays || logDays <= 0) return { removed: 0 };
  const cutoff = isoDaysAgo(logDays);
  const result = await db.prepare('DELETE FROM logs WHERE created_at < ?').run(cutoff);
  return { removed: result.changes };
}

async function purgeOldAudit(auditDays) {
  if (!auditDays || auditDays <= 0) return { removed: 0 };
  const cutoff = isoDaysAgo(auditDays);
  const result = await db.prepare('DELETE FROM audit_logs WHERE created_at < ?').run(cutoff);
  return { removed: result.changes };
}

async function runRetention({ logDays, mediaDays, auditDays } = {}) {
  const logs = await purgeOldLogs(logDays ?? Number(process.env.RETENTION_LOG_DAYS || 30));
  const audit = await purgeOldAudit(auditDays ?? Number(process.env.RETENTION_AUDIT_DAYS || 90));
  const media = await purgeOldMedia(mediaDays ?? Number(process.env.RETENTION_MEDIA_DAYS || 30));

  await logEvent({
    deviceId: null,
    level: 'INFO',
    source: 'controller',
    category: 'retention',
    message: 'Retention dijalankan',
    detail: { logDays, mediaDays, auditDays, logs: logs.removed, audit: audit.removed, mediaFiles: media.files || 0 },
  });

  return { logs: logs.removed, audit: audit.removed, mediaFiles: media.files || 0 };
}

function startRetentionScheduler(intervalMs = 1000 * 60 * 60) {
  if (process.env.DISABLE_RETENTION === '1') return null;
  const timer = setInterval(async () => {
    try {
      await runRetention();
    } catch (e) {
      console.error('[retention]', e);
    }
  }, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}

module.exports = {
  runRetention,
  startRetentionScheduler,
  purgeOldLogs,
  purgeOldMedia,
  purgeOldAudit,
};
