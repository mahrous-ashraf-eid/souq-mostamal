import { Ionicons } from '@expo/vector-icons';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { formatPrice, imageUrl, type Listing } from '../src/api';
import { FavoriteHeart } from './FavoriteHeart';
import { colors, fonts, radius, shadow, space } from '../src/theme';

const Fallback = ({ height }: { height?: number }) => (
  <View style={[styles.image, styles.fallback, height ? { height } : null]}>
    <Ionicons name="image-outline" size={26} color={colors.muted} />
  </View>
);

const Badge = () => (
  <View style={styles.badge}>
    <Text style={styles.badgeText}>مميز</Text>
  </View>
);

export function ListingCard({ listing, onPress }: { listing: Listing; onPress?: () => void }) {
  const uri = imageUrl(listing.image);
  return (
    <Pressable
      style={({ pressed }) => [styles.card, pressed ? styles.cardPressed : null]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${listing.title}، ${formatPrice(listing)}`}
    >
      <View>
        {uri ? <Image source={{ uri }} style={styles.image} resizeMode="cover" /> : <Fallback />}
        {listing.featured ? <Badge /> : null}
        {/* The heart is on every card, signed in or not: the site keeps it and takes the tap to sign-in. */}
        <FavoriteHeart listingId={listing.id} isFavorite={listing.is_favorite} />
      </View>
      <View style={styles.body}>
        <Text style={styles.price} numberOfLines={1}>{formatPrice(listing)}</Text>
        <Text style={styles.title} numberOfLines={2}>{listing.title}</Text>
        <Text style={styles.meta} numberOfLines={1}>
          {listing.governorate}{listing.condition ? ` · ${listing.condition}` : ''}
        </Text>
      </View>
    </Pressable>
  );
}

// One featured card per snap stop. The width comes from the row, so the next card peeks by a
// fixed few pixels and never slices a line of text.
export function FeaturedCard({
  listing,
  width,
  onPress,
}: {
  listing: Listing;
  width: number;
  onPress?: () => void;
}) {
  const uri = imageUrl(listing.image);
  const imageHeight = Math.round(width * 0.52);
  return (
    <Pressable
      style={({ pressed }) => [styles.featured, { width }, pressed ? styles.cardPressed : null]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${listing.title}، ${formatPrice(listing)}`}
    >
      {uri ? (
        <Image source={{ uri }} style={[styles.featuredImage, { height: imageHeight }]} resizeMode="cover" />
      ) : (
        <Fallback height={imageHeight} />
      )}
      <Badge />
      <FavoriteHeart listingId={listing.id} isFavorite={listing.is_favorite} />
      <View style={styles.featuredBody}>
        <Text style={styles.price} numberOfLines={1}>{formatPrice(listing)}</Text>
        <Text style={styles.featuredTitle} numberOfLines={2}>{listing.title}</Text>
        <Text style={styles.meta} numberOfLines={1}>{listing.governorate}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: '48%',
    backgroundColor: colors.card,
    borderRadius: radius.md,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    ...shadow,
  },
  cardPressed: { opacity: 0.85 },
  image: { width: '100%', aspectRatio: 1.38 },
  fallback: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.goldSoft },
  body: { padding: space(2.5) },
  price: { fontFamily: fonts.bold, fontSize: 15, color: colors.navy, textAlign: 'right' },
  title: { fontFamily: fonts.regular, fontSize: 13, color: colors.ink, marginTop: space(1), textAlign: 'right', lineHeight: 22 },
  meta: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, marginTop: space(1), textAlign: 'right' },
  badge: {
    position: 'absolute',
    top: space(2),
    right: space(2),
    backgroundColor: colors.gold,
    borderRadius: radius.pill,
    paddingHorizontal: space(2),
    paddingVertical: space(0.5),
  },
  badgeText: { fontFamily: fonts.medium, fontSize: 10, color: colors.navyDeep },
  featured: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    ...shadow,
  },
  featuredImage: { width: '100%' },
  featuredBody: { padding: space(3), paddingTop: space(2.5) },
  featuredTitle: {
    fontFamily: fonts.regular,
    fontSize: 13.5,
    color: colors.ink,
    marginTop: space(1),
    textAlign: 'right',
    lineHeight: 23,
  },
});
