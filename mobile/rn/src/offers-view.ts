// What the offers screen shows for one row. Kept apart from the screen so it can be checked without a
// renderer: the screen maps these answers to buttons, and this file decides them.
//
// It mirrors web/src/pages/My.jsx exactly. The two flags come from the server and are never recomputed
// here (see the comment on Offer in api.ts):
//   respondable  the row is on the listing's current sale cycle, so decline / withdraw still make sense
//   actionable   it can also MOVE the deal (accept / counter / confirm), which needs the ad still active
// A row that is neither is history: visible, and nothing on it is tappable.
import type { Offer, ThreadOffer } from './api';

// A price on an offer is a plain number, not a listing, so it gets its own formatter instead of a fake
// Listing object (which is what the web page does, and what would hide a wrong field here). This file
// imports nothing at runtime, so a plain node process can load it and check the rules below.
export const formatAmount = (amount: number | null | undefined): string =>
  amount === null || amount === undefined || !Number.isFinite(Number(amount))
    ? '—'
    : `${new Intl.NumberFormat('en-US').format(Number(amount))} ج.م`;

export type OfferActionKey = 'accept' | 'counter' | 'decline' | 'withdraw' | 'confirm';

export type RowAction = {
  key: OfferActionKey;
  label: string;
  tone: 'primary' | 'ghost' | 'danger';
};

export const OFFER_STATUS_AR: Record<string, string> = {
  pending: 'في الانتظار',
  counter_pending: 'عرض مضاد — محتاج ردّك 🔄',
  accepted: 'مقبول ✅',
  declined: 'مرفوض ❌',
  countered: 'عرض مضاد 🔄',
  withdrawn: 'مسحوب',
};

export const statusLabel = (s: string): string => OFFER_STATUS_AR[s] || s;

// The fields a decision actually reads. The offers screen has all of them on an Offer; the chat thread builds
// them from the row the endpoint returns, so one rule decides both screens and they cannot drift.
export type OfferRow = {
  status: string;
  role: 'buyer' | 'seller';
  respondable: boolean;
  actionable: boolean;
  amount: number;
  buyer_confirmed_at?: string | null;
};

// Who proposed the row the person is looking at. The offers table records the parties, not the direction, so the
// direction comes from the status, exactly as the server reads it: `pending` is the buyer's proposal, and
// `counter_pending` is the seller's counter.
export function threadOfferRow(o: ThreadOffer, myId: number): OfferRow {
  return {
    status: o.status,
    role: o.buyer_id === myId ? 'buyer' : 'seller',
    respondable: !!o.respondable,
    actionable: !!o.actionable,
    amount: o.amount,
    buyer_confirmed_at: o.buyer_confirmed_at ?? null,
  };
}

// A sentence naming whose offer this is, in the thread: «انت» for the person reading, otherwise the other party's
// name. Empty when the row is not a live proposal (accepted / declined / withdrawn), where a proposer line would
// only add noise.
export function offerProposer(o: ThreadOffer, myId: number, otherName: string | null): string {
  if (o.status !== 'pending' && o.status !== 'counter_pending') return '';
  const proposerId = o.status === 'pending' ? o.buyer_id : o.seller_id;
  return proposerId === myId ? 'انت' : (otherName || 'الطرف التاني');
}

// The listing page shows the person their own offers on this ad - the ones they received as the seller, and the one
// they made as a buyer. Nobody else's rows are in this list to begin with: /api/my/offers only ever returns the
// caller's own.
export function listingOffers(offers: Offer[], listingId: number | string): Offer[] {
  const wanted = Number(listingId);
  return offers.filter((o) => Number(o.listing_id) === wanted);
}

export function offerActions(o: OfferRow): RowAction[] {
  if (!o.respondable) return [];
  // pending = the buyer's proposal waiting on the seller. The seller may accept or counter it only
  // while the ad is active; declining is always his, even after the ad is sold, because leaving a live
  // negotiation with no way to end it is worse than the ad closing.
  if (o.status === 'pending' && o.role === 'seller') {
    const out: RowAction[] = [];
    if (o.actionable) out.push({ key: 'accept', label: 'قبول', tone: 'primary' });
    if (o.actionable) out.push({ key: 'counter', label: 'فاصل', tone: 'ghost' });
    out.push({ key: 'decline', label: 'رفض', tone: 'danger' });
    return out;
  }
  // pending as the buyer: the only move is taking the offer back.
  if (o.status === 'pending' && o.role === 'buyer') {
    return [{ key: 'withdraw', label: 'اسحب العرض', tone: 'ghost' }];
  }
  // counter_pending = the seller's counter waiting on the buyer. `amount` on this row IS the counter
  // price (the server inserts a new row for it), so the button names the number being agreed to.
  if (o.status === 'counter_pending' && o.role === 'buyer') {
    const out: RowAction[] = [];
    if (o.actionable) out.push({ key: 'accept', label: `وافق على ${formatAmount(o.amount)}`, tone: 'primary' });
    out.push({ key: 'decline', label: 'رفض', tone: 'danger' });
    return out;
  }
  // Confirming receipt is not an accept or a counter: the ad is sold by definition at this point, so it
  // needs the current cycle (respondable), not a live ad (actionable).
  if (o.status === 'accepted' && o.role === 'buyer' && !o.buyer_confirmed_at) {
    return [{ key: 'confirm', label: 'أكد الاستلام', tone: 'primary' }];
  }
  return [];
}

// Which of the six screens the offers page is showing. Kept here so the answer can be asserted without a
// renderer: in particular, a session that could not be verified is never the list, so no row - and no
// action on a row - can exist while the app does not know who the person is.
export type OffersScreenState = 'loading' | 'unverified' | 'signed-out' | 'error' | 'empty' | 'list';

export function offersScreenState(s: {
  ready: boolean;
  fetching: boolean;
  hasUser: boolean;
  unverified: boolean;
  // a session that WAS confirmed and whose verification was lost mid-use: same card, and the cached rows come
  // off the screen with it, so no offer action is reachable while the app cannot confirm who is asking.
  stale: boolean;
  error: string | null;
  count: number;
}): OffersScreenState {
  if (!s.ready || s.fetching) return 'loading';
  if (!s.hasUser && s.unverified) return 'unverified';
  if (s.stale) return 'unverified';
  if (!s.hasUser) return 'signed-out';
  if (s.error) return 'error';
  if (s.count === 0) return 'empty';
  return 'list';
}

// The one muted line that explains a row with no buttons, so an empty action area never reads as a bug.
export function offerHint(o: OfferRow): string | null {
  if (!o.respondable) return 'صفقة أقدم — للعرض فقط، مش قابلة للتنفيذ';
  if (o.status === 'counter_pending' && o.role === 'seller') return 'مستني رد المشتري';
  if (o.status === 'accepted' && !o.buyer_confirmed_at && o.role === 'seller') return '⏳ مستني الشاري';
  if (o.status === 'accepted' && o.buyer_confirmed_at) return '✅ اتأكد الاستلام';
  return null;
}

// The server answers with codes; a person needs the sentence. Same wording as the web page.
export function offerErrorText(e: { code?: string; status?: number }): string {
  return {
    'listing not active': 'الإعلان ده خلص أو اتشال — مش هينفع تكمّل عليه',
    'offer already answered': 'العرض ده اتحسم بالفعل',
    'offer is not an accepted deal': 'العرض مش متقبل، فمفيش استلام يتأكد',
    'already confirmed': 'انت أكدت استلام العرض ده قبل كده',
    'only the buyer confirms receipt': 'المشتري بس هو اللي بيأكد الاستلام',
    'legacy offer - read-only': 'الصفقة دي أقدم من الإعلان — للعرض بس',
  }[e.code || '']
    // status 0 is the app's own "the request never got an answer" (see ApiError in api.ts): a network drop, not
    // a refused action. It gets its own sentence so a person knows the difference.
    || (e.status === 0 ? 'مش قادرين نوصل بالسيرفر دلوقتي — جرّب تاني' : null)
    || (e.status === 401 ? 'سجل دخول تاني عشان تكمّل' : 'حصل خطأ، جرّب تاني');
}
