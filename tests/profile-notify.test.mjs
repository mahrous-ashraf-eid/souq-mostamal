// Profile (name / governorate / avatar) and the per-group notification switches.
// Every rule here is enforced by the server, not only by the screen.
//   node test/with-server.cjs tests/profile-notify.test.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/profile-notify.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const call = async (p, m = 'GET', b, tok) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};
let seq = 0;
const phone = () => '0159' + String(Date.now() + (seq++)).slice(-7);
const reg = async (name) => {
  const p = phone();
  const code = (await call('/api/auth/otp/start', 'POST', { phone: p })).j?.demo_code;
  const r = (await call('/api/auth/register', 'POST', { name, phone: p, pin: '482916', code })).j;
  return { ...r, phone: p };
};

const me = await reg('صاحب البروفايل');
const other = await reg('الطرف التاني');
const meta = (await call('/api/meta')).j;

// ---- profile ----
const shortName = await call('/api/me', 'PUT', { name: 'x' }, me.token);
ok('a 1-character name is refused', shortName.s === 400, shortName.s);
const longName = await call('/api/me', 'PUT', { name: 'ا'.repeat(61) }, me.token);
ok('a 61-character name is refused', longName.s === 400, longName.s);
const badGov = await call('/api/me', 'PUT', { governorate: 'Atlantis' }, me.token);
ok('an unknown governorate is refused', badGov.s === 400, badGov.s);
const remoteAvatar = await call('/api/me', 'PUT', { avatar: 'https://evil.example/x.png' }, me.token);
ok('an avatar pointing at another site is refused', remoteAvatar.s === 400, remoteAvatar.s);
const missingAvatar = await call('/api/me', 'PUT', { avatar: '/uploads/does-not-exist.png' }, me.token);
ok('an avatar file that is not on disk is refused', missingAvatar.s === 400, missingAvatar.s);
const goodGov = meta.governorates[1];
const saved = await call('/api/me', 'PUT', { name: 'اسم جديد', governorate: goodGov }, me.token);
ok('a valid name and governorate save', saved.s === 200 && saved.j.name === 'اسم جديد' && saved.j.governorate === goodGov, JSON.stringify(saved.j));
const reread = await call('/api/me', 'GET', null, me.token);
ok('the change is what /api/me returns afterwards', reread.j.name === 'اسم جديد' && reread.j.governorate === goodGov, JSON.stringify(reread.j).slice(0, 120));
const publicCard = (await call(`/api/listings?limit=1`)).j;
ok('the profile read exposes an avatar field', 'avatar' in reread.j, Object.keys(reread.j).join(','));
ok('listings still answer after the profile change', Array.isArray(publicCard.listings));

// ---- notification switches ----
const defaults = await call('/api/me/notification-prefs', 'GET', null, me.token);
ok('every switch starts on', Object.values(defaults.j.prefs).every(Boolean), JSON.stringify(defaults.j.prefs));
const badKey = await call('/api/me/notification-prefs', 'PUT', { nonsense: true }, me.token);
ok('an unknown switch is refused', badKey.s === 400 && JSON.stringify(badKey.j).includes('nonsense'), JSON.stringify(badKey.j));
const badValue = await call('/api/me/notification-prefs', 'PUT', { messages: 'yes' }, me.token);
ok('a non-boolean switch value is refused', badValue.s === 400, badValue.s);
const offMessages = await call('/api/me/notification-prefs', 'PUT', { messages: false }, other.token);
ok('messages can be switched off', offMessages.s === 200 && offMessages.j.prefs.messages === false, JSON.stringify(offMessages.j.prefs));

// a chat message normally notifies the seller; with the switch off it must not
const listing = (await call('/api/listings', 'POST', { title: 'إعلان للإشعارات', price: 1500, category_id: meta.categories[0].id, condition: 'جيد', governorate: 'القاهرة' }, other.token)).j;
const conv = (await call(`/api/listings/${listing.id}/chat`, 'POST', {}, me.token)).j;
const cid = conv.conversation_id || conv.id;
await call(`/api/conversations/${cid}/messages`, 'POST', { body: 'رسالة والمفتاح مقفول' }, me.token);
const afterMuted = (await call('/api/my/notifications', 'GET', null, other.token)).j;
ok('a muted group stores no notification', !(afterMuted.notifications || []).some(n => n.kind === 'message'), JSON.stringify((afterMuted.notifications || []).map(n => n.kind)));

// security notices are outside the switches: they arrive even with everything off
await call('/api/me/notification-prefs', 'PUT', { messages: false, offers: false, search_alerts: false, listing_updates: false }, other.token);
const pin = await call('/api/me/pin', 'POST', { old_pin: '482916', new_pin: '771122' }, other.token);
ok('the PIN change itself succeeds', pin.s === 200, pin.s);
const relog = (await call('/api/auth/login', 'POST', { phone: other.phone, pin: '771122' })).j;
const afterSecurity = (await call('/api/my/notifications', 'GET', null, relog.token)).j;
ok('a security notice arrives with every switch off', (afterSecurity.notifications || []).some(n => n.kind === 'security'), JSON.stringify((afterSecurity.notifications || []).map(n => n.kind)));

// and switching a group back on starts delivering again
await call('/api/me/notification-prefs', 'PUT', { messages: true }, relog.token);
await call(`/api/conversations/${cid}/messages`, 'POST', { body: 'رسالة والمفتاح مفتوح' }, me.token);
const afterOn = (await call('/api/my/notifications', 'GET', null, relog.token)).j;
ok('switching messages back on delivers again', (afterOn.notifications || []).some(n => n.kind === 'message'), JSON.stringify((afterOn.notifications || []).map(n => n.kind)));

console.log(`${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
if (fail) process.exit(1);
