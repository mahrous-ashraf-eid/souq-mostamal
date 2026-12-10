import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import {
  ApiError,
  getRefreshToken,
  getAuthToken,
  onSessionUnverified,
  onTokens,
  setRefreshToken,
  fetchMe,
  otpConfirm as apiOtpConfirm,
  otpStart as apiOtpStart,
  setAuthToken,
  signIn as apiSignIn,
  signOut as apiSignOut,
  signUp as apiSignUp,
  updateName as apiUpdateName,
  type AuthUser,
  type OtpStart,
} from './api';
import {
  adoptSession,
  beginSessionChange,
  forgetSession,
  persistRotatedTokens,
  restoreSession,
  sessionGeneration,
  type SessionStore,
} from './session';

const TOKEN_KEY = 'souq_session_token';
const PHONE_KEY = 'souq_session_phone';
const REFRESH_KEY = 'souq_session_refresh';

// Session values live in the OS keychain on a device (expo-secure-store). The web build has no
// keychain, so there it falls back to localStorage — same session, weaker storage, and the
// README says so.
const kv = (key: string) => ({
  async get(): Promise<string | null> {
    if (Platform.OS === 'web') return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
    return SecureStore.getItemAsync(key);
  },
  async set(value: string): Promise<void> {
    if (Platform.OS === 'web') {
      localStorage.setItem(key, value);
      return;
    }
    await SecureStore.setItemAsync(key, value);
  },
  async clear(): Promise<void> {
    if (Platform.OS === 'web') {
      localStorage.removeItem(key);
      return;
    }
    await SecureStore.deleteItemAsync(key);
  },
});

export const tokenStore = kv(TOKEN_KEY);
// The phone is kept next to the token so «حسابي» can show which number is signed in; the API
// never returns a user's own phone number.
export const phoneStore = kv(PHONE_KEY);
// The refresh token is what keeps the app signed in past the 60-minute access token. It lives in the
// same keychain, and a rotated one is written back the moment the API hands it over.
export const refreshStore = kv(REFRESH_KEY);

type AuthContextValue = {
  ready: boolean;
  user: AuthUser | null;
  // A stored session whose server could not confirm it. There is no user in this state: nothing private
  // is rendered and no action is unlocked, but the credentials are still on the device, so `retry` can
  // restore the session without a new code.
  unverified: boolean;
  // A session that WAS verified and whose next call was refused without the renewal being verifiable. The
  // person is still signed in as far as the app knows, but private data is hidden and private actions are off
  // until a retry confirms the session. An ordinary network error never raises this.
  stale: boolean;
  retry: () => Promise<void>;
  signIn: (phone: string, pin: string) => Promise<AuthUser>;
  signUp: (name: string, phone: string, pin: string) => Promise<AuthUser>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  markVerified: () => void;
  startOtp: (phone: string) => Promise<OtpStart>;
  confirmOtp: (phone: string, code: string) => Promise<AuthUser>;
  setName: (name: string) => Promise<void>;
  needsName: boolean;
  phone: string | null;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);
  const [stale, setStale] = useState(false);
  // The three stores as one object: src/session.ts decides from this shape, and the keychain/localStorage
  // choice stays here where the platform is known.
  const store: SessionStore = useMemo(() => ({ token: tokenStore, refresh: refreshStore, phone: phoneStore }), []);

  const adopt = useCallback(async (token: string, nextUser: AuthUser, nextPhone?: string, nextRefresh?: string) => {
    // A fresh sign-in is a new session: the generation moves first (inside adoptSession), so a startup check
    // or an exchange still in flight is stale from this instant and applies nothing, even if the keychain
    // writes below take a while.
    setAuthToken(token, nextRefresh ?? null);
    if (nextRefresh) setRefreshToken(nextRefresh);
    await adoptSession(store, { token, refresh: nextRefresh ?? null, phone: nextPhone ?? null });
    if (nextPhone) setPhone(nextPhone);
    // A fresh sign-in is a confirmed session by definition: whatever the startup check could not verify is
    // no longer in question.
    setUnverified(false);
    setStale(false);
    setUser(nextUser);
  }, [store]);

  // A rotated refresh token is written to the keychain immediately: if the app is killed between
  // the exchange and the write, the old token is already burned on the server.
  useEffect(() => {
    // api.ts has already put the pair in memory; this writes the same pair to the keychain so a killed app
    // comes back with the token that is actually live.
    onTokens(persistRotatedTokens(store, getRefreshToken, getAuthToken));
    return () => onTokens(null);
  }, [store]);

  // The api tells us when a call was refused and the renewal could not be verified. That is not a sign-out and
  // not an ordinary connectivity error: it is "we do not know", so private data comes off the screen until a
  // retry confirms the session again. The credentials stay exactly where they are.
  useEffect(() => {
    onSessionUnverified(() => setStale(true));
    return () => onSessionUnverified(null);
  }, []);

  // Auto sign-in: a stored token is used once to ask the server who it belongs to. The decision lives in
  // src/session.ts so it can be driven without a renderer: a server that cannot be reached (offline, 503,
  // a failed refresh) keeps the credentials and shows a retry, and only an explicit 401/403 clears them.
  // Nothing is unlocked from a session nobody confirmed: `user` stays null in the unverified state.
  const restore = useCallback(async () => {
    const mine = sessionGeneration();
    const r = await restoreSession({
      store,
      setTokens: (token, refresh) => {
        setAuthToken(token, refresh);
        if (refresh) setRefreshToken(refresh);
      },
      fetchMe,
    });
    // A sign-out or another sign-in happened while this was in flight: apply nothing, whatever came back.
    if (r.kind === 'superseded' || mine !== sessionGeneration()) return;
    if (r.kind === 'authenticated') {
      setUser(r.user);
      setPhone(r.phone);
      setUnverified(false);
      setStale(false);
      return;
    }
    setUser(null);
    setPhone(null);
    setUnverified(r.kind === 'unverified');
    setStale(r.kind === 'unverified');
  }, [store]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await restore();
      } finally {
        if (alive) setReady(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [restore]);

  const signIn = useCallback(
    async (phone: string, pin: string) => {
      const { token, user: u, refresh_token } = await apiSignIn(phone, pin);
      await adopt(token, u, phone, refresh_token);
      return u;
    },
    [adopt],
  );

  const signUp = useCallback(
    async (name: string, phone: string, pin: string) => {
      const { token, user: u, refresh_token } = await apiSignUp(name, phone, pin);
      await adopt(token, u, phone, refresh_token);
      return u;
    },
    [adopt],
  );

  // Signing out is the one thing that always wins: the server may already have ended the session, or not
  // be reachable at all, and the device still forgets it - the tokens, the phone, and the user object every
  // screen reads. The refresh token travels with the call (see api.signOut) so the server revokes it too.
  const signOut = useCallback(async () => {
    // The session is over from this instant, before the server call: a startup check or an exchange still in
    // flight is about a session that no longer exists and must not apply its answer to the screen.
    beginSessionChange();
    try {
      await apiSignOut();
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      // 401: already gone. 0: the server could not be reached. 5xx: the server failed. All three leave the
      // local session cleared below; anything else is a real error and is surfaced.
      if (status !== 401 && status !== 0 && status < 500) throw e;
    } finally {
      setAuthToken(null);
      setRefreshToken(null);
      await forgetSession(store);
      setPhone(null);
      setUser(null);
      setUnverified(false);
      setStale(false);
    }
  }, [store]);

  const refresh = useCallback(async () => {
    const mine = sessionGeneration();
    const me = await fetchMe();
    // Another account signed in, or this one signed out, while the call was in flight: the answer is about a
    // session that is gone, so it is not painted.
    if (mine !== sessionGeneration()) return;
    setUser(me);
  }, []);

  const markVerified = useCallback(() => {
    setUser((u) => (u ? { ...u, verified: true } : u));
  }, []);

  const startOtp = useCallback(async (phone: string) => apiOtpStart(phone), []);

  const confirmOtp = useCallback(
    async (phone: string, code: string) => {
      const { token, user: u, refresh_token } = await apiOtpConfirm(phone, code);
      await adopt(token, u, phone, refresh_token);
      return u;
    },
    [adopt],
  );

  // A phone that signs in with a code gets an account with no name yet: the app asks for it.
  const needsName = !!user && !user.name.trim();

  const setName = useCallback(async (name: string) => {
    const r = await apiUpdateName(name);
    setUser((u) => (u ? { ...u, name: r.name } : u));
  }, []);

  const retry = useCallback(async () => {
    await restore();
  }, [restore]);

  const value = useMemo(
    () => ({ ready, user, phone, unverified, stale, retry, signIn, signUp, signOut, refresh, markVerified, startOtp, confirmOtp, setName, needsName }),
    [ready, user, phone, unverified, stale, retry, signIn, signUp, signOut, refresh, markVerified, startOtp, confirmOtp, setName, needsName],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
