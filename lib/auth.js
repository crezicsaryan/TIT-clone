'use strict';

const crypto = require('crypto');
const store = require('./store');

const PANEL_COOKIE = 'tit_panel';
const ADMIN_COOKIE = 'tit_admin';

function b64url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function fromB64url(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

function sign(data) {
  return b64url(crypto.createHmac('sha256', store.getSecret()).update(data).digest());
}

function seal(payload) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

function unseal(token) {
  if (!token || typeof token !== 'string') return null;
  const idx = token.lastIndexOf('.');
  if (idx <= 0) return null;
  const body = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const expected = sign(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(fromB64url(body).toString('utf8'));
    if (!payload || typeof payload !== 'object') return null;
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

/* ------------------------------- cookies ------------------------------ */

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i === -1) return;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function isHttps(req) {
  const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (proto) return proto === 'https';
  return Boolean(req.socket && req.socket.encrypted);
}

function serializeCookie(name, value, { maxAge, req, httpOnly = true, path = '/' } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (typeof maxAge === 'number') parts.push(`Max-Age=${Math.floor(maxAge)}`);
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

function clearCookie(name, req) {
  return serializeCookie(name, '', { maxAge: 0, req });
}

/* ---------------------------- panel sessions -------------------------- */

function createPanelSession(req, meta = {}) {
  const settings = store.getSettings();
  const minutes = Math.max(5, Number(settings.access.sessionMinutes) || 120);
  const exp = Date.now() + minutes * 60 * 1000;
  const token = seal({ t: 'panel', exp, sid: crypto.randomBytes(8).toString('hex'), ...meta });
  return {
    token,
    cookie: serializeCookie(PANEL_COOKIE, token, { maxAge: minutes * 60, req }),
    expiresAt: exp
  };
}

function getPanelSession(req) {
  const cookies = parseCookies(req);
  const payload = unseal(cookies[PANEL_COOKIE]);
  if (!payload || payload.t !== 'panel') return null;
  return payload;
}

/* ---------------------------- admin sessions -------------------------- */

const ADMIN_TTL_MS = 8 * 60 * 60 * 1000;

function createAdminSession(req, admin) {
  const exp = Date.now() + ADMIN_TTL_MS;
  const csrf = crypto.randomBytes(18).toString('hex');
  const token = seal({
    t: 'admin',
    sub: admin.id,
    u: admin.username,
    exp,
    csrf
  });
  return {
    token,
    csrf,
    cookie: serializeCookie(ADMIN_COOKIE, token, { maxAge: ADMIN_TTL_MS / 1000, req }),
    expiresAt: exp
  };
}

function getAdminSession(req) {
  const cookies = parseCookies(req);
  const payload = unseal(cookies[ADMIN_COOKIE]);
  if (!payload || payload.t !== 'admin') return null;
  return payload;
}

module.exports = {
  PANEL_COOKIE,
  ADMIN_COOKIE,
  seal,
  unseal,
  parseCookies,
  serializeCookie,
  clearCookie,
  createPanelSession,
  getPanelSession,
  createAdminSession,
  getAdminSession
};
