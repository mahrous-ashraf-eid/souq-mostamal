#!/usr/bin/env bash
# Each rule behind the seller page and the rating sheet is reverted, the suite must go red on the exact check that
# guards it, the file is restored byte-identical (cmp), and the suite must go green again.
set -u
cd /tmp/souq/mobile/rn || exit 1
T=tests/seller.test.mjs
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

bite "an unknown seller renders as an empty page" src/seller-view.ts "an id the server does not know is" \
"s = s.replace(\"  if (!s.summary) return 'notfound';\n\", '')
assert 'notfound' in s" /tmp/sbite1.ts

bite "the stars truncate instead of rounding" src/seller-view.ts "4.5 rounds up to five filled" \
"s = s.replace('Math.round(stars)', 'Math.floor(stars)')
assert 'Math.floor(stars)' in s" /tmp/sbite2.ts

bite "someone who already rated gets the button again" src/seller-view.ts "someone who already rated sees their rating instead of the button" \
"s = s.replace('  return !s.myRating;', '  return true;')
assert 'return true;' in s" /tmp/sbite3.ts

bite "a refused deal reads as 'you already rated'" src/seller-view.ts "a rating with no closed deal" \
"s = s.replace(\"  if (status === 409) return RATE_DUP;\n  if (status === 403) return RATE_NO_DEAL;\", \"  if (status === 403) return RATE_DUP;\n  if (status === 409) return RATE_NO_DEAL;\")
assert 'if (status === 403) return RATE_DUP;' in s" /tmp/sbite4.ts

bite "the comment is sent longer than the server keeps" src/seller-view.ts "a long comment is cut at the server" \
"s = s.replace(\"return (text || '').slice(0, 500);\", 'return text || \\'\\';')
assert 'slice(0, 500)' not in s" /tmp/sbite5.ts

bite "the rating sheet reads outside the session guard" "app/seller/[id].tsx" "the profile reads through the session guard" \
"s = s.replace('readPrivate(() => Promise.all([', 'Promise.all([')
assert 'readPrivate(() => Promise.all' not in s" /tmp/sbite6.tsx

bite "a second save tap is not refused" "app/listing/[id].tsx" "a second tap is refused by the ref guard" \
"s = s.replace('if (rateInFlight.current || !data?.seller) return;', 'if (!data?.seller) return;')
assert 'rateInFlight.current ||' not in s" /tmp/sbite7.tsx

bite "the save button is live while a rating is in the air" "app/listing/[id].tsx" "the save button is disabled while it works" \
"s = s.replace('disabled={rateDisabled({ busy: rateBusy, stars: rateStars })}', 'disabled={false}')
assert 'disabled={false}' in s" /tmp/sbite8.tsx

echo
echo "=== every file back in place, the suite green ==="
node "$T" 2>&1 | tail -2
