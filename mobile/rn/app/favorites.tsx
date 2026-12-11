import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fetchMyFavorites, formatPrice, imageUrl, isSuperseded, readPrivate, toggleFavorite, type Listing } from '../src/api';
import { useAuth } from '../src/auth';
import SessionRetry from '../components/SessionRetry';
import {
  EMPTY_TEXT,
  FAVORITES_TITLE,
  LOAD_ERROR,
  REMOVE_LABEL,
  SIGNED_OUT_TEXT,
  afterUnfavorite,
  favoritesState,
} from '../src/favorites-view';
import { colors, fonts, radius, shadow, space } from '../src/theme';

// «المفضلة»: the ads this account saved. The card is the same shape the browse screen uses, with the heart as the
// one action: tapping it un-saves the ad and takes the row away at once.
export default function FavoritesScreen() {
  const router = useRouter();
  const { ready, user, unverified, stale } = useAuth();

  const [items, setItems] = useState<Listing[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const inFlight = useRef<number | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const say = (text: string) => {
    setNotice(text);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 3500);
  };

  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await readPrivate(fetchMyFavorites);
      setItems(data.listings);
    } catch (e) {
      if (isSuperseded(e)) return;
      setError(LOAD_ERROR);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (ready && user && !unverified && !stale) void load();
  }, [ready, user, unverified, stale, load]);

  const unfavorite = async (l: Listing) => {
    if (inFlight.current !== null) return;
    inFlight.current = l.id;
    setBusy(l.id);
    try {
      const r = await readPrivate(() => toggleFavorite(l.id));
      // the row goes away only when the server says the ad is no longer saved
      if (r && r.favorite === false) {
        setItems((old) => afterUnfavorite(old, l.id));
        say(REMOVE_LABEL);
      } else if (r && r.favorite === true) {
        say('لسه محفوظ');
      }
    } catch (e) {
      if (!isSuperseded(e)) say('مش قادرين نغيّر المفضلة دلوقتي — جرّب تاني');
    } finally {
      inFlight.current = null;
      setBusy(null);
    }
  };

  const state = favoritesState({
    ready,
    fetching: loading,
    hasUser: !!user,
    unverified,
    stale,
    error,
    count: items.length,
  });

  const card = (l: Listing) => {
    const img = imageUrl(l.image);
    return (
      <Pressable
        onPress={() => router.push(`/listing/${l.id}` as never)}
        accessibilityRole="button"
        testID={`fav-${l.id}`}
        style={({ pressed }) => [styles.card, pressed ? styles.pressed : null]}
      >
        {img ? (
          <Image source={{ uri: img }} style={styles.thumb} resizeMode="cover" />
        ) : (
          <View style={[styles.thumb, styles.thumbEmpty]}>
            <Ionicons name="image-outline" size={22} color={colors.muted} />
          </View>
        )}
        <View style={styles.cardBody}>
          <Text style={styles.cardTitle} numberOfLines={2}>{l.title}</Text>
          <Text style={styles.cardPrice}>{formatPrice(l)}</Text>
          <Text style={styles.cardMeta} numberOfLines={1}>{[l.governorate, l.condition].filter(Boolean).join(' · ')}</Text>
          {l.status !== 'active' ? <Text style={styles.cardStatus}>{l.status === 'sold' ? 'اتباع' : 'مش متاح دلوقتي'}</Text> : null}
        </View>
        <Pressable
          onPress={() => void unfavorite(l)}
          disabled={busy === l.id}
          accessibilityRole="button"
          accessibilityLabel={REMOVE_LABEL}
          accessibilityState={{ disabled: busy === l.id, busy: busy === l.id }}
          testID={`fav-${l.id}-remove`}
          style={({ pressed }) => [styles.heart, pressed ? styles.pressed : null]}
        >
          {busy === l.id ? <ActivityIndicator size="small" color={colors.danger} /> : <Ionicons name="heart" size={20} color={colors.danger} />}
        </Pressable>
      </Pressable>
    );
  };

  const body = () => {
    if (state === 'loading') return <View style={styles.center}><ActivityIndicator color={colors.navy} /></View>;
    if (state === 'unverified') return <SessionRetry testID="favorites-unverified" />;
    if (state === 'signed-out') {
      return (
        <View style={styles.center} testID="favorites-signed-out">
          <Text style={styles.centerText}>{SIGNED_OUT_TEXT}</Text>
          <Pressable onPress={() => router.push('/login')} accessibilityRole="button" testID="favorites-login" style={styles.primary}>
            <Text style={styles.primaryText}>تسجيل الدخول</Text>
          </Pressable>
        </View>
      );
    }
    if (state === 'error') {
      return (
        <View style={styles.center} testID="favorites-error">
          <Text style={styles.centerText}>{error}</Text>
          <Pressable onPress={() => void load()} accessibilityRole="button" testID="favorites-retry" style={styles.primary}>
            <Text style={styles.primaryText}>جرّب تاني</Text>
          </Pressable>
        </View>
      );
    }
    if (state === 'empty') {
      return (
        <View style={styles.center} testID="favorites-empty">
          <Ionicons name="heart-outline" size={34} color={colors.muted} />
          <Text style={styles.centerText}>{EMPTY_TEXT}</Text>
        </View>
      );
    }
    return (
      <FlatList
        data={items}
        keyExtractor={(l) => String(l.id)}
        renderItem={({ item }) => card(item)}
        contentContainerStyle={styles.list}
        testID="favorites-list"
      />
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="رجوع" testID="favorites-back" style={styles.back}>
          <Ionicons name="chevron-back" size={22} color={colors.cream} />
        </Pressable>
        <Text style={styles.headerText}>{FAVORITES_TITLE}</Text>
        <View style={styles.back} />
      </View>
      {notice ? <Text style={styles.notice} testID="favorites-notice">{notice}</Text> : null}
      {body()}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.cream },
  header: {
    backgroundColor: colors.navy,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space(3),
    paddingVertical: space(3),
    gap: space(2),
  },
  back: { padding: space(1), width: 30 },
  headerText: { flex: 1, fontFamily: fonts.bold, fontSize: 16, color: colors.cream, textAlign: 'center' },
  notice: {
    fontFamily: fonts.medium,
    fontSize: 12,
    color: colors.navy,
    backgroundColor: colors.goldSoft,
    paddingVertical: space(2),
    paddingHorizontal: space(4),
    textAlign: 'center',
  },
  list: { padding: space(4), gap: space(3) },
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space(3),
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: space(3),
    ...shadow,
  },
  thumb: { width: 78, height: 78, borderRadius: radius.sm, backgroundColor: colors.goldSoft },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  cardBody: { flex: 1, gap: 3 },
  cardTitle: { fontFamily: fonts.bold, fontSize: 13.5, color: colors.ink, textAlign: 'right' },
  cardPrice: { fontFamily: fonts.bold, fontSize: 14, color: colors.navy, textAlign: 'right' },
  cardMeta: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.muted, textAlign: 'right' },
  cardStatus: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.danger, textAlign: 'right' },
  heart: { padding: space(1.5), alignSelf: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6), gap: space(3) },
  centerText: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 22, color: colors.muted, textAlign: 'center' },
  primary: {
    backgroundColor: colors.navy,
    borderRadius: radius.md,
    paddingVertical: space(3),
    paddingHorizontal: space(6),
    minHeight: 46,
    justifyContent: 'center',
  },
  primaryText: { fontFamily: fonts.bold, fontSize: 14, color: colors.cream },
  pressed: { opacity: 0.8 },
});
