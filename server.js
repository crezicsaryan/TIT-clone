'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

require('./lib/env');

const store = require('./lib/store');
const auth = require('./lib/auth');
const { TitClient, UpstreamError } = require('./lib/titapi');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

/** Optional seed password for the first admin. Generated if omitted. */
const SEED_ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

/* ------------------------------------------------------------------ */
/* Bootstrap                                                           */
/* ------------------------------------------------------------------ */

const bootSettings = store.getSettings();
const adminsExisted = Boolean(store.getAdmins());
const seedPassword = SEED_ADMIN_PASSWORD || randomPassword(16);
store.ensureAdmin(seedPassword);

if (!adminsExisted) {
  if (SEED_ADMIN_PASSWORD) {
    console.log('[boot] seeded admin account "admin" using ADMIN_PASSWORD from the environment.');
  } else {
    console.log('──────────────────────────────────────────────────────────────');
    console.log('  First run — an admin account was created.');
    console.log('    username: admin');
    console.log(`    password: ${seedPassword}`);
    console.log('  Save this now. Set ADMIN_PASSWORD in .env to control it,');
    console.log('  and change it from Admin → Access & Security after signing in.');
    console.log('──────────────────────────────────────────────────────────────');
  }
}

if (!bootSettings.upstream.key) {
  console.warn('[boot] UPSTREAM_KEY is not set. Add it to .env — the panel cannot fetch data without it.');
}

/**
 * Optional: keep the panel access key in the environment instead of the store.
 * This is re-applied on every boot, which is what makes the key survive hosts
 * with an ephemeral filesystem (e.g. Vercel), where admin-console edits are
 * lost on a cold start.
 */
if (process.env.PANEL_ACCESS_KEY) {
  const wantedKey = String(process.env.PANEL_ACCESS_KEY);
  const currentHash = bootSettings.access.siteKeyHash;
  if (wantedKey.length < 6) {
    console.warn('[boot] PANEL_ACCESS_KEY is shorter than 6 characters — ignoring it.');
  } else if (!currentHash || !store.verifyPassword(wantedKey, currentHash)) {
    store.saveSettings({ access: { siteKeyHash: store.hashPassword(wantedKey) } });
    console.log('[boot] panel access key applied from PANEL_ACCESS_KEY.');
  }
}

/** Shown in the startup banner so the operator knows where the password is. */
const seedHint = adminsExisted
  ? ''
  : SEED_ADMIN_PASSWORD
    ? '  (ADMIN_PASSWORD from env)'
    : '  (password printed above)';

const client = new TitClient({
  baseUrl: bootSettings.upstream.baseUrl,
  clientApp: bootSettings.upstream.clientApp,
  key: bootSettings.upstream.key
});

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

/** Ambiguous characters (0/O, 1/l/I) left out so the password is readable. */
function randomPassword(length = 16) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

/** Constant-time string compare, so key checks do not leak length/prefix. */
function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/**
 * Fields forwarded to the browser for a student record.
 *
 * Aadhaar numbers and document URLs are added separately, and only when the
 * `showAadhaar` module is enabled in the admin console. Everything else here
 * is ordinary directory data (including student/parent photos).
 */
const STUDENT_BROWSER_FIELDS = [
  'sno',
  'enrollmentNo',
  'studentId',
  'studentRefNo',
  'studentName',
  'category',
  'branch',
  'course',
  'college',
  'sch',
  'gender',
  'dob',
  'isIdCard',
  'lateralEntry',
  'admittedStatus',
  'studentStatus',
  'mobileNo',
  'studentMobile',
  'fatherMobile',
  'motherMobile',
  'email',
  'fatherName',
  'motherName',
  'localAddress',
  'permanentAddress',
  'tenthPercentage',
  'twelfthPercentage',
  'studentPhoto',
  'fatherPhoto',
  'motherPhoto',
  'idCardPic'
];

const STUDENT_AADHAR_FIELDS = [
  'studentAadhar',
  'studentAadharFile',
  'fatherAadhar',
  'fatherAadharFile',
  'motherAadhar',
  'motherAadharFile'
];

function projectStudent(row, includeAadhar = false) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const field of STUDENT_BROWSER_FIELDS) {
    if (row[field] !== undefined) out[field] = row[field];
  }
  if (includeAadhar) {
    for (const field of STUDENT_AADHAR_FIELDS) {
      if (row[field] !== undefined) out[field] = row[field];
    }
  }
  return out;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}

function sendError(res, status, message, extra = {}) {
  sendJson(res, status, { success: false, message, ...extra });
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Trust proxy headers only when we are actually behind one. `x-forwarded-for`
 * is client-appendable, so trusting it on a directly exposed server lets an
 * attacker rotate the value and sidestep every IP-based rate limit.
 */
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || Boolean(process.env.VERCEL);

function clientIp(req) {
  if (!TRUST_PROXY) return req.socket.remoteAddress || 'unknown';

  // Vercel's own header is authoritative there.
  const vercel = req.headers['x-vercel-forwarded-for'];
  if (vercel) return String(vercel).split(',')[0].trim();

  const real = req.headers['x-real-ip'];
  if (real) return String(real).trim();

  const fwd = req.headers['x-forwarded-for'];
  if (fwd) {
    // Take the LAST hop: that is the entry our own proxy appended, whereas the
    // leading entries come from the client and cannot be trusted.
    const hops = String(fwd)
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }

  return req.socket.remoteAddress || 'unknown';
}

/* ------------------------------ rate limit --------------------------- */

const buckets = new Map();

function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: max - 1 };
  }
  bucket.count += 1;
  if (bucket.count > max) {
    return { allowed: false, retryAfter: Math.ceil((bucket.resetAt - now) / 1000) };
  }
  return { allowed: true, remaining: max - bucket.count };
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of buckets) if (now > v.resetAt) buckets.delete(k);
}, 60_000).unref();

/* ------------------------------ static ------------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel === '/admin' || rel === '/admin/') rel = '/admin.html';

  const target = path.normalize(path.join(PUBLIC_DIR, rel));
  // Compare against the directory plus separator so a sibling like
  // /var/task/public-backup can never match the prefix.
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + path.sep)) {
    sendError(res, 403, 'Forbidden');
    return true;
  }

  let stat;
  try {
    stat = fs.statSync(target);
  } catch (_) {
    return false;
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(target).toLowerCase();
  const isHtml = ext === '.html';
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': isHtml ? 'no-store' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  fs.createReadStream(target).pipe(res);
  return true;
}

/* ------------------------------------------------------------------ */
/* Guards                                                              */
/* ------------------------------------------------------------------ */

function requirePanel(req, res) {
  const session = auth.getPanelSession(req);
  if (!session) {
    sendError(res, 401, 'Your panel session expired. Please sign in again.', {
      code: 'SESSION_EXPIRED'
    });
    return null;
  }
  return session;
}

function requireAdmin(req, res, { csrf = false } = {}) {
  const session = auth.getAdminSession(req);
  if (!session) {
    sendError(res, 401, 'Admin session expired. Please sign in again.');
    return null;
  }
  if (csrf) {
    const token = req.headers['x-csrf-token'];
    if (!token || token !== session.csrf) {
      sendError(res, 403, 'Invalid or missing CSRF token. Refresh the page.');
      return null;
    }
  }
  return session;
}

function feature(name) {
  const settings = store.getSettings();
  return Boolean(settings.features[name]);
}

function featureBlocked(res, name) {
  sendError(res, 403, `The "${name}" module is disabled by the administrator.`);
  return true;
}

function handleUpstreamError(res, err) {
  if (err instanceof UpstreamError) {
    // Upstream rejects bad credentials / unknown records with 401 as well, so
    // never forward a 401 to the browser: our own auth guard already ran and a
    // 401 would be mistaken for an expired panel session.
    const status = err.status === 401 || err.status === 403 ? 400 : err.status || 502;
    sendError(res, status, err.message || 'Upstream request failed.', { code: 'UPSTREAM' });
    return;
  }
  console.error('[upstream]', err);
  sendError(res, 502, 'Upstream request failed.', { code: 'UPSTREAM' });
}

/* ------------------------------------------------------------------ */
/* Public config                                                       */
/* ------------------------------------------------------------------ */

function publicConfig() {
  const s = store.getSettings();
  return {
    site: {
      name: s.site.name,
      tagline: s.site.tagline,
      description: s.site.description,
      logoUrl: s.site.logoUrl,
      footer: s.site.footer,
      accent: s.site.accent,
      defaultTheme: s.site.defaultTheme
    },
    announcement: s.announcement,
    access: {
      loginNote: s.access.loginNote,
      customKey: Boolean(s.access.siteKeyHash),
      showAdminLink: s.access.showAdminLink !== false
    },
    features: s.features,
    limits: s.limits
  };
}

/* ------------------------------------------------------------------ */
/* Route handlers                                                      */
/* ------------------------------------------------------------------ */

async function handleSessionLogin(req, res) {
  const ip = clientIp(req);
  const limit = rateLimit(`login:${ip}`, 10, 10 * 60 * 1000);
  if (!limit.allowed) {
    sendError(res, 429, `Too many attempts. Try again in ${limit.retryAfter}s.`);
    return;
  }

  const body = await readBody(req);
  const key = String(body.key || '').trim();
  if (!key) {
    sendError(res, 400, 'Please enter the access key.');
    return;
  }

  const settings = store.getSettings();

  // If the administrator set a custom panel key, validate against it first.
  if (settings.access.siteKeyHash) {
    if (!store.verifyPassword(key, settings.access.siteKeyHash)) {
      store.logActivity({ type: 'panel-login-failed', ip, detail: 'Invalid panel access key' });
      sendError(res, 401, 'Invalid access key. Access denied.');
      return;
    }
  } else {
    // No custom key: the key the user types must be the upstream key.
    if (!safeEqual(key, settings.upstream.key)) {
      store.logActivity({ type: 'panel-login-failed', ip, detail: 'Key mismatch' });
      sendError(res, 401, 'Invalid access key. Access denied.');
      return;
    }
  }

  // Make sure the upstream session is actually alive with the configured key.
  try {
    client.configure(settings.upstream);
    client.session = null;
    await client.login();
  } catch (err) {
    // The panel key was accepted above. If the upstream deployment is missing
    // (404 DEPLOYMENT_NOT_FOUND) or unreachable, that is a data-source outage
    // — not a wrong panel password. Open the panel anyway so the owner is not
    // locked out; data routes will surface the upstream error honestly until
    // the feed recovers. An explicit upstream 401/403 still means the feed key
    // was rejected, so treat that as a refused login.
    const upstreamMissing = err instanceof UpstreamError && err.status === 404;
    // Upstream 401/403 means the feed key itself was rejected — treat that as
    // a real wrong password so the gate still protects the panel.
    const upstreamDenied =
      err instanceof UpstreamError && (err.status === 401 || err.status === 403);
    if (upstreamDenied) {
      store.logActivity({ type: 'panel-login-failed', ip, detail: 'Upstream rejected feed key' });
      sendError(res, 400, 'Access key rejected by upstream.', { code: 'UPSTREAM' });
      return;
    }
    console.warn(
      `[session-login] upstream login failed for ${ip}: ${err.message}` +
        (upstreamMissing ? ' (upstream deployment missing)' : '') +
        ' — opening panel with cached settings only.'
    );
    store.logActivity({
      type: 'upstream-unavailable',
      ip,
      detail: `Panel opened while upstream login failed: ${err.message}`
    });
  }

  const session = auth.createPanelSession(req, { ip });
  store.logActivity({ type: 'panel-login', ip });
  sendJson(res, 200, { success: true, expiresAt: session.expiresAt }, {
    'Set-Cookie': session.cookie
  });
}

async function handlePanelMe(req, res) {
  const session = auth.getPanelSession(req);
  sendJson(res, 200, {
    success: true,
    authenticated: Boolean(session),
    expiresAt: session ? session.exp : null
  });
}

function handleStats(req, res) {
  // Dataset sizes are only shown inside the signed-in panel.
  if (!requirePanel(req, res)) return;

  const cacheKey = 'public-stats';
  const cached = store.getCache(cacheKey);
  if (cached) {
    sendJson(res, 200, { success: true, ...cached, cached: true });
    return;
  }

  (async () => {
    const out = { students: null, photos: null, male: null, female: null, staffIndexed: null };
    try {
      const students = await client.searchStudents('', 1, 1);
      out.students = students.totalRecords ?? students.totalMatches ?? null;
    } catch (_) {
      /* ignore */
    }
    try {
      const photos = await client.photos(1, 1, '', 'all');
      out.photos = photos.totalPhotos ?? null;
      if (photos.counts) {
        out.male = photos.counts.male ?? null;
        out.female = photos.counts.female ?? null;
      }
    } catch (_) {
      /* ignore */
    }
    store.setCache(cacheKey, out, 10 * 60 * 1000);
    sendJson(res, 200, { success: true, ...out, cached: false });
  })().catch((err) => handleUpstreamError(res, err));
}

async function handleStaffSearch(req, res, url) {
  if (!feature('staff')) return featureBlocked(res, 'staff');
  if (!requirePanel(req, res)) return;

  const q = String(url.searchParams.get('q') || '').trim();
  const settings = store.getSettings();
  const limit = Math.min(
    100,
    Math.max(1, Number(url.searchParams.get('limit')) || settings.limits.staffSearchLimit)
  );

  if (!q) {
    sendJson(res, 200, { success: true, results: [], totalMatches: 0, query: '' });
    return;
  }

  try {
    const data = await client.searchStaff(q, limit);
    const results = (data.results || []).filter(
      (r) => String(r.role || '').toLowerCase() !== 'student'
    );
    store.logActivity({ type: 'staff-search', ip: clientIp(req), detail: q });
    sendJson(res, 200, {
      success: true,
      results,
      totalMatches: data.totalMatches ?? results.length,
      durationMs: data.durationMs ?? null,
      query: q
    });
  } catch (err) {
    handleUpstreamError(res, err);
  }
}

async function handleStudentSearch(req, res, url) {
  if (!feature('students')) return featureBlocked(res, 'students');
  if (!requirePanel(req, res)) return;

  const q = String(url.searchParams.get('q') || '').trim();
  const settings = store.getSettings();
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const limit = Math.min(
    100,
    Math.max(1, Number(url.searchParams.get('limit')) || settings.limits.studentPageSize)
  );

  if (!q) {
    sendJson(res, 200, { success: true, results: [], totalMatches: 0, page: 1, totalPages: 0 });
    return;
  }

  try {
    const data = await client.searchStudents(q, page, limit);
    store.logActivity({ type: 'student-search', ip: clientIp(req), detail: q });
    const withAadhar = feature('showAadhaar');
    sendJson(res, 200, {
      success: true,
      results: (data.results || []).map((row) => projectStudent(row, withAadhar)),
      totalMatches: data.totalMatches ?? 0,
      totalRecords: data.totalRecords ?? null,
      page: data.page ?? page,
      pageSize: data.pageSize ?? limit,
      totalPages: data.totalPages ?? 1,
      durationMs: data.durationMs ?? null,
      query: q
    });
  } catch (err) {
    handleUpstreamError(res, err);
  }
}

async function handleStudentDetail(req, res) {
  if (!requirePanel(req, res)) return;

  const body = await readBody(req);
  const enrollmentNo = String(body.enrollmentNo || '').trim();
  const studentRefNo = body.studentRefNo ? String(body.studentRefNo).trim() : undefined;

  if (!enrollmentNo) {
    sendError(res, 400, 'Enrollment number is required.');
    return;
  }

  const wanted = Array.isArray(body.include) && body.include.length
    ? body.include
    : ['dues', 'receipts', 'idCard', 'blocked'];

  const allowed = {
    dues: 'dues',
    receipts: 'receipts',
    idCard: 'idCard',
    blocked: 'blocked'
  };

  const tasks = [];
  const result = { success: true, enrollmentNo, errors: {}, cached: {} };

  for (const key of wanted) {
    const feat = allowed[key];
    if (!feat || !feature(feat)) continue;

    const cacheKey = `stu:${enrollmentNo}:${key}`;
    const hit = store.getCache(cacheKey);
    if (hit) {
      result[key] = hit.value;
      if (key === 'receipts') result.totalReceiptAmount = hit.total || 0;
      result.cached[key] = true;
      continue;
    }

    if (key === 'dues') tasks.push(['dues', client.studentDues(enrollmentNo, studentRefNo)]);
    if (key === 'receipts') tasks.push(['receipts', client.studentReceipts(enrollmentNo, studentRefNo)]);
    if (key === 'idCard') tasks.push(['idCard', client.studentIdCard(enrollmentNo, studentRefNo)]);
    if (key === 'blocked') tasks.push(['blocked', client.studentBlocked(enrollmentNo, studentRefNo)]);
  }

  const settled = await Promise.allSettled(tasks.map(([, p]) => p));

  settled.forEach((entry, i) => {
    const key = tasks[i][0];
    if (entry.status === 'fulfilled') {
      const data = entry.value || {};
      if (key === 'dues') {
        result.dues = data.dues ?? null;
        store.setCache(`stu:${enrollmentNo}:dues`, { value: result.dues }, 120000);
      }
      if (key === 'receipts') {
        result.receipts = data.receipts ?? [];
        result.totalReceiptAmount = data.totalAmount ?? null;
        store.setCache(
          `stu:${enrollmentNo}:receipts`,
          { value: result.receipts, total: result.totalReceiptAmount || 0 },
          120000
        );
      }
      if (key === 'idCard') {
        result.idCard = data.idCard ?? null;
        store.setCache(`stu:${enrollmentNo}:idCard`, { value: result.idCard }, 120000);
      }
      if (key === 'blocked') {
        result.blocked = data.blocked ?? null;
        store.setCache(`stu:${enrollmentNo}:blocked`, { value: result.blocked }, 60000);
      }
    } else {
      const err = entry.reason;
      result.errors[key] = err instanceof UpstreamError ? err.message : 'Request failed';
    }
  });

  if (Object.keys(result.cached).length === 0) delete result.cached;

  store.logActivity({ type: 'student-open', ip: clientIp(req), detail: enrollmentNo });
  sendJson(res, 200, result);
}

/**
 * Live attendance, proxied straight to the original TIT website API.
 * Calls with a duration return day records; calls without one return the
 * semester overview plus every month already known upstream.
 */
async function handleStudentAttendance(req, res) {
  if (!feature('attendance')) return featureBlocked(res, 'attendance');
  if (!requirePanel(req, res)) return;

  const body = await readBody(req);
  const studentId = String(body.studentId || '').trim();
  if (!/^\d+$/.test(studentId)) {
    sendError(res, 400, 'A numeric student ID is required for attendance.');
    return;
  }

  const rawDuration = body.duration === undefined || body.duration === null
    ? ''
    : String(body.duration).trim();
  let duration = '';
  if (rawDuration) {
    const match = rawDuration.match(/^(\d{1,2})-(\d{4})$/);
    if (!match) {
      sendError(res, 400, 'Attendance duration must be in MM-YYYY format.');
      return;
    }
    const month = Math.max(1, Math.min(12, Number(match[1])));
    duration = `${String(month).padStart(2, '0')}-${match[2]}`;
  }

  const cacheKey = `att:${studentId}:${duration || 'overview'}`;
  const hit = store.getCache(cacheKey);
  if (hit) {
    sendJson(res, 200, { success: true, cached: true, ...hit.value });
    return;
  }

  try {
    const data = duration
      ? await client.attendanceMonth(studentId, duration)
      : await client.attendanceOverview(studentId);
    const payload = duration
      ? { duration, days: data.days || [] }
      : {
          overall: data.overall || null,
          months: data.months || {},
          serverToday: data.serverToday || null
        };
    store.setCache(cacheKey, { value: payload }, duration ? 120000 : 180000);
    store.logActivity({
      type: 'attendance',
      ip: clientIp(req),
      detail: studentId + (duration ? ` ${duration}` : '')
    });
    sendJson(res, 200, { success: true, ...payload });
  } catch (err) {
    handleUpstreamError(res, err);
  }
}

async function handleLiveProfile(req, res) {
  if (!feature('liveProfile')) return featureBlocked(res, 'liveProfile');
  if (!requirePanel(req, res)) return;

  const body = await readBody(req);
  const enrollmentNo = String(body.enrollmentNo || '').trim().toUpperCase();
  const dob = String(body.dob || '').replace(/\D/g, '');

  if (!enrollmentNo || !dob) {
    sendError(res, 400, 'Enter both Enrollment No and DOB (DDMMYYYY).');
    return;
  }
  if (dob.length !== 8) {
    sendError(res, 400, 'DOB must be in DDMMYYYY format.');
    return;
  }

  try {
    const data = await client.studentLiveProfile(enrollmentNo, dob);
    store.logActivity({ type: 'live-profile', ip: clientIp(req), detail: enrollmentNo });
    sendJson(res, 200, {
      success: true,
      student: data.student ? projectStudent(data.student, feature('showAadhaar')) : null,
      liveExtra: data.liveExtra || null
    });
  } catch (err) {
    handleUpstreamError(res, err);
  }
}

async function handlePhotos(req, res, url) {
  if (!feature('photos')) return featureBlocked(res, 'photos');
  if (!requirePanel(req, res)) return;

  const settings = store.getSettings();
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const limit = Math.min(
    100,
    Math.max(1, Number(url.searchParams.get('limit')) || settings.limits.photoPageSize)
  );
  const q = String(url.searchParams.get('q') || '').trim();
  const gender = String(url.searchParams.get('gender') || 'all');

  try {
    const data = await client.photos(page, limit, q, gender);
    sendJson(res, 200, {
      success: true,
      photos: data.photos || [],
      totalPhotos: data.totalPhotos ?? 0,
      counts: data.counts || null,
      page: data.page ?? page,
      totalPages: data.totalPages ?? 1
    });
  } catch (err) {
    handleUpstreamError(res, err);
  }
}

/**
 * Bulk directory pages.
 *
 * The upstream serves at most 96 students / 50 staff per request and caps each
 * query at 200 pages. The browser walks a list of partition keys (enrollment
 * prefixes) and calls this endpoint for every page. Each page is cached for a
 * few hours so revisits are cheap and the upstream is not hammered.
 */
async function handleBulkPage(req, res, url, kind) {
  if (!requirePanel(req, res)) return;
  if (!feature(kind === 'staff' ? 'staff' : 'students')) {
    return featureBlocked(res, kind === 'staff' ? 'staff' : 'students');
  }

  const q = String(url.searchParams.get('q') || '').trim().slice(0, 60);
  if (!q) return sendError(res, 400, 'A partition key is required.');
  const page = Math.min(200, Math.max(1, Number(url.searchParams.get('page')) || 1));
  const isStaff = kind === 'staff';
  const maxLimit = isStaff ? 50 : 96;
  const limit = Math.min(maxLimit, Math.max(1, Number(url.searchParams.get('limit')) || maxLimit));

  const cacheKey = `bulk:${kind}:${q}:${page}:${limit}`;
  const cached = store.getCache(cacheKey);
  if (cached) return sendJson(res, 200, { ...cached, cached: true });

  try {
    const data = isStaff
      ? await client.searchStaff(q, limit)
      : await client.searchStudents(q, page, limit);
    const results = data.results || [];
    const payload = {
      success: true,
      results: isStaff ? results : results.map((row) => projectStudent(row, feature('showAadhaar'))),
      totalMatches: data.totalMatches ?? results.length,
      totalPages: isStaff
        ? Math.min(200, Math.ceil((data.totalMatches ?? results.length) / limit) || 1)
        : Math.min(200, data.totalPages || 1),
      page: data.page ?? page,
      pageSize: limit
    };
    store.setCache(cacheKey, payload, 6 * 60 * 60 * 1000);
    sendJson(res, 200, payload);
  } catch (err) {
    handleUpstreamError(res, err);
  }
}

/* ------------------------------------------------------------------ */
/* Admin handlers                                                      */
/* ------------------------------------------------------------------ */

async function handleAdminLogin(req, res) {
  const ip = clientIp(req);
  const limit = rateLimit(`admin-login:${ip}`, 8, 10 * 60 * 1000);
  if (!limit.allowed) {
    sendError(res, 429, `Too many attempts. Try again in ${limit.retryAfter}s.`);
    return;
  }

  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');

  const admin = store.findAdmin(username);
  if (!admin || !store.verifyPassword(password, admin.passwordHash)) {
    store.logActivity({ type: 'admin-login-failed', ip, detail: username || '(empty)' });
    sendError(res, 401, 'Invalid username or password.');
    return;
  }

  store.updateAdmin(admin.id, { lastLoginAt: new Date().toISOString() });
  const session = auth.createAdminSession(req, admin);
  store.logActivity({ type: 'admin-login', ip, detail: admin.username });

  sendJson(
    res,
    200,
    {
      success: true,
      csrf: session.csrf,
      admin: {
        id: admin.id,
        username: admin.username,
        name: admin.name,
        mustChangePassword: Boolean(admin.mustChangePassword)
      }
    },
    { 'Set-Cookie': session.cookie }
  );
}

function handleAdminMe(req, res) {
  const session = auth.getAdminSession(req);
  if (!session) {
    sendJson(res, 200, { success: true, authenticated: false });
    return;
  }
  const admin = store.getAdmins()?.admins.find((a) => a.id === session.sub);
  if (!admin) {
    sendJson(res, 200, { success: true, authenticated: false });
    return;
  }
  sendJson(res, 200, {
    success: true,
    authenticated: true,
    csrf: session.csrf,
    admin: {
      id: admin.id,
      username: admin.username,
      name: admin.name,
      mustChangePassword: Boolean(admin.mustChangePassword),
      lastLoginAt: admin.lastLoginAt || null
    }
  });
}

function handleAdminSettingsGet(req, res) {
  if (!requireAdmin(req, res)) return;
  const s = store.getSettings();
  sendJson(res, 200, {
    success: true,
    settings: {
      site: s.site,
      announcement: s.announcement,
      access: {
        customKey: Boolean(s.access.siteKeyHash),
        sessionMinutes: s.access.sessionMinutes,
        loginNote: s.access.loginNote
      },
      upstream: {
        baseUrl: s.upstream.baseUrl,
        clientApp: s.upstream.clientApp,
        keyMasked: s.upstream.key ? `${s.upstream.key.slice(0, 3)}${'•'.repeat(6)}${s.upstream.key.slice(-2)}` : ''
      },
      features: s.features,
      limits: s.limits
    }
  });
}

async function handleAdminSettingsUpdate(req, res) {
  if (!requireAdmin(req, res, { csrf: true })) return;
  const body = await readBody(req);
  const patch = body.settings || {};

  // Never accept a raw siteKeyHash from the client.
  if (patch.access) delete patch.access.siteKeyHash;
  if (patch.access && 'customKey' in patch.access) delete patch.access.customKey;

  const cleaned = {};
  if (patch.site) cleaned.site = patch.site;
  if (patch.announcement) cleaned.announcement = patch.announcement;
  if (patch.access) {
    cleaned.access = {};
    if (patch.access.sessionMinutes !== undefined) {
      cleaned.access.sessionMinutes = Math.min(720, Math.max(5, Number(patch.access.sessionMinutes) || 120));
    }
    if (patch.access.loginNote !== undefined) {
      cleaned.access.loginNote = String(patch.access.loginNote).slice(0, 300);
    }
    if (patch.access.showAdminLink !== undefined) {
      cleaned.access.showAdminLink = Boolean(patch.access.showAdminLink);
    }
  }
  if (patch.features) cleaned.features = patch.features;
  if (patch.limits) cleaned.limits = patch.limits;
  if (patch.upstream) {
    cleaned.upstream = {};
    if (patch.upstream.baseUrl) cleaned.upstream.baseUrl = String(patch.upstream.baseUrl).trim();
    if (patch.upstream.clientApp) cleaned.upstream.clientApp = String(patch.upstream.clientApp).trim();
    if (patch.upstream.key) cleaned.upstream.key = String(patch.upstream.key).trim();
  }

  const saved = store.saveSettings(cleaned);
  client.configure(saved.upstream);
  store.logActivity({ type: 'settings-updated', ip: clientIp(req) });

  sendJson(res, 200, { success: true, message: 'Settings saved.' });
}

async function handleAccessKey(req, res) {
  if (!requireAdmin(req, res, { csrf: true })) return;
  const body = await readBody(req);

  if (body.reset) {
    store.saveSettings({ access: { siteKeyHash: null } });
    store.logActivity({ type: 'access-key-reset', ip: clientIp(req) });
    sendJson(res, 200, { success: true, message: 'Access key reset to the upstream default.' });
    return;
  }

  const key = String(body.key || '');
  if (key.length < 6) {
    sendError(res, 400, 'Access key must be at least 6 characters.');
    return;
  }

  store.saveSettings({ access: { siteKeyHash: store.hashPassword(key) } });
  store.logActivity({ type: 'access-key-changed', ip: clientIp(req) });
  sendJson(res, 200, { success: true, message: 'Panel access key updated.' });
}

async function handleAdminPassword(req, res) {
  const session = requireAdmin(req, res, { csrf: true });
  if (!session) return;

  const body = await readBody(req);
  const current = String(body.current || '');
  const next = String(body.next || '');

  const admin = store.getAdmins()?.admins.find((a) => a.id === session.sub);
  if (!admin) {
    sendError(res, 401, 'Admin account not found.');
    return;
  }
  if (!store.verifyPassword(current, admin.passwordHash)) {
    sendError(res, 400, 'Current password is incorrect.');
    return;
  }
  if (next.length < 8) {
    sendError(res, 400, 'New password must be at least 8 characters.');
    return;
  }

  store.updateAdmin(admin.id, {
    passwordHash: store.hashPassword(next),
    mustChangePassword: false
  });
  store.logActivity({ type: 'admin-password-changed', ip: clientIp(req), detail: admin.username });
  sendJson(res, 200, { success: true, message: 'Password updated successfully.' });
}

function handleAdminListAdmins(req, res) {
  if (!requireAdmin(req, res)) return;
  const data = store.getAdmins();
  const admins = (data?.admins || []).map((a) => ({
    id: a.id,
    username: a.username,
    name: a.name,
    createdAt: a.createdAt,
    lastLoginAt: a.lastLoginAt || null
  }));
  sendJson(res, 200, { success: true, admins });
}

async function handleAdminCreateAdmin(req, res) {
  if (!requireAdmin(req, res, { csrf: true })) return;
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const name = String(body.name || '').trim() || username;
  const password = String(body.password || '');

  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
    sendError(res, 400, 'Username must be 3-32 characters (letters, numbers, . _ -).');
    return;
  }
  if (password.length < 8) {
    sendError(res, 400, 'Password must be at least 8 characters.');
    return;
  }
  if (store.findAdmin(username)) {
    sendError(res, 409, 'That username already exists.');
    return;
  }

  const data = store.getAdmins() || { admins: [] };
  data.admins.push({
    id: require('crypto').randomBytes(6).toString('hex'),
    username,
    name,
    passwordHash: store.hashPassword(password),
    mustChangePassword: true,
    createdAt: new Date().toISOString(),
    lastLoginAt: null
  });
  store.saveAdmins(data);
  store.logActivity({ type: 'admin-created', ip: clientIp(req), detail: username });
  sendJson(res, 200, { success: true, message: 'Administrator created.' });
}

async function handleAdminDeleteAdmin(req, res, id) {
  const session = requireAdmin(req, res, { csrf: true });
  if (!session) return;

  if (id === session.sub) {
    sendError(res, 400, 'You cannot delete the account you are signed in with.');
    return;
  }
  const data = store.getAdmins();
  if (!data) {
    sendError(res, 404, 'Not found.');
    return;
  }
  const target = data.admins.find((a) => a.id === id);
  if (!target) {
    sendError(res, 404, 'Administrator not found.');
    return;
  }
  if (data.admins.length <= 1) {
    sendError(res, 400, 'At least one administrator must remain.');
    return;
  }
  data.admins = data.admins.filter((a) => a.id !== id);
  store.saveAdmins(data);
  store.logActivity({ type: 'admin-deleted', ip: clientIp(req), detail: target.username });
  sendJson(res, 200, { success: true, message: 'Administrator removed.' });
}

function handleAdminActivity(req, res, url) {
  if (!requireAdmin(req, res)) return;
  const limit = Math.min(400, Math.max(1, Number(url.searchParams.get('limit')) || 100));
  sendJson(res, 200, { success: true, activity: store.getActivity(limit) });
}

function handleAdminClearActivity(req, res) {
  if (!requireAdmin(req, res, { csrf: true })) return;
  store.clearActivity();
  sendJson(res, 200, { success: true, message: 'Activity log cleared.' });
}

async function handleAdminStats(req, res) {
  if (!requireAdmin(req, res)) return;

  const settings = store.getSettings();
  const activity = store.getActivity(400);
  const now = Date.now();
  const dayAgo = now - 24 * 60 * 60 * 1000;

  const counts = {
    panelLogins: activity.filter((a) => a.type === 'panel-login').length,
    logins24h: activity.filter((a) => a.type === 'panel-login' && new Date(a.at).getTime() > dayAgo).length,
    searches: activity.filter((a) => a.type === 'staff-search' || a.type === 'student-search').length,
    studentViews: activity.filter((a) => a.type === 'student-open').length,
    failedLogins: activity.filter((a) => a.type === 'panel-login-failed').length
  };

  const cachedStats = store.getCache('public-stats');
  const upstream = {
    configured: client.isConfigured,
    baseUrl: settings.upstream.baseUrl,
    sessionAlive: Boolean(client.session && Date.now() < client.session.expiresAt),
    sessionExpiresAt: client.session ? client.session.expiresAt : null
  };

  sendJson(res, 200, {
    success: true,
    counts,
    dataset: cachedStats || null,
    upstream,
    admins: (store.getAdmins()?.admins || []).length
  });
}

async function handleAdminTestUpstream(req, res) {
  if (!requireAdmin(req, res, { csrf: true })) return;
  const started = Date.now();
  try {
    const settings = store.getSettings();
    client.configure(settings.upstream);
    client.session = null;
    await client.login();
    const probe = await client.searchStudents('nitin', 1, 1);
    sendJson(res, 200, {
      success: true,
      message: 'Upstream connection healthy.',
      loginMs: client.session ? client.session.loginMs : null,
      totalMs: Date.now() - started,
      sampleMatches: probe.totalMatches ?? 0
    });
  } catch (err) {
    sendJson(res, 200, {
      success: false,
      message: err instanceof UpstreamError ? err.message : 'Connection failed.',
      totalMs: Date.now() - started
    });
  }
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;
  const method = req.method.toUpperCase();

  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      // student photos are served from the college's own domain
      "img-src 'self' data: https:",
      // inline style attributes and the theme bootstrap script
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self' 'unsafe-inline'",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'"
    ].join('; ')
  );

  try {
    /* ------------------------------ API ------------------------------ */
    if (pathname.startsWith('/api/')) {
      if (method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type,X-CSRF-Token'
        });
        res.end();
        return;
      }

      // public
      if (pathname === '/api/config' && method === 'GET') {
        sendJson(res, 200, { success: true, ...publicConfig() });
        return;
      }
      if (pathname === '/api/stats' && method === 'GET') {
        handleStats(req, res);
        return;
      }
      if (pathname === '/api/session/login' && method === 'POST') {
        await handleSessionLogin(req, res);
        return;
      }
      if (pathname === '/api/session/logout' && method === 'POST') {
        sendJson(res, 200, { success: true }, { 'Set-Cookie': auth.clearCookie(auth.PANEL_COOKIE, req) });
        return;
      }
      if (pathname === '/api/session/me' && method === 'GET') {
        await handlePanelMe(req, res);
        return;
      }

      // panel data
      if (pathname === '/api/staff' && method === 'GET') return void (await handleStaffSearch(req, res, url));
      if (pathname === '/api/students' && method === 'GET') return void (await handleStudentSearch(req, res, url));
      if (pathname === '/api/students/detail' && method === 'POST') return void (await handleStudentDetail(req, res));
      if (pathname === '/api/students/attendance' && method === 'POST') return void (await handleStudentAttendance(req, res));
      if (pathname === '/api/live-profile' && method === 'POST') return void (await handleLiveProfile(req, res));
      if (pathname === '/api/photos' && method === 'GET') return void (await handlePhotos(req, res, url));
      if (pathname === '/api/bulk/students' && method === 'GET') return void (await handleBulkPage(req, res, url, 'students'));
      if (pathname === '/api/bulk/staff' && method === 'GET') return void (await handleBulkPage(req, res, url, 'staff'));

      // admin
      if (pathname === '/api/admin/login' && method === 'POST') return void (await handleAdminLogin(req, res));
      if (pathname === '/api/admin/logout' && method === 'POST') {
        sendJson(res, 200, { success: true }, { 'Set-Cookie': auth.clearCookie(auth.ADMIN_COOKIE, req) });
        return;
      }
      if (pathname === '/api/admin/me' && method === 'GET') return void handleAdminMe(req, res);
      if (pathname === '/api/admin/settings' && method === 'GET') return void handleAdminSettingsGet(req, res);
      if (pathname === '/api/admin/settings' && method === 'PUT') return void (await handleAdminSettingsUpdate(req, res));
      if (pathname === '/api/admin/access-key' && method === 'POST') return void (await handleAccessKey(req, res));
      if (pathname === '/api/admin/password' && method === 'POST') return void (await handleAdminPassword(req, res));
      if (pathname === '/api/admin/admins' && method === 'GET') return void handleAdminListAdmins(req, res);
      if (pathname === '/api/admin/admins' && method === 'POST') return void (await handleAdminCreateAdmin(req, res));
      if (pathname.startsWith('/api/admin/admins/') && method === 'DELETE') {
        return void (await handleAdminDeleteAdmin(req, res, pathname.split('/').pop()));
      }
      if (pathname === '/api/admin/activity' && method === 'GET') return void handleAdminActivity(req, res, url);
      if (pathname === '/api/admin/activity' && method === 'DELETE') return void handleAdminClearActivity(req, res);
      if (pathname === '/api/admin/stats' && method === 'GET') return void (await handleAdminStats(req, res));
      if (pathname === '/api/admin/test-upstream' && method === 'POST') return void (await handleAdminTestUpstream(req, res));

      sendError(res, 404, 'Unknown API endpoint.');
      return;
    }

    /* ---------------------------- static ----------------------------- */
    if (method === 'GET' || method === 'HEAD') {
      if (serveStatic(req, res, pathname)) return;
    }

    sendError(res, 404, 'Not found.');
  } catch (err) {
    // Client mistakes must not look like server failures (and must not dump a
    // stack trace into the log for every malformed request).
    if (err && err.message === 'Invalid JSON body') {
      if (!res.headersSent) sendError(res, 400, 'Request body must be valid JSON.');
      else res.end();
      return;
    }
    if (err && err.message === 'Payload too large') {
      if (!res.headersSent) sendError(res, 413, 'Request body is too large.');
      else res.end();
      return;
    }
    console.error('[server]', err);
    if (!res.headersSent) sendError(res, 500, 'Internal server error.');
    else res.end();
  }
});

// On Vercel there is no long-running process: api/index.js forwards requests
// straight into the server's "request" listener instead of us binding a port.
if (process.env.VERCEL) {
  console.log('[boot] serverless mode — requests are forwarded from api/index.js');
} else {
  server.listen(PORT, HOST, () => {
    console.log('');
    console.log('  TIT INFO PANEL');
    console.log(`  Panel : http://localhost:${PORT}/`);
    console.log(`  Admin : http://localhost:${PORT}/admin`);
    console.log(`  Admin user: admin${seedHint}`);
    console.log('');
    if (adminsExisted) {
      console.log('  Locked out? Delete data/admins.json and restart to re-seed.');
      console.log('');
    }
  });
}

module.exports = server;
