// The heart on a card. The rules live here, once, so a card in a list and the heart on the ad's own page cannot
// disagree about when a heart exists or about what a tap did.

// What a failed toggle says. Same sentence the ad page and «المفضلة» use.
export const FAVORITE_FAILED = 'مش قادرين نغيّر المفضلة دلوقتي — جرّب تاني';
export const FAVORITE_SAVED = 'اتحفظ في المفضلة';
export const FAVORITE_REMOVED = 'اتشال من المفضلة';
// The site's own words for a tap with nobody signed in, and it sends the person to the sign-in screen.
export const FAVORITE_NEEDS_LOGIN = 'سجل دخول الأول عشان تحفظ المفضلة';

export type HeartInput = {
  // the session finished restoring: before this we do not know who is reading, so we draw nothing
  ready: boolean;
  hasUser: boolean;
  // a session the app could not confirm. No row renders in this state, and a heart is a row's control.
  unverified: boolean;
  stale: boolean;
};

// Should this card carry a heart at all?
// Signed out: yes - the site keeps the heart and takes the tap to sign-in (card.favLogin). A person browsing
// before signing up should still see the control, or the feature looks missing.
// Unverified or stale session: no. Nothing on the screen may act on a session that was never confirmed.
export function heartVisible(i: HeartInput): boolean {
  if (!i.ready) return false;
  if (i.unverified) return false;
  if (i.stale) return false;
  return true;
}

// What the server said, and nothing else. A toggle answers `{favorite: true|false}`; anything else (a shape we
// did not expect, a body that failed to parse) leaves the heart exactly where it was. Flipping it locally would
// show a saved ad that the server never saved, which is the one thing a heart must not do.
export function afterToggle(prev: boolean, response: unknown): boolean {
  const f = (response as { favorite?: unknown } | null | undefined)?.favorite;
  return typeof f === 'boolean' ? f : prev;
}

// One tap at a time: the second tap in the same frame is dropped, not queued, so a double tap cannot send two
// toggles and leave the heart showing the opposite of the server.
export function canToggle(inFlight: boolean): boolean {
  return !inFlight;
}

export function heartIcon(saved: boolean): 'heart' | 'heart-outline' {
  return saved ? 'heart' : 'heart-outline';
}

// What the heart just did, said in one line. `saved` is the state the server returned.
export function toggleSaid(saved: boolean): string {
  return saved ? FAVORITE_SAVED : FAVORITE_REMOVED;
}
