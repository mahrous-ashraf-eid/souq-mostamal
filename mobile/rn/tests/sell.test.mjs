// Publishing from the app: the same calls the sell screen makes, against a live server.
// The point is that the screen is not the guard — every bad field below is refused by the server
// and comes back with the field named, which is what the form shows next to the input.
//
//   node tests/sell.test.mjs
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(path.join(SERVER_DIR, 'server', 'index.js'))) {
  console.log(`FAIL the server project is not at ${SERVER_DIR} (set SOUQ_SERVER_DIR)`);
  process.exit(1);
}

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-sell-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), '--outDir', out, '--module', 'esnext',
  '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'], { cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js'))) {
  console.log('FAIL api.ts did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}

const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-sell-data-'));
const env = { ...process.env, SOUQ_DATA_DIR: dataDir, PORT: String(PORT), SOUQ_TEST_HARNESS: '1', SOUQ_DEMO_CODES: '1', SOUQ_API_LIMIT: '100000', SOUQ_SIGNUP_LIMIT: '10000' };
delete env.SOUQ_DB;
const seeded = spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: SERVER_DIR, env, encoding: 'utf8' });
ok('the demo data seeded', seeded.status === 0, (seeded.stderr || '').slice(0, 200));

process.env.EXPO_PUBLIC_API_BASE = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: SERVER_DIR, env, stdio: 'ignore' });
const B = `http://127.0.0.1:${PORT}`;

let up = false;
const deadline = Date.now() + 30000;
while (Date.now() < deadline && !up) {
  try { const r = await fetch(`${B}/api/meta`); up = r.ok; } catch { /* booting */ }
  if (!up) await sleep(200);
}
ok('the server started', up);
if (!up) {
  console.log(`FAIL the server never answered on ${B} within 30s`);
  try { server.kill('SIGKILL'); } catch { /* gone */ }
  process.exit(1);
}

// a real 1x1 PNG, so the upload goes through the same decode path a phone photo does
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

try {
  const api = await import(path.join(out, 'api.js'));
  const stamp = String(Date.now()).slice(-7);
  const started = await api.otpStart('0109' + stamp);
  const session = await api.otpConfirm('0109' + stamp, started.demo_code);
  api.setAuthToken(session.token, session.refresh_token || null);
  ok('signed in through the app\'s own calls', !!session.token);

  const meta = await api.fetchMeta();
  const base = {
    title: 'موبايل سامسونج A54 حالة ممتازة',
    description: 'معاه الكارتونة والشاحن الأصلي.',
    price: 8500,
    category_id: meta.categories[0].id,
    condition: meta.conditions[0],
    governorate: meta.governorates[0],
    listing_type: 'sale',
  };

  // the upload the screen uses, with a real image
  const uploaded = await api.uploadImage(new Blob([PNG], { type: 'image/png' }));
  ok('a real image uploads and comes back as a webp url', /^\/uploads\/.+\.webp$/.test(uploaded.url), uploaded.url);

  // and with something that is not an image
  let rejected = null;
  try { await api.uploadImage(new Blob([Buffer.from('not an image')], { type: 'image/png' })); } catch (e) { rejected = e; }
  ok('a non-image is refused with a 400', rejected && rejected.status === 400, String(rejected && rejected.status));

  // the happy path, with the uploaded image attached
  const created = await api.createListing({ ...base, images: [uploaded.url] });
  ok('a valid listing publishes', Number.isInteger(created.id) && created.id > 0, String(created.id));
  const detail = await api.fetchListing(created.id);
  ok('the published listing reads back with its title', detail.title === base.title, detail.title);
  ok('the image the app uploaded is on the listing', (detail.images || []).some((i) => i.includes(uploaded.url)), JSON.stringify(detail.images).slice(0, 120));

  // the refusals the form has to show, each naming its own field
  const cases = [
    ['a two-letter title', { title: 'اب' }, 'title'],
    ['a missing title', { title: '' }, 'title'],
    ['a negative price', { price: -5 }, 'price'],
    ['a price that is not a number', { price: 'abc' }, 'price'],
    ['an unknown category', { category_id: 999999 }, 'category'],
    ['an unknown governorate', { governorate: 'أطلانطس' }, 'governorate'],
    ['an unknown condition', { condition: 'زي الفل' }, 'condition'],
    ['an unknown listing type', { listing_type: 'auction' }, 'listing_type'],
  ];
  for (const [name, patch, field] of cases) {
    let err = null;
    try { await api.createListing({ ...base, ...patch }); } catch (e) { err = e; }
    ok(`the server refuses ${name} and names the field`, err && err.status === 400 && (err.fields || []).includes(field),
      err ? `${err.status} ${JSON.stringify(err.fields)}` : 'no error thrown');
  }

  // publishing without a session is not publishing
  api.setAuthToken(null);
  let anon = null;
  try { await api.createListing(base); } catch (e) { anon = e; }
  ok('publishing without a session is refused', anon && (anon.status === 401 || anon.status === 403), String(anon && anon.status));
} finally {
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
