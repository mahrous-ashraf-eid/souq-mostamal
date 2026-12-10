import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  deleteListing,
  duplicateListing,
  featureListing,
  fetchMyListings,
  formatPrice,
  isSuperseded,
  markListingSold,
  readPrivate,
  repostListing,
  type ApiError,
  type Listing,
} from '../src/api';
import { useAuth } from '../src/auth';
import SessionRetry from '../components/SessionRetry';
import {
  ACTION_DONE,
  DELETED_TEXT,
  expectedCycle,
  groupMyListings,
  listingActionError,
  listingActions,
  listingStatusLabel,
  myListingsState,
  type MyListingAction,
} from '../src/my-listings-view';
import { colors, fonts, radius, shadow, space } from '../src/theme';

// «إعلاناتي»: every ad this account owns, and the six moves the site gives it. The screen decides nothing -
// my-listings-view.ts answers which actions a row has and what the server's answer means, and the screen paints it.
export default function MyListingsScreen() {
  const router = useRouter();
  const { ready, user, unverified, stale } = useAuth();

  const [items, setItems] = useState<Listing[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ id: number; key: MyListingAction } | null>(null);
  const [confirmFor, setConfirmFor] = useState<Listing | null>(null);
  // The ref is the guard: it changes the moment a tap is handled, so a second tap in the same frame does nothing.
  const inFlight = useRef<number | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const say = (text: string) => {
    setNotice(text);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 4000);
  };

  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);

  const load = useCallback(async () => {
    if (!user) {
      setItems([]);
      setLoading(false);
      return;
    }
    setError(null);
    try {
      // A read that lands after the session moved is dropped instead of painted on another account's screen.
      const data = await readPrivate(fetchMyListings);
      setItems(data.listings || []);
    } catch (e) {
      if (isSuperseded(e)) return;
      setError('مش قادرين نجيب إعلاناتك دلوقتي. جرّب تاني.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!ready) return;
    setLoading(true);
    void load();
  }, [ready, load]);

  const run = async (l: Listing, key: MyListingAction) => {
    if (inFlight.current !== null) return;
    inFlight.current = l.id;
    setBusy({ id: l.id, key });
    setNotice(null);
    try {
      if (key === 'sold') {
        const r = await markListingSold(l.id, expectedCycle(l));
        say(r?.already ? 'الإعلان ده متسجل «اتباع» بالفعل' : ACTION_DONE.sold);
      } else if (key === 'repost') {
        await repostListing(l.id, expectedCycle(l));
        say(ACTION_DONE.repost);
      } else if (key === 'feature') {
        await featureListing(l.id);
        say(ACTION_DONE.feature);
      } else if (key === 'duplicate') {
        const copy = await duplicateListing(l.id);
        say(ACTION_DONE.duplicate);
        router.push({ pathname: '/sell', params: { edit: String(copy.id) } });
        return;
      } else if (key === 'delete') {
        await deleteListing(l.id);
        say(DELETED_TEXT);
      }
      await load();
    } catch (e) {
      const err = e as ApiError & { already?: boolean };
      say(listingActionError(err));
      // A deleted or stale row is not going to fix itself: reload so the list matches the server.
      if (err?.status === 404 || err?.status === 409 || err?.already) await load();
    } finally {
      inFlight.current = null;
      setBusy(null);
    }
  };

  const onAction = (l: Listing, key: MyListingAction) => {
    if (key === 'edit') {
      router.push({ pathname: '/sell', params: { edit: String(l.id) } });
      return;
    }
    // Deleting is the one move that cannot be undone: it asks first, and the question names the ad.
    if (key === 'delete') {
      setConfirmFor(l);
      return;
    }
    void run(l, key);
  };

  const state = myListingsState({
    ready,
    fetching: loading,
    hasUser: !!user,
    unverified,
    stale,
    error,
    count: items.length,
  });
  const groups = groupMyListings(items);

  const body = () => {
    if (state === 'loading') {
      return (
        <View style={styles.center} testID="mylistings-loading">
          <ActivityIndicator color={colors.navy} />
        </View>
      );
    }
    if (state === 'unverified') return <SessionRetry testID="mylistings-unverified" />;
    if (state === 'signed-out') {
      return (
        <View style={styles.center} testID="mylistings-signed-out">
          <View style={styles.circle}>
            <Ionicons name="pricetags-outline" size={30} color={colors.navy} />
          </View>
          <Text style={styles.centerTitle}>سجل دخولك عشان تشوف إعلاناتك</Text>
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
    if (state === 'error') {
      return (
        <View style={styles.center} testID="mylistings-error">
          <View style={styles.circle}>
            <Ionicons name="cloud-offline-outline" size={30} color={colors.navy} />
          </View>
          <Text style={styles.centerTitle}>{error}</Text>
          <Pressable
            onPress={() => {
              setLoading(true);
              void load();
            }}
            accessibilityRole="button"
            style={({ pressed }) => [styles.primaryBtn, pressed ? styles.pressed : null]}
          >
            <Text style={styles.primaryText}>جرّب تاني</Text>
          </Pressable>
        </View>
      );
    }
    if (state === 'empty') {
      return (
        <View style={styles.center} testID="mylistings-empty">
          <View style={styles.circle}>
            <Ionicons name="pricetag-outline" size={30} color={colors.navy} />
          </View>
          <Text style={styles.centerTitle}>لسه منشرتش إعلانات — دوس «إعلان جديد» وابدأ في ٣ خطوات</Text>
          <Pressable
            onPress={() => router.push('/sell')}
            accessibilityRole="button"
            style={({ pressed }) => [styles.primaryBtn, pressed ? styles.pressed : null]}
          >
            <Text style={styles.primaryText}>إعلان جديد</Text>
          </Pressable>
        </View>
      );
    }
    return (
      <ScrollView contentContainerStyle={styles.listBody} testID="mylistings-list">
        {notice ? (
          <View style={styles.notice} testID="mylistings-notice">
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}
        {groups.map((g) => (
          <View key={g.key} style={styles.group} testID={`mylistings-group-${g.key}`}>
            <Text style={styles.groupTitle}>{g.title} ({g.rows.length})</Text>
            {g.rows.map((l) => {
              const actions = listingActions(l);
              const rowBusy = busy?.id === l.id;
              return (
                <View key={l.id} style={styles.card} testID={`mylisting-${l.id}`}>
                  <Pressable onPress={() => router.push(`/listing/${l.id}`)} accessibilityRole="button">
                    <View style={styles.cardTop}>
                      <Text style={styles.title} numberOfLines={2}>{l.title}</Text>
                      <View style={styles.pill}>
                        <Text style={styles.pillText}>{listingStatusLabel(l.status)}</Text>
                      </View>
                    </View>
                  </Pressable>
                  <View style={styles.metaRow}>
                    <Text style={styles.price}>{formatPrice(l)}</Text>
                    <View style={styles.metaItem}>
                      <Ionicons name="eye-outline" size={13} color={colors.muted} />
                      <Text style={styles.metaText}>{l.views}</Text>
                    </View>
                    {l.featured ? (
                      <View style={styles.metaItem}>
                        <Ionicons name="star" size={13} color={colors.gold} />
                        <Text style={styles.metaText}>مميز</Text>
                      </View>
                    ) : null}
                  </View>
                  <View style={styles.actions}>
                    {actions.map((a) => (
                      <Pressable
                        key={a.key}
                        onPress={() => onAction(l, a.key)}
                        disabled={rowBusy}
                        accessibilityRole="button"
                        accessibilityState={{ disabled: rowBusy, busy: rowBusy && busy?.key === a.key }}
                        testID={`mylisting-${l.id}-${a.key}`}
                        style={({ pressed }) => [
                          styles.btn,
                          a.tone === 'primary' ? styles.btnPrimary : a.tone === 'danger' ? styles.btnDanger : styles.btnGhost,
                          pressed ? styles.pressed : null,
                          rowBusy ? styles.btnDisabled : null,
                        ]}
                      >
                        {rowBusy && busy?.key === a.key ? (
                          <ActivityIndicator color={a.tone === 'primary' ? colors.cream : colors.navy} />
                        ) : (
                          <Text
                            style={
                              a.tone === 'primary' ? styles.btnPrimaryText : a.tone === 'danger' ? styles.btnDangerText : styles.btnGhostText
                            }
                          >
                            {a.label}
                          </Text>
                        )}
                      </Pressable>
                    ))}
                  </View>
                </View>
              );
            })}
          </View>
        ))}
      </ScrollView>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace('/account'))} accessibilityRole="button" accessibilityLabel="رجوع" hitSlop={12}>
          <Ionicons name="chevron-forward" size={22} color={colors.cream} />
        </Pressable>
        <Text style={styles.headerText}>إعلاناتي</Text>
        <Pressable
          onPress={() => router.push('/sell')}
          accessibilityRole="button"
          accessibilityLabel="إعلان جديد"
          hitSlop={12}
          testID="mylistings-new"
        >
          <Ionicons name="add" size={24} color={colors.cream} />
        </Pressable>
      </View>
      {body()}

      <Modal visible={!!confirmFor} transparent animationType="fade" onRequestClose={() => setConfirmFor(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard} testID="mylistings-confirm">
            <Text style={styles.modalTitle}>متأكد إنك عايز تمسح الإعلان ده نهائياً؟</Text>
            <Text style={styles.modalBody} numberOfLines={2}>{confirmFor?.title}</Text>
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => {
                  const target = confirmFor;
                  setConfirmFor(null);
                  if (target) void run(target, 'delete');
                }}
                accessibilityRole="button"
                testID="mylistings-confirm-delete"
                style={({ pressed }) => [styles.btn, styles.btnDangerSolid, pressed ? styles.pressed : null]}
              >
                <Text style={styles.btnDangerSolidText}>امسح</Text>
              </Pressable>
              <Pressable
                onPress={() => setConfirmFor(null)}
                accessibilityRole="button"
                testID="mylistings-confirm-cancel"
                style={({ pressed }) => [styles.btn, styles.btnGhost, pressed ? styles.pressed : null]}
              >
                <Text style={styles.btnGhostText}>إلغاء</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.cream },
  header: {
    backgroundColor: colors.navy,
    paddingHorizontal: space(4),
    paddingVertical: space(4),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerText: { fontFamily: fonts.bold, fontSize: 18, color: colors.cream },
  listBody: { padding: space(4), gap: space(3), paddingBottom: space(10) },
  group: { gap: space(2) },
  groupTitle: { fontFamily: fonts.bold, fontSize: 13, color: colors.navy, textAlign: 'right', marginTop: space(2) },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: space(4), ...shadow },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: space(2) },
  title: { flex: 1, fontFamily: fonts.bold, fontSize: 14, color: colors.navy, textAlign: 'right' },
  pill: { backgroundColor: colors.goldSoft, borderRadius: radius.pill, paddingHorizontal: space(2), paddingVertical: 2 },
  pillText: { fontFamily: fonts.medium, fontSize: 10.5, color: colors.navy },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: space(3), marginTop: space(2) },
  price: { fontFamily: fonts.bold, fontSize: 14, color: colors.ink },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  metaText: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: space(2), marginTop: space(3) },
  btn: { minHeight: 38, minWidth: 64, paddingHorizontal: space(3), borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  btnDisabled: { opacity: 0.5 },
  btnPrimary: { backgroundColor: colors.navy },
  btnPrimaryText: { fontFamily: fonts.bold, fontSize: 12, color: colors.cream },
  btnGhost: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
  btnGhostText: { fontFamily: fonts.bold, fontSize: 12, color: colors.navy },
  btnDanger: { borderWidth: 1, borderColor: colors.danger },
  btnDangerText: { fontFamily: fonts.bold, fontSize: 12, color: colors.danger },
  btnDangerSolid: { backgroundColor: colors.danger },
  btnDangerSolidText: { fontFamily: fonts.bold, fontSize: 12.5, color: colors.cream },
  notice: { backgroundColor: colors.goldSoft, borderRadius: radius.sm, padding: space(3) },
  noticeText: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 20, color: colors.navy, textAlign: 'right' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6), gap: space(2) },
  circle: {
    width: 68,
    height: 68,
    borderRadius: radius.pill,
    backgroundColor: colors.goldSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space(2),
  },
  centerTitle: { fontFamily: fonts.bold, fontSize: 14.5, color: colors.navy, textAlign: 'center', lineHeight: 24 },
  primaryBtn: {
    marginTop: space(3),
    backgroundColor: colors.navy,
    borderRadius: radius.md,
    paddingVertical: space(3),
    paddingHorizontal: space(6),
    alignItems: 'center',
    minHeight: 48,
    justifyContent: 'center',
  },
  primaryText: { fontFamily: fonts.bold, fontSize: 14, color: colors.cream },
  pressed: { opacity: 0.75 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(16,32,56,0.55)', alignItems: 'center', justifyContent: 'center', padding: space(6) },
  modalCard: { backgroundColor: colors.card, borderRadius: radius.lg, padding: space(5), width: '100%', maxWidth: 360, gap: space(2) },
  modalTitle: { fontFamily: fonts.bold, fontSize: 14.5, color: colors.navy, textAlign: 'right', lineHeight: 24 },
  modalBody: { fontFamily: fonts.regular, fontSize: 12.5, color: colors.muted, textAlign: 'right' },
  modalActions: { flexDirection: 'row', gap: space(2), marginTop: space(3) },
});
