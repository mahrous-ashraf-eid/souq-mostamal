// The search matching rule, in one place, with no server and no database attached.
//
// Why it is its own module: the matching used to be built inline inside the /api/listings handler as
// a chain of `LIKE '%word%'` conditions, which meant nothing could test it without booting the whole
// server, and the only way to know what it produced was to read the string. Now the clause is a
// value: `searchClause(groups, join, normSql, normDesc)` returns `{ sql, params }`, and a test can
// run it against a fixture database and compare its answer with the old LIKE clause on the same rows.
//
// What it needs from the index (architect's file, not this one): a `listings_fts` FTS5 table, rowid =
// listings.id, columns title and description, built on the *normalized* text, with the trigram
// tokenizer, kept in sync by triggers.
//   - normalized, because searching «اكتوبر» must find «أكتوبر»: measured on a 100k copy, an index
//     over the raw text found 0 of 12500 rows for اكتوبر and 5000 of 10000 for ايفون.
//   - trigram, because today `LIKE '%بايل%'` finds «موبايل». A word-token index (unicode61) matches
//     whole words and prefixes only, so those rows would silently disappear: measured, بايل matched
//     6666 rows both ways with trigram and 0 with unicode61.
//   - the cost of trigram: measured with dbstat on a 100k copy, two columns, the trigram index is
//     85.4 MB against 17.8 MB for unicode61 (both include index overhead; the earlier 39 vs 5.8 figure
//     came from a smaller index shape and should not be quoted).

// trigram needs three characters; a shorter term cannot be looked up in the index at all
export const FTS_MIN = 3;

export const ftsPhrase = (v) => '"' + String(v).replace(/"/g, '""') + '"';

export const ftsGroup = (variants) => (variants.length === 1
  ? ftsPhrase(variants[0])
  : '(' + variants.map(ftsPhrase).join(' OR ') + ')');

// groups: one array of normalized variants per typed word (expand() supplies the synonyms)
// join:   ' AND ' when every word must match, ' OR ' for the relaxed retry
// Both columns, title and description, always: a suggestion that finds what the search itself finds is
// truer than a suggestion that only reads titles. There is no per-call column filter, on purpose.
export function searchClause(groups, join, normSql, normDesc) {
  const big = [];
  const short = [];
  for (const g of groups) {
    const usable = g.filter((v) => v.length >= FTS_MIN);
    if (usable.length) big.push(usable);
    // a term the index cannot serve is a substring test on the rows the index already matched, so
    // its cost follows the result set and never the table
    for (const s of g.filter((v) => v.length < FTS_MIN)) short.push(s);
  }
  const parts = [];
  const params = [];
  if (big.length) {
    parts.push('l.id IN (SELECT rowid FROM listings_fts WHERE listings_fts MATCH ?)');
    params.push(big.map(ftsGroup).join(join));
  }
  for (const s of short) { parts.push(`instr(${normSql} || ' ' || ${normDesc}, ?) > 0`); params.push(s); }
  if (!parts.length) return { sql: '0', params: [] };
  return { sql: parts.length === 1 ? parts[0] : '(' + parts.join(join) + ')', params };
}
