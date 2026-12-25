/* ============================================================
   TIT INFO PANEL — client
   ============================================================ */

(function () {
  'use strict';

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const state = {
    config: null,
    view: 'staff',
    staff: { q: '', results: [], total: 0, loading: false, touched: false },
    students: { q: '', results: [], page: 1, totalPages: 1, total: 0, loading: false, touched: false },
    photos: { q: '', gender: 'all', page: 1, totalPages: 1, total: 0, loading: false, touched: false },
    directory: {
      tab: 'students', page: 1, running: false,
      students: { records: [], keyIndex: 0, loading: false, done: false },
      staff: { records: [], keyIndex: 0, loading: false, done: false },
      filters: { q: '', branch: '', year: '', status: '', course: '' }
    },
    drawer: {
      open: false, kind: 'student', student: null, staff: null, detail: null,
      tab: 'overview', live: null, attendance: null
    }
  };

  /* ------------------------------ utils ------------------------------ */

  function esc(value) {
    if (value === null || value === undefined || value === '') return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function initials(name) {
    return String(name || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('') || '?';
  }

  /** Initials sit underneath the photo so a slow / broken image never shows a void. */
  function avatar(url, name) {
    const ini = `<span class="pf-init">${esc(initials(name))}</span>`;
    if (!url) return ini;
    return `${ini}<img src="${esc(url)}" alt="" loading="lazy" onerror="this.remove()" />`;
  }

  function money(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  function num(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('en-IN');
  }

  function debounce(fn, wait) {
    let t;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), wait);
    };
  }

  function toast(message, kind) {
    const wrap = $('#toastWrap');
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .2s, transform .2s';
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      setTimeout(() => el.remove(), 220);
    }, 2600);
  }

  async function api(path, options) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      ...(options || {})
    });
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    if (res.status === 401 && data && data.code === 'SESSION_EXPIRED') {
      showGate('Session expired. Please sign in again.');
    }
    return { ok: res.ok, status: res.status, data: data || {} };
  }

  /* ------------------------------ theme ------------------------------ */

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('tit:theme', theme);
    } catch (_) {}
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#050506' : '#f4f6fb');
  }

  function initTheme() {
    let saved = null;
    try {
      saved = localStorage.getItem('tit:theme');
    } catch (_) {}
    applyTheme(saved || (state.config?.site.defaultTheme || 'dark'));
    $('#themeBtn').addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
    });
  }

  /* ------------------------------ gate ------------------------------- */

  function showGate(message) {
    $('#app').classList.add('hidden');
    $('#gate').classList.remove('hidden');
    closeDrawer();
    if (message) {
      const err = $('#gateError');
      err.textContent = message;
      err.classList.remove('hidden');
    }
  }

  function hideGate() {
    $('#gate').classList.add('hidden');
    $('#app').classList.remove('hidden');
    $('#gateError').classList.add('hidden');
  }

  async function submitGate(e) {
    e.preventDefault();
    const key = $('#gateKey').value.trim();
    const err = $('#gateError');
    const btn = $('#gateSubmit');

    if (!key) {
      err.textContent = 'Please enter the portal password.';
      err.classList.remove('hidden');
      return;
    }

    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span><span>Verifying…</span>';
    err.classList.add('hidden');

    try {
      const { ok, data } = await api('/api/session/login', {
        method: 'POST',
        body: JSON.stringify({ key })
      });
      if (ok && data.success) {
        $('#gateKey').value = '';
        hideGate();
        enterApp();
      } else if (data.code === 'UPSTREAM') {
        // The panel password was right; the data feed refused the server's
        // key or is temporarily unavailable. Say so instead of blaming the
        // password, and do not lock the owner out of the panel shell.
        err.textContent =
          data.message && data.message !== 'Access key rejected by upstream.'
            ? data.message
            : 'Data source is unavailable right now. Your panel password was accepted — please retry in a moment.';
        err.classList.remove('hidden');
      } else {
        err.textContent = data.message || 'Invalid password. Access denied.';
        err.classList.remove('hidden');
        err.style.animation = 'none';
        void err.offsetWidth;
        err.style.animation = '';
      }
    } catch (_) {
      err.textContent = 'Network error. Please try again.';
      err.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.innerHTML = '<span>Access Panel</span>';
    }
  }

  /* ------------------------------ boot ------------------------------- */

  async function boot() {
    try {
      const { data } = await api('/api/config');
      if (data && data.success) state.config = data;
    } catch (_) {}

    applyBranding();
    initTheme();

    $('#gateForm').addEventListener('submit', submitGate);
    $('#gateEye').addEventListener('click', () => {
      const input = $('#gateKey');
      input.type = input.type === 'password' ? 'text' : 'password';
    });

    // Aadhaar rows are masked by default; the eye toggles the full number.
    $('#drawerBody').addEventListener('click', (e) => {
      const btn = e.target.closest('.aadhar-eye');
      if (!btn) return;
      const span = btn.parentElement.querySelector('.aadhar-val');
      if (!span) return;
      const showing = span.dataset.state === 'full';
      span.textContent = showing ? span.dataset.masked : span.dataset.full;
      span.dataset.state = showing ? 'masked' : 'full';
    });

    const me = await api('/api/session/me');
    if (me.data && me.data.authenticated) {
      hideGate();
      enterApp();
    } else {
      showGate();
      setTimeout(() => $('#gateKey').focus(), 250);
    }
  }

  function applyBranding() {
    const cfg = state.config;
    if (!cfg || !cfg.site) return;
    const s = cfg.site;

    document.title = `${s.name} | ${s.tagline}`;
    $('#gateLogo').src = s.logoUrl || '/logo.jpg';
    $('#gateTitle').textContent = s.name;
    $('#gateSub').textContent = s.tagline;
    $('#gateDesc').textContent = cfg.access?.loginNote || s.description || '';
    $('#gateFooter').textContent = s.footer || '';

    $('#brandLogo').src = s.logoUrl || '/logo.jpg';
    $('#brandName').textContent = s.name;
    $('#brandTag').textContent = s.tagline;
    $('#footerText').textContent = s.footer || '';

    if (s.accent) document.documentElement.style.setProperty('--accent', s.accent);

    // hide disabled modules
    const f = cfg.features || {};
    const map = { staff: 'staff', students: 'students', photos: 'photos', live: 'liveProfile' };
    Object.keys(map).forEach((view) => {
      const btn = document.querySelector(`.nav-item[data-view="${view}"]`);
      if (btn && f[map[view]] === false) btn.classList.add('hidden');
    });

    // admin console shortcut (topbar, gate and footer)
    const showAdmin = cfg.access?.showAdminLink !== false;
    ['#adminBtn', '#gateAdminBtn', '#footerAdminWrap'].forEach((sel) => {
      const el = $(sel);
      if (el) el.classList.toggle('hidden', !showAdmin);
    });

    // announcement
    const slot = $('#announceSlot');
    if (cfg.announcement && cfg.announcement.enabled && cfg.announcement.text) {
      const tone = ['info', 'warn', 'danger'].includes(cfg.announcement.tone) ? cfg.announcement.tone : 'info';
      slot.innerHTML = `
        <div class="announce ${tone}" style="margin-top:18px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 8v5"/><circle cx="12" cy="16.5" r=".6" fill="currentColor"/><circle cx="12" cy="12" r="9"/></svg>
          <span>${esc(cfg.announcement.text)}</span>
        </div>`;
    } else {
      slot.innerHTML = '';
    }
  }

  function enterApp() {
    if (!state.config) {
      api('/api/config').then(({ data }) => {
        if (data && data.success) {
          state.config = data;
          applyBranding();
        }
      });
    }
    loadStats();
    const first = ['staff', 'students', 'live', 'photos'].find((v) => {
      const map = { staff: 'staff', students: 'students', live: 'liveProfile', photos: 'photos' };
      return !state.config?.features || state.config.features[map[v]] !== false;
    }) || 'staff';
    switchView(first);
    setTimeout(() => {
      const input = $(`#${first === 'live' ? 'liveEnroll' : first === 'photos' ? 'photoInput' : first + 'Input'}`);
      if (input && window.innerWidth > 720) input.focus();
    }, 300);
  }

  async function loadStats() {
    try {
      const { data } = await api('/api/stats');
      if (!data || !data.success) return;
      if (data.students) {
        $('#studentStats').innerHTML = `<span class="badge badge-accent">${num(data.students)} records</span>`;
      }
      if (data.photos) {
        $('#photoStats').innerHTML = `<span class="badge badge-accent">${num(data.photos)} photos</span>`;
      }
      if (data.male !== null && data.male !== undefined) $('#cMale').textContent = num(data.male);
      if (data.female !== null && data.female !== undefined) $('#cFemale').textContent = num(data.female);
      if (data.photos !== null && data.photos !== undefined) $('#cAll').textContent = num(data.photos);
    } catch (_) {}
  }

  /* ------------------------------ nav -------------------------------- */

  function switchView(view) {
    state.view = view;
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    ['staff', 'students', 'directory', 'live', 'photos'].forEach((v) => {
      const el = $('#view-' + v);
      if (el) el.classList.toggle('hidden', v !== view);
    });

    if (view === 'staff' && !state.staff.touched) renderStaffIdle();
    if (view === 'students' && !state.students.touched) renderStudentIdle();
    if (view === 'photos' && !state.photos.touched) loadPhotos();
    if (view === 'directory') renderDirectory();
  }

  /* ------------------------------ staff ------------------------------ */

  function renderStaffIdle() {
    $('#staffResults').innerHTML = `
      <div class="card">
        <div class="empty">
          <div class="empty-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          </div>
          <div class="empty-title">Search the staff directory</div>
          <div class="empty-sub">Type at least one character to search by name.</div>
        </div>
      </div>`;
  }

  function staffCard(person, index) {
    return `
      <button class="person" data-idx="${index}" data-punch="${esc(person.punch_id || '')}" title="Open staff details">
        <div class="person-avatar">${esc(initials(person.name))}</div>
        <div class="person-main">
          <div class="person-name" title="${esc(person.name)}">${esc(person.name)}</div>
          <div class="person-meta">${esc(person.punch_id || 'N/A')}</div>
        </div>
        <span class="person-copy" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 18 6-6-6-6"/></svg>
        </span>
      </button>`;
  }

  async function runStaffSearch() {
    const q = state.staff.q.trim();
    if (!q) {
      state.staff.results = [];
      renderStaffIdle();
      return;
    }
    state.staff.touched = true;
    state.staff.loading = true;
    $('#staffResults').innerHTML = skeletonGrid(6);

    const { ok, data } = await api('/api/staff?q=' + encodeURIComponent(q));
    state.staff.loading = false;

    if (!ok || !data.success) {
      $('#staffResults').innerHTML = errorCard(data.message || 'Could not load staff directory.');
      return;
    }

    state.staff.results = data.results || [];
    state.staff.total = data.totalMatches || 0;

    if (!state.staff.results.length) {
      $('#staffResults').innerHTML = emptyCard('No staff found', `Nothing matched “${esc(q)}”.`);
      return;
    }

    $('#staffResults').innerHTML = `
      <div class="row gap-8" style="margin-bottom:12px;flex-wrap:wrap">
        <span class="badge badge-accent">${num(state.staff.total)} matches</span>
        ${data.durationMs ? `<span class="badge badge-muted">${data.durationMs} ms</span>` : ''}
        <span class="text-xs text-faint">Showing first ${state.staff.results.length}</span>
      </div>
      <div class="people-grid">
        ${state.staff.results.map(staffCard).join('')}
      </div>`;

    $$('.person', $('#staffResults')).forEach((btn) => {
      btn.addEventListener('click', () => {
        const person = state.staff.results[Number(btn.dataset.idx)];
        if (person) openStaff(person);
      });
    });
  }

  /* ----------------------------- students ---------------------------- */

  function renderStudentIdle() {
    $('#studentResults').innerHTML = `
      <div class="card">
        <div class="empty">
          <div class="empty-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M22 10 12 5 2 10l10 5 10-5Z"/><path d="M6 12v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/></svg>
          </div>
          <div class="empty-title">Search student records</div>
          <div class="empty-sub">Try a name, enrollment number, or mobile number.</div>
        </div>
      </div>`;
  }

  async function runStudentSearch(page) {
    const q = state.students.q.trim();
    if (!q) {
      state.students.results = [];
      renderStudentIdle();
      return;
    }
    state.students.touched = true;
    state.students.loading = true;
    state.students.page = page || 1;
    $('#studentResults').innerHTML = skeletonRows(7);

    const { ok, data } = await api(
      `/api/students?q=${encodeURIComponent(q)}&page=${state.students.page}`
    );
    state.students.loading = false;

    if (!ok || !data.success) {
      $('#studentResults').innerHTML = errorCard(data.message || 'Could not load student records.');
      return;
    }

    state.students.results = data.results || [];
    state.students.total = data.totalMatches || 0;
    state.students.totalPages = data.totalPages || 1;
    state.students.page = data.page || 1;

    if (!state.students.results.length) {
      $('#studentResults').innerHTML = emptyCard('No students found', `Nothing matched “${esc(q)}”.`);
      return;
    }

    const rows = state.students.results
      .map((s, i) => {
        return `
        <tr data-idx="${i}">
          <td class="primary">
            <div style="font-weight:600">${esc(s.studentName || '—')}</div>
            <div class="text-xs text-faint mono">${esc(s.enrollmentNo || '')}</div>
          </td>
          <td class="meta">${esc(s.course || '—')}</td>
          <td class="meta">${esc(s.branch || '—')}</td>
          <td class="tail"><span class="badge badge-muted">${esc(s.studentStatus || '—')}</span></td>
        </tr>`;
      })
      .join('');

    $('#studentResults').innerHTML = `
      <div class="row gap-8" style="margin-bottom:12px;flex-wrap:wrap">
        <span class="badge badge-accent">${num(state.students.total)} matches</span>
        <span class="badge badge-muted">page ${state.students.page} / ${state.students.totalPages}</span>
      </div>
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th>Student</th><th>Course</th><th>Branch</th><th>Status</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${pagerHtml(state.students.page, state.students.totalPages, 'student')}`;

    $$('#studentResults tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const idx = Number(tr.dataset.idx);
        openStudent(state.students.results[idx]);
      });
    });

    bindPager('student', (p) => runStudentSearch(p));
  }

  function pagerHtml(page, totalPages, scope) {
    if (totalPages <= 1) return '';
    return `
      <div class="pager">
        <div class="pager-info">Page ${page} of ${totalPages}</div>
        <div class="pager-controls">
          <button class="btn btn-ghost btn-sm" data-pager="${scope}" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>Previous</button>
          <button class="btn btn-ghost btn-sm" data-pager="${scope}" data-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''}>Next</button>
        </div>
      </div>`;
  }

  function bindPager(scope, handler) {
    $$(`[data-pager="${scope}"]`).forEach((btn) => {
      btn.addEventListener('click', () => handler(Number(btn.dataset.page)));
    });
  }

  /* ------------------------------ drawer ----------------------------- */

  function openDrawer() {
    $('#drawer').classList.add('open');
    $('#drawer').setAttribute('aria-hidden', 'false');
    $('#drawerScrim').classList.add('open');
    state.drawer.open = true;
  }

  function closeDrawer() {
    $('#drawer').classList.remove('open');
    $('#drawer').setAttribute('aria-hidden', 'true');
    $('#drawerScrim').classList.remove('open');
    state.drawer.open = false;
  }

  /**
   * The upstream API exposes only four fields for a staff member — there is no
   * staff-detail endpoint (every /api/staff/<id> style path returns 404), so the
   * drawer shows exactly what the data source has and says so.
   */
  function openStaff(person) {
    if (!person) return;
    state.drawer.kind = 'staff';
    state.drawer.staff = person;
    state.drawer.student = null;
    state.drawer.parts = {};
    state.drawer.live = null;

    $('#drawerAvatar').innerHTML = avatar('', person.name);
    $('#drawerName').textContent = person.name || 'Staff';
    $('#drawerSub').textContent = person.role || 'Staff';

    $('#drawerBody').innerHTML = `
      <div class="dl" style="margin-top:4px">
        ${dlItem('Name', person.name)}
        ${dlItem('Punch ID', person.punch_id, true)}
        ${dlItem('Role', person.role)}
        ${dlItem('Record ID', person.id, true)}
      </div>
      <div class="row gap-8" style="margin-top:14px">
        <button class="btn btn-sm btn-ghost" id="staffCopyBtn" type="button">Copy punch ID</button>
      </div>
      <div class="announce" style="margin-top:16px">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.1"/></svg>
        <span>The data source only publishes name, punch ID and role for staff. There is no staff-detail endpoint, so department, designation, contact and joining details are not available.</span>
      </div>`;

    const copyBtn = $('#staffCopyBtn');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        const punch = person.punch_id || '';
        if (!punch) return toast('No punch ID on this record', 'err');
        navigator.clipboard.writeText(punch).then(
          () => toast('Punch ID copied: ' + punch, 'ok'),
          () => toast('Could not copy', 'err')
        );
      });
    }

    openDrawer();
  }

  async function openStudent(student) {
    if (!student) return;
    state.drawer.kind = 'student';
    state.drawer.staff = null;
    state.drawer.student = student;
    state.drawer.parts = {};
    state.drawer.live = null;
    state.drawer.attendance = {
      loading: false, overview: null, months: {}, monthLoading: {}, error: null,
      year: null, month: null, selected: null, serverTodayYear: null, serverTodayMonth: null
    };
    state.drawer.tab = 'overview';

    const photo = student.idCardPic || student.studentPhoto;
    $('#drawerAvatar').innerHTML = avatar(photo, student.studentName);
    $('#drawerName').textContent = student.studentName || 'Student';
    $('#drawerSub').textContent = student.enrollmentNo || '';

    openDrawer();
    renderDrawerShell();

    // Kick off the cheap lookups straight away so the tabs are usually warm by
    // the time the visitor clicks them (the drawer itself renders instantly).
    loadPart('blocked');
    if (state.config?.features?.dues !== false) loadPart('dues');
    if (state.config?.features?.receipts !== false) loadPart('receipts');
  }

  const TAB_PARTS = {
    overview: ['blocked'],
    fees: ['dues', 'receipts'],
    card: ['idCard'],
    library: []
  };

  function renderDrawerShell() {
    const s = state.drawer.student;
    if (!s) return;
    const f = state.config?.features || {};
    const tabs = [['overview', 'Overview'], ['photos', 'Photos']];
    if (f.dues !== false || f.receipts !== false) tabs.push(['fees', 'Fees']);
    if (f.idCard !== false) tabs.push(['card', 'ID Card']);
    if (f.attendance !== false) tabs.push(['attendance', 'Attendance']);
    if (f.liveProfile !== false) tabs.push(['library', 'Live / Library']);

    $('#drawerBody').innerHTML = `
      <div class="drawer-tabs">
        ${tabs.map(([id, label]) => `<button class="drawer-tab ${id === state.drawer.tab ? 'active' : ''}" data-tab="${id}">${label}</button>`).join('')}
      </div>
      <div id="drawerTabBody"></div>`;

    $$('.drawer-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.drawer.tab = btn.dataset.tab;
        $$('.drawer-tab').forEach((b) => b.classList.toggle('active', b === btn));
        renderTab();
      });
    });

    renderTab();
  }

  /**
   * Each section is fetched on demand: the upstream fee endpoints take a couple
   * of seconds each and are serialised upstream, so loading them all up-front
   * made the drawer feel frozen.
   */
  async function loadPart(key) {
    const s = state.drawer.student;
    if (!s || state.drawer.parts[key]) return;

    state.drawer.parts[key] = { loading: true };
    const { ok, data } = await api('/api/students/detail', {
      method: 'POST',
      body: JSON.stringify({
        enrollmentNo: s.enrollmentNo,
        studentRefNo: s.studentRefNo || undefined,
        include: [key]
      })
    });

    if (state.drawer.student !== s) return;

    if (ok && data.success) {
      state.drawer.parts[key] = {
        loading: false,
        data: data[key] !== undefined ? data[key] : key === 'receipts' ? [] : null,
        totalReceiptAmount: data.totalReceiptAmount || 0,
        error: null
      };
    } else {
      state.drawer.parts[key] = {
        loading: false,
        data: null,
        error: data.message || 'Could not load this section.'
      };
    }

    if (state.drawer.open && state.drawer.student === s) {
      const forTab = TAB_PARTS[state.drawer.tab] || [];
      if (forTab.includes(key)) renderTab();
    }
  }

  function dlItem(key, value, mono) {
    const has = value !== null && value !== undefined && String(value).trim() !== '';
    return `<div class="dl-item">
      <div class="dl-key">${esc(key)}</div>
      <div class="dl-val ${mono ? 'mono' : ''} ${has ? '' : 'is-empty'}">${has ? esc(value) : '—'}</div>
    </div>`;
  }

  /** Aadhaar is masked until the eye is tapped, so it is not on screen by default. */
  function aadharItem(label, value, fileUrl) {
    const raw = value === null || value === undefined ? '' : String(value).trim();
    if (!raw) {
      return `<div class="dl-item">
        <div class="dl-key">${esc(label)}</div>
        <div class="dl-val is-empty">—</div>
      </div>`;
    }
    const digits = raw.replace(/\D/g, '');
    const masked = digits.length >= 4 ? `XXXX XXXX ${digits.slice(-4)}` : 'XXXX XXXX XXXX';
    const doc = fileUrl
      ? `<a class="aadhar-doc" href="${esc(fileUrl)}" target="_blank" rel="noopener noreferrer" title="Open Aadhaar document">doc</a>`
      : '';
    return `<div class="dl-item">
      <div class="dl-key">${esc(label)}</div>
      <div class="dl-val mono">
        <span class="aadhar-val" data-full="${esc(raw)}" data-masked="${esc(masked)}">${esc(masked)}</span>
        <button class="aadhar-eye" type="button" aria-label="Show full number" title="Show / hide">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
        </button>
        ${doc}
      </div>
    </div>`;
  }

  function aadharBlock(s) {
    const fields = [
      'studentAadhar',
      'studentAadharFile',
      'fatherAadhar',
      'fatherAadharFile',
      'motherAadhar',
      'motherAadharFile'
    ];
    const any = fields.some((f) => s[f] && String(s[f]).trim());
    if (!any) return '';
    return `
      <div class="dl-title">Aadhaar</div>
      <div class="dl">
        ${aadharItem('Student Aadhaar', s.studentAadhar, s.studentAadharFile)}
        ${aadharItem('Father Aadhaar', s.fatherAadhar, s.fatherAadharFile)}
        ${aadharItem('Mother Aadhaar', s.motherAadhar, s.motherAadharFile)}
      </div>`;
  }

  function loadingBlock(text) {
    return `<div class="card card-pad" style="display:flex;align-items:center;gap:12px">
      <div class="spinner"></div>
      <span class="text-sm text-muted">${esc(text)}</span>
    </div>`;
  }

  function errorBlock(message) {
    return `<div class="announce danger" style="margin:0">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.1"/></svg>
      <span>${esc(message)}</span>
    </div>`;
  }

  function infoBlock(message) {
    return `<div class="announce" style="margin:0">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.1"/></svg>
      <span>${esc(message)}</span>
    </div>`;
  }

  function usablePhoto(url) {
    if (!url) return false;
    const value = String(url).trim();
    if (!/^https?:\/\//i.test(value)) return false;
    // The source uses /.jpg, /.png placeholders when a photo is missing.
    return !/\/\.(jpg|jpeg|png)$/i.test(value);
  }

  function photoTile(label, url, note) {
    if (!usablePhoto(url)) return '';
    return `<button type="button" class="photo-tile" data-photo-url="${esc(url)}"
        data-photo-label="${esc(label)}" data-photo-note="${esc(note || '')}">
        <span class="photo-tile-img photo-frame">${avatar(url, label)}</span>
        <span class="photo-tile-label">${esc(label)}</span>
        ${note ? `<span class="photo-tile-note">${esc(note)}</span>` : ''}
      </button>`;
  }

  function renderPhotosTab(s) {
    const tiles = [
      photoTile('Student photo', s.studentPhoto, s.studentName),
      photoTile('Father photo', s.fatherPhoto, s.fatherName),
      photoTile('Mother photo', s.motherPhoto, s.motherName),
      photoTile('ID card photo', s.idCardPic, s.enrollmentNo),
      photoTile('Student Aadhaar card', s.studentAadharFile, 'Aadhaar document'),
      photoTile('Father Aadhaar card', s.fatherAadharFile, 'Aadhaar document'),
      photoTile('Mother Aadhaar card', s.motherAadharFile, 'Aadhaar document')
    ].filter(Boolean);
    if (!tiles.length) {
      return infoBlock('No student, parent or Aadhaar card photos were returned by the source for this record.');
    }
    return `<div class="eyebrow" style="margin-bottom:10px">Identity, parents & documents</div>
      <div class="photo-tiles">${tiles.join('')}</div>
      <p class="text-xs text-faint" style="margin-top:12px">
        Images come straight from the TIT source record. Click any photo to enlarge it.
      </p>`;
  }

  const attDuration = (year, month) => `${String(month).padStart(2, '0')}-${year}`;

  function attStatus(value) {
    const raw = String(value || '').trim().toUpperCase();
    if (raw === 'P') return { kind: 'present', tag: 'P', label: 'Present' };
    if (raw === 'A') return { kind: 'absent', tag: 'A', label: 'Absent' };
    if (raw === 'SUNDAY') return { kind: 'holiday', tag: 'Sun', label: 'Sunday' };
    if (raw === 'HOLIDAY') return { kind: 'holiday', tag: 'Hol', label: 'Holiday' };
    return { kind: 'none', tag: '—', label: 'No record' };
  }

  async function loadAttendance() {
    const s = state.drawer.student;
    const att = state.drawer.attendance;
    if (!s || !att || att.loading || att.overview) return;
    const studentId = String(s.studentId || '').trim();
    if (!/^\d+$/.test(studentId)) {
      att.error = 'This record has no numeric student ID, so attendance is unavailable.';
      if (state.drawer.tab === 'attendance') renderTab();
      return;
    }
    att.loading = true;
    if (state.drawer.tab === 'attendance') renderTab();
    const { ok, data } = await api('/api/students/attendance', {
      method: 'POST',
      body: JSON.stringify({ studentId })
    });
    if (state.drawer.student !== s || state.drawer.attendance !== att) return;
    att.loading = false;
    if (!ok || !data.success) {
      att.error = data.message || 'Could not load attendance from the source.';
    } else {
      att.overview = data.overall || null;
      att.months = data.months || {};
      const today = data.serverToday;
      att.year = today && today.year ? Number(today.year) : new Date().getFullYear();
      att.month = today && today.month ? Number(today.month) : new Date().getMonth() + 1;
      att.serverTodayYear = att.year;
      att.serverTodayMonth = att.month;
    }
    if (state.drawer.tab === 'attendance') renderTab();
  }

  async function loadAttendanceMonth(year, month) {
    const s = state.drawer.student;
    const att = state.drawer.attendance;
    if (!s || !att) return;
    const key = attDuration(year, month);
    if (att.months[key] !== undefined || att.monthLoading[key]) return;
    const studentId = String(s.studentId || '').trim();
    if (!/^\d+$/.test(studentId)) return;
    att.monthLoading[key] = true;
    if (state.drawer.tab === 'attendance') renderTab();
    const { ok, data } = await api('/api/students/attendance', {
      method: 'POST',
      body: JSON.stringify({ studentId, duration: key })
    });
    if (state.drawer.student !== s || state.drawer.attendance !== att) return;
    att.monthLoading[key] = false;
    if (ok && data.success) att.months[key] = data.days || [];
    if (state.drawer.tab === 'attendance') renderTab();
  }

  function attendanceHtml() {
    const att = state.drawer.attendance;
    if (!att) return loadingBlock('Fetching live attendance from TIT…');
    if (att.loading && !att.overview) return loadingBlock('Fetching live attendance from TIT…');
    if (att.error) return errorBlock(att.error);
    if (!att.overview) return infoBlock('No attendance record was returned for this student.');

    const overall = att.overview;
    const pct = Number(overall.overallPercentage) || 0;
    const year = att.year || new Date().getFullYear();
    const month = att.month || (new Date().getMonth() + 1);
    const key = attDuration(year, month);
    const days = att.months[key] || [];
    const byDay = new Map();
    for (const d of days) {
      const n = parseInt(d.date_of_the_month, 10);
      if (Number.isFinite(n)) byDay.set(n, d);
    }
    const present = days.filter((d) => attStatus(d.Machine_Status).kind === 'present').length;
    const absent = days.filter((d) => attStatus(d.Machine_Status).kind === 'absent').length;
    const firstDow = new Date(year, month - 1, 1).getDay();
    const daysInMonth = new Date(year, month, 0).getDate();
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
      'August', 'September', 'October', 'November', 'December'];
    const semester = overall.semesterStartDate
      ? String(overall.semesterStartDate).split(' ')[0]
      : '';
    const semParts = semester.split('-').map(Number);
    const minIndex = semParts.length === 3
      ? semParts[0] * 12 + semParts[1] - 1
      : year * 12 + month - 1;
    const maxIndex = att.serverTodayYear
      ? att.serverTodayYear * 12 + (att.serverTodayMonth || 1) - 1
      : year * 12 + month - 1;
    const currentIndex = year * 12 + month - 1;
    const loadingMonth = Boolean(att.monthLoading[key]);
    let cells = '';
    for (let i = 0; i < firstDow; i += 1) cells += '<div class="att-cell blank"></div>';
    for (let day = 1; day <= daysInMonth; day += 1) {
      const record = byDay.get(day);
      const status = attStatus(record && record.Machine_Status);
      const selected = att.selected && att.selected.key === key && att.selected.day === day;
      const title = record
        ? `${day} ${monthNames[month - 1]} ${year}: ${status.label} · in ${record.in_time || '-'} · out ${record.out_time || '-'}`
        : `${day} ${monthNames[month - 1]} ${year}: ${status.label}`;
      cells += `<button type="button" class="att-cell ${status.kind}${selected ? ' selected' : ''}"
        data-att-day="${day}" title="${esc(title)}">
        <span class="att-day">${day}</span><span class="att-tag">${esc(status.tag)}</span></button>`;
    }

    let detail = '';
    if (att.selected && att.selected.key === key) {
      const r = att.selected.record;
      const st = attStatus(r && r.Machine_Status);
      detail = `<div class="att-detail">
        <div class="row gap-8" style="flex-wrap:wrap;align-items:center">
          <strong>${att.selected.day} ${monthNames[month - 1]} ${year}</strong>
          <span class="badge badge-${st.kind === 'present' ? 'success' : st.kind === 'absent' ? 'danger' : 'muted'}">${esc(st.label)}</span>
        </div>
        <div class="dl" style="margin-top:8px">
          ${dlItem('In time', r && r.in_time)}
          ${dlItem('Out time', r && r.out_time)}
          ${dlItem('Machine status', r && r.Machine_Status)}
          ${dlItem('Mobile attendance', r && r.Mobile_AttCount)}
          ${dlItem('Class attendance', r && r.Class_AttCount)}
        </div>
      </div>`;
    }

    return `
      <div class="att-summary">
        <div class="att-pct">
          <div class="eyebrow">Overall attendance</div>
          <div class="att-pct-value ${pct >= 75 ? 'good' : pct >= 60 ? 'warn' : 'bad'}">${esc(pct)}<span>%</span></div>
          <div class="att-bar"><span style="width:${Math.max(0, Math.min(100, pct))}%"></span></div>
        </div>
        <div class="att-counts">
          ${dlItem('Present days', overall.totalPresent)}
          ${dlItem('Absent days', overall.totalAbsent)}
          ${dlItem('Total working days', overall.totalDays)}
          ${dlItem('Semester start', semester)}
        </div>
      </div>
      <div class="att-cal-head">
        <div class="eyebrow">Attendance calendar · ${monthNames[month - 1]} ${year}</div>
        <div class="row gap-6">
          <button type="button" class="btn btn-sm" data-att-nav="-1" ${currentIndex <= minIndex ? 'disabled' : ''} aria-label="Previous month">‹</button>
          <button type="button" class="btn btn-sm" data-att-nav="1" ${currentIndex >= maxIndex ? 'disabled' : ''} aria-label="Next month">›</button>
        </div>
      </div>
      <div class="att-legend">
        <span><i class="att-dot present"></i>Present ${present}</span>
        <span><i class="att-dot absent"></i>Absent ${absent}</span>
        <span><i class="att-dot holiday"></i>Holiday / Sunday</span>
        <span><i class="att-dot none"></i>No record</span>
      </div>
      ${loadingMonth ? '<div class="att-loading"><span class="spinner"></span> Loading month…</div>' : ''}
      <div class="att-grid">
        ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="att-dow">${d}</div>`).join('')}
        ${cells}
      </div>
      ${detail || '<p class="text-xs text-faint" style="margin-top:10px">Click a day to see in/out time and class counts.</p>'}`;
  }

  function bindAttendanceEvents(body) {
    const att = state.drawer.attendance;
    if (!att) return;
    $$('[data-att-nav]', body).forEach((btn) => {
      btn.addEventListener('click', () => {
        let year = att.year;
        let month = att.month + Number(btn.dataset.attNav);
        if (month < 1) { month = 12; year -= 1; }
        if (month > 12) { month = 1; year += 1; }
        att.year = year;
        att.month = month;
        att.selected = null;
        const key = attDuration(year, month);
        if (att.months[key] === undefined) loadAttendanceMonth(year, month);
        else renderTab();
      });
    });
    $$('[data-att-day]', body).forEach((btn) => {
      btn.addEventListener('click', () => {
        const day = Number(btn.dataset.attDay);
        const key = attDuration(att.year, att.month);
        const days = att.months[key] || [];
        let record = null;
        for (const d of days) {
          if (parseInt(d.date_of_the_month, 10) === day) { record = d; break; }
        }
        att.selected = { key, day, record };
        renderTab();
      });
    });
  }

  function renderTab() {
    if (state.drawer.kind !== 'student') return;
    const body = $('#drawerTabBody');
    if (!body) return;
    const s = state.drawer.student;
    const parts = state.drawer.parts;
    const tab = state.drawer.tab;

    if (tab === 'overview') {
      const blocked = parts.blocked && parts.blocked.data;
      body.innerHTML = `
        <div class="row gap-6" style="flex-wrap:wrap;margin-bottom:14px">
          ${s.studentStatus ? `<span class="badge badge-success">Status ${esc(s.studentStatus)}</span>` : ''}
          ${s.branch ? `<span class="badge badge-muted">${esc(s.branch)}</span>` : ''}
          ${s.isIdCard === 'Y' ? `<span class="badge badge-accent">ID Card issued</span>` : ''}
          ${blocked && blocked.isBlocked ? '<span class="badge badge-danger">Blocked</span>' : ''}
        </div>
        ${blocked && blocked.isBlocked ? errorBlock(`This student is currently blocked${blocked.blockDate ? ' since ' + blocked.blockDate : ''}.`) : ''}
        <div class="dl" style="margin-top:${blocked && blocked.isBlocked ? '14px' : '0'}">
          ${dlItem('Enrollment No', s.enrollmentNo, true)}
          ${dlItem('Student ID', s.studentId, true)}
          ${dlItem('Student Ref No', s.studentRefNo, true)}
          ${dlItem('Course', s.course)}
          ${dlItem('Branch', s.branch)}
          ${dlItem('College', s.college)}
          ${dlItem('Category', s.category)}
          ${dlItem('Gender', s.gender === 'M' ? 'Male' : s.gender === 'F' ? 'Female' : s.gender)}
          ${dlItem('Date of Birth', s.dob, true)}
          ${dlItem('Mobile No', s.mobileNo, true)}
          ${dlItem('Student Mobile', s.studentMobile, true)}
          ${dlItem('Email', s.email)}
          ${dlItem('Father Name', s.fatherName)}
          ${dlItem('Mother Name', s.motherName)}
          ${dlItem('Father Mobile', s.fatherMobile, true)}
          ${dlItem('Mother Mobile', s.motherMobile, true)}
          ${dlItem('10th %', s.tenthPercentage)}
          ${dlItem('12th %', s.twelfthPercentage)}
          ${dlItem('Admitted Status', s.admittedStatus)}
          ${dlItem('Student Status', s.studentStatus)}
          ${dlItem('Lateral Entry', s.lateralEntry)}
          ${dlItem('Scholarship', s.sch)}
        </div>
        <div class="dl" style="margin-top:8px">
          ${dlItem('Local Address', s.localAddress)}
          ${dlItem('Permanent Address', s.permanentAddress)}
        </div>
        ${aadharBlock(s)}`;
      return;
    }

    if (tab === 'photos') {
      body.innerHTML = renderPhotosTab(s);
      $$('[data-photo-url]', body).forEach((btn) => {
        btn.addEventListener('click', () => openLightbox({
          url: btn.dataset.photoUrl,
          studentName: btn.dataset.photoLabel,
          enrollmentNo: btn.dataset.photoNote
        }));
      });
      return;
    }

    if (tab === 'fees') {
      if (!parts.dues) loadPart('dues');
      if (!parts.receipts) loadPart('receipts');

      const dues = parts.dues;
      let duesHtml = '';
      if (!dues || dues.loading) {
        duesHtml = loadingBlock('Loading outstanding fees…');
      } else if (dues.error) {
        duesHtml = errorBlock(dues.error);
      } else if (!dues.data) {
        duesHtml = infoBlock('No dues record returned for this student.');
      } else {
        const d = dues.data;
        const fields = [
          ['Tuition Fee', d.Tution_Fee_Dues],
          ['Bus Fee', d.Bus_Fee_Dues],
          ['Book Fee', d.Book_Fee_Dues],
          ['Training Fee', d.Training_Fee_Dues],
          ['Uniform Fee', d.Uniform_Fee_Dues],
          ['Library Card', d.Library_Card_Dues]
        ];
        const total = Number(d.TotalAmount) || 0;
        duesHtml = `
          <div class="money-grid">
            ${fields
              .map(([label, val]) => {
                const n = Number(val) || 0;
                return `<div class="money">
                  <div class="money-label">${esc(label)}</div>
                  <div class="money-value ${n === 0 ? 'zero' : ''}">${money(n)}</div>
                </div>`;
              })
              .join('')}
            <div class="money" style="border-color:var(--danger);grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:12px">
              <div class="money-label">Total Due</div>
              <div class="money-value total" style="margin-top:0">${money(total)}</div>
            </div>
          </div>
          ${d.LateFeePhase1 ? `<div class="text-xs text-faint" style="margin-top:10px">Late fee phase 1: ${money(d.LateFeePhase1)}</div>` : ''}
          ${d.LateFeePhase2 ? `<div class="text-xs text-faint" style="margin-top:2px">Late fee phase 2: ${money(d.LateFeePhase2)}</div>` : ''}`;
      }

      const rec = parts.receipts;
      let receiptsHtml = '';
      if (!rec || rec.loading) {
        receiptsHtml = `<div style="margin-top:14px">${loadingBlock('Loading fee receipts…')}</div>`;
      } else if (rec.error) {
        receiptsHtml = `<div style="margin-top:14px">${errorBlock(rec.error)}</div>`;
      } else if (!rec.data || !rec.data.length) {
        receiptsHtml = `<div class="text-xs text-faint" style="margin-top:14px">No fee receipts found.</div>`;
      } else {
        receiptsHtml = `
          <div class="table-wrap" style="margin-top:14px">
            <table class="data">
              <thead><tr><th>Receipt</th><th>Date</th><th>Fee Group</th><th style="text-align:right">Amount</th></tr></thead>
              <tbody>
                ${rec.data
                  .map(
                    (r) => `<tr style="cursor:default">
                      <td class="mono">${esc(r.ReceiptNo)}</td>
                      <td class="mono">${esc(r.Receiptdate)}</td>
                      <td>${esc(r.FeeGroup)}</td>
                      <td style="text-align:right;font-weight:600">${money(r.Amount)}</td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
          <div class="row gap-8" style="margin-top:10px;justify-content:space-between">
            <span class="text-xs text-faint">${rec.data.length} receipts</span>
            <span class="badge badge-success">Paid ${money(rec.totalReceiptAmount || 0)}</span>
          </div>`;
      }

      body.innerHTML = `<div class="eyebrow" style="margin-bottom:8px">Outstanding fees</div>${duesHtml}
        <div class="eyebrow" style="margin-top:18px;margin-bottom:8px">Payment history</div>${receiptsHtml}`;
      return;
    }

    if (tab === 'card') {
      if (!parts.idCard) loadPart('idCard');
      const part = parts.idCard;

      if (!part || part.loading) {
        body.innerHTML = loadingBlock('Loading ID card record…');
        return;
      }
      if (part.error) {
        body.innerHTML = errorBlock(part.error);
        return;
      }
      const card = part.data;
      if (!card) {
        body.innerHTML = infoBlock('No ID card record found for this student.');
        return;
      }

      const img = card.imageFolderPath || card.imageFolderPath1;
      body.innerHTML = `
        <div class="card" style="padding:20px;background:linear-gradient(145deg, var(--accent-soft), transparent)">
          <div class="row gap-16" style="align-items:flex-start;flex-wrap:wrap">
            <div class="photo-frame" style="width:92px;height:92px">
              ${avatar(img, card.Name)}
            </div>
            <div style="flex:1;min-width:180px">
              <div class="eyebrow">ID Card Record</div>
              <div style="font-size:18px;font-weight:700;letter-spacing:-.02em;margin-top:4px">${esc(card.Name || '—')}</div>
              <div class="mono text-sm text-faint" style="margin-top:2px">${esc(card.Enrollmentno || '')}</div>
            </div>
          </div>
          <div class="dl" style="margin-top:16px">
            ${dlItem('Student ID', card.StudentID, true)}
            ${dlItem('College', card.CollegeName)}
            ${dlItem('Course', card.CourseName)}
            ${dlItem('Branch', card.BranchName)}
            ${dlItem('Mobile', card.MobileNo, true)}
            ${dlItem('Blood Group', card.Blood)}
            ${dlItem('Bus Route', card.BusRouteNo)}
            ${dlItem('Bus Stop', card.BusStop)}
            ${dlItem('Phase', card.Phase)}
            ${dlItem('Card Year', card.CardYear, true)}
          </div>
        </div>`;
      return;
    }

    if (tab === 'attendance') {
      if (!state.drawer.attendance) {
        state.drawer.attendance = {
          loading: false, overview: null, months: {}, monthLoading: {}, error: null,
          year: null, month: null, selected: null, serverTodayYear: null, serverTodayMonth: null
        };
      }
      const att = state.drawer.attendance;
      if (!att.overview && !att.loading && !att.error) loadAttendance();
      body.innerHTML = attendanceHtml();
      bindAttendanceEvents(body);
      return;
    }

    if (tab === 'library') {
      const live = state.drawer.live;
      if (!live) {
        body.innerHTML = `
          <div class="card card-pad">
            <div class="eyebrow">Verification required</div>
            <p class="text-sm text-muted" style="margin-top:6px">
              The live record (library issues, fines, semester) needs the student's date of birth.
            </p>
            <div class="stack gap-10" style="margin-top:14px;max-width:320px">
              <input class="input" id="drawerDob" placeholder="DOB (DDMMYYYY)" maxlength="8" inputmode="numeric" />
              <button class="btn btn-sm" id="drawerLiveBtn">Fetch Live Record</button>
            </div>
            <div class="form-error hidden" id="drawerLiveErr" style="max-width:320px"></div>
          </div>`;
        $('#drawerLiveBtn').addEventListener('click', () => fetchDrawerLive());
        $('#drawerDob').addEventListener('keydown', (e) => {
          if (e.key === 'Enter') fetchDrawerLive();
        });
        return;
      }
      renderLiveInto(body, live);
      return;
    }
  }

  async function fetchDrawerLive() {
    const s = state.drawer.student;
    const dob = ($('#drawerDob').value || '').replace(/\D/g, '');
    const err = $('#drawerLiveErr');
    if (dob.length !== 8) {
      err.textContent = 'Enter DOB as DDMMYYYY.';
      err.classList.remove('hidden');
      return;
    }
    err.classList.add('hidden');
    const btn = $('#drawerLiveBtn');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Loading…';

    const { ok, data } = await api('/api/live-profile', {
      method: 'POST',
      body: JSON.stringify({ enrollmentNo: s.enrollmentNo, dob })
    });

    btn.disabled = false;
    btn.textContent = 'Fetch Live Record';

    if (!ok || !data.success) {
      err.textContent = data.message || 'Invalid Enrollment No or DOB.';
      err.classList.remove('hidden');
      return;
    }
    state.drawer.live = data;
    renderTab();
  }

  function renderLiveInto(container, live) {
    const st = live.student || {};
    const extra = live.liveExtra || {};
    const borrows = extra.currentBorrows || [];
    const fine = extra.libraryFine || {};
    const blocked = extra.blockedStatus || {};

    const borrowRows = borrows.length
      ? borrows
          .map(
            (b) => `<tr style="cursor:default">
              <td>
                <div style="font-weight:600">${esc(b.book_title)}</div>
                <div class="text-xs text-faint mono">ACC ${esc(b.accession_number)}</div>
              </td>
              <td class="mono text-xs">${esc(b.borrow_date)}</td>
              <td class="mono text-xs">${esc(b.due_date)}</td>
              <td class="tail"><span class="badge ${b.is_returned ? 'badge-success' : 'badge-warn'}">${b.is_returned ? 'Returned' : 'Issued'}</span></td>
            </tr>`
          )
          .join('')
      : '';

    container.innerHTML = `
      <div class="row gap-8" style="flex-wrap:wrap;margin-bottom:12px">
        <span class="badge ${blocked.isBlocked ? 'badge-danger' : 'badge-success'}">${blocked.isBlocked ? 'Blocked' : 'Active'}</span>
        ${extra.semester ? `<span class="badge badge-muted">Semester ${esc(extra.semester)}</span>` : ''}
        ${extra.stuYear ? `<span class="badge badge-muted">Year ${esc(extra.stuYear)}</span>` : ''}
        ${extra.batchYear ? `<span class="badge badge-muted">Batch ${esc(extra.batchYear)}</span>` : ''}
        ${extra.studentPunch ? `<span class="badge badge-accent mono">${esc(extra.studentPunch)}</span>` : ''}
      </div>

      <div class="money-grid">
        <div class="money">
          <div class="money-label">Library Fine</div>
          <div class="money-value ${Number(fine.finalfine) ? 'total' : 'zero'}">${money(fine.finalfine || 0)}</div>
        </div>
        <div class="money">
          <div class="money-label">Books Pending</div>
          <div class="money-value ${Number(fine.book_pending) ? '' : 'zero'}">${esc(fine.book_pending ?? 0)}</div>
        </div>
        <div class="money">
          <div class="money-label">Borrow Records</div>
          <div class="money-value">${borrows.length}</div>
        </div>
      </div>

      ${borrowRows
        ? `<div class="table-wrap" style="margin-top:14px">
            <table class="data">
              <thead><tr><th>Book</th><th>Borrowed</th><th>Due</th><th>Status</th></tr></thead>
              <tbody>${borrowRows}</tbody>
            </table>
          </div>`
        : `<div class="text-xs text-faint" style="margin-top:14px">No library borrow records.</div>`}

      <div class="dl" style="margin-top:14px">
        ${dlItem('Name', st.studentName)}
        ${dlItem('Enrollment', st.enrollmentNo, true)}
        ${dlItem('Branch', st.branch)}
        ${dlItem('Course', st.course)}
        ${dlItem('Mobile', st.mobileNo, true)}
        ${dlItem('DOB', st.dob, true)}
      </div>`;
  }

  /* ------------------------------ live view -------------------------- */

  async function submitLive(e) {
    e.preventDefault();
    const enrollmentNo = $('#liveEnroll').value.trim();
    const dob = $('#liveDob').value.replace(/\D/g, '');
    const err = $('#liveError');
    const btn = $('#liveSubmit');
    const out = $('#liveResult');

    if (!enrollmentNo || dob.length !== 8) {
      err.textContent = 'Enter both Enrollment No and DOB (DDMMYYYY).';
      err.classList.remove('hidden');
      return;
    }
    err.classList.add('hidden');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Fetching…';
    out.innerHTML = '';

    const { ok, data } = await api('/api/live-profile', {
      method: 'POST',
      body: JSON.stringify({ enrollmentNo, dob })
    });

    btn.disabled = false;
    btn.textContent = 'Fetch Live Profile';

    if (!ok || !data.success) {
      err.textContent = data.message || 'Invalid Enrollment No or DOB.';
      err.classList.remove('hidden');
      return;
    }

    const st = data.student || {};
    const img = st.idCardPic || st.studentPhoto;
    const card = document.createElement('div');
    card.className = 'card card-pad';
    card.innerHTML = `
      <div class="row gap-16" style="flex-wrap:wrap;margin-bottom:16px">
        <div class="photo-frame" style="width:84px;height:84px">
          ${avatar(img, st.studentName)}
        </div>
        <div style="flex:1;min-width:180px">
          <div style="font-size:19px;font-weight:700;letter-spacing:-.025em">${esc(st.studentName || '—')}</div>
          <div class="mono text-sm text-faint" style="margin-top:2px">${esc(st.enrollmentNo || '')}</div>
          <div class="row gap-6" style="margin-top:8px;flex-wrap:wrap">
            <span class="badge badge-accent">${esc(st.branch || '—')}</span>
            <span class="badge badge-muted">${esc(st.college || '—')}</span>
          </div>
        </div>
      </div>
      <div id="liveInner"></div>`;
    out.appendChild(card);
    renderLiveInto($('#liveInner'), data);
  }

  /* ------------------------------ photos ----------------------------- */

  async function loadPhotos(page) {
    state.photos.touched = true;
    state.photos.loading = true;
    state.photos.page = page || 1;
    $('#photoResults').innerHTML = photoSkeleton();

    const params = new URLSearchParams({
      page: String(state.photos.page),
      q: state.photos.q,
      gender: state.photos.gender
    });
    const { ok, data } = await api('/api/photos?' + params.toString());
    state.photos.loading = false;

    if (!ok || !data.success) {
      $('#photoResults').innerHTML = errorCard(data.message || 'Failed to load photos.');
      return;
    }

    const photos = data.photos || [];
    state.photos.total = data.totalPhotos || 0;
    state.photos.totalPages = data.totalPages || 1;

    if (data.counts) {
      $('#cAll').textContent = num(data.counts.all);
      $('#cMale').textContent = num(data.counts.male);
      $('#cFemale').textContent = num(data.counts.female);
    }

    if (!photos.length) {
      $('#photoResults').innerHTML = emptyCard('No photos found', 'Try a different filter.');
      return;
    }

    $('#photoResults').innerHTML = `
      <div class="photo-grid">
        ${photos
          .map(
            (p, i) => `<div class="photo-card" data-idx="${i}">
              <img src="${esc(p.url)}" alt="" loading="lazy"
                onerror="this.parentNode.classList.add('broken');this.remove()" />
              <div class="photo-meta">
                <strong>${esc(p.studentName || '—')}</strong>
                <span>${esc(p.enrollmentNo || '')}</span>
              </div>
            </div>`
          )
          .join('')}
      </div>
      ${pagerHtml(state.photos.page, state.photos.totalPages, 'photo')}`;

    $$('#photoResults .photo-card').forEach((el) => {
      el.addEventListener('click', () => {
        const p = photos[Number(el.dataset.idx)];
        openLightbox(p);
      });
    });

    bindPager('photo', (p) => loadPhotos(p));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openLightbox(photo) {
    $('#lightboxImg').src = photo.url;
    $('#lightboxCap').innerHTML = `${esc(photo.studentName || '')}<span>${esc(photo.enrollmentNo || '')}</span>`;
    $('#lightbox').classList.add('open');
  }

  /* ------------------------------ skeletons -------------------------- */

  function skeletonGrid(n) {
    let out = '<div class="people-grid">';
    for (let i = 0; i < n; i += 1) {
      out += `<div class="person" style="cursor:default">
        <div class="skeleton" style="width:42px;height:42px;border-radius:12px"></div>
        <div style="flex:1">
          <div class="skeleton" style="height:12px;width:70%"></div>
          <div class="skeleton" style="height:10px;width:40%;margin-top:7px"></div>
        </div>
      </div>`;
    }
    return out + '</div>';
  }

  function skeletonRows(n) {
    let rows = '';
    for (let i = 0; i < n; i += 1) {
      rows += `<tr style="cursor:default">
        <td><div class="skeleton" style="height:12px;width:60%"></div><div class="skeleton" style="height:9px;width:35%;margin-top:6px"></div></td>
        <td><div class="skeleton" style="height:11px;width:70%"></div></td>
        <td><div class="skeleton" style="height:11px;width:50%"></div></td>
        <td class="tail"><div class="skeleton" style="height:20px;width:44px;border-radius:99px"></div></td>
      </tr>`;
    }
    return `<div class="table-wrap"><table class="data"><tbody>${rows}</tbody></table></div>`;
  }

  function photoSkeleton() {
    let out = '<div class="photo-grid">';
    for (let i = 0; i < 12; i += 1) {
      out += `<div class="skeleton" style="aspect-ratio:3/4;border-radius:10px"></div>`;
    }
    return out + '</div>';
  }

  function emptyCard(title, sub) {
    return `<div class="card"><div class="empty">
      <div class="empty-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></div>
      <div class="empty-title">${esc(title)}</div>
      <div class="empty-sub">${sub}</div>
    </div></div>`;
  }

  function errorCard(message) {
    return `<div class="card"><div class="empty">
      <div class="empty-icon" style="background:var(--danger-soft);color:var(--danger)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.1"/></svg>
      </div>
      <div class="empty-title">Something went wrong</div>
      <div class="empty-sub">${esc(message)}</div>
    </div></div>`;
  }

  /* ---------------------------- directory ---------------------------- */

  // The upstream serves at most 96 students / 50 staff per request and caps
  // every query at 200 pages. These partition keys together cover ~58,150 of
  // the 58,750 student records and most staff records.
  const STUDENT_KEYS = [
    '0111','0150','0163','0165','0171','0191','0192','0194','0199','0206','0220',
    '0507','0537','0544','0545','0548','0567','0568','0613','0818','0863','0902',
    '16-17STU','17-18STU','18-19STU','19-20STU','20-21STU','21-22STU','22-23STU',
    '23-24STU','24-25STU','25-26STU','26-27STU',
    'R10','R11','R12','R13','R14','R15','R16','R17','R18','R19','R20','R21','R22',
    'R23','R24','R25','R26','R63',
    'MT01','MT02','MP13','253D','A975','TIT','AMUL','ADMIN','AI0','P02001','M02002',
    '25400','24276','24175'
  ];
  const STAFF_KEYS = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('').concat(
    Array.from('abcdefghijklmnopqrstuvwxyz', (c) => 'a' + c),
    ['ab','ac','ad','ba','bh','ch','da','de','ka','ma','pa','ra','sa','sh','si','ta','va','ya','22','227','120','100','50','80']
  );

  const DIR_DB = 'tit-directory-cache';
  const DIR_STORE = 'dirs';
  const DIR_TTL = 12 * 60 * 60 * 1000;

  function dirDbOpen() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
      const req = indexedDB.open(DIR_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(DIR_STORE)) req.result.createObjectStore(DIR_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function dirCacheGet(kind) {
    try {
      const db = await dirDbOpen();
      return await new Promise((res, rej) => {
        const q = db.transaction(DIR_STORE, 'readonly').objectStore(DIR_STORE).get(kind);
        q.onsuccess = () => res(q.result || null);
        q.onerror = () => rej(q.error);
      });
    } catch (_) { return null; }
  }

  async function dirCacheSet(kind, value) {
    try {
      const db = await dirDbOpen();
      await new Promise((res, rej) => {
        const t = db.transaction(DIR_STORE, 'readwrite');
        t.objectStore(DIR_STORE).put(value, kind);
        t.oncomplete = res;
        t.onerror = () => rej(t.error);
      });
    } catch (_) { /* private browsing — just skip the cache */ }
  }

  function admissionYear(row) {
    const e = String(row.enrollmentNo || '');
    let m = e.match(/^(\d{2})-(\d{2})STU/);
    if (m) return 2000 + Number(m[1]);
    m = e.match(/^\d{4}[A-Z]{2}(\d{2})/);
    if (m) {
      const y = Number(m[1]);
      if (y >= 10 && y <= 30) return 2000 + y;
    }
    return null;
  }

  function dirRowKey(row) {
    return String(row.sno || row.id || row.enrollmentNo || row.punch_id || Math.random());
  }

  async function bulkFetch(kind, key, page, attempt) {
    const n = attempt || 0;
    const { ok, data } = await api(
      `/api/bulk/${kind}?q=${encodeURIComponent(key)}&page=${page}`
    );
    if (ok && data.success) return data;
    const msg = String(data.message || '');
    if (/rate limit|too many requests/i.test(msg) && n < 8) {
      await new Promise((r) => setTimeout(r, 1800 * (n + 1)));
      return bulkFetch(kind, key, page, n + 1);
    }
    throw new Error(msg || 'Could not load records.');
  }

  function dirShowProgress(show) {
    const el = $('#dirProgress');
    if (el) el.hidden = !show;
  }

  function dirUpdateProgress(kind, detail) {
    const d = state.directory[kind];
    const keys = kind === 'staff' ? STAFF_KEYS : STUDENT_KEYS;
    const pct = Math.round((d.keyIndex / keys.length) * 100);
    const bar = $('#dirProgressBar');
    if (bar) bar.style.width = pct + '%';
    const text = $('#dirProgressText');
    if (text) {
      text.textContent = detail ||
        `Loading ${kind} · ${d.keyIndex}/${keys.length} sources · ${num(d.records.length)} records`;
    }
  }

  async function loadDirectory(kind) {
    const d = state.directory[kind];
    if (!d || d.loading || d.done) return;
    const keys = kind === 'staff' ? STAFF_KEYS : STUDENT_KEYS;
    d.loading = true;
    dirShowProgress(true);
    dirUpdateProgress(kind);
    $('#dirLoadBtn').disabled = true;

    const seen = new Set(d.records.map(dirRowKey));
    let failedKeys = 0;

    try {
      for (let ki = d.keyIndex; ki < keys.length; ki++) {
        if (!state.directory.running) break;
        const key = keys[ki];
        let first;
        try {
          first = await bulkFetch(kind, key, 1);
        } catch (err) {
          failedKeys++;
          d.keyIndex = ki + 1;
          continue;
        }
        const pages = Math.max(1, Math.min(200, first.totalPages || 1));
        const add = (rows) => {
          for (const row of rows || []) {
            const k = dirRowKey(row);
            if (!seen.has(k)) { seen.add(k); d.records.push(row); }
          }
        };
        add(first.results);

        // The upstream rate-limits bursts, so keep only four requests in
        // flight and pause briefly between batches.
        for (let start = 2; start <= pages; start += 4) {
          if (!state.directory.running) break;
          const batch = Array.from({ length: Math.min(4, pages - start + 1) }, (_, i) => start + i);
          const res = await Promise.all(batch.map((p) => bulkFetch(kind, key, p).catch(() => null)));
          for (const r of res) if (r) add(r.results);
          dirUpdateProgress(kind, `Loading ${kind} · source ${ki + 1}/${keys.length} (${key}) · ${num(d.records.length)} records`);
          if (state.directory.tab === kind) renderDirectory();
          await new Promise((r) => setTimeout(r, 220));
        }

        d.keyIndex = ki + 1;
        dirUpdateProgress(kind);
        if (ki % 3 === 0) {
          await dirCacheSet(kind, { records: d.records, loadedAt: Date.now(), keyIndex: d.keyIndex });
        }
        if (state.directory.tab === kind) renderDirectory();
        await new Promise((r) => setTimeout(r, 220));
      }

      if (!state.directory.running) {
        d.loading = false;
        return;
      }
      d.done = true;
      d.loading = false;
      await dirCacheSet(kind, { records: d.records, loadedAt: Date.now(), keyIndex: d.keyIndex, done: true });
      dirUpdateProgress(kind, `${kind === 'staff' ? 'Staff' : 'Student'} directory ready · ${num(d.records.length)} records${failedKeys ? ` · ${failedKeys} sources unavailable` : ''}`);
      setTimeout(() => dirShowProgress(false), 6000);
    } catch (err) {
      d.loading = false;
      toast(err.message || 'Could not load records', 'err');
    } finally {
      $('#dirLoadBtn').disabled = false;
      renderDirectory();
    }
  }

  async function initDirectory() {
    state.directory.running = true;
    for (const kind of ['students', 'staff']) {
      const cached = await dirCacheGet(kind);
      if (cached && Array.isArray(cached.records) && Date.now() - (cached.loadedAt || 0) < DIR_TTL) {
        state.directory[kind].records = cached.records;
        state.directory[kind].keyIndex = cached.keyIndex || 0;
        state.directory[kind].done = Boolean(cached.done);
      }
    }
    updateDirFilters();
    renderDirectory();
  }

  function updateDirFilters() {
    const kind = state.directory.tab;
    const rows = state.directory[kind].records;
    const fill = (sel, values, label) => {
      if (!sel) return;
      const current = sel.value;
      sel.innerHTML = `<option value="">${label}</option>` +
        [...new Set(values)].sort().map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
      sel.value = current;
    };
    if (kind === 'students') {
      fill($('#dirBranch'), rows.map((r) => r.branch).filter(Boolean), 'All branches');
      fill($('#dirYear'), rows.map((r) => admissionYear(r)).filter(Boolean).map(String), 'All years');
      fill($('#dirStatus'), rows.map((r) => r.studentStatus).filter(Boolean), 'All statuses');
      fill($('#dirCourse'), rows.map((r) => r.course).filter(Boolean), 'All courses');
    } else {
      fill($('#dirBranch'), rows.map((r) => r.role).filter(Boolean), 'All roles');
      fill($('#dirYear'), [], 'All years');
      fill($('#dirStatus'), [], 'All statuses');
      fill($('#dirCourse'), [], 'All courses');
    }
  }

  function dirFilteredRows() {
    const kind = state.directory.tab;
    const f = state.directory.filters;
    let rows = state.directory[kind].records;
    const eq = (sel, val) => { if (sel) rows = rows.filter((r) => String(val(r) || '') === sel); };
    if (kind === 'students') {
      eq(f.branch, (r) => r.branch);
      eq(f.year, (r) => admissionYear(r));
      eq(f.status, (r) => r.studentStatus);
      eq(f.course, (r) => r.course);
    } else {
      eq(f.branch, (r) => r.role);
    }
    const q = String(f.q || '').trim().toLowerCase();
    if (q) {
      rows = rows.filter((r) => [
        r.studentName, r.name, r.enrollmentNo, r.mobileNo, r.fatherName,
        r.email, r.punch_id, r.branch
      ].some((v) => String(v || '').toLowerCase().includes(q)));
    }
    return rows;
  }

  function renderDirectory() {
    const host = $('#dirResults');
    if (!host) return;
    if (!state.directory.lastFilterBuild || Date.now() - state.directory.lastFilterBuild > 2000) {
      state.directory.lastFilterBuild = Date.now();
      updateDirFilters();
    }
    const kind = state.directory.tab;
    const d = state.directory[kind];
    const rows = dirFilteredRows();
    const per = 100;
    const pages = Math.max(1, Math.ceil(rows.length / per));
    state.directory.page = Math.min(state.directory.page || 1, pages);
    const slice = rows.slice((state.directory.page - 1) * per, state.directory.page * per);

    const chips = $('#dirChips');
    if (chips) {
      chips.innerHTML = `<span class="badge badge-accent">${num(rows.length)} shown</span>` +
        `<span class="badge badge-muted">${num(d.records.length)} loaded</span>`;
    }
    const note = $('#dirNote');
    if (note) {
      if (!d.records.length) {
        note.innerHTML = `Press <strong>Load all records</strong> to pull the complete directory from the source. Records are cached in this browser for 12 hours.`;
      } else if (kind === 'staff') {
        note.innerHTML = `The source publishes only name, punch ID, role and record ID for staff — no staff photos or contact details exist in the API. All ${num(d.records.length)} retrieved staff records are listed below.`;
      } else {
        note.innerHTML = `${num(d.records.length)} of 58,750 student records retrieved. The remaining records cannot be reached because the source caps each query at 200 pages.`;
      }
    }
    const btn = $('#dirLoadBtn');
    if (btn) {
      btn.textContent = d.loading ? 'Loading…' : d.done ? 'Refresh records' : d.records.length ? 'Continue loading' : 'Load all records';
      btn.disabled = d.loading;
    }

    if (!slice.length) {
      host.innerHTML = `<div class="card"><div class="empty">
        <div class="empty-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></div>
        <div class="empty-title">${d.records.length ? 'No records match these filters' : 'Nothing loaded yet'}</div>
        <div class="empty-sub">${d.records.length ? 'Try clearing a filter.' : 'Press Load all records to start.'}</div>
      </div></div>`;
      return;
    }

    const body = kind === 'students'
      ? slice.map((r, i) => {
          const photo = r.studentPhoto || r.idCardPic || '';
          const img = photo
            ? `<img class="dir-thumb" src="${esc(photo)}" loading="lazy" onerror="this.style.display='none'" alt="" />`
            : `<div class="dir-thumb-empty">—</div>`;
          return `<tr data-idx="${(state.directory.page - 1) * per + i}">
            <td>${img}</td>
            <td class="dir-name">${esc(r.studentName || '—')}</td>
            <td class="mono">${esc(r.enrollmentNo || '—')}</td>
            <td>${esc(r.branch || '—')}</td>
            <td>${admissionYear(r) || '—'}</td>
            <td>${esc(r.studentStatus || '—')}</td>
            <td class="mono">${esc(r.mobileNo || '—')}</td>
          </tr>`;
        }).join('')
      : slice.map((r, i) => `<tr data-idx="${(state.directory.page - 1) * per + i}">
          <td><div class="dir-thumb-empty">${esc(initials(r.name))}</div></td>
          <td class="dir-name">${esc(r.name || '—')}</td>
          <td class="mono">${esc(r.punch_id || '—')}</td>
          <td>${esc(r.role || '—')}</td>
          <td class="mono">${esc(r.id || '—')}</td>
        </tr>`).join('');

    const head = kind === 'students'
      ? '<tr><th>Photo</th><th>Name</th><th>Enrollment</th><th>Branch</th><th>Year</th><th>Status</th><th>Mobile</th></tr>'
      : '<tr><th>Photo</th><th>Name</th><th>Punch ID</th><th>Role</th><th>Record ID</th></tr>';

    host.innerHTML = `
      <div class="dir-table-wrap">
        <table class="dir-table"><thead>${head}</thead><tbody>${body}</tbody></table>
      </div>
      <div class="dir-pager">
        <span>Showing ${num((state.directory.page - 1) * per + 1)}–${num(Math.min(state.directory.page * per, rows.length))} of ${num(rows.length)}</span>
        <div class="dir-pager-controls">
          <button class="btn btn-ghost btn-sm" id="dirPrev" ${state.directory.page <= 1 ? 'disabled' : ''}>Previous</button>
          <button class="btn btn-ghost btn-sm" id="dirNext" ${state.directory.page >= pages ? 'disabled' : ''}>Next</button>
        </div>
      </div>`;

    $$('#dirResults tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const row = rows[Number(tr.dataset.idx)];
        if (!row) return;
        if (kind === 'students') openStudent(row);
        else openStaff(row);
      });
    });
    const prev = $('#dirPrev'), next = $('#dirNext');
    if (prev) prev.addEventListener('click', () => { state.directory.page--; renderDirectory(); });
    if (next) next.addEventListener('click', () => { state.directory.page++; renderDirectory(); });
  }

  function dirCsvText(rows) {
    if (!rows.length) return '';
    const fields = [];
    const seen = new Set();
    for (const r of rows) {
      for (const k of Object.keys(r)) {
        if (!seen.has(k)) { seen.add(k); fields.push(k); }
      }
      if (fields.length > 60) break;
    }
    const cell = (v) => {
      if (v === null || v === undefined) return '';
      return '"' + String(v).replace(/"/g, '""') + '"';
    };
    return [fields.join(','), ...rows.map((r) => fields.map((f) => cell(r[f])).join(','))].join('\r\n');
  }

  function bindDirectoryEvents() {
    $$('.dir-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.directory.tab = btn.dataset.dir;
        state.directory.page = 1;
        $$('.dir-tab').forEach((b) => b.classList.toggle('active', b === btn));
        updateDirFilters();
        renderDirectory();
      });
    });

    const f = state.directory.filters;
    const bind = (sel, key) => {
      const el = $(sel);
      if (el) el.addEventListener('input', () => { f[key] = el.value; state.directory.page = 1; renderDirectory(); });
    };
    bind('#dirFilter', 'q');
    bind('#dirBranch', 'branch');
    bind('#dirYear', 'year');
    bind('#dirStatus', 'status');
    bind('#dirCourse', 'course');

    $('#dirLoadBtn').addEventListener('click', () => {
      const kind = state.directory.tab;
      const d = state.directory[kind];
      const keys = kind === 'staff' ? STAFF_KEYS : STUDENT_KEYS;
      if (d.done && d.keyIndex >= keys.length) {
        d.done = false;
        d.records = [];
        d.keyIndex = 0;
        state.directory.page = 1;
        dirCacheSet(kind, { records: [], loadedAt: 0, keyIndex: 0, done: false });
        updateDirFilters();
      }
      state.directory.running = true;
      loadDirectory(kind);
    });

    $('#dirCopyBtn').addEventListener('click', async () => {
      const rows = dirFilteredRows();
      if (!rows.length) return toast('Nothing to copy', 'err');
      const kind = state.directory.tab;
      const cols = kind === 'students'
        ? ['studentName', 'enrollmentNo', 'branch', 'mobileNo', 'studentPhoto']
        : ['name', 'punch_id', 'role', 'id'];
      const text = [cols.join('\t'), ...rows.map((r) => cols.map((c) => String(r[c] ?? '')).join('\t'))].join('\n');
      try {
        await navigator.clipboard.writeText(text);
        toast(`Copied ${num(rows.length)} rows — use Download CSV for every field`, 'ok');
      } catch (_) { toast('Could not copy', 'err'); }
    });

    $('#dirCsvBtn').addEventListener('click', () => {
      const rows = dirFilteredRows();
      if (!rows.length) return toast('Nothing to export', 'err');
      const blob = new Blob(['\ufeff' + dirCsvText(rows)], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tit-${state.directory.tab}-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(`Exported ${num(rows.length)} rows`, 'ok');
    });
  }

  /* ------------------------------ events ----------------------------- */

  function bindEvents() {
    $$('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    bindDirectoryEvents();
    initDirectory();

    const staffSearch = debounce(() => runStaffSearch(), 320);
    $('#staffInput').addEventListener('input', (e) => {
      state.staff.q = e.target.value;
      staffSearch();
    });

    const studentSearch = debounce(() => runStudentSearch(1), 380);
    $('#studentInput').addEventListener('input', (e) => {
      state.students.q = e.target.value;
      studentSearch();
    });

    const photoSearch = debounce(() => loadPhotos(1), 380);
    $('#photoInput').addEventListener('input', (e) => {
      state.photos.q = e.target.value;
      photoSearch();
    });

    $$('#photoFilters .chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        $$('#photoFilters .chip').forEach((c) => c.classList.toggle('active', c === chip));
        state.photos.gender = chip.dataset.gender;
        loadPhotos(1);
      });
    });

    $('#liveForm').addEventListener('submit', submitLive);
    $('#liveDob').addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/\D/g, '').slice(0, 8);
    });

    $('#drawerClose').addEventListener('click', closeDrawer);
    $('#drawerScrim').addEventListener('click', closeDrawer);
    $('#lightbox').addEventListener('click', () => $('#lightbox').classList.remove('open'));

    $('#logoutBtn').addEventListener('click', async () => {
      await api('/api/session/logout', { method: 'POST' });
      showGate();
      toast('Signed out');
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if ($('#lightbox').classList.contains('open')) $('#lightbox').classList.remove('open');
        else if (state.drawer.open) closeDrawer();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const map = { staff: '#staffInput', students: '#studentInput', photos: '#photoInput' };
        const sel = map[state.view];
        if (sel) $(sel).focus();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    boot();
  });
})();
