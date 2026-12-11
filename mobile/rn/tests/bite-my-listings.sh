#!/usr/bin/env bash
# Each guard is reverted, the suite must go red on the exact check that guards it, the file is restored
# byte-identical (cmp), and the suite must go green again. A guard that cannot be made to bite protects nothing.
set -u
cd /tmp/souq/mobile/rn || exit 1
T=tests/my-listings.test.mjs
bite() { # name file expect-substring python-patch backup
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
    echo "         red on: $(echo "$out" | grep -m1 "FAIL $expect" | cut -c1-120)"
  else
    echo "NOBITE [$name] expected a FAIL containing: $expect"
    echo "$out" | grep -E '^FAIL|passed,' | head -5
  fi
  cp "$bak" "$file"
  if cmp -s "$file" "$bak"; then echo "         restored byte-identical (cmp)"; else echo "         RESTORE DIFFERS"; fi
}

# 1. a sold ad offered «اتباع» again
bite "sold offered on a sold ad" src/my-listings-view.ts "a sold ad gets repost instead of sold" \
"s = s.replace(\"if (l.status === 'active') out.push({ key: 'sold'\", \"if (l.status === 'active' || l.status === 'sold') out.push({ key: 'sold'\")
assert \"|| l.status === 'sold') out.push({ key: 'sold'\" in s" /tmp/bite1.ts

# 2. the cycle never leaves the screen, so a page left open acts on a cycle that moved
bite "the cycle is never sent" src/my-listings-view.ts "the cycle comes off the card" \
"s = s.replace('export function expectedCycle(l: Listing & { sale_cycle?: number | null }): number | null {', 'export function expectedCycle(l: Listing & { sale_cycle?: number | null }): number | null {\n  if (1) return null;')
assert 'if (1) return null' in s" /tmp/bite2.ts

# 3. the list read without the session guard
bite "the list read outside readPrivate" app/my-listings.tsx "the list is read through the session guard" \
"s = s.replace('readPrivate(fetchMyListings)', 'fetchMyListings()')
assert 'readPrivate(fetchMyListings)' not in s" /tmp/bite3.tsx

# 4. delete without asking
bite "delete without the confirm modal" app/my-listings.tsx "delete asks before it deletes" \
"s = s.replace(\"    if (key === 'delete') {\n      setConfirmFor(l);\n      return;\n    }\n\", '')
assert 'setConfirmFor(l);' not in s" /tmp/bite4.tsx

# 5. the repeat sale read as a failure
bite "a repeat sale read as an error" src/my-listings-view.ts "a repeat that answers with the existing sale" \
"s = s.replace(\"if (e.already) return 'الإعلان ده متسجل «اتباع» بالفعل';\n\", '')
assert 'if (e.already)' not in s" /tmp/bite5.ts

# 6. every row lumped into one section
bite "statuses not split into sections" src/my-listings-view.ts "the list is split into نشط / تم البيع / مقفول" \
"s = s.replace(\"  if (l.status === 'sold') return 'sold';\n\", '')
assert \"if (l.status === 'sold') return 'sold';\" not in s" /tmp/bite6.ts

# 7. an edit that forgets the ad's photos (the form always sends `images`, so an empty list deletes them)
bite "the edit form forgets the photos" "app/(tabs)/sell.tsx" "the edit form prefills the ad's own photos" \
"s = s.replace(\"        setImages(l.images?.length ? l.images : l.image ? [l.image] : []);\n\", '')
assert 'setImages(l.images' not in s" /tmp/bite7.tsx

echo
echo "=== every file back in place, the suite green ==="
node "$T" 2>&1 | tail -2
