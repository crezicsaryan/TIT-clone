/* ============================================================
   TIT INFO PANEL — admin console
   ============================================================ */

(function () {
  'use strict';

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const state = {
    csrf: null,
    admin: null,
    settings: null,
    panel: 'overview',
    stats: null,
    activity: [],
    admins: []
  };

  /* ------------------------------ utils ------------------------------ */

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n.toLocaleString('en-IN') : '—';
  }

  function toast(message, kind) {
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = message;
    $('#toastWrap').appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .2s, transform .2s';
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      setTimeout(() => el.remove(), 220);
    }, 2800);
  }

  async function api(path, options) {
    const opts = { credentials: 'same-origin', ...(options || {}) };
    opts.headers = {
      'Content-Type': 'application/json',
      ...(state.csrf ? { 'X-CSRF-Token': state.csrf } : {}),
      ...(options && options.headers ? options.headers : {})
    };
    const res = await fetch(path, opts);
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    if (res.status === 401) {
      showGate();
      throw new Error('Session expired');
    }
    return { ok: res.ok, status: res.status, data: data || {} };
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('tit:theme', theme);
    } catch (_) {}
  }

  /* ------------------------------ gate ------------------------------- */

  function showGate() {
    $('#adminApp').classList.add('hidden');
    $('#adminGate').classList.remove('hidden');
    $('#adminPass').value = '';
  }

  function hideGate() {
    $('#adminGate').classList.add('hidden');
    $('#adminApp').classList.remove('hidden');
  }

  async function login(e) {
    e.preventDefault();
    const username = $('#adminUser').value.trim();
    const password = $('#adminPass').value;
    const err = $('#adminLoginError');
    const btn = $('#adminLoginBtn');

    if (!username || !password) {
      err.textContent = 'Enter both username and password.';
      err.classList.remove('hidden');
      return;
    }

    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Signing in…';
    err.classList.add('hidden');

    try {
      const { ok, data } = await api('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ username, password })
      });
      if (ok && data.success) {
        state.csrf = data.csrf;
        state.admin = data.admin;
        hideGate();
        await startConsole();
      } else {
        err.textContent = data.message || 'Invalid credentials.';
        err.classList.remove('hidden');
      }
    } catch (_) {
      err.textContent = 'Network error.';
      err.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  }

  /* ------------------------------ boot ------------------------------- */

  async function boot() {
    $('#adminLoginForm').addEventListener('submit', login);
    $('#adminLogout').addEventListener('click', logout);
    $('#adminThemeBtn').addEventListener('click', () => {
      applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
    });
    $$('.side-link[data-panel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.panel = btn.dataset.panel;
        $$('.side-link[data-panel]').forEach((b) => b.classList.toggle('active', b === btn));
        renderPanel();
      });
    });

    try {
      const { data } = await api('/api/admin/me');
      if (data && data.authenticated) {
        state.csrf = data.csrf;
        state.admin = data.admin;
        hideGate();
        await startConsole();
      } else {
        showGate();
      }
    } catch (_) {
      showGate();
    }
  }

  async function startConsole() {
    if (!state.settings) await loadSettings();
    renderMustChange();
    await renderPanel();
  }

  function logout() {
    api('/api/admin/logout', { method: 'POST' }).finally(() => {
      state.csrf = null;
      state.admin = null;
      showGate();
      toast('Signed out');
    });
  }

  async function loadSettings() {
    const { ok, data } = await api('/api/admin/settings');
    if (ok && data.success) {
      state.settings = data.settings;
      if (data.settings.site?.name) {
        $('#sideName').textContent = data.settings.site.name;
        if (data.settings.site.logoUrl) $('#sideLogo').src = data.settings.site.logoUrl;
      }
    }
  }

  function renderMustChange() {
    const slot = $('#mustChangeBanner');
    if (state.admin?.mustChangePassword) {
      slot.innerHTML = `
        <div class="announce warn" style="margin-bottom:18px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.1"/></svg>
          <span>You are using the default password. Please change it now under <strong>Access &amp; Security</strong>.</span>
        </div>`;
    } else {
      slot.innerHTML = '';
    }
  }

  /* ---------------------------- panels ------------------------------- */

  async function renderPanel() {
    const c = $('#panelContent');
    switch (state.panel) {
      case 'overview':
        await renderOverview(c);
        break;
      case 'site':
        renderSite(c);
        break;
      case 'access':
        renderAccess(c);
        break;
      case 'modules':
        renderModules(c);
        break;
      case 'upstream':
        renderUpstream(c);
        break;
      case 'admins':
        await renderAdmins(c);
        break;
      case 'activity':
        await renderActivity(c);
        break;
      default:
        c.innerHTML = '';
    }
  }

  function head(title, sub, actions) {
    return `
      <div class="admin-head">
        <div>
          <h1 class="admin-title">${esc(title)}</h1>
          <p class="admin-sub">${esc(sub)}</p>
        </div>
        <div class="row gap-8">${actions || ''}</div>
      </div>`;
  }

  /* ---------------------------- overview ----------------------------- */

  async function renderOverview(c) {
    c.innerHTML = head('Overview', 'Live health of your panel and the upstream data source.') +
      `<div id="overviewBody"><div style="display:grid;place-items:center;padding:60px 0"><div class="spinner lg"></div></div></div>`;

    const { ok, data } = await api('/api/admin/stats');
    if (!ok || !data.success) {
      $('#overviewBody').innerHTML = `<div class="card card-pad">Could not load stats.</div>`;
      return;
    }
    state.stats = data;

    const counts = data.counts || {};
    const dataset = data.dataset || {};
    const upstream = data.upstream || {};

    $('#overviewBody').innerHTML = `
      <div class="stats-grid" style="margin-bottom:18px">
        <div class="stat">
          <div class="stat-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="m10 17 5-5-5-5"/><path d="M15 12H3"/></svg></div>
          <div class="stat-value">${num(counts.panelLogins)}</div>
          <div class="stat-label">Panel sign-ins</div>
        </div>
        <div class="stat">
          <div class="stat-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></div>
          <div class="stat-value">${num(counts.searches)}</div>
          <div class="stat-label">Searches run</div>
        </div>
        <div class="stat">
          <div class="stat-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M22 10 12 5 2 10l10 5 10-5Z"/><path d="M6 12v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/></svg></div>
          <div class="stat-value">${num(counts.studentViews)}</div>
          <div class="stat-label">Student records opened</div>
        </div>
        <div class="stat">
          <div class="stat-icon" style="background:var(--danger-soft);color:var(--danger)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.1"/></svg></div>
          <div class="stat-value">${num(counts.failedLogins)}</div>
          <div class="stat-label">Failed sign-ins</div>
        </div>
      </div>

      <div class="form-grid">
        <div class="card card-pad">
          <div class="eyebrow">Dataset</div>
          <div class="kv"><span class="k">Student records</span><span class="v">${num(dataset.students)}</span></div>
          <div class="kv"><span class="k">Photo archive</span><span class="v">${num(dataset.photos)}</span></div>
          <div class="kv"><span class="k">Male / Female photos</span><span class="v">${num(dataset.male)} / ${num(dataset.female)}</span></div>
          <div class="kv"><span class="k">Administrators</span><span class="v">${num(data.admins)}</span></div>
        </div>

        <div class="card card-pad">
          <div class="eyebrow">Data source</div>
          <div class="kv"><span class="k">Endpoint</span><span class="v" style="font-size:11.5px">${esc(upstream.baseUrl || '—')}</span></div>
          <div class="kv"><span class="k">Session</span><span class="v">${upstream.sessionAlive ? 'Active' : 'Idle'}</span></div>
          <div class="kv"><span class="k">Sign-ins (24h)</span><span class="v">${num(counts.logins24h)}</span></div>
          <button class="btn btn-soft btn-sm" id="testBtn" style="margin-top:14px;width:100%">Test connection</button>
        </div>
      </div>

      <div class="card" style="margin-top:18px">
        <div class="card-pad" style="padding-bottom:6px">
          <div class="eyebrow">Recent activity</div>
        </div>
        <div class="log-list" id="recentLog"></div>
      </div>`;

    $('#testBtn').addEventListener('click', testUpstream);

    const act = await api('/api/admin/activity?limit=8');
    const list = act.data.activity || [];
    $('#recentLog').innerHTML = list.length
      ? list.map(logRow).join('')
      : `<div class="log-item"><span class="log-detail">No activity yet.</span></div>`;
  }

  function logRow(item) {
    const when = new Date(item.at);
    const time = when.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });
    const label = String(item.type || '').replace(/-/g, ' ');
    return `<div class="log-item">
      <span class="log-time">${esc(time)}</span>
      <span class="log-type">${esc(label)}</span>
      <span class="log-detail">${esc(item.detail || item.ip || '')}</span>
    </div>`;
  }

  async function testUpstream() {
    const btn = $('#testBtn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Testing…';
    }
    const { data } = await api('/api/admin/test-upstream', { method: 'POST' });
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Test connection';
    }
    toast(data.message || (data.success ? 'Connection healthy' : 'Connection failed'), data.success ? 'ok' : 'err');
  }

  /* ------------------------------ site ------------------------------- */

  function renderSite(c) {
    const s = state.settings.site;
    const a = state.settings.announcement;
    const access = state.settings.access;

    c.innerHTML = head('Site & Branding', 'Control what visitors see before and after they sign in.') + `
      <form id="siteForm">
        <div class="card card-pad panel-section">
          <div class="eyebrow" style="margin-bottom:14px">Identity</div>
          <div class="form-grid">
            <div class="form-row">
              <label class="field-label">Panel name</label>
              <input class="input" name="name" value="${esc(s.name)}" />
            </div>
            <div class="form-row">
              <label class="field-label">Tagline</label>
              <input class="input" name="tagline" value="${esc(s.tagline)}" />
            </div>
            <div class="form-row">
              <label class="field-label">Logo URL</label>
              <input class="input" name="logoUrl" value="${esc(s.logoUrl)}" placeholder="/logo.jpg" />
            </div>
            <div class="form-row">
              <label class="field-label">Accent colour</label>
              <input class="input" name="accent" value="${esc(s.accent)}" placeholder="#3b82f6" />
            </div>
            <div class="form-row">
              <label class="field-label">Footer credit</label>
              <input class="input" name="footer" value="${esc(s.footer)}" />
            </div>
            <div class="form-row">
              <label class="field-label">Default theme</label>
              <select class="select" name="defaultTheme">
                <option value="dark" ${s.defaultTheme === 'dark' ? 'selected' : ''}>Dark</option>
                <option value="light" ${s.defaultTheme === 'light' ? 'selected' : ''}>Light</option>
              </select>
            </div>
            <div class="form-row full">
              <label class="field-label">Description</label>
              <textarea class="input" name="description">${esc(s.description)}</textarea>
            </div>
            <div class="form-row full">
              <label class="field-label">Login screen note</label>
              <input class="input" name="loginNote" value="${esc(access.loginNote)}" />
            </div>
          </div>
        </div>

        <div class="card card-pad panel-section">
          <div class="eyebrow" style="margin-bottom:14px">Announcement banner</div>
          <div class="switch-row" style="margin-bottom:14px">
            <div>
              <div class="name">Show banner on the panel</div>
              <div class="desc">A slim notice appears above the content for every signed-in user.</div>
            </div>
            <button type="button" class="switch ${a.enabled ? 'on' : ''}" id="annSwitch" aria-label="Toggle announcement"></button>
          </div>
          <div class="form-grid">
            <div class="form-row full">
              <label class="field-label">Message</label>
              <input class="input" name="annText" value="${esc(a.text)}" placeholder="e.g. Semester results are now live." />
            </div>
            <div class="form-row">
              <label class="field-label">Tone</label>
              <select class="select" name="annTone">
                <option value="info" ${a.tone === 'info' ? 'selected' : ''}>Info (blue)</option>
                <option value="warn" ${a.tone === 'warn' ? 'selected' : ''}>Warning (amber)</option>
                <option value="danger" ${a.tone === 'danger' ? 'selected' : ''}>Alert (red)</option>
              </select>
            </div>
          </div>
        </div>

        <div class="row gap-8">
          <button class="btn" type="submit" id="siteSaveBtn">Save changes</button>
          <button class="btn btn-ghost" type="button" id="siteReloadBtn">Discard</button>
        </div>
      </form>`;

    let annEnabled = Boolean(a.enabled);
    const sw = $('#annSwitch');
    sw.addEventListener('click', () => {
      annEnabled = !annEnabled;
      sw.classList.toggle('on', annEnabled);
    });

    $('#siteReloadBtn').addEventListener('click', () => renderPanel());

    $('#siteForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const btn = $('#siteSaveBtn');
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Saving…';

      const payload = {
        settings: {
          site: {
            name: f.name.value.trim(),
            tagline: f.tagline.value.trim(),
            logoUrl: f.logoUrl.value.trim(),
            accent: f.accent.value.trim(),
            footer: f.footer.value.trim(),
            defaultTheme: f.defaultTheme.value,
            description: f.description.value.trim()
          },
          announcement: {
            enabled: annEnabled,
            text: f.annText.value.trim(),
            tone: f.annTone.value
          },
          access: { loginNote: f.loginNote.value.trim() }
        }
      };

      const { ok, data } = await api('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      btn.disabled = false;
      btn.textContent = 'Save changes';

      if (ok && data.success) {
        toast('Site settings saved', 'ok');
        await loadSettings();
        renderPanel();
      } else {
        toast(data.message || 'Save failed', 'err');
      }
    });
  }

  /* ----------------------------- access ------------------------------ */

  function renderAccess(c) {
    const access = state.settings.access;

    c.innerHTML = head('Access & Security', 'Control who can open the panel and how sessions behave.') + `
      <div class="form-grid">
        <div class="card card-pad">
          <div class="eyebrow" style="margin-bottom:6px">Panel access key</div>
          <p class="text-sm text-muted" style="margin-bottom:14px">
            ${
              access.customKey
                ? 'A custom access key is active. Visitors must type this key to open the panel.'
                : 'The panel currently uses the data source key. Set a custom key to change what visitors type.'
            }
          </p>
          <form id="keyForm">
            <div class="form-row">
              <label class="field-label">New access key</label>
              <input class="input" id="newKey" placeholder="At least 6 characters" autocomplete="new-password" />
            </div>
            <div class="form-row" style="margin-top:12px">
              <label class="field-label">Confirm key</label>
              <input class="input" id="newKey2" placeholder="Repeat the key" autocomplete="new-password" />
            </div>
            <div class="row gap-8" style="margin-top:14px">
              <button class="btn btn-sm" type="submit">Update key</button>
              ${
                access.customKey
                  ? `<button class="btn btn-ghost btn-sm" type="button" id="resetKey">Reset to default</button>`
                  : ''
              }
            </div>
          </form>
        </div>

        <div class="card card-pad">
          <div class="eyebrow" style="margin-bottom:6px">Session</div>
          <form id="sessionForm">
            <div class="form-row">
              <label class="field-label">Panel session length (minutes)</label>
              <input class="input" id="sessionMinutes" type="number" min="5" max="720" value="${esc(access.sessionMinutes)}" />
            </div>
            <button class="btn btn-sm" type="submit" style="margin-top:14px">Save session</button>
          </form>
          <p class="text-xs text-faint" style="margin-top:12px">
            Visitors are signed out automatically after this period of inactivity.
          </p>

          <div class="switch-row" style="margin-top:16px;padding-top:16px;border-top:1px solid var(--border)">
            <div>
              <div class="name">Show "Admin" button in the panel</div>
              <div class="desc">Adds a shortcut to this console in the panel topbar. Turn it off to keep the console unlisted.</div>
            </div>
            <button type="button" class="switch ${access.showAdminLink !== false ? 'on' : ''}" id="adminLinkSwitch" aria-label="Toggle admin shortcut"></button>
          </div>
        </div>
      </div>

      <div class="card card-pad" style="margin-top:18px;max-width:640px">
        <div class="eyebrow" style="margin-bottom:6px">Your admin password</div>
        <p class="text-sm text-muted" style="margin-bottom:14px">
          Signed in as <strong>${esc(state.admin?.username || 'admin')}</strong>.
        </p>
        <form id="passForm">
          <div class="form-grid">
            <div class="form-row">
              <label class="field-label">Current password</label>
              <input class="input" id="curPass" type="password" autocomplete="current-password" />
            </div>
            <div class="form-row">
              <label class="field-label">New password</label>
              <input class="input" id="newPass" type="password" autocomplete="new-password" placeholder="At least 8 characters" />
            </div>
            <div class="form-row">
              <label class="field-label">Confirm new password</label>
              <input class="input" id="newPass2" type="password" autocomplete="new-password" />
            </div>
          </div>
          <button class="btn btn-sm" type="submit" style="margin-top:14px">Change password</button>
        </form>
      </div>`;

    $('#keyForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const k1 = $('#newKey').value;
      const k2 = $('#newKey2').value;
      if (k1.length < 6) return toast('Key must be at least 6 characters', 'err');
      if (k1 !== k2) return toast('Keys do not match', 'err');
      const { ok, data } = await api('/api/admin/access-key', {
        method: 'POST',
        body: JSON.stringify({ key: k1 })
      });
      toast(data.message || (ok ? 'Updated' : 'Failed'), ok ? 'ok' : 'err');
      if (ok) {
        await loadSettings();
        renderPanel();
      }
    });

    const resetBtn = $('#resetKey');
    if (resetBtn) {
      resetBtn.addEventListener('click', async () => {
        const { ok, data } = await api('/api/admin/access-key', {
          method: 'POST',
          body: JSON.stringify({ reset: true })
        });
        toast(data.message || 'Reset', ok ? 'ok' : 'err');
        if (ok) {
          await loadSettings();
          renderPanel();
        }
      });
    }

    const adminLinkSwitch = $('#adminLinkSwitch');
    if (adminLinkSwitch) {
      adminLinkSwitch.addEventListener('click', async () => {
        const next = !adminLinkSwitch.classList.contains('on');
        adminLinkSwitch.classList.toggle('on', next);
        const { ok, data } = await api('/api/admin/settings', {
          method: 'PUT',
          body: JSON.stringify({ settings: { access: { showAdminLink: next } } })
        });
        if (!ok) {
          adminLinkSwitch.classList.toggle('on', !next);
          return toast(data.message || 'Failed', 'err');
        }
        await loadSettings();
        toast(next ? 'Admin shortcut is now visible' : 'Admin shortcut hidden', 'ok');
      });
    }

    $('#sessionForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const minutes = Number($('#sessionMinutes').value);
      const { ok, data } = await api('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({ settings: { access: { sessionMinutes: minutes } } })
      });
      toast(ok ? 'Session length saved' : data.message || 'Failed', ok ? 'ok' : 'err');
      if (ok) await loadSettings();
    });

    $('#passForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const current = $('#curPass').value;
      const next = $('#newPass').value;
      const next2 = $('#newPass2').value;
      if (next.length < 8) return toast('New password must be 8+ characters', 'err');
      if (next !== next2) return toast('New passwords do not match', 'err');
      const { ok, data } = await api('/api/admin/password', {
        method: 'POST',
        body: JSON.stringify({ current, next })
      });
      if (ok && data.success) {
        toast('Password changed', 'ok');
        state.admin.mustChangePassword = false;
        renderMustChange();
        $('#passForm').reset();
      } else {
        toast(data.message || 'Failed', 'err');
      }
    });
  }

  /* ----------------------------- modules ----------------------------- */

  const MODULES = [
    ['staff', 'Staff directory', 'Name + punch ID search for faculty and staff.'],
    ['students', 'Student directory', 'Full student records with pagination.'],
    ['photos', 'Photo gallery', 'Identity photo archive browser.'],
    ['dues', 'Fee dues', 'Outstanding fee breakdown per student.'],
    ['receipts', 'Fee receipts', 'Payment history per student.'],
    ['idCard', 'ID card record', 'Card details and photo.'],
    ['attendance', 'Attendance calendar', 'Machine attendance percentage and day-wise calendar.'],
    ['liveProfile', 'Live profile & library', 'Realtime record with library issues and fines.']
  ];

  function renderModules(c) {
    const f = state.settings.features;
    const limits = state.settings.limits;

    c.innerHTML = head('Modules', 'Turn parts of the panel on or off for all visitors.') + `
      <div class="card card-pad panel-section">
        <div class="eyebrow" style="margin-bottom:14px">Enabled modules</div>
        <div class="stack gap-10" id="modList">
          ${MODULES.map(
            ([key, name, desc]) => `
            <div class="switch-row">
              <div>
                <div class="name">${esc(name)}</div>
                <div class="desc">${esc(desc)}</div>
              </div>
              <button type="button" class="switch ${f[key] !== false ? 'on' : ''}" data-mod="${key}" aria-label="Toggle ${esc(name)}"></button>
            </div>`
          ).join('')}
        </div>
        <button class="btn btn-sm" id="modSave" style="margin-top:16px">Save modules</button>
      </div>

      <div class="card card-pad panel-section">
        <div class="eyebrow" style="margin-bottom:14px;color:var(--warn)">Sensitive data</div>
        <div class="switch-row">
          <div>
            <div class="name">Show Aadhaar numbers to panel users</div>
            <div class="desc">
              Adds student, father and mother Aadhaar (masked, with a reveal button) plus document links to the
              student drawer. Anyone holding the panel key can read them — leave this off unless staff need it.
            </div>
          </div>
          <button type="button" class="switch ${f.showAadhaar !== false ? 'on' : ''}" id="aadharSwitch" aria-label="Toggle Aadhaar"></button>
        </div>
      </div>

      <div class="card card-pad" style="max-width:640px">
        <div class="eyebrow" style="margin-bottom:14px">Result limits</div>
        <div class="form-grid">
          <div class="form-row">
            <label class="field-label">Staff results per search</label>
            <input class="input" id="limStaff" type="number" min="1" max="100" value="${esc(limits.staffSearchLimit)}" />
          </div>
          <div class="form-row">
            <label class="field-label">Students per page</label>
            <input class="input" id="limStudents" type="number" min="1" max="100" value="${esc(limits.studentPageSize)}" />
          </div>
          <div class="form-row">
            <label class="field-label">Photos per page</label>
            <input class="input" id="limPhotos" type="number" min="1" max="100" value="${esc(limits.photoPageSize)}" />
          </div>
        </div>
        <button class="btn btn-sm" id="limSave" style="margin-top:16px">Save limits</button>
      </div>`;

    const flags = Object.fromEntries(MODULES.map(([k]) => [k, f[k] !== false]));
    flags.showAadhaar = f.showAadhaar !== false;

    $('#aadharSwitch').addEventListener('click', async () => {
      const next = !$('#aadharSwitch').classList.contains('on');
      $('#aadharSwitch').classList.toggle('on', next);
      const { ok, data } = await api('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({ settings: { features: { showAadhaar: next } } })
      });
      if (!ok) {
        $('#aadharSwitch').classList.toggle('on', !next);
        return toast(data.message || 'Failed', 'err');
      }
      await loadSettings();
      toast(next ? 'Aadhaar is now shown in the student drawer' : 'Aadhaar hidden', 'ok');
    });

    $$('#modList .switch').forEach((sw) => {
      sw.addEventListener('click', () => {
        const key = sw.dataset.mod;
        flags[key] = !flags[key];
        sw.classList.toggle('on', flags[key]);
      });
    });

    $('#modSave').addEventListener('click', async () => {
      const { ok, data } = await api('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({ settings: { features: flags } })
      });
      toast(ok ? 'Modules updated' : data.message || 'Failed', ok ? 'ok' : 'err');
      if (ok) await loadSettings();
    });

    $('#limSave').addEventListener('click', async () => {
      const payload = {
        limits: {
          staffSearchLimit: Number($('#limStaff').value) || 30,
          studentPageSize: Number($('#limStudents').value) || 20,
          photoPageSize: Number($('#limPhotos').value) || 24
        }
      };
      const { ok, data } = await api('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({ settings: payload })
      });
      toast(ok ? 'Limits saved' : data.message || 'Failed', ok ? 'ok' : 'err');
      if (ok) await loadSettings();
    });
  }

  /* ---------------------------- upstream ----------------------------- */

  function renderUpstream(c) {
    const u = state.settings.upstream;

    c.innerHTML = head('Data Source', 'The upstream API this panel reads from.') + `
      <div class="card card-pad" style="max-width:680px">
        <div class="eyebrow" style="margin-bottom:14px">Connection</div>
        <div class="form-grid">
          <div class="form-row full">
            <label class="field-label">Base URL</label>
            <input class="input" id="upBase" value="${esc(u.baseUrl)}" placeholder="https://tit-info.vercel.app" />
          </div>
          <div class="form-row">
            <label class="field-label">Client app identifier</label>
            <input class="input" id="upApp" value="${esc(u.clientApp)}" />
          </div>
          <div class="form-row">
            <label class="field-label">API access key</label>
            <input class="input" id="upKey" placeholder="${esc(u.keyMasked)}" autocomplete="off" />
          </div>
        </div>
        <p class="text-xs text-faint" style="margin-top:10px">
          Leave the key blank to keep the current one. The key is stored server-side and never sent to browsers.
        </p>
        <div class="row gap-8" style="margin-top:16px">
          <button class="btn btn-sm" id="upSave">Save &amp; reconnect</button>
          <button class="btn btn-ghost btn-sm" id="upTest">Test connection</button>
        </div>
        <div id="upResult" style="margin-top:14px"></div>
      </div>

      <div class="card card-pad" style="max-width:680px;margin-top:18px">
        <div class="eyebrow" style="margin-bottom:10px">How it works</div>
        <p class="text-sm text-muted" style="line-height:1.7">
          Your server signs every upstream request with an HMAC-SHA256 signature derived from the
          session key, then proxies the result to the browser. This keeps the API key out of the
          client entirely, so visitors can use the panel without ever seeing it.
        </p>
      </div>`;

    $('#upSave').addEventListener('click', async () => {
      const payload = {
        upstream: {
          baseUrl: $('#upBase').value.trim(),
          clientApp: $('#upApp').value.trim()
        }
      };
      const key = $('#upKey').value.trim();
      if (key) payload.upstream.key = key;

      const { ok, data } = await api('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({ settings: payload })
      });
      toast(ok ? 'Data source updated' : data.message || 'Failed', ok ? 'ok' : 'err');
      if (ok) {
        await loadSettings();
        renderPanel();
      }
    });

    $('#upTest').addEventListener('click', async () => {
      const out = $('#upResult');
      out.innerHTML = '<span class="text-sm text-muted">Testing…</span>';
      const { data } = await api('/api/admin/test-upstream', { method: 'POST' });
      out.innerHTML = `
        <div class="announce ${data.success ? '' : 'danger'}" style="margin:0">
          <span>${esc(data.message)}${data.totalMs ? ` · ${data.totalMs} ms` : ''}</span>
        </div>`;
    });
  }

  /* ----------------------------- admins ------------------------------ */

  async function renderAdmins(c) {
    c.innerHTML = head('Administrators', 'People who can sign in to this console.') +
      `<div id="adminsBody"><div style="display:grid;place-items:center;padding:50px 0"><div class="spinner lg"></div></div></div>`;

    const { data } = await api('/api/admin/admins');
    const admins = data.admins || [];
    state.admins = admins;

    $('#adminsBody').innerHTML = `
      <div class="card" style="margin-bottom:18px">
        <div class="table-wrap" style="border:none">
          <table class="data">
            <thead><tr><th>User</th><th>Created</th><th>Last sign-in</th><th></th></tr></thead>
            <tbody>
              ${admins
                .map(
                  (a) => `<tr style="cursor:default">
                    <td>
                      <div style="font-weight:600">${esc(a.name || a.username)}</div>
                      <div class="text-xs text-faint mono">@${esc(a.username)}</div>
                    </td>
                    <td class="mono text-xs">${a.createdAt ? new Date(a.createdAt).toLocaleDateString('en-IN') : '—'}</td>
                    <td class="mono text-xs">${a.lastLoginAt ? new Date(a.lastLoginAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Never'}</td>
                    <td style="text-align:right">
                      ${
                        a.id === state.admin?.id
                          ? '<span class="badge badge-accent">You</span>'
                          : `<button class="btn btn-danger btn-xs" data-del="${esc(a.id)}">Remove</button>`
                      }
                    </td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card card-pad" style="max-width:620px">
        <div class="eyebrow" style="margin-bottom:14px">Add administrator</div>
        <form id="addAdminForm">
          <div class="form-grid">
            <div class="form-row">
              <label class="field-label">Username</label>
              <input class="input" id="auName" placeholder="e.g. office" autocomplete="off" />
            </div>
            <div class="form-row">
              <label class="field-label">Display name</label>
              <input class="input" id="auDisplay" placeholder="e.g. Office Staff" autocomplete="off" />
            </div>
            <div class="form-row">
              <label class="field-label">Password</label>
              <input class="input" id="auPass" type="password" placeholder="At least 8 characters" autocomplete="new-password" />
            </div>
          </div>
          <button class="btn btn-sm" type="submit" style="margin-top:14px">Create administrator</button>
        </form>
      </div>`;

    $$('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Remove this administrator?')) return;
        const { ok, data: res } = await api('/api/admin/admins/' + btn.dataset.del, { method: 'DELETE' });
        toast(res.message || (ok ? 'Removed' : 'Failed'), ok ? 'ok' : 'err');
        if (ok) renderPanel();
      });
    });

    $('#addAdminForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const { ok, data: res } = await api('/api/admin/admins', {
        method: 'POST',
        body: JSON.stringify({
          username: $('#auName').value.trim(),
          name: $('#auDisplay').value.trim(),
          password: $('#auPass').value
        })
      });
      toast(res.message || (ok ? 'Created' : 'Failed'), ok ? 'ok' : 'err');
      if (ok) renderPanel();
    });
  }

  /* ---------------------------- activity ----------------------------- */

  async function renderActivity(c) {
    c.innerHTML = head(
      'Activity Log',
      'Recent panel sign-ins, searches and record views.',
      `<button class="btn btn-ghost btn-sm" id="clearLog">Clear log</button>`
    ) + `<div class="card"><div class="log-list" id="logBody">
      <div style="display:grid;place-items:center;padding:50px 0"><div class="spinner lg"></div></div>
    </div></div>`;

    const { data } = await api('/api/admin/activity?limit=200');
    const list = data.activity || [];
    state.activity = list;

    $('#logBody').innerHTML = list.length
      ? list.map(logRow).join('')
      : `<div class="log-item"><span class="log-detail">No activity recorded yet.</span></div>`;

    $('#clearLog').addEventListener('click', async () => {
      if (!confirm('Clear the entire activity log?')) return;
      const { ok } = await api('/api/admin/activity', { method: 'DELETE' });
      toast(ok ? 'Log cleared' : 'Failed', ok ? 'ok' : 'err');
      if (ok) renderPanel();
    });
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
