// The media inventory: every file this server writes gets a row, and the row is the truth about it.
//
// Why this test exists: chat photos used to live on disk with no row anywhere, so a cleanup built on
// "a file with no row is garbage" would have deleted real conversation photos. On top of that, the
// chat photo route authorized by "some message mentions this path", which turned knowing a filename
// into a permission and let whoever wrote the path first lock the real owner out.
//
// This file proves, over HTTP and against the database:
//   1. every write path (upload, avatar, listing image, chat photo) leaves exactly one row
//   2. a chat photo opens for its owner and for the people the owner sent it to, and for nobody else,
//      whichever order the messages were written in
//   3. a path can only be attached by the account that uploaded the file (avatar and listing images)
//   4. a missing file answers JSON, never an HTML page with a disk path in it
//   5. pre-existing files are marked legacy by the backfill, seed files are left alone, and running
//      the backfill twice changes nothing
//   6. the storage cap refuses new bytes with 413 and never closes an account that is already over
//
//   node test/with-server.cjs tests/media-inventory.test.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { spawnServerOnce } from '../test/helpers/free-port.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const ROOT = path.resolve(import.meta.dirname, '..');

// ---- a real PNG without a dependency: CRC32 + IHDR/IDAT/IEND -------------------------------
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = -1;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
const pngChunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
};
const makePng = (w, h, noise) => {
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = y * stride + 1 + x * 3;
      if (noise) { raw[o] = (x * 37 + y * 11) & 0xff; raw[o + 1] = (x * 5 + y * 29) & 0xff; raw[o + 2] = (x * 17 + y * 3) & 0xff; }
      else { raw[o] = 200; raw[o + 1] = 120; raw[o + 2] = 40; }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
};
const dataUrlOf = (buf) => 'data:image/png;base64,' + buf.toString('base64');
// the bytes the quota check sees for an inline image
const inputBytesOf = (buf) => Math.floor(((dataUrlOf(buf).length - dataUrlOf(buf).indexOf(',') - 1) * 3) / 4);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-media-'));
const dbPath = path.join(dir, 'souq.db');
const dataDir = path.join(dir, 'data');
const env = {
  ...process.env,
  SOUQ_DB: dbPath,
  SOUQ_DATA_DIR: dataDir,
  SOUQ_TEST_HARNESS: '1',
  SOUQ_DEMO_CODES: '1',
  SOUQ_API_LIMIT: '100000',
  SOUQ_SIGNUP_LIMIT: '10000',
  SOUQ_DONATE_MIN_AGE_DAYS: '0',
};
spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: ROOT, env, encoding: 'utf8' });

const servers = [];
const boot = async (extra = {}) => {
  const s = await spawnServerOnce({ spawn, env: { ...env, ...extra }, cwd: ROOT });
  servers.push(s);
  return s;
};
const mk = (base) => {
  const call = async (p, method = 'GET', body, tok) => {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const r = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await r.json(); } catch { }
    return { s: r.status, j, type: r.headers.get('content-type') || '' };
  };
  const codeFor = async (phone) => (await call('/api/auth/otp/start', 'POST', { phone })).j?.demo_code;
  const reg = async (name, phone) => {
    const j = (await call('/api/auth/register', 'POST', { name, phone, pin: '482916', code: await codeFor(phone) })).j;
    const me = j?.token ? (await call('/api/me', 'GET', null, j.token)).j : null;
    return { ...j, id: me?.id };
  };
  const upload = async (buf, kind, tok) => {
    const fd = new FormData();
    fd.append('file', new Blob([buf], { type: 'image/png' }), 'photo.png');
    const r = await fetch(`${base}/api/uploads${kind ? `?kind=${kind}` : ''}`, { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body: fd });
    let j = null; try { j = await r.json(); } catch { }
    return { s: r.status, j };
  };
  return { call, reg, upload };
};

const db = new Database(dbPath);
db.pragma('busy_timeout = 5000');
const rowFor = (key) => db.prepare('SELECT * FROM media WHERE key=?').get(key);
const countRows = () => db.prepare('SELECT COUNT(*) AS c FROM media').get().c;

try {
  const { base } = await boot();
  const { call, reg, upload } = mk(base);
  const meta = (await call('/api/meta')).j;
  const cat = meta.categories[0].id;
  const png = makePng(200, 200, false);
  const dataUrl = dataUrlOf(png);

  const seller = await reg('بائع الوسائط', '01299993001');
  const buyer = await reg('مشتري الوسائط', '01299993002');
  const outsider = await reg('غريب الوسائط', '01299993003');
  ok('accounts exist', !!(seller.token && seller.id && buyer.token && buyer.id && outsider.token), JSON.stringify([seller.id, buyer.id, outsider.id]));

  // ---- write point 1: an upload ------------------------------------------------------------
  const up1 = await upload(png, null, seller.token);
  ok('the upload succeeds', up1.s === 201 && !!up1.j?.files?.[0]?.url, JSON.stringify(up1.j).slice(0, 160));
  const path1 = up1.j.files[0].url;
  const row1 = rowFor(path1);
  ok('an uploaded file gets exactly one row', db.prepare('SELECT COUNT(*) AS c FROM media WHERE key=?').get(path1).c === 1, JSON.stringify(row1));
  ok('the row points at the uploader', row1?.user_id === seller.id, `${row1?.user_id} vs ${seller.id}`);
  ok('the row is a listing file, not legacy', row1?.kind === 'listing' && row1?.legacy === 0, JSON.stringify(row1));
  ok('the row records the real bytes on disk', row1?.bytes === fs.statSync(path.join(dataDir, 'uploads', path1.replace('/uploads/', ''))).size, String(row1?.bytes));
  ok('the row carries a checksum', typeof row1?.checksum === 'string' && row1.checksum.length === 64, String(row1?.checksum).slice(0, 12));

  // ---- write point 2: an avatar, and only your own file ------------------------------------
  const upAvatar = await upload(png, 'avatar', seller.token);
  const avatarPath = upAvatar.j.files[0].url;
  const setAvatar = await call('/api/me', 'PUT', { avatar: avatarPath }, seller.token);
  ok('the owner can set their avatar', setAvatar.s === 200, `${setAvatar.s} ${JSON.stringify(setAvatar.j).slice(0, 120)}`);
  ok('the avatar file is in the inventory as an avatar', rowFor(avatarPath)?.kind === 'avatar', JSON.stringify(rowFor(avatarPath)));
  const stealAvatar = await call('/api/me', 'PUT', { avatar: avatarPath }, buyer.token);
  ok("another account cannot set someone else's file as its avatar", stealAvatar.s === 403, `${stealAvatar.s} ${JSON.stringify(stealAvatar.j).slice(0, 120)}`);

  // ---- write point 3: a listing image, ownership and the file type -------------------------
  const listing = await call('/api/listings', 'POST', { title: 'مكنسة للبيع', description: 'حالة جيدة', price: 400, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
  ok('the seller publishes a listing', listing.s === 201, JSON.stringify(listing.j));
  const stealImage = await call(`/api/listings/${listing.j.id}`, 'PUT', { images: [path1] }, buyer.token);
  ok("another account cannot attach someone else's file", stealImage.s === 403, `${stealImage.s} ${JSON.stringify(stealImage.j).slice(0, 140)}`);
  const missingImage = await call(`/api/listings/${listing.j.id}`, 'PUT', { images: ['/uploads/img-1-doesnotexist.webp'] }, seller.token);
  ok('a path that is not on disk is refused, not stored broken', missingImage.s === 400, `${missingImage.s} ${JSON.stringify(missingImage.j).slice(0, 140)}`);
  const svgImage = await call(`/api/listings/${listing.j.id}`, 'PUT', { images: ['/uploads/seed-465ac4ef27-0.svg'] }, seller.token);
  ok('an svg path is refused on the edit route too', svgImage.s === 400, `${svgImage.s} ${JSON.stringify(svgImage.j).slice(0, 140)}`);
  // a path that is not a filename used to be dropped in silence, which on an edit means the listing
  // loses the photos it already had because one entry was bad
  const before = (await call(`/api/listings/${listing.j.id}`)).j.images.length;
  const traversal = await call(`/api/listings/${listing.j.id}`, 'PUT', { images: ['/uploads/../../etc/passwd', path1] }, seller.token);
  const after = (await call(`/api/listings/${listing.j.id}`)).j.images.length;
  ok('a traversal path is refused with 400', traversal.s === 400, `${traversal.s} ${JSON.stringify(traversal.j).slice(0, 140)}`);
  ok('and the listing keeps the photos it had', after === before, `${before} then ${after}`);
  const ownImage = await call(`/api/listings/${listing.j.id}`, 'PUT', { images: [path1], title: 'مكنسة للبيع - معدل' }, seller.token);
  ok('the owner can attach their own file', ownImage.s === 200, `${ownImage.s} ${JSON.stringify(ownImage.j).slice(0, 140)}`);
  ok('re-using a path never duplicates the inventory row', db.prepare('SELECT COUNT(*) AS c FROM media WHERE key=?').get(path1).c === 1, path1);

  // a listing image sent inline is inventoried as well
  const withImage = await call('/api/listings', 'POST', { title: 'كرسي بصور', description: 'وصف', price: 300, category_id: cat, condition: 'جيد', governorate: 'القاهرة', images: [dataUrl] }, seller.token);
  ok('a listing with an inline image is accepted', withImage.s === 201, JSON.stringify(withImage.j));
  const inlineKey = '/uploads/' + db.prepare('SELECT filename FROM listing_images WHERE listing_id=?').get(withImage.j.id).filename;
  ok('an inline listing image is in the inventory', !!rowFor(inlineKey), inlineKey);

  // ---- creation is judged by the same rule as editing --------------------------------------
  const createForeign = await call('/api/listings', 'POST', { title: 'إعلان بملف غيري', description: 'وصف', price: 100, category_id: cat, condition: 'جيد', governorate: 'القاهرة', images: [path1] }, buyer.token);
  ok('creating a listing with someone else\'s file is refused', createForeign.s === 403, `${createForeign.s} ${JSON.stringify(createForeign.j).slice(0, 140)}`);
  const postMissing = await call('/api/listings', 'POST', { title: 'إعلان بمسار غلط', description: 'وصف', price: 100, category_id: cat, condition: 'جيد', governorate: 'القاهرة', images: ['/uploads/img-1-ghost.webp'] }, seller.token);
  ok('creating a listing with a missing file is refused', postMissing.s === 400, `${postMissing.s} ${JSON.stringify(postMissing.j).slice(0, 140)}`);
  const postSvg = await call('/api/listings', 'POST', { title: 'إعلان بسفج', description: 'وصف', price: 100, category_id: cat, condition: 'جيد', governorate: 'القاهرة', images: ['/uploads/seed-465ac4ef27-0.svg'] }, seller.token);
  ok('creating a listing with an svg path is refused', postSvg.s === 400, `${postSvg.s} ${JSON.stringify(postSvg.j).slice(0, 140)}`);
  const postOwn = await call('/api/listings', 'POST', { title: 'إعلان بملفي', description: 'وصف', price: 100, category_id: cat, condition: 'جيد', governorate: 'القاهرة', images: [path1] }, seller.token);
  ok("creating a listing with the account's own file is accepted", postOwn.s === 201, `${postOwn.s} ${JSON.stringify(postOwn.j).slice(0, 140)}`);

  // ---- the quota counts rows that outlive the listing ---------------------------------------
  const beforeDelete = db.prepare('SELECT COALESCE(SUM(bytes),0) AS b FROM media WHERE user_id=?').get(seller.id).b;
  const imgRows = db.prepare('SELECT COUNT(*) AS c FROM media WHERE user_id=? AND kind=?').get(seller.id, 'listing').c;
  await call(`/api/listings/${withImage.j.id}`, 'DELETE', null, seller.token);
  const afterDelete = db.prepare('SELECT COALESCE(SUM(bytes),0) AS b FROM media WHERE user_id=?').get(seller.id).b;
  const imgRowsAfter = db.prepare('SELECT COUNT(*) AS c FROM media WHERE user_id=? AND kind=?').get(seller.id, 'listing').c;
  ok('deleting a listing keeps its inventory rows', imgRowsAfter === imgRows, `${imgRows} then ${imgRowsAfter}`);
  ok('so the quota does not free up on delete', afterDelete === beforeDelete, `${beforeDelete} then ${afterDelete}`);
  ok('the quota is the sum of bytes, not a row count', beforeDelete > imgRows, `${beforeDelete} bytes over ${imgRows} rows`);

  // ---- write point 4: a chat photo, and the access rule around it --------------------------
  const convSellerBuyer = await call(`/api/listings/${listing.j.id}/chat`, 'POST', null, buyer.token);
  const convId = convSellerBuyer.j.conversation_id;
  // the seller uploads a chat photo and does not send it yet
  const upChat = await upload(png, 'chat', seller.token);
  ok('a chat upload succeeds', upChat.s === 201, JSON.stringify(upChat.j).slice(0, 120));
  const orphanKey = upChat.j.files[0].url;
  ok('an uploaded chat file is in the inventory as chat', rowFor(orphanKey)?.kind === 'chat' && rowFor(orphanKey)?.user_id === seller.id, JSON.stringify(rowFor(orphanKey)));

  const get = (key, tok) => fetch(base + key, { headers: { Authorization: `Bearer ${tok}` } }).then((r) => r.status);
  ok('the owner opens their own unsent photo', await get(orphanKey, seller.token) === 200, 'owner');
  ok('someone else does not, before it was ever sent', await get(orphanKey, buyer.token) === 403, 'buyer before send');
  const postForeign = await call(`/api/conversations/${convId}/messages`, 'POST', { body: orphanKey }, buyer.token);
  ok("a message cannot carry a path the sender does not own", postForeign.s === 403, `${postForeign.s} ${JSON.stringify(postForeign.j).slice(0, 120)}`);

  // the attack the security review ran: the forged reference already exists in the data, written
  // before the rule existed. Authorization must not depend on who wrote the reference first.
  db.prepare('INSERT INTO messages(conversation_id,sender_id,body) VALUES (?,?,?)').run(convId, buyer.id, orphanKey);
  ok('a pre-existing forged reference does not open the file', await get(orphanKey, buyer.token) === 403, 'buyer with forged row');
  ok('and the real owner still opens it', await get(orphanKey, seller.token) === 200, 'owner with forged row');

  // the real flow: the buyer sends a photo, the seller receives it
  const chatMsg = await call(`/api/conversations/${convId}/messages`, 'POST', { image: dataUrl }, buyer.token);
  ok('an image message is accepted', chatMsg.s === 201, JSON.stringify(chatMsg.j));
  const chatKey = db.prepare('SELECT body FROM messages WHERE id=?').get(chatMsg.j.id).body;
  ok('the chat photo is in the inventory', !!rowFor(chatKey), chatKey);
  ok('the chat photo is recorded as chat by its sender', rowFor(chatKey)?.kind === 'chat' && rowFor(chatKey)?.user_id === buyer.id, JSON.stringify(rowFor(chatKey)));
  ok('the sender opens it', await get(chatKey, buyer.token) === 200, 'sender');
  ok('the other party opens it', await get(chatKey, seller.token) === 200, 'recipient');
  ok('a third party is refused', await get(chatKey, outsider.token) === 403, 'outsider');
  ok('a file that never existed is a 404, not a 403', await get('/chat-media/img-1-nope.webp', outsider.token) === 404, 'unknown file');
  // an admin may still open it, but the read is written down
  const adminLogin = await call('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' });
  const adminToken = adminLogin.j?.token;
  ok('the seeded admin can sign in', !!adminToken, JSON.stringify(adminLogin.j).slice(0, 120));
  if (adminToken) {
    const adminGet = await fetch(base + chatKey, { headers: { Authorization: `Bearer ${adminToken}` } });
    ok('an admin can open a private chat photo', adminGet.status === 200, adminGet.status);
    const trail = db.prepare("SELECT * FROM audit_log WHERE action='chat_media_read' ORDER BY id DESC LIMIT 1").get();
    ok('and the read leaves an audit row', !!trail && String(trail.detail).includes(chatKey), JSON.stringify(trail).slice(0, 160));
    ok('the audit row names the admin', trail?.admin_id === adminLogin.j?.user?.id, `${trail?.admin_id} vs ${adminLogin.j?.user?.id}`);
  }

  // ---- the row knows which message carried it (the columns arrive with migration 14) -----------
  // The columns come with migration 14. A tree that has them already must still run these checks:
  // a test that quietly skips itself when the schema is newer looks exactly like a passing one, so
  // the columns are added only when missing and any failure is a failure.
  const mediaCols = db.prepare('PRAGMA table_info(media)').all().map((c) => c.name);
  if (!mediaCols.includes('message_id')) db.exec('ALTER TABLE media ADD COLUMN message_id INTEGER');
  if (!mediaCols.includes('conversation_id')) db.exec('ALTER TABLE media ADD COLUMN conversation_id INTEGER');
  {
    const s2 = await boot();
    const h2 = mk(s2.base);
    const msg2 = await h2.call(`/api/conversations/${convId}/messages`, 'POST', { image: dataUrl }, buyer.token);
    ok('a chat photo still posts on a schema that carries the link columns', msg2.s === 201, `${msg2.s} ${JSON.stringify(msg2.j).slice(0, 120)}`);
    const key2 = db.prepare('SELECT body FROM messages WHERE id=?').get(msg2.j.id)?.body;
    const row2 = rowFor(key2);
    ok('the row names the message that carried it', row2?.message_id === msg2.j.id, `${row2?.message_id} vs ${msg2.j.id}`);
    ok('and the conversation', row2?.conversation_id === convId, `${row2?.conversation_id} vs ${convId}`);
    ok('and keeps its owner and its real size', row2?.user_id === buyer.id && row2?.bytes > 0, JSON.stringify(row2));
    // the mobile route: upload with ?kind=chat, then send the path. The row exists before the
    // message does, and it used to stay without the link for good.
    const upMob = await h2.upload(png, 'chat', seller.token);
    const mobKey = upMob.j?.files?.[0]?.url;
    ok('a chat upload through the upload endpoint works', upMob.s === 201 && !!mobKey, JSON.stringify(upMob.j).slice(0, 140));
    ok('its row has no message yet', rowFor(mobKey)?.message_id === null || rowFor(mobKey)?.message_id === undefined, JSON.stringify(rowFor(mobKey)));
    const mobSend = await h2.call(`/api/conversations/${convId}/messages`, 'POST', { body: mobKey }, seller.token);
    ok('sending that path is accepted', mobSend.s === 201, `${mobSend.s} ${JSON.stringify(mobSend.j).slice(0, 140)}`);
    const mobRow = rowFor(mobKey);
    ok('the row learns the message on the mobile route too', mobRow?.message_id === mobSend.j.id, `${mobRow?.message_id} vs ${mobSend.j.id}`);
    ok('and the conversation', mobRow?.conversation_id === convId, `${mobRow?.conversation_id} vs ${convId}`);
    ok('and keeps the owner who uploaded it', mobRow?.user_id === seller.id && mobRow?.bytes > 0, JSON.stringify(mobRow));
  }

  // a row that outlived its file: the answer must be JSON, and it must not leak where the file was
  const goneName = chatKey.replace('/chat-media/', '');
  const gonePath = path.join(dataDir, 'chat-media', goneName);
  const bytesBefore = fs.statSync(gonePath).size;
  ok('the chat file is on disk before we delete it', bytesBefore > 0, bytesBefore);
  fs.unlinkSync(gonePath);
  const goneRes = await fetch(base + chatKey, { headers: { Authorization: `Bearer ${buyer.token}` } });
  const goneType = goneRes.headers.get('content-type') || '';
  const goneBody = await goneRes.text();
  ok('a row whose file is gone answers 404', goneRes.status === 404, `${goneRes.status} ${goneBody.slice(0, 120)}`);
  ok('and answers JSON, not an HTML error page', goneType.includes('application/json'), goneType);
  ok('and the reply carries no disk path', !goneBody.includes(dataDir) && !goneBody.includes('chat-media') && !goneBody.includes('ENOENT'), goneBody.slice(0, 160));
  ok('the inventory row is still there after the file went', !!rowFor(chatKey), chatKey);

  // ---- JSON, never HTML, and never a disk path ----------------------------------------------
  const unknownApi = await fetch(base + '/api/nope-not-a-route');
  const unknownApiBody = await unknownApi.text();
  ok('an unknown api path answers JSON 404', unknownApi.status === 404 && (unknownApi.headers.get('content-type') || '').includes('json'), unknownApi.status);
  ok('and leaks no disk path', !/\/tmp\/|\/home\/|at Object|node_modules/.test(unknownApiBody), unknownApiBody.slice(0, 120));
  const unknownUpload = await fetch(base + '/uploads/not-a-file.png');
  const unknownUploadBody = await unknownUpload.text();
  ok('a missing upload answers 404', unknownUpload.status === 404, unknownUpload.status);
  ok('and is not the single-page app', !(unknownUpload.headers.get('content-type') || '').includes('html'), unknownUpload.headers.get('content-type'));
  ok('and leaks no disk path', !/\/tmp\/|\/home\/|node_modules/.test(unknownUploadBody), unknownUploadBody.slice(0, 120));
  const missingChat = await fetch(base + '/chat-media/img-1-missing.webp', { headers: { Authorization: `Bearer ${seller.token}` } });
  const missingChatBody = await missingChat.text();
  ok('a missing chat photo answers JSON 404', missingChat.status === 404 && (missingChat.headers.get('content-type') || '').includes('json'), missingChat.status);
  ok('and leaks no disk path', !/\/tmp\/|\/home\/|node_modules/.test(missingChatBody), missingChatBody.slice(0, 120));

  // ---- pre-existing files: the backfill marks them legacy and leaves seed files alone -------
  const preExisting = 'img-1700000000000-preexisting.webp';
  fs.writeFileSync(path.join(dataDir, 'chat-media', preExisting), Buffer.from('old bytes'));
  // a chat photo from before the inventory that was actually sent: its owner is the sender
  const sentLegacy = 'img-1700000000001-sentbefore.webp';
  fs.writeFileSync(path.join(dataDir, 'chat-media', sentLegacy), Buffer.from('old bytes 2'));
  db.prepare('INSERT INTO messages(conversation_id,sender_id,body) VALUES (?,?,?)').run(convId, buyer.id, '/chat-media/' + sentLegacy);
  const backfill = () => spawnSync(process.execPath, ['scripts/backfill-media.mjs'], { cwd: ROOT, env, encoding: 'utf8' });
  const first = backfill();
  const legacyKey = '/chat-media/' + preExisting;
  ok('the backfill runs', first.status === 0, String(first.stderr).slice(0, 200));
  const legacyRow = rowFor(legacyKey);
  ok('a pre-existing file gets a row', !!legacyRow, legacyKey);
  ok('the pre-existing row is legacy with no owner', legacyRow?.legacy === 1 && legacyRow?.user_id === null, JSON.stringify(legacyRow));
  // The demo files are regenerated by `npm run seed`, so the backfill must not adopt them as legacy
  // inventory: legacy promises a cleanup that must never delete the row. The seed itself may record
  // them (legacy 0, owned by the demo account) - that is the inventory doing its job. Either way it
  // is all of them or none: half-recorded seed files is the state a cleanup would get wrong.
  ok('the backfill adopts no seed file as legacy', db.prepare("SELECT COUNT(*) AS c FROM media WHERE key LIKE '%seed-%' AND legacy=1").get().c === 0, 'legacy seed rows');
  const seedOnDisk = fs.readdirSync(path.join(dataDir, 'uploads')).filter((n) => n.startsWith('seed-'));
  const seedRecorded = seedOnDisk.filter((n) => !!rowFor('/uploads/' + n)).length;
  ok('seed files are all recorded or all left out, never half', seedRecorded === 0 || seedRecorded === seedOnDisk.length, `${seedRecorded}/${seedOnDisk.length}`);
  const afterFirst = countRows();
  const second = backfill();
  ok('the backfill is safe to run twice', second.status === 0 && countRows() === afterFirst, `${afterFirst} then ${countRows()}`);
  // A row written wrong is repaired, not kept. bytes 0 keeps the quota blind to the file and a NULL
  // owner keeps the file unreachable; recording a key a second time used to be a no-op, so such a
  // row was wrong for good. The backfill is the one place with both the row and the disk.
  db.prepare("UPDATE media SET bytes=0, checksum='', user_id=NULL WHERE key=?").run(path1);
  db.prepare("INSERT INTO media(user_id,kind,key,bytes,checksum,legacy) VALUES (NULL,'chat','/chat-media/img-1-not-on-this-disk.webp',1234,'',0)").run();
  const dry = spawnSync(process.execPath, ['scripts/backfill-media.mjs', '--dry-run'], { cwd: ROOT, env, encoding: 'utf8' });
  ok('a dry run repairs nothing yet', dry.status === 0 && rowFor(path1)?.bytes === 0, `${rowFor(path1)?.bytes} ${String(dry.stderr).slice(0, 120)}`);
  const repair = backfill();
  const fixed = rowFor(path1);
  const diskBytes = fs.statSync(path.join(dataDir, 'uploads', path1.replace('/uploads/', ''))).size;
  ok('the backfill repairs a zero-byte row', repair.status === 0 && fixed?.bytes === diskBytes, `${fixed?.bytes} vs ${diskBytes}`);
  ok('and restores its checksum', typeof fixed?.checksum === 'string' && fixed.checksum.length === 64, String(fixed?.checksum).slice(0, 12));
  ok('and its owner, from the listing that shows it', fixed?.user_id === seller.id, `${fixed?.user_id} vs ${seller.id}`);
  ok('a row whose file is not on this disk is left exactly as it was', rowFor('/chat-media/img-1-not-on-this-disk.webp')?.bytes === 1234, 'orphan row');
  let repairOut = {};
  try { repairOut = JSON.parse(repair.stdout.slice(repair.stdout.indexOf('{'))); } catch { }
  ok('the repair reports what it touched', repairOut.repaired >= 1 && repairOut.files_not_on_this_disk >= 1, JSON.stringify(repairOut));

  // an old conversation keeps working: the backfilled owner is the sender, so the other party still
  // opens it and a stranger still does not
  const legacySentKey = '/chat-media/' + sentLegacy;
  const legacySentRow = rowFor(legacySentKey);
  ok('a sent pre-existing chat photo is owned by its sender', legacySentRow?.legacy === 1 && legacySentRow?.user_id === buyer.id, JSON.stringify(legacySentRow));
  ok('the other party still opens an old conversation photo', await get(legacySentKey, seller.token) === 200, 'recipient of a legacy photo');
  ok('a stranger still does not', await get(legacySentKey, outsider.token) === 403, 'outsider on a legacy photo');
  // a chat file that was never sent has no owner at all, and nobody can claim it by mentioning it
  const claimUnsent = await call(`/api/conversations/${convId}/messages`, 'POST', { body: legacyKey }, buyer.token);
  ok('an unowned file cannot be claimed by posting its path', claimUnsent.s === 403, `${claimUnsent.s} ${JSON.stringify(claimUnsent.j).slice(0, 120)}`);
  ok('and it opens for nobody', await get(legacyKey, buyer.token) === 403, 'unowned file');

  const diskFiles = [
    ...fs.readdirSync(path.join(dataDir, 'uploads')).filter((f) => !f.startsWith('seed-')).map((f) => '/uploads/' + f),
    ...fs.readdirSync(path.join(dataDir, 'chat-media')).filter((f) => !f.startsWith('seed-')).map((f) => '/chat-media/' + f),
  ];
  const missing = diskFiles.filter((k) => !rowFor(k));
  ok('no file on disk is outside the inventory', missing.length === 0, JSON.stringify(missing));

  // ---- the storage cap ---------------------------------------------------------------------
  const heavy = makePng(200, 200, true);
  const heavyUrl = dataUrlOf(heavy);
  const input = inputBytesOf(heavy);
  // a cap just above one upload: the first fits, the second cannot
  const cap = Math.round(input * 1.1);
  const capBase = await boot({ SOUQ_MEDIA_QUOTA_BYTES: String(cap) });
  const capped = mk(capBase.base);
  const cappedUser = await capped.reg('بائع السقف', '01299993004');
  const firstOk = await capped.call('/api/listings', 'POST', { title: 'إعلان أول', description: 'وصف', price: 100, category_id: cat, condition: 'جيد', governorate: 'القاهرة', images: [heavyUrl] }, cappedUser.token);
  ok('the first upload under the cap is allowed', firstOk.s === 201, `${firstOk.s} ${JSON.stringify(firstOk.j).slice(0, 140)}`);
  let refused = null;
  for (let i = 0; i < 6 && !refused; i++) {
    const r = await capped.call('/api/listings', 'POST', { title: `إعلان ${i + 2}`, description: 'وصف', price: 100, category_id: cat, condition: 'جيد', governorate: 'القاهرة', images: [heavyUrl] }, cappedUser.token);
    if (r.s === 413) refused = r; else ok(`upload ${i + 2} still fits`, r.s === 201, r.s);
  }
  ok('going past the cap is refused with 413', refused?.s === 413, JSON.stringify(refused?.j).slice(0, 160));
  ok('the refusal says how much is used and what the limit is', refused?.j?.error === 'storage quota reached' && refused?.j?.limit_bytes === cap && refused?.j?.used_bytes > 0, JSON.stringify(refused?.j));
  const stillEdits = await capped.call(`/api/listings/${firstOk.j.id}`, 'PUT', { title: 'إعلان أول - تعديل' }, cappedUser.token);
  ok('an account over the cap can still edit what it has', stillEdits.s === 200, `${stillEdits.s} ${JSON.stringify(stillEdits.j).slice(0, 120)}`);
  const newImage = await capped.call(`/api/listings/${firstOk.j.id}`, 'PUT', { images: [heavyUrl] }, cappedUser.token);
  ok('the same account cannot add a new image', newImage.s === 413, newImage.s);
  const used = db.prepare('SELECT COALESCE(SUM(bytes),0) AS b FROM media WHERE user_id=?').get(cappedUser.id).b;
  ok('the account never got past the cap', used <= cap, `${used} vs ${cap}`);
} catch (e) {
  fail++;
  console.log('FAIL threw', e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e));
} finally {
  for (const s of servers) { try { s.child.kill('SIGTERM'); } catch { } }
  await new Promise((r) => setTimeout(r, 500));
  try { db.close(); } catch { }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { }
}

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
