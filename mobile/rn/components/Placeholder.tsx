import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, fonts, radius, space } from '../src/theme';

// A tab that exists in the shell but has no screen yet. Deliberately empty: no fake data,
// no dead buttons. Each one is replaced by its real screen in a later step.
export function Placeholder({ title, icon, note }: { title: string; icon: keyof typeof Ionicons.glyphMap; note: string }) {
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.headerText}>{title}</Text>
      </View>
      <View style={styles.body}>
        <View style={styles.circle}>
          <Ionicons name={icon} size={30} color={colors.navy} />
        </View>
        <Text style={styles.title}>الشاشة دي لسه بتتبني</Text>
        <Text style={styles.note}>{note}</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.cream },
  header: { backgroundColor: colors.navy, paddingHorizontal: space(4), paddingVertical: space(4) },
  headerText: { fontFamily: fonts.bold, fontSize: 18, color: colors.cream, textAlign: 'right' },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6) },
  circle: {
    width: 72, height: 72, borderRadius: radius.pill, backgroundColor: colors.goldSoft,
    alignItems: 'center', justifyContent: 'center', marginBottom: space(4),
  },
  title: { fontFamily: fonts.bold, fontSize: 16, color: colors.navy, textAlign: 'center' },
  note: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: space(2), lineHeight: 22 },
});
