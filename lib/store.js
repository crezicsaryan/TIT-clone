'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

require('./env');

/**
 * Vercel (and most serverless hosts) mount the deployment read-only; only
 * /tmp is writable. Fall back there so the app can boot, keeping in mind that
 * /tmp is per-instance and wiped on cold starts — see README → Deployment.
 */
const DEFAULT_DATA_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), 'tit-info-panel')
  : path.join(__dirname, '..', 'data');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : DEFAULT_DATA_DIR;

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function fileFor(name) {
  return path.join(DATA_DIR, `${name}.json`);
}

function readJson(name, fallback) {
  try {
    const raw = fs.readFileSync(fileFor(name), 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    console.error(`[store] failed to read ${name}:`, err.message);
    return fallback;
  }
}

function writeJson(name, value) {
  const target = fileFor(name);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, target);
  return value;
}

/* ------------------------------------------------------------------ */
/* Secret used to sign cookies. Generated once, kept on disk.          */
/* ------------------------------------------------------------------ */

function getSecret() {
  // Preferred on any host that may run more than one instance: a fixed secret
  // from the environment, so cookies stay valid across instances and restarts.
  const fromEnv = process.env.SESSION_SECRET;
  if (fromEnv && fromEnv.length >= 32) return fromEnv;
  if (fromEnv && fromEnv.length < 32) {
    console.warn('[store] SESSION_SECRET is shorter than 32 characters — ignoring it.');
  }

  const file = path.join(DATA_DIR, 'secret.key');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch (_) {
    /* not created yet */
  }
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(file, secret, { encoding: 'utf8', mode: 0o600 });
  if (process.env.VERCEL) {
    console.warn('[store] no SESSION_SECRET set — generated an ephemeral one. Sessions will not survive a cold start.');
  }
  return secret;
}

/* ------------------------------------------------------------------ */
/* Password hashing (scrypt)                                           */
/* ------------------------------------------------------------------ */

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expected] = parts;
  let actual;
  try {
    actual = crypto.scryptSync(String(password), salt, 64).toString('hex');
  } catch (_) {
    return false;
  }
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

const DEFAULT_SETTINGS = {
  site: {
    name: 'TIT INFO PANEL',
    tagline: 'Staff & Student Intelligence',
    description:
      'Secure real-time directory and identity lookup for Technocrats faculty, staff, and students.',
    logoUrl: '/logo.jpg',
    footer: 'Created by vedaaarc',
    accent: '#3b82f6',
    defaultTheme: 'dark'
  },
  announcement: {
    enabled: false,
    text: '',
    tone: 'info'
  },
  access: {
    /** scrypt hash of a custom panel access key. null = use upstream key. */
    siteKeyHash: null,
    sessionMinutes: 120,
    /** show the "Admin" shortcut button in the panel topbar */
    showAdminLink: true,
    loginNote: 'Enter private access key to open Staff Directory & Student Info Portal.'
  },
  upstream: {
    baseUrl: process.env.UPSTREAM_BASE_URL || 'https://tit-info-doom.vercel.app',
    clientApp: process.env.UPSTREAM_CLIENT_APP || 'tit-panel-v2',
    /** Secret — supply via .env (UPSTREAM_KEY). Never hard-code this. */
    key: process.env.UPSTREAM_KEY || ''
  },
  features: {
    staff: true,
    students: true,
    photos: true,
    dues: true,
    receipts: true,
    idCard: true,
    liveProfile: true,
    library: true,
    attendance: true,
    /** Send Aadhaar numbers/documents to the browser (sensitive — see README). */
    showAadhaar: true
  },
  limits: {
    staffSearchLimit: 30,
    studentPageSize: 20,
    photoPageSize: 24
  }
};

function deepMerge(base, patch) {
  if (Array.isArray(base) || Array.isArray(patch)) return patch === undefined ? base : patch;
  if (typeof base !== 'object' || base === null) return patch === undefined ? base : patch;
  if (typeof patch !== 'object' || patch === null) return base;
  const out = { ...base };
  for (const key of Object.keys(patch)) {
    out[key] = deepMerge(base[key], patch[key]);
  }
  return out;
}

function getSettings() {
  const stored = readJson('settings', {});
  return deepMerge(DEFAULT_SETTINGS, stored);
}

function saveSettings(patch) {
  const merged = deepMerge(getSettings(), patch || {});
  writeJson('settings', merged);
  return merged;
}

/* ------------------------------------------------------------------ */
/* Admins                                                             */
/* ------------------------------------------------------------------ */

const ADMIN_FILE = 'admins';

function getAdmins() {
  const data = readJson(ADMIN_FILE, null);
  if (data && Array.isArray(data.admins) && data.admins.length) return data;
  return null;
}

function ensureAdmin(defaultPassword) {
  let data = getAdmins();
  if (data) return data;
  data = {
    admins: [
      {
        id: crypto.randomBytes(6).toString('hex'),
        username: 'admin',
        name: 'Administrator',
        passwordHash: hashPassword(defaultPassword),
        mustChangePassword: true,
        createdAt: new Date().toISOString(),
        lastLoginAt: null
      }
    ]
  };
  writeJson(ADMIN_FILE, data);
  return data;
}

function saveAdmins(data) {
  return writeJson(ADMIN_FILE, data);
}

function findAdmin(username) {
  const data = getAdmins();
  if (!data) return null;
  const needle = String(username || '').trim().toLowerCase();
  return data.admins.find((a) => a.username.toLowerCase() === needle) || null;
}

function updateAdmin(id, patch) {
  const data = getAdmins();
  if (!data) return null;
  const idx = data.admins.findIndex((a) => a.id === id);
  if (idx === -1) return null;
  data.admins[idx] = { ...data.admins[idx], ...patch };
  saveAdmins(data);
  return data.admins[idx];
}

/* ------------------------------------------------------------------ */
/* Activity log (bounded)                                              */
/* ------------------------------------------------------------------ */

const LOG_LIMIT = 400;

function logActivity(entry) {
  const list = readJson('activity', []);
  list.unshift({
    at: new Date().toISOString(),
    ...entry
  });
  if (list.length > LOG_LIMIT) list.length = LOG_LIMIT;
  writeJson('activity', list);
  return list;
}

function getActivity(limit = 100) {
  const list = readJson('activity', []);
  return list.slice(0, limit);
}

function clearActivity() {
  writeJson('activity', []);
}

/* ------------------------------------------------------------------ */
/* Cached counters (avoid hammering the upstream on every dashboard)   */
/* ------------------------------------------------------------------ */

function getCache(key) {
  const cache = readJson('cache', {});
  const item = cache[key];
  if (!item) return null;
  if (item.expiresAt && Date.now() > item.expiresAt) return null;
  return item.value;
}

function setCache(key, value, ttlMs) {
  const cache = readJson('cache', {});
  cache[key] = { value, expiresAt: Date.now() + ttlMs };
  writeJson('cache', cache);
  return value;
}

module.exports = {
  DATA_DIR,
  readJson,
  writeJson,
  getSecret,
  hashPassword,
  verifyPassword,
  getSettings,
  saveSettings,
  DEFAULT_SETTINGS,
  ensureAdmin,
  getAdmins,
  saveAdmins,
  findAdmin,
  updateAdmin,
  logActivity,
  getActivity,
  clearActivity,
  getCache,
  setCache
};
