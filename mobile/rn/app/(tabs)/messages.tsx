import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fetchConversations, imageUrl, isSuperseded, readPrivate, type Conversation } from '../../src/api';
import { useAuth } from '../../src/auth';
import SessionRetry from '../../components/SessionRetry';
import { colors, fonts, radius, shadow, space } from '../../src/theme';

// "2026-12-09 22:41:00" → "اليوم 22:41" / "أمس" / "9 ديسمبر". The server stores UTC-ish local time;
// the app only formats what it was given, it does not invent a timezone.
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
// The server writes timestamps with SQLite's datetime('now'), which is UTC and carries no zone
// marker. Read as local time it showed "أمس" for a message sent a minute ago (and the wrong clock in
// the thread), so it is parsed as UTC and shown in the phone's own time.
function localDate(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(raw);
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)));
}

export function when(raw: string | null): string {
  if (!raw) return '';
  const d = localDate(raw);
  if (!d) return '';
  const now = new Date();
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, now)) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (sameDay(d, new Date(now.getTime() - 86400000))) return 'أمس';
  return `${d.getDate()} ${MONTHS[d.getMonth()] || ''}`;
}

export default function MessagesScreen() {
  const router = useRouter();
  const { ready, user, unverified, stale } = useAuth();
  const [items, setItems] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) {
      setItems([]);
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const data = await readPrivate(fetchConversations);
      setItems(data.conversations || []);
    } catch (e) {
      // The session moved while the list was in flight: those conversations are not this account's.
      if (isSuperseded(e)) return;
      setError('مش قادرين نجيب الرسايل دلوقتي. جرّب تاني.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user]);

  useEffect(() => {
    if (!ready) return;
    setLoading(true);
    void load();
  }, [ready, load]);

  const body = () => {
    if (!ready || loading) {
      return (
        <View style={styles.center}>
          <ActivityIndicator color={colors.navy} />
        </View>
      );
    }
    if (unverified || stale) {
      // Offline is not signed out, and a lost verification is not a lost session: the card offers a retry
      // instead of asking for a new code, and the cached list comes off the screen with it.
      return <SessionRetry testID="messages-unverified" />;
    }
    if (!user) {
      return (
        <View style={styles.center} testID="messages-signed-out">
          <View style={styles.circle}>
            <Ionicons name="chatbubbles-outline" size={30} color={colors.navy} />
          </View>
          <Text style={styles.centerTitle}>سجل دخولك عشان تشوف رسايلك</Text>
          <Pressable
            onPress={() => router.push('/login')}
            accessibilityRole="button"
            style={({ pressed }) => [styles.primaryBtn, pressed ? styles.pressed : null]}
          >
            <Text style={styles.primaryText}>تسجيل الدخول</Text>
          </Pressable>
        </View>
      );
    }
    if (error) {
      return (
        <View style={styles.center} testID="messages-error">
          <View style={styles.circle}>
            <Ionicons name="cloud-offline-outline" size={30} color={colors.navy} />
          </View>
          <Text style={styles.centerTitle}>{error}</Text>
          <Pressable
            onPress={() => { setLoading(true); void load(); }}
            accessibilityRole="button"
            style={({ pressed }) => [styles.primaryBtn, pressed ? styles.pressed : null]}
          >
            <Text style={styles.primaryText}>جرّب تاني</Text>
          </Pressable>
        </View>
      );
    }
    return (
      <FlatList
        testID="messages-list"
        data={items}
        keyExtractor={(c) => String(c.id)}
        contentContainerStyle={items.length ? styles.listBody : styles.listEmptyBody}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.navy} />
        }
        renderItem={({ item }) => {
          return (
            <Pressable
              onPress={() => router.push(`/chat/${item.id}`)}
              accessibilityRole="button"
              accessibilityLabel={`محادثة مع ${item.other_party?.name || 'مستخدم'}`}
              style={({ pressed }) => [styles.row, pressed ? styles.pressed : null]}
            >
              <View style={styles.thumbWrap}>
                {imageUrl(item.image) ? (
                  <Image source={{ uri: imageUrl(item.image) as string }} style={styles.thumb} resizeMode="cover" />
                ) : (
                  <View style={[styles.thumb, styles.thumbFallback]}>
                    <Ionicons name="pricetag-outline" size={18} color={colors.muted} />
                  </View>
                )}
              </View>
              <View style={styles.rowBody}>
                <View style={styles.rowTop}>
                  <Text style={styles.name} numberOfLines={1}>{item.other_party?.name || 'مستخدم'}</Text>
                  <Text style={styles.time}>{when(item.last_message_at)}</Text>
                </View>
                <Text style={styles.listing} numberOfLines={1}>{item.listing_title}</Text>
                <View style={styles.rowBottom}>
                  <Text style={[styles.last, item.unread ? styles.lastUnread : null]} numberOfLines={1}>
                    {item.last_message ? (item.last_is_image ? '📷 صورة' : item.last_message) : 'ابدأ الكلام'}
                  </Text>
                  {item.unread > 0 ? (
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{item.unread}</Text>
                    </View>
                  ) : null}
                </View>
              </View>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <View style={styles.center} testID="messages-empty">
            <View style={styles.circle}>
              <Ionicons name="chatbubbles-outline" size={30} color={colors.navy} />
            </View>
            <Text style={styles.centerTitle}>مفيش رسايل لسه</Text>
            <Text style={styles.centerNote}>لما تكلم بائع على إعلان، المحادثة هتظهر هنا.</Text>
          </View>
        }
      />
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.headerText}>الرسايل</Text>
      </View>
      {body()}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.cream },
  header: { backgroundColor: colors.navy, paddingHorizontal: space(4), paddingVertical: space(4) },
  headerText: { fontFamily: fonts.bold, fontSize: 18, color: colors.cream, textAlign: 'right' },
  listBody: { paddingVertical: space(2) },
  listEmptyBody: { flexGrow: 1 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: space(3), backgroundColor: colors.card,
    marginHorizontal: space(3), marginVertical: space(1), padding: space(3), borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.line, ...shadow,
  },
  thumbWrap: {},
  thumb: { width: 52, height: 52, borderRadius: radius.sm },
  thumbFallback: { backgroundColor: colors.goldSoft, alignItems: 'center', justifyContent: 'center' },
  rowBody: { flex: 1 },
  rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  name: { fontFamily: fonts.bold, fontSize: 13.5, color: colors.navy, textAlign: 'right', flex: 1 },
  time: { fontFamily: fonts.regular, fontSize: 10.5, color: colors.muted },
  listing: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, textAlign: 'right', marginTop: space(0.5) },
  rowBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space(1) },
  last: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, textAlign: 'right', flex: 1 },
  lastUnread: { color: colors.ink, fontFamily: fonts.medium },
  badge: { backgroundColor: colors.gold, borderRadius: radius.pill, minWidth: 20, paddingHorizontal: space(1.5), paddingVertical: 1, alignItems: 'center' },
  badgeText: { fontFamily: fonts.bold, fontSize: 10.5, color: colors.navyDeep },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6), gap: space(3) },
  centerTitle: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink, textAlign: 'center', lineHeight: 24 },
  centerNote: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, textAlign: 'center' },
  circle: { width: 72, height: 72, borderRadius: radius.pill, backgroundColor: colors.goldSoft, alignItems: 'center', justifyContent: 'center' },
  primaryBtn: { backgroundColor: colors.navy, paddingHorizontal: space(6), paddingVertical: space(3), borderRadius: radius.md },
  primaryText: { fontFamily: fonts.bold, fontSize: 13, color: colors.cream },
  pressed: { opacity: 0.75 },
});
