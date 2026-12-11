// The search index and a deleted ad, checked against the database itself, not only against the screen.
//
// Two things this pins down:
//
// 1) What a delete does to the index. A soft delete keeps the row (an open report still points at it),
//    so the index keeps its row too: nothing removes it, because the row never leaves `listings`.
//    That means the only thing hiding a deleted ad from search is the `status='active'` filter, and a
//    future query that forgets that filter would surface it. The counters below (no index row without
//    a listing, no live listing without an index row) are the drift alarm.
//
// 2) What an admin status change does to a deleted ad. Writing 'hidden' onto a row whose status must
//    stay 'deleted' broke the schema's own rule and the route answered a bare 500. It now answers 409
//    and leaves the row alone, and 404 for an id that does not exist.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { freePort } from '../test/helpers/free-port.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL ' + n + (x ? ' ' + x : ''))); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-fts-life-'));
const dbPath = path.join(dir, 'souq.db');
const port = await freePort();
const env = { ...process.env, PORT: String(port), SOUQ_DB: dbPath, SOUQ_DATA_DIR: path.join(dir, 'data'), SOUQ_TEST_HARNESS: '1', SOUQ_API_LIMIT: '100000', SOUQ_SIGNUP_LIMIT: '10000', SOUQ_DEMO_CODES: '1' };
const child = spawn(process.execPath, ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
const base = `http://127.0.0.1:${port}`;
const call = async (p, method = 'GET', body, tok) => {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const r = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};
const waitUp = async () => {
  for (let i = 0; i < 60; i++) { try { const r = await fetch(`${base}/api/meta`); if (r.ok) return true; } catch { } await new Promise((r) => setTimeout(r, 250)); }
  return false;
};

let db = null;
try {
  ok('server started', await waitUp());
  db = new Database(dbPath);
  db.pragma('busy_timeout = 5000');

  const codeFor = async (phone) => { const r = await call('/api/auth/otp/start', 'POST', { phone }); return (r.j?.demo_code ?? r.data?.demo_code) ?? null; };
  const reg = async (name, phone) => (await call('/api/auth/register', 'POST', { name, phone, pin: '482916', code: await codeFor(phone) })).j;
  const seller = (await reg('بائع', '01150000001')).token;
  const buyer = (await reg('مشتري', '01150000002')).token;
  const adminJ = await reg('إدارة', '01150000003');
  db.prepare('UPDATE users SET is_admin=1 WHERE phone=?').run('01150000003');
  const admin = (await call('/api/auth/login', 'POST', { phone: '01150000003', pin: '482916' })).j.token;
  ok('three accounts and an admin', !!(seller && buyer && admin), JSON.stringify({ seller: !!seller, buyer: !!buyer, admin: !!admin, reg: adminJ && adminJ.error }));

  const meta = (await call('/api/meta')).j;
  const cat = meta.categories[0];
  const uniq = () => 'كلمة' + Math.floor(Math.random() * 1e9);
  const create = async (word) => {
    const r = await call('/api/listings', 'POST', { title: `هاتف ${word} للبيع`, description: 'شاشة سليمة', price: 1500, category_id: cat.id, governorate: 'القاهرة', condition: 'جيد' }, seller);
    return r.j?.id ?? r.j?.listing?.id ?? null;
  };
  const found = async (word, qs = '') => {
    const r = await call('/api/listings?q=' + encodeURIComponent(word) + qs);
    return { ids: (r.j?.listings || []).map((l) => l.id), s: r.s };
  };
  const ftsRows = (id) => db.prepare('SELECT COUNT(*) c FROM listings_fts WHERE rowid=?').get(id).c;

  // ---- 1) soft delete: the index keeps its row, the status filter is what hides it
  const W1 = uniq();
  const soft = await create(W1);
  ok('a listing to soft-delete exists', Number.isInteger(soft), String(soft));
  await call('/api/reports', 'POST', { listing_id: soft, reason: 'محتوى مخالف' }, buyer);
  const del = await call('/api/listings/' + soft, 'DELETE', null, seller);
  ok('deleting an ad with an open report is a soft delete', del.j?.soft === true, JSON.stringify(del.j));
  const row1 = db.prepare('SELECT status, deleted_at FROM listings WHERE id=?').get(soft);
  ok('the row stays, marked deleted with a timestamp', row1?.status === 'deleted' && !!row1?.deleted_at, JSON.stringify(row1));
  ok('the index still holds the row (nothing removed it, the row never left listings)', ftsRows(soft) === 1, String(ftsRows(soft)));
  const afterSoft = await found(W1);
  ok('and search still does not return it: the status filter is the only thing hiding it', !afterSoft.ids.includes(soft), JSON.stringify(afterSoft));

  const st409 = await call('/api/admin/listings/' + soft + '/status', 'POST', { status: 'hidden' }, admin);
  ok('an admin status change on a deleted ad is a 409, not a 500', st409.s === 409, st409.s + ' ' + JSON.stringify(st409.j));
  const row1b = db.prepare('SELECT status, deleted_at FROM listings WHERE id=?').get(soft);
  ok('and it changed nothing', row1b?.status === 'deleted' && row1b?.deleted_at === row1?.deleted_at, JSON.stringify(row1b));

  // The route guard is not the last line: the table itself refuses to give a soft-deleted row a live
  // status. That matters because the table gets rebuilt (migration 13 does it), and a rebuild that
  // forgets a CHECK drops the protection silently - the 409 above would still pass, because the route
  // never reaches the table. So the behaviour and the declaration are asserted together.
  let refused = false;
  try { db.prepare("UPDATE listings SET status='active' WHERE id=?").run(soft); } catch { refused = true; }
  ok('a direct status update on a soft-deleted ad is refused by the database itself', refused);
  const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE name='listings'").get().sql;
  ok('and the table still declares the constraint that ties status to deleted_at', /\(status\s*=\s*'deleted'\)\s*=\s*\(deleted_at IS NOT NULL\)/.test(ddl), (ddl.match(/CHECK\s*\([^)]*\)/g) || []).join(' | ').slice(0, 160));

  const st404 = await call('/api/admin/listings/99999999/status', 'POST', { status: 'hidden' }, admin);
  ok('an admin status change on an id that does not exist is a 404', st404.s === 404, st404.s + ' ' + JSON.stringify(st404.j));

  // A one-letter query cannot be served by the index (it needs real tokens), so it takes the substring
  // branch. That branch has to keep answering: an empty result where the app used to answer is a
  // regression a buyer sees, and no structural check on the code would catch it.
  const oneChar = await call('/api/listings?q=' + encodeURIComponent('ب') + '&limit=24');
  ok('a one-character query still answers from the substring branch', (oneChar.j?.listings || []).length > 0, JSON.stringify(oneChar.j?.count));

  // ---- 2) hard delete: the index row goes with it
  const W2 = uniq();
  const hard = await create(W2);
  ok('the ad that gets a real delete is found first', (await found(W2)).ids.includes(hard));
  const del2 = await call('/api/listings/' + hard, 'DELETE', null, seller);
  ok('with no open report the delete is a real one', del2.j?.soft === false || del2.j?.soft === undefined, JSON.stringify(del2.j));
  ok('the listing row is gone', !db.prepare('SELECT 1 FROM listings WHERE id=?').get(hard));
  ok('and its index row is gone with it', ftsRows(hard) === 0, String(ftsRows(hard)));
  ok('search finds nothing under its word', !(await found(W2)).ids.includes(hard));

  // ---- 3) an edit moves the index row instead of adding one
  const W3 = uniq(), W4 = uniq();
  const edited = await create(W3);
  await call('/api/listings/' + edited, 'PUT', { title: `هاتف ${W4} للبيع`, description: 'شاشة سليمة', price: 1500, category_id: cat.id, governorate: 'القاهرة', condition: 'جيد' }, seller);
  ok('after an edit the old word finds nothing', !(await found(W3)).ids.includes(edited));
  ok('the new word finds it', (await found(W4)).ids.includes(edited));
  ok('and the index holds exactly one row for it', ftsRows(edited) === 1, String(ftsRows(edited)));

  // ---- 4) drift counters, over the whole index
  const orphan = db.prepare('SELECT COUNT(*) c FROM listings_fts f LEFT JOIN listings l ON l.id = f.rowid WHERE l.id IS NULL').get().c;
  ok('no index row without a listing', orphan === 0, String(orphan));
  const missing = db.prepare("SELECT COUNT(*) c FROM listings l WHERE l.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM listings_fts f WHERE f.rowid = l.id)").get().c;
  ok('no live listing without an index row', missing === 0, String(missing));

  // ---- 5) who `status=all` widens to
  const W5 = uniq();
  const hiddenId = await create(W5);
  await call('/api/admin/listings/' + hiddenId + '/status', 'POST', { status: 'hidden' }, admin);
  const anonAll = (await call('/api/listings?status=all&limit=200')).j.listings.map((l) => l.id);
  ok('anonymous with status=all does not see a hidden ad', !anonAll.includes(hiddenId), '');
  ok('anonymous with status=all does not see the soft-deleted ad', !anonAll.includes(soft), '');
  const sellerAll = (await call('/api/listings?status=all&limit=200', 'GET', null, seller)).j.listings.map((l) => l.id);
  ok('a seller with status=all does not see a hidden ad', !sellerAll.includes(hiddenId), '');
  ok('a seller with status=all does not see the soft-deleted ad', !sellerAll.includes(soft), '');
  const adminAll = (await call('/api/listings?status=all&limit=200', 'GET', null, admin)).j.listings.map((l) => l.id);
  ok('an admin with status=all does see the hidden ad (that is what all means for moderation)', adminAll.includes(hiddenId), '');
  ok('an admin with status=all does see the deleted ad', adminAll.includes(soft), '');
} catch (e) {
  ok('the test ran to the end', false, e && e.message);
} finally {
  try { db?.close(); } catch { }
  child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`soft-delete/index lifecycle: ${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
