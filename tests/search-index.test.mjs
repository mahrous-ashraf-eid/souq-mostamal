// Search runs on listings_fts, and it stays true through the whole life of a listing.
//
// Before this change the route matched with LIKE '%…%' over title and description, so a word that
// matched nothing walked every active row: 93ms on 100,000 listings, and that is the path a typo takes.
// The index has existed since migration 14, kept current by triggers, and nothing read it.
//
// This test proves the behaviour a user sees, not the shape of the index:
//   1. a published listing is found, by a word in the title and by one in the description
//   2. an edited listing answers to its new title and not to the old one
//   3. a sold listing leaves the results
//   4. letter folding still works: آيفون is found by ايفون, هيونداى by هيونداي, Arabic-Indic digits by ASCII
//   5. punctuation in the search box is a 200 with a result list, never a 500 (MATCH is a query syntax,
//      LIKE was not, so a stray quote or a bare asterisk could have turned a search into a crash)
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/search-index.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let f = 0;
// Converted to the suite's assertion helper: it printed its assertions line by line and stated no number,
// so the harness measured a floor of zero for it and a lost assertion moved nothing. The lines are
// unchanged; the count comes from the same call that decided each one, and test/suite.json carries the floor.
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion;
const post = (p, b) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
const g = (p, t) => fetch(B + p, { headers: t ? { Authorization: 'Bearer ' + t } : {} });
const jget = async (p, t) => { const r = await g(p, t); return { status: r.status, body: await r.json().catch(() => null) }; };

// Two things that cost an hour to rediscover: `condition` takes the Arabic values the app shows
// ('جيد'), not 'used'/'new'; and a listing is marked sold with POST /api/listings/:id/sold, there is
// no PATCH on a listing. Both mistakes made this test fail while the app was fine.
const seller = (await post('/api/auth/login', { phone: '01110000001', pin: '1234' })).token;
const meta = await (await g('/api/meta')).json();
const cat = meta.categories.find((c) => c.slug === 'electronics') || meta.categories[0];

// A word nothing else in the database contains, so "found" cannot be a coincidence.
const WORD = 'زغلولية' + Math.floor(Math.random() * 1e6);
const DESC = 'قطعةفريدة' + Math.floor(Math.random() * 1e6);
const create = async (title, description) => {
  const r = await fetch(B + '/api/listings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + seller },
    body: JSON.stringify({ title, description, price: 1500, category_id: cat.id, governorate: 'القاهرة', condition: 'جيد' }),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const search = async (q) => {
  const r = await jget('/api/listings?q=' + encodeURIComponent(q));
  return { status: r.status, ids: (r.body?.listings || []).map((l) => l.id), count: r.body?.count };
};

const made = await create(`هاتف ${WORD} للبيع`, `شاشة سليمة ${DESC}`);
ok('listing published', made.status === 200 || made.status === 201, JSON.stringify(made.body));
const id = made.body?.id ?? made.body?.listing?.id;

const byTitle = await search(WORD);
ok('a new listing is found by a word in its title', byTitle.ids.includes(id), JSON.stringify(byTitle));
const byDesc = await search(DESC);
ok('a new listing is found by a word in its description', byDesc.ids.includes(id), JSON.stringify(byDesc));

// an edit must move the row in the index, not add a second one
const WORD2 = 'قنديلية' + Math.floor(Math.random() * 1e6);
await fetch(B + '/api/listings/' + id, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + seller },
  body: JSON.stringify({ title: `هاتف ${WORD2} للبيع`, description: `شاشة سليمة ${DESC}`, price: 1500, category_id: cat.id, governorate: 'القاهرة', condition: 'جيد' }),
});
const afterEdit = await search(WORD);
const newTitle = await search(WORD2);
ok('an edited listing no longer answers to its old title', !afterEdit.ids.includes(id), JSON.stringify(afterEdit));
ok('an edited listing answers to its new title', newTitle.ids.includes(id), JSON.stringify(newTitle));

// letter folding: the index stores the folded text, so either spelling finds it
const folded = await create('آيفون ١٣٠ برو هيونداى', '');
const foldedId = folded.body?.id ?? folded.body?.listing?.id;
const hamza = await search('ايفون');
const maqsura = await search('هيونداي');
// three digits, not two: the index is trigram since migration 20, and a MATCH under three
// characters returns nothing by design (short queries are served by the instr branch).
const digits = await search('130');
ok('آيفون is found by ايفون', hamza.ids.includes(foldedId), JSON.stringify(hamza.ids.slice(0, 5)));
ok('هيونداى is found by هيونداي', maqsura.ids.includes(foldedId), JSON.stringify(maqsura.ids.slice(0, 5)));
ok('Arabic-Indic digits are found by ASCII digits', digits.ids.includes(foldedId), JSON.stringify(digits.ids.slice(0, 5)));
// a two-character query at the API level. The trigram index cannot serve it (it indexes three-character
// runs, and a MATCH on two returns zero rows without raising), so searchClause answers it with instr.
// This is the assertion that pins the regression fixed after migration 20: «12» returned nothing.
const twoChar = await create('لابتوب HP 12 بحالة جيدة', '');
const twoCharId = twoChar.body?.id ?? twoChar.body?.listing?.id;
const shortQuery = await search('12');
ok('a two-character query finds the listing that contains it', shortQuery.ids.includes(twoCharId), JSON.stringify(shortQuery.ids.slice(0, 5)));
const shortLetter = await search('HP');
ok('a two-letter latin query finds the listing that contains it', shortLetter.ids.includes(twoCharId), JSON.stringify(shortLetter.ids.slice(0, 5)));


// punctuation: MATCH has a query syntax, LIKE did not. None of these may become a 500.
for (const q of [`${WORD2} "`, `${WORD2} -`, '*', '"', "'", 'OR', 'AND', 'NEAR(', 'a*b', '- -', '""']) {
  const r = await jget('/api/listings?q=' + encodeURIComponent(q));
  ok(`punctuation is not a crash: ${JSON.stringify(q)}`, r.status === 200 && Array.isArray(r.body?.listings), `status ${r.status}`);
}

// a sold listing leaves the public results
// the app marks a listing sold through its own endpoint (there is no PATCH on a listing)
await fetch(B + '/api/listings/' + id + '/sold', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + seller },
  body: JSON.stringify({}),
});
const afterSold = await search(WORD2);
ok('a sold listing leaves the public results', !afterSold.ids.includes(id), JSON.stringify(afterSold.ids.slice(0, 5)));

// The number the harness compares against the stored floor, printed by the helper rather than typed.
gate.report();
process.exit(gate.state.failed ? 1 : 0);
