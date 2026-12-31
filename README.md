# Souq Mostamal · سوق المستعمل

An Arabic-first classifieds marketplace for buying and selling used goods in Egypt. One product covering the whole trade: publish a listing, negotiate in chat, rent instead of buying, and manage it all from an admin console, in Arabic with a right-to-left interface.

## The problem

Used goods in Egypt are traded on social feeds and on classifieds sites built for other markets. Listings are noisy and unverified, there is no structure for how the country actually trades (governorate, city, local categories, bargaining), prices are guesswork, and safety advice is missing at the moment it matters, which is right before you pay.

Souq Mostamal is built around that trade: a phone number and a PIN, a category and a governorate, a price guide before you commit, and a chat with a real offer inside it instead of a phone number in a comment.

## Features

**Selling and buying**
- 13 categories and 27 governorates, with city-level filters.
- Three listing types: sale, rent, and a symbolic price for donations.
- Up to eight photos per listing, with the master image kept at full width.
- Price history and a price guide per category and governorate.
- Verified seller badges, ratings, and seller analytics.

**Negotiation**
- A chat per listing, with structured offers: accept, counter, reject.
- Quick replies and safety guidance inside the thread.
- Duplicate-listing and scam-phrase detection at publish time.

**Rentals and wanted ads**
- Rental rates per day, week or month, with minimum and maximum duration and a refundable deposit.
- Rental requests that the owner accepts or declines.
- Wanted ads: a buyer posts what they need with a budget and a location, and sellers answer with a listing.

**Discovery**
- Arabic search that treats آيفون and ايفون as the same word, with synonyms, typo tolerance and a trigram index.
- Saved searches, favourites, and a side-by-side comparison of up to three listings.
- Trending searches and a category grid built for a phone screen first.

**Shop subscription**
- A free ceiling, featured slots per subscription period, and a founder window for the first paying shops.

**Administration**
- An overview of eleven counters, a moderation queue, user and listing management, reports, and payments.
- Analytics over 7, 30 and 90 days, plus a funnel from listing to sale.
- CSV export.

**Platform**
- Arabic (complete) and English (interface), RTL layout, dark mode.
- Installable PWA plus a mobile shell built from the same web app.
- In-app notifications with a live stream.

## Stack

| Layer | Choice |
|---|---|
| Runtime | Node.js 22, Express 5 |
| Database | SQLite through better-sqlite3, WAL journal, no ORM |
| Frontend | React 18 with Vite, hand-written CSS, no UI framework and no CDN |
| Search | SQLite trigram index with an Arabic normalisation and synonym lexicon |
| Images | sharp, re-encoded server-side with metadata stripped |
| Mobile | Capacitor shell around the same web build, PWA manifest and service worker |
| Type | Self-hosted Cairo for Arabic, plus a self-hosted emoji subset; no external font requests |

## Architecture

One Node process serves both the JSON API and the built web app, so the product starts as a single command with no services to run beside it. All state is one SQLite file: migrations run on boot, the schema is created on first start, and the same file is the source of truth for search, analytics and the admin console.

The codebase separates the server (routes, schema and migrations, search, the payment seam, and the production guards), the React app (pages, i18n, design tokens), and the mobile shell.

## Three design decisions

**1. One process and one database, deliberately.**
SQLite with WAL, no Postgres, no ORM, no queue, no cache tier. The whole product is one file plus one process, which makes it cheap to run and impossible to half-configure. The cost is honest: the design is single-instance, and two instances would not share rate limits or write safely.

**2. Arabic search inside the database, not a separate engine.**
The corpus fits in one file, so the search layer is a trigram index with normalisation (آيفون and ايفون are the same word), a synonym lexicon and typo correction. A dedicated search service was evaluated and dropped: two systems to keep in sync, for a corpus that never leaves the box.

**3. Money behind a seam, and demo data that cannot reach production.**
The payment provider is an interface with two adapters: a fake provider that only exists under the test harness, and a real adapter behind a flag. The entire road from intent to checkout to settlement is measured without a merchant account and without a key in the tree. Two boot checks enforce the other half of the rule: the server refuses to start in production on a database that still holds demo accounts, and refuses to start with a secret that is missing or still a demo value. A demo build cannot become a production one by accident.

## Screenshots

| | |
|---|---|
| ![Home](screenshots/01-home.png) | ![Browse](screenshots/02-browse.png) |
| **Home.** Trending searches, hero search, donation rail, category grid. | **Browse.** Listing type chips, 13 categories, filters for keyword, governorate, city, condition and price. |
| ![Listing](screenshots/03-listing.png) | ![Publish](screenshots/04-post.png) |
| **Listing.** Price and actions, seller card with rating and badges, safety panel, gallery. | **Publish.** Three steps: category, then price and description, then publish. |
| ![Chat and offers](screenshots/05-messages.png) | ![My listings](screenshots/06-my-listings.png) |
| **Chat and offers.** A structured offer inside the thread, quick replies, inbox with unread counts. | **Seller dashboard.** Listings with views and status, favourites, saved searches, orders, rental requests and statistics. |
| ![Admin overview](screenshots/07-admin-overview.png) | ![Admin analytics](screenshots/08-admin-analytics.png) |
| **Admin overview.** Eleven counters, moderation banner, active listings per category. | **Admin analytics.** New listings and new users over 7, 30 and 90 days, plus the listing-to-sale funnel. |

### On mobile

| | |
|---|---|
| ![Mobile home](screenshots/09-mobile-home.png) | ![Wanted ads](screenshots/10-mobile-wanted.png) |
| **Mobile home.** The same product as an installable PWA and a mobile shell: search, trending terms, category grid, bottom navigation. | **Wanted ads.** A buyer posts what they need with a budget and a location, and sellers answer with a listing. |

All screenshots are taken from demo data. Every number in them is generated, and every listing photo is a demo image that ships with the project.

## Status

Souq Mostamal is in active development and has not launched publicly. Payments are wired end to end behind the provider seam but no merchant account is connected, so nothing is charged, held or refunded.

## Source code

Source code is proprietary and not published. Available on request.

Documentation, screenshots and assets in this repository are all rights reserved. See [LICENSE](LICENSE).
