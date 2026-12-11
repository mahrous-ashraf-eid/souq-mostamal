import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { isSuperseded, readPrivate, toggleFavorite } from '../src/api';
import { useAuth } from '../src/auth';
import { favoriteLabel } from '../src/favorites-view';
import { afterToggle, canToggle, FAVORITE_FAILED, FAVORITE_NEEDS_LOGIN, heartIcon, heartVisible, toggleSaid } from '../src/favorite-mark';
import { colors, fonts, radius, space } from '../src/theme';

// The heart that sits on a card in a list. It owns its own state and its own guard, so the browse grid and the
// home row get the same behaviour the ad page has: one tap at a time, and the heart only moves when the server
// says so. `isFavorite` is the answer the list already carried for this card.
export function FavoriteHeart({ listingId, isFavorite }: { listingId: number; isFavorite?: boolean }) {
  const router = useRouter();
  const { ready, user, unverified, stale } = useAuth();
  const [saved, setSaved] = useState(!!isFavorite);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const inFlight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A fresh list re-seeds the heart from the server's own answer, but never while a toggle is in the air: that
  // answer would be older than the tap and would put the heart back where the person just moved it from.
  useEffect(() => {
    if (!inFlight.current) setSaved(!!isFavorite);
  }, [isFavorite]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const say = (text: string) => {
    setNotice(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(null), 2600);
  };

  if (!heartVisible({ ready, hasUser: !!user, unverified, stale })) return null;

  const tap = async () => {
    if (!user) {
      // the site's card.favLogin: the heart is there, the tap asks for a sign-in instead of doing nothing
      say(FAVORITE_NEEDS_LOGIN);
      router.push('/login');
      return;
    }
    if (!canToggle(inFlight.current)) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const r = await readPrivate(() => toggleFavorite(listingId));
      const next = afterToggle(saved, r);
      setSaved(next);
      say(toggleSaid(next));
    } catch (e) {
      if (!isSuperseded(e)) say(FAVORITE_FAILED);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <Pressable
        onPress={() => void tap()}
        disabled={busy}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={favoriteLabel(saved)}
        accessibilityState={{ selected: saved, disabled: busy, busy }}
        aria-pressed={saved}
        testID={`fav-heart-${listingId}`}
        style={styles.heart}
      >
        {busy ? (
          <ActivityIndicator size="small" color={colors.navy} />
        ) : (
          <Ionicons name={heartIcon(saved)} size={16} color={saved ? colors.danger : colors.navy} />
        )}
      </Pressable>
      {notice ? (
        <View style={styles.notice} pointerEvents="none" testID={`fav-heart-note-${listingId}`}>
          <Text style={styles.noticeText} numberOfLines={2}>{notice}</Text>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  heart: {
    position: 'absolute',
    top: space(2),
    left: space(2),
    width: 30,
    height: 30,
    borderRadius: radius.pill,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.line,
  },
  notice: {
    position: 'absolute',
    left: space(2),
    right: space(2),
    // under the heart, over the picture: at the bottom of the card it landed on the price line
    top: space(11),
    backgroundColor: colors.navyDeep,
    borderRadius: radius.sm,
    paddingHorizontal: space(2),
    paddingVertical: space(1),
  },
  noticeText: { fontFamily: fonts.medium, fontSize: 10, color: colors.cream, textAlign: 'center' },
});
