// The demo data obeys the rental rule, and the seed refuses to finish if it ever stops.
//
// Why this file exists: on 10 Dec 2026 the API refused a rental in electronics (test/run.js proved
// both directions) while seed.js published six rentals in electronics, appliances and sports through
// raw SQL, where no route check could see them. The form hid the option and the browse page showed the
// ads anyway. The fix is one shared list (server/rent-policy.js) plus this guard, which reads the
// database instead of the arrays, so a new insert path is covered too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-rent-guard-'));
process.env.SOUQ_DATA_DIR = dir;
process.env.SOUQ_DB = path.join(dir, 'souq.db');
const { default: db } = await import('../server/db.js');
const { seed, assertRentCategories } = await import('../server/seed.js');
const { RENT_CATEGORIES } = await import('../server/rent-policy.js');

seed({ force: true });

const rentRows = () => db.prepare(`SELECT l.title, c.slug FROM listings l JOIN categories c ON c.id=l.category_id WHERE l.listing_type='rent'`).all();
const refusedRent = () => rentRows().filter((r) => !RENT_CATEGORIES.includes(r.slug));

test('the seeded demo rents only what the API lets anyone rent', () => {
  assert.equal(refusedRent().length, 0, refusedRent().map((r) => `${r.title} (${r.slug})`).join(', '));
  assert.deepEqual(rentRows().map((r) => r.slug).sort(), ['vehicles', 'vehicles']);
});

test('the six former rentals are on sale in the categories they belong to', () => {
  const expected = {
    'كاميرا كانون EOS 250D': 'electronics',
    'لاب توب HP Core i7 جيل 11': 'electronics',
    'غسالة توشيبا 8 كيلو فول أوتوماتيك': 'appliances',
    'بلايستيشن 5 مع يدين ولعبتين': 'sports',
    'ديب فريزر كريازي 5 درج': 'appliances',
    'دراجة هوائية جبلية 26 بوصة': 'sports',
  };
  for (const [title, slug] of Object.entries(expected)) {
    const row = db.prepare('SELECT l.listing_type, c.slug FROM listings l JOIN categories c ON c.id=l.category_id WHERE l.title=?').get(title);
    assert.ok(row, `missing from the demo: ${title}`);
    assert.equal(row.listing_type, 'sale', title);
    assert.equal(row.slug, slug, title);
  }
});

test('every rental request in the demo points at a real rental', () => {
  const bad = db.prepare("SELECT r.id, l.title, l.listing_type FROM rent_requests r JOIN listings l ON l.id=r.listing_id WHERE l.listing_type!='rent'").all();
  assert.equal(bad.length, 0, JSON.stringify(bad));
  assert.ok(db.prepare('SELECT COUNT(*) c FROM rent_requests').get().c >= 3, 'the demo should still show rental history');
});

test('the guard refuses a rental row in a category the API refuses', () => {
  assert.equal(assertRentCategories(), true);
  const cat = db.prepare("SELECT id FROM categories WHERE slug='mobiles'").get();
  const uid = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get().id;
  const ins = db.prepare('INSERT INTO listings(user_id,title,price,category_id,governorate,listing_type,rent_period) VALUES (?,?,?,?,?,?,?)')
    .run(uid, 'حارس: موبايل للإيجار', 100, cat.id, 'القاهرة', 'rent', 'day');
  try {
    assert.throws(() => assertRentCategories(), /rental ads in categories the API refuses/);
  } finally {
    db.prepare('DELETE FROM listings WHERE id=?').run(ins.lastInsertRowid);
  }
  assert.equal(assertRentCategories(), true, 'the guard must pass again once the bad row is gone');
});
