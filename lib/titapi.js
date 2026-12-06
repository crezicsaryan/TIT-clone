'use strict';

const crypto = require('crypto');

/**
 * Client for the TIT INFO upstream API.
 *
 * The upstream requires two things on every data request:
 *   1. a `staff_session` cookie issued by /api/auth/login
 *   2. a per-request HMAC signature
 *
 * Signature payload:
 *    `${METHOD}:${pathname+search}:${timestamp}:${nonce}:${sha256(body)}:${clientApp}`
 * keyed with the `clientKey` returned by login (HMAC-SHA256, hex).
 *
 * This class keeps one authenticated session alive and refreshes it
 * transparently when the upstream rejects it.
 */

class UpstreamError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
    this.body = body;
  }
}

class TitClient {
  constructor({ baseUrl, clientApp, key, timeoutMs = 20000 }) {
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.clientApp = clientApp || 'tit-panel-v2';
    this.key = key || '';
    this.timeoutMs = timeoutMs;
    this.session = null;
    this.pendingLogin = null;
  }

  configure({ baseUrl, clientApp, key }) {
    const changed =
      (baseUrl && baseUrl !== this.baseUrl) ||
      (clientApp && clientApp !== this.clientApp) ||
      (key && key !== this.key);
    if (baseUrl) this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    if (clientApp) this.clientApp = clientApp;
    if (key) this.key = key;
    if (changed) this.session = null;
  }

  get isConfigured() {
    return Boolean(this.baseUrl && this.key);
  }

  async login() {
    if (this.pendingLogin) return this.pendingLogin;
    this.pendingLogin = this._login().finally(() => {
      this.pendingLogin = null;
    });
    return this.pendingLogin;
  }

  async _login() {
    if (!this.isConfigured) {
      throw new UpstreamError('Upstream is not configured.', 500);
    }

    const started = Date.now();
    let res;
    try {
      res = await this._fetch('/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-App': this.clientApp
        },
        body: JSON.stringify({ password: this.key })
      });
    } catch (err) {
      throw new UpstreamError(`Cannot reach upstream: ${err.message}`, 502);
    }

    const cookies =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : [res.headers.get('set-cookie')].filter(Boolean);

    const cookie = cookies.map((c) => c.split(';')[0]).join('; ');
    let payload = {};
    try {
      payload = await res.json();
    } catch (_) {
      payload = {};
    }

    if (!res.ok || !payload.success || !payload.clientKey) {
      throw new UpstreamError(
        payload.message || payload.error || 'Access key rejected by upstream.',
        res.status === 200 ? 401 : res.status,
        payload
      );
    }

    const serverTime = Number(payload.serverTime) || Date.now();
    this.session = {
      clientKey: payload.clientKey,
      cookie,
      skew: serverTime - Date.now(),
      // upstream session cookie lives ~30 minutes; refresh a bit earlier
      expiresAt: Date.now() + 25 * 60 * 1000,
      issuedAt: Date.now(),
      loginMs: Date.now() - started
    };
    return this.session;
  }

  async _ensureSession() {
    if (this.session && Date.now() < this.session.expiresAt) return this.session;
    return this.login();
  }

  _sign(method, pathWithQuery, bodyText) {
    const s = this.session;
    const ts = String(Math.round(Date.now() + s.skew));
    const nonce = crypto.randomBytes(16).toString('hex');
    const bodyHash = crypto.createHash('sha256').update(bodyText || '').digest('hex');
    const payload = `${method}:${pathWithQuery}:${ts}:${nonce}:${bodyHash}:${this.clientApp}`;
    const sig = crypto.createHmac('sha256', s.clientKey).update(payload).digest('hex');
    return { ts, nonce, sig };
  }

  async _fetch(pathWithQuery, options) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await fetch(this.baseUrl + pathWithQuery, {
        ...options,
        signal: controller.signal,
        redirect: 'manual'
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async request(pathWithQuery, { method = 'GET', body } = {}) {
    const verb = method.toUpperCase();
    const bodyText = body === undefined || body === null ? '' : String(body);

    const attempt = async () => {
      const s = await this._ensureSession();
      const { ts, nonce, sig } = this._sign(verb, pathWithQuery, bodyText);
      const headers = {
        'X-Client-App': this.clientApp,
        'X-Req-Ts': ts,
        'X-Req-Nonce': nonce,
        'X-Req-Sig': sig,
        Cookie: s.cookie,
        Accept: 'application/json'
      };
      if (bodyText) headers['Content-Type'] = 'application/json';
      return this._fetch(pathWithQuery, {
        method: verb,
        headers,
        body: bodyText || undefined
      });
    };

    let res;
    try {
      res = await attempt();
    } catch (err) {
      throw new UpstreamError(`Upstream unreachable: ${err.message}`, 502);
    }

    if (res.status === 401 || res.status === 403) {
      // session dropped or signature rejected -> re-authenticate once
      this.session = null;
      await this.login();
      try {
        res = await attempt();
      } catch (err) {
        throw new UpstreamError(`Upstream unreachable: ${err.message}`, 502);
      }
    }

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (_) {
      json = null;
    }

    if (!res.ok) {
      const msg =
        (json && (json.message || json.error)) ||
        (res.status === 404 ? 'Endpoint not found.' : `Upstream returned ${res.status}.`);
      throw new UpstreamError(msg, res.status, json);
    }
    if (json === null) {
      throw new UpstreamError('Upstream returned a non-JSON response.', 502);
    }
    return json;
  }

  async get(pathWithQuery) {
    return this.request(pathWithQuery, { method: 'GET' });
  }

  async post(path, payload) {
    return this.request(path, {
      method: 'POST',
      body: JSON.stringify(payload || {})
    });
  }

  /* ---------------- high level helpers ---------------- */

  // The upstream signs the raw request path. It decodes '+' as a literal plus,
  // so a space must be sent as %20 (URLSearchParams uses '+' by default).
  _query(params) {
    return new URLSearchParams(params).toString().replace(/\+/g, '%20');
  }

  searchStaff(q, limit) {
    const params = this._query({ q, type: 'staff', limit: String(limit || 30) });
    return this.get(`/api/search?${params}`);
  }

  searchStudents(q, page, limit) {
    const params = this._query({
      q,
      type: 'all',
      page: String(page || 1),
      limit: String(limit || 20)
    });
    return this.get(`/api/student?${params}`);
  }

  studentDues(enrollmentNo, studentRefNo) {
    return this.post('/api/student/dues', { enrollmentNo, studentRefNo });
  }

  studentReceipts(enrollmentNo, studentRefNo) {
    return this.post('/api/student/receipts', { enrollmentNo, studentRefNo });
  }

  studentIdCard(enrollmentNo, studentRefNo) {
    return this.post('/api/student/idcard', { enrollmentNo, studentRefNo });
  }

  studentBlocked(enrollmentNo, studentRefNo) {
    return this.post('/api/student/blocked', { enrollmentNo, studentRefNo });
  }

  studentLiveProfile(enrollmentNo, dob) {
    return this.post('/api/student/live-profile', { enrollmentNo, dob });
  }

  // Live machine attendance. Both endpoints are POST and take a numeric studentId.
  attendanceOverview(studentId) {
    return this.post('/api/student/attendance/overview', { studentId: String(studentId) });
  }

  // duration is "MM-YYYY" (the original site builds it as zero-padded month + year).
  attendanceMonth(studentId, duration) {
    return this.post('/api/student/attendance/month', {
      studentId: String(studentId),
      duration
    });
  }

  photos(page, limit, q, gender) {
    const params = this._query({
      page: String(page || 1),
      limit: String(limit || 24),
      q: q || '',
      gender: gender || 'all'
    });
    return this.get(`/api/photos?${params}`);
  }
}

module.exports = { TitClient, UpstreamError };
