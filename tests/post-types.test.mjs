// P0-6, the half the form owed: rent may only be offered where the server accepts it.
//
// server/rent-policy.js owns the list, /api/meta marks each category with rent_allowed, and
// validateListingBody refuses rent elsewhere. Post.jsx offered «إيجار» for every category anyway,
// so the form promised something the API rejects. These are the two directions plus the fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rentAllowedFor, typeOptions, fixListingType } from '../web/src/post-types.js';

// the shape /api/meta returns: categories with the flag the server computed
const cats = [
  { id: 1, slug: 'mobiles', rent_allowed: false },
  { id: 5, slug: 'vehicles', rent_allowed: true },
  { id: 3, slug: 'appliances', rent_allowed: false },
];

test('a category the server allows rent offers all three types', () => {
  assert.deepEqual(typeOptions(cats, 5), ['sale', 'rent', 'donate']);
  assert.equal(rentAllowedFor(cats, 5), true);
});

test('a category the server refuses rent never offers it, but keeps sale and donate', () => {
  assert.deepEqual(typeOptions(cats, 1), ['sale', 'donate']);
  assert.equal(rentAllowedFor(cats, 1), false);
});

test('the id may arrive as a string from a form value', () => {
  assert.deepEqual(typeOptions(cats, '5'), ['sale', 'rent', 'donate']);
  assert.deepEqual(typeOptions(cats, '3'), ['sale', 'donate']);
});

test('switching to a category that refuses rent drops a rent already chosen', () => {
  assert.equal(fixListingType(cats, 1, 'rent'), 'sale');
  assert.equal(fixListingType(cats, 3, 'rent'), 'sale');
});

test('an allowed choice is left exactly as it was', () => {
  assert.equal(fixListingType(cats, 5, 'rent'), 'rent');
  assert.equal(fixListingType(cats, 5, 'donate'), 'donate');
  assert.equal(fixListingType(cats, 1, 'donate'), 'donate');
});

test('no category yet, or an unknown one, offers no rent', () => {
  assert.deepEqual(typeOptions(cats, ''), ['sale', 'donate']);
  assert.deepEqual(typeOptions(cats, 999), ['sale', 'donate']);
  assert.deepEqual(typeOptions(undefined, 5), ['sale', 'donate']);
  assert.equal(fixListingType(cats, '', 'rent'), 'sale');
});

test('the form reads the same flag the server writes, for every category', () => {
  for (const c of cats) {
    assert.equal(rentAllowedFor(cats, c.id), c.rent_allowed, c.slug);
    assert.equal(typeOptions(cats, c.id).includes('rent'), c.rent_allowed, c.slug);
  }
});
