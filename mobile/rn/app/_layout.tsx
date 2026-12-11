import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { I18nManager, Platform, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider } from '../src/auth';
import { colors } from '../src/theme';

// Arabic-first: the whole app is RTL, not just the text. On the web the direction is set on
// <html> in app/+html.tsx; on a device this is the only switch, and it needs one reload after
// the first install (React Native caches the layout direction per app start).
if (Platform.OS !== 'web') {
  I18nManager.allowRTL(true);
  I18nManager.forceRTL(true);
} else if (typeof document !== 'undefined') {
  // The web build is a real page: Arabic and RTL belong on <html>, and this runs before the
  // first render. (A custom app/+html.tsx would drop the bundle's script tags, so it is not used.)
  document.documentElement.setAttribute('dir', 'rtl');
  document.documentElement.setAttribute('lang', 'ar');
  document.body.style.backgroundColor = colors.cream;
}

export default function RootLayout() {
  const [loaded] = useFonts({
    NotoKufiArabic_400Regular: require('../assets/fonts/NotoKufiArabic_400Regular.ttf'),
    NotoKufiArabic_500Medium: require('../assets/fonts/NotoKufiArabic_500Medium.ttf'),
    NotoKufiArabic_700Bold: require('../assets/fonts/NotoKufiArabic_700Bold.ttf'),
  });

  if (!loaded) return <View style={{ flex: 1, backgroundColor: colors.navy }} />;

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <AuthProvider>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.cream } }} />
      </AuthProvider>
    </SafeAreaProvider>
  );
}
