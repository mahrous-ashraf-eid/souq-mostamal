#!/usr/bin/env bash
# Each shape of the Arabic count is reverted, the suite must go red on the exact check that guards it, the file is
# restored byte-identical (cmp), and the suite must go green again.
set -u
cd /tmp/souq/mobile/rn || exit 1
T=tests/arabic-count.test.mjs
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

bite "two is written with a digit again" src/arabic-count.ts "two is the dual" \
"s = s.replace(\"  if (v === 2) return forms.two;\n\", '')
assert s.count('forms.two') == 0" /tmp/cbite1.ts

bite "ten is pushed into the eleven-and-up shape" src/arabic-count.ts "ten still takes the plural" \
"s = s.replace('if (v <= 10) return', 'if (v < 10) return')
assert 'v < 10' in s" /tmp/cbite2.ts

bite "zero is written as a counted phrase" src/arabic-count.ts "zero is a sentence" \
"s = s.replace(\"  if (v === 0) return forms.zero;\n\", '')
assert s.count('forms.zero') == 0" /tmp/cbite3.ts

bite "a decimal count is not truncated" src/arabic-count.ts "a decimal is truncated" \
"s = s.replace('Math.trunc(Number.isFinite(num) ? num : 0)', '(Number.isFinite(num) ? num : 0)')
assert 'Math.trunc' not in s" /tmp/cbite4.ts

bite "a screen glues the number onto the noun again" "app/(tabs)/browse.tsx" "no screen builds a counted phrase" \
"s = s.replace('{countAr(count, ADS)}', '{count === 0 ? ' + chr(39) + 'مفيش إعلانات' + chr(39) + ' : ' + chr(36) + '{count} إعلان}')
assert 'countAr(count, ADS)' not in s" /tmp/cbite5.tsx

bite "the seller page counts ads the old way" src/seller-view.ts "no screen builds a counted phrase" \
"s = s.replace('export const ACTIVE_ADS_LABEL = (n: number) => countAr(n, ACTIVE_ADS);', 'export const ACTIVE_ADS_LABEL = (n: number) => ' + chr(36) + '{n} إعلان نشط')
assert 'countAr(n, ACTIVE_ADS)' not in s" /tmp/cbite6.ts

bite "a counter in one element and its noun in the next" "app/(tabs)/account.tsx" "no screen renders a bare number next to a counted noun" \
"s = s.replace('{countAr(user.deals_completed || 0, DEALS)}', '{user.deals_completed || 0}')
assert 'countAr(user.deals_completed' not in s" /tmp/cbite7.tsx

bite "the home result count is glued again" "app/(tabs)/index.tsx" "no screen renders a bare number next to a counted noun" \
"s = s.replace('{countAr(total, ADS)}', '{total} إعلان')
assert 'countAr(total, ADS)' not in s" /tmp/cbite8.tsx

echo
echo "=== every file back in place, the suite green ==="
node "$T" 2>&1 | tail -2
