#!/usr/bin/env bash
# Each guard behind the card heart is reverted, the suite must go red on the exact check that guards it, the file
# is restored byte-identical (cmp), and the suite must go green again.
set -u
cd /tmp/souq/mobile/rn || exit 1
T=tests/favorite-hearts.test.mjs
bite() { # name file expect python-patch backup
  local name="$1" file="$2" expect="$3" patch="$4" bak="$5"
  cp "$file" "$bak"
  python3 - "$file" <<PY
import sys
p = sys.argv[1]
s = open(p, encoding='utf8').read()
$patch
open(p, 'w', encoding='utf8').write(s)
PY
  local out
  out=$(node "$T" 2>&1)
  if echo "$out" | grep -q "FAIL $expect"; then
    echo "BITES  [$name]"
    echo "         red on: $(echo "$out" | grep -m1 "FAIL $expect" | cut -c1-110)"
  else
    echo "NOBITE [$name] expected a FAIL containing: $expect"
    echo "$out" | grep -E '^FAIL|passed,' | head -5
  fi
  cp "$bak" "$file"
  if cmp -s "$file" "$bak"; then echo "         restored byte-identical (cmp)"; else echo "         RESTORE DIFFERS"; fi
}

bite "an unverified session still gets a heart" src/favorite-mark.ts "an unverified session gets no heart" \
"s = s.replace('  if (i.unverified) return false;\n', '')
assert 'if (i.unverified) return false;' not in s" /tmp/hbite1.ts

bite "the heart flips locally instead of following the server" src/favorite-mark.ts "an answer that says \"not saved\" does not fill an empty heart" \
"s = s.replace(\"return typeof f === 'boolean' ? f : prev;\", 'return !prev;')
assert 'return !prev;' in s" /tmp/hbite2.ts

bite "a second tap is queued instead of dropped" src/favorite-mark.ts "a heart with a toggle in the air refuses the second tap" \
"s = s.replace('  return !inFlight;', '  return true;')
assert 'return true;' in s" /tmp/hbite3.ts

bite "the toggle skips the session guard" components/FavoriteHeart.tsx "the toggle goes through the session guard" \
"s = s.replace('readPrivate(() => toggleFavorite(listingId))', 'toggleFavorite(listingId)')
assert 'readPrivate(() => toggleFavorite' not in s" /tmp/hbite4.tsx

bite "a late list answer overwrites a fresh tap" components/FavoriteHeart.tsx "the list's own answer re-seeds it" \
"s = s.replace('if (!inFlight.current) setSaved(!!isFavorite);', 'setSaved(!!isFavorite);')
assert 'if (!inFlight.current) setSaved' not in s" /tmp/hbite5.tsx

bite "the heart flips on the tap, not on the answer" components/FavoriteHeart.tsx "the heart moves only to the answer the module accepted" \
"s = s.replace('const next = afterToggle(saved, r);', 'const next = !saved;')
assert 'const next = !saved;' in s" /tmp/hbite6.tsx

bite "the grid card loses its heart" components/ListingCard.tsx "the grid card carries the heart" \
"s = s.replace('''        <FavoriteHeart listingId={listing.id} isFavorite={listing.is_favorite} />\n''', '')
assert s.count('<FavoriteHeart ') == 1" /tmp/hbite7.tsx

echo
echo "=== every file back in place, the suite green ==="
node "$T" 2>&1 | tail -2
