# TIT INFO PANEL

**Live:** https://tit-info-panel.vercel.app · **Admin:** https://tit-info-panel.vercel.app/admin

A recreation of the TIT Info Panel — staff directory, student records, fee dues,
receipts, ID cards, live/library profile and the photo archive — plus a full
**admin console** to run the whole thing.

Zero runtime dependencies: it runs on plain Node.js (18+) with no `npm install`.

---

## Quick start

```bash
cp .env.example .env    # then fill in UPSTREAM_KEY
node server.js
```

| What | Where |
| --- | --- |
| Panel | http://localhost:3000/ |
| Admin console | http://localhost:3000/admin — also one click from the **Open admin panel** button on the login gate and the **Admin** button in the panel topbar |
| Admin login | `admin` + the password from `ADMIN_PASSWORD`, or the one printed on first boot |
| Panel access key | `UPSTREAM_KEY` from your `.env` (until you set a custom key in the admin console) |

Change the admin password right after the first sign-in
(**Access & Security → Your admin password**).

### Environment variables

All secrets live in `.env` (git-ignored). `.env.example` documents the format.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `UPSTREAM_BASE_URL` | `https://tit-info-doom.vercel.app` | Data source base URL |
| `UPSTREAM_CLIENT_APP` | `tit-panel-v2` | Value of the `X-Client-App` header, mixed into the request signature |
| `UPSTREAM_KEY` | — | **Secret.** Key/password used to open a staff session with the upstream API |
| `ADMIN_PASSWORD` | generated | Seed password for the first `admin` account. If empty, a random one is printed once on first boot |
| `DATA_DIR` | `./data` | Where settings, admins, logs and caches are stored |

Real environment variables take precedence over `.env`, so the same build runs
unchanged on a host that injects config (Docker, Vercel, Railway, systemd).

> **Never commit `.env`, `data/` or `*.key`.** `data/settings.json` stores the
> upstream key and `data/admins.json` stores password hashes — both are in
> `.gitignore`.

---

## How the data works

Every record comes from the TIT upstream API. That API protects itself with two
things on each call:

1. a `staff_session` cookie issued by `POST /api/auth/login`, and
2. an HMAC-SHA256 signature over
   `METHOD:path:timestamp:nonce:sha256(body):clientApp`, keyed with the
   `clientKey` returned by the login.

`lib/titapi.js` keeps one authenticated session alive, signs each request, and
silently re-authenticates when the session expires. **The upstream key never
reaches the browser** — the browser only ever talks to this server.

```
browser ──▶ this server (session cookie + signing) ──▶ TIT upstream API
```

### Endpoints exposed by this server

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /api/config` | public | Branding, announcement, enabled modules |
| `GET /api/stats` | public | Dataset counters (cached 10 min) |
| `POST /api/session/login` | public | Validate the access key |
| `POST /api/session/logout` | public | Clear the panel session |
| `GET /api/session/me` | public | Is the panel session alive? |
| `GET /api/staff?q=` | panel | Staff directory search |
| `GET /api/students?q=&page=` | panel | Student directory search |
| `POST /api/students/detail` | panel | Dues / receipts / ID card / block status for one student |
| `POST /api/students/attendance` | panel | Live machine attendance (`studentId`, optional `duration=MM-YYYY`) |
| `POST /api/live-profile` | panel | Live record (library, fines, semester) |
| `GET /api/photos?page=&q=&gender=` | panel | Photo archive |
| `/api/admin/*` | admin | Console endpoints (CSRF-protected) |

Student detail parts are cached for 2 minutes and block status for 1 minute,
because the upstream fee endpoints take a couple of seconds each.

### All Records (bulk directory)

The **All Records** tab builds a complete local directory instead of searching
by name:

* `GET /api/bulk/students?q=&page=` and `GET /api/bulk/staff?q=&limit=` proxy
  one upstream page each and cache it for six hours.
* The browser walks 65 partition keys (enrollment prefixes such as `0111`,
  `25-26STU`, `R26`, plus miscellaneous formats) and de-duplicates by serial
  number. This retrieves **58,150 of 58,750 students (99%)** and most of the
  1,427 staff records. The upstream caps a query at 200 pages and rate-limits
  bursts, so a first load takes several minutes; progress is shown live and the
  result is cached in IndexedDB for 12 hours.
* Filters for branch, admission year (derived from the enrollment number),
  status and course run locally over the loaded records. **Copy all** copies a
  compact TSV; **Download CSV** exports every available field, including photo
  URLs and Aadhaar when that module is enabled.
* Clicking a row opens the same full-detail drawer used by search.
* Staff photos do not exist in the upstream API — staff rows show initials.
  Only `id`, `name`, `punch_id` and `role` are published for staff.

### Photos and attendance (student drawer)

The student drawer has two extra tabs:

* **Photos** — student, father and mother photos, the ID-card photo, and the
  student/father/mother Aadhaar card images when that module is enabled.
  These are the URLs returned in the upstream student record; clicking one
  opens it full-screen. Missing images are skipped, not fabricated.
* **Attendance** — overall percentage, present/absent/total days, semester
  start date, and a day-by-day calendar. Clicking a day shows in/out time and
  mobile/class counts. Both calls go straight to the original site's
  `/api/student/attendance/overview` and `/api/student/attendance/month`
  endpoints; results are cached for three minutes (two for a single month).
  Admin → Modules → **Attendance calendar** can disable this tab.

---

## Admin console

| Section | What you can do |
| --- | --- |
| **Overview** | Sign-ins, searches, record views, failed logins, dataset size, upstream health |
| **Site & Branding** | Panel name, tagline, logo, accent colour, footer, default theme, login note, announcement banner |
| **Access & Security** | Set a custom panel access key (or reset to the upstream default), session length, show/hide the **Admin** shortcut in the panel topbar, change your admin password |
| **Modules** | Turn the staff / students / photos / dues / receipts / ID card / live-profile modules on or off, and set result limits |
| **Data Source** | Upstream base URL, client app id, API key, connection test |
| **Administrators** | Add and remove admin accounts |
| **Activity Log** | Last 400 panel events, clearable |

Changes take effect immediately — the panel reads its config on every page load.

### Access key vs. upstream key

* **Upstream key** (`Data Source`) must match what the TIT API accepts.
* **Panel access key** (`Access & Security`) is what your visitors type. If you
  set a custom one, the server keeps using the upstream key behind the scenes,
  so you can change the visitor password without breaking the data feed.

---

## Project layout

```
server.js              HTTP server, routing, auth guards, proxy handlers
lib/titapi.js          Upstream client: login, HMAC signing, retries
lib/store.js           JSON storage (settings, admins, activity, cache), scrypt hashing
lib/auth.js            Signed cookie sessions + CSRF tokens
public/index.html      Panel shell
public/js/app.js       Panel client (views, drawer, gallery)
public/admin.html      Admin shell
public/js/admin.js     Admin client
public/css/app.css     Design system (light + dark)
public/css/admin.css   Admin layout
data/                  Created on first run — settings, admins, logs, cache, secret
```

---

## Deployment

### Vercel

The repo ships `vercel.json` plus `api/index.js`, which forwards every request
into the app's `http.Server` (no `listen()` when `VERCEL` is set).

```bash
vercel --prod
```

Set these in **Project → Settings → Environment Variables** (or `vercel env add`):

| Variable | Required | Notes |
| --- | --- | --- |
| `UPSTREAM_KEY` | yes | Without it the panel cannot fetch data |
| `SESSION_SECRET` | yes | 32+ chars. Without it each instance signs cookies differently and logins bounce |
| `ADMIN_PASSWORD` | recommended | Seed password for the first admin |

**Storage caveat.** Vercel's filesystem is read-only, so the app falls back to
`/tmp`, which is per-instance and wiped on cold starts. The panel, the data feed
and the admin login all work, because the admin account is re-seeded from
`ADMIN_PASSWORD` — but edits made in the admin console (branding, custom access
key, module toggles) do not survive. For durable settings, run on a host with a
persistent disk, or swap `lib/store.js` for a database-backed implementation.

### Any Node host

Any host that can run a long-lived Node process works: Render, Railway, Fly.io,
a VPS, or `node server.js` behind nginx.

```bash
PORT=8080 DATA_DIR=/var/lib/tit-info UPSTREAM_KEY=… node server.js
```

Set the same variables you have in `.env` through the host's environment
settings (that is safer than uploading the file). Mount `DATA_DIR` on a
persistent volume so settings and admin accounts survive restarts.

Set `ADMIN_PASSWORD` before the first boot if you want to choose the seed
password yourself; otherwise a random one is printed once, and you can change
it in the console.

---

## Security notes

Reviewed 2026-12-01 with an authenticated-bypass / traversal / CSRF / rate-limit
pass. What was fixed:

* **Rate-limit bypass via `X-Forwarded-For`.** The limiter keyed on the *first*
  hop of the header — a value the client controls — so rotating it allowed
  unlimited password guesses. Proxy headers are now ignored unless
  `TRUST_PROXY=1` (or the app runs on Vercel), and then the *last* hop is used.
* **Constant-time comparison** for the panel access key (`timingSafeEqual`).
* **Security headers**: CSP, `Permissions-Policy`, `X-Robots-Tag: noindex`,
  on top of the existing `X-Frame-Options: DENY`, `Referrer-Policy`,
  `nosniff`.
* **`GET /api/stats`** now requires a panel session; dataset sizes used to be
  readable without one.
* **Malformed or oversized bodies** return `400` / `413` instead of `500`.
* **Static path check** compares against `public/` + separator, so a sibling
  directory can never match the prefix.
* **Student records are projected server-side.** The upstream row also carries
  `studentAadhar`, `fatherAadhar`, `motherAadhar` and the matching document URLs
  for most students; the UI never renders them, so `/api/students` and
  `/api/live-profile` now forward only the ~28 fields the panel displays.

Verified and already sound: session cookies are HMAC-signed (`HttpOnly`,
`SameSite=Lax`, `Secure` on HTTPS) and a forged one is rejected; panel and admin
sessions are not interchangeable; admin mutations require the CSRF header;
`../` traversal is refused; no CORS header is emitted, so browsers block
cross-origin reads; the upstream key never reaches the browser and is masked in
the admin console.

Known limitations:

* Sessions and rate-limit counters live in process memory, so on serverless
  hosts they are per-instance (an attacker can spread guesses across instances).
* `POST /api/students/detail` needs only an enrollment number: anyone holding
  the panel key can enumerate dues, receipts and ID cards for any student.
  `/api/live-profile` additionally requires the date of birth.
* Student photos are public files on the college's own server, independent of
  this app.
* The upstream API itself returns Aadhaar numbers and Aadhaar document URLs to
  anyone holding `UPSTREAM_KEY`. The panel forwards those fields only when
  **Admin → Modules → Aadhaar details** is enabled, and masks the numbers until
  the eye icon is tapped. A key holder can still read them straight from the
  upstream API — that has to be fixed upstream, not here.
* The upstream staff endpoint publishes only `id`, `name`, `punch_id` and
  `role`. There is no staff-detail endpoint, so **View details** shows all
  fields that actually exist; department, designation and contact details are
  not available from the data source.
* `mustChangePassword` is a prompt, not an enforcement.

### Rotating the panel key

`xoxosb10!` is the upstream key and is widely known — change it. On a host with
a persistent disk, use **Access & Security → Panel access key**. On Vercel that
change is lost on the next cold start, so set `PANEL_ACCESS_KEY` in the
environment instead; it is re-applied on every boot.

---

## Notes

* Passwords are stored as scrypt hashes; the cookie signing secret comes from
  `SESSION_SECRET`, or is generated once in `data/secret.key` when unset.
* Admin mutations require an `X-CSRF-Token` header matching the session.
* Login attempts are rate limited (10 per 10 minutes per IP for the panel,
  8 per 10 minutes for the admin console).
* Only the last 400 activity entries are kept.
