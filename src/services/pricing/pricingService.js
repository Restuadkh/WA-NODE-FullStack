'use strict';

/**
 * Single source of truth for pricing displayed on landing page AND used for
 * top-up packages. Stored in DB (app_settings.setting_key='pricing') so admin
 * can adjust without redeploy. Env TOPUP_PACKAGES is used only as a fallback
 * default when no config has been saved yet.
 */
const { db, NOW_SQL } = require('../../db');

const DEFAULT_PLANS = [
  {
    id: 'free',
    name: 'Gratis',
    price: 'Rp0',
    period: '/selamanya',
    quota: 25,
    desc: 'Coba dulu, rasakan manfaatnya.',
    features: ['1 device', 'Kuota 25 blast/API', 'Riwayat pesan', 'Webhook dasar'],
    cta: 'Mulai Gratis',
    highlight: false,
  },
  {
    id: 'starter',
    name: 'Starter',
    price: 'Rp25rb',
    period: '/bulan',
    quota: 150,
    desc: 'Untuk usaha kecil yang mulai serius.',
    features: ['2 device', 'Kuota 150/hari', 'Blast bertahap + jeda acak', 'Riwayat pesan 30 hari', 'Dukungan prioritas'],
    cta: 'Pilih Starter',
    highlight: false,
  },
  {
    id: 'pro',
    name: 'Pro',
    price: 'Rp75rb',
    period: '/bulan',
    quota: 500,
    desc: 'Paling laris untuk toko online & reseller.',
    features: [
      '5 device',
      'Kuota 500/hari',
      'REST API penuh',
      'Auto-reply keyword',
      'Webhook 2 endpoint',
      'Export CSV riwayat',
      'Dukungan prioritas',
    ],
    cta: 'Pilih Pro',
    highlight: true,
  },
  {
    id: 'business',
    name: 'Business',
    price: 'Rp200rb',
    period: '/bulan',
    quota: 2000,
    desc: 'Untuk operasional skala besar.',
    features: [
      '10 device',
      'Kuota 2000/hari',
      'API + webhook tanpa batas',
      'Auto-reply keyword tanpa batas',
      'Export CSV riwayat',
      'Onboarding & pendampingan',
    ],
    cta: 'Hubungi Kami',
    highlight: false,
  },
];

function parseEnvTopupPackages() {
  const raw = process.env.TOPUP_PACKAGES || '150:25000,500:75000,2000:200000';
  return raw
    .split(',')
    .map((part) => {
      const [q, p] = String(part).split(':').map((x) => Number(String(x).trim()));
      if (!Number.isFinite(q) || q <= 0) return null;
      const price = Number.isFinite(p) ? Math.max(0, Math.round(p)) : 0;
      return { quota: Math.round(q), price };
    })
    .filter(Boolean);
}

function defaultConfig() {
  return {
    plans: DEFAULT_PLANS,
    topupPackages: parseEnvTopupPackages(),
  };
}

async function ensurePricingSchema() {
  if (db.dialect === 'mysql') {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS app_settings (
        setting_key VARCHAR(64) PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s'))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
  } else {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS app_settings (
        setting_key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }
}

function normalizePlan(p, i) {
  const name = String(p?.name || `Paket ${i + 1}`).trim().slice(0, 60);
  const quota = Math.max(0, Math.round(Number(p?.quota) || 0));
  const features = Array.isArray(p?.features)
    ? p.features.map((f) => String(f || '').trim()).filter(Boolean).slice(0, 20)
    : String(p?.features || '')
        .split(/\n|,/)
        .map((f) => f.trim())
        .filter(Boolean)
        .slice(0, 20);
  return {
    id: String(p?.id || name.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, 40) || `plan-${i + 1}`,
    name,
    price: String(p?.price || 'Rp0').trim().slice(0, 40),
    period: String(p?.period || '').trim().slice(0, 40),
    quota,
    desc: String(p?.desc || '').trim().slice(0, 160),
    features,
    cta: String(p?.cta || 'Pilih').trim().slice(0, 40),
    highlight: Boolean(p?.highlight),
  };
}

function normalizeTopupPackage(p) {
  const quota = Math.max(1, Math.round(Number(p?.quota) || 0));
  const price = Math.max(0, Math.round(Number(p?.price) || 0));
  return { quota, price };
}

function normalizeConfig(raw) {
  const def = defaultConfig();
  let plans = Array.isArray(raw?.plans) && raw.plans.length ? raw.plans.map(normalizePlan) : def.plans;
  // ensure at least 1
  if (!plans.length) plans = def.plans;

  let topupPackages = Array.isArray(raw?.topupPackages) && raw.topupPackages.length
    ? raw.topupPackages.map(normalizeTopupPackage).filter((p) => p.quota > 0)
    : def.topupPackages;
  // dedupe by quota, sort asc
  const seen = new Set();
  topupPackages = topupPackages.filter((p) => {
    if (seen.has(p.quota)) return false;
    seen.add(p.quota);
    return true;
  }).sort((a, b) => a.quota - b.quota);
  if (!topupPackages.length) topupPackages = def.topupPackages;

  return { plans, topupPackages };
}

async function getPricing() {
  const row = await db.prepare('SELECT value_json FROM app_settings WHERE setting_key = ?').get('pricing');
  if (!row || !row.value_json) return defaultConfig();
  try {
    return normalizeConfig(JSON.parse(row.value_json));
  } catch {
    return defaultConfig();
  }
}

async function savePricing(input) {
  const config = normalizeConfig(input || {});
  const value = JSON.stringify(config);
  const existing = await db.prepare('SELECT setting_key FROM app_settings WHERE setting_key = ?').get('pricing');
  if (existing) {
    await db.prepare(`UPDATE app_settings SET value_json = ?, updated_at = ${NOW_SQL} WHERE setting_key = ?`).run(value, 'pricing');
  } else {
    await db.prepare(`INSERT INTO app_settings (setting_key, value_json) VALUES (?, ?)`).run('pricing', value);
  }
  return config;
}

/** Format paket top-up untuk tampilan. */
function formatTopupLabel(pkg) {
  return `${pkg.quota} kuota${pkg.price ? ` - Rp ${pkg.price.toLocaleString('id-ID')}` : ' - Gratis'}`;
}

/** Top-up packages in the shape used by topupService/quota page. */
async function getTopupPackages() {
  const cfg = await getPricing();
  return (cfg.topupPackages || []).map((p) => ({ ...p, label: formatTopupLabel(p) }));
}

/** Public config for landing page + quota page. */
async function getPublicPricing() {
  const cfg = await getPricing();
  return {
    plans: cfg.plans,
    topupPackages: (cfg.topupPackages || []).map((p) => ({ ...p, label: formatTopupLabel(p) })),
    qrisAvailable: Boolean(process.env.QRIS_IMAGE_PATH),
  };
}

module.exports = {
  ensurePricingSchema,
  getPricing,
  savePricing,
  getTopupPackages,
  getPublicPricing,
  defaultConfig,
};
