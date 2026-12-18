'use strict';

const express = require('express');
const { db } = require('../db');
const { requireAuth, deviceGuard } = require('../middleware/auth');
const { ApiError, asyncHandler } = require('../utils/errors');
const deviceClient = require('../services/deviceClient');

const router = express.Router({ mergeParams: true });

function findDevice(id) {
  return db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
}

/**
 * QR/pairing/status ditangani oleh proses WhatsApp per-device. Controller
 * hanya mem-proxy supaya koneksi WA hanya ada satu (di proses device).
 */
router.get(
  '/status',
  requireAuth,
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    res.json({ wa: await deviceClient.statusSafe(req.device) });
  })
);

router.post(
  '/qr',
  requireAuth,
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    res.json(await deviceClient.requestQr(req.device));
  })
);

router.post(
  '/pairing',
  requireAuth,
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    const number = String((req.body || {}).number || '').trim();
    if (!number) {
      throw new ApiError(400, 'INVALID_NUMBER', 'Nomor WA wajib diisi untuk pairing code.');
    }
    res.json(await deviceClient.requestPairing(req.device, number));
  })
);

router.post(
  '/logout',
  requireAuth,
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    res.json(await deviceClient.logout(req.device));
  })
);

/**
 * Mapping LID <-> nomor telepon + nama kontak untuk device ini.
 * Query opsional:
 *   ?lid=... / ?number=...   (boleh berupa JID penuh)
 *   ?q=...                   (cari di lid, nomor, nama notify, nama kontak)
 *   ?limit=...               (default 200, max 1000)
 */
router.get(
  '/lid-map',
  requireAuth,
  deviceGuard((req) => findDevice(req.params.id)),
  asyncHandler(async (req, res) => {
    const norm = (v) =>
      String(v || '')
        .split('@')[0]
        .split(':')[0]
        .replace(/[^0-9]/g, '');
    const lid = norm(req.query.lid);
    const number = norm(req.query.number);
    const q = String(req.query.q || '').trim();
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : 200;

    const base = `SELECT id, lid, number, notify_name, contact_name, updated_at FROM lid_map WHERE device_id = ?`;
    const params = [req.device.id];
    let where = '';
    if (lid) {
      where += ' AND lid = ?';
      params.push(lid);
    }
    if (number) {
      where += ' AND number = ?';
      params.push(number);
    }
    if (q) {
      const like = `%${String(q).replace(/[!%_\\]/g, '!$&')}%`;
      where +=
        " AND (lid LIKE ? ESCAPE '!' OR number LIKE ? ESCAPE '!' OR notify_name LIKE ? ESCAPE '!' OR contact_name LIKE ? ESCAPE '!')";
      params.push(like, like, like, like);
    }
    const items = await db
      .prepare(`${base}${where} ORDER BY updated_at DESC, id DESC LIMIT ?`)
      .all(...params, limit);

    const total = (
      await db
        .prepare(`SELECT COUNT(*) AS n FROM lid_map WHERE device_id = ?${where}`)
        .get(...params)
    ).n;

    res.json({
      total,
      items: items.map((r) => ({
        id: r.id,
        lid: r.lid,
        lidJid: r.lid ? `${r.lid}@lid` : null,
        number: r.number,
        numberJid: r.number ? `${r.number}@s.whatsapp.net` : null,
        name: r.contact_name || r.notify_name || null,
        contactName: r.contact_name || null,
        notifyName: r.notify_name || null,
        updated_at: r.updated_at,
      })),
    });
  })
);

module.exports = router;
