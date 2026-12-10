#!/usr/bin/env bash
# Each rule behind the phone verification is reverted, the suite must go red on the exact check that guards it, the
# file is restored byte-identical (cmp), and the suite must go green again.
set -u
cd /tmp/souq/mobile/rn || exit 1
T=tests/verify.test.mjs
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

bite "letters stay in the code field" src/verify-view.ts "letters are dropped" \
"s = s.replace(\"(text || '').replace(/\\\\D/g, '').slice(0, 4)\", \"(text || '').slice(0, 4)\")
assert '/\\\\D/g' not in s" /tmp/vbite1.ts

bite "three digits counts as a complete code" src/verify-view.ts "three is not" \
"s = s.replace('return cleanCode(code).length === 4;', 'return cleanCode(code).length >= 3;')
assert 'length >= 3' in s" /tmp/vbite2.ts

bite "an expired code reads as a wrong one" src/verify-view.ts "an expired code" \
"s = s.replace('  if (status === 410) return EXPIRED_CODE;', '  if (status === 410) return BAD_CODE;')
assert 'status === 410) return BAD_CODE' in s" /tmp/vbite3.ts

bite "a verified account still sees the CTA" src/verify-view.ts "a verified account sees the badge" \
"s = s.replace(\"  if (s.verified) return 'verified';\\n\", '')
assert 'if (s.verified) return' not in s" /tmp/vbite4.ts

bite "the confirm call skips the session guard" app/verify-phone.tsx "the confirm call goes through the session guard" \
"s = s.replace('readPrivate(() => confirmPhoneVerify(cleanCode(code)))', 'confirmPhoneVerify(cleanCode(code))')
assert 'readPrivate(() => confirmPhoneVerify' not in s" /tmp/vbite5.tsx

bite "a second confirm tap is not refused" app/verify-phone.tsx "a second tap is refused" \
"s = s.replace('if (inFlight.current || !codeComplete(code)) return;', 'if (!codeComplete(code)) return;')
assert 'inFlight.current ||' not in s" /tmp/vbite6.tsx

echo
echo "=== every file back in place, the suite green ==="
node "$T" 2>&1 | tail -2
