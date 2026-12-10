// Browse screen contract: the screen has no logic of its own beyond the query it builds, so this
// drives the real src/api.ts against a live seeded server and checks what the screen depends on —
// filters that actually filter, a sort that is actually sorted, pagination that does not repeat,
// an empty answer that is empty, and the fields the card renders.
//
//   node tests/browse.test.mjs
// SOUQ_SERVER_DIR points at the server project (default: two folders up, i.e. this repo's root).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = process.env.SOUQ_SERVER_DIR
  || [path.resolve(APP_DIR, '..', '..'), path.resolve(APP_DIR, '..', 'souq')]
    .find((d) => fs.existsSync(path.join(d, 'server', 'index.js')))
  || path.resolve(APP_DIR, '..', 'souq');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : (fail++, console.log('FAIL', name, extra)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(path.join(SERVER_DIR, 'server', 'index.js'))) {
  console.log(`FAIL the server project is not at ${SERVER_DIR} (set SOUQ_SERVER_DIR)`);
  process.exit(1);
}

// 1) compile the module the app actually ships
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-browse-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), '--outDir', out, '--module', 'esnext',
  '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'], { cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js'))) {
  console.log('FAIL api.ts did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}

// 2) a throwaway database, seeded, on an OS-chosen port
const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-browse-data-'));
const env = { ...process.env, SOUQ_DATA_DIR: dataDir, PORT: String(PORT), SOUQ_TEST_HARNESS: '1' };
delete env.SOUQ_DB;

const seeded = spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: SERVER_DIR, env, encoding: 'utf8' });
ok('the demo data seeded', seeded.status === 0, (seeded.stderr || '').slice(0, 300));

process.env.EXPO_PUBLIC_API_BASE = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: SERVER_DIR, env, stdio: 'ignore' });
const B = `http://127.0.0.1:${PORT}`;

// readiness is a real condition, not a fixed delay
let up = false;
const deadline = Date.now() + 30000;
while (Date.now() < deadline && !up) {
  try { const r = await fetch(`${B}/api/meta`); up = r.ok; } catch { /* still booting */ }
  if (!up) await sleep(200);
}
ok('the server started', up);
if (!up) {
  console.log(`FAIL the server never answered on ${B} within 30s (port ${PORT})`);
  try { server.kill('SIGKILL'); } catch { /* already gone */ }
  process.exit(1);
}

try {
  const api = await import(path.join(out, 'api.js'));

  // 3) the chips are filled from the server, never from a hardcoded list in the app
  const meta = await api.fetchMeta();
  ok('meta has categories', Array.isArray(meta.categories) && meta.categories.length > 0, String(meta.categories?.length));
  ok('meta has governorates', Array.isArray(meta.governorates) && meta.governorates.length > 0, String(meta.governorates?.length));
  ok('every category carries the Arabic name the chip shows',
    (meta.categories || []).every((c) => typeof c.name_ar === 'string' && c.name_ar.length > 0));

  // 4) the first page the screen loads
  const first = await api.fetchListings({ sort: 'newest', page: 1 });
  ok('the first page has results', first.count > 0 && first.listings.length > 0, JSON.stringify({ count: first.count, n: first.listings.length }));
  ok('the page never exceeds the server page size (24)', first.listings.length <= 24 && first.listings.length <= first.count, String(first.listings.length));
  ok('every card has the fields it renders',
    first.listings.every((l) => typeof l.title === 'string' && l.title.length > 0
      && typeof l.price === 'number' && typeof l.governorate === 'string' && typeof l.created_at === 'string'));

  // 5) category filter: fewer results, and all of them from the unfiltered set
  const withListings = (meta.categories || [])[0];
  const allIds = new Set(first.listings.map((l) => l.id));
  const filtered = await api.fetchListings({ sort: 'newest', page: 1, category: withListings.id });
  ok('a category filter returns only rows of that category',
    filtered.listings.length > 0 && filtered.listings.every((l) => l.category_id === withListings.id),
    JSON.stringify(filtered.listings.map((l) => l.category_id).slice(0, 6)));
  ok('a category filter narrows the count', filtered.count <= first.count, `${filtered.count} vs ${first.count}`);

  // 6) governorate filter: every row is in the governorate that was asked for
  const gov = first.listings[0].governorate;
  const byGov = await api.fetchListings({ sort: 'newest', page: 1, governorate: gov });
  ok(`the governorate filter "${gov}" only returns that governorate`,
    byGov.listings.length > 0 && byGov.listings.every((l) => l.governorate === gov), String(byGov.listings.length));

  // 7) the sort buttons actually sort
  const cheap = await api.fetchListings({ sort: 'price_asc', page: 1 });
  const prices = cheap.listings.map((l) => l.price);
  ok('الأرخص is sorted cheapest first', prices.every((p, i) => i === 0 || prices[i - 1] <= p), prices.join(','));
  const viewed = await api.fetchListings({ sort: 'views', page: 1 });
  const views = viewed.listings.map((l) => l.views);
  ok('الأكثر مشاهدة is sorted by views', views.every((v, i) => i === 0 || views[i - 1] >= v), views.join(','));

  // 8) pagination: the second page is different listings, not the same ones again
  if (first.pages > 1) {
    const second = await api.fetchListings({ sort: 'newest', page: 2 });
    const overlap = second.listings.filter((l) => allIds.has(l.id)).length;
    ok('page 2 does not repeat page 1', overlap === 0 && second.listings.length > 0, `${overlap} repeated of ${second.listings.length}`);
  } else {
    ok('page 2 does not repeat page 1', false, 'the seeded data has a single page, so pagination was not exercised');
  }

  // 9) a filter that matches nothing says nothing, instead of showing a stale page
  const none = await api.fetchListings({ q: 'zzzzzzzzzz', sort: 'newest', page: 1 });
  ok('a query with no hits returns zero', none.count === 0 && none.listings.length === 0, JSON.stringify({ count: none.count, n: none.listings.length }));

  // 10) a bad parameter is refused, and the screen turns that into its error state
  let refused = false;
  try { await api.fetchListings({ q: 'x'.repeat(80) }); } catch { refused = true; }
  ok('an over-long query is refused rather than silently truncated', refused);
} finally {
  try { server.kill('SIGKILL'); } catch { /* already gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
