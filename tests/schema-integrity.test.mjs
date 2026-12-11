// What migration 13 promises, checked against a database the app built itself.
//
// Every assertion here is about the database refusing something, not about a route validating it: the
// point of moving these rules into the schema is that a script, a migration or a future route cannot
// get around them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-integrity-'));
process.env.SOUQ_DATA_DIR = dir;
process.env.SOUQ_DB = path.join(dir, 'souq.db');
const { default: db } = await import('../server/db.js');

db.prepare("INSERT INTO users(id,name,phone,pin) VALUES (1,'بائع','01000000000','x')").run();
db.prepare("INSERT INTO categories(id,slug,name_ar,icon) VALUES (1,'mobiles','موبايلات','x')").run();

const add = (over = {}) => {
  const row = {
    user_id: 1, title: 'إعلان', description: '', price: 10, price_minor: 1000,
    category_id: 1, governorate: 'القاهرة', status: 'active', deleted_at: null, review_reason: null,
    featured: 0, listing_type: 'sale', created_at: '2026-12-10 00:00:00', ...over,
  };
  return db.prepare(`INSERT INTO listings(user_id,title,description,price,price_minor,category_id,governorate,status,deleted_at,review_reason,featured,listing_type,created_at)
    VALUES (@user_id,@title,@description,@price,@price_minor,@category_id,@governorate,@status,@deleted_at,@review_reason,@featured,@listing_type,@created_at)`).run(row).lastInsertRowid;
};
const refuses = (fn) => { try { fn(); return false; } catch { return true; } };

test('governorates and cities are rows, not a JS array', () => {
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM governorates').get().n, 27);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM cities').get().n >= 150, 'the starter city list is missing');
  // المحلة الكبرى is in الغربية, not الدقهلية: the kind of mistake a free-text column cannot catch
  const mahalla = db.prepare(`SELECT g.slug AS gov FROM cities c JOIN governorates g ON g.id=c.governorate_id WHERE c.name_ar='المحلة الكبرى'`).get();
  assert.equal(mahalla.gov, 'gharbia');
  // a listing linked by id, and the text kept for display
  const id = add({ governorate: 'الغربية' });
  db.prepare('UPDATE listings SET governorate_id=(SELECT id FROM governorates WHERE name_ar=?) WHERE id=?').run('الغربية', id);
  const row = db.prepare('SELECT governorate, governorate_id FROM listings WHERE id=?').get(id);
  assert.ok(row.governorate_id > 0);
  assert.equal(row.governorate, 'الغربية');
});

test('status is a closed set of eight values', () => {
  for (const status of ['active', 'pending', 'sold', 'rented', 'hidden', 'rejected', 'expired']) {
    assert.ok(add({ status, review_reason: status === 'pending' ? 'type_change' : null }) > 0, `${status} was refused`);
  }
  assert.ok(add({ status: 'deleted', deleted_at: '2026-12-10 00:00:00' }) > 0);
  // the name the client sees is not a database state
  assert.ok(refuses(() => add({ status: 'published' })), 'published must not be a column value');
  assert.ok(refuses(() => add({ status: 'under_review' })), 'under_review was replaced by pending + review_reason');
  assert.ok(refuses(() => add({ status: 'anything' })));
});

test('deleted and deleted_at can never disagree', () => {
  assert.ok(refuses(() => add({ status: 'deleted' })), 'deleted without a timestamp');
  assert.ok(refuses(() => add({ status: 'hidden', deleted_at: '2026-12-10 00:00:00' })), 'timestamp without deleted');
  assert.ok(refuses(() => add({ status: 'active', deleted_at: '2026-12-10 00:00:00' })));
});

test('a held listing always says why it is held', () => {
  assert.ok(refuses(() => add({ status: 'pending' })), 'pending with no reason');
  assert.ok(refuses(() => add({ status: 'pending', review_reason: 'because' })), 'an invented reason');
  assert.ok(add({ status: 'pending', review_reason: 'risk' }) > 0);
  // the reason is only meaningful on a hold
  assert.ok(refuses(() => add({ status: 'active', review_reason: 'risk' })) === false, 'a reason on an active listing is allowed but pointless');
});

test('two images cannot share a position in the same listing', () => {
  const id = add();
  db.prepare("INSERT INTO listing_images(listing_id,filename,position) VALUES (?,?,0)").run(id, 'a.jpg');
  assert.ok(refuses(() => db.prepare("INSERT INTO listing_images(listing_id,filename,position) VALUES (?,?,0)").run(id, 'b.jpg')));
  // the same position in a different listing is fine
  const other = add();
  db.prepare("INSERT INTO listing_images(listing_id,filename,position) VALUES (?,?,0)").run(other, 'c.jpg');
});

test('a file has one owner row', () => {
  db.prepare("INSERT INTO media(user_id,kind,key) VALUES (1,'listing','/uploads/a.jpg')").run();
  assert.ok(refuses(() => db.prepare("INSERT INTO media(user_id,kind,key) VALUES (1,'listing','/uploads/a.jpg')").run()));
  assert.ok(refuses(() => db.prepare("INSERT INTO media(user_id,kind,key) VALUES (1,'nonsense','/uploads/z.jpg')").run()));
});

test('a chat file points at its message and its conversation, and outlives both', () => {
  const lid = add();
  db.prepare('INSERT INTO conversations(listing_id,buyer_id,seller_id) VALUES (?,1,1)').run(lid);
  const conv = db.prepare('SELECT MAX(id) AS id FROM conversations').get().id;
  db.prepare("INSERT INTO messages(conversation_id,sender_id,body) VALUES (?,1,'صورة')").run(conv);
  const mid = db.prepare('SELECT MAX(id) AS id FROM messages').get().id;
  // The server writes both from the same row, so a GET /chat-media/:name is authorised by reading one
  // media row: the caller must be a member of that conversation, not someone who guessed the file name.
  db.prepare("INSERT INTO media(user_id,kind,key,message_id,conversation_id) VALUES (1,'chat','chat-media/x.jpg',?,?)").run(mid, conv);
  const row = () => db.prepare("SELECT message_id, conversation_id FROM media WHERE key='chat-media/x.jpg'").get();
  assert.equal(row().message_id, mid);
  assert.equal(row().conversation_id, conv);
  db.prepare('DELETE FROM messages WHERE id=?').run(mid);
  assert.equal(row().message_id, null, 'the file row survives the message and loses only the link');
  assert.equal(row().conversation_id, conv, 'the conversation link survives the message');
});

test('search finds a listing through the normalization, and follows edits and deletes', () => {
  const id = add({ title: 'آيفون ١٢٣ برو', description: 'موبايل بحالة ممتازة' });
  const found = (term) => db.prepare('SELECT COUNT(*) AS n FROM listings_fts WHERE listings_fts MATCH ?').get(term).n;
  assert.equal(found('ايفون'), 1, 'ايفون must find آيفون');
  assert.equal(found('ايفو*'), 1, 'a prefix must match');
  assert.equal(found('ممتازه'), 1, 'ة and ه must unify');
  // AT THE INDEX LEVEL, not the API: `found` runs MATCH against listings_fts directly. The index is
  // trigram since migration 20, so it indexes three-character runs and a MATCH shorter than three
  // characters returns zero rows without raising (measured: «ب» returns 0 where LIKE returns 100,038).
  // The API serves short queries through searchClause's instr branch, which this file does not call.
  assert.equal(found('123'), 1, 'Arabic-Indic digits must match ASCII on a term the index can serve');
  assert.equal(found('12'), 0, 'a MATCH under three characters returns nothing: trigram indexes 3-char runs');
  db.prepare("UPDATE listings SET title='سامسونج جالاكسي' WHERE id=?").run(id);
  assert.equal(found('ايفون'), 0, 'an edit must remove the old words');
  assert.equal(found('سامسونج'), 1, 'an edit must add the new words');
  db.prepare('DELETE FROM listings WHERE id=?').run(id);
  assert.equal(found('سامسونج'), 0, 'a deleted listing must leave the index');
});

test('the redundant indexes are gone and the feed has its own', () => {
  const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name));
  for (const gone of ['idx_listings_category', 'idx_listings_status', 'idx_messages_conv', 'idx_notif_user', 'idx_listings_deleted']) {
    assert.ok(!names.has(gone), `${gone} is a prefix of another index and should be dropped`);
  }
  assert.ok(names.has('idx_listings_feed'));
  // The exact shape matters: descending on both columns so the feed's ORDER BY needs no sort, and
  // partial so the index holds only the rows the feed can show. Whether the planner picks it is a cost
  // decision that depends on the table's statistics (measured on 100k rows: 11 ms per page without it,
  // 0.0 ms with it); the contract this test guards is that the index is there and is the right one,
  // and schema-check keeps it that way on every boot.
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name='idx_listings_feed'").get()?.sql || '';
  assert.match(sql, /featured DESC/);
  assert.match(sql, /created_at DESC/);
  assert.match(sql, /WHERE status='active'/);
});

test('the pragmas the app relies on are set in code, not left to the driver default', () => {
  assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
  assert.equal(db.pragma('synchronous', { simple: true }), 1);   // NORMAL
  assert.equal(db.pragma('busy_timeout', { simple: true }), 5000);
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
});

test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// Migration 24 added two tables the webhook writes to. A table the startup check does not know about is a
// table that can be missing on the day the first webhook arrives, which is the worst possible moment to
// find out: the provider gets a 500 and a payment sits unsettled. So the check names them, and this test
// proves it by dropping one from a copy and watching the check say so.
test('the schema check knows the payment tables: dropping one is a startup failure, not a surprise later', async () => {
  const { checkSchema } = await import('../server/schema-check.js');
  const Database = (await import('better-sqlite3')).default;
  const file = path.join(dir, 'schema-drop.db');
  fs.writeFileSync(file, db.serialize());
  const copy = new Database(file);
  const clean = checkSchema(copy, {});
  assert.ok(!clean.problems.some((p) => p.includes('payment_')), `a fresh database reports: ${clean.problems.join('; ')}`);
  copy.exec('DROP TABLE payment_events');
  const broken = checkSchema(copy, {});
  assert.ok(broken.problems.includes('table missing: payment_events'), `expected the missing table to be named, got: ${broken.problems.join('; ')}`);
  copy.close();
});
