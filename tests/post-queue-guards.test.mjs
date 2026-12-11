// The upload queue's guards, asserted structurally.
//
// Why structure and not only behaviour: F16 had TWO independent holes — `removeUpload` not cleaning
// `queueRef`, and `runUpload` adding the uploaded path without asking whether the photo still exists.
// With both present the deleted photo came back. With only the first present, the behaviour test still
// passed, because the queue never reached the deleted item; the second hole alone was invisible until
// the first was closed. A behaviour test cannot see a guard that is currently redundant, and a guard
// that is deleted today is exactly the one that is needed after the next refactor.
//
// So this reads Post.jsx and requires each guard to exist in its own right. Deleting either one alone
// fails here even while every browser assertion stays green.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../web/src/pages/Post.jsx', import.meta.url), 'utf8');
const slice = (start, end) => {
  const i = SRC.indexOf(start);
  assert.ok(i >= 0, `${start} is gone from Post.jsx`);
  const j = end ? SRC.indexOf(end, i) : SRC.length;
  return SRC.slice(i, j < 0 ? SRC.length : j);
};

test('the "is this photo still on the form" guard reads both signals, not a constant', () => {
  const def = slice('const stillWanted =', ';');
  assert.match(def, /mountedRef\.current/, 'a response arriving after unmount must not touch state');
  assert.match(def, /filesRef\.current\.has\(/, 'a deleted photo must not be treated as wanted');
  assert.doesNotMatch(def, /=>\s*true/, 'stillWanted must not be stubbed to true');
});

test('runUpload asks the guard before the bytes go out and before the path is kept', () => {
  const body = slice('const runUpload =', '\n  };');
  // before sending: a photo deleted during compression is never uploaded at all
  const beforeSend = body.indexOf('if (!stillWanted(itemId)) return;');
  const send = body.indexOf('uploadImage(blob');
  assert.ok(beforeSend > 0 && beforeSend < send, 'no guard between compression and upload');
  // after the response: the upload happened, but the path does not belong to the form any more
  const afterSend = body.indexOf('if (!stillWanted(itemId)) return;', send);
  const addPath = body.indexOf('setForm(f => (f.images.includes(saved.url)');
  assert.ok(afterSend > send && afterSend < addPath, 'no guard between the response and adding the path');
  // and in the failure path, so a failed photo that was deleted does not write an error into nothing
  const inCatch = body.indexOf('if (!stillWanted(itemId)) return;', body.indexOf('catch (e)'));
  assert.ok(inCatch > 0, 'the catch does not ask the guard');
});

test('removing a photo takes it out of the queue as well as off the screen', () => {
  const body = slice('const removeUpload =', '\n  };');
  assert.match(body, /setUploads\(/, 'it must still remove the thumbnail');
  assert.match(body, /filesRef\.current\.delete\(itemId\)/, 'it must still drop the file');
  assert.match(body, /queueRef\.current\s*=\s*queueRef\.current\.filter\(/, 'the queued job must be dropped too');
});

test('the queue skips a job whose photo is gone instead of uploading it', () => {
  const body = slice('const pumpQueue =', '\n  };');
  assert.match(body, /if \(!stillWanted\(id\)\) continue;/, 'pumpQueue must skip an unwanted job');
});

test('leaving the form stops the queue and the mounted flag', () => {
  const cleanup = slice('useEffect(() => () =>', ');');
  assert.match(cleanup, /mountedRef\.current = false/, 'unmount must flip the flag');
  assert.match(cleanup, /queueRef\.current = \[\]/, 'unmount must empty the queue');
});
