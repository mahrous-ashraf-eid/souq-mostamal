#!/usr/bin/env bash
# Each guard is reverted, the suite must go red on the exact check that guards it, the file is restored
# byte-identical (cmp), and the suite must go green again.
set -u
cd /tmp/souq/mobile/rn || exit 1
T=tests/favorites.test.mjs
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

bite "the list read outside readPrivate" app/favorites.tsx "the list is read through the session guard" \
"s = s.replace('readPrivate(fetchMyFavorites)', 'fetchMyFavorites()')
assert 'readPrivate(fetchMyFavorites)' not in s" /tmp/fbite1.tsx

bite "the row goes away on any answer" app/favorites.tsx "a row leaves the list only when the server says it is no longer saved" \
"s = s.replace('r && r.favorite === false', 'r')
assert 'r.favorite === false' not in s" /tmp/fbite2.tsx

bite "no guard against a second tap" app/favorites.tsx "a second tap is refused by the ref guard" \
"s = s.replace('if (inFlight.current !== null) return;', '')
assert 'inFlight.current !== null' not in s" /tmp/fbite3.tsx

bite "un-saving leaves the row behind" src/favorites-view.ts "un-saving one row takes exactly that row away" \
"s = s.replace('return list.filter((l) => l.id !== id);', 'return list;')
assert 'l.id !== id' not in s" /tmp/fbite4.ts

bite "a lost verification still paints the rows" src/favorites-view.ts "a lost verification hides the rows even when they are in memory" \
"s = s.replace('  if (s.unverified || s.stale) return \'unverified\';\n', '')
assert \"s.unverified || s.stale\" not in s" /tmp/fbite5.ts

bite "the heart on the ad page read outside the guard" "app/listing/[id].tsx" "and toggles through the guard" \
"s = s.replace('readPrivate(() => toggleFavorite(data.id))', 'toggleFavorite(data.id)')
assert 'readPrivate(() => toggleFavorite' not in s" /tmp/fbite6.tsx

echo
echo "=== every file back in place, the suite green ==="
node "$T" 2>&1 | tail -2
