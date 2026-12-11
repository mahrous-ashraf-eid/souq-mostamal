import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../../src/auth';
import { DEALS, countAr } from '../../src/arabic-count';
import { unreadBadge } from '../../src/notifications-view';
import { verifyLabel } from '../../src/verify-view';
import { useUnread } from '../../src/unread-store';
import SessionRetry from '../../components/SessionRetry';
import { colors, fonts, radius, shadow, space } from '../../src/theme';

const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

// "2026-12-09 14:00:00" → "9 ديسمبر 2026" (the date the server sent, no clock maths).
function memberSince(raw?: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw || '');
  if (!m) return '';
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] || ''} ${m[1]}`.trim();
}

export default function AccountScreen() {
  const router = useRouter();
  const { ready, user, phone, signOut, needsName, unverified, stale } = useAuth();
  const [busy, setBusy] = useState(false);
  const unread = useUnread();
  const badge = unreadBadge(unread);

  const doSignOut = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await signOut();
    } catch {
      // the app has already forgotten the session either way
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.headerText}>حسابي</Text>
      </View>

      <ScrollView contentContainerStyle={styles.body}>
        {!ready ? (
          <ActivityIndicator style={{ marginTop: space(10) }} color={colors.navy} />
        ) : unverified || stale ? (
          // A stored session the server has not confirmed, or one that lost its verification mid-use: not a
          // sign-out, and nothing private on screen while the app cannot confirm who is asking.
          <SessionRetry testID="account-unverified" />
        ) : !user ? (
          <View style={styles.card}>
            <View style={styles.circle}>
              <Ionicons name="person-outline" size={30} color={colors.navy} />
            </View>
            <Text style={styles.cardTitle}>مسجلتش دخول</Text>
            <Text style={styles.cardNote}>
              سجل دخولك برقم الموبايل عشان تكلم البائعين وتتابع عروضك.
            </Text>
            <Pressable style={styles.primaryBtn} onPress={() => router.push('/login')} accessibilityRole="button">
              <Text style={styles.primaryText}>تسجيل الدخول</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <View style={styles.card}>
              <View style={styles.circle}>
                <Text style={styles.initial}>{(user.name.trim()[0] || '؟').toUpperCase()}</Text>
              </View>
              {needsName ? (
                <Pressable onPress={() => router.push('/login')} accessibilityRole="button">
                  <Text style={styles.cardTitle}>كمّل اسمك</Text>
                  <Text style={styles.cardNote}>محتاجين اسمك عشان يظهر للمشتري.</Text>
                </Pressable>
              ) : (
                <Text style={styles.cardTitle}>{user.name}</Text>
              )}
              <View style={styles.rows}>
                {phone ? (
                  <View style={styles.row}>
                    <Text style={styles.rowValue}>+20 {phone.replace(/^0/, '')}</Text>
                    <Text style={styles.rowLabel}>الموبايل</Text>
                  </View>
                ) : null}
                <View style={styles.row}>
                  <Text style={styles.rowValue} testID="account-verify-word">{verifyLabel(user.verified)}</Text>
                  <Text style={styles.rowLabel}>الرقم</Text>
                </View>
                {memberSince(user.member_since) ? (
                  <View style={styles.row}>
                    <Text style={styles.rowValue}>{memberSince(user.member_since)}</Text>
                    <Text style={styles.rowLabel}>معانا من</Text>
                  </View>
                ) : null}
                <View style={styles.row}>
                  <Text style={styles.rowValue} testID="account-deals">{countAr(user.deals_completed || 0, DEALS)}</Text>
                  <Text style={styles.rowLabel}>الصفقات</Text>
                </View>
              </View>
            </View>

            <Pressable
              style={({ pressed }) => [styles.linkRow, pressed ? { opacity: 0.75 } : null]}
              onPress={() => router.push('/verify-phone')}
              accessibilityRole="button"
              accessibilityLabel={user.verified ? 'تحقق الموبايل، موثّق' : 'تحقق الموبايل، مش موثّق'}
              testID="account-verify-link"
            >
              <Ionicons name="chevron-back" size={18} color={colors.muted} />
              <Text style={styles.linkText}>تحقق الموبايل</Text>
              <Text style={styles.linkValue} testID="account-verify-state">{verifyLabel(user.verified)}</Text>
              <Ionicons name="shield-checkmark-outline" size={18} color={user.verified ? colors.navy : colors.muted} style={{ marginLeft: 'auto' }} />
            </Pressable>

            <Pressable
              style={({ pressed }) => [styles.linkRow, pressed ? { opacity: 0.75 } : null]}
              onPress={() => router.push('/notifications')}
              accessibilityRole="button"
              accessibilityLabel={badge ? `الإشعارات، ${unread} غير مقروء` : 'الإشعارات'}
              testID="account-notifications-link"
            >
              <Ionicons name="chevron-back" size={18} color={colors.muted} />
              <Text style={styles.linkText}>الإشعارات</Text>
              {badge ? (
                <View style={styles.badge} testID="account-notifications-badge">
                  <Text style={styles.badgeText}>{badge}</Text>
                </View>
              ) : null}
              <Ionicons name="notifications-outline" size={18} color={colors.navy} style={{ marginLeft: 'auto' }} />
            </Pressable>

            <Pressable
              style={({ pressed }) => [styles.linkRow, pressed ? { opacity: 0.75 } : null]}
              onPress={() => router.push('/favorites')}
              accessibilityRole="button"
              accessibilityLabel="المفضلة"
              testID="account-favorites-link"
            >
              <Ionicons name="chevron-back" size={18} color={colors.muted} />
              <Text style={styles.linkText}>المفضلة</Text>
              <Ionicons name="heart-outline" size={18} color={colors.navy} style={{ marginLeft: 'auto' }} />
            </Pressable>

            <Pressable
              style={({ pressed }) => [styles.linkRow, pressed ? { opacity: 0.75 } : null]}
              onPress={() => router.push('/saved-searches')}
              accessibilityRole="button"
              accessibilityLabel="بحوث محفوظة"
              testID="account-searches-link"
            >
              <Ionicons name="chevron-back" size={18} color={colors.muted} />
              <Text style={styles.linkText}>بحوث محفوظة</Text>
              <Ionicons name="bookmark-outline" size={18} color={colors.navy} style={{ marginLeft: 'auto' }} />
            </Pressable>

            <Pressable
              style={({ pressed }) => [styles.linkRow, pressed ? { opacity: 0.75 } : null]}
              onPress={() => router.push('/wanted')}
              accessibilityRole="button"
              accessibilityLabel="اطلبها، طلبات الناس"
              testID="account-wanted-link"
            >
              <Ionicons name="chevron-back" size={18} color={colors.muted} />
              <Text style={styles.linkText}>اطلبها</Text>
              <Ionicons name="megaphone-outline" size={18} color={colors.navy} style={{ marginLeft: 'auto' }} />
            </Pressable>

            <Pressable
              style={({ pressed }) => [styles.linkRow, pressed ? { opacity: 0.75 } : null]}
              onPress={() => router.push('/offers')}
              accessibilityRole="button"
              accessibilityLabel="عروضي"
              testID="account-offers-link"
            >
              <Ionicons name="chevron-back" size={18} color={colors.muted} />
              <Text style={styles.linkText}>عروضي</Text>
              <Ionicons name="swap-horizontal-outline" size={18} color={colors.navy} style={{ marginLeft: 'auto' }} />
            </Pressable>

            <Pressable
              style={({ pressed }) => [styles.linkRow, pressed ? { opacity: 0.75 } : null]}
              onPress={() => router.push('/my-listings')}
              accessibilityRole="button"
              accessibilityLabel="إعلاناتي"
              testID="account-listings-link"
            >
              <Ionicons name="chevron-back" size={18} color={colors.muted} />
              <Text style={styles.linkText}>إعلاناتي</Text>
              <Ionicons name="pricetags-outline" size={18} color={colors.navy} style={{ marginLeft: 'auto' }} />
            </Pressable>

            <Pressable
              style={[styles.outlineBtn, busy && { opacity: 0.5 }]}
              onPress={doSignOut}
              disabled={busy}
              accessibilityRole="button"
            >
              {busy ? <ActivityIndicator color={colors.danger} /> : <Text style={styles.outlineText}>تسجيل الخروج</Text>}
            </Pressable>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  badge: {
    minWidth: 22,
    paddingHorizontal: 6,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.gold,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: space(2),
  },
  badgeText: { fontFamily: fonts.bold, fontSize: 11.5, color: colors.navy },
  safe: { flex: 1, backgroundColor: colors.cream },
  header: { backgroundColor: colors.navy, paddingHorizontal: space(4), paddingVertical: space(4) },
  headerText: { fontFamily: fonts.bold, fontSize: 18, color: colors.cream, textAlign: 'right' },
  body: { padding: space(4), paddingBottom: space(10), flexGrow: 1 },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: space(5),
    alignItems: 'center',
    ...shadow,
  },
  circle: {
    width: 68,
    height: 68,
    borderRadius: radius.pill,
    backgroundColor: colors.goldSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space(3),
  },
  initial: { fontFamily: fonts.bold, fontSize: 26, color: colors.navy },
  cardTitle: { fontFamily: fonts.bold, fontSize: 16, color: colors.navy, textAlign: 'center', marginTop: space(1) },
  cardNote: {
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 21,
    color: colors.muted,
    textAlign: 'center',
    marginTop: space(2),
  },
  rows: { alignSelf: 'stretch', marginTop: space(4), borderTopWidth: 1, borderTopColor: colors.line },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: space(3),
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  rowLabel: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
  rowValue: { fontFamily: fonts.medium, fontSize: 13, color: colors.ink },
  primaryBtn: {
    marginTop: space(4),
    alignSelf: 'stretch',
    backgroundColor: colors.navy,
    borderRadius: radius.md,
    paddingVertical: space(4),
    alignItems: 'center',
    minHeight: 52,
    justifyContent: 'center',
  },
  primaryText: { fontFamily: fonts.bold, fontSize: 15, color: colors.cream },
  outlineBtn: {
    marginTop: space(5),
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.danger,
    paddingVertical: space(4),
    alignItems: 'center',
    minHeight: 52,
    justifyContent: 'center',
  },
  outlineText: { fontFamily: fonts.bold, fontSize: 14, color: colors.danger },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2),
    marginTop: space(4),
    backgroundColor: colors.card,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: space(4),
    minHeight: 52,
  },
  linkText: { fontFamily: fonts.bold, fontSize: 14, color: colors.navy },
  linkValue: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.muted },
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space(2),
    marginTop: space(4),
    padding: space(3),
    backgroundColor: colors.goldSoft,
    borderRadius: radius.sm,
  },
  noteText: { flex: 1, fontFamily: fonts.regular, fontSize: 11, lineHeight: 19, color: colors.navy, textAlign: 'right' },
});
