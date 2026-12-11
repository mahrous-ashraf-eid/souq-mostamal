#!/usr/bin/env bash
# Each rule behind «اطلبها» is reverted, the suite must go red on the exact check that guards it, the file is restored
# byte-identical (cmp), and the suite must go green again.
set -u
cd /tmp/souq/mobile/rn || exit 1
T=tests/wanted.test.mjs
bite() {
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

bite "the poster gets the answer button on their own post" src/wanted-view.ts "the person who posted it may not" \
"s = s.replace('  return s.userId !== s.postUserId;', '  return true;')
assert 'return true;' in s" /tmp/wbite1.ts

bite "no budget is written as 0 pounds" src/wanted-view.ts "no budget says so" \
"s = s.replace(\"  return n > 0 ? \`ميزانية لحد \${formatAmount(n)}\` : BUDGET_ANY;\", '  return \`ميزانية لحد \${formatAmount(n)}\`;')
assert 'BUDGET_ANY' in s" /tmp/wbite2.ts

bite "a two-letter title is accepted" src/wanted-view.ts "a title of two characters is not enough" \
"s = s.replace('.trim().length >= 3', '.trim().length >= 2')
assert 'length >= 2' in s" /tmp/wbite3.ts

bite "an offer on a closed post reads as a generic failure" src/wanted-view.ts "an offer on a post that closed" \
"s = s.replace('  if (status === 404) return OFFER_GONE;', '  if (status === 404) return OFFER_FAILED;')
assert 'status === 404) return OFFER_FAILED' in s" /tmp/wbite4.ts

bite "the budget field takes anything typed" src/wanted-view.ts "the field takes digits only" \
"s = s.replace(\"(text || '').replace(/[^\\\\d]/g, '').slice(0, 9)\", \"(text || '')\")
assert 'slice(0, 9)' not in s" /tmp/wbite5.ts

bite "the offer call skips the session guard" app/wanted.tsx "offering goes through the guard" \
"s = s.replace('readPrivate(() => offerOnWanted(offerFor.id, listingId))', 'offerOnWanted(offerFor.id, listingId)')
assert 'readPrivate(() => offerOnWanted' not in s" /tmp/wbite6.tsx

bite "a second tap is not refused" app/wanted.tsx "a second tap is refused" \
"s = s.replace('if (inFlight.current) return;', '// guard removed', 1)
assert s.count('if (inFlight.current') == 2" /tmp/wbite7.tsx

echo
bite "my own closed post is dropped from the board" app/wanted.tsx "so a closed post of mine stays on the board" \
"s = s.replace('setPosts([...mineClosed, ...open]);', 'setPosts(open);')
assert 'setPosts([...mineClosed, ...open])' not in s" /tmp/wbite8.tsx

echo "=== every file back in place, the suite green ==="
node "$T" 2>&1 | tail -2
