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
  category_id?: number;
  created_at: string;
  // the server answers this on every card it builds for a signed-in reader
  is_favorite?: boolean;
  // the sale cycle the card was read at: sent back with «اتباع» / «إعادة نشر» so a stale screen cannot act
  sale_cycle?: number | null;
};

export type ListingsResponse = {
  count: number;
  page: number;
  pages: number;
  corrected_q?: string;
  listings: Listing[];
};

// Every filter the server's GET /api/listings understands. The browse screen builds one of these
// from what the person tapped; nothing is invented on the client.
export type Query = {
  q?: string;
  featured?: boolean;
  sort?: 'newest' | 'price_asc' | 'price_desc' | 'views';
  category?: number;
  governorate?: string;
  condition?: string;
  min?: number;
  max?: number;
  page?: number;
  // every ad one seller has up: the seller's page asks for it by id
  seller?: number;
};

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
  // the server's own verdict on whether this viewer may rate, and the rating they already gave
  can_rate?: boolean;
  my_rating_of_seller?: { stars: number; comment: string | null } | null;
};

export async function fetchListings(query: Query = {}): Promise<ListingsResponse> {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.seller) params.set('seller', String(query.seller));
  if (query.featured) params.set('featured', '1');
  if (query.sort) params.set('sort', query.sort);
  if (query.category) params.set('category', String(query.category));
  if (query.governorate) params.set('governorate', query.governorate);
  if (query.condition) params.set('condition', query.condition);
  if (query.min !== undefined) params.set('min', String(query.min));
  if (query.max !== undefined) params.set('max', String(query.max));
  if (query.page && query.page > 1) params.set('page', String(query.page));
  const qs = params.toString();
  const res = await fetch(`${API_BASE}/api/listings${qs ? `?${qs}` : ''}`, {
    headers: { Accept: 'application/json', ...authHeader() },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as ListingsResponse;
}

export type AttrField = { key: string; label: string; en?: string; type: 'select' | 'number' };

export type Category = { id: number; name_ar: string; slug: string; icon?: string | null; sort?: number };

// /api/meta is the one place the app learns the categories, governorates and conditions, so the
// filter chips can never drift from what the server accepts.
export type Meta = {
  category_attrs: Record<string, AttrField[]>;
  categories?: Category[];
  governorates?: string[];
  conditions?: string[];
};

let metaPromise: Promise<Meta> | null = null;

// The spec labels live on the server (one source of truth for web and app), so they are fetched
// once and reused for every listing screen.
export function fetchMeta(): Promise<Meta> {
  if (!metaPromise) {
    metaPromise = fetch(`${API_BASE}/api/meta`, { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? (r.json() as Promise<Meta>) : { category_attrs: {}, categories: [], governorates: [], conditions: [] }))
      .catch(() => ({ category_attrs: {}, categories: [], governorates: [], conditions: [] }));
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

// Which session the tokens in memory belong to. Every deliberate change - a sign-in, a sign-out, the app
// adopting a stored pair - bumps it, and any exchange that started before the bump is discarded instead of
// writing its result. Without this, a refresh that was in flight when the person signed out landed after the
// clear and put a live pair back in memory (and, through onTokens, back in the keychain): the sign-out the
// person just made would undo itself on the next launch.
let authEpoch = 0;
export const authEpochNow = () => authEpoch;
let sessionUnverifiedHandler: (() => void) | null = null;

// Raised when a call was refused (401) AND the renewal could not be verified - not for an ordinary network
// error, where no call was refused and the session was never in question. The app hides private data and
// stops private actions until a retry confirms the session again; it does not delete the credentials.
export const onSessionUnverified = (fn: (() => void) | null) => { sessionUnverifiedHandler = fn; };

// The access token lives 60 minutes. Without this the app simply stopped working an hour after
// sign-in; with it, a 401 is answered by exchanging the refresh token once and retrying the call.
export const setAuthToken = (token: string | null, refresh: string | null = null) => {
  authToken = token;
  refreshToken = token === null ? null : refresh ?? refreshToken;
  authEpoch += 1;
};
export const setRefreshToken = (token: string | null) => { refreshToken = token; };
export const getRefreshToken = () => refreshToken;
export const getAuthToken = () => authToken;
// The auth provider registers this so a rotated refresh token is written to the keychain.
export const onTokens = (fn: ((t: { token: string; refresh_token: string }) => void) | null) => { onTokensRotated = fn; };

const authHeader = (): Record<string, string> =>
  authToken ? { Authorization: `Bearer ${authToken}` } : {};

let refreshing: Promise<RefreshOutcome> | null = null;

// Three answers, because two of them used to be one and that is what signed people out of a working
// app: `ok` renewed the pair, `rejected` means the server said the session is over (401/403 on the
// exchange itself), and `unavailable` means the exchange never got an answer - a dead socket, a 503,
// a proxy. A session we could not check is not a session that ended, so `unavailable` keeps both
// tokens exactly as they are and lets the caller ask again.
export type RefreshOutcome = 'ok' | 'rejected' | 'unavailable' | 'superseded';

// One refresh at a time: five screens hitting a 401 together must not burn five refresh tokens
// (the server treats a reused token as theft and closes every session in the family).
export async function refreshSessionResult(): Promise<RefreshOutcome> {
  // Nothing to exchange: this is not a transport problem, the session really is over.
  if (!refreshToken) return 'rejected';
  if (refreshing) return refreshing;
  // The session this exchange belongs to. If it changes while the request is in flight, the answer is about a
  // session that no longer exists and is thrown away - it must not write memory, must not write the keychain.
  const mine = authEpoch;
  refreshing = (async (): Promise<RefreshOutcome> => {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
    } catch {
      return mine === authEpoch ? 'unavailable' : 'superseded';
    }
    if (mine !== authEpoch) return 'superseded';
    if (!res.ok) {
      // Only the server's own refusal ends the session. A 5xx or a 429 says nothing about the token,
      // and clearing on it is the bug that made a bad minute look like a sign-out.
      if (res.status === 401 || res.status === 403) {
        authToken = null;
        refreshToken = null;
        return 'rejected';
      }
      return 'unavailable';
    }
    const data = (await res.json().catch(() => null)) as { token?: string; refresh_token?: string } | null;
    // A 200 that does not carry a usable pair is not a renewed session; treat it as unverifiable
    // rather than writing `undefined` over a token that still works.
    if (mine !== authEpoch) return 'superseded';
    if (!data?.token || !data?.refresh_token) return 'unavailable';
    authToken = data.token;
    refreshToken = data.refresh_token;
    onTokensRotated?.({ token: data.token, refresh_token: data.refresh_token });
    return 'ok';
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// Kept for callers that only ask "did it renew?" - the app's own bootstrap uses the three-way answer.
export async function refreshSession(): Promise<boolean> {
  return (await refreshSessionResult()) === 'ok';
}

// Every authenticated call goes through here: a 401 gets one silent refresh and one retry.
async function authed(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const withAuth = { ...init, headers: { ...(init.headers || {}), ...authHeader() } };
  const res = await fetch(`${API_BASE}${path}`, withAuth);
  if (res.status === 401 && retry) {
    const out = await refreshSessionResult();
    if (out === 'ok') {
      return fetch(`${API_BASE}${path}`, { ...init, headers: { ...(init.headers || {}), ...authHeader() } });
    }
    // The session could not be checked, so the 401 is not a verdict: answer with a failure that says
    // "unknown" (status 0) instead of handing back a 401 the caller would read as "signed out". This is the
    // one moment the app is told that verification is lost, and it is a different event from a plain network
    // error (where no call was refused at all).
    if (out === 'unavailable') {
      sessionUnverifiedHandler?.();
      throw new ApiError(0, 'unreachable', 'could not reach the server to renew the session');
    }
    // The session changed under the exchange (sign-out, another account): there is nothing to report and
    // nothing to retry with.
    if (out === 'superseded') throw new ApiError(0, 'superseded', 'the session changed during the call');
  }
  return res;
}

// A private read whose answer must not paint after the session changed. A screen wraps its fetch in this: if a
// sign-out or another account signed in while the request was in flight, the rows belong to a session that no
// longer exists, and handing them back would put the previous account's offers or messages on the new account's
// screen. The caller drops a `superseded` answer instead of rendering it.
export async function readPrivate<T>(fn: () => Promise<T>): Promise<T> {
  const mine = authEpoch;
  const value = await fn();
  if (mine !== authEpoch) throw new ApiError(0, 'superseded', 'the session changed while the read was in flight');
  return value;
}

// True for the answer above, so a screen can tell "the session moved" (drop it, say nothing) from a real failure.
export const isSuperseded = (e: unknown): boolean => (e as { code?: unknown } | null | undefined)?.code === 'superseded';

async function send(path: string, body?: unknown, method: 'POST' | 'PUT' | 'DELETE' = 'POST'): Promise<unknown> {
  const res = await authed(path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as { error?: string; note?: string; fields?: string[] } | null;
  // `fields` is carried through because the publish form and the edit form are the same form: the server names
  // the fields it refused, and losing that here would make an edit show one generic sentence where a publish
  // shows which field to fix.
  if (!res.ok) throw Object.assign(new ApiError(res.status, data?.error, data?.note), { fields: data?.fields || [] });
  return data;
}

export type Conversation = {
  id: number;
  listing_id: number;
  listing_title: string;
  listing_price: number;
  listing_status: string;
  image: string | null;
  other_party: Seller | null;
  role: 'buyer' | 'seller';
  last_message: string | null;
  last_is_image: boolean;
  unread: number;
  last_message_at: string | null;
};

export type Message = {
  id: number;
  sender_id: number;
  body: string;
  created_at: string;
  read_at: string | null;
  flagged?: number;
};

// An offer as the thread returns it: the server sends the row itself, without the `role` that /api/my/offers
// adds, because the thread already knows who is reading. The two flags mean exactly what they mean there.
export type ThreadOffer = {
  id: number;
  listing_id: number;
  buyer_id: number;
  seller_id: number;
  amount: number;
  counter_amount?: number | null;
  note?: string | null;
  status: 'pending' | 'counter_pending' | 'accepted' | 'declined' | 'withdrawn' | 'countered' | string;
  buyer_confirmed_at: string | null;
  created_at: string;
  respondable: boolean;
  actionable: boolean;
};

export type ConversationView = {
  messages: Message[];
  // The offers on this listing between the two people in the thread, newest first (the screen reverses them).
  // The endpoint has always sent them; the app used to drop them on the floor.
  offers?: ThreadOffer[];
  listing: Listing | null;
  other_party: Seller | null;
  role: 'buyer' | 'seller';
  blocked: boolean;
  i_blocked: boolean;
};

// ---------- publishing ----------
// The screen checks what it can, but the server is the guard: it re-validates every field and
// re-encodes every image. This is the one path the app uses to publish.

export type NewListing = {
  title: string;
  description?: string;
  price: number;
  category_id: number;
  condition?: string;
  governorate?: string;
  city?: string;
  listing_type?: 'sale' | 'rent' | 'donate';
  rent_period?: 'day' | 'month';
  rent_min?: number;
  rent_max?: number;
  rent_deposit?: number;
  attrs?: Record<string, string>;
  images?: string[];
};

export async function createListing(body: NewListing): Promise<{ id: number }> {
  const res = await authed('/api/listings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as { id?: number; listing_id?: number; error?: string; fields?: string[]; note?: string } | null;
  if (!res.ok) throw Object.assign(new ApiError(res.status, data?.error, data?.note), { fields: data?.fields || [] });
  return { id: Number(data?.id ?? data?.listing_id) };
}

// One image per request (the server accepts up to four at once, but one at a time keeps the
// progress honest and a single bad file from failing the whole publish).
//
// OPEN, NOT FIXED: the web client tells "the server is busy" apart from "you are offline" by reading
// navigator.onLine (web/src/net-error.js). React Native has no navigator.onLine — it is always
// undefined there — so a 503 whose socket was destroyed, and a phone that really lost signal, both
// arrive here as one opaque network failure, and whichever sentence gets written for that case will be
// wrong for the other one. The signal on this side is @react-native-community/netinfo
// (NetInfo.fetch().isConnected, or the subscription), and it has to be wired before the busy/offline
// split can exist in the app. Until then this path has no equivalent of that test.
export async function uploadImage(input: Blob | string): Promise<{ url: string }> {
  const blob = typeof input === 'string' ? await (await fetch(input)).blob() : input;
  const form = new FormData();
  const ext = blob.type.includes('png') ? 'png' : blob.type.includes('gif') ? 'gif' : 'jpg';
  form.append('file', blob, `photo.${ext}`);
  const res = await authed('/api/uploads', { method: 'POST', body: form, headers: { Accept: 'application/json' } });
  let data = (await res.json().catch(() => null)) as { files?: { url: string }[]; error?: string; message?: string; max_bytes?: number } | null;
  // an oversized body can be refused by a proxy with an HTML page; that still has to read as "too big"
  if (res.status === 413 && !data) data = { error: 'file too large', max_bytes: 10 * 1024 * 1024 };
  if (!res.ok || !data?.files?.length) {
    const tooBig = res.status === 413;
    // the server's own sentence wins: for HEIC it is the one that tells the seller what to change
    const note = data?.error === 'heic_not_supported' && data.message
      ? data.message
      : tooBig ? `الحد الأقصى ${Math.round((data?.max_bytes || 0) / 1024 / 1024)} ميجا` : undefined;
    throw new ApiError(res.status, data?.error, note);
  }
  return { url: data.files[0].url };
}

// ---------- messages ----------
// The server decides who may read a conversation; the app only ever asks for one by id.
export async function fetchConversations(): Promise<{ conversations: Conversation[] }> {
  const res = await authed('/api/conversations', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new ApiError(res.status);
  return (await res.json()) as { conversations: Conversation[] };
}

export async function fetchConversation(id: string | number): Promise<ConversationView> {
  const res = await authed(`/api/conversations/${id}/messages`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) throw Object.assign(new Error('not found'), { code: 404 });
  if (!res.ok) throw new ApiError(res.status);
  return (await res.json()) as ConversationView;
}

export const sendMessage = (id: string | number, body: string) =>
  send(`/api/conversations/${id}/messages`, { body }) as Promise<{ id: number }>;

// Opening the chat from a listing: the server finds the thread with this seller or opens one.
export const startChat = (listingId: number | string) =>
  send(`/api/listings/${listingId}/chat`, {}) as Promise<{ conversation_id: number }>;

// The buyer's move on a listing page. The server owns every rule (own listing, dead ad, a pending offer
// already in the way), so this only carries the number and the note.
export const makeOffer = (listingId: number | string, amount: number, note?: string) =>
  send(`/api/listings/${listingId}/offers`, note ? { amount, note } : { amount }) as Promise<{ id: number }>;

export const markConversationRead = (id: string | number, lastMessageId?: number) =>
  send(`/api/conversations/${id}/read`, lastMessageId ? { last_message_id: lastMessageId } : {}) as Promise<{ ok: boolean }>;

export type AuthUser = Seller & { is_admin?: boolean };

export const signIn = (phone: string, pin: string) =>
  send('/api/auth/login', { phone, pin }) as Promise<{ token: string; user: AuthUser; refresh_token?: string }>;

export const signUp = (name: string, phone: string, pin: string) =>
  send('/api/auth/register', { name, phone, pin }) as Promise<{ token: string; user: AuthUser; recovery_code: string; refresh_token?: string }>;

// The refresh token travels with the sign-out so the server revokes it: deleting only the session
// row left the device's refresh token alive for its whole life, which is a sign-out that undoes itself.
export const signOut = () =>
  send('/api/auth/logout', refreshToken ? { refresh_token: refreshToken } : {});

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

// ---------- my listings ----------
// «إعلاناتي»: the seller's own ads, and the six moves the site gives them. Every one of these is the server's
// own endpoint; nothing is reimplemented here, and what the server refuses comes back with its own error code.
export async function fetchMyListings(): Promise<{ listings: Listing[] }> {
  const res = await authed('/api/my/listings', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new ApiError(res.status);
  return (await res.json()) as { listings: Listing[] };
}

// The edit form sends the same body as publishing; the server merges it over the stored row.
export async function updateListing(id: number | string, body: NewListing): Promise<{ ok: boolean }> {
  return (await send(`/api/listings/${id}`, body, 'PUT')) as { ok: boolean };
}

export const deleteListing = (id: number | string) =>
  send(`/api/listings/${id}`, undefined, 'DELETE') as Promise<{ ok: boolean }>;

// `expected_cycle` is the cycle the screen is looking at: a page left open across a repost cannot be told apart
// from a real action without it, and the server answers 409 instead of acting on a stale view.
export const markListingSold = (id: number | string, expectedCycle: number | null = null) =>
  send(`/api/listings/${id}/sold`, { expected_cycle: expectedCycle }) as Promise<{ ok: boolean; already?: boolean }>;

export const repostListing = (id: number | string, expectedCycle: number | null = null) =>
  send(`/api/listings/${id}/repost`, { expected_cycle: expectedCycle }) as Promise<{ ok: boolean; new_cycle?: boolean }>;

export const duplicateListing = (id: number | string) =>
  send(`/api/listings/${id}/duplicate`, {}) as Promise<{ id: number }>;

export const featureListing = (id: number | string) =>
  send(`/api/listings/${id}/feature`, {}) as Promise<{ ok: boolean }>;

// ---------- offers ----------
// The offers screen is the app's copy of the web's «عروضي» page, so it asks the same endpoint and reads
// the same two flags. Neither flag is computed on this side: `respondable` means the row belongs to the
// listing's current sale cycle (decline / withdraw still make sense), and `actionable` means it can also
// move the deal (accept / counter / confirm), which needs the ad to still be active. A row with both
// false is history: it stays visible and nothing on it can be tapped.
export type Offer = {
  id: number;
  listing_id: number;
  listing_title: string;
  listing_price: number;
  listing_status: string;
  amount: number;
  counter_amount: number | null;
  note: string | null;
  status: 'pending' | 'counter_pending' | 'accepted' | 'declined' | 'withdrawn' | 'countered' | string;
  role: 'buyer' | 'seller';
  other_party: Seller | null;
  buyer_confirmed_at: string | null;
  created_at: string;
  respondable: boolean;
  actionable: boolean;
};

export async function fetchMyOffers(): Promise<{ offers: Offer[] }> {
  const res = await authed('/api/my/offers', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new ApiError(res.status);
  return (await res.json()) as { offers: Offer[] };
}

export type OfferAction = 'accept' | 'decline' | 'withdraw' | 'counter';

// `counter_amount` travels only with a counter: the server reads the action, and sending a price with an
// accept would be a value nobody uses.
export const respondToOffer = (id: number, action: OfferAction, counterAmount?: number) =>
  send(`/api/offers/${id}/respond`, counterAmount === undefined ? { action } : { action, counter_amount: counterAmount }) as Promise<{ ok: boolean; status: string }>;

// The buyer's side of the handover. The seller marking the ad sold is not the deal closing; this is.
export const confirmOfferReceipt = (id: number) =>
  send(`/api/offers/${id}/confirm`, {}) as Promise<{ ok: boolean; confirmed: boolean }>;

// ---------- notifications ----------
// The feed, the read mark and the four preference groups, all on the server's own endpoints (the same ones the
// web's notifications page calls). Nothing is derived here: `unread` is the server's count, and the preference
// keys are the groups the server accepts.
export type AppNotification = {
  id: number;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  read_at: string | null;
  created_at: string;
};

export type NotificationFeed = { notifications: AppNotification[]; unread: number };

export type NotificationPrefs = {
  messages: boolean;
  offers: boolean;
  search_alerts: boolean;
  listing_updates: boolean;
};

export async function fetchNotifications(): Promise<NotificationFeed> {
  const res = await authed('/api/my/notifications', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new ApiError(res.status);
  const data = (await res.json()) as Partial<NotificationFeed> | null;
  return { notifications: data?.notifications || [], unread: Number(data?.unread) || 0 };
}

// No id means the whole feed is marked read, which is what the site does when the page opens.
export const markNotificationsRead = (id?: number) =>
  send('/api/my/notifications/read', id ? { id } : {}) as Promise<{ ok: boolean }>;

export async function fetchNotificationPrefs(): Promise<{ prefs: NotificationPrefs }> {
  const res = await authed('/api/me/notification-prefs', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new ApiError(res.status);
  const data = (await res.json()) as { prefs?: Partial<NotificationPrefs> } | null;
  return {
    prefs: {
      messages: data?.prefs?.messages !== false,
      offers: data?.prefs?.offers !== false,
      search_alerts: data?.prefs?.search_alerts !== false,
      listing_updates: data?.prefs?.listing_updates !== false,
    },
  };
}

export const updateNotificationPrefs = (patch: Partial<NotificationPrefs>) =>
  send('/api/me/notification-prefs', patch, 'PUT') as Promise<{ prefs: NotificationPrefs }>;

// ---------- favorites ----------
// The heart is one toggle on the server (`POST /api/listings/:id/favorite` flips it), and the list is the same
// cards the browse screen already renders.
export async function fetchMyFavorites(): Promise<{ listings: Listing[] }> {
  const res = await authed('/api/my/favorites', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new ApiError(res.status);
  const data = (await res.json()) as { listings?: Listing[] } | null;
  return { listings: data?.listings || [] };
}

export const toggleFavorite = (id: number | string) =>
  send(`/api/listings/${id}/favorite`, {}) as Promise<{ favorite: boolean }>;

// ---------- saved searches ----------
// The site's «بحوث محفوظة»: a label plus the browse filters that were on screen when it was saved.
// ---------- «اطلبها»: wanted posts ----------
// A buyer posts what they are looking for; a seller answers with one of their own active ads. The server decides who
// may answer (not your own post, only your own active listing) and answers 404/403/400 when it says no.
export type WantedPost = {
  id: number;
  title: string;
  description: string | null;
  category_id: number;
  category_name: string;
  category_icon: string | null;
  max_budget: number;
  governorate: string | null;
  user_id: number;
  user_name?: string;
  status: 'open' | 'closed';
  created_at: string;
};

export async function fetchWanted(query: { q?: string; category?: number } = {}): Promise<{ posts: WantedPost[] }> {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.category) params.set('category', String(query.category));
  const qs = params.toString();
  const res = await authed(`/api/wanted${qs ? `?${qs}` : ''}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new ApiError(res.status, 'could not read the wanted posts');
  return (await res.json()) as { posts: WantedPost[] };
}

export const postWanted = (body: { title: string; category_id: number; max_budget?: number; governorate?: string; description?: string }) =>
  send('/api/wanted', body) as Promise<{ id: number }>;

export async function fetchMyWanted(): Promise<{ posts: WantedPost[] }> {
  const res = await authed('/api/my/wanted', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new ApiError(res.status, 'could not read your wanted posts');
  return (await res.json()) as { posts: WantedPost[] };
}

// One call, two directions: the server flips open <-> closed.
export const toggleWantedClosed = (id: number | string) =>
  send(`/api/wanted/${id}/close`) as Promise<{ ok: boolean }>;

export const deleteWanted = (id: number | string) =>
  send(`/api/wanted/${id}`, undefined, 'DELETE') as Promise<{ ok: boolean }>;

export const offerOnWanted = (id: number | string, listingId: number) =>
  send(`/api/wanted/${id}/offer`, { listing_id: listingId }) as Promise<{ ok: boolean }>;

// ---------- a seller's page ----------
export type SellerRating = { stars: number; comment: string | null; created_at: string; rater_name: string };
export type SellerProfile = { ratings: SellerRating[]; summary: Seller | null };

// One public read: the ratings list and the summary the server builds for every ad it serves.
export async function fetchSellerProfile(id: string | number): Promise<SellerProfile> {
  const res = await authed(`/api/users/${id}/ratings`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new ApiError(res.status, 'could not read the seller');
  return (await res.json()) as SellerProfile;
}

export async function fetchSellerListings(id: string | number): Promise<Listing[]> {
  return (await fetchListings({ seller: Number(id) })).listings;
}

// The rating itself. The server is the one that decides: 403 when there is no closed deal on that ad, 409 when this
// account already rated this seller for it. Both are answers a screen has to say out loud, not swallow.
export const rateSeller = (rateeId: number, listingId: number, stars: number, comment: string) =>
  send('/api/ratings', { ratee_id: rateeId, listing_id: listingId, stars, comment }) as Promise<{ ok: boolean }>;

export async function fetchSavedSearches(): Promise<{ searches: { id: number; label: string; query: string; created_at: string }[] }> {
  const res = await authed('/api/my/saved-searches', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new ApiError(res.status);
  const data = (await res.json()) as { searches?: { id: number; label: string; query: string; created_at: string }[] } | null;
  return { searches: data?.searches || [] };
}

export const saveSearch = (label: string, query: Record<string, unknown>) =>
  send('/api/saved-searches', { label, query }) as Promise<{ id: number }>;

export const deleteSavedSearch = (id: number | string) =>
  send(`/api/saved-searches/${id}`, undefined, 'DELETE') as Promise<{ ok: boolean }>;
