'use strict';

const express = require('express');
const { db } = require('../db');
const { connect } = require('../services/pm2/deviceProcess');
const { asyncHandler } = require('../utils/errors');

const router = express.Router();

router.get(
  '/health',
  asyncHandler(async (req, res) => {
    let dbOk = false;
    try {
      await db.prepare('SELECT 1').get();
      dbOk = true;
    } catch (e) {
      dbOk = false;
    }
    let pm2Ok = false;
    try {
      await connect();
      pm2Ok = true;
    } catch (e) {
      pm2Ok = false;
    }
    const status = dbOk && pm2Ok ? 'ok' : 'degraded';
    res.json({
      status,
      db: dbOk ? 'up' : 'down',
      pm2: pm2Ok ? 'up' : 'down',
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  })
);

module.exports = router;
