# Souq Mostamal (سوق المستعمل)

An Arabic-first classifieds marketplace for buying and selling used goods in Egypt, built as one self-contained demo: 13 categories, 27 governorates, phone-and-PIN accounts, per-listing chat with offers, rentals, wanted ads, seller analytics and an admin console.

Every account, listing, message, offer, rating and image in the app is generated demo data. There are no real payments, no SMS, no external services and no real users, and nothing here is deployed.

The interface is Arabic and RTL with an English toggle. The code, the docs and this README are in English.

## Contents

| Section | What it covers |
|---|---|
| [Run locally](#run-locally) | install, build, ports, seeding, tests, demo accounts |
| [Stack](#stack) | runtime, frameworks, database, dependencies |
| [Architecture](#architecture) | process layout, modules, security, data, directory map |
| [Brand](#brand) | palette, typeface, logo and icon, how the font is served |
| [Screenshots](#screenshots) | nine screens at 1366×768 |
| [Before a real marketplace uses this](#before-a-real-marketplace-uses-this) | what is demo-grade or missing |

## Run locally

Node 22 (tested on 22.23.5).

```bash
npm ci                 # server dependencies
npm --prefix web ci    # web dependencies
npm run build:web      # builds web/dist, which the server serves
npm start              # http://localhost:3700
```

- **Port.** 3700 by default; `PORT=4000 npm start` moves it. The same process serves the API and the built web app, so there is no second port to open.
- **Database.** A SQLite file created on first start and seeded with demo data. `SOUQ_DB=/path/to.db` chooses the file, `npm run seed` wipes and reseeds it, and the seed script refuses to run in production.
- **Configuration.** Copy `.env.example` to `.env`. Nothing in it is needed for a local run; in production the server refuses to start while a required value is missing or still a demo value.
- **Not in the gate, on purpose.** `tests/paymob.test.mjs` is green but stays out of `npm run test:all`: payments are paused, so it should not block a merge. `tests/a11y-sweep.mjs` and `tests/analytics-shots.mjs` need a browser and run in `npm run test:ui`; `tests/fake-clock.cjs` is a helper those two import, not a script. `tests/analytics.test.mjs` is in the gate and green (its fixture bug is fixed: the accounts it registers now get their OTP code). `test/stability.mjs` runs inside `npm run verify` and is not part of the suite, so its assertions are not in the gate's line either. Everything else under `tests/` is in `test/suite.json` as `required`.
- **Tests.** `npm test` runs the whole required gate (`test:all --suite required`) against a throwaway database and its own server; it needs `web/dist`, so build first. `npm run test:monolith` is the single core API script (`test/run.js`) on its own, and `npm run test:all` is the same gate `npm test` runs. The gate prints its own counts at the end and that line is the only place the numbers live: `scripts: N` and `assertions printed: X (0 failing) by A of N scripts; B scripts assert by exit code only: <names>`. Read the second half every time: a script that prints no assertions still passes or fails by its exit code, so `X` alone is not a coverage number and must never be quoted without `B`. This file deliberately carries no copy of those numbers, because a hand-written count in two places is a count that will be wrong in one of them. `npm run test:ui` drives a browser and needs a Chrome binary. The suite expects `web/dist` to exist, so build first.
- **Windows.** `start.bat`, or `node start-app.js` on any system, installs once and opens the browser.

Demo accounts, one tap from the login screen:

| Account | Phone | PIN |
|---|---|---|
| Sara Mahmoud — active seller | 01110000001 | 1234 |
| Ahmed Hassan | 01110000002 | 1234 |
| Mohamed Ali | 01110000003 | 1234 |
| Mona Ibrahim | 01110000004 | 1234 |
| Market admin — admin console | 01000000000 | 0000 |

These accounts exist only in demo data. Production refuses to start on a database that still contains them or their listings, and seeding in production creates no demo users at all.

## Stack

- Node.js with Express 5, one process for the JSON API and the static web build.
- SQLite through `better-sqlite3`, WAL journal mode, no ORM.
- React 18 with Vite, hand-written CSS, no UI framework and no CDN. Icons are `lucide-react` plus inline SVG.
- `sharp` for image handling, `compression` for responses.
- Capacitor shell in `mobile/` that wraps the same web build.
- `puppeteer-core` as a dev dependency for the UI sweeps.

## Architecture

**One process, one database.** `server/index.js` mounts the API and serves `web/dist`, so the app runs from a single command with no services to start. The database file is the whole state.

**Server** (`server/`):

- `index.js` — every route: auth, listings, search, offers, chat, rentals, wanted ads, reports, notifications, admin, exports.
- `db.js` — schema creation, migrations applied at boot, prepared statements.
- `seed.js` — the demo dataset: 5 users, 13 categories, 43 listings (sale, rent, sold history), ratings, price history, trending searches.
- `demo-guard.js` and `security/prod-guard.mjs` — the two production refusals: demo accounts still present in the database, or a required secret missing or still a demo value.
- `search/` — Arabic text normalisation and ranking (آيفون = ايفون, تلاجة = ثلاجة), with an optional Meilisearch backend that falls back to SQLite.
- `payments/paymob.js` — intention creation and HMAC webhook verification, wired to no route and holding no keys.

**Web** (`web/src/`): `App.jsx` (routing, shell, session), `pages/` (home, browse, listing, post, my, chat, admin, prices, safety, wanted, compare, notifications), `i18n.jsx` (Arabic and English strings), `styles.css` (design tokens and every rule).

**Security:**

- PINs are scrypt-hashed and compared in constant time; login is rate-limited per IP and per account with lockouts.
- Sessions are signed tokens with an expiry, checked server-side on every admin route.
- CSP with `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `font-src 'self'`; nosniff, frame-deny, referrer policy.
- Uploads are type-checked, SVG uploads are refused, user text is escaped on render, and unicode/RTL spoofing characters are stripped.
- Scam-phrase detection on publish and duplicate-listing detection (Jaccard similarity on normalised title words).

**Data:** users, listings, listing images, attributes, favourites, conversations, messages, offers, ratings, reports, saved searches, wanted posts, rent requests, price history, views, notifications, audit log.

```
server/     API, schema, seed, demo and production guards, search, payments
web/src/    React app: pages, components, i18n, styles
web/public/ fonts, brand assets, PWA manifest and service worker, icons
mobile/     Capacitor wrapper
test/       API suite and its runner
tests/      UI sweeps, red-team and integration suites
scripts/    backup, restore, PIN reset
security/   production guard
docs/       system design, security review, brand, optional integrations
```

## Brand

The interface uses the client's official identity, applied across every screen:

| Role | Value |
|---|---|
| Primary navy | `#132740` |
| Gold accent | `#E6B048` |
| Cards | `#FFFFFF` |
| Page background | `#FCF9F2` |

Dark mode keeps the same accents on `#0d1b2e` surfaces with `#0f2338` fields.

- **Typeface.** Noto Kufi Arabic on all text, shipped inside the repo in `web/public/fonts/` (36 woff2 files plus a `fonts.css`), served from the app itself. There is no Google Fonts or any other CDN request, and the CSP allows `font-src 'self'` only.
- **Logo.** `web/public/brand/logo.png`, in the header at 42px height, at the artwork's original proportions.
- **App icon.** `web/public/brand/icon.png` is the favicon and the source for the PWA icons (192, 512, maskable 512, apple-touch).
- Palette, dark-mode values and asset paths are in `docs/brand.md`.

## Screenshots

Nine screens at 1366×768, in the order below. Full-size PNGs are in [`screenshots/`](screenshots).

| # | Screen | Preview |
|---|---|---|
| 01 | Home — trending searches, hero, featured and rental sections, category grid | <img src="screenshots/01-home.png" width="420" alt="Home"> |
| 02 | Browse — type chips, 13-category grid, filters (keyword, governorate, city, condition, price range, sort), verified-only toggle | <img src="screenshots/02-browse.png" width="420" alt="Browse with filters"> |
| 03 | Listing — price and actions, seller card with rating and badges, safety panel, gallery, description | <img src="screenshots/03-listing.png" width="420" alt="Listing page"> |
| 04 | Publish, step 1 — three-step flow, category picker, photos up to eight | <img src="screenshots/04-post-step-1.png" width="420" alt="Publish step 1"> |
| 05 | Messages — thread with an offer card (accept, counter, reject), quick replies, inbox with unread counts | <img src="screenshots/05-messages.png" width="420" alt="Messages"> |
| 06 | My account, my listings — status, views, edit, repost, feature and delete per listing, verification above | <img src="screenshots/06-my-listings.png" width="420" alt="My listings"> |
| 07 | Admin overview — eleven counters, moderation banner, listings per category | <img src="screenshots/07-admin-overview.png" width="420" alt="Admin overview"> |
| 08 | Admin analytics — new listings and new users over 7, 30 and 90 days | <img src="screenshots/08-admin-analytics.png" width="420" alt="Admin analytics"> |
| 09 | Favourites — saved listings with the compare action on each card | <img src="screenshots/09-favorites.png" width="420" alt="Favourites"> |

**What the screenshots are taken from.** The seed script in this repo creates users, categories, listings and ratings only. It creates no conversations, offers, reports or favourites, and it dates every active listing within the last two days, so a fresh clone shows an empty inbox, no reports, no favourites and a flat 30-day chart. The screenshots above come from a demo copy of the same build with generated activity added: three conversations with messages, two offers, two reports, three favourites, and listing and user dates spread over about 40 days. Nothing in the code differs between the two.

## Upgrade runbook

Migrations run themselves on boot. One step does not: chat photos that are already on disk are
recorded by a script you run by hand. Migration 13 backfills listing photos and avatars only, because
for those it can prove the owner from the row that already references the file (the listing's seller,
the user whose avatar it is). A chat photo has no such column, so it is left to the script below. On a
server that already holds chat photos, skipping the script leaves those files with no owner row, and
the read rule then has nothing to match against.

```
node scripts/backfill-media.mjs --dry-run
node scripts/backfill-media.mjs
# تحقق 1: SELECT COUNT(*) FROM media WHERE bytes=0;  → لازم صفر (أو = عدد الملفات اللي فعلاً مش على الديسك)
# تحقق 2: عدد ملفات data/chat-media = عدد صفوف media حيث kind='chat'
```

Nothing in the project runs that script by itself: not the migration, not boot, not `npm start`, not
`npm run seed`. A new server must not take traffic until both steps have run, because until then every
old file has no owner row and the ownership check has nothing to match.

What the script writes (`scripts/backfill-media.mjs`): `legacy = 1` on every row, `bytes` from
`fs.stat` and not zero (`fileBytes` in `server/media.js`), and the owner it can prove. For a chat
photo that owner is the sender of the first message carrying the file, which is the account that
uploaded it; for a file no message references there is no owner, and it stays unowned and unreadable,
exactly as before. `seed-*` placeholders are skipped: they are demo scaffolding, regenerated by
`npm run seed`. A legacy row is never garbage and no cleanup may delete it.

## Before a real marketplace uses this

- **No real sign-in.** Phone plus PIN, no OTP or SMS. The phone number is never verified, so an account does not prove ownership of a number.
- **No payments.** `server/payments/paymob.js` can create an intention and verify a webhook signature, but no route calls it and no keys exist. Prices are EGP amounts shown to users; nothing is charged, held or refunded.
- **No push or email.** Saved-search and message notifications live inside the app only. There is no delivery channel, no digest and no fallback when the user is away.
- **Images live in the database.** Uploads are stored as base64 in SQLite and in `data/uploads`, which is fine for a demo and wrong for traffic. There is no image CDN, resizing pipeline or cleanup job.
- **Single instance.** SQLite with WAL and in-process rate-limit state means one process. Two instances would not share limits or write safely.
- **Moderation is manual.** Reports land in a queue; hide, reject and activate are admin clicks. There is no automated classifier, no appeal flow and no audit of who decided what beyond the log table.
- **No legal or policy surface.** No terms, no privacy policy, no data-retention or deletion flow, no tax or invoicing handling, and no age or prohibited-goods policy.
- **Localisation is partial.** Arabic is complete; the English toggle covers the interface but has not been reviewed string by string, and there is no third language, no RTL/LTR layout test suite and no date or number locale audit.
- **Not deployed.** No hosting, domain, TLS, backup schedule or monitoring. `npm run backup` and `npm run restore` exist and are manual.
- **The app needs a writable database at startup.** `db.js` sets its pragmas before any migration runs, so opening a read-only mount fails immediately with `SqliteError: attempt to write a readonly database` rather than degrading. Checked on 10 Dec 2026 against a database already at the latest schema version, so it is not about migrations: it is how startup works. Any host with a read-only filesystem needs a writable data directory, or the app does not boot.
- **Nothing supervises the process.** No Dockerfile, no pm2, no systemd unit: `npm start` is a bare `node server/index.js`. Boot to first request is 649ms, so under a restart policy a crash costs about 1.5-2 seconds; without one it is downtime until a human notices.
- **Upload memory budget, measured on 1 vCPU / 2GB.** Baseline RSS is 113MB and each concurrent request costs about 20MB because it holds its body, so the number that matters is how many are in flight: 16 (2 converting + 14 queued), refused at the door with a 503 beyond that. Measured peaks on an 8.8MB file: 2 concurrent +109MB, 4 +186MB, 8 +274MB, 16 +354 to +409MB. A realistic client (48 uploads through 16 sockets, retrying on 503) peaked at +378MB, the same as one 16-burst. Peak total is therefore about 520MB, leaving ~1.5GB of the box for SQLite and the heap.
- **Freed image memory does not go back to the OS, and it does not climb.** After a burst drains, RSS stays roughly 150-300MB above baseline and the next burst reuses that floor instead of adding to it. Independent runs of identical bursts settled at 245, 255, 266 and 270MB, growth of 10, 11 and 4MB against a 25MB pass condition written before the measurement. So the practical ceiling is baseline plus the working set of the largest burst, not a function of how many bursts happen. A restart is the only thing that returns the floor.
- **An image-decoder fault takes the whole process with it.** sharp runs libvips in-process, so a fault inside it is not a 500, it is the server. The measured limits in front of it are 10MB per file, 20MB per request, 20 million decoded pixels, two conversions at a time, and magic bytes checked before the parser is called. Child-process isolation is deliberately not built: it is the right answer for a native fault and it was not worth this week. Recorded as a decision, not an oversight.
- **Demo data must never ship to production.** Two guards enforce that: the server refuses to start in production on a database holding demo accounts, and refuses to start with a required secret missing or still a demo value. Both are covered by tests, and both are the only thing standing between this build and a demo database in front of real users.
- **Test coverage is behavioural, not exhaustive.** The API and browser suites cover the main flows and the security rules above, and the gate's own summary line says how many assertions were printed and how many scripts assert by exit code alone (see the Tests bullet). They are not a security review, and no paid audit or load test has been run.
