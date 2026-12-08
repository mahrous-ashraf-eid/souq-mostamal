// Drop-in replacement for react/jsx-runtime (see vite.config.js alias). Any text child that contains emoji is split and the emoji
// are replaced by Lucide icons. Strings in attributes, toasts and aria-labels are left alone (they are plain text there).
import * as R from 'react-jsx-real';
import { createElement } from 'react';
import { Icon, EMOJI, EMOJI_RE } from './icons.jsx';

function convert(s) {
  EMOJI_RE.lastIndex = 0;
  if (!EMOJI_RE.test(s)) return s;
  EMOJI_RE.lastIndex = 0;
  const out = []; let last = 0, m, i = 0;
  while ((m = EMOJI_RE.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
        // one icon per emoji (so ★★★☆☆ stays five stars); unknown emoji are dropped
    for (const ch of m[0].replace(/[\uFE0F\u200D]/g, '')) if (EMOJI[ch]) out.push(createElement(Icon, { key: 'e' + i++, n: EMOJI[ch] }));
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
function fix(c) {
  if (typeof c === 'string') return convert(c);
  if (Array.isArray(c)) { let touched = false; const r = c.map(x => { if (typeof x === 'string') { const y = convert(x); if (y !== x) touched = true; return y; } return x; }); return touched ? r.flat() : c; }
  return c;
}
const wrap = (fn) => (type, props, key) => (props && props.children !== undefined && typeof type === 'string' ? fn(type, { ...props, children: fix(props.children) }, key) : fn(type, props, key));
export const jsx = wrap(R.jsx);
export const jsxs = wrap(R.jsxs);
export const Fragment = R.Fragment;
