// One place for the brand: colours, spacing, type. Screens never hardcode a hex.
export const colors = {
  navy: '#132740',
  navyDeep: '#0C1A2B',
  navySoft: '#1E3A5F',
  gold: '#E6B048',
  goldSoft: '#F6E3BC',
  cream: '#FCF9F2',
  card: '#FFFFFF',
  ink: '#1B2431',
  muted: '#6E7A89',
  line: '#E9E1D2',
  danger: '#B3261E',
};

export const radius = { sm: 10, md: 14, lg: 18, pill: 999 };

export const space = (n: number) => n * 4;

export const fonts = {
  regular: 'NotoKufiArabic_400Regular',
  medium: 'NotoKufiArabic_500Medium',
  bold: 'NotoKufiArabic_700Bold',
};

export const shadow = {
  shadowColor: '#0C1A2B',
  shadowOpacity: 0.08,
  shadowRadius: 12,
  shadowOffset: { width: 0, height: 4 },
  elevation: 3,
};
