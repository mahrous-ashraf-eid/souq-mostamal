import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ListingCard } from '../../components/ListingCard';
import { fetchListings, fetchMeta, isSuperseded, readPrivate, saveSearch, type Category, type Listing, type Query } from '../../src/api';
import { SAVE_LABEL, SAVED_TEXT, SAVE_FAILED, SAVE_LABEL_HINT, routeToQuery, queryToSaved } from '../../src/saved-searches-view';
import { ADS, countAr } from '../../src/arabic-count';
import { colors, fonts, radius, space } from '../../src/theme';

type Sort = NonNullable<Query['sort']>;

const SORTS: { key: Sort; label: string }[] = [
  { key: 'newest', label: 'الأحدث' },
  { key: 'price_asc', label: 'الأرخص' },
  { key: 'price_desc', label: 'الأغلى' },
  { key: 'views', label: 'الأكثر مشاهدة' },
];

// Browse: the filter screen. Every chip is filled from GET /api/meta and every result from
// GET /api/listings, so the filters can never offer something the server would ignore. Nothing on
// this screen is mocked, and a filter that returns nothing says so instead of showing a stale page.
export default function BrowseScreen() {
  const router = useRouter();

  const [categories, setCategories] = useState<Category[]>([]);
  const [governorates, setGovernorates] = useState<string[]>([]);
  const [metaFailed, setMetaFailed] = useState(false);

  const [category, setCategory] = useState<number | null>(null);
  const [governorate, setGovernorate] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>('newest');
  // The words typed in the search box. They are applied on submit, not on every keystroke: a request per letter
  // would race the results it is trying to replace.
  const [q, setQ] = useState('');
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveLabel, setSaveLabel] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const params = useLocalSearchParams<{ q?: string; category?: string; governorate?: string; sort?: string }>();

  const [items, setItems] = useState<Listing[]>([]);
  const [count, setCount] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A slow page-1 answer must never overwrite a newer filter's results.
  const requestId = useRef(0);

  useEffect(() => {
    let alive = true;
    fetchMeta()
      .then((m) => {
        if (!alive) return;
        setCategories(m.categories ?? []);
        setGovernorates(m.governorates ?? []);
        setMetaFailed(!(m.categories && m.categories.length));
      })
      .catch(() => alive && setMetaFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  // A saved search opens this screen with its filters in the route. Reading them here is what makes «شغّل البحث»
  // a real filtered search instead of a plain browse page.
  useEffect(() => {
    const next = routeToQuery(params as Record<string, string | undefined>);
    setQ(next.q ?? '');
    setCategory(next.category ?? null);
    setGovernorate(next.governorate ?? null);
    setSort((next.sort as Sort) || 'newest');
  }, [params.q, params.category, params.governorate, params.sort]);

  const query = useCallback(
    (nextPage: number): Query => ({
      sort,
      page: nextPage,
      ...(q.trim() ? { q: q.trim() } : {}),
      ...(category ? { category } : {}),
      ...(governorate ? { governorate } : {}),
    }),
    [sort, category, governorate, q],
  );

  const load = useCallback(
    async (nextPage: number, mode: 'replace' | 'append') => {
      const id = ++requestId.current;
      if (mode === 'replace') {
        setLoading(true);
        setError(null);
      } else {
        setLoadingMore(true);
      }
      try {
        const data = await fetchListings(query(nextPage));
        if (id !== requestId.current) return;
        setItems((old) => (mode === 'append' ? [...old, ...data.listings] : data.listings));
        setCount(data.count);
        setPage(data.page);
        setPages(data.pages);
      } catch {
        if (id !== requestId.current) return;
        if (mode === 'replace') setItems([]);
        setError('مش قادرين نجيب الإعلانات دلوقتي. اتأكد من النت وجرّب تاني.');
      } finally {
        if (id === requestId.current) {
          setLoading(false);
          setLoadingMore(false);
          setRefreshing(false);
        }
      }
    },
    [query],
  );

  // Every filter change starts again from page 1.
  useEffect(() => {
    void load(1, 'replace');
  }, [load]);

  const clearFilters = () => {
    setCategory(null);
    setGovernorate(null);
    setSort('newest');
    setQ('');
  };

  const hasFilters = category !== null || governorate !== null || sort !== 'newest' || q.trim() !== '';

  const doSave = async () => {
    if (!saveLabel.trim() || saveBusy) return;
    setSaveBusy(true);
    try {
      await readPrivate(() => saveSearch(saveLabel.trim(), queryToSaved({ q: q.trim(), category, governorate, sort })));
      setSaveOpen(false);
      setSaveLabel('');
      setSaveNotice(SAVED_TEXT);
    } catch (e) {
      if (!isSuperseded(e)) setSaveNotice(SAVE_FAILED);
    } finally {
      setSaveBusy(false);
    }
  };

  const header = (
    <View>
      <View style={styles.searchRow}>
        {/* the input sits in its own flex box: with flex:1 on the TextInput itself the row grew past the
            screen and pushed the two buttons off the left edge */}
        <View style={styles.searchField}>
          <TextInput
            value={q}
            onChangeText={setQ}
            onSubmitEditing={() => void load(1, 'replace')}
            returnKeyType="search"
            placeholder="دوّر على إعلان…"
            placeholderTextColor={colors.muted}
            style={styles.searchInput}
            accessibilityLabel="بحث"
            testID="browse-q"
          />
        </View>
        <Pressable
          onPress={() => void load(1, 'replace')}
          accessibilityRole="button"
          accessibilityLabel="ابحث"
          testID="browse-search-go"
          style={({ pressed }) => [styles.searchBtn, pressed ? styles.pressed : null]}
        >
          <Ionicons name="search" size={17} color={colors.cream} />
        </Pressable>
        <Pressable
          onPress={() => setSaveOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={SAVE_LABEL}
          testID="browse-save-search"
          style={({ pressed }) => [styles.saveBtn, pressed ? styles.pressed : null]}
        >
          <Ionicons name="bookmark-outline" size={16} color={colors.navy} />
          <Text style={styles.saveBtnText}>{SAVE_LABEL}</Text>
        </Pressable>
      </View>
      {saveNotice ? <Text style={styles.saveNotice} testID="browse-save-notice">{saveNotice}</Text> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
        <Chip label="الكل" active={category === null} onPress={() => setCategory(null)} />
        {categories.map((c) => (
          <Chip
            key={c.id}
            label={c.name_ar}
            active={category === c.id}
            onPress={() => setCategory(category === c.id ? null : c.id)}
          />
        ))}
      </ScrollView>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
        <Chip label="كل المحافظات" active={governorate === null} onPress={() => setGovernorate(null)} />
        {governorates.map((g) => (
          <Chip
            key={g}
            label={g}
            active={governorate === g}
            onPress={() => setGovernorate(governorate === g ? null : g)}
          />
        ))}
      </ScrollView>

      <View style={styles.sortRow}>
        {SORTS.map((s) => (
          <Pressable
            key={s.key}
            onPress={() => setSort(s.key)}
            accessibilityRole="button"
            accessibilityState={{ selected: sort === s.key }}
            style={({ pressed }) => [styles.sortBtn, sort === s.key ? styles.sortBtnOn : null, pressed ? styles.pressed : null]}
          >
            <Text style={[styles.sortText, sort === s.key ? styles.sortTextOn : null]}>{s.label}</Text>
          </Pressable>
        ))}
      </View>

      {!loading && !error ? (
        <Text style={styles.count} testID="browse-count">
          {countAr(count, ADS)}
        </Text>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.headerText}>تصفح</Text>
      </View>

      {/* The filters are outside the branch below on purpose: a load used to replace the whole screen, which
          unmounted the search box while the person was still typing in it. */}
      {header}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.navy} />
          <Text style={styles.centerNote}>بنجيب الإعلانات…</Text>
        </View>
      ) : error ? (
        <View style={styles.center} testID="browse-error">
          <View style={styles.circle}>
            <Ionicons name="cloud-offline-outline" size={30} color={colors.navy} />
          </View>
          <Text style={styles.centerTitle}>{error}</Text>
          <Pressable
            onPress={() => void load(1, 'replace')}
            accessibilityRole="button"
            style={({ pressed }) => [styles.primaryBtn, pressed ? styles.pressed : null]}
          >
            <Text style={styles.primaryText}>جرّب تاني</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          testID="browse-list"
          data={items}
          keyExtractor={(item) => String(item.id)}
          numColumns={2}
          columnWrapperStyle={styles.column}
          contentContainerStyle={styles.listBody}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void load(1, 'replace');
              }}
              tintColor={colors.navy}
            />
          }
          renderItem={({ item }) => (
            <ListingCard listing={item} onPress={() => router.push(`/listing/${item.id}`)} />
          )}
          ListEmptyComponent={
            <View style={styles.center} testID="browse-empty">
              <View style={styles.circle}>
                <Ionicons name="search-outline" size={30} color={colors.navy} />
              </View>
              <Text style={styles.centerTitle}>
                {metaFailed ? 'مش قادرين نجيب الأقسام دلوقتي. اسحب لتحت وجرّب تاني.' : 'مفيش إعلانات بالفلاتر دي'}
              </Text>
              {hasFilters ? (
                <Pressable
                  onPress={clearFilters}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.primaryBtn, pressed ? styles.pressed : null]}
                >
                  <Text style={styles.primaryText}>امسح الفلاتر</Text>
                </Pressable>
              ) : null}
            </View>
          }
          ListFooterComponent={
            items.length > 0 && page < pages ? (
              <Pressable
                onPress={() => void load(page + 1, 'append')}
                disabled={loadingMore}
                accessibilityRole="button"
                style={({ pressed }) => [styles.moreBtn, pressed || loadingMore ? styles.pressed : null]}
              >
                {loadingMore ? (
                  <ActivityIndicator color={colors.navy} />
                ) : (
                  <Text style={styles.moreText}>شوف إعلانات أكتر</Text>
                )}
              </Pressable>
            ) : undefined
          }
        />
      )}
      <Modal visible={saveOpen} transparent animationType="fade" onRequestClose={() => setSaveOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard} testID="browse-save-modal">
            <Text style={styles.modalTitle}>{SAVE_LABEL}</Text>
            <Text style={styles.modalHint}>{SAVE_LABEL_HINT}</Text>
            <TextInput
              value={saveLabel}
              onChangeText={setSaveLabel}
              placeholder="مثال: تليفزيونات القاهرة"
              placeholderTextColor={colors.muted}
              style={styles.modalInput}
              accessibilityLabel={SAVE_LABEL}
              testID="browse-save-label"
            />
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => void doSave()}
                disabled={saveBusy || !saveLabel.trim()}
                accessibilityRole="button"
                testID="browse-save-confirm"
                style={({ pressed }) => [styles.modalPrimary, pressed ? styles.pressed : null, saveBusy || !saveLabel.trim() ? styles.btnOff : null]}
              >
                {saveBusy ? <ActivityIndicator color={colors.cream} /> : <Text style={styles.modalPrimaryText}>احفظ</Text>}
              </Pressable>
              <Pressable
                onPress={() => setSaveOpen(false)}
                disabled={saveBusy}
                accessibilityRole="button"
                testID="browse-save-cancel"
                style={({ pressed }) => [styles.modalGhost, pressed ? styles.pressed : null]}
              >
                <Text style={styles.modalGhostText}>إلغاء</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [styles.chip, active ? styles.chipOn : null, pressed ? styles.pressed : null]}
    >
      <Text style={[styles.chipText, active ? styles.chipTextOn : null]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  searchRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: space(2), paddingHorizontal: space(4), paddingTop: space(3) },
  searchField: { flex: 1, minWidth: 0 },
  searchInput: {
    width: '100%',
    minHeight: 44,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
    paddingHorizontal: space(4),
    fontFamily: fonts.regular,
    fontSize: 13,
    color: colors.ink,
    textAlign: 'right',
  },
  searchBtn: { width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.navy, alignItems: 'center', justifyContent: 'center' },
  saveBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    minHeight: 44,
    paddingHorizontal: space(3),
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.gold,
    backgroundColor: colors.goldSoft,
  },
  saveBtnText: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.navy },
  saveNotice: { fontFamily: fonts.medium, fontSize: 12, color: colors.navy, backgroundColor: colors.goldSoft, marginHorizontal: space(4), marginTop: space(2), paddingVertical: space(2), paddingHorizontal: space(3), borderRadius: radius.sm, textAlign: 'center' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(12,26,43,0.55)', alignItems: 'center', justifyContent: 'center', padding: space(5) },
  modalCard: { width: '100%', backgroundColor: colors.card, borderRadius: radius.lg, padding: space(4), gap: space(2) },
  modalTitle: { fontFamily: fonts.bold, fontSize: 15, color: colors.navy, textAlign: 'right' },
  modalHint: { fontFamily: fonts.regular, fontSize: 11.5, lineHeight: 19, color: colors.muted, textAlign: 'right' },
  modalInput: { minHeight: 46, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, paddingHorizontal: space(3), fontFamily: fonts.regular, fontSize: 13, color: colors.ink, textAlign: 'right' },
  modalActions: { flexDirection: 'row-reverse', gap: space(2), marginTop: space(1) },
  modalPrimary: { flex: 1, minHeight: 46, borderRadius: radius.md, backgroundColor: colors.navy, alignItems: 'center', justifyContent: 'center' },
  modalPrimaryText: { fontFamily: fonts.bold, fontSize: 14, color: colors.cream },
  modalGhost: { flex: 1, minHeight: 46, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  modalGhostText: { fontFamily: fonts.bold, fontSize: 14, color: colors.navy },
  btnOff: { opacity: 0.5 },
  safe: { flex: 1, backgroundColor: colors.cream },
  header: { backgroundColor: colors.navy, paddingHorizontal: space(4), paddingVertical: space(4) },
  headerText: { fontFamily: fonts.bold, fontSize: 18, color: colors.cream, textAlign: 'right' },
  listBody: { paddingBottom: space(8) },
  chipRow: { paddingHorizontal: space(4), paddingTop: space(3), gap: space(2), flexDirection: 'row' },
  chip: {
    paddingHorizontal: space(3.5), paddingVertical: space(2), borderRadius: radius.pill,
    backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line,
  },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontFamily: fonts.medium, fontSize: 12.5, color: colors.ink },
  chipTextOn: { color: colors.cream },
  sortRow: { flexDirection: 'row', gap: space(2), paddingHorizontal: space(4), paddingTop: space(3) },
  sortBtn: {
    flex: 1, paddingVertical: space(2), borderRadius: radius.sm, alignItems: 'center',
    backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line,
  },
  sortBtnOn: { backgroundColor: colors.goldSoft, borderColor: colors.gold },
  sortText: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.muted },
  sortTextOn: { color: colors.navy },
  count: {
    fontFamily: fonts.regular, fontSize: 12, color: colors.muted, textAlign: 'right',
    paddingHorizontal: space(4), paddingTop: space(3),
  },
  // the cards carry their own 48% basis (same card the Home grid uses), so the row only adds the
  // gap and the page padding; wrapping them in a flex cell is what squeezed the image and clipped
  // the price line.
  column: { paddingHorizontal: space(3), gap: space(2) },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6), gap: space(3) },
  centerTitle: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink, textAlign: 'center', lineHeight: 24 },
  centerNote: { fontFamily: fonts.regular, fontSize: 12.5, color: colors.muted },
  circle: {
    width: 72, height: 72, borderRadius: radius.pill, backgroundColor: colors.goldSoft,
    alignItems: 'center', justifyContent: 'center',
  },
  primaryBtn: { backgroundColor: colors.navy, paddingHorizontal: space(6), paddingVertical: space(3), borderRadius: radius.md },
  primaryText: { fontFamily: fonts.bold, fontSize: 13, color: colors.cream },
  moreBtn: {
    marginHorizontal: space(4), marginTop: space(4), paddingVertical: space(3), borderRadius: radius.md,
    backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line, alignItems: 'center',
  },
  moreText: { fontFamily: fonts.bold, fontSize: 13, color: colors.navy },
  pressed: { opacity: 0.75 },
});
