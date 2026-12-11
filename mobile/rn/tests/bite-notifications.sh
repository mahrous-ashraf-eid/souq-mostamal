#!/usr/bin/env bash
# Each guard is reverted, the suite must go red on the exact check that guards it, the file is restored
# byte-identical (cmp), and the suite must go green again.
set -u
cd /tmp/souq/mobile/rn || exit 1
T=tests/notifications.test.mjs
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

# 1. the feed read without the session guard
bite "feed read outside readPrivate" app/notifications.tsx "the feed is read through the session guard" \
"s = s.replace('readPrivate(fetchNotifications)', 'fetchNotifications()')
assert 'readPrivate(fetchNotifications)' not in s" /tmp/nbite1.tsx

# 2. rows never put on screen (so nothing renders, but the mark-read would still fire)
bite "the rows are never put on screen" app/notifications.tsx "marking read happens after the rows are on screen" \
"s = s.replace('      setFeed(data);\n', '')
assert 'setFeed(data);' not in s" /tmp/nbite2.tsx

# 3. mark-read fires even when the feed says nothing is unread
bite "mark-read without checking the count" app/notifications.tsx "and only when something was unread" \
"s = s.replace('if (data.unread > 0) {', 'if (true) {')
assert 'if (true) {' in s" /tmp/nbite3.tsx

# 4. the preference switch stays flipped when the server refuses
bite "the switch is not put back" app/notifications.tsx "the preference toggle puts the switch back when the server refuses" \
"s = s.replace('      setPrefs(before);\n', '')
assert 'setPrefs(before)' not in s" /tmp/nbite4.tsx

# 5. the badge number stops coming from the feed
bite "the badge never learns the count" app/notifications.tsx "the badge number comes from the one store" \
"s = s.replace('      setUnread(data.unread);\n', '')
assert 'setUnread(data.unread)' not in s" /tmp/nbite5.tsx

# 6. the server's UTC stamp read as local time
bite "a UTC stamp read as local time" src/notifications-view.ts "an hour-old stamp is one hour old, not three" \
"s = s.replace(\"const normalized = /[zZ]|[+-]\\\\d{2}:?\\\\d{2}\$/.test(iso) ? iso : \`\${iso.replace(' ', 'T')}Z\`;\", 'const normalized = iso.replace(\\' \\', \\'T\\');')
assert 'Z\`' not in s" /tmp/nbite6.ts

# 7. «افتح» pointing at a web path the app does not have
bite "a web path handed to the router" src/notifications-view.ts "an offers link" \
"s = s.replace(\"if (clean === '/my/offers') return '/offers';\", '')
assert \"return '/offers'\" not in s" /tmp/nbite7.ts

# 8. the badge grows without a cap
bite "no cap on the badge" src/notifications-view.ts "past a hundred it stops growing" \
"s = s.replace(\"return n > 99 ? '99+' : String(n);\", 'return String(n);')
assert \"'99+'\" not in s" /tmp/nbite8.ts

echo
echo "=== every file back in place, the suite green ==="
node "$T" 2>&1 | tail -2
