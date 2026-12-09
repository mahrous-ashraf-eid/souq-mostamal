import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import {
  ApiError,
  getRefreshToken,
  onTokens,
  refreshSession,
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

  const adopt = useCallback(async (token: string, nextUser: AuthUser, nextPhone?: string, nextRefresh?: string) => {
    setAuthToken(token, nextRefresh ?? null);
    await tokenStore.set(token);
    if (nextRefresh) {
      setRefreshToken(nextRefresh);
      await refreshStore.set(nextRefresh);
    }
    if (nextPhone) {
      setPhone(nextPhone);
      await phoneStore.set(nextPhone);
    }
    setUser(nextUser);
  }, []);

  // A rotated refresh token is written to the keychain immediately: if the app is killed between
  // the exchange and the write, the old token is already burned on the server.
  useEffect(() => {
    onTokens(({ token, refresh_token }) => {
      tokenStore.set(token).catch(() => {});
      refreshStore.set(refresh_token).catch(() => {});
    });
    return () => onTokens(null);
  }, []);

  // Auto sign-in: a stored token is used once to confirm it is still valid.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const token = await tokenStore.get();
        const stored = await refreshStore.get();
        if (!token && !stored) return;
        setAuthToken(token, stored);
        if (stored) setRefreshToken(stored);
        // fetchMe refreshes silently on a 401, so an expired access token is not a sign-out
        const me = await fetchMe();
        const storedPhone = await phoneStore.get();
        if (alive) {
          setUser(me);
          if (storedPhone) setPhone(storedPhone);
        }
      } catch {
        setAuthToken(null);
        setRefreshToken(null);
        await tokenStore.clear();
        await refreshStore.clear();
      } finally {
        if (alive) setReady(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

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

  const signOut = useCallback(async () => {
    try {
      await apiSignOut();
    } catch (e) {
      // the session may already be gone on the server; either way the app forgets it
      if (!(e instanceof ApiError) || e.status !== 401) throw e;
    } finally {
      setAuthToken(null);
      setRefreshToken(null);
      await tokenStore.clear();
      await refreshStore.clear();
      await phoneStore.clear();
      setPhone(null);
      setUser(null);
    }
  }, []);

  const refresh = useCallback(async () => {
    const me = await fetchMe();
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

  const value = useMemo(
    () => ({ ready, user, phone, signIn, signUp, signOut, refresh, markVerified, startOtp, confirmOtp, setName, needsName }),
    [ready, user, phone, signIn, signUp, signOut, refresh, markVerified, startOtp, confirmOtp, setName, needsName],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
