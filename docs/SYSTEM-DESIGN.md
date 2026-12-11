# Souq Mostamal: System Design

Status: written against the code in this folder (round 15). Every claim below was checked by reading the named file.
Scope: local, test data only. No live payment, SMS or AI keys are configured.

## 1. What it is
A classifieds marketplace for Egypt (Arabic first, English available). Users post listings, chat, make offers, rate each other and report problems. An admin side handles moderation, analytics and exports.

## 2. Architecture
One Node process serves both the JSON API and the built web app.

```
Browser (React 18 + Vite, hash router, RTL)
   |  HTTP/JSON, Bearer token (fetch in web/src/api.js)
   v
Express 5 server (server/index.js, 83 routes)
   |- compression (gzip), security headers, JSON body strip of bidi/zero-width characters
   |- auth middleware: token -> sha256 -> sessions table -> user
   |- routes: auth, me, listings, search, chat, offers, ratings, reports, admin, my/*
   |- server/db.js      SQLite schema, migrations, PIN hashing (scrypt), chat scanner, notify()
   |- server/svg.js     image pipeline (sharp) and upload rate limit
   |- server/search/    lexicon.js (synonyms, typo correction), meili.js (optional)
   |- server/payments/  paymob.js (sandbox placeholders only)
   v
SQLite file (better-sqlite3, WAL mode, foreign keys ON) + uploads and chat-media folders
```

Files: `server/` (back end), `web/src/` (React app: pages/, ui.jsx, i18n.jsx, icons.jsx), `web/dist/` (built bundle served as static files), `scripts/` (backup, restore, reset-pin), `tests/` and `test/` (automated checks), `start.bat` and `start-app.js` (Windows launcher).

## 3. Runtime environment
- Node.js 22, Express 5.1, better-sqlite3 12, sharp 0.35, compression 1.8 (package.json).
- Default port 3700 (`PORT`). Database path from `SOUQ_DB`.
- Windows is the target: launch with `start.bat`; no shell scripts are shipped.
- Static assets under `/assets` are cached for one year (immutable), `index.html` is no-cache, `/uploads` is cached 7 days (server/index.js).
- Optional environment switches: `SOUQ_SIGNUP_LIMIT`, `SOUQ_TERM_LIMIT`, `SOUQ_TRUST_PROXY`, `SOUQ_AUTO_BACKUP`, `SOUQ_DEMO`, `SOUQ_DEMO_CODES`, `MEILI_URL`, `MEILI_KEY`, `MEILI_INDEX`.
- Installable PWA: `web/public/` has the manifest, icons, `sw.js` (caches only the app shell and hashed assets, never `/api` or `/uploads`) and `offline.html`; `mobile/` is a Capacitor wrapper that loads the hosted HTTPS site.
- Production start on an empty database creates no demo data; the first admin comes from `SOUQ_ADMIN_PHONE` and `SOUQ_ADMIN_PIN` (6 digits) (server/seed.js). Test: test/prod-seed.cjs.
- Daily housekeeping (`housekeeping`, server/index.js) removes sessions older than 30 days and one-off search terms older than 30 days. `SOUQ_HOUSEKEEP_FIRST_MS` only changes when the first run happens (used by tests).
- Hourly background timers: rental reminders (`rentalSweep`). Every 6 hours: stale listing reminders (`staleSweep`).

## 4. Data model (server/db.js)
Tables: users, sessions, categories, listings, listing_images, favorites, conversations, messages, offers, ratings, reports, saved_searches, settings, blocks, notifications, price_history, listing_views, search_terms, wanted_posts, rent_requests, audit_log.

Key relations:
- `listings.user_id -> users`, `listing_images.listing_id -> listings`, `conversations(listing_id, buyer_id, seller_id)` with `UNIQUE(listing_id, buyer_id)` (one chat per buyer per listing).
- `messages.conversation_id`, `messages.sender_id`; offers link buyer, seller and listing; ratings link rater, ratee and listing.
- `favorites` has the composite primary key `(user_id, listing_id)`.
- Child rows use `ON DELETE CASCADE`.
- `sessions.token` is the primary key and holds a SHA-256 hash, never the raw token.
- `audit_log` records admin actions (report resolve, listing status, suspend, exports).
- `users.suspended` blocks every non-GET request for that account.

Listing status values (schema comment in db.js): active, sold, hidden, rejected. Offers: pending, accepted, declined, countered, withdrawn. Reports: open, resolved, dismissed.

## 5. Data structures worth knowing
- SQLite B-tree tables and indexes for all persistent data.
- In-memory `Map` objects for login-failure counters (`phoneFails`) and rate limiting.
- A vocabulary `Map` (word -> frequency) and a synonym index `Map` (`IDX`) in `server/search/lexicon.js`.
- Arrays of normalized token sets for near-duplicate detection.
- A daily series built with a `Map` keyed by date for the analytics charts.

## 6. Algorithms
| Area | Algorithm | Where |
|---|---|---|
| Arabic text normalization | Unicode replace: alef forms to ا, ة to ه, ى to ي, strip diacritics and tatweel, drop punctuation | `normAr` in server/index.js |
| Digits | Arabic-Indic and Persian digits mapped to ASCII | `asciiDigits` in lexicon.js |
| Typo correction | Levenshtein distance with early exit; allowed distance 0 for words under 4 letters, 1 for 4-6, 2 for 7 or more; ties go to the most frequent word | `lev`, `closest` in lexicon.js |
| Synonyms | Lookup in a synonym index so آيفون, ايفون and iphone match each other | `expand` in lexicon.js |
| Search match | Every typed word (or one of its synonyms) must match (AND); titles starting with the typed text rank first; sorts: best, newest, price asc/desc, views, near | `/api/listings` in server/index.js |
| Near-duplicate listing check | Jaccard similarity over normalized title token sets, flag at 0.6 or higher | `/api/my/dupe-check` |
| Fair-price label | Ratio of the price to the average of other active listings in the same category; at most 0.85 is "excellent", up to 1.15 "fair", above is "higher than usual"; needs at least 2 others | `priceIndex` |
| Auto-hide | A listing is hidden after reports from 3 different accounts that are at least 24 hours old and not the seller; the seller is told, an admin can restore | `/api/reports` |
| PIN storage | scrypt with a per-user salt, format `s1:salt:hash`; one dummy scrypt for unknown phones to keep timing equal | db.js, auth routes |
| Session tokens | Random token, SHA-256 stored; sessions older than 30 days are refused and purged at start | auth middleware, db.js |
| Rate limits | Fixed windows counted in SQLite or memory: 30 chat messages per 5 minutes, same text at most 3 per minute, 20 new chats per hour, 5 reports per hour, upload limiter, sign-up limit per IP, login lockout per phone | server/index.js, svg.js |
| Chat scanner | Substring match against a list of scam phrases; sets `flagged` for the admin queue | `scanChat` in db.js |
| Image pipeline | Decode and re-encode with sharp (drops EXIF/GPS), pixel cap of 20 million | svg.js |
| Moderation queue priority | Open reports sorted by how many open reports target the same listing or user (more first), then oldest first | `/api/admin/reports` |
| Moving-average forecast | Sum of new listings in the last 7 days used as next week's estimate | `/api/admin/analytics` |
| CSV export | Quote every cell and prefix cells starting with = + - @ so spreadsheets never run them as formulas | `/api/admin/export/:what.csv` |

## 7. How the pieces connect (a listing, end to end)
1. Seller posts from the Post page. The browser sends JSON with image data URLs.
2. Server strips spoofing characters, validates, runs images through sharp, writes files to uploads, inserts rows.
3. A buyer searches. The server normalizes and expands the query, corrects typos from the vocabulary, queries SQLite and returns cards with the fair-price label.
4. The buyer opens a chat (`/api/listings/:id/chat`), sends messages (scanned and rate limited), and may make an offer.
5. The seller accepts or declines. Notifications are rows in `notifications`, read by the app.
6. Reports and flagged chats go to the admin queue. The admin hides, rejects or suspends; each action lands in `audit_log`.
7. Backups: `scripts/backup.mjs` uses the SQLite online backup and copies uploads, safe while the server runs.

## 8. Security design (summary)
Hashed PINs and tokens, per-IP and per-account throttles, CSP and other headers, server-side role checks on every admin route, uploads re-encoded, text sanitized, own-data export and account deletion by anonymization. Details: SECURITY-NOTES-AR.md, docs/security.md, APP-NOTES.md.

## 9. Known limits and decisions left to the owner
- SMS, payment (Paymob), AI and email providers are placeholders until real keys are chosen.
- Demo accounts (including the admin) must be locked or removed before any real launch.
- Single SQLite file: right for one server; a second server would need a different database.
- Search uses SQL matching with an in-memory vocabulary; Meilisearch is optional and off by default.

`GET /api/my/analytics` also returns `new_listings`: the seller's own new listings per day for 30 days (zeros included). My stats shows it as a local SVG line (LineChart) above the 14-day activity.
