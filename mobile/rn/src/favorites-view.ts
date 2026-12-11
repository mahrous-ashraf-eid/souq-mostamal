// «المفضلة»: the list of saved ads, and the two things the screen has to get right - which state to show, and
// what the list looks like the moment a heart is tapped. Kept out of the screen so both can be tested.
import type { Listing } from './api';

export const FAVORITES_TITLE = 'المفضلة';
export const EMPTY_TEXT = 'اضغط القلب على أي إعلان عشان يتحفظ هنا';
export const LOAD_ERROR = 'مش قادرين نجيب المفضلة دلوقتي — جرّب تاني';
export const SIGNED_OUT_TEXT = 'سجل دخول الأول عشان تلاقي اللي حفظته';
export const REMOVE_LABEL = 'شيل من المفضلة';
export const ADD_LABEL = 'احفظ في المفضلة';

export type FavoritesState = 'loading' | 'unverified' | 'signed-out' | 'error' | 'empty' | 'list';

export function favoritesState(s: {
  ready: boolean;
  fetching: boolean;
  hasUser: boolean;
  unverified: boolean;
  stale: boolean;
  error: string | null;
  count: number;
}): FavoritesState {
  if (!s.ready || s.fetching) return 'loading';
  if (!s.hasUser) return s.unverified ? 'unverified' : 'signed-out';
  if (s.unverified || s.stale) return 'unverified';
  if (s.error) return 'error';
  if (s.count === 0) return 'empty';
  return 'list';
}

// What the list looks like after a heart was tapped. Removing a row is the only case that changes the list, and it
// has to happen on the tap rather than after a reload: the server's answer is one boolean, not a new page.
export function afterUnfavorite(list: Listing[], id: number): Listing[] {
  return list.filter((l) => l.id !== id);
}

// The heart's accessible name follows its state, so a screen reader never says «احفظ» on something already saved.
export const favoriteLabel = (saved: boolean): string => (saved ? REMOVE_LABEL : ADD_LABEL);
