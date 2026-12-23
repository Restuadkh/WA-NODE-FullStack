'use strict';

// Memuat .env root repo apa pun cwd-nya (lihat src/config/paths.js).
require('./config/paths');

const express = require('express');
const cors = require('cors');
const { db, initDb } = require('./db');
const { notFound, errorHandler } = require('./utils/errors');
const healthRouter = require('./routes/health');
const authRouter = require('./routes/auth');
const devicesRouter = require('./routes/devices');
const tokensRouter = require('./routes/tokens');
const waRouter = require('./routes/wa');
const internalRouter = require('./routes/internal');
const messagesRouter = require('./routes/messages');
const webhooksRouter = require('./routes/webhooks');
const logsRouter = require('./routes/logs');
const auditRouter = require('./routes/audit');
const mediaRouter = require('./routes/media');
const systemRouter = require('./routes/system');
const usersRouter = require('./routes/users');
const blastRouter = require('./routes/blast');
const jobsRouter = require('./routes/jobs');
const quotaRouter = require('./routes/quota');
const topupsRouter = require('./routes/topups');
const pricingRouter = require('./routes/pricing');
const autoreplyRouter = require('./routes/autoreply');
const { startMessageWorker } = require('./services/messages/messageQueue');
const { startBlastScheduler } = require('./services/blast/blastService');
const { startRetentionScheduler } = require('./services/retention/retentionService');
const { securityHeaders, apiLimiter } = require('./middleware/security');

function createApp() {
  const app = express();
  app.set('trust proxy', Number(process.env.TRUST_PROXY || 1));
  app.use(securityHeaders());
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Internal dipasang sebelum rate limiter: lalu lintas device lokal tidak
  // boleh kena limit global /api/v1 (bisa banyak device & pesan).
  app.use('/api/v1/internal', internalRouter);

  app.use('/api/v1', apiLimiter);
  app.use('/api/v1', healthRouter);
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/devices', devicesRouter);
  app.use('/api/v1/devices/:id/wa', waRouter);
  app.use('/api/v1/api-tokens', tokensRouter);
  app.use('/api/v1/messages', messagesRouter);
  app.use('/api/v1/devices/:id/webhooks', webhooksRouter);
  app.use('/api/v1/logs', logsRouter);
  app.use('/api/v1/audit', auditRouter);
  app.use('/api/v1/media', mediaRouter);
  app.use('/api/v1/system', systemRouter);
  app.use('/api/v1/users', usersRouter);
  app.use('/api/v1/blast', blastRouter);
  app.use('/api/v1/jobs', jobsRouter);
  app.use('/api/v1/quota', quotaRouter);
  app.use('/api/v1/topups', topupsRouter);
  app.use('/api/v1/pricing', pricingRouter);
  app.use('/api/v1', autoreplyRouter);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

if (require.main === module) {
  if (!process.env.APP_SECRET) {
    console.error(
      '[controller] APP_SECRET belum diisi. Salin .env.example ke .env ' +
        'dan set APP_SECRET (minimal 32 karakter acak). Server dihentikan.'
    );
    process.exit(1);
  }

  // Controller ini menjaga banyak proses & koneksi WA. Satu rejection yang
  // tidak tertangkap (mis. dari library Baileys) tidak boleh mematikan
  // seluruh service.
  process.on('unhandledRejection', (reason) => {
    console.error('[controller] unhandledRejection:', reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('[controller] uncaughtException:', err);
  });

  (async () => {
    try {
      await initDb();
      // Schema kuota (kolom users + quota_ledger) dipasang setelah initDb.
      const quotaService = require('./services/quota/quotaService');
      await quotaService.ensureQuotaSchema();
      await require('./services/quota/topupService').ensureTopupSchema();
      await require('./services/pricing/pricingService').ensurePricingSchema();
      await require('./services/autoreply/autoReplyService').ensureAutoReplySchema();
      await require('./services/autoreply/aiService').ensureAiSchema();
      await require('./services/autoreply/aiService').ensureCooldownColumn();
      await quotaService.bootstrapDefaultQuota();
    } catch (e) {
      console.error(`[controller] gagal inisialisasi database (${process.env.DB_CLIENT || 'sqlite'}):`, e.message || e);
      process.exit(1);
    }
    startMessageWorker(2000);
    startBlastScheduler(5000);
    startRetentionScheduler();

    // Restore device yang ditandai auto_start (setelah server listen).
    setImmediate(() => {
      require('./services/pm2/deviceProcess')
        .restoreAutoStart()
        .then((results) => {
          if (results.length) {
            const ok = results.filter((r) => r.ok).length;
            console.log(`[controller] restore auto_start: ${ok}/${results.length} device berhasil di-start`);
          }
        })
        .catch((e) => console.error('[controller] restore auto_start gagal:', e.message));
    });
    const app = createApp();
    const port = Number(process.env.PORT || 3000);
    const server = app.listen(port, () => {
      console.log(`[controller] listening on http://localhost:${port}`);
      console.log(`[controller] health: http://localhost:${port}/api/v1/health`);
    });
    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[controller] Port ${port} sudah dipakai proses lain. Set PORT lain atau hentikan proses itu.`);
      } else {
        console.error('[controller] Gagal listen:', err);
      }
      process.exit(1);
    });
  })();
}

module.exports = { createApp };
