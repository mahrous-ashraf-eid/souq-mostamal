import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  deleteWanted,
  fetchMeta,
  fetchMyListings,
  fetchMyWanted,
  fetchWanted,
  formatPrice,
  imageUrl,
  isSuperseded,
  offerOnWanted,
  postWanted,
  readPrivate,
  toggleWantedClosed,
  type Listing,
  type WantedPost,
} from '../src/api';
import { useAuth } from '../src/auth';
import { timeAgoAr } from '../src/notifications-view';
import {
  BUDGET_ANY,
  CLOSED_LABEL,
  DELETE_ASK,
  DELETE_FAILED,
  DELETE_YES,
  EMPTY_TEXT,
  F_BUDGET,
  F_BUDGET_PH,
  F_CANCEL,
  F_CAT,
  F_CAT_PH,
  F_DESC,
  F_DESC_PH,
  F_GOV,
  F_GOV_ANY,
  F_SUBMIT,
  F_TITLE,
  F_TITLE_PH,
  FORM_TITLE,
  INTRO_TEXT,
  LOAD_ERROR,
  OFFER_CTA,
  OFFER_NONE,
  OFFER_SEND,
  OFFER_SENT,
  OFFER_TITLE,
  OPEN_LABEL,
  OWN_POST,
  POSTED,
  POST_CHECK,
  POST_CTA,
  SIGNED_OUT_TEXT,
  WANTED_SUBTITLE,
  WANTED_TITLE,
  budgetText,
  budgetValue,
  canOffer,
  cleanBudget,
  closeLabel,
  offerError,
  postError,
  postReady,
  postsCount,
  statusWord,
  wantedState,
} from '../src/wanted-view';
import { colors, fonts, radius, shadow, space } from '../src/theme';

// «اطلبها»: the reverse marketplace. Same two actions as the site - post what you need, or answer someone else's post
// with one of your own active ads.
export default function WantedScreen() {
  const router = useRouter();
  const { ready, user, unverified, stale } = useAuth();

  const [posts, setPosts] = useState<WantedPost[]>([]);
  const [fetching, setFetching] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'bad' } | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const [meta, setMeta] = useState<{ categories: { id: number; name_ar: string; icon?: string | null }[]; governorates: string[] }>({ categories: [], governorates: [] });

  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [categoryId, setCategoryId] = useState<string>('');
  const [budget, setBudget] = useState('');
  const [gov, setGov] = useState('');
  const [desc, setDesc] = useState('');

  const [offerFor, setOfferFor] = useState<WantedPost | null>(null);
  const [myListings, setMyListings] = useState<Listing[] | null>(null);

  const say = (text: string, tone: 'ok' | 'bad' = 'ok') => setNotice({ text, tone });

  // The public board carries open posts only, so a post the owner closes would vanish and «افتحه تاني» would
  // never be reachable. My own closed posts are read back from /api/my/wanted and kept at the top, and only the
  // open ones are counted in the line under the intro.
  const load = useCallback(async () => {
    setFetching(true);
    setError(null);
    try {
      const board = await readPrivate(() => fetchWanted());
      const open = board.posts || [];
      let mineClosed: WantedPost[] = [];
      if (user) {
        try {
          const mine = await readPrivate(() => fetchMyWanted());
          mineClosed = (mine.posts || []).filter((p) => p.status !== 'open' && !open.some((o) => o.id === p.id));
        } catch {
          mineClosed = [];
        }
      }
      setPosts([...mineClosed, ...open]);
    } catch (e) {
      if (isSuperseded(e)) return;
      setError(LOAD_ERROR);
    } finally {
      setFetching(false);
    }
  }, [user]);

  useEffect(() => {
    if (ready && !unverified && !stale) void load();
  }, [ready, unverified, stale, load]);

  useEffect(() => {
    fetchMeta()
      .then((m) => setMeta({
        categories: (m.categories || []).map((c) => ({ id: c.id, name_ar: (c as { name_ar?: string; name?: string }).name_ar || (c as { name?: string }).name || '', icon: (c as { icon?: string }).icon })),
        governorates: m.governorates || [],
      }))
      .catch(() => setMeta({ categories: [], governorates: [] }));
  }, []);

  const submit = async () => {
    if (inFlight.current || !postReady({ title, categoryId })) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await readPrivate(() => postWanted({
        title: title.trim(),
        category_id: Number(categoryId),
        max_budget: budgetValue(budget),
        governorate: gov || '',
        description: desc.trim(),
      }));
      setFormOpen(false);
      setTitle(''); setCategoryId(''); setBudget(''); setGov(''); setDesc('');
      say(POSTED, 'ok');
      await load();
    } catch (e) {
      if (!isSuperseded(e)) say(postError((e as { status?: number }).status || 0), 'bad');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const openOffer = async (post: WantedPost) => {
    if (!user) { say(SIGNED_OUT_TEXT, 'bad'); router.push('/login'); return; }
    if (user.id === post.user_id) { say(OWN_POST, 'bad'); return; }
    setOfferFor(post);
    setMyListings(null);
    try {
      const d = await readPrivate(fetchMyListings);
      setMyListings((d.listings || []).filter((l) => l.status === 'active'));
    } catch {
      setMyListings([]);
    }
  };

  const sendOffer = async (listingId: number) => {
    if (!offerFor || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await readPrivate(() => offerOnWanted(offerFor.id, listingId));
      setOfferFor(null);
      say(OFFER_SENT, 'ok');
    } catch (e) {
      if (!isSuperseded(e)) say(offerError((e as { status?: number }).status || 0), 'bad');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const closePost = async (post: WantedPost) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await readPrivate(() => toggleWantedClosed(post.id));
      await load();
    } catch (e) {
      if (!isSuperseded(e)) say(closeLabel(post.status) === closeLabel('open') ? DELETE_FAILED : DELETE_FAILED, 'bad');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const removePost = async (post: WantedPost) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await readPrivate(() => deleteWanted(post.id));
      await load();
    } catch (e) {
      if (!isSuperseded(e)) say(DELETE_FAILED, 'bad');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const openCount = posts.filter((p) => p.status === 'open').length;
  const state = wantedState({ fetching, error, count: posts.length });
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/'));

  const card = (p: WantedPost) => {
    const mine = !!user && user.id === p.user_id;
    return (
      <View style={styles.card} testID={`wanted-${p.id}`}>
        <View style={styles.cardHead}>
          <Text style={styles.cardIcon}>{p.category_icon || '🎯'}</Text>
          <View style={styles.cardBody}>
            <Text style={styles.cardTitle} numberOfLines={2}>{p.title}</Text>
            {p.description ? <Text style={styles.cardDesc} numberOfLines={3}>{p.description}</Text> : null}
            {/* The separator joins four facts on one line; the time sits on its own line so a wrapped line never
                ends with a dangling «·». */}
            <Text style={styles.cardMeta} numberOfLines={3}>
              {[p.category_name, budgetText(p.max_budget), p.governorate || '', p.user_name || ''].filter(Boolean).join(' · ')}
            </Text>
            <Text style={styles.cardTime} testID={`wanted-${p.id}-time`}>{timeAgoAr(p.created_at)}</Text>
          </View>
        </View>
        {mine ? (
          <View style={styles.mineRow}>
            <Text style={styles.mineTag} testID={`wanted-${p.id}-status`}>{statusWord(p.status)}</Text>
            <Pressable style={styles.smallGhost} onPress={() => void closePost(p)} disabled={busy} accessibilityRole="button" testID={`wanted-${p.id}-close`}>
              <Text style={styles.smallGhostText}>{closeLabel(p.status)}</Text>
            </Pressable>
            <Pressable style={styles.smallGhost} onPress={() => void removePost(p)} disabled={busy} accessibilityRole="button" testID={`wanted-${p.id}-delete`}>
              <Text style={styles.smallGhostText}>{DELETE_YES}</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable style={styles.offerBtn} onPress={() => void openOffer(p)} disabled={busy} accessibilityRole="button" testID={`wanted-${p.id}-offer`}>
            <Text style={styles.offerBtnText}>{OFFER_CTA}</Text>
          </Pressable>
        )}
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.topBar}>
        <Pressable onPress={goBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="رجوع" testID="wanted-back">
          <Ionicons name="chevron-forward" size={22} color={colors.cream} />
        </Pressable>
        <View style={styles.topTitles}>
          <Text style={styles.topTitle}>{WANTED_TITLE}</Text>
          <Text style={styles.topSub}>{WANTED_SUBTITLE}</Text>
        </View>
        <Pressable
          onPress={() => (user ? setFormOpen(true) : (say(SIGNED_OUT_TEXT, 'bad'), router.push('/login')))}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={POST_CTA}
          testID="wanted-post-open"
        >
          <Ionicons name="add-circle-outline" size={24} color={colors.cream} />
        </Pressable>
      </View>

      {notice ? (
        <View style={[styles.banner, notice.tone === 'ok' ? styles.bannerOk : styles.bannerBad]} testID="wanted-notice" accessibilityRole="alert">
          <Ionicons name={notice.tone === 'ok' ? 'checkmark-circle' : 'alert-circle'} size={18} color={notice.tone === 'ok' ? '#1B7F45' : colors.danger} />
          <Text style={[styles.bannerText, notice.tone === 'ok' ? styles.bannerTextOk : styles.bannerTextBad]}>{notice.text}</Text>
        </View>
      ) : null}

      {state === 'loading' ? (
        <View style={styles.center} testID="wanted-loading"><ActivityIndicator color={colors.navy} /></View>
      ) : state === 'error' ? (
        <View style={styles.center} testID="wanted-error">
          <Text style={styles.centerText}>{error || LOAD_ERROR}</Text>
          <Pressable style={styles.primary} onPress={() => void load()} accessibilityRole="button" testID="wanted-retry">
            <Text style={styles.primaryText}>جرّب تاني</Text>
          </Pressable>
        </View>
      ) : state === 'empty' ? (
        <View style={styles.center} testID="wanted-empty">
          <Text style={styles.centerText}>{EMPTY_TEXT}</Text>
          <Pressable style={styles.primary} onPress={() => setFormOpen(true)} accessibilityRole="button" testID="wanted-post-open-empty">
            <Text style={styles.primaryText}>{POST_CTA}</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          testID="wanted-list"
          data={posts}
          keyExtractor={(p) => String(p.id)}
          contentContainerStyle={styles.listBody}
          ListHeaderComponent={<Text style={styles.intro} testID="wanted-intro">{INTRO_TEXT}{'\n'}<Text style={styles.introCount}>{postsCount(openCount)}</Text></Text>}
          renderItem={({ item }) => card(item)}
        />
      )}

      {/* the post sheet */}
      <Modal visible={formOpen} animationType="slide" transparent onRequestClose={() => setFormOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard} testID="wanted-form">
            <Text style={styles.modalTitle}>{FORM_TITLE}</Text>
            <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ gap: space(3) }}>
              <View>
                <Text style={styles.label}>{F_TITLE}</Text>
                <TextInput value={title} onChangeText={setTitle} placeholder={F_TITLE_PH} placeholderTextColor={colors.muted} style={styles.input} editable={!busy} testID="wanted-form-title" accessibilityLabel={F_TITLE} />
              </View>
              <View>
                <Text style={styles.label}>{F_CAT}</Text>
                {meta.categories.length ? (
                  <View style={styles.chips} testID="wanted-form-cats">
                    {meta.categories.map((c) => (
                      <Pressable
                        key={c.id}
                        onPress={() => setCategoryId(String(c.id))}
                        style={[styles.chip, String(c.id) === categoryId ? styles.chipOn : null]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: String(c.id) === categoryId }}
                        testID={`wanted-cat-${c.id}`}
                      >
                        <Text style={[styles.chipText, String(c.id) === categoryId ? styles.chipTextOn : null]}>{c.icon ? `${c.icon} ` : ''}{c.name_ar}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : <Text style={styles.hint}>{F_CAT_PH}</Text>}
              </View>
              <View>
                <Text style={styles.label}>{F_BUDGET}</Text>
                <TextInput value={budget} onChangeText={(t) => setBudget(cleanBudget(t))} placeholder={F_BUDGET_PH} placeholderTextColor={colors.muted} keyboardType="numeric" style={styles.input} editable={!busy} testID="wanted-form-budget" accessibilityLabel={F_BUDGET} />
                <Text style={styles.hint} testID="wanted-form-budget-hint">{budgetValue(budget) > 0 ? budgetText(budgetValue(budget)) : BUDGET_ANY}</Text>
              </View>
              <View>
                <Text style={styles.label}>{F_GOV}</Text>
                <View style={styles.chips}>
                  <Pressable onPress={() => setGov('')} style={[styles.chip, gov === '' ? styles.chipOn : null]} accessibilityRole="button" testID="wanted-gov-any">
                    <Text style={[styles.chipText, gov === '' ? styles.chipTextOn : null]}>{F_GOV_ANY}</Text>
                  </Pressable>
                  {meta.governorates.map((g) => (
                    <Pressable key={g} onPress={() => setGov(g)} style={[styles.chip, gov === g ? styles.chipOn : null]} accessibilityRole="button" testID={`wanted-gov-${g}`}>
                      <Text style={[styles.chipText, gov === g ? styles.chipTextOn : null]}>{g}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
              <View>
                <Text style={styles.label}>{F_DESC}</Text>
                <TextInput value={desc} onChangeText={setDesc} placeholder={F_DESC_PH} placeholderTextColor={colors.muted} style={[styles.input, styles.multiline]} multiline editable={!busy} testID="wanted-form-desc" accessibilityLabel={F_DESC} />
              </View>
            </ScrollView>
            <View style={styles.modalRow}>
              <Pressable
                style={[styles.primary, styles.modalBtn, postReady({ title, categoryId }) ? null : styles.primaryOff]}
                onPress={() => void submit()}
                disabled={!postReady({ title, categoryId }) || busy}
                accessibilityRole="button"
                accessibilityState={{ disabled: !postReady({ title, categoryId }) || busy, busy }}
                testID="wanted-form-submit"
              >
                {busy ? <ActivityIndicator color={colors.cream} /> : <Text style={styles.primaryText}>{F_SUBMIT}</Text>}
              </Pressable>
              <Pressable style={[styles.ghost, styles.modalBtn]} onPress={() => setFormOpen(false)} disabled={busy} accessibilityRole="button" testID="wanted-form-cancel">
                <Text style={styles.ghostText}>{F_CANCEL}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* the offer sheet */}
      <Modal visible={!!offerFor} animationType="slide" transparent onRequestClose={() => setOfferFor(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard} testID="wanted-offer-sheet">
            <Text style={styles.modalTitle}>{offerFor ? OFFER_TITLE(offerFor.title) : ''}</Text>
            {offerFor && offerFor.max_budget > 0 ? <Text style={styles.hint}>{budgetText(offerFor.max_budget)}</Text> : null}
            {myListings === null ? (
              <ActivityIndicator color={colors.navy} />
            ) : myListings.length === 0 ? (
              <Text style={styles.hint} testID="wanted-offer-none">{OFFER_NONE}</Text>
            ) : (
              <ScrollView style={{ maxHeight: 340 }} contentContainerStyle={{ gap: space(2) }}>
                {myListings.map((l) => {
                  const img = imageUrl(l.image);
                  return (
                    <View key={l.id} style={styles.offerRow} testID={`wanted-offer-listing-${l.id}`}>
                      {img ? <Image source={{ uri: img }} style={styles.offerThumb} resizeMode="cover" /> : <View style={[styles.offerThumb, styles.offerThumbEmpty]}><Ionicons name="image-outline" size={18} color={colors.muted} /></View>}
                      <View style={styles.offerInfo}>
                        <Text style={styles.offerTitle} numberOfLines={1}>{l.title}</Text>
                        <Text style={styles.offerPrice}>{formatPrice(l)}</Text>
                      </View>
                      <Pressable style={styles.smallPrimary} onPress={() => void sendOffer(l.id)} disabled={busy} accessibilityRole="button" testID={`wanted-offer-send-${l.id}`}>
                        <Text style={styles.smallPrimaryText}>{OFFER_SEND}</Text>
                      </Pressable>
                    </View>
                  );
                })}
              </ScrollView>
            )}
            <Pressable style={styles.ghost} onPress={() => setOfferFor(null)} disabled={busy} accessibilityRole="button" testID="wanted-offer-cancel">
              <Text style={styles.ghostText}>{F_CANCEL}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.cream },
  topBar: {
    flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: colors.navy, paddingHorizontal: space(4), paddingVertical: space(3),
  },
  topTitles: { alignItems: 'center' },
  topTitle: { fontFamily: fonts.bold, fontSize: 15, color: colors.cream },
  topSub: { fontFamily: fonts.regular, fontSize: 10.5, color: colors.goldSoft, marginTop: 2 },
  listBody: { padding: space(3), gap: space(3) },
  intro: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, textAlign: 'right', lineHeight: 22, marginBottom: space(2) },
  introCount: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.navy },
  card: { backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, padding: space(3), gap: space(2), ...shadow },
  cardHead: { flexDirection: 'row-reverse', alignItems: 'flex-start', gap: space(2) },
  cardIcon: { fontSize: 22 },
  cardBody: { flex: 1 },
  cardTitle: { fontFamily: fonts.bold, fontSize: 14, color: colors.ink, textAlign: 'right' },
  cardDesc: { fontFamily: fonts.regular, fontSize: 12, color: colors.ink, textAlign: 'right', marginTop: space(1), lineHeight: 21 },
  cardMeta: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, textAlign: 'right', marginTop: space(1.5), lineHeight: 19 },
  cardTime: { fontFamily: fonts.regular, fontSize: 10.5, color: colors.muted, textAlign: 'right', marginTop: space(0.5) },
  offerBtn: { backgroundColor: colors.goldSoft, borderRadius: radius.sm, paddingVertical: space(2.5), alignItems: 'center' },
  offerBtnText: { fontFamily: fonts.medium, fontSize: 12.5, color: colors.navyDeep },
  mineRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: space(2) },
  mineTag: { fontFamily: fonts.medium, fontSize: 11, color: colors.muted, marginLeft: 'auto' },
  smallGhost: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, paddingHorizontal: space(2.5), paddingVertical: space(1.5) },
  smallGhostText: { fontFamily: fonts.medium, fontSize: 11, color: colors.navy },
  smallPrimary: { backgroundColor: colors.navy, borderRadius: radius.sm, paddingHorizontal: space(2.5), paddingVertical: space(1.5) },
  smallPrimaryText: { fontFamily: fonts.medium, fontSize: 11, color: colors.cream },
  banner: { flexDirection: 'row-reverse', alignItems: 'center', gap: space(2), margin: space(3), borderRadius: radius.sm, borderWidth: 1, paddingHorizontal: space(3), paddingVertical: space(2.5) },
  bannerOk: { backgroundColor: '#E9F7EF', borderColor: '#B7E4C7' },
  bannerBad: { backgroundColor: '#FDECEA', borderColor: '#F5C2BC' },
  bannerText: { flex: 1, fontFamily: fonts.medium, fontSize: 12, textAlign: 'right', lineHeight: 20 },
  bannerTextOk: { color: '#1B7F45' },
  bannerTextBad: { color: colors.danger },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space(3), padding: space(6) },
  centerText: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: 'center' },
  primary: { backgroundColor: colors.navy, borderRadius: radius.md, paddingVertical: space(3), paddingHorizontal: space(5), alignItems: 'center' },
  primaryOff: { opacity: 0.5 },
  primaryText: { fontFamily: fonts.medium, fontSize: 13, color: colors.cream },
  ghost: { alignItems: 'center', paddingVertical: space(2.5) },
  ghostText: { fontFamily: fonts.medium, fontSize: 12.5, color: colors.muted },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(12,26,43,0.55)', justifyContent: 'flex-end' },
  modalCard: { backgroundColor: colors.card, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space(4), gap: space(3) },
  modalTitle: { fontFamily: fonts.bold, fontSize: 15, color: colors.navy, textAlign: 'right' },
  modalRow: { flexDirection: 'row-reverse', gap: space(2) },
  modalBtn: { flex: 1 },
  label: { fontFamily: fonts.medium, fontSize: 12, color: colors.navy, textAlign: 'right', marginBottom: space(1.5) },
  input: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, paddingHorizontal: space(3), paddingVertical: space(2.5), fontFamily: fonts.regular, fontSize: 13, color: colors.ink, textAlign: 'right' },
  multiline: { minHeight: 70, textAlignVertical: 'top' },
  hint: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, textAlign: 'right', marginTop: space(1) },
  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: space(2) },
  chip: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.pill, paddingHorizontal: space(3), paddingVertical: space(1.5), backgroundColor: colors.card },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.navy },
  chipTextOn: { color: colors.cream },
  offerRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: space(2), backgroundColor: colors.cream, borderRadius: radius.sm, padding: space(2) },
  offerThumb: { width: 52, height: 40, borderRadius: radius.sm },
  offerThumbEmpty: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.goldSoft },
  offerInfo: { flex: 1 },
  offerTitle: { fontFamily: fonts.medium, fontSize: 12, color: colors.ink, textAlign: 'right' },
  offerPrice: { fontFamily: fonts.bold, fontSize: 11.5, color: colors.navy, textAlign: 'right' },
});
