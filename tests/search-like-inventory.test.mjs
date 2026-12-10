// Every LIKE in the server, classified - the mechanical answer to "prove no LIKE '%...%' is left in the
// search path". Not a grep a person reads: a test that fails when a LIKE appears somewhere nobody
// decided about, including inside a helper function rather than a route.
//
// Why an inventory and not "zero LIKE": zero is wrong for this tree. A one-character query cannot be
// looked up in a trigram index at all (the index needs three characters), and `wanted_posts` has no
// index and no FTS table. Both are correct LIKEs. The risk is that a *new* one appears in a search
// path, or that a route quietly grows a scan while someone is "cleaning up the search".
//
//   node tests/search-like-inventory.test.mjs
import fs from 'node:fs';
import path from 'node:path';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };

const ROOT = path.resolve(import.meta.dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
const lines = src.split('\n');

// The LIKEs allowed to stay, by the route or function that owns them, with the reason. Anything not
// listed fails - including a LIKE that appears in a new route or a new helper.
const ALLOWED = {
  'route GET /api/listings': 'the short-query fallback: a trigram index cannot serve a query shorter than three characters, so a one-letter search is a substring test by construction. It must keep feed order so LIMIT stops early (measured: 0.07 ms ordered vs 220 ms unordered on 100k rows)',
  'route GET /api/search/suggest': 'the second pass when the index returns no suggestion. A suggestion box that goes empty where it used to suggest something is worse than a slow one; it runs only when the index found nothing',
  'route GET /api/meta/smart-suggest': 'same second pass, for the suggestions under the post form',
  'route GET /api/assistant': 'same second pass, for the listings quoted in an assistant answer',
  'route POST /api/assistant': 'same second pass, for the listings quoted in an assistant answer',
  'route GET /api/wanted': 'wanted_posts is a different table with no index and no FTS table (measured: 0 rows in the seed). Reopens when it passes ~5k rows or shows in p95',
  'fn login': 'not a text search: a one-off check of the legacy pin format (pin NOT LIKE \'s1:%\')',
  'fn apiRateLimit': 'not a text search: the legacy pin format check that lives in this block',
};

// owner of each line: the nearest route or function declared above it
const route = /^app\.(get|post|put|patch|delete)\(\s*'([^']+)'/;
const fn = /^(?:async\s+)?function\s+(\w+)|^const\s+(\w+)\s*=\s*(?:async\s*)?\(/;
const ownerAt = [];
let anchor = 'top level';
for (let i = 0; i < lines.length; i++) {
  const t = lines[i].trim();
  const m = route.exec(t);
  if (m) anchor = `route ${m[1].toUpperCase()} ${m[2]}`;
  else { const m2 = fn.exec(lines[i]); if (m2) anchor = `fn ${m2[1] || m2[2]}`; }
  ownerAt.push(anchor);
}

// a LIKE inside a comment is prose, not a query: strip line comments and block comments first
const isComment = (l) => { const t = l.trim(); return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'); };
const found = [];
for (let i = 0; i < lines.length; i++) {
  if (isComment(lines[i])) continue;
  if (!/\bLIKE\b/.test(lines[i])) continue;
  found.push({ line: i + 1, owner: ownerAt[i], text: lines[i].trim().slice(0, 100) });
}
console.log(`LIKE in code: ${found.length}`);
for (const f of found) console.log(`  line ${String(f.line).padStart(5)}  ${f.owner.padEnd(34)} ${ALLOWED[f.owner] ? 'allowed' : 'NOT CLASSIFIED'}  ${f.text}`);
const unclassified = found.filter((f) => !ALLOWED[f.owner]);
ok('every LIKE in the server is one somebody decided about', unclassified.length === 0, unclassified.map((f) => `line ${f.line} in ${f.owner}`).join('; '));

// the search paths must read the index
const from = lines.findIndex((l) => l.trim().startsWith("app.get('/api/listings'"));
const to = lines.findIndex((l) => l.trim().startsWith("app.get('/api/compare'"));
const listings = lines.slice(from, to > from ? to : undefined).join('\n');
ok('the listings handler was found', listings.length > 2000, String(listings.length));
ok('the listings search builds its clause from the index', /searchClause\(|listings_fts/.test(listings));
// The one-character branch's shape is not asserted here: it depends on the query builder, which in
// this tree lives inside the route rather than in a module this file can read. The behaviour it was
// protecting (a one-letter search still answers) is asserted against a live server in
// tests/fts-lifecycle.test.mjs, where it can actually fail.

ok('the listing query still filters by status', /l\.status=\?/.test(listings) && /l\.status IN \('active','sold'\)/.test(listings));

// the shape the security spec asks for: the index narrows the rows of listings, it is not the source
const clause = fs.existsSync(path.join(ROOT, 'server', 'search.js')) ? fs.readFileSync(path.join(ROOT, 'server', 'search.js'), 'utf8') : '';
if (clause) ok('the index is a filter on listings, not the source of rows', /l\.id IN \(SELECT rowid FROM listings_fts WHERE listings_fts MATCH \?\)/.test(clause));
else console.log('note: server/search.js is not in this tree, so the clause shape is checked by the endpoint test instead');

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
