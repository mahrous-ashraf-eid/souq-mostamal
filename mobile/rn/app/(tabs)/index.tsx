import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FeaturedCard, ListingCard } from '../../components/ListingCard';
import { fetchListings, type Listing } from '../../src/api';
import { useRowWidth } from '../../src/useRowWidth';
import { ADS, countAr } from '../../src/arabic-count';
import { colors, fonts, radius, space } from '../../src/theme';

type Status = 'loading' | 'ready' | 'error';

const GAP = 12; // between cards, horizontal and in the grid
const PEEK = 14; // how much of the next featured card shows at the edge

export default function HomeScreen() {
  const router = useRouter();
  const [term, setTerm] = useState('');
  const [query, setQuery] = useState('');
  const [featured, setFeatured] = useState<Listing[]>([]);
  const [latest, setLatest] = useState<Listing[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const [refreshing, setRefreshing] = useState(false);
  // One featured card fills the row minus the peek, so snapping never leaves half a card
  // (or half a line of text) on screen.
  const row = useRowWidth('home-body');

  // Every number on this screen comes from GET /api/listings. Nothing is mocked.
  const load = useCallback(async (q: string) => {
    setStatus('loading');
    try {
      const [featuredRes, latestRes] = await Promise.all([
        q ? Promise.resolve({ listings: [] as Listing[] }) : fetchListings({ featured: true, sort: 'newest' }),
        fetchListings(q ? { q, sort: 'newest' } : { sort: 'newest' }),
      ]);
      setFeatured(featuredRes.listings.slice(0, 8));
      setLatest(latestRes.listings);
      setTotal(latestRes.count);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, []);

  // Search is debounced so typing does not hit the API on every keystroke.
  useEffect(() => {
    const t = setTimeout(() => setQuery(term.trim()), 350);
    return () => clearTimeout(t);
  }, [term]);

  useEffect(() => {
    load(query);
  }, [load, query]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load(query);
    setRefreshing(false);
  }, [load, query]);

  const featuredWidth = row.width > 0 ? Math.max(120, row.width - space(4) - GAP - PEEK) : 0;

  const grid = (
    <View style={styles.grid}>
      {latest.map((listing) => (
        <ListingCard
          key={listing.id}
          listing={listing}
          onPress={() => router.push(`/listing/${listing.id}`)}
        />
      ))}
    </View>
  );

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <View style={styles.brandRow}>
          <View style={styles.mark}>
            <Text style={styles.markLetter}>س</Text>
          </View>
          <View style={styles.brandText}>
            <Text style={styles.brand}>سوق المستعمل</Text>
            <Text style={styles.tagline}>بيع واشتري اللي مش محتاجه</Text>
          </View>
        </View>

        <View style={styles.search}>
          <Ionicons name="search" size={18} color={colors.muted} />
          <TextInput
            value={term}
            onChangeText={setTerm}
            placeholder="دوّر على إعلان…"
            placeholderTextColor={colors.muted}
            style={styles.searchInput}
            returnKeyType="search"
            accessibilityLabel="بحث في الإعلانات"
          />
          {term.length > 0 ? (
            <Pressable onPress={() => setTerm('')} hitSlop={10} accessibilityLabel="امسح البحث">
              <Ionicons name="close-circle" size={18} color={colors.muted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <View ref={row.ref} onLayout={row.onLayout} testID="home-body" style={styles.bodyWrap}>
      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.bodyContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.gold} colors={[colors.navy]} />
        }
      >
        {status === 'loading' ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.navy} />
            <Text style={styles.centerText}>بنجيب الإعلانات…</Text>
          </View>
        ) : null}

        {status === 'error' ? (
          <View style={styles.center}>
            <Ionicons name="cloud-offline-outline" size={30} color={colors.muted} />
            <Text style={styles.centerText}>مش قادرين نوصل للسيرفر دلوقتي</Text>
            <Pressable style={styles.retry} onPress={() => load(query)} accessibilityRole="button">
              <Text style={styles.retryText}>حاول تاني</Text>
            </Pressable>
          </View>
        ) : null}

        {status === 'ready' && query.length > 0 ? (
          <View>
            <View style={styles.sectionHead}>
              <Text style={styles.sectionTitle}>نتايج البحث</Text>
              <Text style={styles.sectionSub}>{countAr(total, ADS)}</Text>
            </View>
            {latest.length ? grid : (
              <View style={styles.center}>
                <Ionicons name="search-outline" size={28} color={colors.muted} />
                <Text style={styles.centerText}>مفيش حاجة بالاسم ده</Text>
                <Pressable style={styles.retry} onPress={() => setTerm('')} accessibilityRole="button">
                  <Text style={styles.retryText}>امسح البحث</Text>
                </Pressable>
              </View>
            )}
          </View>
        ) : null}

        {status === 'ready' && query.length === 0 ? (
          <View>
            {featured.length ? (
              <View style={styles.section}>
                <View style={styles.sectionHead}>
                  <Text style={styles.sectionTitle}>إعلانات مميزة</Text>
                  <Text style={styles.sectionSub}>{countAr(featured.length, ADS)}</Text>
                </View>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  snapToInterval={featuredWidth + GAP}
                  snapToAlignment="start"
                  decelerationRate="fast"
                  disableIntervalMomentum
                  contentContainerStyle={styles.featuredRow}
                >
                  {featuredWidth > 0
                    ? featured.map((listing) => (
                        <FeaturedCard
                          key={listing.id}
                          listing={listing}
                          width={featuredWidth}
                          onPress={() => router.push(`/listing/${listing.id}`)}
                        />
                      ))
                    : null}
                </ScrollView>
              </View>
            ) : null}

            <View style={styles.sectionHead}>
              <Text style={styles.sectionTitle}>أحدث الإعلانات</Text>
              <Text style={styles.sectionSub}>{countAr(total, ADS)}</Text>
            </View>
            {latest.length ? grid : (
              <View style={styles.center}>
                <Text style={styles.centerText}>لسه مفيش إعلانات منشورة</Text>
              </View>
            )}
          </View>
        ) : null}
      </ScrollView>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.navy },
  header: {
    backgroundColor: colors.navy,
    paddingHorizontal: space(4),
    paddingBottom: space(4),
    borderBottomLeftRadius: radius.lg,
    borderBottomRightRadius: radius.lg,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: space(2.5), paddingTop: space(2) },
  mark: {
    width: 38,
    height: 38,
    borderRadius: radius.md,
    backgroundColor: colors.gold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  markLetter: { fontFamily: fonts.bold, fontSize: 20, color: colors.navy, marginTop: -2 },
  brandText: { flex: 1 },
  brand: { fontFamily: fonts.bold, fontSize: 18, color: colors.cream, textAlign: 'right' },
  tagline: { fontFamily: fonts.regular, fontSize: 11, color: '#B9C8DA', textAlign: 'right', marginTop: 2 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2),
    backgroundColor: colors.cream,
    borderRadius: radius.pill,
    paddingHorizontal: space(3.5),
    height: 44,
    marginTop: space(3.5),
  },
  searchInput: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 13,
    color: colors.ink,
    textAlign: 'right',
    paddingVertical: 0,
  },
  bodyWrap: { flex: 1, minWidth: 0, width: '100%', overflow: 'hidden' },
  body: { flex: 1, backgroundColor: colors.cream },
  bodyContent: { paddingBottom: space(6) },
  section: { marginTop: space(4) },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space(4),
    marginTop: space(4),
    marginBottom: space(2.5),
  },
  sectionTitle: { fontFamily: fonts.bold, fontSize: 15, color: colors.navy },
  sectionSub: { fontFamily: fonts.medium, fontSize: 11, color: colors.muted },
  featuredRow: { paddingHorizontal: space(4), gap: GAP },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: GAP,
    paddingHorizontal: space(4),
  },
  center: { alignItems: 'center', justifyContent: 'center', paddingVertical: space(12), gap: space(2) },
  centerText: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: 'center' },
  retry: {
    marginTop: space(2),
    backgroundColor: colors.navy,
    borderRadius: radius.pill,
    paddingHorizontal: space(5),
    paddingVertical: space(2.5),
  },
  retryText: { fontFamily: fonts.medium, fontSize: 13, color: colors.cream },
});
