import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../src/auth';
import { colors, fonts, radius, space } from '../src/theme';

// Shown when a stored session could not be confirmed: the phone is offline, or the server answered with
// something that is not a rejection. It is deliberately NOT the signed-out card - the credentials are
// still on the device, so the only thing to offer is another try, and nothing private is rendered
// underneath. Every screen that has a signed-out branch uses this first.
export default function SessionRetry({ testID = 'session-retry' }: { testID?: string }) {
  const { retry } = useAuth();
  const [busy, setBusy] = useState(false);

  const again = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await retry();
    } catch {
      // retry() never throws for a transport failure; a real one leaves the same card on screen
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.center} testID={testID}>
      <View style={styles.circle}>
        <Ionicons name="cloud-offline-outline" size={30} color={colors.navy} />
      </View>
      <Text style={styles.title}>مش قادرين نتأكد من جلستك دلوقتي</Text>
      <Text style={styles.note}>
        اتصالك بالنت مش شغال أو السيرفر مش بيرد. حسابك محفوظ على الموبايل — جرّب تاني من غير ما تدخل كود جديد.
      </Text>
      <Pressable
        onPress={again}
        disabled={busy}
        accessibilityRole="button"
        accessibilityState={{ disabled: busy, busy }}
        testID={`${testID}-button`}
        style={({ pressed }) => [styles.btn, pressed ? styles.pressed : null, busy ? styles.btnBusy : null]}
      >
        {busy ? <ActivityIndicator color={colors.cream} /> : <Text style={styles.btnText}>جرّب تاني</Text>}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6) },
  circle: {
    width: 68,
    height: 68,
    borderRadius: radius.pill,
    backgroundColor: colors.goldSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space(3),
  },
  title: { fontFamily: fonts.bold, fontSize: 15, color: colors.navy, textAlign: 'center' },
  note: {
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 21,
    color: colors.muted,
    textAlign: 'center',
    marginTop: space(2),
  },
  btn: {
    marginTop: space(4),
    backgroundColor: colors.navy,
    borderRadius: radius.md,
    paddingVertical: space(3),
    paddingHorizontal: space(6),
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    minWidth: 140,
  },
  btnBusy: { opacity: 0.7 },
  btnText: { fontFamily: fonts.bold, fontSize: 14, color: colors.cream },
  pressed: { opacity: 0.8 },
});
