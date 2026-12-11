// What happens when the app opens: does the stored session still work, or is there no way to know yet?
//
// This file is deliberately plain TypeScript with no React and no react-native import, so a node process
// can drive the real decision against the real server (tests/session.test.mjs). The screen only paints
// the three answers.
import type { AuthUser } from './api';

export type KV = {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
  clear(): Promise<void>;
};

export type SessionStore = { token: KV; refresh: KV; phone: KV };

export type BootResult =
  | { kind: 'signed-out' }
  | { kind: 'authenticated'; user: AuthUser; phone: string | null }
  | { kind: 'unverified' }
  // The session changed while the check was in flight (a sign-out, or another account signed in). The
  // answer is about a session that no longer exists, so the caller applies nothing.
  | { kind: 'superseded' };

// Which session the app is on. A deliberate change - a sign-in, a sign-out, adopting a stored pair - bumps
// it, and a check that started before the bump is discarded. This is the same rule the tokens use in
// api.ts (`authEpoch`): work that started under one session may not write state under another.
let generation = 0;
export const sessionGeneration = (): number => generation;
export const beginSessionChange = (): number => { generation += 1; return generation; };

export type BootDeps = {
  store: SessionStore;
  setTokens: (token: string | null, refresh: string | null) => void;
  fetchMe: () => Promise<AuthUser>;
};

// Credentials are destroyed by exactly one thing: the server saying the session is over. A dead socket,
// a 503, a 429, or an answer we cannot read all mean "we do not know", and the tokens stay. The status
// is read off the error's own `status` field rather than `instanceof`, so this module keeps importing
// nothing at runtime - ApiError carries it, and a bare TypeError from fetch has none (status 0).
export function classifyBootFailure(e: unknown): 'rejected' | 'unverified' {
  const status = (e as { status?: unknown } | null | undefined)?.status;
  if (status === 401 || status === 403) return 'rejected';
  return 'unverified';
}

// A fresh sign-in, or a stored pair being adopted: a new session starts here. The generation moves BEFORE
// anything is awaited, so a startup check that is still in flight is already about a session that no longer
// exists - even while the keychain write below is still running - and applies nothing when it lands.
export async function adoptSession(
  store: SessionStore,
  tokens: { token: string; refresh?: string | null; phone?: string | null },
): Promise<void> {
  beginSessionChange();
  await store.token.set(tokens.token);
  if (tokens.refresh) await store.refresh.set(tokens.refresh);
  if (tokens.phone) await store.phone.set(tokens.phone);
}

// The handler the app installs for a rotated pair (api.onTokens). It lives here, next to the store shape,
// so the rule "a rotated refresh token is written the moment it arrives" is the same code the test runs:
// if the app is killed between the exchange and the write, the old token is already burned on the server.
//
// The write itself takes time on a device, and the session can change while it is running (a sign-out, another
// account signing in). A keychain write cannot be cancelled once it starts, so the last step puts the store back
// to what the session actually is: otherwise a rotation that was already writing would re-create a credential the
// person just removed, or leave the previous account's token where the new account's session is.
export function persistRotatedTokens(
  store: SessionStore,
  currentRefresh: () => string | null,
  currentToken: () => string | null = () => null,
) {
  // One write at a time, so two rotations cannot interleave in the store and leave a pair nobody is using.
  let queue: Promise<void> = Promise.resolve();
  return ({ token, refresh_token }: { token: string; refresh_token: string }): void => {
    // Only a pair that is still the session in memory belongs in the keychain. After a sign-out the memory
    // holds nothing (and after a switch it holds the other account's token), so a rotation that lands late
    // writes nothing - it cannot put a credential back that the person just removed.
    if (currentRefresh() !== refresh_token) return;
    queue = queue.then(async () => {
      if (currentRefresh() !== refresh_token) return;
      await store.token.set(token).catch(() => {});
      await store.refresh.set(refresh_token).catch(() => {});
      const refreshNow = currentRefresh();
      if (refreshNow === refresh_token) return;
      if (!refreshNow) {
        await store.token.clear().catch(() => {});
        await store.refresh.clear().catch(() => {});
        return;
      }
      const tokenNow = currentToken();
      if (tokenNow) await store.token.set(tokenNow).catch(() => {});
      await store.refresh.set(refreshNow).catch(() => {});
    });
  };
}

export async function forgetSession(store: SessionStore): Promise<void> {
  // Signing out ends every session that was being checked: anything in flight is now about a session that
  // no longer exists and must not write anything back.
  beginSessionChange();
  await store.token.clear();
  await store.refresh.clear();
  await store.phone.clear();
}

// The startup check. A stored token is used once to ask who it belongs to; nothing is unlocked until
// the server answers, and an answer it could not give leaves the credentials alone so the next attempt
// (the retry button, or the next launch) can use them instead of asking for a new code.
export async function restoreSession(deps: BootDeps): Promise<BootResult> {
  const mine = generation;
  const token = await deps.store.token.get();
  const refresh = await deps.store.refresh.get();
  if (!token && !refresh) return { kind: 'signed-out' };
  deps.setTokens(token, refresh);
  try {
    const user = await deps.fetchMe();
    // A sign-out or another sign-in happened while this was in flight: the answer is stale, and applying it
    // would show a session the person already ended (or an account they already switched away from).
    if (generation !== mine) return { kind: 'superseded' };
    return { kind: 'authenticated', user, phone: await deps.store.phone.get() };
  } catch (e) {
    if (generation !== mine) return { kind: 'superseded' };
    if (classifyBootFailure(e) === 'rejected') {
      deps.setTokens(null, null);
      await forgetSession(deps.store);
      return { kind: 'signed-out' };
    }
    return { kind: 'unverified' };
  }
}
