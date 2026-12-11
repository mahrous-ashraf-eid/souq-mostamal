import test from 'node:test';
import assert from 'node:assert/strict';
process.env.MEILI_URL = 'http://meili.test';
process.env.MEILI_KEY = 'test-master-key';
const m = await import('../server/search/meili.js');

test('searchIds returns ranked ids with bearer key; any failure returns null (SQLite fallback)', async () => {
  let seen;
  const ok = async (url, o) => { seen = { url, o }; return { ok: true, json: async () => ({ hits: [{ id: 7 }, { id: 3 }, { id: 'x' }] }) }; };
  assert.deepEqual(await m.searchIds('ايفون', 50, ok), [7, 3]);
  assert.equal(seen.url, 'http://meili.test/indexes/souq_listings/search');
  assert.equal(seen.o.headers.Authorization, 'Bearer test-master-key');
  assert.equal(JSON.parse(seen.o.body).q, 'ايفون');
  assert.equal(await m.searchIds('x', 10, async () => ({ ok: false, status: 500 })), null);
  assert.equal(await m.searchIds('x', 10, async () => { throw new Error('down'); }), null);
});

test('documents sent to the index never carry phone, pin or user ids', () => {
  const d = m.toDoc({ id: 1, title: 't', description: 'd', city: 'c', governorate: 'g', phone: '0100', pin: '1', user_id: 9 });
  assert.deepEqual(Object.keys(d).sort(), ['city', 'description', 'governorate', 'id', 'title']);
});
