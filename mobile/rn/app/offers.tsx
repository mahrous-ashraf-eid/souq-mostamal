import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { confirmOfferReceipt, fetchMyOffers, isSuperseded, readPrivate, respondToOffer, type ApiError, type Offer } from '../src/api';
import { useAuth } from '../src/auth';
import SessionRetry from '../components/SessionRetry';
import {
  offerActions,
  offerErrorText,
  offerHint,
  offersScreenState,
  statusLabel,
  formatAmount,
  type OfferActionKey,
} from '../src/offers-view';
import { colors, fonts, radius, shadow, space } from '../src/theme';

// «عروضي» — the app's copy of the web page. It is opened from «حسابي», not a tab: the five tabs stay as
// they are, and this screen is one push away from the account that owns it.
export default function OffersScreen() {
  const router = useRouter();
  const { ready, user, unverified, stale } = useAuth();
  const [items, setItems] = useState<Offer[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Which row has an action running, and which button on it. One at a time: see the ref below.
  const [busy, setBusy] = useState<{ id: number; key: OfferActionKey } | null>(null);
  // The ref is the actual guard. State only paints the spinner; a second tap in the same frame reads
  // the ref, which changes the moment the first tap is handled, and does nothing.
  const inFlight = useRef<number | null>(null);
  const [counterFor, setCounterFor] = useState<number | null>(null);
  const [counterText, setCounterText] = useState('');

  const load = useCallback(async () => {
    if (!user) {
      setItems([]);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    setError(null);
    try {
      // readPrivate drops the answer if the session changed while it was in flight: another account's offers
      // must never paint on this screen.
      const data = await readPrivate(fetchMyOffers);
      setItems(data.offers || []);
    } catch (e) {
      // The session moved (a sign-out, or another account signed in): the rows are not this screen's to show.
      if (isSuperseded(e)) return;
      setError('مش قادرين نجيب عروضك دلوقتي. جرّب تاني.');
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

  const run = async (o: Offer, key: OfferActionKey, counterAmount?: number) => {
    if (inFlight.current !== null) return;
    inFlight.current = o.id;
    setBusy({ id: o.id, key });
    setNotice(null);
    try {
      if (key === 'confirm') await confirmOfferReceipt(o.id);
      else await respondToOffer(o.id, key, counterAmount);
      setCounterFor(null);
      setCounterText('');
      // The row's next state comes from the server, never from guessing here: a decline, an accept and a
      // confirm each move the row differently, and the flags are the server's to decide.
      await load();
    } catch (e) {
      setNotice(offerErrorText(e as ApiError));
      await load();
    } finally {
      inFlight.current = null;
      setBusy(null);
    }
  };

  const startCounter = (o: Offer) => {
    setNotice(null);
    setCounterText('');
    setCounterFor(o.id);
  };

  const submitCounter = (o: Offer) => {
    const amount = Number(counterText.replace(/[^\d.]/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) {
      setNotice('اكتب سعر صحيح أكبر من صفر');
      return;
    }
    void run(o, 'counter', amount);
  };

  // One decision, in offers-view.ts: the branch order here is the answer, not a second opinion.
  const state = offersScreenState({
    ready,
    fetching: loading,
    hasUser: !!user,
    unverified,
    stale,
    error,
    count: items.length,
  });

  const body = () => {
    if (state === 'loading') {
      return (
        <View style={styles.center} testID="offers-loading">
          <ActivityIndicator color={colors.navy} />
        </View>
      );
    }
    if (state === 'unverified') return <SessionRetry testID="offers-unverified" />;
    if (state === 'signed-out') {
      return (
        <View style={styles.center} testID="offers-signed-out">
          <View style={styles.circle}>
            <Ionicons name="person-outline" size={30} color={colors.navy} />
          </View>
          <Text style={styles.centerTitle}>سجل دخولك عشان تشوف عروضك</Text>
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
        <View style={styles.center} testID="offers-error">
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
    return (
      <FlatList
        testID="offers-list"
        data={items}
        keyExtractor={(o) => String(o.id)}
        contentContainerStyle={items.length ? styles.listBody : styles.listEmptyBody}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void load();
            }}
            tintColor={colors.navy}
          />
        }
        ListHeaderComponent={
          notice ? (
            <View style={styles.notice} testID="offers-notice">
              <Text style={styles.noticeText}>{notice}</Text>
            </View>
          ) : undefined
        }
        renderItem={({ item }) => {
          const actions = offerActions(item);
          const hint = offerHint(item);
          const rowBusy = busy?.id === item.id;
          const counterOpen = counterFor === item.id;
          return (
            <View style={styles.card} testID={`offer-row-${item.id}`}>
              <View style={styles.cardTop}>
                <Text style={styles.title} numberOfLines={2}>{item.listing_title}</Text>
                <Text style={[styles.status, item.status === 'accepted' ? styles.statusOk : null]}>
                  {statusLabel(item.status)}
                </Text>
              </View>
              <Text style={styles.sub}>سعر الإعلان: {formatAmount(item.listing_price)}</Text>

              <View style={styles.moneyRow}>
                <Text style={styles.money}>{formatAmount(item.amount)}</Text>
                <Text style={styles.moneyLabel}>العرض</Text>
              </View>
              {item.counter_amount ? (
                <Text style={styles.counterLine}>مضاد: {formatAmount(item.counter_amount)}</Text>
              ) : null}
              {item.note ? <Text style={styles.note}>{item.note}</Text> : null}

              <Text style={styles.party} numberOfLines={1}>
                {item.role === 'seller' ? 'من ' : 'لـ '}
                {item.other_party?.name || 'مستخدم'}
              </Text>

              {hint ? <Text style={styles.hint} testID={`offer-hint-${item.id}`}>{hint}</Text> : null}

              {counterOpen ? (
                <View style={styles.counterBox}>
                  <TextInput
                    value={counterText}
                    onChangeText={setCounterText}
                    keyboardType="numeric"
                    placeholder="السعر المضاد (ج.م)"
                    placeholderTextColor={colors.muted}
                    style={styles.input}
                    editable={!rowBusy}
                    accessibilityLabel="السعر المضاد"
                    testID={`offer-counter-input-${item.id}`}
                  />
                  <View style={styles.actions}>
                    <Pressable
                      onPress={() => submitCounter(item)}
                      disabled={rowBusy}
                      accessibilityRole="button"
                      style={({ pressed }) => [styles.btn, styles.btnPrimary, pressed ? styles.pressed : null, rowBusy ? styles.btnDisabled : null]}
                    >
                      <Text style={styles.btnPrimaryText}>ابعت العرض المضاد</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        setCounterFor(null);
                        setCounterText('');
                      }}
                      disabled={rowBusy}
                      accessibilityRole="button"
                      style={({ pressed }) => [styles.btn, styles.btnGhost, pressed ? styles.pressed : null]}
                    >
                      <Text style={styles.btnGhostText}>إلغاء</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}

              {actions.length ? (
                <View style={styles.actions}>
                  {actions.map((a) => (
                    <Pressable
                      key={a.key}
                      // The counter button only opens the price field; the rest go straight to the server.
                      onPress={() => (a.key === 'counter' ? startCounter(item) : void run(item, a.key))}
                      disabled={rowBusy}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: rowBusy, busy: rowBusy && busy?.key === a.key }}
                      testID={`offer-action-${item.id}-${a.key}`}
                      style={({ pressed }) => [
                        styles.btn,
                        a.tone === 'primary' ? styles.btnPrimary : a.tone === 'danger' ? styles.btnDanger : styles.btnGhost,
                        pressed ? styles.pressed : null,
                        rowBusy ? styles.btnDisabled : null,
                      ]}
                    >
                      {rowBusy && busy?.key === a.key ? (
                        // The primary button is filled navy, so its spinner has to be the light one; the
                        // outline buttons are white, and a cream spinner on white is an empty box.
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
              ) : null}
            </View>
          );
        }}
        ListEmptyComponent={
          <View style={styles.center} testID="offers-empty">
            <View style={styles.circle}>
              <Ionicons name="swap-horizontal-outline" size={30} color={colors.navy} />
            </View>
            <Text style={styles.centerTitle}>مفيش عروض لسه</Text>
            <Text style={styles.centerNote}>لما حد يفاصل على إعلانك أو تقدّم عرض، هيظهر هنا.</Text>
          </View>
        }
      />
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="رجوع" hitSlop={12}>
          <Ionicons name="chevron-forward" size={22} color={colors.cream} />
        </Pressable>
        <Text style={styles.headerText}>عروضي</Text>
      </View>
      {body()}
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
  listBody: { padding: space(4), gap: space(3) },
  listEmptyBody: { flexGrow: 1, justifyContent: 'center', padding: space(4) },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6) },
  circle: {
    width: 68,
    height: 68,
    borderRadius: radius.pill,
    backgroundColor: colors.goldSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space(3),
  },
  centerTitle: { fontFamily: fonts.bold, fontSize: 15, color: colors.navy, textAlign: 'center' },
  centerNote: {
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 21,
    color: colors.muted,
    textAlign: 'center',
    marginTop: space(2),
  },
  primaryBtn: {
    marginTop: space(4),
    backgroundColor: colors.navy,
    borderRadius: radius.md,
    paddingVertical: space(3),
    paddingHorizontal: space(6),
    alignItems: 'center',
    minHeight: 48,
    justifyContent: 'center',
  },
  primaryText: { fontFamily: fonts.bold, fontSize: 14, color: colors.cream },
  notice: {
    backgroundColor: colors.goldSoft,
    borderRadius: radius.sm,
    padding: space(3),
    marginBottom: space(2),
  },
  noticeText: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 20, color: colors.navy, textAlign: 'right' },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: space(4),
    ...shadow,
  },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: space(2) },
  title: { flex: 1, fontFamily: fonts.bold, fontSize: 14, color: colors.navy, textAlign: 'right' },
  status: { fontFamily: fonts.medium, fontSize: 11, color: colors.muted, textAlign: 'left' },
  statusOk: { color: '#1E6B45' },
  sub: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, textAlign: 'right', marginTop: space(1) },
  moneyRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'flex-end', gap: space(2), marginTop: space(2) },
  money: { fontFamily: fonts.bold, fontSize: 17, color: colors.ink },
  moneyLabel: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted },
  counterLine: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, textAlign: 'right', marginTop: 2 },
  note: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, textAlign: 'right', marginTop: 2 },
  party: { fontFamily: fonts.medium, fontSize: 12, color: colors.ink, textAlign: 'right', marginTop: space(2) },
  hint: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, textAlign: 'right', marginTop: space(2) },
  counterBox: { marginTop: space(3), borderTopWidth: 1, borderTopColor: colors.line, paddingTop: space(3) },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.sm,
    paddingHorizontal: space(3),
    paddingVertical: space(2),
    fontFamily: fonts.medium,
    fontSize: 14,
    color: colors.ink,
    textAlign: 'right',
    minHeight: 44,
  },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: space(2), marginTop: space(3) },
  btn: {
    minHeight: 40,
    minWidth: 72,
    paddingHorizontal: space(3),
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnDisabled: { opacity: 0.5 },
  btnPrimary: { backgroundColor: colors.navy },
  btnPrimaryText: { fontFamily: fonts.bold, fontSize: 12.5, color: colors.cream },
  btnGhost: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
  btnGhostText: { fontFamily: fonts.bold, fontSize: 12.5, color: colors.navy },
  btnDanger: { borderWidth: 1, borderColor: colors.danger },
  btnDangerText: { fontFamily: fonts.bold, fontSize: 12.5, color: colors.danger },
  pressed: { opacity: 0.75 },
});
