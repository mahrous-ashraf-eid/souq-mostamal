// Two search boxes that lied about what they matched.
//
// 1) /api/wanted built `LIKE '%<q>%'` from the typed text with no escaping, so «%» matched every post
//    and «_» matched every post with at least one character. Neither is injection (the value is a
//    bound parameter); both are the wildcard leak the main search closed when it moved off LIKE, still
//    open on the wanted table.
// 2) /api/listings treated a query that has nothing searchable in it as a real search: it fell through
//    to the no-token substring branch and came back as an empty page. Someone who types «%» or «   »
//    and presses search should get the feed, not a blank screen.
//
// The two routes answer differently on purpose, and that is the decision recorded in expected-diff.md
// (10:28, after measuring the real normAr): /api/listings normalizes the query first, so «%», «_»,
// «   », «"» and an emoji all become the empty string and the request is not a search at all - it
// returns the same feed as an empty box. /api/wanted has no normalization layer, so the character
// survives and is matched literally.
//
// Note on the listings escape: `ESCAPE '\'` is present in the one remaining LIKE branch as defence in
// depth, but it is NOT reachable today and NOT verified by running - normAr strips % and _ before they
// could arrive. What this test covers is the behaviour a user sees, not that escape.
//
// Runs on the shared harness: `node test/with-server.cjs tests/wanted-wildcard-and-empty-q.test.mjs`
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/wanted-wildcard-and-empty-q.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' ' + x)); c ? pass++ : fail++; };
const post = (p, b, t) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const jget = async (p) => { const r = await fetch(B + p); return { status: r.status, body: await r.json().catch(() => null) }; };
const ids = (j) => (j?.listings || []).map((l) => l.id);
const sameIds = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// ---- the feed: a query with no letters or digits in it is not a search ----
const feed = await jget('/api/listings?limit=50');
const feedIds = ids(feed.body);
ok('the feed has listings to compare against', feed.status === 200 && feedIds.length > 0, `status ${feed.status} ids ${feedIds.length}`);

// compared by ids in order, not by count: two different result sets can share a count
for (const [label, q] of [['a percent', '%'], ['an underscore', '_'], ['spaces', '   '], ['a tab', '\t'],
  ['a quote', '"'], ['only punctuation', '(-:'], ['an emoji', '📱']]) {
  const r = await jget('/api/listings?limit=50&q=' + encodeURIComponent(q));
  ok(`«${label}» returns the feed itself, not an empty page`,
    r.status === 200 && sameIds(ids(r.body), feedIds),
    `status ${r.status} count ${r.body?.count} ids [${ids(r.body).slice(0, 6)}] vs feed [${feedIds.slice(0, 6)}]`);
}

// a wildcard in the middle of a real word is stripped, so the word decides the result
const word = await jget('/api/listings?limit=50&q=' + encodeURIComponent('شقة'));
const wordWild = await jget('/api/listings?limit=50&q=' + encodeURIComponent('شقة%'));
ok('a word with a wildcard glued to it answers like the word alone',
  wordWild.status === 200 && sameIds(ids(wordWild.body), ids(word.body)),
  `[${ids(wordWild.body)}] vs [${ids(word.body)}]`);

// the change must not turn the search box into a no-op
ok('a real word still filters the feed', word.status === 200 && ids(word.body).length > 0 && ids(word.body).length < feedIds.length,
  `count ${ids(word.body).length} of ${feedIds.length}`);
const missing = await jget('/api/listings?limit=50&q=' + encodeURIComponent('ززززززز'));
ok('a real word that matches nothing still returns zero, not the feed',
  missing.status === 200 && ids(missing.body).length === 0, `count ${missing.body?.count}`);

// ---- the wanted box: % and _ are characters, not wildcards ----
const login = await post('/api/auth/login', { phone: '01110000001', pin: '1234' });
const token = login.body?.token;
ok('a seller can sign in to create wanted posts', login.status === 200 && !!token, `status ${login.status}`);

const meta = await jget('/api/meta');
const catId = meta.body?.categories?.[0]?.id;
ok('there is a category to post into', !!catId, String(catId));

// created through the API on purpose: the test proves the route works end to end, and the data it
// asserts on is data a real user could have made, not rows written straight into the database
const stamp = Math.floor(Math.random() * 1e6);
const withPercent = await post('/api/wanted', { title: `مطلوب خصم % على ${stamp}`, category_id: catId, description: 'خصم 50% على السعر' }, token);
const withUnder = await post('/api/wanted', { title: `مطلوب قطعة_نادرة ${stamp}`, category_id: catId, description: 'قطعة_نادرة للبيع' }, token);
const plain = await post('/api/wanted', { title: `مطلوب دراجة هوائية ${stamp}`, category_id: catId, description: 'دراجة هوائية مستعملة' }, token);
ok('the three wanted posts were created', withPercent.status === 201 && withUnder.status === 201 && plain.status === 201,
  `${withPercent.status}/${withUnder.status}/${plain.status} ${JSON.stringify(withPercent.body)}`);

const allWanted = await jget('/api/wanted');
const totalPosts = (allWanted.body?.posts || []).length;
ok('there are wanted posts to test against', totalPosts >= 3, String(totalPosts));

const has = (p, ch) => String(p.title || '').includes(ch) || String(p.description || '').includes(ch);
// the property, not the count: a wildcard leak shows up as posts that do not contain the character at all
for (const [ch, createdId] of [['%', withPercent.body?.id], ['_', withUnder.body?.id]]) {
  const r = await jget('/api/wanted?q=' + encodeURIComponent(ch));
  const got = r.body?.posts || [];
  const leaked = got.filter((p) => !has(p, ch));
  ok(`«${ch}» returns only posts that contain «${ch}»`,
    r.status === 200 && leaked.length === 0 && got.some((p) => p.id === createdId),
    `got ${got.length} of ${totalPosts}, ${leaked.length} without the character, created id ${createdId} present: ${got.some((p) => p.id === createdId)}`);
}

const both = await jget('/api/wanted?q=' + encodeURIComponent('%_%'));
ok('a mixed wildcard string does not become a wildcard pair',
  both.status === 200 && (both.body?.posts || []).every((p) => has(p, '%_%')), `got ${both.body?.posts?.length}`);

const found = await jget('/api/wanted?q=' + encodeURIComponent('دراجة'));
ok('a real word still finds its wanted post', found.status === 200 && (found.body?.posts || []).some((p) => p.id === plain.body?.id),
  `got ${found.body?.posts?.length}`);
const none = await jget('/api/wanted?q=' + encodeURIComponent('ززززززز'));
ok('a wanted word that matches nothing still returns nothing', none.status === 200 && (none.body?.posts?.length ?? -1) === 0,
  `got ${none.body?.posts?.length}`);

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
