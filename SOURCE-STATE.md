# SOURCE-STATE

Snapshot of the working copy this team should start from. Taken on **2026-12-10 (00:05, Cairo)** from
`/tmp/souq`, after merging both wave-zero patches.

## Version and git state
- Package: `souq-mostamal` **1.0.10** (`package.json`).
- **Schema version: 12** (`server/migrations.js`, `LATEST_VERSION`). `server/db.js` no longer runs a
  single `ALTER TABLE`; every column change is a numbered migration.
- Last commit in this copy: **`0241745` — "wip: p1 + mobile api"**.
- The copy is **not clean**: 29 tracked files are modified and 40 paths are untracked (everything built
  today, including both patches, lives in the working tree, not in a commit). Lists at the bottom.
- The Expo app now lives **inside this repo at `mobile/rn/`** (its own project, its own lockfile). The
  old external folder `/tmp/souq-app` is no longer the source of truth.

## Wave one (started)
### Browse screen — `mobile/rn/app/(tabs)/browse.tsx`
- The filter screen: category chips, governorate chips and the four sort buttons, all filled from
  `GET /api/meta` (no list hardcoded in the app), results from `GET /api/listings` with pagination
  («شوف إعلانات أكتر»), pull to refresh, and explicit loading / error / empty states (the empty one
  offers «امسح الفلاتر»).
- `src/api.ts`: the `Query` type now covers every filter the server accepts (`category`, `governorate`,
  `condition`, `min`, `max`, `page`), `Meta` carries `categories`/`governorates`/`conditions`, and
  `Listing` carries the `category_id` the API already returned.
- `mobile/rn/tests/browse.test.mjs` — 16 assertions against a live seeded server: the chips come from
  meta, the first page loads, every card has the fields it renders, a category filter returns only that
  category and narrows the count, a governorate filter returns only that governorate, both sorts are
  really sorted, page 2 does not repeat page 1, a query with no hits returns zero, an over-long query is
  refused.
- `journey/run-app-browse.mjs` — serves the app's web export from the real server, opens it at 390px,
  taps a category (35 إعلان → 2 إعلان), taps a governorate with no listings (empty state), and captures
  `/downloads/app-browse-390.png`, `app-browse-filtered-390.png`, `app-browse-empty-390.png`. Zero
  console errors, zero failed requests, no horizontal overflow.

## Wave-zero patches merged in this snapshot
### Architect (data / migrations)
- **Migration 11 "columns-moved-out-of-db-js"**: 33 columns on 6 tables moved out of `db.js` into one
  numbered migration. `db.js` has zero `ALTER TABLE` left.
- **Four real bugs fixed in the existing migrations**: a table rebuild dropped table-level UNIQUE
  constraints (`users.phone`, `conversations(listing_id,buyer_id)` silently accepted duplicates);
  CHECK constraints were dropped by the same rebuild; `sqlite_sequence` was not restored after a
  rebuild (deleted rows could hand out an ID again); migrations 2 and 3 failed on a snapshot missing
  a column.
- **Migration 12 "money-in-minor-units-expand"**: an `_minor INTEGER` twin for every money column plus
  a sync trigger. No route changed; old code that writes pounds keeps the twin correct.
- `docs/migrations.md` (the spec, with the corrected line numbers and the four bug write-ups),
  `server/money.js`, `server/schema-check.js`, `tests/migration-upgrade.test.mjs`,
  `tests/money-guards.test.mjs`.

### Quality (CI and gates)
- `.github/workflows/ci.yml` and `nightly.yml`, `.nvmrc` (Node 22), `docs/quality-gates.md`.
- `test/suite.json` — one list of every script with `required` / `quarantine` tiers.
- `test/with-server.cjs` rebuilt: seeds the DB once into a template, gives every script its own copy,
  per-script timeouts, port retries, a summary line, and it fails the run if a test leaves files behind.
- `test/guards.mjs` (`npm run lint`) and a c8 coverage gate (`npm run test:ci`).
- 12 lines of SIGTERM/SIGINT handling in `server/index.js` (`2860-2861`).

### Merge decisions worth knowing
1. **`package.json` was the only conflict.** The architect's patch added its new test to the long
   `test:all` command; the quality patch replaced that command with `--suite required`. The quality
   version won (it is the new mechanism), and `tests/migration-upgrade.test.mjs` was carried into
   `test/suite.json` as a `required` entry so it is not silently dropped.
2. **Two one-line fixes, needed because the two patches disagreed about the fixture:**
   - `.gitignore` ignores `*.sqlite`, so the committed fixture would never reach CI. Added
     `!tests/fixtures/*.sqlite`.
   - `test/guards.mjs` failed `no stray database files` on that same fixture. The walk now excludes
     `tests/fixtures/`, which holds a deliberate input, not a stray database.
   Both are marked here so the patch authors can confirm or change them.

### The upgrade fixture
- `tests/fixtures/legacy-v1.0.10.sqlite` — **372,736 bytes**, sha256
  `5bd196edebd526b8ff363fdcf26f334295733a556861a40def73b11d2142a457`.
- A real database from the shipped 1.0.10 code: `user_version = 10`, `integrity_check = ok`, no
  `_minor` columns, prices 250 / 0.5 / 1234.56 / 1999.99 / 100.005 (the last one is the half-piastre
  row that proves the conversion rounds and names the row in `migration_log`).

## What changed in this copy before the patches (built on 2026-12-09)
### Security / correctness
- Admin second factor (TOTP) and admin session kill; admin audit log.
- Price-type change review queue (admin tab «تغيير نوع السعر») + soft-delete live tests.
- Money guards: negative/absurd amounts refused at the API and by DB CHECK (migration 10).
- Meta spend cap, WhatsApp Cloud API webhook (signature checked over the raw body), app-token refresh.

### Product / UI
- **Profile screen** `#/my/profile`: name, governorate (new API field), profile picture
  (upload → webp, path must be one this server produced). `users.avatar` + `sellerSummary.avatar`.
- **Notification switches** per group (`notification_prefs` table, `notify()` gated, security and
  moderation notices deliberately outside the switches).
- **Back button** in the mobile chat thread.
- **Install prompt** is a row inside the page (never a floating overlay); assistant launcher hides
  on scroll, on `#/chat/*`, on `#/admin/*` and whenever it would intersect a field or button.
- **Admin settings**: announcement moved to a strip under the header; `donate_min_age_days` has a
  real control and is enforced per request; empty exports say «مفيش بلاغات» / «مفيش بيانات».
- Arabic messages for a listing deleted while it is open (listing actions and the edit screen).
- Bugs fixed: triple-tap «انشر» created three listings; triple-tap «ابعت» sent three messages.

## State of the suite at snapshot time (measured on this exact tree)
- `npm run build:web` → ok, 2,217 modules, js 399.56 kB / css 37.51 kB.
- `npm run lint` → **22 passed, 0 failed** (108 files parse; suite 28 scripts; 1 quarantine entry).
- `npm test` → **333 assertions, 0 failed**, 5.7s.
- `npm run test:all` → **27 scripts, 398 assertions, 0 failing**, 46.3s.
- `npm run test:ci` → **exit 0**, coverage: statements **93.83%** (4735/5046), branches **80.92%**
  (1918/2370), functions **88.78%** (182/205), lines **93.83%**; gates 70/60/70 passed;
  `reports/junit.xml` and `reports/summary.json` written.
- `npm run test:stability` → **3 invocations x 4 full runs = 12 runs, 12 green, 0 failures**, slowest
  run 46s.
- App (`mobile/rn`): `tsc --noEmit` clean, `expo export --platform web` ok, `node tests/refresh.test.mjs`
  **8 passed**, `node tests/browse.test.mjs` **16 passed**.
- Repo `lint` after adding the mobile CI job and the app: **24 passed, 0 failed**.

## Not merged / still open
- Nothing above is committed; the whole list is working-tree state.
- Stray scratch scripts `cols.mjs` and `tmp-introspect.mjs` were deleted from the repo root.
- **Open bug (not reproduced reliably yet):** in one browser journey the buyer's chat page rendered
  blank right after the seller accepted an offer (the script found no `main`). Not confirmed as a
  real app bug; needs a dedicated run.
- **Not covered yet:** «تأكيد الاستلام» after an accepted offer and the rating step; the announcement
  strip inside the Capacitor app; long announcement text is truncated to one line with no expansion.
- `tests/mobile-refresh.test.mjs` is quarantined: it needs the Expo project, which lives outside this
  repository (`SOUQ_APP_DIR`), so it cannot pass on a clean checkout. Exit date 2026-12-23.
- Payments, the payments document, its six open questions, domain/hosting and plan updates are
  **paused by the user's instruction** and are not part of this snapshot.

## How to run
```
npm install
npm run build:web      # after any change in web/src; the CI builds it BEFORE the tests on purpose
npm run lint           # syntax + repo guards (suite list, workflows, no stray db, no focused test)
npm start              # PORT from env, default 3000
npm run seed           # demo data
npm test               # fast suite (one script)
npm run test:all       # the required suite from test/suite.json (27 scripts)
npm run test:quarantine# the quarantined scripts only
npm run test:ci        # required suite + c8 coverage gate + junit/summary reports
RUNS=3 npm run test:stability   # full suite N times (default 10)
npm run verify         # lint + build + test:all + stability
```

## Layout
```
server/   index.js db.js seed.js migrations.js money.js schema-check.js retention.js backup.js
          messaging.js totp.js spend-store.js …
web/src/  App.jsx api.js ui.jsx i18n.jsx styles.css Assistant.jsx
          pages/ Home Browse Listing Post Chat My Profile Admin Notifications Wanted Prices Compare
                 Safety SellerProfile Login Charts
test/     with-server.cjs run.js stability.mjs guards.mjs suite.json free-port.mjs
tests/    *.test.mjs + fixtures/legacy-v1.0.10.sqlite (the committed upgrade snapshot)
journey/  harness.mjs + run-*.mjs (browser journeys)
mobile/   Capacitor wrapper (rn/ = the Expo app: app/, src/, components/, assets/, tests/)
docs/     APP-NOTES, MOBILE-API, migrations.md, quality-gates.md, backup.md …
.github/  workflows/ci.yml, workflows/nightly.yml
```

## Working-tree changes at snapshot time
Modified (29): `.gitignore`, `docs/MOBILE-API.md`, `package-lock.json`, `package.json`, `server/db.js`,
`server/index.js`, `test/run.js`, `test/with-server.cjs`, `tests/account.test.mjs`,
`tests/mobile-api.test.mjs`, `tests/p0-hardening.test.mjs`, `tests/ratelimit-guard.test.mjs`,
`tests/recovery.test.mjs`, `tests/redteam-souq.mjs`, `tests/redteam-souq2.mjs`,
`tests/redteam-souq3.mjs`, `tests/symbolic-handover.test.mjs`, `web/src/App.jsx`,
`web/src/Assistant.jsx`, `web/src/i18n.jsx`, `web/src/pages/Admin.jsx`, `web/src/pages/Chat.jsx`,
`web/src/pages/Listing.jsx`, `web/src/pages/Login.jsx`, `web/src/pages/My.jsx`,
`web/src/pages/Notifications.jsx`, `web/src/pages/Post.jsx`, `web/src/styles.css`, `web/src/ui.jsx`.

Untracked (40): `.github/`, `.nvmrc`, `SOURCE-STATE.md`, `docs/backup.md`, `docs/migrations.md`,
`docs/quality-gates.md`, `journey/`, `server/{backup,messaging,migrations,money,retention,schema-check,spend-store,totp}.js`,
`test/{guards,stability}.mjs`, `test/suite.json`,
`tests/{admin-audit-2fa,backup,messaging,migration-upgrade,migrations,mobile-refresh,money-guards,no-demo-code,profile-notify,refresh,register-ownership,retention,soft-delete,soft-delete-live,spend-store,symbolic-abuse,type-change-review,wa-webhook}.test.mjs`,
`tests/fixtures/legacy-v1.0.10.sqlite`, `web/src/pages/Profile.jsx`, `mobile/rn/`, `journey/run-app-browse.mjs`.
