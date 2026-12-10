// POST /api/admin/demo/clear: the one endpoint that deletes in bulk. It had no test until 10 Dec 2026.
//
// What it must do, and what each assertion below is for:
//   - refuse a signed-in non-admin (403) and delete nothing
//   - refuse an admin who did not type the phrase (400) and delete nothing
//   - delete exactly the demo tables, all of them, and nothing else: the accounts, categories and
//     settings have to survive. "Partial" is the part that matters - a bulk delete that takes one
//     table too many cannot be undone by the backup if nobody notices which table went.
//   - write the backup BEFORE deleting, and the backup has to hold the rows that were removed
//   - clear the demo announcement but keep an announcement the admin wrote
//   node test/with-server.cjs tests/demo-clear.test.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { spawnServerOnce } from '../test/helpers/free-port.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const ROOT = path.resolve(import.meta.dirname, '..');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-clear-'));
const DB = path.join(dir, 'souq.db');
const env = { ...process.env, SOUQ_DB: DB, SOUQ_DATA_DIR: path.join(dir, 'data'), SOUQ_TEST_HARNESS: '1', SOUQ_DEMO_CODES: '1', SOUQ_API_LIMIT: '100000' };
fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
const seeded = spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: ROOT, env, encoding: 'utf8' });
ok('the demo database seeds', seeded.status === 0, String(seeded.stderr).slice(0, 300));

const backupDir = path.join(ROOT, 'data', 'backups');
const beforeBackups = new Set(fs.existsSync(backupDir) ? fs.readdirSync(backupDir) : []);
const { child, base } = await spawnServerOnce({ spawn, env, cwd: ROOT });
const api = async (p, method = 'GET', body, token) => {
  const h = {}; if (body) h['Content-Type'] = 'application/json'; if (token) h.Authorization = `Bearer ${token}`;
  const r = await fetch(base + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};
const counts = async (token) => (await api('/api/admin/demo/status', 'GET', null, token)).j;

try {
  const adminLogin = await api('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' });
  ok('the admin signs in', adminLogin.s === 200 && !!adminLogin.j.token, JSON.stringify(adminLogin.j).slice(0, 160));
  const admin = adminLogin.j.token;

  const sellerLogin = await api('/api/auth/login', 'POST', { phone: '01110000001', pin: '1234' });
  ok('a normal seller signs in', sellerLogin.s === 200 && !!sellerLogin.j.token, JSON.stringify(sellerLogin.j).slice(0, 160));
  const seller = sellerLogin.j.token;

  const before = await counts(admin);
  const phrase = before.phrase;
  ok('the status endpoint reports the phrase and the counts', typeof phrase === 'string' && phrase.length > 0 && Object.keys(before.counts || {}).length > 0, JSON.stringify(before).slice(0, 200));
  const demoTotal = Object.values(before.counts).reduce((a, b) => a + b, 0);
  ok('the demo database has rows to clear', demoTotal > 0, `total ${demoTotal}`);

  // ---- 1. a signed-in non-admin ----
  const asSeller = await api('/api/admin/demo/clear', 'POST', { confirm: phrase }, seller);
  ok('a non-admin gets 403', asSeller.s === 403, `${asSeller.s} ${JSON.stringify(asSeller.j).slice(0, 120)}`);
  const afterSeller = await counts(admin);
  ok('and nothing was deleted', JSON.stringify(afterSeller.counts) === JSON.stringify(before.counts), JSON.stringify(afterSeller.counts).slice(0, 200));

  // ---- 2. an admin without the phrase ----
  const noPhrase = await api('/api/admin/demo/clear', 'POST', {}, admin);
  ok('an admin with no confirm phrase gets 400 confirm_required', noPhrase.s === 400 && noPhrase.j.error === 'confirm_required', `${noPhrase.s} ${JSON.stringify(noPhrase.j)}`);
  const wrongPhrase = await api('/api/admin/demo/clear', 'POST', { confirm: 'امسح' }, admin);
  ok('a partial phrase is refused too', wrongPhrase.s === 400, `${wrongPhrase.s}`);
  const afterRefusals = await counts(admin);
  ok('and still nothing was deleted', JSON.stringify(afterRefusals.counts) === JSON.stringify(before.counts), JSON.stringify(afterRefusals.counts).slice(0, 200));

  // ---- 3. the real thing ----
  // an announcement the admin wrote himself has to survive; the demo one must not
  const keep = await api('/api/admin/settings', 'POST', { announcement: 'صيانة مساء الجمعة' }, admin);
  ok('the admin can set an announcement', keep.s === 200, String(keep.s));

  const cleared = await api('/api/admin/demo/clear', 'POST', { confirm: phrase }, admin);
  ok('an admin with the phrase gets 200', cleared.s === 200 && cleared.j.ok === true, `${cleared.s} ${JSON.stringify(cleared.j).slice(0, 200)}`);
  ok('the reply names the backup file', typeof cleared.j.backup === 'string' && cleared.j.backup.endsWith('.db'), String(cleared.j.backup));
  ok('the reply reports what it removed', cleared.j.removed && Object.keys(cleared.j.removed).length > 0, JSON.stringify(cleared.j.removed).slice(0, 200));

  const after = await counts(admin);
  const stillThere = Object.entries(after.counts).filter(([, n]) => n > 0).map(([t, n]) => `${t}=${n}`);
  ok('every demo table is empty afterwards', stillThere.length === 0, stillThere.join(', '));

  // partial: the things the endpoint says it keeps must still be there
  const db = new Database(DB, { readonly: true });
  const users = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  const cats = db.prepare('SELECT COUNT(*) c FROM categories').get().c;
  const setting = db.prepare("SELECT value FROM settings WHERE key='announcement'").get();
  db.close();
  ok('the accounts survive the clear', users > 0, `users=${users}`);
  ok('the categories survive the clear', cats > 0, `categories=${cats}`);
  ok('an announcement the admin wrote survives the clear', setting && setting.value === 'صيانة مساء الجمعة', JSON.stringify(setting));

  // The backup has to be a real database holding the rows that were deleted.
  // Where it lands is worth stating: the endpoint builds the path from the app root, not from
  // SOUQ_DATA_DIR, so a deployment that relocates its data dir still writes backups beside the code.
  // Asserted here against the real location, and the file this test causes is removed afterwards.
  const backupPath = path.join(ROOT, 'data', 'backups', cleared.j.backup);
  ok('the backup file exists on disk', fs.existsSync(backupPath), backupPath);
  if (fs.existsSync(backupPath)) {
    const b = new Database(backupPath, { readonly: true });
    const bListings = b.prepare('SELECT COUNT(*) c FROM listings').get().c;
    b.close();
    ok('the backup holds the listings that were just deleted', bListings === before.counts.listings, `backup ${bListings} vs before ${before.counts.listings}`);
  }

  // ---- 4. a second clear is a no-op, not an error ----
  const again = await api('/api/admin/demo/clear', 'POST', { confirm: phrase }, admin);
  ok('a second clear answers 200 and removes nothing', again.s === 200 && Object.keys(again.j.removed || {}).length === 0, `${again.s} ${JSON.stringify(again.j).slice(0, 160)}`);
} finally {
  // the clear writes a backup under the app root; this test must not leave its own behind, and must
  // not touch a backup that was already there (the first version of this cleanup deleted every
  // predemo-* file, including one from a previous session)
  try { for (const f of fs.readdirSync(path.join(ROOT, 'data', 'backups'))) if (!beforeBackups.has(f)) fs.rmSync(path.join(ROOT, 'data', 'backups', f)); } catch { }
  child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
