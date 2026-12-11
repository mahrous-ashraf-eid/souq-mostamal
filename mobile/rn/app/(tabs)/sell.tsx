import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  createListing,
  fetchListing,
  fetchMeta,
  imageUrl,
  isSuperseded,
  readPrivate,
  updateListing,
  uploadImage,
  type Category,
} from '../../src/api';
import { useAuth } from '../../src/auth';
import { colors, fonts, radius, space } from '../../src/theme';

type Type = 'sale' | 'rent' | 'donate';

const TYPES: { key: Type; label: string }[] = [
  { key: 'sale', label: 'بيع' },
  { key: 'rent', label: 'إيجار' },
  { key: 'donate', label: 'سعر رمزي' },
];

// The screen's own checks are a courtesy: the server re-validates every field and re-encodes every
// image (tests/upload-security.test.mjs attacks it directly). What the server refuses comes back
// here as a named field and is shown next to it, in Arabic.
const FIELD_LABELS: Record<string, string> = {
  title: 'العنوان',
  price: 'السعر',
  category: 'القسم',
  condition: 'الحالة',
  governorate: 'المحافظة',
  listing_type: 'نوع الإعلان',
  donate_price: 'سعر القسم الرمزي',
  rent_period: 'مدة الإيجار',
  rent_min: 'أقل سعر',
  rent_max: 'أعلى سعر',
  rent_deposit: 'التأمين',
};

export default function SellScreen() {
  const router = useRouter();
  const { ready, user } = useAuth();
  // The same form serves publishing and editing: «إعلاناتي» opens it with the id of an ad it owns. One form means
  // one validation path and one set of field messages, which is what the site does too.
  const { edit } = useLocalSearchParams<{ edit?: string }>();
  const editing = edit !== undefined && edit !== null && String(edit).length > 0;
  const [loadingEdit, setLoadingEdit] = useState(editing);

  const [categories, setCategories] = useState<Category[]>([]);
  const [governorates, setGovernorates] = useState<string[]>([]);
  const [conditions, setConditions] = useState<string[]>([]);

  const [type, setType] = useState<Type>('sale');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [category, setCategory] = useState<number | null>(null);
  const [condition, setCondition] = useState<string>('');
  const [governorate, setGovernorate] = useState<string>('');
  const [rentPeriod, setRentPeriod] = useState<'day' | 'month'>('month');

  const [images, setImages] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    fetchMeta().then((m) => {
      setCategories(m.categories ?? []);
      setGovernorates(m.governorates ?? []);
      setConditions(m.conditions ?? []);
      if ((m.categories ?? []).length) setCategory((c) => c ?? (m.categories as Category[])[0].id);
      if ((m.governorates ?? []).length) setGovernorate((g) => g || (m.governorates as string[])[0]);
      if ((m.conditions ?? []).length) setCondition((c) => c || (m.conditions as string[])[0]);
    }).catch(() => setError('مش قادرين نجيب الأقسام دلوقتي. اسحب لتحت وجرّب تاني.'));
  }, []);

  // Editing: the stored row fills the form. The read goes through the session guard like every private read, and
  // an ad that is not this account's is refused instead of being shown as editable.
  useEffect(() => {
    if (!editing) return;
    let alive = true;
    (async () => {
      try {
        const l = await readPrivate(() => fetchListing(String(edit)));
        if (!alive) return;
        if (user && l.seller && l.seller.id !== user.id) {
          setError('الإعلان ده مش بتاعك — مش هينفع تعدّله.');
          setLoadingEdit(false);
          return;
        }
        setType((l.listing_type as Type) || 'sale');
        setTitle(l.title || '');
        setDescription(l.description || '');
        setPrice(l.price === 0 ? '0' : String(l.price));
        setCategory(l.category_id ?? l.category?.id ?? null);
        setCondition(l.condition || '');
        setGovernorate(l.governorate || '');
        if (l.rent_period === 'day' || l.rent_period === 'month') setRentPeriod(l.rent_period);
        setImages(l.images?.length ? l.images : l.image ? [l.image] : []);
        setLoadingEdit(false);
      } catch (e) {
        if (!alive) return;
        if (isSuperseded(e)) return;
        setError((e as { code?: number }).code === 404 ? 'الإعلان ده اتحذف — مش موجود دلوقتي.' : 'مش قادرين نفتح الإعلان ده دلوقتي.');
        setLoadingEdit(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [editing, edit, user]);

  const pickImage = async () => {
    if (images.length >= 4 || uploading) return;
    setUploadError(null);
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setUploadError('محتاجين إذن الصور عشان ترفع صورة للإعلان.');
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.8,
      allowsMultipleSelection: false,
    });
    if (picked.canceled || !picked.assets?.length) return;
    setUploading(true);
    try {
      const { url } = await uploadImage(picked.assets[0].uri);
      setImages((old) => [...old, url]);
    } catch (e) {
      const note = (e as { note?: string }).note;
      // `note` is a whole sentence from the server when there is one (HEIC guidance, the size limit)
      setUploadError(note || 'الصورة مرفوضة. جرّب صورة تانية (PNG أو JPG، أقل من ١٠ ميجا).');
    } finally {
      setUploading(false);
    }
  };

  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    setFieldErrors([]);
    try {
      const body = {
        title: title.trim(),
        description: description.trim(),
        price: Number(price) || 0,
        category_id: Number(category),
        condition,
        governorate,
        listing_type: type,
        ...(type === 'rent' ? { rent_period: rentPeriod } : {}),
        images,
      };
      if (editing) {
        await updateListing(String(edit), body);
        router.replace(`/listing/${edit}`);
      } else {
        const { id } = await createListing(body);
        router.replace(`/listing/${id}`);
      }
    } catch (e) {
      const fields = (e as { fields?: string[] }).fields || [];
      setFieldErrors(fields);
      if (!fields.length) {
        setError(editing ? 'التعديل ماتحفظش. اتأكد من البيانات وجرّب تاني.' : 'الإعلان ماتنشرش. اتأكد من البيانات وجرّب تاني.');
      }
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  if (ready && !user) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={styles.header}><Text style={styles.headerText}>بيع</Text></View>
        <View style={styles.center} testID="sell-signed-out">
          <View style={styles.circle}><Ionicons name="pricetag-outline" size={30} color={colors.navy} /></View>
          <Text style={styles.centerTitle}>سجل دخولك عشان تنشر إعلان</Text>
          <Pressable
            onPress={() => router.push('/login')}
            accessibilityRole="button"
            style={({ pressed }) => [styles.primaryBtn, pressed ? styles.pressed : null]}
          >
            <Text style={styles.primaryText}>تسجيل الدخول</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.headerText}>{editing ? 'تعديل الإعلان' : 'بيع'}</Text>
      </View>
      {loadingEdit ? (
        <View style={styles.center} testID="sell-loading-edit">
          <ActivityIndicator color={colors.navy} />
        </View>
      ) : (
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.typeRow}>
          {TYPES.map((t) => (
            <Pressable
              key={t.key}
              onPress={() => setType(t.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: type === t.key }}
              style={({ pressed }) => [styles.typeBtn, type === t.key ? styles.typeBtnOn : null, pressed ? styles.pressed : null]}
            >
              <Text style={[styles.typeText, type === t.key ? styles.typeTextOn : null]}>{t.label}</Text>
            </Pressable>
          ))}
        </View>

        <Label text="صور الإعلان" hint={`${images.length}/4`} />
        <View style={styles.imageRow}>
          {images.map((url) => (
            <View key={url} style={styles.imageWrap}>
              <Image source={{ uri: imageUrl(url) as string }} style={styles.image} />
              <Pressable
                onPress={() => setImages((old) => old.filter((u) => u !== url))}
                accessibilityRole="button"
                accessibilityLabel="امسح الصورة"
                style={styles.removeBtn}
              >
                <Ionicons name="close" size={14} color={colors.cream} />
              </Pressable>
            </View>
          ))}
          {images.length < 4 ? (
            <Pressable
              onPress={() => void pickImage()}
              accessibilityRole="button"
              accessibilityLabel="ضيف صورة"
              style={({ pressed }) => [styles.addImage, pressed ? styles.pressed : null]}
            >
              {uploading ? <ActivityIndicator color={colors.navy} /> : <Ionicons name="add" size={24} color={colors.navy} />}
            </Pressable>
          ) : null}
        </View>
        {uploadError ? <Text style={styles.error}>{uploadError}</Text> : null}

        <Label text="عنوان الإعلان" />
        <TextInput
          value={title}
          onChangeText={setTitle}
          placeholder="مثال: موبايل سامسونج A54 حالة ممتازة"
          placeholderTextColor={colors.muted}
          style={[styles.input, fieldErrors.includes('title') ? styles.inputBad : null]}
          maxLength={120}
          testID="sell-title"
        />

        <Label text="الوصف" hint={`${description.length}/4000`} />
        <TextInput
          value={description}
          onChangeText={setDescription}
          placeholder="اكتب تفاصيل الحالة والمواصفات"
          placeholderTextColor={colors.muted}
          style={[styles.input, styles.textarea]}
          multiline
          maxLength={4000}
          testID="sell-description"
        />

        <Label text={type === 'rent' ? 'الإيجار في الشهر/اليوم' : type === 'donate' ? 'السعر الرمزي' : 'السعر (ج.م)'} />
        <TextInput
          value={price}
          onChangeText={setPrice}
          placeholder="0"
          placeholderTextColor={colors.muted}
          keyboardType="number-pad"
          style={[styles.input, fieldErrors.includes('price') ? styles.inputBad : null]}
          testID="sell-price"
        />

        {type === 'rent' ? (
          <>
            <Label text="مدة الإيجار" />
            <View style={styles.chipRow}>
              {(['month', 'day'] as const).map((p) => (
                <Pressable
                  key={p}
                  onPress={() => setRentPeriod(p)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: rentPeriod === p }}
                  style={({ pressed }) => [styles.chip, rentPeriod === p ? styles.chipOn : null, pressed ? styles.pressed : null]}
                >
                  <Text style={[styles.chipText, rentPeriod === p ? styles.chipTextOn : null]}>{p === 'month' ? 'بالشهر' : 'باليوم'}</Text>
                </Pressable>
              ))}
            </View>
          </>
        ) : null}

        <Label text="القسم" />
        <View style={styles.chipRow}>
          {categories.map((c) => (
            <Pressable
              key={c.id}
              onPress={() => setCategory(c.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: category === c.id }}
              style={({ pressed }) => [styles.chip, category === c.id ? styles.chipOn : null, pressed ? styles.pressed : null]}
            >
              <Text style={[styles.chipText, category === c.id ? styles.chipTextOn : null]} numberOfLines={1}>{c.name_ar}</Text>
            </Pressable>
          ))}
        </View>

        <Label text="الحالة" />
        <View style={styles.chipRow}>
          {conditions.map((c) => (
            <Pressable
              key={c}
              onPress={() => setCondition(c)}
              accessibilityRole="button"
              accessibilityState={{ selected: condition === c }}
              style={({ pressed }) => [styles.chip, condition === c ? styles.chipOn : null, pressed ? styles.pressed : null]}
            >
              <Text style={[styles.chipText, condition === c ? styles.chipTextOn : null]}>{c}</Text>
            </Pressable>
          ))}
        </View>

        <Label text="المحافظة" />
        <View style={styles.chipRow}>
          {governorates.map((g) => (
            <Pressable
              key={g}
              onPress={() => setGovernorate(g)}
              accessibilityRole="button"
              accessibilityState={{ selected: governorate === g }}
              style={({ pressed }) => [styles.chip, governorate === g ? styles.chipOn : null, pressed ? styles.pressed : null]}
            >
              <Text style={[styles.chipText, governorate === g ? styles.chipTextOn : null]}>{g}</Text>
            </Pressable>
          ))}
        </View>

        {fieldErrors.length ? (
          <Text style={styles.error} testID="sell-field-errors">
            السيرفر رفض: {fieldErrors.map((f) => FIELD_LABELS[f] || f).join('، ')}
          </Text>
        ) : null}
        {error ? <Text style={styles.error} testID="sell-error">{error}</Text> : null}

        <Pressable
          onPress={() => void submit()}
          disabled={submitting}
          accessibilityRole="button"
          style={({ pressed }) => [styles.submit, pressed || submitting ? styles.pressed : null]}
          testID="sell-submit"
        >
          {submitting ? (
            <ActivityIndicator color={colors.cream} />
          ) : (
            <Text style={styles.submitText}>{editing ? 'احفظ التعديلات' : 'انشر الإعلان'}</Text>
          )}
        </Pressable>
        <Text style={styles.note}>الإعلان بيتنشر بعد المراجعة التلقائية للكلام المخالف.</Text>
      </ScrollView>
      )}
    </SafeAreaView>
  );
}

function Label({ text, hint }: { text: string; hint?: string }) {
  return (
    <View style={styles.labelRow}>
      <Text style={styles.label}>{text}</Text>
      {hint ? <Text style={styles.labelHint}>{hint}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.cream },
  header: { backgroundColor: colors.navy, paddingHorizontal: space(4), paddingVertical: space(4) },
  headerText: { fontFamily: fonts.bold, fontSize: 18, color: colors.cream, textAlign: 'right' },
  body: { padding: space(4), paddingBottom: space(10) },
  typeRow: { flexDirection: 'row', gap: space(2), marginBottom: space(2) },
  typeBtn: { flex: 1, paddingVertical: space(2.5), borderRadius: radius.sm, alignItems: 'center', backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line },
  typeBtnOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  typeText: { fontFamily: fonts.medium, fontSize: 12.5, color: colors.ink },
  typeTextOn: { color: colors.cream },
  labelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: space(4), marginBottom: space(1.5) },
  label: { fontFamily: fonts.bold, fontSize: 12.5, color: colors.navy, textAlign: 'right' },
  labelHint: { fontFamily: fonts.regular, fontSize: 10.5, color: colors.muted },
  input: {
    backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm,
    paddingHorizontal: space(3), paddingVertical: space(2.5), fontFamily: fonts.regular, fontSize: 13,
    color: colors.ink, textAlign: 'right', minHeight: 44,
  },
  inputBad: { borderColor: colors.danger },
  textarea: { minHeight: 96, textAlignVertical: 'top' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2) },
  chip: { paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.pill, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line, maxWidth: '48%' },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.ink },
  chipTextOn: { color: colors.cream },
  imageRow: { flexDirection: 'row', gap: space(2), flexWrap: 'wrap' },
  imageWrap: { width: 72, height: 72 },
  image: { width: 72, height: 72, borderRadius: radius.sm, backgroundColor: colors.goldSoft },
  removeBtn: { position: 'absolute', top: -6, right: -6, width: 22, height: 22, borderRadius: radius.pill, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center' },
  addImage: { width: 72, height: 72, borderRadius: radius.sm, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.muted, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.card },
  error: { fontFamily: fonts.regular, fontSize: 12, color: colors.danger, textAlign: 'right', marginTop: space(2), lineHeight: 20 },
  submit: { marginTop: space(6), backgroundColor: colors.navy, paddingVertical: space(3.5), borderRadius: radius.md, alignItems: 'center' },
  submitText: { fontFamily: fonts.bold, fontSize: 14, color: colors.cream },
  note: { fontFamily: fonts.regular, fontSize: 10.5, color: colors.muted, textAlign: 'center', marginTop: space(2) },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6), gap: space(3) },
  centerTitle: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink, textAlign: 'center' },
  circle: { width: 72, height: 72, borderRadius: radius.pill, backgroundColor: colors.goldSoft, alignItems: 'center', justifyContent: 'center' },
  primaryBtn: { backgroundColor: colors.navy, paddingHorizontal: space(6), paddingVertical: space(3), borderRadius: radius.md },
  primaryText: { fontFamily: fonts.bold, fontSize: 13, color: colors.cream },
  pressed: { opacity: 0.75 },
});
