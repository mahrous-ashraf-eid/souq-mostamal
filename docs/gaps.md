# Gaps

Known defects that are not being fixed in the current batch. Each one records what a person loses, because a
gap file that lists only what is broken becomes a list nobody picks up. The "evidence" line says how the
claim was produced: `read` means this file was opened and the line seen; `reported` means someone else found
it and it has not been re-read here, so re-check before fixing.

## 1. The admin's scam mark is a hover, on the screen where the judgement happens

**Where:** `web/src/pages/Admin.jsx`, the reports table - `{l.risky ? <span title={t('ad.riskyTitle')}>⚠️</span> : null}`. (evidence: read)

**What is lost:** the admin is the person deciding whether a reported listing stays up. The evidence that the
listing is flagged by the scam scanner is a bare `⚠️` whose meaning lives in a `title=` - unreachable on a
phone or a tablet, and invisible to anyone who does not think to hover. So the screen where the judgement
happens is the screen where the evidence is unreachable. Same class as the `غير مسجل` tile that carried its
meaning in a `title=`; smaller audience, same defect.

**How it would be caught:** a render assertion at 390 wide on the admin reports table that reads visible text
next to the flagged row (not the attribute), the way `tests/risky-card.ui.mjs` reads the card's badge.

## 2. `t()` interpolates with a string replacement, so `$&` and `$'` in a value are not literal

**Where:** `web/src/i18n.jsx` - `s.replace(`%${key}`, v)` with `v` used as the replacement string. (evidence: read)

**What is lost:** a listing title, a category name or a query containing `$&` renders as `%title` instead of
the text the seller typed, because `$&` in a replacement string means "the matched text". `$'` inserts
everything after the match. It is the seller's own words coming out wrong, on their own ad.

**How it would be caught:** a `t()` unit case with a value of `$&` and one of `$'` asserting the rendered
string equals the input; the fix is a replacer function, `s.replace(pattern, () => v)`.

## 3. Rent total can leave a negative remainder

**Where:** the rent total computation reached from `web/src/pages/Browse.jsx` and the rent form (reported by the
frontend team at `Browse.jsx:199`; evidence: reported, not re-read this run - confirm the exact site first).

**What is lost:** the browser and the server compute the same rent total by two implementations. On realistic
prices they agree; the divergence cases are the ones where a period count and a rate do not divide evenly, and
the browser can show a negative remainder - a number the server would never produce.

**How it would be caught:** one shared `rentTotalMinor(rateEGP, periods)` in `web/src/format.js`, the server's
`total` asserted against it on success, and an assertion that the estimate stops rather than adjusts in the
three divergence cases.

## 4. A counter-offer is seller-authored, and only the seller can accept it - CLOSED

**Status:** closed. The status now records who proposed (`pending` = the buyer, waiting on the seller;
`counter_pending` = the seller, waiting on the buyer), accept/decline/counter are authorised by the responder
rather than by "the caller is the seller", and migration 27 deliberately does NOT relabel rows the old shape wrote (item 9: no stored fact proves who wrote them). Measured on
the version-20 fixture migrated to 27, with rows created after the upgrade: buyer offer 201 -> seller counter 200 (`new_offer_id` 3) -> the buyer
sees the row as `counter_pending` -> buyer accept 200, `deal_price` 230.


**Where:** the counter path in `server/index.js` and the buyer's chat thread. (evidence: reported by the
architect, not re-verified here)

**What is lost:** a seller counters a buyer's offer; the counter is a row authored by the seller, and the
seller is the only party with an accept path for it. So the buyer sees a price they cannot agree to, and the
negotiation stalls in a state that looks like it is waiting on them.

**How it would be caught:** a route-level test that walks offer -> counter -> buyer accept and asserts the
buyer can accept the counter; the absence of that route is the defect, so the test fails on the 404/403 today.

## 5. The version-20 audit for columns that only `CREATE TABLE` knows about - CLOSED, one member (`listings.sold_at`)

**What was suspected:** a column declared in `server/db.js`'s `CREATE TABLE` and added by no migration and no
`ensureColumn` entry means an old database reaches the current version without it, and the code that writes it
throws. First noticed when `tests/m26-handover-fixture.test.mjs` died with `no such column: p.counter_amount`
when migration 27 first ran.

**What is true:** exactly one such column exists, `listings.sold_at`. It is in the first-release `CREATE TABLE`
and in no earlier migration, so a database whose `listings` table predates it never gets it; migration 28
adds it. The first version of this audit said there were none. That conclusion was wrong and is withdrawn:
the audit matched literal `ALTER TABLE ... ADD COLUMN` text, which misses adders built from template
literals or loops, and it did not look at `sold_at` as a missing column at all. A re-read of the migration
source (not a text match) for the five covered columns (`deleted_at`, `media.bytes`, `media.conversation_id`,
`media.message_id`, `rent_requests.total_minor`) found no further member. `reports.listing_title` is in
`COLUMNS_OUTSIDE_MIGRATIONS` and is covered. The version-20 fixture itself carries `sold_at`; the failing
shape had to be made by dropping it (see `tests/m28-sold-at.test.mjs`).

**What `offers.counter_amount` was:** not a gap. The fixture that lacked it builds a version-25 shape by hand
and names only the columns it needs; that shape never shipped. Migration 27 keeps a `PRAGMA table_info` guard
for it, which protects a fixture, not a customer.

**How it would be caught again:** a fixture built from the initial commit's schema rather than from a
hand-typed column list. That does not exist yet.

## 6. Three location columns that nothing writes

**Where:** `listings.governorate_id`, `listings.city_id`, `users.governorate_id` - added by migration 8 (the
expand half of moving location from text columns to ids), and written by no code path. (evidence: read in
`server/migrations.js` at the add site; the "nothing writes it" half is reported by the architect's audit and
not re-checked here - grep `server/index.js` and `web/src` before acting on it.)

**What is lost:** every listing and every user carries a governorate id and a city id that nothing reads and
nothing keeps in sync with the text columns the app actually uses. Two sources of truth for where a listing is,
one of them used. A future reader will reasonably assume the id columns are the real location and join on them.

**What to do:** either finish the move or drop the three columns. Until then nobody should trust the id columns
for anything. This is a scope decision, not a defect to fix in a batch.

## 7. A fixture stamped with a version it never earned, and the claim it produced

**Where:** `tests/m26-handover-fixture.test.mjs`, the hand-built `v25()` shape. (evidence: read)

**What happened:** the shape sets `user_version = 25` and its `offers` table carries no migration-4 CHECK
(`CHECK (counter_amount IS NULL OR counter_amount >= 0)`), so it never went through migration 4. A `CREATE
TABLE` whose CHECK names a missing column throws, so no database can reach version 26 without `counter_amount`
- which means that shape cannot exist in the wild. It was labelled with a version, not migrated to it.

**What it cost:** migration 27 died on it with `no such column: p.counter_amount`, and the conclusion drawn from
that - "a version-20 database reaching 27 lacks counter_amount" - went into a report before anyone checked the
fixture's provenance. The claim was wrong. The lesson is not that a test may not build any shape it likes; it is
that a shape labelled with a version was then treated as evidence about customers.

**What would prevent it:** a fixture prints its own provenance - how it was built, and whether it earned its
version or was labelled with one. The kept version-20 fixture does this: `tests/fixtures/souq-v20.README.md` records its sha256, `user_version` and shape (the database itself is deliberately not in the repo). `PRAGMA user_version` plus `SELECT sql FROM sqlite_master` on the table in
question answers it in two commands, and both belong in the fixture's header when the shape is hand-built.

## 8. A before/after that cannot differ is not a comparison

**Where:** the first pair of counter-offer screenshots, `before-buyer-my-offers-390.png` and its "after" - same
md5 (`9355ff8e...`) in both states. (evidence: read - the two files were compared with `md5sum`)

**What it means:** the buttons sat below the fold at 390 wide, so neither shot contained the change. Two images
with the same hash are two copies of the same picture, and a before/after that matches byte for byte is an
instrument that cannot see, not evidence that nothing changed. The fix is in the script: scroll the element that
carries the change into view before the shot, and check the hashes differ before believing the pair.

Same lesson as a guard that cannot fail, with a picture attached: the instrument has to be shown capable of
distinguishing the two states before its verdict means anything.

## 9. RELEASE LIMITATION: legacy live offers are not migrated into the counter model

Migration 27 changes no offer row. Before it, a seller's counter was stored as a `pending` row naming the buyer, and nothing system-owned records who wrote a row (no direction column, no link from a counter to its parent). A matching 'countered' parent and the counter wording are circumstances, not proof: a buyer whose offer was countered can offer that exact amount next, and can type the wording. So no rule here may reassign who accepts or declines money on a legacy row, and none sends a notice or closes a row on a guess.

What this means: this checkpoint is suitable for a clean database and synthetic data. It is NOT suitable as an upgrade onto a database that holds unresolved legacy live offers. On such a database a legacy counter stays `pending`: the seller can accept their own counter and the buyer can only withdraw it. Migration 27 counts these rows in its `migration_log` note (matching parent and wording / matching parent only / wording only), and the count must be read and resolved by the owner, per database, before upgrading it. Rows written by this version carry the direction in `status` (`counter_pending`).

(evidence: `tests/m27-legacy-counter.test.mjs`, 4 cases, bitten by putting the old relabel back.)

## 10. Sale dates: the upgrade chain can write the time of the upgrade as a sale date (HELD, nothing changed)

**Where:** migration 26, the backfill of sold listings with no confirmed handover. `confirmed_at` is
`COALESCE(l.sold_at, datetime('now'))`, or just `datetime('now')` when `listings.sold_at` does not exist. Migration
28 later adds `sold_at` as NULL and does not touch `sales`. So such a row carries the upgrade time as
`confirmed_at` while its listing says NULL: the two disagree and the sale row looks recorded.

**What is true (read in this tree):** nothing in the server reads `sales.confirmed_at` today (the only read of
`sales` is the seller's totals at server/index.js:2038, which does not use a date), so no current number is
wrong because of it. The risk is a later report that groups sales by date. The stored values were NOT changed.
Migration 26's note now says how many rows fell back to the upgrade time and that it is not a verified sale date.

**Why no restoration yet:** a listing that reaches this branch has, by construction, no confirmed offer and
no `sold_at`, so there is no recorded event to copy a date from. `sold_at` and `confirmed_at` also mean
different things (the accept route sets `sold_at` at agreement and the sale row is written later at the
buyer's confirmation), so one must never be copied into the other. A relist (`index.js:1957`) reuses the
listing id, resets `created_at` and clears `sold_at`, so an offer confirmed before the relist belongs to a
prior sale; a timestamp cutoff against `created_at` would be a guess about origin and is not used.

**Safe design, to be approved before any change:** add a `sales.confirmed_at_source` column (NULL, never
defaulted to a claim). Writers set it explicitly: `handover` (buyer confirm route), `seller_sold_button`
(index.js:1934), `listing_sold_at` only where migration code copies a `sold_at` that is itself recorded for
that cycle, `upgrade_time` for the migration 26 fallback going forward. Existing rows stay NULL = unknown, and
nothing marks them `upgrade_time` after the fact, because nothing stored distinguishes them from a real
row written at the same second. A pre-existing NULL `sold_at` stays NULL.

## 11. Sale price: non-numeric legacy amounts became a priced zero - CORRECTED by migration 29

**What happened:** migration 25 copied `CAST(ROUND(o.amount * 100) AS INTEGER)`; SQLite reads text with no
number in it as 0, so a confirmed handover whose offer `amount` was text like 'abc' or '' was recorded as a
sale at price 0 with source 'accepted_offer'. Migration 26 only repairs new rows and duplicate listings, so
existing rows stayed. Measured on a synthetic version-24 shape through the chain (before 29): all six
rows came out 0 / 'accepted_offer'.

**The correction (migration 29, forward, data only):** reset to NULL / 'unrecorded' a sale that is priced 0
from 'accepted_offer' and whose originating offer stores an amount that is not a well-formed number. The
grounds, each measured: every supported legacy schema declares `offers.amount REAL` (initial commit
`server/db.js`; `tests/fixtures/legacy-v1.0.10.sqlite` says `amount REAL NOT NULL`, and its two rows measure
`typeof(amount) = real`), so REAL affinity stores a number written as text as a number and only a value that is
not a well-formed number stays TEXT; and the stored text must also fail a plain-decimal test
(`/^[+-]?(\d+(\.\d*)?|\.\d+)$/` after trimming). A digit inside a text value is NOT proof of a price: '0abc'
is corrected like 'abc' and ''. Kept and counted, never changed: a genuine numeric zero, any non-zero price, and a
plain-decimal text zero such as '0.00' if some other shape stores it as text. Provenance is checked: the offer
must belong to the sale (the sale names it and the offer's `listing_id` equals the sale's), otherwise the row is
counted as unresolved and left alone. Only `price_minor` and `price_source` are written - no date, buyer, seller
or offer reference. Covered by `tests/sale-chain-legacy-price.test.mjs`.

**Upgrade gate (stated 19:21):** the `unresolved` count in migration 29's note is a release blocker, not a
statistic. If it is not 0 on a database being upgraded, those rows must be reviewed by a person before release:
nothing else in the chain flags them, and each keeps a stored 0 that the seller's totals count.

**What the provenance check proves and does not prove.** It proves: the sale row claims a price from an
accepted offer; it names an offer that still exists; that offer's `listing_id` equals the sale's; and the offer's
stored amount is TEXT that is not a plain decimal, which in a REAL-affinity column means it was never a
well-formed number. It does NOT prove that the offer belongs to the same sale cycle as the sale row: `repost`
(`index.js:1957`) reuses the listing id and keeps the old offers, so an offer of a prior cycle carries the same
`listing_id` (item 12). It does not check that the offer's seller and buyer match the sale row's, and it does not
require `buyer_confirmed_at`. None of those change the price conclusion - the 0 came from that offer's unusable
amount whichever cycle it belongs to - but they are why the check is not a proof of which sale the row records.

**Related, also fixed:** migration 26 rounded fractional piastres using the live `MONEY_COLUMNS` list from
`server/money.js`, so what it did depended on when a database was upgraded. It now has its own frozen eight-entry
list, the way migration 12 does.

## 12. A relisted listing can never record a second sale (OPEN, no code changed)

**What:** `POST /api/listings/:id/repost` (`server/index.js:1957`) puts a sold listing back to `active`, clears
`sold_at`, resets `created_at`, and keeps the listing id. It does not delete the listing's offers, and it does not
touch its sale row. `sales.listing_id` is UNIQUE (migration 25) and the buyer-confirm route writes with
`ON CONFLICT(listing_id) DO UPDATE ... WHERE sales.price_source='unrecorded' AND excluded.price_source='accepted_offer'`
(`index.js:2505-2509`). So after a listing is sold once with a price and reposted, a second sale writes nothing:
the old row stays, with the old price, the old buyer and the old `confirmed_at`. The seller's totals keep counting
the first sale and never see the second.

**Why it matters for this work:** it is the same family as items 10 and 11 - a stored money or date value that
looks recorded and is not. It also means "one sale row per listing id" is not "one sale row per sale".

**Measured on synthetic records (this session), through the real routes on a freshly seeded server:** listing at 5,000 -> buyer A offers 3,500, seller accepts, buyer confirms -> `sold_count` 1, `sold_total` 3500. Repost -> 200, listing `active`. Buyer B offers 4,000, seller accepts, buyer confirms -> **200 `{"ok":true,"confirmed":true}`**, listing ends `sold`, and `sold_count` stays 1 with `sold_total` staying 3500 (`sold_unknown_price` 0). So the product tells the second buyer the deal closed, marks the listing sold, and records no sale: the seller's revenue understates by 4,000 and the row still names the first buyer and the first price. It does not replace one sale with another - it keeps the first and silently drops the second. This is a revenue defect today, separate from date provenance.

**Second failure mode, measured: the unrecorded first sale is OVERWRITTEN, not dropped.** Listing at 6,000 -> seller
presses اتباع (sale row written `unrecorded`, `sold_total` 0, `sold_unknown_price` 1) -> repost 200 -> buyer offers
4,000, seller accepts, buyer confirms 200 -> `sold_count` 1, `sold_total` 4000, `sold_unknown_price` 0. The first
sale's row was rewritten in place: its price, buyer and `confirmed_at` now describe the second sale. So a priced
first sale silently drops the second (measured earlier), and an unpriced first sale silently becomes the second.
Both lose a sale; the second also destroys the evidence of the first.

**Refined explicit-cycle design (not implemented; same-ad reposting kept).** A cycle token, not a count:
`listings.sale_cycle` and `sales.sale_cycle` and `offers.sale_cycle`, with `UNIQUE(listing_id, sale_cycle)`
replacing `UNIQUE(listing_id)` and a partial unique index keeping one legacy row per listing. A repost mints
`MAX(sale_cycle)+1` for that listing, so the token's only claim is "a different sale cycle", never "the Nth sale".
Legacy rows get a sentinel `0` = untracked: the measured drop means a listing may already have lost sales, so no
historical row may be labelled the first sale, and nothing is fabricated. Old chat, links, favourites, views and
images keep working because they are keyed by `listing_id`, which reposting never changes. An old offer cannot
affect a new sale because each offer is stamped with the cycle it was made in, and a confirmation is refused when
the offer's cycle is not the listing's current one - a stored stamp, not a timestamp cutoff. A retried confirmation
is safe: the sale is keyed by (listing_id, sale_cycle), the write is an insert that does nothing when the key
exists, a repeat for the same offer returns the existing row as already confirmed without touching
`deals_completed`, and a different offer in the same cycle is refused rather than overwriting. The seller button
writes the current cycle, so its unrecorded row can still be filled by that cycle's buyer confirmation and by
nothing later.

**Two boundaries of the cycle design (analysed, not built).**

*An active legacy listing with a pending negotiation at upgrade - the default.* Untracked legacy offers stay visible
with their original data and cannot transact. No exception is made for "the listing has no sale row": the presence or
absence of a sale row proves neither an offer's cycle nor who proposed it, and item 9 already records that no stored
fact says who wrote a legacy row. So at upgrade `offers.sale_cycle` and `listings.sale_cycle` stay untracked for
everything that exists, and nothing is stamped, closed, declined, hidden or notified.

What an untracked offer may and may not do: it is shown in `/api/my/offers` and in its chat thread with its status,
amounts and timestamps exactly as recorded, marked "untracked - cannot transact". Accept, counter and confirm are
refused with a clear message, because none of them can be tied to a cycle or to a proposer from stored records.
Read-only: every action is refused, withdraw and decline included. If who proposed a row cannot be established,
then "the proposer may withdraw" and "the responder may decline" are the same inference as "someone may accept", and
a row whose direction is unknown must not be acted on by either side. The row stays visible in place, with its
original status, amounts and timestamps, marked untracked, and it is never closed by anyone. Nothing is granted on
inference and no notification is added.

*How a fresh negotiation starts before any repost.* Offer creation stamps the listing's tracked cycle at write time,
and mints a cycle for the listing if it has none - a new fact recorded when it happens, not a claim about the past.
The legacy sale row, if any, keeps the untracked sentinel, so the fresh sale lands on a different key and cannot
collide with it. The pending-offer guard is what would otherwise block this: `POST /api/listings/:id/offers` returns
409 "you already have a pending offer" when the buyer has any `pending` / `counter_pending` row on that listing, and
an untracked legacy row would keep the same buyer stuck forever - and, being read-only, they could not clear it
themselves. The design therefore scopes that guard to the listing's CURRENT tracked cycle: it blocks only when the
buyer already has a live offer in that cycle, and an untracked row does not count. The accept path is scoped the
same way - it closes only live offers of the current tracked cycle, never an older cycle's and never an untracked
row. The untracked rows are neither mutated nor hidden; they stop standing in the way, and the buyer can offer
again immediately, without a repost and without touching their old row.

*An offer sent while a repost is happening.* Both requests are single SQLite transactions, so they serialize; there
is no interleaving inside either. Offer first: it is stamped with the old cycle, and the repost - in its own
transaction - closes the previous cycle's open offers with a notification, so the buyer learns the ad was relisted
rather than holding an offer whose accept would be refused. Repost first: the offer is stamped with the new cycle and
behaves normally. The stamp is read inside the same transaction as the insert, and accept, counter and confirm each
re-check the stamp inside their own transaction.

*What stays visible or allowed on an old offer.* Visible: always - `/api/my/offers` and the chat thread are keyed by
listing, not by cycle, so the row keeps its status, amounts and timestamps and the old conversation stays in place.
Allowed: withdraw by the proposer and decline by the responder, because neither creates money nor changes the
listing. Refused once the offer's cycle is not the listing's current one: accept (it would set the listing sold and
close the current cycle's other offers), counter, and confirm (it writes or rewrites the sale). Today the respond
route only acts on `pending` / `counter_pending` and accept requires the listing `active`, which is why an old offer
can be accepted after a repost at all - the cycle stamp is the missing check.

**Cycle identity across the whole product (design, not built).** Three places must carry it, not one:
`sales.sale_cycle`, `offers.sale_cycle`, and `listings.sale_cycle` as the listing's live cycle. Every writer is
scoped to it, or a writer becomes the next way a sale is lost:
 - *Buyer confirm* writes the sale for the offer's cycle and only when that equals the listing's live cycle.
 - *Direct mark-sold* (`POST /api/listings/:id/sold`) is transaction-safe when there is no offer: inside one
   transaction it mints a cycle for the listing if it has none, sets the listing's live cycle to it, and writes the
   unrecorded sale row on that cycle. A listing with no offer therefore records a sale immediately, and a second
   press in the same cycle finds the row already there.
 - *A later confirmation* may take over a placeholder only when a stored link proves it is the same deal, and
   the default is NO takeover for an unlinked sale. A cycle token alone proves "same cycle", not "same
   transaction", and an unlinked placeholder is exactly where that proof is missing. Two shapes follow:
   *Mark-sold with a buyer named* (`POST /api/listings/:id/sold` with `buyer_id`) already writes a stored link -
   an `offers` row with `status='accepted'`, `handover=1`, created inside the same transaction, whose id the route
   returns as `handover_offer_id` - so the sale row can carry `offer_id` = that row, and the buyer's confirmation
   of that same offer is demonstrably the same deal, in the same cycle, by a stored id. *Mark-sold with no buyer*
   writes a sale with `offer_id` NULL, and nothing links it to any offer: no confirmation may take it, ever, and
   the flows stay mutually exclusive within the cycle - the seller's unlinked sale stays unrecorded and a second
   buyer's offer in that cycle is refused rather than converting it.
 - *Live-offer counts* (the pending guard on `POST /api/listings/:id/offers`) and the *closing of other offers* on
   accept are scoped to the current cycle, never to all cycles.
 - *UI actions* follow the same rule: accept, counter, confirm, withdraw and decline are offered only for rows in the
   current cycle; untracked and older-cycle rows render read-only with their original data.

**The user-visible legacy limitation.** An offer that is `accepted` but not `buyer_confirmed_at` at upgrade is
untracked, so it cannot be confirmed: no sale row will ever be written for that deal, and the seller's totals will
not include it. The row stays visible with its agreed amount, so the price is not lost, but the money is not counted.
The screen must say that plainly - "this deal predates sale tracking and cannot be completed in the app". Mark-sold
is NOT a workaround: accepting the offer already set the listing to `sold`, and `POST /api/listings/:id/sold` refuses
with 400 "already sold", so the seller cannot record it that way without first reposting - which would mint a new
cycle and still not record the old deal. Carrying the agreed amount into a new row would invent a price for a sale we
cannot tie to a cycle, so it is not proposed. If the owner wants those deals recorded, that is a decision: either a
reviewed manual entry with its own provenance, or accepting that they stay out of the totals.
The same applies to an `accepted` offer whose buyer never returns: it stays visible, never transacts, and is never
silently closed.

**Smallest meaningful test set (6):** (1) sell 3,500 -> repost -> sell 4,000 records two rows, total 7,500, count
2, first row byte-identical; (2) retried confirmation of the same offer adds no row and does not move
`deals_completed`; (3) an offer stamped with a previous cycle is refused after a repost, no row, listing not left
sold; (4) a v28-shaped database with one sale row upgrades to legacy sentinel 0 with no fabricated rows and the
unique index still refuses a second legacy row for that listing; (5) structural: the unique index on
(listing_id, sale_cycle) and the partial legacy index exist and reject duplicates; (6) the measured journey above
as the acceptance case, in both its priced and unpriced first-sale forms.

**What the product already has (read, not inferred):** two different actions. `POST /api/listings/:id/repost`
(`index.js:1957`) revives the SAME ad (keeps its id, views, favourites, chats, images, price history) and is offered
in the UI only for `sold` or `hidden` listings (`web/src/pages/My.jsx:185`). `POST /api/listings/:id/duplicate`
(`index.js:1669`) publishes a NEW ad with a new id, copying title, price, images and a price-history row, and the UI
has its own button for it (`my.dupTitle` "انسخ الإعلان"). So "revive the same ad" and "publish a copy" are already
separate features, and repost-as-new-listing would collapse them.

**Smallest options, no implementation:**

*A. Refuse, do not lie (no schema change).* Repost returns 409 when the listing already has a sale row, pointing at
the existing duplicate button; the buyer-confirm route returns 409 instead of 200 when a priced sale row already
exists for that listing. Preserves the first sale untouched. Old links keep working (the ad stays sold). Offers,
chats, favourites, views and images stay on the old ad. Duplicate confirmations: the same offer twice is already
409; a different offer after a sale becomes 409 instead of a false success. Cost: a seller who wants to sell the
same item again publishes a copy, so the new sale starts with no views and its chat is on the new ad. It also makes
the seller-button row safe to fill later in the same cycle, because no repost can happen after a sale row exists.

*B. An explicit sale cycle (schema).* `listings.sale_cycle` (default 1) bumped by repost, `sales.sale_cycle`, and
`UNIQUE(listing_id, sale_cycle)` replacing `UNIQUE(listing_id)` - which means rebuilding `sales` the way migration
26 rebuilt it, with the same before/after count guard. Existing rows get cycle 1, which is a fact rather than a
guess: today a second row can never be written, so every existing sale row is its listing's first. Old links,
offers, chats and history are unchanged, and each cycle's sale row names its own offer and buyer. Duplicate
confirmations stay 409 per offer; a second offer's confirmation in the same cycle is then an explicit decision
instead of a silent drop. Cost: a table rebuild, a column on `listings`, three writers to update, and tests - the
same class of risk as 26.

*C. Repost publishes a new listing.* Effectively makes repost equal duplicate. Old links resolve to the sold ad,
offers and chats stay on it, views and favourites start from zero. Duplicate confirmations are solved by
construction. But it removes a distinction the product already ships, and sellers lose the continuity repost
currently gives them (their chats and favourites on that ad).

**Recommendation:** A now - it is small, preserves the first sale, stops the false success, and needs no data
semantics change; then B when the date-source decision is taken, since both need the same notion of a sale cycle.
C is not compatible with what the product already offers as two separate buttons.

**Acceptance case (the measured journey):** listing at 5,000 -> buyer A offers 3,500, seller accepts, buyer
confirms -> sale 1 recorded at 3,500. Repost -> either 409 (A) or a new cycle (B). Buyer B offers 4,000, seller
accepts, buyer confirms -> either 409 and the listing not left falsely sold (A), or a second sale recorded at
4,000 (B). In both: sale 1 unchanged, seller totals equal the recorded sales, and a repeated confirm of the same
offer still 409.

**Not changed.** Fixing it means deciding what identifies a sale cycle (a new sale id per cycle, or a cycle column),
which is the same decision item 10's `confirmed_at_source` was going to carry, and the owner has ruled out a new
column for now. Recorded so it is not lost.

### Implementation-ready plan for the cycle (reviewed, not started)

**Migration 30, data-free:** add `listings.sale_cycle INTEGER` NULL, `offers.sale_cycle INTEGER` NULL, `sales.sale_cycle
INTEGER` NULL, all NULL = untracked; rebuild `sales` to swap `UNIQUE(listing_id)` for `UNIQUE(listing_id, sale_cycle)`
plus a partial unique index `ON sales(listing_id) WHERE sale_cycle IS NULL`, with the before/after count guard
migration 26 already uses. No value is assigned to any existing row - no ordinal, nothing inferred from `status`.

**Lazy minting (inside the caller's transaction):** `mintCycle(listing)` returns `listings.sale_cycle` if set, else sets
it to `COALESCE((SELECT MAX(sale_cycle) FROM sales WHERE listing_id = ?), 0) + 1`. Called by offer creation, by
mark-sold without an offer, and by repost-from-sold. A legacy row can never collide with a minted token.

**Writers, each scoped:**
1. `POST /listings/:id/offers` (index.js:2350): mint, insert the offer with the token; the duplicate guard counts only
   live offers whose `sale_cycle` equals the listing's live cycle, so an untracked row never blocks a fresh offer.
2. `POST /offers/:id/respond` (index.js:2391): accept, decline, counter and withdraw all require a tracked offer on the
   listing's live cycle; otherwise 409 "legacy offer - read-only". Accept closes only live offers of that same cycle.
3. `POST /offers/:id/confirm` (index.js:2484): same requirement; writes the sale on the offer's token; the upsert's
   takeover clause becomes `WHERE sales.price_source='unrecorded' AND sales.offer_id = excluded.offer_id`, so only the
   stored handover link can be completed and an unlinked placeholder is never taken.
4. `POST /listings/:id/sold` (index.js:1897): mint; with `buyer_id` it creates the handover offer (stamped) and writes
   the sale with `offer_id` = that offer; without `buyer_id` it writes `offer_id NULL`; both on the minted token, price
   unrecorded. A repeat in the same cycle returns 200 `{already:true, sale_id}` and rewrites nothing.
5. `POST /listings/:id/repost` (index.js:1957): branch on the prior status inside one transaction. From `sold`: mint a
   new token (current + 1, or 1 when untracked), set active, clear `sold_at`, reset `created_at`, leave offers alone.
   From `hidden`: restore to active on the SAME token, so live negotiations stay live. Already active: the RENEW
   action - it refreshes `created_at` and clears `stale_notified` (that is what the stale sweep asks the owner to do)
   and advances no cycle, so a double press renews twice and still belongs to the same sale cycle.

**Reads and UI:** `/api/my/offers` and the chat return each offer's token and a derived `actionable` flag (tracked and
equal to the listing's live cycle); the web offers page renders actions only when actionable and shows the rest
read-only with a marker. `/api/admin/stats` (index.js:2759) splits `offers_pending` into the actionable count and a
separate legacy/untracked count, so the number a moderator acts on stays honest. Notices unchanged - no new notify and
no changed text. Expo has no offers UI at all, so nothing here assumes web parity.

**Acceptance cases (synthetic, functional):** (1) priced first sale, repost, second sale at a different price -> two
rows, totals sum, first row byte-identical; (2) unpriced first sale by اتباع, repost, second sale -> first row stays
unrecorded and untouched, second recorded, unknown count 1; (3) repeated mark-sold in one cycle -> 200 already, one
row, no rewrite; (4) repeated confirm of the same offer -> 409, no row, `deals_completed` unchanged; (5) confirm after
an unlinked mark-sold in the same cycle -> 409, row untouched; (6) mark-sold with a buyer -> sale linked to the handover
offer, buyer confirm prices that same row; (7) v28-shaped database with an untracked sale row and an untracked pending
offer -> both NULL after upgrade, offer read-only, a fresh offer from the same buyer accepted, new sale on a distinct
token; (8) hidden restore keeps the token and live offers actionable; (9) two reposts in a row advance one token only;
(10) admin stats show untracked rows outside the actionable pending count.



## v30 cycle identity: what the token does and does not protect

`expected_cycle` is a three-state precondition on `POST /listings/:id/sold` and `POST /listings/:id/repost`:

| what the request carries | meaning | behaviour |
| --- | --- | --- |
| the field is **absent** | a caller that does not track cycles | the status guards only, as before v30. Compatible, and **not protected** against a cross-cycle stale request: an old mark-sold replayed after a relist is refused only because the listing is sold, and an old repost replayed after a relist will advance it again |
| the field is present and **null** | "I am looking at an ad that has no cycle yet" | the write proceeds only while the listing still has no cycle. A page opened before the first sale is protected |
| the field is a **number** | the cycle the caller believes it sees | the write proceeds only while the listing is on that cycle, else 409 `listing changed, reload` |

The first-party web clients always send the field: `My.jsx` (اتباع and إعادة نشر) and `Listing.jsx` (اتباع) send
`expected_cycle: listing.sale_cycle ?? null`, and `/api/my/listings` cards carry `sale_cycle` so the page has a value
to send. The absent case is kept on purpose: enforcing the field would be a breaking API change, and the decision
(2026-12-10) was to keep it compatible and document the gap instead of enforcing it.

**Same-cycle repost ambiguity (recorded, not fixed).** The token names the *cycle*, not the *sale*. A repost request
whose `expected_cycle` equals the listing's current cycle cannot be told apart from a legitimate repost: if a page was
loaded after the relist but before the sale, its "repost" is indistinguishable from the seller's real intent, and it
will advance the cycle. The same is true of two different sellers' tabs looking at the same sold listing. The token
answers "which sale cycle", never "which page" or "which request".

Assessed options, none implemented in this batch:

1. **State revision.** One monotonic `revision` integer on `listings`, bumped by every write that changes sale state
   (mint, sale write, repost, status change), sent by the client alongside `expected_cycle`. A repost then has to name
   the exact state it saw, which closes the same-cycle case for both routes with one mechanism. Cost: one column, one
   bump in each write path, the same absent/null compatibility question as above, and a client change.
2. **Stable request identity.** A per-action idempotency key (a uuid minted when the page renders the button) stored
   with the sale/repost row. This makes a retry replay the stored outcome instead of re-acting - it fixes *retries*,
   not *staleness*: an old page's key was never used, so it is still a fresh request.
3. **Per-sale precondition.** Send the id of the sale row the page shows, not the cycle. Narrower than (1) and enough
   for repost specifically, but it does not cover status changes that are not sales.

(1) and (2) are additive and answer different questions; (1) is the one that closes this gap. Recorded here so the next
batch can pick it up with the trade-off visible.

**Hidden restore, corrected.** The owner cannot repost a hidden listing: `403 under moderation` is the existing
red-team rule and stays. The restore-on-the-same-token path is the admin's. The seller's own page no longer offers
«إعادة نشر» on a hidden ad, because the server refuses it every time.

### What the full eligible run caught (2026-12-10, 111/111)

The first full pass found three regressions the targeted runs could not see, all fixed before the second pass:

1. `tests/retention.test.mjs` - migration 30 created an index on `offers` without checking the table exists, so any
   database built from a narrow fixture (retention builds one with no `offers` table) failed to migrate at all. Now
   guarded by `hasTable(db, 'offers')`, exactly like the other migrations that touch optional tables.
2. `tests/stale.test.mjs` - the "old ad" reminder is cleared by reposting an ACTIVE ad, and the first version of the
   new `/repost` treated an active ad as a no-op, so renewing stopped clearing the flag. Active now renews (refresh
   `created_at`, clear `stale_notified`) and still advances no cycle.
3. `tests/on-conflict-targets.test.mjs` - that test pins the confirm route's conflict target against a live unique
   index; the target moved from `listing_id` to `(listing_id, sale_cycle)` with migration 30 and the test now pins
   the pair. The guarantee is unchanged: an `ON CONFLICT` with no unique index behind it fails at runtime.

### Two flags, because "current cycle" and "can still move the deal" are different questions (2026-12-10, after review)

A direct mark-sold on a listing that already has a pending offer shares that offer's cycle: `mintCycle` returns the
cycle the offer minted, so the cycle alone said "current" while the ad was sold. The reads therefore return two flags:

| flag | means | what it unlocks |
| --- | --- | --- |
| `respondable` | the row belongs to the listing's current tracked cycle | decline, withdraw, and confirming receipt of an accepted deal (the ad is sold by definition at that point) |
| `actionable` | the same, **and** the listing is `active` | accept and counter, the two actions that move a live deal |

The web offers page and the chat card both read them: a pending offer on a sold ad shows decline/withdraw and no
accept/counter, and the read-only label says the deal is older, not that it is under moderation. `/api/admin/stats`
counts `offers_pending` only on `active` listings, so a moderator's queue is offers they can actually move. Decline
and withdraw keep working on a sold ad on purpose: closing a negotiation whose ad just sold is what they are for.

The buyer confirmation checks its state once, inside its write transaction (cycle, accepted, not already confirmed),
so a retry is refused there and the sale row and both deal counters stay exactly as the first run left them. The
sold-repost branch asserts its conditional UPDATE changed exactly one row; a repost that matched nothing answers 409
instead of reporting a cycle the listing never took.

Still open, unchanged: the omitted-precondition case and the same-cycle request identity (see above).

## 13. The app signs itself out when the API is briefly unreachable - FIXED 2026-12-10, mobile

`mobile/rn/src/auth.tsx` restores a session by calling `GET /api/me` with the stored token. Any failure of that call -
including a 503, a timeout, or no network at all - runs the same `catch` that treats the session as invalid: it clears
the access token, the refresh token and the stored phone, so the next screen asks for a phone and a new code.

Measured on 2026-12-10 while checking the offers screen's error state: with only `GET /api/my/offers` returning 503 the
screen shows its retryable error and recovers, but with the whole API down (503 on every route) the same session lands
on «مسجلتش دخول» instead - the boot call fails first and the session is deleted before any screen renders. The person
has to sign in again with a new OTP code even though their refresh token was still valid.

This is the same busy/offline split that `src/api.ts` already documents for uploads (no `navigator.onLine` /
NetInfo, so "the server is busy" and "you are offline" arrive as one opaque failure), now with a consequence that is
worse than a wrong sentence.

**Fixed, in three places, on 2026-12-10:**

1. `api.ts`: `refreshSessionResult()` answers `ok` / `rejected` / `unavailable`. Only a 401 or 403 **on the refresh
   exchange itself** ends the session; a dead socket, a 5xx, a 429, or a 200 without a usable pair is `unavailable`,
   which keeps both tokens. `authed()` turns `unavailable` into `ApiError(0, 'unreachable')` instead of handing back
   the 401 it happened to receive, so the caller cannot read "we could not check" as "you are signed out".
2. `src/session.ts` (new, no React, no react-native): `restoreSession()` is the startup check. Nothing is unlocked
   until the server answers; a failure that is not a rejection returns `unverified` and leaves the keychain alone;
   only 401/403 calls `forgetSession()`. `persistRotatedTokens()` is the handler that writes a rotated pair.
3. `auth.tsx`: a fourth state, `unverified` (no user, credentials kept) plus `retry()`. Every screen that had a
   signed-out branch renders `components/SessionRetry.tsx` first: «مش قادرين نتأكد من جلستك دلوقتي» with one button.
   The offers screen's state comes from `offersScreenState()` in `offers-view.ts`, which cannot answer `list` while
   the session is unverified, so no offer row and no accept/decline/withdraw/confirm exists in that state.

Also found and fixed while testing it: `api.signOut()` sent no `refresh_token`, so `/api/auth/logout` deleted the
session row and left the device's refresh token alive for its full life - a sign-out the device could undo on the next
launch. The token now travels with the call and the server revokes it (`mobile/rn/tests/session.test.mjs`, proven by
reverting the line: the signed-out token mints a new session, 200 instead of 401).

**Follow-up, same day: work that started under one session may not write under another.** Three layers, because a
guard in the component alone cannot stop a stale operation from persisting or clearing credentials:

| where | guard | what it stops |
| --- | --- | --- |
| `api.ts` `authEpoch` | bumped by `setAuthToken`; a token exchange records it and answers `superseded` if it moved | a refresh that lands after a sign-out or a switch writing memory tokens, calling `onTokens`, or answering as a session |
| `session.ts` `generation` | bumped by `beginSessionChange()` (sign-in) and by `forgetSession()` (sign-out); `restoreSession` records it | a startup check that lands after a sign-out or a switch returning `authenticated` |
| `session.ts` `persistRotatedTokens(store, currentRefresh, currentToken)` | writes only while the pair is still the session in memory, one write at a time, and after a write that outlived its session it puts the store back to what the session now is (the new account's pair, or nothing) | a late rotation repopulating the keychain after the person signed out, or leaving the previous account's token where the new account's session is |
| `session.ts` `adoptSession()` | a sign-in moves the generation **before** its keychain writes, not after | a startup check landing while a sign-in is still writing returning `authenticated` for the account that was just replaced |
| `api.ts` `readPrivate()` | records `authEpoch` around a private read and answers `superseded` if it moved; the three private screens drop that answer instead of rendering it | the previous account's offers, conversations or thread painting on the new account's screen |
| `auth.tsx` `restore()` / `refresh()` / `signOut()` | compare the generation again before any `setState`; sign-out moves it before the server call | the screen applying a result the layers above already rejected |

Measured with the shipped modules and a proxy holding the calls open: a check in flight when sign-out happens returns
`superseded`, the store stays empty, memory stays empty and reopening is signed out; a check in flight when another
account signs in returns `superseded` and the other account keeps its tokens; an exchange in flight when sign-out
happens answers `superseded` and neither memory nor the keychain gets the rotated pair; the same with a switch. Five
revert-and-run bites prove each layer (removing any one fails 1-2 assertions).

**Mid-session, verification lost versus a network error.** `api.ts` fires `onSessionUnverified` in exactly one place:
a call was refused with a 401 *and* the renewal could not be verified. A connection that never reaches the server
throws a plain network error and fires nothing. The app raises `stale`, which keeps `user` (the credentials are not
erased) but hides private screens - offers, account, messages, the chat thread - behind the retry card until a retry
confirms the session again. Rendered proof: `/downloads/rn-session-stale-390.png` (card, zero offer rows, token still
in localStorage) and `rn-session-stale-restored-390.png` (the same three rows after the retry).

**What a keychain write and a screen read can still do after the session moved.** Both were measured, not assumed. A
device keychain write cannot be cancelled once it starts, so a rotation that was already writing when the person signed
out left `access-a-rotated` in the store after the sign-out, and one that was writing when another account signed in left
the previous account's pair there - the next launch would have restored the wrong session. A private read that landed
after a switch handed back the previous account's rows. Both are now closed: the rotation handler repairs the store to
the current session after any write that outlived it, and every private read goes through `readPrivate()`, which answers
`superseded` once the session changed. Four revert-and-run bites prove them: removing the repair fails 2 assertions,
moving the adoption's generation bump after its writes fails 2, removing the read check fails 1, and taking one screen
back off the guard fails 2 (source-level assertions in the same suite).

Covered by `mobile/rn/tests/session.test.mjs` (83 checks, real server, synthetic data, a proxy that fails the way a
phone's network does, plus a keychain stand-in whose write can be held open). Not covered: the rendered card on a real
device (no simulator here; the web export was checked at 390 px), and the timing of a real `expo-secure-store` write on
iOS or Android - the race is reproduced with a stand-in store, which shows the code is correct when a write is slow, not
how slow the real one is.

**One limitation stands, and the app does not promise otherwise.** Local sign-out is immediate: the tokens, the phone
and the cached private screens are gone from the device the moment the person taps it. Server-side revocation is not
guaranteed to happen on reconnection: there is no queued revocation, so the refresh token is revoked only if a later
call actually reaches the server. Offline for good, the token stays valid until it expires.

## 14. The offer card in a chat thread is not attached to the message that carried it (DEFERRED 2026-12-10, mobile)

A direct offer-to-message link needs a `message_id` on `offers` (or a message row written when an offer is sent), which
means a migration and a change to `POST /api/listings/:id/offers`. Deferred by decision: both the web page and the app
show the offer cards in the thread in time order instead, which is what the web has always done.

## 15. «إعلاناتي» in the app: the six moves, and what is not covered (2026-12-10, mobile)

The screen is the app's copy of the web's `My.jsx` `MyListings()` and asks the same endpoints, with no server change:
`GET /api/my/listings`, `PUT /api/listings/:id`, `DELETE /api/listings/:id`, `POST …/sold`, `…/repost`, `…/duplicate`,
`…/feature`. The list is split into نشط / تم البيع / مقفول from the server's own status, and a section with no rows is
not drawn.

`expected_cycle` travels with sold and repost, so a page left open across a repost is refused with 409 instead of
acting on a cycle that moved; a repeat sale (`already: true`) reads as «الإعلان ده متسجل «اتباع» بالفعل» rather than as a
failure. An edit is the same form as publish, filled through `readPrivate`; the body always carries `images`, so the
edit prefills the ad's own photos. Without that prefill, saving a title change would delete them - measured: an ad
published with one photo, its title edited, the photo still on it.

Covered by `mobile/rn/tests/my-listings.test.mjs` (73 checks against the real server on synthetic data) and seven
revert-and-run bites (sold offered on a sold ad, the cycle never sent, the list read outside the guard, delete without
asking, a repeat sale read as an error, statuses not split, the edit form forgetting the photos). Rendered at 390:
`/downloads/rn-mylistings-list-390.png`, `rn-mylistings-list-bottom-390.png`, `rn-mylistings-edit-390.png`,
`rn-mylistings-edit-save-390.png`, `rn-mylistings-delete-confirm-390.png`, `rn-mylistings-sold-390.png`.

Not covered: a real device (the web export was checked at 390 px); the OS image picker, so only the round trip of
photos that already exist is proven; and there is no undo after a delete - the server's delete is soft and every read
path filters it out, so the app has nothing to restore from.

## 16. The web has a notifications screen; the app has none yet (2026-12-10, mobile)

`web/src/pages/Notifications.jsx` exists, with its own `/api/my/notifications` call and the `nf.*` i18n keys -
preference groups for messages, offers, search alerts and listing updates, plus `nf.prefsHint` and `nf.alwaysOn`. So
notifications are not a mobile-first screen to invent: the web page is the reference for shape, wording and the
preference list. The app today has no notifications route, no unread badge and no read state.

## 17. «الإشعارات» in the app: the feed, the badge and the four groups (2026-12-10, mobile)

The screen is the app's copy of `web/src/pages/Notifications.jsx` on the site's own endpoints, with no server change:
`GET /api/my/notifications`, `POST /api/my/notifications/read` (all, or one id), `GET`/`PUT /api/me/notification-prefs`.
The four chips group kinds the way the site groups them (offers take a closed deal and a wanted match, alerts take a
saved-search hit and a price drop), and the four preference groups are the server's own `groups` list - the suite
compares them rather than trusting a copy.

Two places where the app deliberately differs from the site. The row icon is the app's icon set, not the site's emoji:
the Arabic UI font has no emoji glyphs, and the first build drew an empty box for the message and the offer. And the
site's relative time is reproduced exactly, including its UTC handling: the server's stamps carry no zone, so read as
Cairo local time an hour-old notification said «من 3 ساعة» (that reading is a bite in the suite).

Reading the feed marks it read only after the rows are in hand, so a failed load never clears the badge for
notifications nobody has seen. Nothing on the screen is optimistic except the four switches: a switch flips on
screen, is written, and is put back with the site's sentence when the server refuses.

The badge lives in one module (`src/unread-store.ts`): the tabs layout reads the feed once per launch, the account row
and the tab badge read the number, and the notifications screen sets it to zero after a successful mark-read.

Covered by `mobile/rn/tests/notifications.test.mjs` (80 checks: the rules, then a real server where an offer, a message
and a moderation notice actually ring the seller's bell) and eight revert-and-run bites. Rendered at 390:
`/downloads/rn-notifications-390.png`, `rn-notifications-filter-390.png`, `rn-notifications-prefs-390.png`,
`rn-home-badge-390.png` (the count on the «حسابي» tab), `rn-home-badge-gone-390.png`.

Not covered: a real device (the web export was checked at 390 px), and push. The badge is read once per launch and
after the feed is opened - nothing polls, so a notification that arrives while the app is open shows on the next launch
or the next visit to the screen. Delivery is the server's existing push path, which this slice does not touch.

## 18. «المفضلة» in the app: the heart and the list (2026-12-10, mobile)

No server change: `POST /api/listings/:id/favorite` is one toggle, `GET /api/my/favorites` is the same cards the
browse screen already renders, and both the card and the ad's own page carry the server's `is_favorite`.

The app had no heart anywhere before this, so the slice added both ends: a heart in the ad page's top bar (filled or
outline from `is_favorite`, hidden on your own ad, which is what the site does) and a «المفضلة» screen reached from
«حسابي». The row leaves the list only when the server answers `favorite: false`; the button is disabled while it works
and a ref guard refuses a second tap in the same frame. A saved ad that has since been sold or hidden stays in the list
and says so («اتباع» / «مش متاح دلوقتي») instead of disappearing, which is what the site shows.

Covered by `mobile/rn/tests/favorites.test.mjs` (40 checks: the rules, then a real server where two accounts save,
un-save, and cannot see each other's marks) and six revert-and-run bites. Rendered at 390:
`/downloads/rn-favorites-390.png`, `rn-favorites-after-remove-390.png`, `rn-favorites-empty-390.png`,
`rn-listing-heart-390.png`.

The heart is also on every card now - the browse grid, the home row and the featured carousel share one card
component, so all three got it at once (2026-12-10, follow-up). It is drawn signed out too, exactly as the site does,
and a tap there says «سجل دخول الأول عشان تحفظ المفضلة» and opens sign-in; an unverified or stale session draws no heart
at all. The heart moves only to the boolean the server returns, one tap at a time, and a fresh list re-seeds it but
never while a toggle is in the air. Covered by `mobile/rn/tests/favorite-hearts.test.mjs` (51 checks) and seven
revert-and-run bites. Rendered at 390: `/downloads/rn-home-hearts-390.png`, `rn-home-heart-saved-390.png`,
`rn-browse-hearts-390.png`, `rn-browse-hearts-signed-out-390.png`.

Not covered: a real device (the web export was checked at 390 px).

## 19. «البحث المحفوظ»: save from «تصفح» and run it again (2026-12-10, mobile)

No server change: `GET/POST/DELETE /api/my/saved-searches` were already there and the site's «بحوث محفوظة» tab uses
them. What the app was missing was both ends, and this slice added them.

From «تصفح» there is now a search box with its own button, and «احفظ البحث» saves whatever is in it (the site's
`br.toast.saved`). The saved row keeps the query, the category, the city and the price band, so running it puts the same
filters back on the browse screen. «حسابي» opens a «بحوث محفوظة» screen listing them newest first, each with «شغّل
البحث» and a delete that asks first; an empty list says so instead of showing a blank page.

Two things the rendered pass caught and fixed, both invisible to the unit tests: «تصفح» did not read route params, so
«شغّل البحث» would have opened an unfiltered list; and the header (search box + buttons) was inside the list's loading
branch, so it unmounted on every fetch and typing lost focus. The header is now outside the branch, and the search
field sits in its own flex row because `flex: 1` on the input pushed both buttons off the 390 px screen.

Covered by `mobile/rn/tests/saved-searches.test.mjs` (45 checks: the query/saved-search mapping both ways, the label
rules, then a real server where an account saves, lists, runs and deletes, and a second account cannot see the first's)
and six revert-and-run bites. Rendered at 390: `/downloads/rn-browse-search-390.png`,
`rn-browse-save-sheet-390.png`, `rn-saved-searches-390.png`, `rn-saved-search-run-390.png`,
`rn-saved-searches-empty-390.png`.

Not covered: a real device (the web export was checked at 390 px), and the save sheet has no way to rename a search -
the site does not offer one either.

## 20. «بروفايل البائع» + التقييم بعد صفقة مقفولة (2026-12-10, mobile)

No server change: `GET /api/users/:id/ratings` already answers with the ratings and the same `sellerSummary` every ad
carries, `GET /api/listings?seller=:id` already filters, and `POST /api/ratings` already refuses a rating without a
closed deal (403) and a second rating on the same ad (409). The app had the summary on the ad page and nothing else.

What shipped: a seller page reached by tapping the seller card on an ad - name, trust and verified marks, the stars
and the average with its count, the response and activity buckets in the site's own words, governorate, completed
deals, active ads, member-since, then that seller's active ads as the same cards the browse screen uses, then the
ratings newest first with the rater's name and the words they wrote. And the rating itself: on an ad the server says
`can_rate` for, «⭐ قيّم تعاملك مع البائع» opens a sheet with five stars (default 5, whole 1..5), an optional comment
cut at the server's own 500 characters with a live counter, and a save that is disabled while it is in the air. Every
answer the server can give is said out loud - 409 «قيّمت البائع ده على الإعلان ده قبل كده», 403 «التقييم بعد ما الصفقة
تتقفل بس». A rating already given replaces the button with «تقييمك: ★★★★☆», so nobody taps into a 409 the app could
have predicted.

Covered by `mobile/rn/tests/seller.test.mjs` (84 checks: the stars rounding, the activity and response buckets, the
member-since wording, who may rate, every error answer, then a real server where a stranger is refused, a deal is
closed offer -> accept -> confirm, the rating lands, a second one is refused, and two ratings on two ads average
correctly) and eight revert-and-run bites. Rendered at 390: `/downloads/rn-seller-390.png`,
`rn-seller-ratings-390.png`, `rn-listing-rate-sheet-390.png`, `rn-listing-rate-filled-390.png`,
`rn-listing-rate-saved-390.png`, `rn-seller-no-ratings-390.png`.

Not covered: a real device (the web export was checked at 390 px). The seller page has no way to report or block from
there yet - that is the small-gaps slice.

## 21. Arabic counted nouns: the app now counts properly, the web still does not (2026-12-10, mobile)

Arabic does not glue a number to a noun. Zero is a sentence, one is a singular, two is a dual with no digit in it,
three to ten take a plural, and eleven and up go back to the singular. The app was writing `${n} إعلان` and
`${n} تقييم`, which reads «3 إعلان» and «0 إعلان» - wrong to anyone who speaks the language.

The app now has one function for it, `mobile/rn/src/arabic-count.ts`, with a catalogue per noun («إعلان واحد»,
«إعلانين», «3 إعلانات نشطة», «11 إعلان نشط», «مفيش إعلانات نشطة»), and every screen that counts something goes through
it: the browse result count, the ad page's views and the seller's completed deals, the seller profile's active ads and
rating count, «عضو من …» (days, months, years), and the notification ages. A source sweep in
`mobile/rn/tests/arabic-count.test.mjs` fails the build if any screen goes back to gluing an interpolation onto one of
those nouns.

**The web has the same mistake and was not touched** (`web/src/pages/*`: `${n}` next to «إعلان» / «تقييم» / «مشاهدة»).
It is the reference for shape and wording, so fixing it there is a separate change with its own review.

Covered by `mobile/rn/tests/arabic-count.test.mjs` (239 checks: every shape, non-count numbers, every catalogue entry
left as a finished phrase, and the source sweep) and six revert-and-run bites.

## 22. «تحقق الموبايل» (2026-12-10, mobile)

No server change: `POST /api/me/verify/start` and `/confirm` were already there, with a hashed four-digit code, a
ten-minute life, five attempts, three codes per ten minutes, and a demo build that shows the code on screen. The app
had the two API calls and no screen.

What shipped: a «تحقق الموبايل» screen reached from «حسابي», with the same three faces the site shows - ask for a code,
type the code, or the verified badge. The demo code is shown and labelled DEMO, the code field takes four digits only,
the confirm button stays off until four digits are there and while a call is in the air, and every answer the server
can give is said in words: wrong code, expired code, already verified, too many codes, too many tries. Verifying
refreshes the session, so the badge appears on the account row and on the seller summary other people see.

Covered by `mobile/rn/tests/verify.test.mjs` (56 checks: which face shows, the code cleaning, every error answer, the
code's life in the app's counted-noun form, then a real server where a PIN account asks for a code, has a wrong code
refused, verifies with the right one, is refused a second time, and a fourth code request is rate limited) and six
revert-and-run bites. Note for whoever writes the next test: an OTP sign-in already proves the number, so it lands
verified - a PIN sign-up is the account that still has a number to prove.

Not covered: a real device (the web export was checked at 390 px); real SMS delivery, which the demo build does not do.

## 23. «اطلبها» - the wanted board (2026-12-11, mobile)

No server change: `/api/wanted`, `/api/my/wanted`, `POST /api/wanted/:id/close` (a toggle), `DELETE /api/wanted/:id`
and `POST /api/wanted/:id/offer` were all there. The app had no screen for any of them.

What shipped: a board reached from «حسابي». A buyer posts what they are looking for with a category, an optional
ceiling and a governorate; a seller answers with one of their own active ads. The post sheet takes a title of three
characters, a category, a budget of digits only (empty means «من غير سقف»), a governorate and details. The offer sheet
lists only the seller's active ads, and says so when there are none. The owner sees the state of their own post with a
close/reopen button and a delete button; everyone else sees the answer button. Every answer the server can give has a
sentence: too short or no category, the post closed under your feet, someone else's ad, an ad that is not active,
a failure. The line under the intro counts open requests through `countAr` («مفيش طلبات»، «طلب واحد»، «طلبين»,
«3 طلبات»).

One thing the board had to solve on the app side: the public list carries open posts only, so a post the owner closed
disappeared from the screen entirely and the «افتحه تاني» button could never appear. The screen now reads the owner's
own posts back from `/api/my/wanted` and keeps their closed ones at the top, while the intro counts open ones only.

Covered by `mobile/rn/tests/wanted.test.mjs` (73 checks: every sentence, the offer rules, the counting, the source
guards, then a real server where a buyer posts, a seller answers with their own ad, a stranger is refused, the owner
closes and reopens, and only the owner may delete) and eight revert-and-run bites. Screens at 390 px:
`rn-wanted-empty-390.png`, `rn-wanted-post-sheet-390.png`, `rn-wanted-posted-390.png`,
`rn-wanted-offer-none-390.png`, `rn-wanted-offer-sheet-390.png`, `rn-wanted-offer-sent-390.png`,
`rn-wanted-closed-390.png`, `rn-wanted-reopened-390.png`, `rn-wanted-two-390.png`.

Not covered: a real device (the web export was checked at 390 px), and images on a wanted post - the table has none.

## 24. The same ad can be offered on the same request again and again (2026-12-11, mobile, open)

`POST /api/wanted/:id/offer` checks that the post is open, that the ad is yours and that it is active - and nothing
else. The same person offering the same ad on the same request a second time is accepted (200) and writes a second
notification to the person who asked. Measured, not guessed: the offer route was called twice with the same listing
in `mobile/rn/tests/wanted.test.mjs`'s server run and both calls answered 200.

The app sends once per tap (one guard and one in-flight flag), so this is not reachable by double-tapping a button.
Closing it needs a server decision - refuse a repeat with 409, or keep the row and make the notification quiet - so it
is recorded here instead of changed.
