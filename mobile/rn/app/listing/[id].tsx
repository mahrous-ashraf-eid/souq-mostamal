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
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetchListing, fetchMeta, formatPrice, imageUrl, type ListingDetail, type Meta, type Seller } from '../../src/api';
import { useAuth } from '../../src/auth';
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

  const load = useCallback(async () => {
    setStatus('loading');
    try {
      setData(await fetchListing(String(id)));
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

  // Chat and offers need an account. Signed out, the button leads to the sign-in screen. Signed
  // in, those screens are not built yet, and the notice says exactly that instead of pretending a
  // message went out.
  const onAction = () => {
    if (!user) {
      router.push('/login');
      return;
    }
    setNotice('الشات والعروض لسه مش جاهزين في التطبيق — شغالين عليهم');
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 4000);
  };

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
        <View style={styles.topSpacer} />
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
                <Meta icon="eye-outline" text={`${data.views} مشاهدة`} />
                <Meta icon="time-outline" text={whenText(data.created_at)} />
              </View>
            </View>

            {data.seller ? (
              <View style={styles.card}>
                <View style={styles.sellerRow}>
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
                          text={`${data.seller.rating_avg} (${data.seller.rating_count} تقييم)`}
                        />
                      ) : (
                        <Meta icon="star-outline" text="لسه مفيش تقييمات" />
                      )}
                      <Meta icon="checkmark-done-outline" text={data.seller.deals_completed ? `${data.seller.deals_completed} عملية مكتملة` : ''} />
                    </View>
                    <View style={styles.metaRow}>
                      <Meta icon="time-outline" text={activityText(data.seller)} />
                      <Meta icon="flash-outline" text={responseText(data.seller)} />
                      <Meta icon="calendar-outline" text={memberText(data.seller.member_since)} />
                    </View>
                  </View>
                </View>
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
              ) : (
                <>
                  <Pressable style={styles.primaryBtn} onPress={onAction} accessibilityRole="button">
                    <Ionicons name="chatbubbles-outline" size={18} color={colors.cream} />
                    <Text style={styles.primaryText}>كلّم في الشات</Text>
                  </Pressable>
                  {data.listing_type === 'sale' ? (
                    <Pressable style={styles.accentBtn} onPress={onAction} accessibilityRole="button">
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
});
