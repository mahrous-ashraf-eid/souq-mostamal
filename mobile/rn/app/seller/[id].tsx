import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fetchSellerListings, fetchSellerProfile, isSuperseded, readPrivate, type Listing, type Seller, type SellerRating } from '../../src/api';
import { useAuth } from '../../src/auth';
import { ListingCard } from '../../components/ListingCard';
import {
  ACTIVE_ADS_LABEL,
  BACK_LABEL,
  DEALS_LABEL,
  LISTINGS_HEAD,
  LOAD_ERROR,
  MEMBER_SINCE,
  NOT_FOUND,
  NO_LISTINGS,
  NO_RATINGS,
  RATINGS_HEAD,
  SELLER_TITLE,
  TRUSTED_BADGE,
  activityLabel,
  memberSinceLabel,
  ratingCountText,
  responseLabel,
  sellerState,
  starString,
} from '../../src/seller-view';
import { colors, fonts, radius, shadow, space } from '../../src/theme';

// «بروفايل البائع»: who this person is, what they have up right now, and what people said about dealing with them.
// Everything on it comes from the two reads the site uses: /api/users/:id/ratings and /api/listings?seller=:id.
export default function SellerScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { ready, user, unverified, stale } = useAuth();

  const [summary, setSummary] = useState<Seller | null>(null);
  const [ratings, setRatings] = useState<SellerRating[]>([]);
  const [listings, setListings] = useState<Listing[]>([]);
  const [fetching, setFetching] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setFetching(true);
    setError(null);
    try {
      const [profile, ads] = await readPrivate(() => Promise.all([
        fetchSellerProfile(String(id)),
        fetchSellerListings(String(id)).catch(() => [] as Listing[]),
      ]));
      setSummary(profile.summary);
      setRatings(profile.ratings || []);
      setListings(ads);
    } catch (e) {
      if (isSuperseded(e)) return;
      setError(LOAD_ERROR);
    } finally {
      setFetching(false);
    }
  }, [id]);

  // the page is public, so it loads signed out too; only a lost verification holds it back
  useEffect(() => {
    if (ready && !unverified && !stale) void load();
  }, [ready, unverified, stale, load]);

  const state = sellerState({ fetching, error, summary });
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/'));

  const head = (
    <View>
      {state === 'ready' && summary ? (
        <View style={styles.card} testID="seller-summary">
          <View style={styles.identity}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{summary.name.trim().charAt(0)}</Text>
            </View>
            <View style={styles.identityBody}>
              <View style={styles.nameRow}>
                <Text style={styles.name} numberOfLines={1}>{summary.name}</Text>
                {summary.verified ? <Ionicons name="shield-checkmark" size={15} color={colors.navy} /> : null}
                {summary.trusted ? (
                  <View style={styles.trusted}><Text style={styles.trustedText}>{TRUSTED_BADGE}</Text></View>
                ) : null}
              </View>
              <Text style={styles.stars} testID="seller-stars">
                {summary.rating_avg !== null ? `${starString(summary.rating_avg)} ${ratingCountText(summary.rating_avg, summary.rating_count)}` : ratingCountText(null, 0)}
              </Text>
              <View style={styles.metaRow}>
                {responseLabel(summary.response_bucket) ? (
                  <Text style={styles.meta}>{responseLabel(summary.response_bucket)}</Text>
                ) : null}
                {activityLabel(summary.activity) ? (
                  <Text style={[styles.meta, summary.activity === 'online' ? styles.online : null]}>{activityLabel(summary.activity)}</Text>
                ) : null}
              </View>
              <Text style={styles.meta} numberOfLines={2}>
                {[summary.governorate || '', DEALS_LABEL(summary.deals_completed), ACTIVE_ADS_LABEL(summary.active_listings),
                  memberSinceLabel(summary.member_since) ? MEMBER_SINCE(memberSinceLabel(summary.member_since)) : ''].filter(Boolean).join(' · ')}
              </Text>
            </View>
          </View>
        </View>
      ) : null}

      {state === 'ready' ? <Text style={styles.sectionTitle}>{LISTINGS_HEAD(listings.length)}</Text> : null}
      {state === 'ready' && listings.length === 0 ? (
        <View style={styles.emptyBox} testID="seller-no-listings"><Text style={styles.emptyText}>{NO_LISTINGS}</Text></View>
      ) : null}
    </View>
  );

  const foot = (
    <View>
      {state === 'ready' ? <Text style={styles.sectionTitle}>{RATINGS_HEAD(ratings.length)}</Text> : null}
      {state === 'ready' && ratings.length === 0 ? (
        <View style={styles.emptyBox} testID="seller-no-ratings"><Text style={styles.emptyText}>{NO_RATINGS}</Text></View>
      ) : null}
      {state === 'ready' ? ratings.map((r, i) => (
        <View key={`${r.created_at}-${i}`} style={styles.rating} testID={`seller-rating-${i}`}>
          <View style={styles.ratingHead}>
            <Text style={styles.ratingStars}>{starString(r.stars)}</Text>
            <Text style={styles.ratingName} numberOfLines={1}>{r.rater_name}</Text>
          </View>
          {r.comment ? <Text style={styles.ratingComment}>{r.comment}</Text> : null}
        </View>
      )) : null}
      <View style={{ height: space(6) }} />
    </View>
  );

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.topBar}>
        <Pressable onPress={goBack} hitSlop={12} accessibilityRole="button" accessibilityLabel={BACK_LABEL} testID="seller-back">
          <Ionicons name="chevron-forward" size={22} color={colors.cream} />
        </Pressable>
        <Text style={styles.topTitle}>{SELLER_TITLE}</Text>
        <View style={styles.topSpacer} />
      </View>

      {state === 'loading' ? (
        <View style={styles.center} testID="seller-loading"><ActivityIndicator color={colors.navy} /></View>
      ) : state === 'error' ? (
        <View style={styles.center} testID="seller-error">
          <Text style={styles.emptyText}>{error || LOAD_ERROR}</Text>
          <Pressable style={styles.retry} onPress={() => void load()} accessibilityRole="button" testID="seller-retry">
            <Text style={styles.retryText}>جرّب تاني</Text>
          </Pressable>
        </View>
      ) : state === 'notfound' ? (
        <View style={styles.center} testID="seller-notfound"><Text style={styles.emptyText}>{NOT_FOUND}</Text></View>
      ) : (
        <FlatList
          testID="seller-list"
          data={listings}
          keyExtractor={(l) => String(l.id)}
          numColumns={2}
          columnWrapperStyle={styles.row}
          contentContainerStyle={styles.listBody}
          ListHeaderComponent={head}
          ListFooterComponent={foot}
          renderItem={({ item }) => (
            <ListingCard listing={item} onPress={() => router.push(`/listing/${item.id}` as never)} />
          )}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.cream },
  topBar: {
    flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: colors.navy, paddingHorizontal: space(4), paddingVertical: space(3),
  },
  topTitle: { fontFamily: fonts.bold, fontSize: 15, color: colors.cream },
  topSpacer: { width: 22 },
  listBody: { padding: space(3) },
  row: { justifyContent: 'space-between', gap: space(3), marginBottom: space(3) },
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: space(3), borderWidth: 1, borderColor: colors.line, ...shadow },
  identity: { flexDirection: 'row-reverse', alignItems: 'flex-start', gap: space(3) },
  avatar: { width: 52, height: 52, borderRadius: radius.pill, backgroundColor: colors.goldSoft, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: fonts.bold, fontSize: 20, color: colors.navy },
  identityBody: { flex: 1 },
  nameRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: space(1.5) },
  name: { fontFamily: fonts.bold, fontSize: 15.5, color: colors.ink, maxWidth: '65%' },
  trusted: { backgroundColor: colors.navy, borderRadius: radius.pill, paddingHorizontal: space(2), paddingVertical: space(0.5) },
  trustedText: { fontFamily: fonts.medium, fontSize: 9.5, color: colors.cream },
  stars: { fontFamily: fonts.medium, fontSize: 13, color: colors.gold, marginTop: space(1) },
  metaRow: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: space(2), marginTop: space(1) },
  meta: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.muted, textAlign: 'right', marginTop: space(1) },
  online: { color: '#16a34a', fontFamily: fonts.medium },
  verified: { fontFamily: fonts.medium, fontSize: 10.5, color: colors.navy, marginTop: space(1) },
  sectionTitle: { fontFamily: fonts.bold, fontSize: 14, color: colors.navy, textAlign: 'right', marginTop: space(4), marginBottom: space(2) },
  emptyBox: { backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, padding: space(4) },
  emptyText: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: 'center' },
  rating: { backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, padding: space(3), marginBottom: space(2) },
  ratingHead: { flexDirection: 'row-reverse', alignItems: 'center', gap: space(2) },
  ratingStars: { fontFamily: fonts.medium, fontSize: 13, color: colors.gold },
  ratingName: { fontFamily: fonts.bold, fontSize: 12.5, color: colors.ink, maxWidth: '60%' },
  ratingComment: { fontFamily: fonts.regular, fontSize: 12.5, color: colors.ink, textAlign: 'right', marginTop: space(1.5), lineHeight: 22 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6), gap: space(3) },
  retry: { backgroundColor: colors.navy, borderRadius: radius.md, paddingHorizontal: space(5), paddingVertical: space(2.5) },
  retryText: { fontFamily: fonts.medium, fontSize: 13, color: colors.cream },
});
