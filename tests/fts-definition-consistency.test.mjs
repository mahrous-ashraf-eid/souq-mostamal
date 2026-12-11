// One definition of "the text the search index holds", or none.
//
// Migration 13 builds the indexed text from a UNIFY list written inline inside its `up()`. Migration 16
// re-states the table, the triggers and the rebuild, and it builds the same expression from a
// module-level list. Two copies of a normalization table is exactly how a search index goes quietly
// wrong: one side gains a rule, the index is rebuilt with the other, and every new row disagrees with
// the rows that were backfilled. This test reads both lists out of the source and fails if they differ,
// so the second copy cannot drift without someone deleting this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SEARCH_FOLD_RULES, foldSearchColumn, normalizeSearchText } from '../server/migrations.js';

const src = fs.readFileSync(new URL('../server/migrations.js', import.meta.url), 'utf8');

// `const UNIFY = [...]` inside migration 13. A pair is `['\u0623', '\u0627']` or `['\u0660', '0']`:
// the replacement is sometimes an escape and sometimes a plain character, which is why a reader that
// only accepts escapes stops after the first five pairs.
function listFrom(source, marker) {
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, `${marker} not found: this test is reading a file that no longer has the shape it checks`);
  const end = source.indexOf('];', at);
  const block = source.slice(at, end);
  const pairs = [...block.matchAll(/\['\\u([0-9A-Fa-f]{4})',\s*'(?:\\u([0-9A-Fa-f]{4})|([^'\\]))'\]/g)]
    .map((m) => [parseInt(m[1], 16), m[2] ? parseInt(m[2], 16) : m[3].codePointAt(0)]);
  // The count is read from the file, not written here: if someone adds a pair, the reader has to see it.
  const declared = (block.match(/\['\\u[0-9A-Fa-f]{4}'/g) || []).length;
  assert.equal(pairs.length, declared, `the reader found ${pairs.length} pairs but the list declares ${declared}`);
  return pairs;
}

// Migration 19 extends 13 on purpose: it removes tashkeel and tatweel, which 13 left to the tokenizer
// and the tokenizer does not do. Migration 23 adds the Turkish i rules and the combining dot, because
// `İstanbul` was not findable by `istanbul`. Both extensions are declared here by name, so an accidental
// extra rule fails this test instead of quietly changing what every future row indexes as.
//
// This test went red on v19 for the right reason and the wrong target: it declared 19's addition and
// nothing else, so 23's three rules read as an accident. The rules were in the code and in the list; the
// declaration was stale. The set below is what the migration chain adds on top of 13, and it is still
// spelled out by name so a fourth addition cannot arrive unnoticed.
const TASHKEEL_AND_TATWEEL = [0x064B, 0x064C, 0x064D, 0x064E, 0x064F, 0x0650, 0x0651, 0x0652, 0x0640];
const MIGRATION_23_TURKISH_I = [0x0130, 0x0131, 0x0307];
const DECLARED_ADDITIONS = [...TASHKEEL_AND_TATWEEL, ...MIGRATION_23_TURKISH_I];

test('the fold list is the migration 13 list plus the declared tashkeel removal', () => {
  const thirteen = listFrom(src, 'const UNIFY = [');
  const foldList = SEARCH_FOLD_RULES.map(([from, to]) => [from.codePointAt(0), to === '' ? -1 : to.codePointAt(0)]);
  assert.ok(thirteen.length > 5, `parsed only ${thirteen.length} pairs out of migration 13: the reader is stopping early`);
  // Compared as a set, not as a prefix and a suffix. Migration 19's rules sit at the head of the shared
  // list and migration 23's at the tail, so the old slice-and-compare model read a correct list as a
  // disagreement. What has to hold is the relationship: take the declared additions out and what remains
  // is migration 13's list, in order.
  const added = foldList.filter(([from]) => DECLARED_ADDITIONS.includes(from));
  const shared = foldList.filter(([from]) => !DECLARED_ADDITIONS.includes(from));
  assert.deepEqual(shared, thirteen, 'the shared part of the two lists differs: the index and the backfill would disagree');
  assert.deepEqual(added.map(([from]) => from), DECLARED_ADDITIONS, 'the added rules are not the declared 19 + 23 extensions');
  // 19 deletes its characters; 23 maps two of them to a Latin i, which is the point of those rules.
  for (const [from, to] of added) {
    if (MIGRATION_23_TURKISH_I.includes(from) && from !== 0x0307) assert.equal(to, 0x69, `rule ${from.toString(16)} must fold to a Latin i`);
    else assert.equal(to, -1, `rule ${from.toString(16)} must delete the character, not replace it`);
  }
});

test('the index and the query agree that tashkeel is not part of a word', () => {
  // The query side strips harakat in server/index.js normAr; the index now does the same, so the same
  // word typed with and without them has one form. Measured before the fix: MATCH 'محمد' = 0 and
  // MATCH 'م' = 1 for a title written «مُحَمَّد».
  assert.equal(normalizeSearchText('مُحَمَّد'), 'محمد');
  assert.equal(normalizeSearchText('مـحـمـد'), 'محمد');
});

test('the index has one live definition, and it is the trigram one', () => {
  const defs = [...src.matchAll(/CREATE VIRTUAL TABLE (?:IF NOT EXISTS )?listings_fts USING fts5\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(defs.length >= 3, `expected the index table declared at least three times, found ${defs.length}`);
  // Exactly one definition is live: the trigram two-column table migration 20 creates. A second live
  // definition is the failure this guards, because the triggers write to whichever table exists.
  const trigram = defs.filter((d) => /tokenize='trigram'/.test(d));
  assert.equal(trigram.length, 1, `expected exactly one trigram definition, found ${trigram.length}: ${trigram.join(' | ')}`);
  assert.match(trigram[0], /^title, description,/, 'the trigram index must keep both columns');
  // 13's one-column table and 18/19's unicode61 two-column table are history, but they still have to
  // agree with each other: that is the shape a database that stops at 19 has, and 20 replaces it.
  const unicodeTwoColumn = defs.filter((d) => d.startsWith('title, description,') && /tokenize='unicode61/.test(d));
  assert.ok(unicodeTwoColumn.length >= 1, `no unicode61 two-column definition found: ${defs.join(' | ')}`);
  for (const def of unicodeTwoColumn) assert.equal(def, unicodeTwoColumn[0], `two unicode61 definitions differ: ${unicodeTwoColumn.join(' | ')}`);
  assert.equal(new Set(defs).size, 3, `more than three index shapes in the file: ${[...new Set(defs)].join(' | ')}`);
});

test('the rebuild writes the same text the insert trigger writes', () => {
  // Both go through foldSearchColumn, and this pins that they really are the same expression rather than
  // one of them having been inlined by hand at some point.
  assert.equal(foldSearchColumn('new'), foldSearchColumn('listings').replaceAll('listings', 'new'));
  assert.match(foldSearchColumn('l'), /^REPLACE\(/);
});

test('the exported query normalizer applies the same rules the index does', () => {
  assert.equal(normalizeSearchText('آيفون'), 'ايفون');
  assert.equal(normalizeSearchText('أيفون'), 'ايفون');
  assert.equal(normalizeSearchText('إيفون'), 'ايفون');
  assert.equal(normalizeSearchText('سيارة'), 'سياره');
  assert.equal(normalizeSearchText('مصطفى'), 'مصطفي');
  assert.equal(normalizeSearchText('١٢٣'), '123');
  assert.equal(normalizeSearchText('۱۲۳'), '123');
  assert.equal(normalizeSearchText(null), '');
});
