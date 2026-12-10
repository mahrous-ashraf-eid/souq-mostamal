// P0-6: rent is a server decision, so the form may only offer what the server accepts.
//
// /api/meta already returns `rent_allowed` per category (server/rent-policy.js owns the list) and
// validateListingBody refuses rent in any other category. The form used to offer «إيجار» everywhere
// anyway, so a person could pick it, fill two steps, and be told no. One helper, used by the picker
// and by the category change, keeps the form and the rule in step.
export function rentAllowedFor(categories, categoryId) {
  const c = (categories || []).find((x) => Number(x.id) === Number(categoryId));
  return !!(c && c.rent_allowed);
}

// the types a category may actually be published as
export function typeOptions(categories, categoryId) {
  const out = ['sale'];
  if (rentAllowedFor(categories, categoryId)) out.push('rent');
  out.push('donate');
  return out;
}

// a type that is not allowed for this category falls back to sale, never stays on the refused value
export function fixListingType(categories, categoryId, listingType) {
  return typeOptions(categories, categoryId).includes(listingType) ? listingType : 'sale';
}
