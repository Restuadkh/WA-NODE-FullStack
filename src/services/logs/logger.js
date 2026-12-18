'use strict';

const { EventEmitter } = require('events');
const { db } = require('../../db');
const { newId } = require('../../utils/crypto');

const bus = new EventEmitter();
bus.setMaxListeners(100);

async function logEvent({ deviceId = null, level = 'INFO', source = 'controller', category = 'controller', message, detail = {} }) {
  const id = newId('log');
  await db
    .prepare(
      `INSERT INTO logs (id, device_id, level, source, category, message, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, deviceId, level, source, category, message, JSON.stringify(detail || {}));

  const row = await db
    .prepare(
      `SELECT l.*, d.name AS deviceName
       FROM logs l
       LEFT JOIN devices d ON d.id = l.device_id
       WHERE l.id = ?`
    )
    .get(id);

  bus.emit('log', row);
  return row;
}

function subscribe(onLog) {
  bus.on('log', onLog);
  return () => bus.off('log', onLog);
}

async function logAudit({ userId = null, deviceId = null, action, detail = {}, ip = null }) {
  await db
    .prepare(
      `INSERT INTO audit_logs (id, user_id, device_id, action, detail, ip)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(newId('audit'), userId, deviceId, action, JSON.stringify(detail || {}), ip);
}

module.exports = { logEvent, logAudit, subscribe };
