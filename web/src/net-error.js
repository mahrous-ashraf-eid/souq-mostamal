// What a request that produced no HTTP response at all means.
//
// Why this file exists: POST /api/uploads answers 503 queue_full and then destroys the socket
// (server/index.js), so under load the browser often sees a network error instead of the 503 body.
// Treating every such error as "offline" told the seller to check their internet while the truth was
// "the server is converting photos, try again in 30 seconds" — and treating every one as "busy" tells a
// genuinely disconnected seller to wait for a server that was never reached.
//
// The two cases are distinguishable, and only one signal actually distinguishes them: navigator.onLine.
// A destroyed socket is not evidence of anything on its own. So the caller passes that flag in, this
// module stays a pure function with no browser globals, and tests/post-errors.test.mjs drives both
// branches without a browser.
export function noResponseError(onLine) {
  if (onLine === false) {
    const err = new Error('offline');
    err.status = 0;
    err.offline = true;
    return err;
  }
  const err = new Error('network');
  err.status = 0;
  err.data = { error: 'queue_full', retry_after: 30 };
  return err;
}
