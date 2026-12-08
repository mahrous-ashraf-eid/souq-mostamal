# Souq Mostamal (سوق المستعمل)

A classifieds marketplace for buying and selling used goods in Egypt, built as a complete, self-contained demo. Arabic first with an English toggle, 27 governorates, 13 categories.

Every account, listing, message, offer, rating and image in the app is generated demo data. There are no real payments, no SMS, no external services and no real users.

## Stack

- `server/` — Node.js + Express 5 + SQLite (`better-sqlite3`). One process serves the JSON API and the built web app.
- `web/` — React 18 + Vite, full RTL Arabic UI, English switch, no UI framework.
- `mobile/` — Capacitor shell that wraps the same web build.
- `test/`, `tests/` — API and UI test suites (see Tests).

## Brand

The interface uses the client's official identity: navy `#132740`, gold `#E6B048`, white cards `#FFFFFF` on a cream background `#FCF9F2`, and Noto Kufi Arabic for all text.

- The font ships inside the repo (`web/public/fonts/`, woff2 + `fonts.css`) and is served locally. No CDN; the CSP allows `font-src 'self'` only.
- `web/public/brand/logo.png` is the header logo, `web/public/brand/icon.png` the favicon and PWA icon.
- Full palette, dark-mode values and asset paths: `docs/brand.md`.

## Run locally

```bash
npm ci                     # server deps
npm --prefix web ci        # web deps
npm run build:web          # builds web/dist (the server serves it)
npm start                  # http://localhost:3700
```

The database and the demo data are created on first start. To wipe and reseed: `npm run seed`.

## Demo accounts

One-tap sign-in from the login screen.

| Account | Phone | PIN |
|---|---|---|
| Sara Mahmoud (active seller) | 01110000001 | 1234 |
| Ahmed Hassan | 01110000002 | 1234 |
| Mohamed Ali | 01110000003 | 1234 |
| Mona Ibrahim | 01110000004 | 1234 |
| Market admin (admin panel) | 01000000000 | 0000 |

These are demo credentials for a local demo database. Production refuses to create them — see Security.

## What works

- **Posting**: three-step publish flow, 13 categories, 27 governorates, condition and price, auto-draft saved locally.
- **Browsing and search**: filters (governorate, condition, price, sort), Arabic-normalised text search (آيفون = ايفون, تلاجة = ثلاجة), relevance ranking with manual sort override, optional Meilisearch backend with automatic fallback to SQLite search.
- **Fair price indicator**: compares a listing price against the active average for its category.
- **Messaging and offers**: per-listing chat with unread counts, offers with accept / reject / counter-offer, accepted offer closes the listing and rejects the rest.
- **Rentals**: listings can be for rent (day/week/month, min-max duration, deposit) with owner-approved rent requests and an end-of-rent reminder job.
- **Wanted ads ("اطلبها")**: buyers post what they need with a budget; matching new listings notify them automatically.
- **Trust**: ratings after a deal, "trusted seller" badge (rating ≥ 4.5 with completed deals), public seller page, scam-phrase detection on publish, duplicate-listing detection (Jaccard similarity on normalised title words).
- **Seller analytics**: funnel (views → chats → offers → sales), price position versus category, 14-day activity, rental occupancy and yield, time-to-sell versus the market.
- **Saved searches and notifications**: saved search notifies on a matching new listing; notification centre covers messages, offers, reports and moderation decisions.
- **Admin**: moderation queue, hide/reject/activate listings, users, settings, exports, audit log, demo-data reset with a pre-reset backup.
- **Interface**: dark mode, recently viewed, image lightbox, Arabic/English switch, mobile-first responsive layout, PWA manifest and service worker.

## Security

- PINs are hashed (scrypt) and compared in constant time; login is rate-limited per IP and per account with lockouts.
- Sessions are signed tokens with an expiry; admin routes are checked server-side.
- Security headers (CSP, nosniff, frame-deny), upload type checks, SVG uploads refused, XSS-safe rendering, unicode/RTL spoofing characters stripped from user text.
- Production guard (`security/prod-guard.mjs`): the server refuses to start with `NODE_ENV=production` while a required secret is missing or still a demo value.
- Demo-data guard (`server/demo-guard.js`): production refuses to start on a database that still contains the demo accounts or their listings. Seeding in production creates no demo users and requires `SOUQ_ADMIN_PHONE` and `SOUQ_ADMIN_PIN` for the first admin instead.
- Copy `.env.example` to `.env` and fill it before any real use.

## Tests

```bash
npm test          # API suite, 333 checks, starts its own server on a throwaway DB
npm run test:all  # API suite + recovery, rate-limit and red-team suites
npm run test:ui   # UI sweeps (needs a Chrome/Chromium binary)
```

Verified at packaging time on Node 22: `npm ci && npm --prefix web ci && npm run build:web && npm test` → **333 passed, 0 failed**. The suite needs `web/dist` built; without it the SPA header test fails.

## Layout

```
server/     API, database, seed, demo and production guards, Paymob and Meilisearch modules
web/src/    React app (pages, components, i18n, styles)
mobile/     Capacitor wrapper
test/       API test suite and runner
tests/      UI sweeps, red-team and integration suites
scripts/    backup, restore, PIN reset
docs/       system design, security review, brand, optional integrations
```

## Status: what is not built

- No real OTP/SMS — sign-in is phone + PIN, demo-grade.
- No real payments. `server/payments/paymob.js` (intention creation + HMAC webhook verification) is present but wired to no route and holds no keys.
- No push notifications for saved searches or messages.
- No hosting, domain or CDN setup; images are stored as base64 in SQLite / `data/uploads`, which is fine for a demo and not for production traffic.
- The demo admin account exists only in demo data; production requires an admin created from environment values.
