// The sale record, driven through the real routes.
//
// The agreed spec: an accepted offer is the agreement, a sale is a separate row written when the buyer
// confirms receipt, and revenue is measured from sale rows only. The defects this replaces were both
// measured on this tree: the dashboard summed the asking price (a 3,500 offer on a 5,000 listing read as
// 5,000), and then, after the interim fix, it summed the accepted offer - which rewrites itself backwards
// whenever an offer is countered or withdrawn.
//
// The structural assertions at the bottom are about the table refusing to lie: a price without a source, a
// source without a price, and a second sale for one listing are all rejected by the schema rather than by
// the route that happens to write it.
import gate from '../test/helpers/assert.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const B = process.env.BASE;

// Required, never a fallback: a test that defaults to a fixed port will happily assert

// against whatever else answers on it, and a green number then belongs to a stranger. The harness

// always sets BASE to the server it booted, so a missing BASE means this file was run by hand

// without one - say so and stop rather than guess.

if (!B) { console.error('tests/sale-record.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const ok = gate.assertion;
const post = (p, b, t) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: JSON.stringify(b) }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const get = (p, t) => fetch(B + p, { headers: t ? { Authorization: 'Bearer ' + t } : {} }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));

const seller = (await post('/api/auth/login', { phone: '01110000001', pin: '1234' })).j.token;
ok('seller signed in', !!seller);

const before = (await get('/api/my/analytics', seller)).j.revenue || {};

const cat = (await get('/api/meta')).j.categories[0].id;
const listing = await post('/api/listings', { title: 'تكييف للبيع بسعر اتفاق', price: 5000, category_id: cat, description: 'تكييف ١.٥ حصان', gov: 'الغربية', city: 'المحلة', listing_type: 'sale' }, seller);
ok('listing published at 5,000', (listing.s === 200 || listing.s === 201) && !!listing.j.id, JSON.stringify(listing.j).slice(0, 160));
const listingId = listing.j.id;

const phone = '0127' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
const code = (await post('/api/auth/otp/start', { phone })).j.demo_code;
const buyer = (await post('/api/auth/register', { name: 'مشتري', phone, pin: '135790', code })).j.token;
ok('buyer registered', !!buyer);

const offered = await post(`/api/listings/${listingId}/offers`, { amount: 3500, note: 'استلام فوري' }, buyer);
ok('offer of 3,500 placed', (offered.s === 200 || offered.s === 201) && !!offered.j.id, JSON.stringify(offered.j).slice(0, 160));
const offerId = offered.j.id;

const accepted = await post(`/api/offers/${offerId}/respond`, { action: 'accept' }, seller);
ok('seller accepted', accepted.s === 200 && accepted.j.status === 'accepted', JSON.stringify(accepted.j).slice(0, 160));

// An accepted offer is NOT a sale: nothing may move in revenue yet.
const midway = (await get('/api/my/analytics', seller)).j.revenue || {};
ok('an accepted offer alone moves no revenue', Number(midway.sold_total || 0) === Number(before.sold_total || 0), `before=${before.sold_total} now=${midway.sold_total}`);

const confirmed = await post(`/api/offers/${offerId}/confirm`, {}, buyer);
ok('buyer confirmed receipt', confirmed.s === 200 && confirmed.j.confirmed === true, JSON.stringify(confirmed.j).slice(0, 160));

const after = (await get('/api/my/analytics', seller)).j.revenue || {};
ok('revenue moved by the agreed price, not the asking price', Number(after.sold_total) - Number(before.sold_total || 0) === 3500, `delta=${Number(after.sold_total) - Number(before.sold_total || 0)}`);
ok('the sale count moved by one', Number(after.sold_count) - Number(before.sold_count || 0) === 1, `delta=${Number(after.sold_count) - Number(before.sold_count || 0)}`);
ok('the dashboard reports how many sales have no recorded price', typeof after.sold_unknown_price === 'number', JSON.stringify(after));

// A second confirmation is refused, and it must not write a second sale row either.
const again = await post(`/api/offers/${offerId}/confirm`, {}, buyer);
ok('a second confirmation is refused', again.s === 409, `status=${again.s}`);

// The route a seller actually presses: «اتباع» marks a listing sold with no offer and no price. QA's
// seller journey found this hole - the dashboard read sales, this route wrote none, so a listing sold
// this way contributed nothing and the screen showed a bare zero. It must count the sale and report the
// price as unknown, never value it at the asking price and never leave it out.
const listing2 = await post('/api/listings', { title: 'مكتبة خشب للبيع', price: 3400, category_id: cat, description: 'مكتبة مستعملة', gov: 'الغربية', city: 'المحلة', listing_type: 'sale' }, seller);
ok('a second listing is published at 3,400', (listing2.s === 200 || listing2.s === 201) && !!listing2.j.id, JSON.stringify(listing2.j).slice(0, 160));
const soldDirect = await post(`/api/listings/${listing2.j.id}/sold`, {}, seller);
ok('the seller marks it sold with the اتباع button', soldDirect.s === 200, JSON.stringify(soldDirect.j).slice(0, 160));
const afterSold = (await get('/api/my/analytics', seller)).j.revenue || {};
ok('the sale is counted', Number(afterSold.sold_count) - Number(after.sold_count) === 1, `before=${after.sold_count} now=${afterSold.sold_count}`);
ok('and it adds nothing to the total, because no price was agreed', Number(afterSold.sold_total) === Number(after.sold_total), `before=${after.sold_total} now=${afterSold.sold_total}`);
ok('and it is reported as a sale with no recorded price', Number(afterSold.sold_unknown_price) - Number(after.sold_unknown_price) === 1, `before=${after.sold_unknown_price} now=${afterSold.sold_unknown_price}`);
ok('the average is over the priced sales only, so it does not move', Number(afterSold.sold_avg) === Number(after.sold_avg), `before=${after.sold_avg} now=${afterSold.sold_avg}`);

// ---- the table's own rules, on a database built from this tree's migrations ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-sales-'));
delete process.env.SOUQ_DB;
process.env.SOUQ_DATA_DIR = dir;
const { default: appDb } = await import(`../server/db.js?sales=${Date.now()}`);
const Database = (await import('better-sqlite3')).default;
const file = path.join(dir, 'sales.db');
fs.writeFileSync(file, appDb.serialize());
const db = new Database(file);
db.prepare("INSERT OR IGNORE INTO users(id,name,phone,pin) VALUES (1,'بائع','01000000001','x'),(2,'مشتري','01000000002','x')").run();
db.prepare("INSERT OR IGNORE INTO categories(id,slug,name_ar,icon) VALUES (1,'phones','موبايلات','📱')").run();
const mkListing = () => db.prepare("INSERT INTO listings(user_id,title,description,price,category_id,status) VALUES (1,'إعلان','',1000,1,'sold')").run().lastInsertRowid;
const insertSale = (over = {}) => {
  const row = { listing_id: mkListing(), offer_id: null, seller_id: 1, buyer_id: 2, price_minor: 350000, price_source: 'accepted_offer', confirmed_at: '2026-12-10 10:00:00', ...over };
  return db.prepare(`INSERT INTO sales(listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at)
    VALUES (@listing_id,@offer_id,@seller_id,@buyer_id,@price_minor,@price_source,@confirmed_at)`).run(row).lastInsertRowid;
};
const refuses = (fn) => { try { fn(); return false; } catch { return true; } };

const first = insertSale();
ok('a sale row with a price and its source is accepted', Number.isInteger(first) && first > 0);

// The honesty rule, as a constraint: neither half can exist without the other.
ok('a price with no source is refused by the schema', refuses(() => insertSale({ price_source: 'unrecorded' })));
ok('a source with no price is refused by the schema', refuses(() => insertSale({ price_minor: null, price_source: 'accepted_offer' })));
ok('a sale with no recorded price is allowed and says so', !refuses(() => insertSale({ price_minor: null, price_source: 'unrecorded' })));

// One listing, one sale - as a constraint, not a convention.
ok('a second sale row for the same listing is refused', refuses(() => insertSale({ listing_id: db.prepare('SELECT listing_id FROM sales WHERE id=?').get(first).listing_id })));

// And the reason the price is copied rather than referenced: an offer can change, a sale cannot.
ok('the sale row holds its own price after the offer it came from is changed', (() => {
  const id = insertSale();
  const listing = db.prepare('SELECT listing_id FROM sales WHERE id=?').get(id).listing_id;
  const offer = db.prepare("INSERT INTO offers(listing_id, buyer_id, seller_id, amount, amount_minor, status) VALUES (?,2,1,3500,350000,'accepted')").run(listing).lastInsertRowid;
  db.prepare('UPDATE sales SET offer_id=? WHERE id=?').run(offer, id);
  db.prepare('UPDATE offers SET amount=1, amount_minor=100 WHERE id=?').run(offer);
  return db.prepare('SELECT price_minor FROM sales WHERE id=?').get(id).price_minor === 350000;
})());
db.close();

gate.report();
process.exit(gate.failed ? 1 : 0);
