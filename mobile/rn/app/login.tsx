import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError } from '../src/api';
import { useAuth } from '../src/auth';
import { colors, fonts, radius, shadow, space } from '../src/theme';

type Step = 'phone' | 'code' | 'name';

const RESEND_SECONDS = 60;

const digitsOf = (t: string) => t.replace(/[^\d]/g, '');

// The field shows «+20» and the user types the 10 local digits (1XXXXXXXXX). Anything pasted in
// the international form (0020…, +20…, 20…) is folded back to those 10 digits.
function toLocal(raw: string): string {
  let d = digitsOf(raw);
  if (d.startsWith('0020')) d = d.slice(4);
  else if (d.startsWith('20') && d.length > 10) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  return d.slice(0, 10);
}

// Egyptian mobile prefixes in service: 010, 011, 012, 015.
const isLocalPhone = (d: string) => /^1[0125]\d{8}$/.test(d);

// A phone number inside an Arabic sentence gets reordered ("1017778890 20+"): the digits are
// left-to-right, the sentence is right-to-left, and the "+" jumps. U+2066 / U+2069 wrap the number
// in a left-to-right isolate so it renders as one run, in order, without hand-tuned text.
const LRI = '\u2066';
const PDI = '\u2069';
const isolate = (t: string) => `${LRI}${t}${PDI}`;
const prettyPhone = (d: string) => `+20 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;

export default function LoginScreen() {
  const router = useRouter();
  const { user, startOtp, confirmOtp, setName, needsName } = useAuth();

  const [step, setStep] = useState<Step>('phone');
  const [local, setLocal] = useState('');
  // One box per digit, left to right, so the code never sits off to one side of an empty field.
  const [codeDigits, setCodeDigits] = useState<string[]>(['', '', '', '']);
  const codeRefs = useRef<Array<ComponentRef<typeof TextInput> | null>>([]);
  const [name, setNameText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [left, setLeft] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const phone = `0${local}`; // what the server takes: 11 digits, 01…

  const finish = () => (router.canGoBack() ? router.back() : router.replace('/'));

  // Already signed in: a new account still owes a name, everyone else has nothing to do here.
  useEffect(() => {
    if (!user) return;
    if (needsName) setStep('name');
    else finish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startCountdown = () => {
    setLeft(RESEND_SECONDS);
    if (timer.current) clearInterval(timer.current);
    timer.current = setInterval(() => {
      setLeft((n) => {
        if (n <= 1 && timer.current) clearInterval(timer.current);
        return n > 0 ? n - 1 : 0;
      });
    }, 1000);
  };

  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);

  const sendCode = async () => {
    if (busy) return;
    setError('');
    setHint('');
    setBusy(true);
    try {
      const r = await startOtp(phone);
      setStep('code');
      setCodeDigits(['', '', '', '']);
      startCountdown();
      if (r.demo_code) {
        setHint(`كود الديمو: ${r.demo_code} — مفيش رسالة SMS في النسخة دي`);
      } else if (!r.delivered) {
        setError('السيرفر مش موصّل بمزوّد SMS، فالكود مش هيوصلك برسالة. جرّب تاني بعد ما يتحل.');
      } else {
        setHint('بعتنالك كود من ٤ أرقام على الرقم ده');
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) setError('طلبت أكواد كتير. استنى ١٠ دقايق وجرّب تاني.');
      else if (e instanceof ApiError && e.status === 400) setError('الرقم مش مظبوط. اكتب ١٠ أرقام بعد +20.');
      else setError('مش قادرين نوصل للسيرفر. اتأكد من النت وجرّب تاني.');
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (value: string) => {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const u = await confirmOtp(phone, value);
      if (!u.name.trim()) {
        setStep('name');
        setHint('');
      } else {
        finish();
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) setError('الكود غلط. اتأكد من الأربع أرقام.');
      else if (e instanceof ApiError && e.status === 410) setError('الكود انتهى. اطلب كود جديد.');
      else if (e instanceof ApiError && e.status === 429) setError('محاولات كتير. استنى دقيقة وجرّب تاني.');
      else setError('مش قادرين نوصل للسيرفر. جرّب تاني.');
      setCodeDigits(['', '', '', '']);
    } finally {
      setBusy(false);
    }
  };

  const clearCode = () => {
    setCodeDigits(['', '', '', '']);
    codeRefs.current[0]?.focus();
  };

  const onDigit = (i: number, raw: string) => {
    const d = digitsOf(raw);
    if (!d) {
      const next = [...codeDigits];
      next[i] = '';
      setCodeDigits(next);
      return;
    }
    // a pasted code fills the boxes from this one on and submits when it completes
    const next = [...codeDigits];
    const chars = d.split('');
    for (let k = 0; k < chars.length && i + k < 4; k++) next[i + k] = chars[k];
    setCodeDigits(next);
    const filled = next.findIndex((v) => !v);
    if (filled === -1) {
      codeRefs.current[3]?.blur();
      submitCode(next.join(''));
    } else {
      codeRefs.current[filled]?.focus();
    }
  };

  const onDigitKey = (i: number, key: string) => {
    if (key === 'Backspace' && !codeDigits[i] && i > 0) codeRefs.current[i - 1]?.focus();
  };

  const submitName = async () => {
    if (busy) return;
    const clean = name.trim().replace(/\s+/g, ' ');
    if (clean.length < 2) {
      setError('اكتب اسمك (حرفين على الأقل) — ده اللي المشتري هيشوفه.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await setName(clean);
      finish();
    } catch {
      setError('الاسم مش اتحفظ. جرّب تاني.');
    } finally {
      setBusy(false);
    }
  };

  const title = step === 'phone' ? 'تسجيل الدخول' : step === 'code' ? 'اكتب الكود' : 'اسمك إيه؟';
  const canSend = isLocalPhone(local) && !busy;

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      <View style={styles.topBar}>
        <Pressable onPress={finish} hitSlop={12} accessibilityRole="button" accessibilityLabel="رجوع">
          <Ionicons name="chevron-forward" size={22} color={colors.cream} />
        </Pressable>
        <Text style={styles.topTitle}>{title}</Text>
        <View style={{ width: 22 }} />
      </View>

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {step === 'phone' ? (
            <>
              <Text style={styles.lead}>اكتب رقمك، وهنبعتلك كود من ٤ أرقام تدخل بيه. مش محتاج باسورد.</Text>
              <View style={styles.field}>
                <Text style={styles.prefix}>+20</Text>
                <TextInput
                  style={styles.input}
                  value={local}
                  onChangeText={(t) => { setLocal(toLocal(t)); setError(''); }}
                  placeholder="1012345678"
                  placeholderTextColor={colors.muted}
                  keyboardType="number-pad"
                  inputMode="numeric"
                  maxLength={13}
                  autoFocus
                  textAlign="left"
                  accessibilityLabel="رقم الموبايل بعد +20"
                />
              </View>
              <Text style={styles.help}>مثال: 1012345678 (من غير الصفر)</Text>
              <Pressable
                style={[styles.primaryBtn, !canSend && styles.btnOff]}
                onPress={sendCode}
                disabled={!canSend}
                accessibilityRole="button"
              >
                {busy ? <ActivityIndicator color={colors.cream} /> : <Text style={styles.primaryText}>ابعت الكود</Text>}
              </Pressable>
            </>
          ) : null}

          {step === 'code' ? (
            <>
              <Text style={styles.lead}>الكود وصل على {isolate(prettyPhone(local))}</Text>
              <View style={styles.codeRow}>
                {codeDigits.map((digit, i) => (
                  // The box draws the digit itself. A web <input> ignores text-align, so its own
                  // text is transparent and only the caret shows; the number is a centred <Text>.
                  <View key={i} style={[styles.codeBox, digit ? styles.codeBoxFilled : null]}>
                    <Text style={styles.codeDigit}>{digit}</Text>
                    <TextInput
                      ref={(r) => { codeRefs.current[i] = r; }}
                      style={styles.codeInputHidden}
                      value={digit}
                      onChangeText={(t) => onDigit(i, t)}
                      onKeyPress={(e) => onDigitKey(i, e.nativeEvent.key)}
                      keyboardType="number-pad"
                      inputMode="numeric"
                      maxLength={i === 0 ? 4 : 1}
                      autoFocus={i === 0}
                      selectionColor={colors.navy}
                      accessibilityLabel={`رقم ${i + 1} من الكود`}
                    />
                  </View>
                ))}
              </View>
              {busy ? <ActivityIndicator style={{ marginTop: space(3) }} color={colors.navy} /> : null}
              <Pressable
                style={[styles.ghostBtn, left > 0 && styles.btnOff]}
                onPress={sendCode}
                disabled={left > 0 || busy}
                accessibilityRole="button"
              >
                <Text style={styles.ghostText}>
                  {left > 0 ? `ابعت كود تاني بعد ${left} ثانية` : 'ابعت كود تاني'}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => { setStep('phone'); setCodeDigits(['', '', '', '']); setError(''); setHint(''); }}
                hitSlop={8}
                accessibilityRole="button"
              >
                <Text style={styles.linkText}>الرقم غلط؟ غيّره</Text>
              </Pressable>
            </>
          ) : null}

          {step === 'name' ? (
            <>
              <Text style={styles.lead}>دخلت. فاضل اسمك بس — ده اللي المشتري هيشوفه على إعلاناتك.</Text>
              <View style={styles.field}>
                <TextInput
                  style={[styles.input, styles.nameInput]}
                  value={name}
                  onChangeText={(t) => { setNameText(t); setError(''); }}
                  placeholder="اسمك"
                  placeholderTextColor={colors.muted}
                  maxLength={60}
                  autoFocus
                  textAlign="right"
                  accessibilityLabel="اسمك"
                />
              </View>
              <Pressable
                style={[styles.primaryBtn, (busy || name.trim().length < 2) && styles.btnOff]}
                onPress={submitName}
                disabled={busy || name.trim().length < 2}
                accessibilityRole="button"
              >
                {busy ? <ActivityIndicator color={colors.cream} /> : <Text style={styles.primaryText}>تمام، يلا ندخل</Text>}
              </Pressable>
            </>
          ) : null}

          {hint ? <Text style={styles.hint}>{hint}</Text> : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}

          <Text style={styles.foot}>
            الدخول بالكود آمن: الكود بيستخدم مرة واحدة وبينتهي بعد ١٠ دقايق، ومحدش يقدر يعرف من غيرك
            إذا كان رقمك مسجل ولا لأ.
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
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
  topTitle: { fontFamily: fonts.bold, fontSize: 16, color: colors.cream },
  body: {
    backgroundColor: colors.cream,
    flexGrow: 1,
    paddingHorizontal: space(5),
    paddingTop: space(6),
    paddingBottom: space(8),
  },
  lead: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 24, color: colors.ink, textAlign: 'right' },
  field: {
    marginTop: space(5),
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    paddingHorizontal: space(3),
    ...shadow,
  },
  prefix: {
    fontFamily: fonts.bold,
    fontSize: 16,
    color: colors.navy,
    paddingHorizontal: space(2),
    paddingVertical: space(3),
    borderLeftWidth: 1,
    borderLeftColor: colors.line,
  },
  // minWidth 0 is load-bearing: without it a web <input> keeps its default ~20-character width
  // and pushes the row (and the field) off the left edge of the screen.
  input: {
    flex: 1,
    minWidth: 0,
    fontFamily: fonts.medium,
    fontSize: 18,
    color: colors.ink,
    paddingHorizontal: space(3),
    paddingVertical: space(3),
  },
  nameInput: { flex: 1, minWidth: 0 },
  help: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, marginTop: space(2), textAlign: 'right' },
  primaryBtn: {
    marginTop: space(6),
    backgroundColor: colors.navy,
    borderRadius: radius.md,
    paddingVertical: space(4),
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 52,
  },
  primaryText: { fontFamily: fonts.bold, fontSize: 15, color: colors.cream },
  btnOff: { opacity: 0.45 },
  ghostBtn: {
    marginTop: space(4),
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
    paddingVertical: space(3),
    alignItems: 'center',
  },
  ghostText: { fontFamily: fonts.medium, fontSize: 13, color: colors.navy },
  linkText: {
    fontFamily: fonts.medium,
    fontSize: 12,
    color: colors.muted,
    textAlign: 'center',
    marginTop: space(4),
    textDecorationLine: 'underline',
  },
  // row-reverse in an RTL screen puts the first box on the left, which is how a code reads.
  codeRow: {
    flexDirection: 'row-reverse',
    justifyContent: 'center',
    gap: space(2),
    marginTop: space(5),
  },
  codeBox: {
    width: 58,
    height: 66,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow,
  },
  codeBoxFilled: { borderColor: colors.navy },
  codeDigit: { fontFamily: fonts.bold, fontSize: 26, color: colors.navy, lineHeight: 36 },
  // invisible text, visible caret: the box above owns the look of the digit
  codeInputHidden: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    color: 'transparent',
    backgroundColor: 'transparent',
    fontFamily: fonts.bold,
    fontSize: 26,
    padding: 0,
    textAlign: 'center',
  },
  hint: {
    marginTop: space(4),
    fontFamily: fonts.medium,
    fontSize: 12,
    lineHeight: 20,
    color: colors.navy,
    backgroundColor: colors.goldSoft,
    borderRadius: radius.sm,
    padding: space(3),
    textAlign: 'right',
  },
  error: {
    marginTop: space(4),
    fontFamily: fonts.medium,
    fontSize: 12,
    lineHeight: 20,
    color: colors.danger,
    textAlign: 'right',
  },
  foot: {
    marginTop: space(8),
    fontFamily: fonts.regular,
    fontSize: 11,
    lineHeight: 19,
    color: colors.muted,
    textAlign: 'right',
  },
});
