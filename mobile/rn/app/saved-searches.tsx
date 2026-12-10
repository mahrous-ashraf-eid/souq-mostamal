import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { deleteSavedSearch, fetchSavedSearches, isSuperseded, readPrivate } from '../src/api';
import { useAuth } from '../src/auth';
import SessionRetry from '../components/SessionRetry';
import { timeAgoAr } from '../src/notifications-view';
import {
  DELETE_FAILED,
  DELETE_LABEL,
  EMPTY_TEXT,
  LOAD_ERROR,
  NOTE_TEXT,
  RUN_LABEL,
  SEARCHES_TITLE,
  SIGNED_OUT_TEXT_FALLBACK,
  savedAtLabel,
  savedToRoute,
  searchesState,
  withoutSearch,
  type SavedSearch,
} from '../src/saved-searches-view';
import { colors, fonts, radius, shadow, space } from '../src/theme';

// «بحوث محفوظة»: the searches this account saved from «تصفح». «شغّل البحث» opens browse with the saved filters in
// the route, which is the same trip the site makes; deleting takes the row away only after the server agrees.
export default function SavedSearchesScreen() {
  const router = useRouter();
  const { ready, user, unverified, stale } = useAuth();

  const [items, setItems] = useState<SavedSearch[]>([]);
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
      const data = await readPrivate(fetchSavedSearches);
      setItems(data.searches);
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

  const remove = async (s: SavedSearch) => {
    if (inFlight.current !== null) return;
    inFlight.current = s.id;
    setBusy(s.id);
    try {
      await readPrivate(() => deleteSavedSearch(s.id));
      setItems((old) => withoutSearch(old, s.id));
      say(DELETE_LABEL);
    } catch (e) {
      if (!isSuperseded(e)) say(DELETE_FAILED);
    } finally {
      inFlight.current = null;
      setBusy(null);
    }
  };

  const state = searchesState({
    ready,
    fetching: loading,
    hasUser: !!user,
    unverified,
    stale,
    error,
    count: items.length,
  });

  const card = (s: SavedSearch) => (
    <View style={styles.card} testID={`saved-${s.id}`}>
      <Ionicons name="bookmark-outline" size={18} color={colors.navy} />
      <View style={styles.cardBody}>
        <Text style={styles.cardTitle}>{s.label}</Text>
        <Text style={styles.cardTime}>{savedAtLabel(timeAgoAr(s.created_at))}</Text>
      </View>
      <Pressable
        onPress={() => router.push(savedToRoute(s.query) as never)}
        accessibilityRole="button"
        testID={`saved-${s.id}-run`}
        style={({ pressed }) => [styles.runBtn, pressed ? styles.pressed : null]}
      >
        <Text style={styles.runText}>{RUN_LABEL}</Text>
      </Pressable>
      <Pressable
        onPress={() => void remove(s)}
        disabled={busy === s.id}
        accessibilityRole="button"
        accessibilityLabel={DELETE_LABEL}
        accessibilityState={{ disabled: busy === s.id, busy: busy === s.id }}
        testID={`saved-${s.id}-delete`}
        style={({ pressed }) => [styles.deleteBtn, pressed ? styles.pressed : null]}
      >
        {busy === s.id ? <ActivityIndicator size="small" color={colors.danger} /> : <Ionicons name="trash-outline" size={17} color={colors.danger} />}
      </Pressable>
    </View>
  );

  const body = () => {
    if (state === 'loading') return <View style={styles.center}><ActivityIndicator color={colors.navy} /></View>;
    if (state === 'unverified') return <SessionRetry testID="searches-unverified" />;
    if (state === 'signed-out') {
      return (
        <View style={styles.center} testID="searches-signed-out">
          <Text style={styles.centerText}>{SIGNED_OUT_TEXT_FALLBACK}</Text>
          <Pressable onPress={() => router.push('/login')} accessibilityRole="button" testID="searches-login" style={styles.primary}>
            <Text style={styles.primaryText}>تسجيل الدخول</Text>
          </Pressable>
        </View>
      );
    }
    if (state === 'error') {
      return (
        <View style={styles.center} testID="searches-error">
          <Text style={styles.centerText}>{error}</Text>
          <Pressable onPress={() => void load()} accessibilityRole="button" testID="searches-retry" style={styles.primary}>
            <Text style={styles.primaryText}>جرّب تاني</Text>
          </Pressable>
        </View>
      );
    }
    if (state === 'empty') {
      return (
        <View style={styles.center} testID="searches-empty">
          <Ionicons name="bookmark-outline" size={34} color={colors.muted} />
          <Text style={styles.centerText}>{EMPTY_TEXT}</Text>
        </View>
      );
    }
    return (
      <FlatList
        data={items}
        keyExtractor={(s) => String(s.id)}
        renderItem={({ item }) => card(item)}
        ListHeaderComponent={<Text style={styles.note} testID="searches-note">{NOTE_TEXT}</Text>}
        contentContainerStyle={styles.list}
        testID="searches-list"
      />
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="رجوع" testID="searches-back" style={styles.back}>
          <Ionicons name="chevron-back" size={22} color={colors.cream} />
        </Pressable>
        <Text style={styles.headerText}>{SEARCHES_TITLE}</Text>
        <View style={styles.back} />
      </View>
      {notice ? <Text style={styles.notice} testID="searches-notice">{notice}</Text> : null}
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
  note: { fontFamily: fonts.regular, fontSize: 11.5, lineHeight: 19, color: colors.muted, textAlign: 'right', marginBottom: space(1) },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2),
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: space(3),
    ...shadow,
  },
  cardBody: { flex: 1, gap: 2 },
  cardTitle: { fontFamily: fonts.bold, fontSize: 13.5, color: colors.ink, textAlign: 'right' },
  cardTime: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, textAlign: 'right' },
  runBtn: {
    borderWidth: 1,
    borderColor: colors.navy,
    borderRadius: radius.sm,
    paddingVertical: space(1.5),
    paddingHorizontal: space(2.5),
  },
  runText: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.navy },
  deleteBtn: { padding: space(1.5) },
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
