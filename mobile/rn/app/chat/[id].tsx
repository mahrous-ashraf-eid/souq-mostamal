import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  confirmOfferReceipt,
  fetchConversation,
  isSuperseded,
  markConversationRead,
  readPrivate,
  respondToOffer,
  sendMessage,
  type ApiError,
  type ConversationView,
  type Message,
  type ThreadOffer,
} from '../../src/api';
import { useAuth } from '../../src/auth';
import SessionRetry from '../../components/SessionRetry';
import {
  formatAmount,
  offerActions,
  offerErrorText,
  offerHint,
  offerProposer,
  statusLabel,
  threadOfferRow,
  type OfferActionKey,
} from '../../src/offers-view';
import { colors, fonts, radius, space } from '../../src/theme';

// The server's timestamps are UTC without a zone marker (datetime('now')); show the phone's clock.
function clockOf(raw: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(raw || '');
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])));
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// One thread. Reading is allowed only to the two people in it — that rule lives on the server and
// this screen simply shows the 404 it gets back instead of pretending the thread is empty.
export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { ready, user, stale } = useAuth();

  const [conv, setConv] = useState<ConversationView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  // a triple tap on «ابعت» must not send three messages
  const inFlight = useRef(false);

  // One offer action at a time, the same rule as the offers screen: the ref is the guard (it changes the moment a
  // tap is handled), and the state only paints the spinner.
  const offerInFlight = useRef<number | null>(null);
  const [offerBusy, setOfferBusy] = useState<{ id: number; key: OfferActionKey } | null>(null);
  const [offerNotice, setOfferNotice] = useState<string | null>(null);
  const [counterFor, setCounterFor] = useState<number | null>(null);
  const [counterText, setCounterText] = useState('');

  const runOffer = async (o: ThreadOffer, key: OfferActionKey, counterAmount?: number) => {
    if (offerInFlight.current !== null) return;
    offerInFlight.current = o.id;
    setOfferBusy({ id: o.id, key });
    setOfferNotice(null);
    try {
      if (key === 'confirm') await confirmOfferReceipt(o.id);
      else await respondToOffer(o.id, key, counterAmount);
      setCounterFor(null);
      setCounterText('');
      // The row's next state comes from the server, never from guessing here.
      await load();
    } catch (e) {
      setOfferNotice(offerErrorText(e as ApiError));
      await load();
    } finally {
      offerInFlight.current = null;
      setOfferBusy(null);
    }
  };

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await readPrivate(() => fetchConversation(id as string));
      setConv(data);
      const last = data.messages.length ? data.messages[data.messages.length - 1].id : undefined;
      void markConversationRead(id as string, last).catch(() => undefined);
    } catch (e) {
      // The session moved while the thread was in flight: it is not painted for whoever is signed in now.
      if (isSuperseded(e)) return;
      const code = (e as { code?: number }).code;
      setError(code === 404 ? 'المحادثة دي مش موجودة أو مش بتاعتك.' : 'مش قادرين نجيب المحادثة دلوقتي. جرّب تاني.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    if (!ready) return;
    void load();
  }, [ready, load]);

  const send = async () => {
    const body = text.trim();
    if (!body || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setSendError(null);
    try {
      await sendMessage(id as string, body);
      setText('');
      await load();
    } catch {
      setSendError('الرسالة مابعتتش. جرّب تاني.');
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const myId = user?.id;
  const messages = conv?.messages || [];
  // The endpoint sends the newest first; the thread reads oldest first, like the messages above it. The cards sit
  // at the end of the thread rather than on a message: the server keeps no link between an offer and a message
  // (docs/gaps.md #13), so there is nothing honest to attach them to.
  const threadOffers = [...(conv?.offers || [])].sort((a, b) => a.id - b.id);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/messages'))}
          accessibilityRole="button"
          accessibilityLabel="رجوع"
          style={({ pressed }) => [styles.back, pressed ? styles.pressed : null]}
        >
          <Ionicons name="chevron-forward" size={20} color={colors.cream} />
        </Pressable>
        <View style={styles.headerTextWrap}>
          <Text style={styles.headerText} numberOfLines={1}>{conv?.other_party?.name || 'محادثة'}</Text>
          {conv?.listing ? <Text style={styles.headerSub} numberOfLines={1}>{conv.listing.title}</Text> : null}
        </View>
      </View>

      {stale ? (
        // The thread is private: while the app cannot confirm the session it is not shown, and the message box
        // goes with it.
        <SessionRetry testID="chat-unverified" />
      ) : loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.navy} />
        </View>
      ) : error ? (
        <View style={styles.center} testID="chat-error">
          <View style={styles.circle}>
            <Ionicons name="lock-closed-outline" size={28} color={colors.navy} />
          </View>
          <Text style={styles.centerTitle}>{error}</Text>
          <Pressable
            onPress={() => router.replace('/messages')}
            accessibilityRole="button"
            style={({ pressed }) => [styles.primaryBtn, pressed ? styles.pressed : null]}
          >
            <Text style={styles.primaryText}>رجوع للرسايل</Text>
          </Pressable>
        </View>
      ) : (
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <FlatList
            testID="chat-messages"
            data={messages}
            keyExtractor={(m: Message) => String(m.id)}
            contentContainerStyle={styles.listBody}
            renderItem={({ item }) => {
              const mine = item.sender_id === myId;
              const isImage = item.body.startsWith('/chat-media/');
              return (
                <View style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}>
                  <Text style={[styles.bubbleText, mine ? styles.bubbleTextMine : null]}>
                    {isImage ? '📷 صورة' : item.body}
                  </Text>
                  <Text style={[styles.bubbleTime, mine ? styles.bubbleTimeMine : null]}>
                    {clockOf(item.created_at)}
                  </Text>
                </View>
              );
            }}
            ListEmptyComponent={
              <View style={styles.center} testID="chat-empty">
                <Text style={styles.centerTitle}>مفيش رسايل في المحادثة دي لسه.</Text>
                <Text style={styles.centerNote}>اكتب أول رسالة تحت.</Text>
              </View>
            }
            ListFooterComponent={
              <View style={styles.offersWrap}>
                {offerNotice ? (
                  <View style={styles.offerNoticeBox} testID="chat-offer-notice">
                    <Text style={styles.offerNoticeText}>{offerNotice}</Text>
                  </View>
                ) : null}
                {threadOffers.map((o) => {
                  const row = threadOfferRow(o, myId || 0);
                  const actions = offerActions(row);
                  const hint = offerHint(row);
                  const proposer = offerProposer(o, myId || 0, conv?.other_party?.name || null);
                  const rowBusy = offerBusy?.id === o.id;
                  const counterOpen = counterFor === o.id;
                  return (
                    <View key={`o${o.id}`} style={styles.offerCard} testID={`chat-offer-${o.id}`}>
                      <View style={styles.offerTop}>
                        <View style={styles.offerTitleRow}>
                          <Ionicons
                            name={o.status === 'counter_pending' ? 'swap-horizontal' : 'hand-left-outline'}
                            size={14}
                            color={colors.navy}
                          />
                          <Text style={styles.offerTitle}>
                            {o.status === 'counter_pending' ? 'عرض مضاد' : 'عرض سعر'}
                          </Text>
                        </View>
                        <Text style={[styles.offerStatus, o.status === 'accepted' ? styles.offerStatusOk : null]}>
                          {statusLabel(o.status)}
                        </Text>
                      </View>
                      <Text style={styles.offerAmount}>{formatAmount(o.amount)}</Text>
                      {proposer ? <Text style={styles.offerParty}>من {proposer}</Text> : null}
                      {hint ? <Text style={styles.offerHint}>{hint}</Text> : null}
                      {counterOpen ? (
                        <View style={styles.counterBox}>
                          <TextInput
                            value={counterText}
                            onChangeText={setCounterText}
                            keyboardType="numeric"
                            placeholder="السعر المضاد (ج.م)"
                            placeholderTextColor={colors.muted}
                            style={styles.counterInput}
                            editable={!rowBusy}
                            accessibilityLabel="السعر المضاد"
                            testID={`chat-counter-input-${o.id}`}
                          />
                          <View style={styles.offerActions}>
                            <Pressable
                              onPress={() => {
                                const amount = Number(counterText.replace(/[^\d.]/g, ''));
                                if (!Number.isFinite(amount) || amount <= 0) {
                                  setOfferNotice('اكتب سعر صحيح أكبر من صفر');
                                  return;
                                }
                                void runOffer(o, 'counter', amount);
                              }}
                              disabled={rowBusy}
                              accessibilityRole="button"
                              style={({ pressed }) => [styles.offerBtn, styles.offerBtnPrimary, pressed ? styles.pressed : null, rowBusy ? styles.offerBtnDisabled : null]}
                            >
                              <Text style={styles.offerBtnPrimaryText}>ابعت العرض المضاد</Text>
                            </Pressable>
                            <Pressable
                              onPress={() => {
                                setCounterFor(null);
                                setCounterText('');
                              }}
                              disabled={rowBusy}
                              accessibilityRole="button"
                              style={({ pressed }) => [styles.offerBtn, styles.offerBtnGhost, pressed ? styles.pressed : null]}
                            >
                              <Text style={styles.offerBtnGhostText}>إلغاء</Text>
                            </Pressable>
                          </View>
                        </View>
                      ) : actions.length ? (
                        <View style={styles.offerActions}>
                          {actions.map((a) => (
                            <Pressable
                              key={a.key}
                              onPress={() => (a.key === 'counter' ? setCounterFor(o.id) : void runOffer(o, a.key))}
                              disabled={rowBusy}
                              accessibilityRole="button"
                              accessibilityState={{ disabled: rowBusy, busy: rowBusy && offerBusy?.key === a.key }}
                              testID={`chat-offer-${o.id}-${a.key}`}
                              style={({ pressed }) => [
                                styles.offerBtn,
                                a.tone === 'primary' ? styles.offerBtnPrimary : a.tone === 'danger' ? styles.offerBtnDanger : styles.offerBtnGhost,
                                pressed ? styles.pressed : null,
                                rowBusy ? styles.offerBtnDisabled : null,
                              ]}
                            >
                              {rowBusy && offerBusy?.key === a.key ? (
                                <ActivityIndicator color={a.tone === 'primary' ? colors.cream : colors.navy} />
                              ) : (
                                <Text
                                  style={
                                    a.tone === 'primary' ? styles.offerBtnPrimaryText : a.tone === 'danger' ? styles.offerBtnDangerText : styles.offerBtnGhostText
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
                })}
              </View>
            }
          />

          {conv?.blocked ? (
            <View style={styles.blocked} testID="chat-blocked">
              <Text style={styles.blockedText}>المحادثة دي مقفولة لأن أحد الطرفين حظر التاني.</Text>
            </View>
          ) : (
            <View style={styles.composer}>
              {sendError ? <Text style={styles.sendError}>{sendError}</Text> : null}
              <View style={styles.composerRow}>
                <TextInput
                  value={text}
                  onChangeText={setText}
                  placeholder="اكتب رسالة…"
                  placeholderTextColor={colors.muted}
                  style={styles.input}
                  multiline
                  maxLength={2000}
                  testID="chat-input"
                />
                <Pressable
                  onPress={() => void send()}
                  disabled={sending || !text.trim()}
                  accessibilityRole="button"
                  accessibilityLabel="ابعت"
                  style={({ pressed }) => [styles.sendBtn, pressed || sending || !text.trim() ? styles.pressed : null]}
                >
                  {sending ? <ActivityIndicator color={colors.cream} /> : <Ionicons name="send" size={18} color={colors.cream} />}
                </Pressable>
              </View>
            </View>
          )}
        </KeyboardAvoidingView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.cream },
  flex: { flex: 1 },
  header: { backgroundColor: colors.navy, paddingHorizontal: space(3), paddingVertical: space(3), flexDirection: 'row', alignItems: 'center', gap: space(2) },
  back: { width: 36, height: 36, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  headerTextWrap: { flex: 1 },
  headerText: { fontFamily: fonts.bold, fontSize: 15, color: colors.cream, textAlign: 'right' },
  headerSub: { fontFamily: fonts.regular, fontSize: 11, color: colors.goldSoft, textAlign: 'right', marginTop: 2 },
  listBody: { padding: space(3), gap: space(2), flexGrow: 1 },
  bubble: { maxWidth: '80%', paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.md },
  bubbleMine: { alignSelf: 'flex-end', backgroundColor: colors.navy },
  bubbleTheirs: { alignSelf: 'flex-start', backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line },
  bubbleText: { fontFamily: fonts.regular, fontSize: 13, color: colors.ink, lineHeight: 22, textAlign: 'right' },
  bubbleTextMine: { color: colors.cream },
  bubbleTime: { fontFamily: fonts.regular, fontSize: 9.5, color: colors.muted, marginTop: 2, textAlign: 'right' },
  bubbleTimeMine: { color: colors.goldSoft },
  composer: { borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.card, padding: space(2.5) },
  composerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: space(2) },
  input: {
    flex: 1, minHeight: 42, maxHeight: 120, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line,
    paddingHorizontal: space(3), paddingVertical: space(2), fontFamily: fonts.regular, fontSize: 13, color: colors.ink,
    textAlign: 'right', backgroundColor: colors.cream,
  },
  sendBtn: { width: 42, height: 42, borderRadius: radius.pill, backgroundColor: colors.navy, alignItems: 'center', justifyContent: 'center' },
  sendError: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.danger, textAlign: 'right', marginBottom: space(1.5) },
  offersWrap: { gap: space(2), marginTop: space(2) },
  offerCard: { backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, padding: space(3) },
  offerTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  offerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: space(1.5) },
  offerTitle: { fontFamily: fonts.bold, fontSize: 12.5, color: colors.navy, textAlign: 'right' },
  offerStatus: { fontFamily: fonts.medium, fontSize: 11, color: colors.muted },
  offerStatusOk: { color: '#1E6B45' },
  offerAmount: { fontFamily: fonts.bold, fontSize: 17, color: colors.ink, textAlign: 'right', marginTop: space(1) },
  offerParty: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.muted, textAlign: 'right', marginTop: 2 },
  offerHint: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, textAlign: 'right', marginTop: space(1.5) },
  offerNoticeBox: { backgroundColor: colors.goldSoft, borderRadius: radius.sm, padding: space(2.5) },
  offerNoticeText: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.navy, textAlign: 'right' },
  offerActions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: space(2), marginTop: space(2) },
  offerBtn: { minHeight: 36, minWidth: 68, paddingHorizontal: space(3), borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  offerBtnDisabled: { opacity: 0.5 },
  offerBtnPrimary: { backgroundColor: colors.navy },
  offerBtnPrimaryText: { fontFamily: fonts.bold, fontSize: 12, color: colors.cream },
  offerBtnGhost: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
  offerBtnGhostText: { fontFamily: fonts.bold, fontSize: 12, color: colors.navy },
  offerBtnDanger: { borderWidth: 1, borderColor: colors.danger },
  offerBtnDangerText: { fontFamily: fonts.bold, fontSize: 12, color: colors.danger },
  counterBox: { marginTop: space(2) },
  counterInput: {
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, paddingHorizontal: space(3), paddingVertical: space(2),
    fontFamily: fonts.medium, fontSize: 13, color: colors.ink, textAlign: 'right', minHeight: 40,
  },
  blocked: { padding: space(4), backgroundColor: colors.goldSoft, borderTopWidth: 1, borderTopColor: colors.line },
  blockedText: { fontFamily: fonts.medium, fontSize: 12.5, color: colors.navy, textAlign: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6), gap: space(3) },
  centerTitle: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink, textAlign: 'center', lineHeight: 24 },
  centerNote: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, textAlign: 'center' },
  circle: { width: 64, height: 64, borderRadius: radius.pill, backgroundColor: colors.goldSoft, alignItems: 'center', justifyContent: 'center' },
  primaryBtn: { backgroundColor: colors.navy, paddingHorizontal: space(6), paddingVertical: space(3), borderRadius: radius.md },
  primaryText: { fontFamily: fonts.bold, fontSize: 13, color: colors.cream },
  pressed: { opacity: 0.7 },
});
