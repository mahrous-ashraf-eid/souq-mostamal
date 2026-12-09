// The one place that talks to the backend. Everything else imports from here.
// On the web the app is served from the same origin as the API, so the base is empty;
// on a phone set EXPO_PUBLIC_API_BASE (see README).
export const API_BASE = (process.env.EXPO_PUBLIC_API_BASE ?? '').replace(/\/+$/, '');

export type Listing = {
  id: number;
  title: string;
  price: number;
  negotiable: boolean;
  listing_type?: string;
  rent_period?: string | null;
  condition: string;
  governorate: string;
  city?: string | null;
  featured: boolean;
  status: string;
  views: number;
  image: string | null;
  created_at: string;
};

export type ListingsResponse = {
  count: number;
  page: number;
  pages: number;
  corrected_q?: string;
  listings: Listing[];
};

type Query = { q?: string; featured?: boolean; sort?: 'newest' | 'price_asc' | 'price_desc' | 'views' };

export type Seller = {
  id: number;
  name: string;
  governorate: string;
  member_since: string;
  deals_completed: number;
  activity: 'online' | 'today' | 'week' | 'older' | null;
  rating_avg: number | null;
  rating_count: number;
  active_listings: number;
  trusted: boolean;
  verified: boolean;
  response_mins: number | null;
  response_bucket: 'fast' | 'hours' | 'slow' | null;
};

export type ListingDetail = Listing & {
  description: string;
  attrs: Record<string, string>;
  rent_min: number | null;
  rent_max: number | null;
  rent_deposit: number | null;
  images: string[];
  seller: Seller | null;
  category: { id: number; name: string; slug: string } | null;
  risky?: boolean;
};

export async function fetchListings(query: Query = {}): Promise<ListingsResponse> {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.featured) params.set('featured', '1');
  if (query.sort) params.set('sort', query.sort);
  const qs = params.toString();
  const res = await fetch(`${API_BASE}/api/listings${qs ? `?${qs}` : ''}`, {
    headers: { Accept: 'application/json', ...authHeader() },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as ListingsResponse;
}

export type AttrField = { key: string; label: string; en?: string; type: 'select' | 'number' };

export type Meta = { category_attrs: Record<string, AttrField[]> };

let metaPromise: Promise<Meta> | null = null;

// The spec labels live on the server (one source of truth for web and app), so they are fetched
// once and reused for every listing screen.
export function fetchMeta(): Promise<Meta> {
  if (!metaPromise) {
    metaPromise = fetch(`${API_BASE}/api/meta`, { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? (r.json() as Promise<Meta>) : { category_attrs: {} }))
      .catch(() => ({ category_attrs: {} }));
  }
  return metaPromise;
}

export async function fetchListing(id: string | number): Promise<ListingDetail> {
  const res = await authed(`/api/listings/${id}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) throw Object.assign(new Error('not found'), { code: 404 });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as ListingDetail;
}

// ---------- session ----------

export class ApiError extends Error {
  status: number;
  code?: string;
  note?: string;
  constructor(status: number, code?: string, note?: string) {
    super(code || `HTTP ${status}`);
    this.status = status;
    this.code = code;
    this.note = note;
  }
}

let authToken: string | null = null;
let refreshToken: string | null = null;
let onTokensRotated: ((t: { token: string; refresh_token: string }) => void) | null = null;

// The access token lives 60 minutes. Without this the app simply stopped working an hour after
// sign-in; with it, a 401 is answered by exchanging the refresh token once and retrying the call.
export const setAuthToken = (token: string | null, refresh: string | null = null) => {
  authToken = token;
  refreshToken = token === null ? null : refresh ?? refreshToken;
};
export const setRefreshToken = (token: string | null) => { refreshToken = token; };
export const getRefreshToken = () => refreshToken;
// The auth provider registers this so a rotated refresh token is written to the keychain.
export const onTokens = (fn: ((t: { token: string; refresh_token: string }) => void) | null) => { onTokensRotated = fn; };

const authHeader = (): Record<string, string> =>
  authToken ? { Authorization: `Bearer ${authToken}` } : {};

let refreshing: Promise<boolean> | null = null;

// One refresh at a time: five screens hitting a 401 together must not burn five refresh tokens
// (the server treats a reused token as theft and closes every session in the family).
export async function refreshSession(): Promise<boolean> {
  if (!refreshToken) return false;
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const res = await fetch(`${API_BASE}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (!res.ok) {
        authToken = null;
        refreshToken = null;
        return false;
      }
      const data = (await res.json()) as { token: string; refresh_token: string };
      authToken = data.token;
      refreshToken = data.refresh_token;
      onTokensRotated?.(data);
      return true;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

// Every authenticated call goes through here: a 401 gets one silent refresh and one retry.
async function authed(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const withAuth = { ...init, headers: { ...(init.headers || {}), ...authHeader() } };
  const res = await fetch(`${API_BASE}${path}`, withAuth);
  if (res.status === 401 && retry && (await refreshSession())) {
    return fetch(`${API_BASE}${path}`, { ...init, headers: { ...(init.headers || {}), ...authHeader() } });
  }
  return res;
}

async function send(path: string, body?: unknown, method: 'POST' | 'PUT' = 'POST'): Promise<unknown> {
  const res = await authed(path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as { error?: string; note?: string } | null;
  if (!res.ok) throw new ApiError(res.status, data?.error, data?.note);
  return data;
}

export type AuthUser = Seller & { is_admin?: boolean };

export const signIn = (phone: string, pin: string) =>
  send('/api/auth/login', { phone, pin }) as Promise<{ token: string; user: AuthUser; refresh_token?: string }>;

export const signUp = (name: string, phone: string, pin: string) =>
  send('/api/auth/register', { name, phone, pin }) as Promise<{ token: string; user: AuthUser; recovery_code: string; refresh_token?: string }>;

export const signOut = () => send('/api/auth/logout');

export type OtpStart = {
  ok: boolean;
  delivered: boolean;
  channel: string;
  expires_in_seconds: number;
  demo?: boolean;
  demo_code?: string;
};

// Phone + 4-digit code sign-in (the app's main door). The server answers a registered and an
// unregistered number with exactly the same body, so nothing here can tell them apart.
export const otpStart = (phone: string) => send('/api/auth/otp/start', { phone }) as Promise<OtpStart>;

export const otpConfirm = (phone: string, code: string) =>
  send('/api/auth/otp/confirm', { phone, code }) as Promise<{ token: string; user: AuthUser; refresh_token?: string }>;

// The name is asked for after the first code sign-in (a new account starts with an empty one).
export const updateName = (name: string) =>
  send('/api/me', { name }, 'PUT') as Promise<{ ok: boolean; name: string; hide_activity: boolean }>;

export async function fetchMe(): Promise<AuthUser> {
  const res = await authed('/api/me', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new ApiError(res.status);
  return (await res.json()) as AuthUser;
}

export const startPhoneVerify = () =>
  send('/api/me/verify/start') as Promise<{ ok: boolean; delivered: boolean; channel: string; expires_in_seconds: number; demo?: boolean; demo_code?: string }>;

export const confirmPhoneVerify = (code: string) =>
  send('/api/me/verify/confirm', { code }) as Promise<{ ok: boolean; verified: boolean }>;

export const imageUrl = (path: string | null): string | null =>
  !path ? null : path.startsWith('http') ? path : `${API_BASE}${path}`;

// Same wording the site uses: a symbolic-price listing is "بسعر رمزي", and a 0 price means
// "السعر عند الاتفاق" (the seller wants to agree in the chat), never a free item.
export const formatPrice = (l: Listing): string => {
  if (l.listing_type === 'donate') return 'بسعر رمزي';
  const amount = new Intl.NumberFormat('en-US').format(l.price);
  if (l.listing_type === 'rent' && l.price > 0) {
    return `${amount} ج.م / ${l.rent_period === 'day' ? 'يوم' : 'شهر'}`;
  }
  if (!l.price) return 'السعر عند الاتفاق';
  return `${amount} ج.م`;
};
