// Saved searches: the round trip between the browse filters and a stored search, and the list itself.
//
//   node tests/saved-searches.test.mjs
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
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const eq = (n, got, want) => ok(n, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async (p) => { try { return { ok: true, value: await p }; } catch (e) { return { ok: false, error: e }; } };

if (!fs.existsSync(path.join(SERVER_DIR, 'server', 'index.js'))) {
  console.log(`FAIL the server project is not at ${SERVER_DIR} (set SOUQ_SERVER_DIR)`);
  process.exit(1);
}

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-searches-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), path.join(APP_DIR, 'src', 'saved-searches-view.ts'),
  '--outDir', out, '--module', 'esnext', '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'],
{ cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js')) || !fs.existsSync(path.join(out, 'saved-searches-view.js'))) {
  console.log('FAIL the app modules did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}
const view = await import(path.join(out, 'saved-searches-view.js'));

// ---- what gets stored from the browse screen ----
eq('the words, the section, the governorate and the order',
  view.queryToSaved({ q: '  تليفزيون ', category: 3, governorate: 'القاهرة', sort: 'price_asc' }),
  { q: 'تليفزيون', category: 3, governorate: 'القاهرة', sort: 'price_asc' });
eq('the default order is not stored, because it is what browse does anyway',
  view.queryToSaved({ sort: 'newest' }), {});
eq('nothing selected stores nothing', view.queryToSaved({ q: '', category: null, governorate: null, sort: 'newest' }), {});

// ---- and what the route looks like when it is run again ----
eq('a full search becomes the browse route',
  view.savedToRoute(JSON.stringify({ q: 'تليفزيون', category: 3, governorate: 'القاهرة', sort: 'price_asc' })),
  '/browse?q=%D8%AA%D9%84%D9%8A%D9%81%D8%B2%D9%8A%D9%88%D9%86&category=3&governorate=%D8%A7%D9%84%D9%82%D8%A7%D9%87%D8%B1%D8%A9&sort=price_asc');
eq('a search with nothing in it is just browse', view.savedToRoute('{}'), '/browse');
eq('a broken stored query is just browse, not a crash', view.savedToRoute('not json'), '/browse');

// the round trip is the whole point: what was saved has to come back as the same filters
const saved = view.queryToSaved({ q: 'دراجة', category: 7, governorate: 'الجيزة', sort: 'views' });
const route = view.savedToRoute(JSON.stringify(saved));
const params = Object.fromEntries(new URLSearchParams(route.split('?')[1] || ''));
eq('and it comes back as the same filters', view.routeToQuery(params), { q: 'دراجة', category: 7, governorate: 'الجيزة', sort: 'views' });
eq('a route with junk in it is read as far as it makes sense',
  view.routeToQuery({ category: 'abc', sort: 'bogus', q: '  ' }), {});
eq('a zero category is not a category', view.routeToQuery({ category: '0' }), {});
eq('an unknown sort is ignored, not passed through', view.routeToQuery({ sort: 'cheapest' }), {});
eq('the site\'s own saved keys the app cannot show are dropped',
  view.queryToSaved({ q: 'x', category: 2, condition: 'new', min: 10, type: 'rent' }), { q: 'x', category: 2 });

// ---- an empty saved search is honest about itself ----
ok('an empty search knows it is empty', view.savedIsEmpty('{}'));
ok('a search with one filter does not', !view.savedIsEmpty(JSON.stringify({ category: 2 })));

// ---- the list ----
const list = [{ id: 1, label: 'أ', query: '{}', created_at: '' }, { id: 2, label: 'ب', query: '{}', created_at: '' }];
eq('deleting takes exactly that row away', view.withoutSearch(list, 1).map((s) => s.id), [2]);
eq('an id that is not there changes nothing', view.withoutSearch(list, 9).map((s) => s.id), [1, 2]);
eq('the saved-at line uses the site\'s words', view.savedAtLabel('من 5 دقيقة'), 'اتحفظ من 5 دقيقة');
eq('and says nothing when there is no time', view.savedAtLabel(''), '');
const st = (o) => view.searchesState({ ready: true, fetching: false, hasUser: true, unverified: false, stale: false, error: null, count: 2, ...o });
eq('a verified session with searches is the list', st({}), 'list');
eq('a lost verification hides the rows', st({ stale: true }), 'unverified');
eq('no session is the sign-in card', st({ hasUser: false, count: 0 }), 'signed-out');
eq('a failed load is the retryable error', st({ error: 'x' }), 'error');
eq('no searches is the empty state', st({ count: 0 }), 'empty');

// ---- a real server ----
const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-searches-data-'));
const env = { ...process.env, SOUQ_DATA_DIR: dataDir, PORT: String(PORT), SOUQ_TEST_HARNESS: '1', SOUQ_DEMO_CODES: '1', SOUQ_API_LIMIT: '100000', SOUQ_SIGNUP_LIMIT: '10000' };
delete env.SOUQ_DB;
const seeded = spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: SERVER_DIR, env, encoding: 'utf8' });
ok('the demo data seeded', seeded.status === 0, (seeded.stderr || '').slice(0, 200));

process.env.EXPO_PUBLIC_API_BASE = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: SERVER_DIR, env, stdio: 'ignore' });
const B = `http://127.0.0.1:${PORT}`;
let up = false;
for (const end = Date.now() + 30000; Date.now() < end && !up;) {
  try { up = (await fetch(`${B}/api/meta`)).ok; } catch { /* booting */ }
  if (!up) await sleep(200);
}
ok('the server started', up);
if (!up) {
  console.log(`FAIL the server never answered on ${B} within 30s`);
  try { server.kill('SIGKILL'); } catch { /* gone */ }
  process.exit(1);
}

const call = async (p, method = 'GET', body, tok) => {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const r = await fetch(B + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* empty */ }
  return { s: r.status, j };
};

try {
  const api = await import(path.join(out, 'api.js'));
  const stamp = String(Date.now()).slice(-7);
  const signIn = async (phone, name) => {
    const started = await api.otpStart(phone);
    const done = await api.otpConfirm(phone, started.demo_code);
    api.setAuthToken(done.token, done.refresh_token || null);
    if (!done.user.name) await api.updateName(name);
    return done;
  };
  const mine = await signIn('0109' + stamp, 'باحث');
  const other = await signIn('0110' + stamp, 'تاني');
  ok('two accounts signed in', !!mine.token && !!other.token);

  api.setAuthToken(mine.token);
  eq('a new account has no saved searches', (await api.fetchSavedSearches()).searches.length, 0);

  const saved1 = await api.saveSearch('تليفزيونات القاهرة', { q: 'تليفزيون', governorate: 'القاهرة', sort: 'price_asc' });
  ok('saving a search gives it an id', !!saved1?.id, JSON.stringify(saved1));
  const listed = (await api.fetchSavedSearches()).searches;
  eq('and the list holds it with its label', listed.map((s) => s.label), ['تليفزيونات القاهرة']);
  // the stored query is what «شغّل البحث» will run: it has to survive the trip
  const storedRoute = view.savedToRoute(listed[0].query);
  const storedParams = Object.fromEntries(new URLSearchParams(storedRoute.split('?')[1] || ''));
  eq('the stored filters come back as the browse filters', view.routeToQuery(storedParams),
    { q: 'تليفزيون', governorate: 'القاهرة', sort: 'price_asc' });

  const badLabel = await settle(api.saveSearch('', { category: 2 }));
  ok('a search with no name is refused', !badLabel.ok && badLabel.error?.status === 400, JSON.stringify({ s: badLabel.error?.status }));

  const saved2 = await api.saveSearch('كل الإعلانات', {});
  eq('two searches now', (await api.fetchSavedSearches()).searches.length, 2);

  // ---- another account sees and deletes nothing of mine ----
  api.setAuthToken(other.token);
  eq('another account sees none of them', (await api.fetchSavedSearches()).searches.length, 0);
  await api.deleteSavedSearch(saved1.id);
  api.setAuthToken(mine.token);
  ok('and its delete did not touch mine', (await api.fetchSavedSearches()).searches.some((s) => s.id === saved1.id));

  // ---- my own delete ----
  await api.deleteSavedSearch(saved1.id);
  const afterDelete = (await api.fetchSavedSearches()).searches;
  eq('deleting mine removes exactly that one', afterDelete.map((s) => s.id), [saved2.id]);

  api.setAuthToken(null);
  const anon = await settle(api.fetchSavedSearches());
  ok('without a session the list is refused', !anon.ok && anon.error?.status === 401, JSON.stringify({ s: anon.error?.status }));

  // ---- the screens' guards, at the source ----
  const src = (p) => fs.readFileSync(path.join(APP_DIR, p), 'utf8');
  const screen = src('app/saved-searches.tsx');
  ok('the list is read through the session guard', screen.includes('readPrivate(fetchSavedSearches)'));
  ok('the delete goes through the guard', screen.includes('readPrivate(() => deleteSavedSearch(s.id))'));
  ok('the row leaves only after the server agreed', screen.indexOf('await readPrivate(() => deleteSavedSearch') < screen.indexOf('withoutSearch(old, s.id)'));
  ok('a second tap is refused by the ref guard', screen.includes('inFlight.current !== null'));
  ok('«شغّل البحث» opens the saved filters', screen.includes('router.push(savedToRoute(s.query)'));
  const browse = src('app/(tabs)/browse.tsx');
  ok('browse fills its filters from the route', browse.includes('routeToQuery(params as Record<string, string | undefined>)'));
  ok('and asks the server for the words too', browse.includes("...(q.trim() ? { q: q.trim() } : {})"));
  ok('saving a search goes through the guard', browse.includes('readPrivate(() => saveSearch('));
  ok('the save button waits for a name', browse.includes('disabled={saveBusy || !saveLabel.trim()}'));
  const account = src('app/(tabs)/account.tsx');
  ok('the account screen has the searches row', account.includes('testID="account-searches-link"'));
} finally {
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
