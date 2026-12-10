// Which categories a rental ad may use. Rent only makes sense for something you can hand back: a
// car, a home, a service. «إيجار موبايل» is not a rental, it is a confusing ad.
//
// This list lives here, not in the API and not in the seed, because on 10 Dec 2026 the two
// disagreed: the API refused a rental outside these three (test/run.js proved both directions) while
// the demo seed published six rentals in electronics/appliances/sports, straight through SQL, where
// no route check could see them. The form hid the option, the API refused it, and the browse page
// showed it anyway. One list, imported by both, is the fix; seed.js also asserts it after inserting.
export const RENT_CATEGORIES = ['vehicles', 'property', 'services'];

export const rentAllowed = (slug) => RENT_CATEGORIES.includes(slug);
