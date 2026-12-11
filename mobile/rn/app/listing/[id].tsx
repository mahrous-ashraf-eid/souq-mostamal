import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  fetchListing,
  fetchMeta,
  fetchMyOffers,
  formatPrice,
  imageUrl,
  isSuperseded,
  rateSeller,
  toggleFavorite,
  makeOffer,
  readPrivate,
  respondToOffer,
  confirmOfferReceipt,
  startChat,
  type ApiError,
  type ListingDetail,
  type Meta,
  type Offer,
  type Seller,
} from '../../src/api';
import {
  formatAmount,
  listingOffers,
  offerActions,
  offerErrorText,
  offerHint,
  statusLabel,
  type OfferActionKey,
} from '../../src/offers-view';
import { useAuth } from '../../src/auth';
import { DEALS, RATINGS, VIEWS, countAr } from '../../src/arabic-count';
import { favoriteLabel } from '../../src/favorites-view';
import {
  RATE_CANCEL,
  RATE_COMMENT,
  RATE_FAILED,
  RATE_OPEN_LABEL,
  RATE_SAVE,
  RATE_THANKS,
  RATE_TITLE,
  RATE_YOURS,
  RATE_YOURS_ALREADY,
  canRateNow,
  cleanComment,
  commentCount,
  rateDisabled,
  ratingError,
} from '../../src/seller-view';
import { colors, fonts, radius, shadow, space } from '../../src/theme';
import { useRowWidth } from '../../src/useRowWidth';

type Status = 'loading' | 'ready' | 'error' | 'notfound';

const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

const parseDate = (value?: string) => {
  if (!value) return null;
  const d = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};

const whenText = (value?: string) => {
  const d = parseDate(value);
  if (!d) return '';
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days <= 0) return 'النهاردة';
  if (days === 1) return 'امبارح';
  if (days < 7) return `من ${days} أيام`;
  if (days < 30) return `من ${Math.floor(days / 7)} أسابيع`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
};

const memberText = (value?: string) => {
  const d = parseDate(value);
  return d ? `عضو من ${d.getFullYear()}` : '';
};

const activityText = (s: Seller) => {
  if (s.activity === 'online') return 'متصل الآن';
  if (s.activity === 'today') return 'اتواجد النهاردة';
  if (s.activity === 'week') return 'اتواجد الأسبوع ده';
  if (s.activity === 'older') return 'آخر ظهور من فترة';
  return '';
};

const responseText = (s: Seller) => {
  if (s.response_bucket === 'fast') return 'بيرد بسرعة';
  if (s.response_bucket === 'hours') return 'بيرد في نفس اليوم';
  if (s.response_bucket === 'slow') return 'الرد بياخد وقت';
  return '';
};

const statusText = (status: string) => {
  if (status === 'sold') return 'الإعلان ده اتباع';
  if (status === 'reserved') return 'الإعلان محجوز';
  return 'الإعلان مش متاح دلوقتي';
};

function Meta({ icon, text }: { icon: keyof typeof Ionicons.glyphMap; text: string }) {
  if (!text) return null;
  return (
    <View style={styles.metaItem}>
      <Ionicons name={icon} size={13} color={colors.muted} />
      <Text style={styles.metaText} numberOfLines={1}>{text}</Text>
    </View>
  );
}

export default function ListingDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const body = useRowWidth('detail-body');
  const [status, setStatus] = useState<Status>('loading');
  const [data, setData] = useState<ListingDetail | null>(null);
  const [photo, setPhoto] = useState(0);
  const [notice, setNotice] = useState('');
  const [meta, setMeta] = useState<Meta | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The viewer's own offers on this ad, from /api/my/offers: the ones they received as the seller, or the one they
  // made as a buyer. Nobody else's offers are in that list to begin with, so nothing here is another person's data.
  const [myOffers, setMyOffers] = useState<Offer[]>([]);
  const [offerBusy, setOfferBusy] = useState<{ id: number; key: OfferActionKey } | null>(null);
  const [offerNotice, setOfferNotice] = useState<string | null>(null);
  const [counterFor, setCounterFor] = useState<number | null>(null);
  const [counterText, setCounterText] = useState('');
  const [offerOpen, setOfferOpen] = useState(false);
  const [offerAmount, setOfferAmount] = useState('');
  const [offerSending, setOfferSending] = useState(false);
  const offerInFlight = useRef<number | null>(null);
  // The rating sheet: only for a closed deal, only once per ad, and the stars are whole 1..5 like the site's.
  const [rateOpen, setRateOpen] = useState(false);
  const [rateStars, setRateStars] = useState(5);
  const [rateComment, setRateComment] = useState('');
  const [rateBusy, setRateBusy] = useState(false);
  const rateInFlight = useRef(false);
  // The heart. The server answers `is_favorite` on the ad itself, so the screen starts from that answer and only
  // changes it when a toggle comes back saying so.
  const [saved, setSaved] = useState<boolean | null>(null);
  const [favBusy, setFavBusy] = useState(false);
  const favInFlight = useRef(false);

  const load = useCallback(async () => {
    setStatus('loading');
    try {
      const fresh = await fetchListing(String(id));
      setData(fresh);
      setSaved(!!fresh.is_favorite);
      setStatus('ready');
    } catch (e) {
      setStatus((e as { code?: number }).code === 404 ? 'notfound' : 'error');
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    let alive = true;
    fetchMeta().then((m) => {
      if (alive) setMeta(m);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);

  // The person's own offers on this listing. A signed-out visitor has none to fetch, and a private read that lands
  // after the session moved is dropped by readPrivate instead of being painted.
  const loadOffers = useCallback(async () => {
    if (!user) {
      setMyOffers([]);
      return;
    }
    try {
      const data = await readPrivate(fetchMyOffers);
      setMyOffers(listingOffers(data.offers || [], String(id)));
    } catch (e) {
      if (isSuperseded(e)) return;
      setMyOffers([]);
    }
  }, [user, id]);

  useEffect(() => {
    void loadOffers();
  }, [loadOffers]);

  const runOffer = async (o: Offer, key: OfferActionKey, counterAmount?: number) => {
    if (offerInFlight.current !== null) return;
    offerInFlight.current = o.id;
    setOfferBusy({ id: o.id, key });
    setOfferNotice(null);
    try {
      if (key === 'confirm') await confirmOfferReceipt(o.id);
      else await respondToOffer(o.id, key, counterAmount);
      setCounterFor(null);
      setCounterText('');
      await loadOffers();
    } catch (e) {
      setOfferNotice(offerErrorText(e as ApiError));
      await loadOffers();
    } finally {
      offerInFlight.current = null;
      setOfferBusy(null);
    }
  };

  // «كلّم في الشات»: the server finds the thread with this seller or opens one, and the app goes to it.
  const openChat = async () => {
    if (!user) {
      router.push('/login');
      return;
    }
    try {
      const r = await startChat(String(id));
      router.push(`/chat/${r.conversation_id}`);
    } catch (e) {
      const status = (e as ApiError)?.status;
      const code = (e as ApiError)?.code;
      setNotice(
        status === 400 && code === 'cannot chat with yourself'
          ? 'ده إعلانك انت — مفيش محادثة مع نفسك.'
          : status === 403
            ? 'مش قادرين نفتح محادثة على الإعلان ده.'
            : offerErrorText(e as ApiError),
      );
    }
  };

  const sendOffer = async () => {
    if (offerSending) return;
    const amount = Number(offerAmount.replace(/[^\d.]/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) {
      setOfferNotice('اكتب سعر صحيح أكبر من صفر');
      return;
    }
    setOfferSending(true);
    setOfferNotice(null);
    try {
      await makeOffer(String(id), amount);
      setOfferOpen(false);
      setOfferAmount('');
      await loadOffers();
    } catch (e) {
      const code = (e as ApiError)?.code;
      setOfferNotice(
        code === 'you already have a pending offer'
          ? 'عندك عرض مستني رد البائع على الإعلان ده بالفعل.'
          : code === 'listing not active'
            ? 'الإعلان ده خلص أو اتشال — مش هينفع تعرض عليه.'
            : offerErrorText(e as ApiError),
      );
    } finally {
      setOfferSending(false);
    }
  };

  const isMine = !!user && !!data?.seller && user.id === data.seller.id;

  const toggleSaved = async () => {
    if (favInFlight.current || !data) return;
    favInFlight.current = true;
    setFavBusy(true);
    try {
      const r = await readPrivate(() => toggleFavorite(data.id));
      setSaved(!!r?.favorite);
    } catch (e) {
      if (!isSuperseded(e)) setNotice('مش قادرين نغيّر المفضلة دلوقتي — جرّب تاني');
    } finally {
      favInFlight.current = false;
      setFavBusy(false);
    }
  };
  const sendRating = async () => {
    if (rateInFlight.current || !data?.seller) return;
    rateInFlight.current = true;
    setRateBusy(true);
    try {
      await readPrivate(() => rateSeller(data.seller!.id, data.id, rateStars, cleanComment(rateComment)));
      setRateOpen(false);
      setRateComment('');
      setNotice(RATE_THANKS);
      await load();
    } catch (e) {
      if (!isSuperseded(e)) setNotice(ratingError((e as { status?: number }).status || 0) || RATE_FAILED);
    } finally {
      rateInFlight.current = false;
      setRateBusy(false);
    }
  };
  const ownOffers = myOffers;

  // Deep links have no history to go back to, so fall back to Home instead of a dead arrow.
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/'));

  const onScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const w = body.width || 1;
    setPhoto(Math.round(e.nativeEvent.contentOffset.x / w));
  };

  const galleryWidth = body.width;
  // Same order and Arabic labels the site uses, straight from the server's category schema.
  const specFields = data?.category && meta ? meta.category_attrs?.[data.category.slug] ?? [] : [];
  const specs = data ? specFields.filter((f) => data.attrs?.[f.key] !== undefined) : [];
  const rawSpecs = data && !specs.length ? Object.entries(data.attrs || {}) : [];
  const images = data?.images?.length ? data.images : data?.image ? [data.image] : [];
  const unavailable = !!data && data.status !== 'active';

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.topBar}>
        <Pressable onPress={goBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="رجوع">
          <Ionicons name="chevron-forward" size={22} color={colors.cream} />
        </Pressable>
        <Text style={styles.topTitle}>تفاصيل الإعلان</Text>
        {user && !isMine && data ? (
          <Pressable
            onPress={() => void toggleSaved()}
            disabled={favBusy}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel={favoriteLabel(!!saved)}
            accessibilityState={{ selected: !!saved, disabled: favBusy, busy: favBusy }}
            // a heart is a toggle button: aria-pressed is what a screen reader reads on the web build
            aria-pressed={!!saved}
            testID="listing-favorite"
          >
            {favBusy ? (
              <ActivityIndicator size="small" color={colors.cream} />
            ) : (
              <Ionicons name={saved ? 'heart' : 'heart-outline'} size={22} color={saved ? colors.gold : colors.cream} />
            )}
          </Pressable>
        ) : (
          <View style={styles.topSpacer} />
        )}
      </View>

      <View ref={body.ref} onLayout={body.onLayout} testID="detail-body" style={styles.body}>
        {status === 'loading' ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.navy} />
            <Text style={styles.centerText}>بنجيب الإعلان…</Text>
          </View>
        ) : null}

        {status === 'error' ? (
          <View style={styles.center}>
            <Ionicons name="cloud-offline-outline" size={30} color={colors.muted} />
            <Text style={styles.centerText}>مش قادرين نجيب الإعلان دلوقتي</Text>
            <Pressable style={styles.retry} onPress={load} accessibilityRole="button">
              <Text style={styles.retryText}>حاول تاني</Text>
            </Pressable>
          </View>
        ) : null}

        {status === 'notfound' ? (
          <View style={styles.center}>
            <Ionicons name="alert-circle-outline" size={30} color={colors.muted} />
            <Text style={styles.centerText}>الإعلان ده مش موجود أو اتشال</Text>
            <Pressable style={styles.retry} onPress={goBack} accessibilityRole="button">
              <Text style={styles.retryText}>رجوع</Text>
            </Pressable>
          </View>
        ) : null}

        {status === 'ready' && data ? (
          <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
            {unavailable ? (
              <View style={styles.statusBanner}>
                <Ionicons name="information-circle" size={16} color={colors.navy} />
                <Text style={styles.statusText}>{statusText(data.status)}</Text>
              </View>
            ) : null}

            <View style={[styles.gallery, { height: galleryWidth ? Math.round(galleryWidth * 0.74) : 240 }]}>
              {galleryWidth > 0 && images.length ? (
                <ScrollView
                  horizontal
                  pagingEnabled
                  showsHorizontalScrollIndicator={false}
                  onMomentumScrollEnd={onScrollEnd}
                >
                  {images.map((src) => (
                    <Image
                      key={src}
                      source={{ uri: imageUrl(src) ?? undefined }}
                      style={{ width: galleryWidth, height: galleryWidth * 0.74 }}
                      resizeMode="cover"
                    />
                  ))}
                </ScrollView>
              ) : (
                <View style={styles.galleryEmpty}>
                  <Ionicons name="image-outline" size={30} color={colors.muted} />
                  <Text style={styles.centerText}>الإعلان من غير صور</Text>
                </View>
              )}
              {images.length > 1 ? (
                <>
                  <View style={styles.counter}>
                    <Text style={styles.counterText}>{photo + 1} / {images.length}</Text>
                  </View>
                  <View style={styles.dots}>
                    {images.map((src, i) => (
                      <View key={src} style={[styles.dot, i === photo ? styles.dotActive : null]} />
                    ))}
                  </View>
                </>
              ) : null}
            </View>

            <View style={styles.card}>
              <View style={styles.priceRow}>
                <Text style={styles.price}>{formatPrice(data)}</Text>
                {data.negotiable ? (
                  <View style={styles.chip}>
                    <Text style={styles.chipText}>قابل للتفاوض</Text>
                  </View>
                ) : null}
              </View>
              {data.listing_type === 'rent' && (data.rent_min || data.rent_max || data.rent_deposit) ? (
                <Text style={styles.rentLine}>
                  {data.rent_min && data.rent_max ? `الإيجار من ${data.rent_min} لـ ${data.rent_max}` : ''}
                  {data.rent_deposit ? `${data.rent_min || data.rent_max ? ' · ' : ''}تأمين ${data.rent_deposit} ج.م` : ''}
                </Text>
              ) : null}
              <Text style={styles.title}>{data.title}</Text>
              <View style={styles.metaRow}>
                <Meta icon="location-outline" text={data.city ? `${data.governorate} · ${data.city}` : data.governorate} />
                <Meta icon="pricetag-outline" text={data.condition || ''} />
                <Meta icon="eye-outline" text={countAr(data.views, VIEWS)} />
                <Meta icon="time-outline" text={whenText(data.created_at)} />
              </View>
            </View>

            {data.seller ? (
              <View style={styles.card}>
                <Pressable
                  style={styles.sellerRow}
                  onPress={() => router.push(`/seller/${data.seller!.id}` as never)}
                  accessibilityRole="button"
                  accessibilityLabel={`بروفايل ${data.seller.name}`}
                  testID="listing-seller-link"
                >
                  <View style={styles.avatar}>
                    <Text style={styles.avatarText}>{data.seller.name.trim().charAt(0)}</Text>
                  </View>
                  <View style={styles.sellerInfo}>
                    <View style={styles.nameRow}>
                      <Text style={styles.sellerName} numberOfLines={1}>{data.seller.name}</Text>
                      {data.seller.verified ? (
                        <Ionicons name="shield-checkmark" size={15} color={colors.navy} />
                      ) : null}
                      {data.seller.trusted ? (
                        <View style={styles.trustedBadge}>
                          <Text style={styles.trustedText}>موثوق</Text>
                        </View>
                      ) : null}
                    </View>
                    <View style={styles.metaRow}>
                      {data.seller.rating_avg !== null ? (
                        <Meta
                          icon="star"
                          text={`${data.seller.rating_avg} (${countAr(data.seller.rating_count, RATINGS)})`}
                        />
                      ) : (
                        <Meta icon="star-outline" text="لسه مفيش تقييمات" />
                      )}
                      <Meta icon="checkmark-done-outline" text={data.seller.deals_completed ? countAr(data.seller.deals_completed, DEALS) : ''} />
                    </View>
                    <View style={styles.metaRow}>
                      <Meta icon="time-outline" text={activityText(data.seller)} />
                      <Meta icon="flash-outline" text={responseText(data.seller)} />
                      <Meta icon="calendar-outline" text={memberText(data.seller.member_since)} />
                    </View>
                  </View>
                  <Ionicons name="chevron-back" size={16} color={colors.muted} />
                </Pressable>

                {rateOpen ? (
                  <View style={styles.rateSheet} testID="listing-rate-sheet">
                    <Text style={styles.rateTitle}>{RATE_TITLE}</Text>
                    <Text style={styles.rateLabel}>{RATE_YOURS}</Text>
                    <View style={styles.starRow}>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <Pressable
                          key={n}
                          onPress={() => setRateStars(n)}
                          disabled={rateBusy}
                          hitSlop={6}
                          accessibilityRole="button"
                          accessibilityLabel={`${n} نجوم`}
                          accessibilityState={{ selected: n <= rateStars, disabled: rateBusy }}
                          testID={`listing-rate-star-${n}`}
                        >
                          <Ionicons name={n <= rateStars ? 'star' : 'star-outline'} size={26} color={colors.gold} />
                        </Pressable>
                      ))}
                    </View>
                    <TextInput
                      value={rateComment}
                      onChangeText={(t) => setRateComment(cleanComment(t))}
                      multiline
                      placeholder={RATE_COMMENT}
                      placeholderTextColor={colors.muted}
                      style={styles.rateInput}
                      editable={!rateBusy}
                      accessibilityLabel={RATE_COMMENT}
                      testID="listing-rate-comment"
                    />
                    <Text style={styles.rateCount} testID="listing-rate-count">{commentCount(rateComment)}</Text>
                    <View style={styles.rateRow}>
                      <Pressable
                        style={[styles.primaryBtn, styles.rateBtn]}
                        onPress={() => void sendRating()}
                        disabled={rateDisabled({ busy: rateBusy, stars: rateStars })}
                        accessibilityRole="button"
                        accessibilityState={{ disabled: rateDisabled({ busy: rateBusy, stars: rateStars }), busy: rateBusy }}
                        testID="listing-rate-save"
                      >
                        {rateBusy ? <ActivityIndicator color={colors.cream} /> : <Text style={styles.primaryText}>{RATE_SAVE}</Text>}
                      </Pressable>
                      <Pressable
                        style={[styles.accentBtn, styles.rateBtn]}
                        onPress={() => { setRateOpen(false); setRateComment(''); }}
                        disabled={rateBusy}
                        accessibilityRole="button"
                        testID="listing-rate-cancel"
                      >
                        <Text style={styles.accentText}>{RATE_CANCEL}</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : (
                  <>
                    {canRateNow({ hasUser: !!user, canRate: !!data.can_rate, myRating: data.my_rating_of_seller ?? null }) ? (
                      <Pressable
                        style={styles.rateOpenBtn}
                        onPress={() => setRateOpen(true)}
                        accessibilityRole="button"
                        testID="listing-rate-open"
                      >
                        <Text style={styles.rateOpenText}>{RATE_OPEN_LABEL}</Text>
                      </Pressable>
                    ) : null}
                    {data.my_rating_of_seller ? (
                      <Text style={styles.rateMine} testID="listing-rate-mine">{RATE_YOURS_ALREADY(data.my_rating_of_seller.stars)}</Text>
                    ) : null}
                  </>
                )}
              </View>
            ) : null}

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>الوصف</Text>
              <Text style={styles.description}>
                {data.description?.trim() ? data.description : 'صاحب الإعلان مكتبش وصف.'}
              </Text>
            </View>

            {specs.length || rawSpecs.length ? (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>المواصفات</Text>
                {specs.map((f) => (
                  <View key={f.key} style={styles.attrRow}>
                    <Text style={styles.attrKey}>{f.label}</Text>
                    <Text style={styles.attrValue}>{String(data.attrs[f.key])}</Text>
                  </View>
                ))}
                {specs.length
                  ? null
                  : rawSpecs.map(([k, v]) => (
                      <View key={k} style={styles.attrRow}>
                        <Text style={styles.attrKey}>{k}</Text>
                        <Text style={styles.attrValue}>{String(v)}</Text>
                      </View>
                    ))}
              </View>
            ) : null}

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>المكان</Text>
              <View style={styles.metaRow}>
                <Meta icon="location" text={[data.governorate, data.city].filter(Boolean).join(' · ')} />
                {data.category ? <Meta icon="pricetags-outline" text={data.category.name} /> : null}
              </View>
            </View>

            {ownOffers.length ? (
              <View style={styles.card} testID="listing-offers">
                <Text style={styles.sectionTitle}>العروض على الإعلان ده</Text>
                {offerNotice ? (
                  <View style={styles.offerNoticeBox} testID="listing-offer-notice">
                    <Text style={styles.offerNoticeText}>{offerNotice}</Text>
                  </View>
                ) : null}
                {ownOffers.map((o) => {
                  const actions = offerActions(o);
                  const hint = offerHint(o);
                  const rowBusy = offerBusy?.id === o.id;
                  const counterOpen = counterFor === o.id;
                  return (
                    <View key={o.id} style={styles.offerRow} testID={`listing-offer-${o.id}`}>
                      <View style={styles.offerTop}>
                        <Text style={styles.offerAmount}>{formatAmount(o.amount)}</Text>
                        <Text style={[styles.offerStatus, o.status === 'accepted' ? styles.offerStatusOk : null]}>
                          {statusLabel(o.status)}
                        </Text>
                      </View>
                      <Text style={styles.offerParty} numberOfLines={1}>
                        {o.role === 'seller' ? 'من ' : 'عرضك لـ '}
                        {o.other_party?.name || 'مستخدم'}
                      </Text>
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
                            testID={`listing-counter-input-${o.id}`}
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
                              testID={`listing-offer-${o.id}-${a.key}`}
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
            ) : null}

            <View style={styles.safety}>
              <Ionicons name="shield-half-outline" size={16} color={colors.navySoft} />
              <Text style={styles.safetyText}>
                اتقابل في مكان عام، واتفرج على الحاجة قبل أي فلوس، ومتدفعش عربون قبل التسليم.
              </Text>
            </View>
          </ScrollView>
        ) : null}

        {status === 'ready' && data ? (
          <>
            {notice ? (
              <View style={styles.notice}>
                <Text style={styles.noticeText}>{notice}</Text>
              </View>
            ) : null}
            <View style={[styles.actions, { paddingBottom: Math.max(insets.bottom, space(3)) }]}>
              {unavailable ? (
                <View style={styles.disabledBar}>
                  <Text style={styles.disabledText}>{statusText(data.status)}</Text>
                </View>
              ) : isMine ? (
                // Your own ad: there is nobody to chat with and nobody to offer, and the server refuses both. The
                // offers block above is where your ad's offers live.
                <View style={styles.disabledBar}>
                  <Text style={styles.disabledText}>ده إعلانك — العروض اللي جالك فوق</Text>
                </View>
              ) : offerOpen ? (
                <View style={styles.offerComposer} testID="listing-offer-composer">
                  <TextInput
                    value={offerAmount}
                    onChangeText={setOfferAmount}
                    keyboardType="numeric"
                    placeholder="السعر اللي انت عايزه (ج.م)"
                    placeholderTextColor={colors.muted}
                    style={styles.counterInput}
                    editable={!offerSending}
                    accessibilityLabel="السعر اللي انت عايزه"
                    testID="listing-offer-input"
                  />
                  <View style={styles.offerComposerRow}>
                    <Pressable
                      style={[styles.primaryBtn, styles.offerComposerBtn]}
                      onPress={() => void sendOffer()}
                      disabled={offerSending}
                      accessibilityRole="button"
                      testID="listing-offer-send"
                    >
                      {offerSending ? <ActivityIndicator color={colors.cream} /> : <Text style={styles.primaryText}>ابعت العرض</Text>}
                    </Pressable>
                    <Pressable
                      style={[styles.accentBtn, styles.offerComposerBtn]}
                      onPress={() => {
                        setOfferOpen(false);
                        setOfferAmount('');
                      }}
                      disabled={offerSending}
                      accessibilityRole="button"
                    >
                      <Text style={styles.accentText}>إلغاء</Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <>
                  <Pressable style={styles.primaryBtn} onPress={() => void openChat()} accessibilityRole="button" testID="listing-chat">
                    <Ionicons name="chatbubbles-outline" size={18} color={colors.cream} />
                    <Text style={styles.primaryText}>كلّم في الشات</Text>
                  </Pressable>
                  {data.listing_type === 'sale' ? (
                    <Pressable
                      style={styles.accentBtn}
                      onPress={() => (user ? setOfferOpen(true) : router.push('/login'))}
                      accessibilityRole="button"
                      testID="listing-make-offer"
                    >
                      <Text style={styles.accentText}>اعرض سعر</Text>
                    </Pressable>
                  ) : null}
                </>
              )}
            </View>
          </>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.navy },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space(4),
    paddingBottom: space(3),
    backgroundColor: colors.navy,
  },
  topTitle: { fontFamily: fonts.bold, fontSize: 15, color: colors.cream },
  topSpacer: { width: 22 },
  body: { flex: 1, backgroundColor: colors.cream, minWidth: 0, overflow: 'hidden' },
  scroll: { paddingBottom: space(28) },
  center: { alignItems: 'center', justifyContent: 'center', paddingVertical: space(16), gap: space(2) },
  centerText: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: 'center' },
  retry: {
    marginTop: space(2),
    backgroundColor: colors.navy,
    borderRadius: radius.pill,
    paddingHorizontal: space(5),
    paddingVertical: space(2.5),
  },
  retryText: { fontFamily: fonts.medium, fontSize: 13, color: colors.cream },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2),
    backgroundColor: colors.goldSoft,
    paddingHorizontal: space(4),
    paddingVertical: space(2.5),
  },
  statusText: { fontFamily: fonts.medium, fontSize: 12.5, color: colors.navy },
  gallery: { backgroundColor: colors.goldSoft, position: 'relative' },
  galleryEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space(2) },
  counter: {
    position: 'absolute',
    bottom: space(3),
    left: space(3),
    backgroundColor: 'rgba(12,26,43,0.72)',
    borderRadius: radius.pill,
    paddingHorizontal: space(2.5),
    paddingVertical: space(1),
  },
  counterText: { fontFamily: fonts.medium, fontSize: 11, color: colors.cream },
  dots: {
    position: 'absolute',
    bottom: space(3.5),
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: space(1.5),
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.55)' },
  dotActive: { backgroundColor: colors.cream, width: 16 },
  card: {
    backgroundColor: colors.card,
    marginHorizontal: space(4),
    marginTop: space(3),
    borderRadius: radius.md,
    padding: space(4),
    borderWidth: 1,
    borderColor: colors.line,
    ...shadow,
  },
  priceRow: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
  price: { fontFamily: fonts.bold, fontSize: 22, color: colors.navy },
  chip: {
    backgroundColor: colors.goldSoft,
    borderRadius: radius.pill,
    paddingHorizontal: space(2.5),
    paddingVertical: space(1),
  },
  chipText: { fontFamily: fonts.medium, fontSize: 10.5, color: colors.navy },
  rentLine: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: space(1.5) },
  title: { fontFamily: fonts.bold, fontSize: 16, color: colors.ink, lineHeight: 27, marginTop: space(2) },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space(3), marginTop: space(2) },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: space(1) },
  metaText: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.muted },
  sellerRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space(3) },
  rateSheet: { marginTop: space(3), borderTopWidth: 1, borderTopColor: colors.line, paddingTop: space(3) },
  rateTitle: { fontFamily: fonts.bold, fontSize: 13.5, color: colors.navy, textAlign: 'right' },
  rateLabel: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.muted, textAlign: 'right', marginTop: space(1) },
  starRow: { flexDirection: 'row-reverse', justifyContent: 'center', gap: space(2), marginVertical: space(2) },
  rateInput: {
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, padding: space(2.5),
    fontFamily: fonts.regular, fontSize: 12.5, color: colors.ink, textAlign: 'right', minHeight: 64, textAlignVertical: 'top',
  },
  rateCount: { fontFamily: fonts.regular, fontSize: 10.5, color: colors.muted, textAlign: 'left', marginTop: space(1) },
  rateRow: { flexDirection: 'row-reverse', gap: space(2), marginTop: space(2) },
  rateBtn: { flex: 1 },
  rateOpenBtn: {
    marginTop: space(3), borderWidth: 1, borderColor: colors.navy, borderRadius: radius.md,
    paddingVertical: space(2.5), alignItems: 'center',
  },
  rateOpenText: { fontFamily: fonts.medium, fontSize: 12.5, color: colors.navy },
  rateMine: { fontFamily: fonts.medium, fontSize: 12, color: colors.gold, textAlign: 'right', marginTop: space(3) },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    backgroundColor: colors.navy,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontFamily: fonts.bold, fontSize: 18, color: colors.gold },
  sellerInfo: { flex: 1 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: space(1.5), flexWrap: 'wrap' },
  sellerName: { fontFamily: fonts.bold, fontSize: 14.5, color: colors.ink, maxWidth: '65%' },
  trustedBadge: {
    backgroundColor: colors.gold,
    borderRadius: radius.pill,
    paddingHorizontal: space(2),
    paddingVertical: space(0.5),
  },
  trustedText: { fontFamily: fonts.medium, fontSize: 10, color: colors.navyDeep },
  sectionTitle: { fontFamily: fonts.bold, fontSize: 14, color: colors.navy, marginBottom: space(2) },
  description: { fontFamily: fonts.regular, fontSize: 13.5, color: colors.ink, lineHeight: 25 },
  attrRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: space(1.5),
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  attrKey: { fontFamily: fonts.regular, fontSize: 12.5, color: colors.muted },
  attrValue: { fontFamily: fonts.medium, fontSize: 12.5, color: colors.ink },
  safety: {
    flexDirection: 'row',
    gap: space(2),
    alignItems: 'flex-start',
    marginHorizontal: space(4),
    marginTop: space(3),
    padding: space(3),
    borderRadius: radius.md,
    backgroundColor: '#F1ECDF',
  },
  safetyText: { flex: 1, fontFamily: fonts.regular, fontSize: 11.5, color: colors.navySoft, lineHeight: 21 },
  notice: {
    position: 'absolute',
    bottom: space(22),
    left: space(4),
    right: space(4),
    backgroundColor: colors.navyDeep,
    borderRadius: radius.md,
    paddingHorizontal: space(3.5),
    paddingVertical: space(2.5),
  },
  noticeText: { fontFamily: fonts.medium, fontSize: 12, color: colors.cream, textAlign: 'center' },
  actions: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    gap: space(2.5),
    paddingHorizontal: space(4),
    paddingTop: space(3),
    backgroundColor: colors.card,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space(2),
    backgroundColor: colors.navy,
    borderRadius: radius.md,
    paddingVertical: space(3.5),
  },
  primaryText: { fontFamily: fonts.bold, fontSize: 13.5, color: colors.cream },
  accentBtn: {
    paddingHorizontal: space(5),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.gold,
    borderRadius: radius.md,
    paddingVertical: space(3.5),
  },
  accentText: { fontFamily: fonts.bold, fontSize: 13.5, color: colors.navyDeep },
  disabledBar: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EFE7D6',
    borderRadius: radius.md,
    paddingVertical: space(3.5),
  },
  disabledText: { fontFamily: fonts.bold, fontSize: 13.5, color: colors.muted },
  pressed: { opacity: 0.75 },
  offerRow: {
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingTop: space(2.5),
    marginTop: space(2.5),
  },
  offerTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  offerAmount: { fontFamily: fonts.bold, fontSize: 16, color: colors.ink, textAlign: 'right' },
  offerStatus: { fontFamily: fonts.medium, fontSize: 11, color: colors.muted },
  offerStatusOk: { color: '#1E6B45' },
  offerParty: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.muted, textAlign: 'right', marginTop: 2 },
  offerHint: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, textAlign: 'right', marginTop: space(1.5) },
  offerNoticeBox: { backgroundColor: colors.goldSoft, borderRadius: radius.sm, padding: space(2.5), marginBottom: space(2) },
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
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.sm,
    paddingHorizontal: space(3),
    paddingVertical: space(2),
    fontFamily: fonts.medium,
    fontSize: 13,
    color: colors.ink,
    textAlign: 'right',
    minHeight: 42,
    backgroundColor: colors.card,
  },
  offerComposer: {
    flex: 1,
    gap: space(2),
  },
  offerComposerRow: { flexDirection: 'row', gap: space(2) },
  offerComposerBtn: { flex: 1 },
});
