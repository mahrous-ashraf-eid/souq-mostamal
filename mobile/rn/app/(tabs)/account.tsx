import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../../src/auth';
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
  const { ready, user, phone, signOut, needsName } = useAuth();
  const [busy, setBusy] = useState(false);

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
        ) : !user ? (
          <View style={styles.card}>
            <View style={styles.circle}>
              <Ionicons name="person-outline" size={30} color={colors.navy} />
            </View>
            <Text style={styles.cardTitle}>مسجلتش دخول</Text>
            <Text style={styles.cardNote}>
              سجل دخولك برقم الموبايل عشان تحفظ إعلاناتك وتتكلم مع البائعين.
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
                  <Text style={styles.rowValue}>{user.verified ? 'متأكد' : 'مش متأكد'}</Text>
                  <Text style={styles.rowLabel}>الرقم</Text>
                </View>
                {memberSince(user.member_since) ? (
                  <View style={styles.row}>
                    <Text style={styles.rowValue}>{memberSince(user.member_since)}</Text>
                    <Text style={styles.rowLabel}>معانا من</Text>
                  </View>
                ) : null}
                <View style={styles.row}>
                  <Text style={styles.rowValue}>{user.deals_completed || 0}</Text>
                  <Text style={styles.rowLabel}>صفقات مكتملة</Text>
                </View>
              </View>
            </View>

            <View style={styles.note}>
              <Ionicons name="construct-outline" size={16} color={colors.muted} />
              <Text style={styles.noteText}>
                إعلاناتي والشات والعروض لسه مش في التطبيق. الحساب شغال، والشاشات دي جاية في الخطوات اللي بعدها.
              </Text>
            </View>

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
