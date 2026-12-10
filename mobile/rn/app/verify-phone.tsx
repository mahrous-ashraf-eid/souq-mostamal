import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { confirmPhoneVerify, isSuperseded, readPrivate, startPhoneVerify } from '../src/api';
import { useAuth } from '../src/auth';
import {
  ALREADY_VERIFIED,
  BAD_CODE,
  CANCEL_LABEL,
  CODE_LABEL,
  CONFIRM_LABEL,
  OK_TEXT,
  SIGNED_OUT_TEXT,
  START_FAILED,
  VERIFIED_BADGE,
  VERIFY_CTA,
  VERIFY_DEMO_NOTE,
  VERIFY_DEMO_TAG,
  VERIFY_HINT,
  VERIFY_TITLE,
  cleanCode,
  codeComplete,
  confirmDisabled,
  confirmError,
  expiresText,
  phoneShown,
  startError,
  verifyState,
} from '../src/verify-view';
import { colors, fonts, radius, shadow, space } from '../src/theme';

// «تحقق الموبايل»: the same three faces the site shows in «حسابي» - ask for a code, type the code, or the badge.
// The demo build shows the code on screen and says so, exactly like the web does.
export default function VerifyPhoneScreen() {
  const router = useRouter();
  const { ready, user, phone, unverified, stale, refresh } = useAuth();

  const [started, setStarted] = useState(false);
  const [demoCode, setDemoCode] = useState<string | null>(null);
  const [expires, setExpires] = useState<number>(0);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'bad' } | null>(null);
  const inFlight = useRef(false);

  useEffect(() => () => { inFlight.current = false; }, []);

  const state = verifyState({ hasUser: !!user, verified: !!user?.verified, started });

  const start = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const r = await readPrivate(startPhoneVerify);
      setStarted(true);
      setDemoCode(r.demo_code ?? null);
      setExpires(r.expires_in_seconds || 0);
      setCode('');
    } catch (e) {
      if (!isSuperseded(e)) setNotice({ text: startError((e as { status?: number }).status || 0) || START_FAILED, tone: 'bad' });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (inFlight.current || !codeComplete(code)) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const r = await readPrivate(() => confirmPhoneVerify(cleanCode(code)));
      if (r?.verified) {
        setNotice({ text: OK_TEXT, tone: 'ok' });
        setStarted(false);
        setDemoCode(null);
        setCode('');
        await refresh();
      } else {
        setNotice({ text: BAD_CODE, tone: 'bad' });
      }
    } catch (e) {
      if (!isSuperseded(e)) setNotice({ text: confirmError((e as { status?: number }).status || 0), tone: 'bad' });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/account'));

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.topBar}>
        <Pressable onPress={goBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="رجوع" testID="verify-back">
          <Ionicons name="chevron-forward" size={22} color={colors.cream} />
        </Pressable>
        <Text style={styles.topTitle}>{VERIFY_TITLE}</Text>
        <View style={styles.topSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.body} testID="verify-body">
        {state === 'signed-out' ? (
          <View style={styles.card} testID="verify-signed-out">
            <Text style={styles.bodyText}>{SIGNED_OUT_TEXT}</Text>
            <Pressable style={styles.primary} onPress={() => router.push('/login')} accessibilityRole="button" testID="verify-login">
              <Text style={styles.primaryText}>تسجيل الدخول</Text>
            </Pressable>
          </View>
        ) : state === 'verified' ? (
          <View style={styles.card} testID="verify-done">
            <View style={styles.badgeRow}>
              <Ionicons name="shield-checkmark" size={20} color={colors.navy} />
              <Text style={styles.badgeText}>{VERIFIED_BADGE}</Text>
            </View>
            {phoneShown(phone) ? <Text style={styles.bodyText} testID="verify-phone">{phoneShown(phone)}</Text> : null}
          </View>
        ) : state === 'start' ? (
          <View style={styles.card} testID="verify-start">
            {phoneShown(phone) ? <Text style={styles.phone} testID="verify-phone">{phoneShown(phone)}</Text> : null}
            <Text style={styles.bodyText}>{VERIFY_HINT}</Text>
            <Pressable
              style={styles.primary}
              onPress={() => void start()}
              disabled={busy}
              accessibilityRole="button"
              accessibilityState={{ disabled: busy, busy }}
              testID="verify-start-btn"
            >
              {busy ? <ActivityIndicator color={colors.cream} /> : <Text style={styles.primaryText}>{VERIFY_CTA}</Text>}
            </Pressable>
          </View>
        ) : (
          <View style={styles.card} testID="verify-code-face">
            {demoCode ? (
              <View style={styles.demoBox} testID="verify-demo-box">
                <Text style={styles.demoNote}><Text style={styles.demoTag}>{VERIFY_DEMO_TAG}</Text> {VERIFY_DEMO_NOTE}</Text>
                <Text style={styles.demoCode} testID="verify-demo-code">{demoCode}</Text>
              </View>
            ) : null}
            {expires ? <Text style={styles.hint} testID="verify-expiry">{expiresText(expires)}</Text> : null}
            <TextInput
              value={code}
              onChangeText={(t) => setCode(cleanCode(t))}
              keyboardType="numeric"
              placeholder={CODE_LABEL}
              placeholderTextColor={colors.muted}
              style={styles.input}
              editable={!busy}
              accessibilityLabel={CODE_LABEL}
              testID="verify-code-input"
            />
            <Pressable
              style={[styles.primary, confirmDisabled({ code, busy }) ? styles.primaryOff : null]}
              onPress={() => void confirm()}
              disabled={confirmDisabled({ code, busy })}
              accessibilityRole="button"
              accessibilityState={{ disabled: confirmDisabled({ code, busy }), busy }}
              testID="verify-confirm"
            >
              {busy ? <ActivityIndicator color={colors.cream} /> : <Text style={styles.primaryText}>{CONFIRM_LABEL}</Text>}
            </Pressable>
            <Pressable
              style={styles.ghost}
              onPress={() => { setStarted(false); setDemoCode(null); setCode(''); setNotice(null); }}
              disabled={busy}
              accessibilityRole="button"
              testID="verify-cancel"
            >
              <Text style={styles.ghostText}>{CANCEL_LABEL}</Text>
            </Pressable>
          </View>
        )}

        {notice ? (
          <View
            style={[styles.banner, notice.tone === 'ok' ? styles.bannerOk : styles.bannerBad]}
            testID="verify-notice"
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
          >
            <Ionicons
              name={notice.tone === 'ok' ? 'checkmark-circle' : 'alert-circle'}
              size={18}
              color={notice.tone === 'ok' ? '#1B7F45' : colors.danger}
            />
            <Text style={[styles.bannerText, notice.tone === 'ok' ? styles.bannerTextOk : styles.bannerTextBad]}>{notice.text}</Text>
          </View>
        ) : null}
      </ScrollView>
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
  body: { padding: space(4), gap: space(3) },
  card: { backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, padding: space(4), gap: space(3), ...shadow },
  bodyText: { fontFamily: fonts.regular, fontSize: 13, color: colors.ink, textAlign: 'right', lineHeight: 24 },
  phone: { fontFamily: fonts.bold, fontSize: 15, color: colors.navy, textAlign: 'center' },
  primary: { backgroundColor: colors.navy, borderRadius: radius.md, paddingVertical: space(3), alignItems: 'center' },
  primaryOff: { opacity: 0.5 },
  primaryText: { fontFamily: fonts.medium, fontSize: 13.5, color: colors.cream },
  ghost: { alignItems: 'center', paddingVertical: space(2) },
  ghostText: { fontFamily: fonts.medium, fontSize: 12.5, color: colors.muted },
  input: {
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, paddingHorizontal: space(3),
    paddingVertical: space(2.5), fontFamily: fonts.bold, fontSize: 18, color: colors.ink, textAlign: 'center', letterSpacing: 6,
  },
  demoBox: { backgroundColor: colors.goldSoft, borderRadius: radius.sm, padding: space(3), gap: space(2) },
  demoNote: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.ink, textAlign: 'right', lineHeight: 20 },
  demoTag: { fontFamily: fonts.bold, fontSize: 10, color: colors.navyDeep },
  demoCode: { fontFamily: fonts.bold, fontSize: 26, color: colors.navyDeep, textAlign: 'center', letterSpacing: 8 },
  hint: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.muted, textAlign: 'right' },
  badgeRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: space(2) },
  badgeText: { fontFamily: fonts.bold, fontSize: 14, color: colors.navy },
  // A message is not a button: soft fills, a matching icon, and none of the primary button's navy.
  banner: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: space(2),
    borderRadius: radius.sm, borderWidth: 1, paddingHorizontal: space(3), paddingVertical: space(2.5),
  },
  bannerOk: { backgroundColor: '#E9F7EF', borderColor: '#B7E4C7' },
  bannerBad: { backgroundColor: '#FDECEA', borderColor: '#F5C2BC' },
  bannerText: { flex: 1, fontFamily: fonts.medium, fontSize: 12.5, textAlign: 'right', lineHeight: 20 },
  bannerTextOk: { color: '#1B7F45' },
  bannerTextBad: { color: colors.danger },
});
