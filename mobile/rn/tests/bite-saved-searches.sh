#!/usr/bin/env bash
set -u
cd /tmp/souq/mobile/rn || exit 1
T=tests/saved-searches.test.mjs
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

bite "the saved order is dropped" src/saved-searches-view.ts "and it comes back as the same filters" \
"s = s.replace(\"for (const key of ['q', 'category', 'governorate', 'sort']) {\", \"for (const key of ['q', 'category', 'governorate']) {\")
assert \"'governorate', 'sort'\" not in s" /tmp/sbite1.ts

bite "any sort is trusted from the route" src/saved-searches-view.ts "an unknown sort is ignored, not passed through" \
"s = s.replace(\"if (sort === 'price_asc' || sort === 'price_desc' || sort === 'views' || sort === 'newest') out.sort = sort;\", 'if (sort) out.sort = sort as never;')
assert 'sort as never' in s" /tmp/sbite2.ts

bite "the row leaves before the server agrees" app/saved-searches.tsx "the row leaves only after the server agreed" \
"s = s.replace(\"      await readPrivate(() => deleteSavedSearch(s.id));\n      setItems((old) => withoutSearch(old, s.id));\", \"      setItems((old) => withoutSearch(old, s.id));\n      await readPrivate(() => deleteSavedSearch(s.id));\")
assert 'setItems((old) => withoutSearch(old, s.id));\n      await' in s" /tmp/sbite3.tsx

bite "browse ignores the route" "app/(tabs)/browse.tsx" "browse fills its filters from the route" \
"s = s.replace('const next = routeToQuery(params as Record<string, string | undefined>);', 'const next = {} as Query;')
assert 'routeToQuery(params' not in s" /tmp/sbite4.tsx

bite "browse never sends the words" "app/(tabs)/browse.tsx" "and asks the server for the words too" \
"s = s.replace('{ q: q.trim() }', '{}')
assert '{ q: q.trim() }' not in s" /tmp/sbite5.tsx

bite "the default order is stored as if it were a choice" src/saved-searches-view.ts "the default order is not stored, because it is what browse does anyway" \
"s = s.replace(\"if (f.sort && f.sort !== 'newest') out.sort = String(f.sort);\", 'if (f.sort) out.sort = String(f.sort);')
assert \"f.sort !== 'newest'\" not in s" /tmp/sbite6.ts

echo
echo "=== every file back in place, the suite green ==="
node "$T" 2>&1 | tail -2
