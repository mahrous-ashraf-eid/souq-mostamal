// M62: category-specific attributes ("مواصفات") — what makes the marketplace fit any segment.
// Each category can declare extra structured fields: a car has year/mileage, a phone has
// storage/RAM, a flat has rooms/area. The schema below is the single source of truth:
// the server validates against it, the meta endpoint ships it to the web app, and the
// post form, browse filters and listing page all render from it.

// type: 'select' (value must be one of options) | 'number' (integer within min..max)
export const CATEGORY_ATTRS = {
  mobiles: [
    { key: 'brand', label: 'الماركة', en: 'Brand', type: 'select', options: ['آيفون', 'سامسونج', 'شاومي', 'أوبو', 'هواوي', 'ريلمي', 'انفينيكس', 'هونر', 'تكنو', 'نوكيا', 'أخرى'] },
    { key: 'storage', label: 'سعة التخزين', en: 'Storage', type: 'select', options: ['16 جيجا', '32 جيجا', '64 جيجا', '128 جيجا', '256 جيجا', '512 جيجا', '1 تيرا'] },
    { key: 'ram', label: 'الرام', en: 'RAM', type: 'select', options: ['2 جيجا', '3 جيجا', '4 جيجا', '6 جيجا', '8 جيجا', '12 جيجا', '16 جيجا'] },
    { key: 'tax', label: 'الضريبة والجمارك', en: 'Customs tax', type: 'select', options: ['مدفوع الضريبة', 'مش مدفوع الضريبة'] },
    { key: 'battery', label: 'صحة البطارية %', en: 'Battery health %', type: 'number', min: 10, max: 100 },
    { key: 'box', label: 'المشتملات', en: 'Included', type: 'select', options: ['بالعلبة والشاحن', 'الجهاز والشاحن', 'الجهاز بس'] },
  ],
  electronics: [
    { key: 'type', label: 'النوع', en: 'Type', type: 'select', options: ['لاب توب', 'كمبيوتر مكتبي', 'تابلت', 'شاشة / تلفزيون', 'بلايستيشن وألعاب', 'كاميرا', 'طابعة', 'سماعات وصوتيات', 'أخرى'] },
    { key: 'brand', label: 'الماركة', en: 'Brand', type: 'select', options: ['سامسونج', 'إل جي', 'سوني', 'لينوفو', 'إتش بي', 'ديل', 'أبل', 'أسوس', 'كانون', 'أخرى'] },
    { key: 'processor', label: 'المعالج', en: 'Processor', type: 'select', options: ['Core i3', 'Core i5', 'Core i7', 'Core i9', 'Ryzen', 'Apple M', 'أخرى'] },
    { key: 'ram', label: 'الرام', en: 'RAM', type: 'select', options: ['4 جيجا', '8 جيجا', '16 جيجا', '32 جيجا', '64 جيجا'] },
    { key: 'warranty', label: 'الضمان', en: 'Warranty', type: 'select', options: ['ساري', 'منتهي', 'بدون ضمان'] },
  ],
  appliances: [
    { key: 'type', label: 'نوع الجهاز', en: 'Appliance', type: 'select', options: ['تلاجة', 'ديب فريزر', 'غسالة', 'بوتاجاز', 'تكييف', 'ميكروويف', 'سخان', 'مروحة / تهوية', 'مكنسة', 'أخرى'] },
    { key: 'brand', label: 'الماركة', en: 'Brand', type: 'select', options: ['توشيبا', 'يونيون إير', 'كريازي', 'فريش', 'زانوسي', 'شارب', 'بيكو', 'إل جي', 'سامسونج', 'أخرى'] },
    { key: 'warranty', label: 'الضمان', en: 'Warranty', type: 'select', options: ['ساري', 'منتهي', 'بدون ضمان'] },
    { key: 'age_years', label: 'عمر الجهاز (سنين)', en: 'Age (years)', type: 'number', min: 0, max: 40 },
  ],
  furniture: [
    { key: 'type', label: 'القطعة', en: 'Piece', type: 'select', options: ['غرفة نوم', 'سفرة', 'أنتريه وصالون', 'مطبخ', 'مكتب وكرسي', 'دولاب', 'سرير ومرتبة', 'ديكور وإضاءة', 'أخرى'] },
    { key: 'material', label: 'الخامة', en: 'Material', type: 'select', options: ['خشب', 'معدن', 'بلاستيك', 'قماش', 'جلد', 'زجاج', 'راتان'] },
    { key: 'rooms_fit', label: 'مناسب لـ', en: 'Fits', type: 'select', options: ['غرفة نوم', 'سفرة', 'أطفال', 'مكتب', 'انتريه/صالون', 'مطبخ', 'خارجي'] },
  ],
  vehicles: [
    { key: 'brand', label: 'الماركة', en: 'Brand', type: 'select', options: ['هيونداي', 'تويوتا', 'نيسان', 'كيا', 'شيفروليه', 'فيات', 'رينو', 'إم جي', 'شيري', 'هوندا', 'ميتسوبيشي', 'سكودا', 'بيجو', 'سوزوكي', 'مرسيدس', 'بي إم دبليو', 'أخرى'] },
    { key: 'vehicle_type', label: 'نوع المركبة', en: 'Vehicle type', type: 'select', options: ['ملاكي', 'ميكروباص', 'نقل', 'موتوسيكل', 'توكتوك', 'دراجة'] },
    { key: 'year', label: 'سنة الموديل', en: 'Model year', type: 'number', min: 1960, max: 2027 },
    { key: 'kilometers', label: 'عدد الكيلومترات', en: 'Kilometers', type: 'number', min: 0, max: 2000000 },
    { key: 'transmission', label: 'ناقل الحركة', en: 'Transmission', type: 'select', options: ['أوتوماتيك', 'مانيوال'] },
    { key: 'fuel', label: 'الوقود', en: 'Fuel', type: 'select', options: ['بنزين', 'سولار', 'غاز طبيعي', 'كهرباء', 'هجين'] },
    { key: 'owner', label: 'المالك', en: 'Owner', type: 'select', options: ['أول مالك', 'تاني مالك أو أكتر'] },
    { key: 'license', label: 'الرخصة', en: 'License', type: 'select', options: ['سارية', 'منتهية'] },
  ],
  property: [
    { key: 'rooms', label: 'عدد الغرف', en: 'Rooms', type: 'number', min: 0, max: 30 },
    { key: 'area', label: 'المساحة (م²)', en: 'Area (m²)', type: 'number', min: 10, max: 100000 },
    { key: 'finishing', label: 'التشطيب', en: 'Finishing', type: 'select', options: ['سوبر لوكس', 'لوكس', 'نص تشطيب', 'على الطوب', 'بدون تشطيب'] },
    { key: 'furnished', label: 'مفروشة', en: 'Furnished', type: 'select', options: ['نعم', 'لا', 'جزئياً'] },
  ],
  fashion: [
    { key: 'kind', label: 'القطعة', en: 'Item', type: 'select', options: ['ملابس', 'أحذية', 'شنط', 'ساعات وإكسسوارات', 'عبايات وحجاب', 'أخرى'] },
    { key: 'size', label: 'المقاس', en: 'Size', type: 'select', options: ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', 'مقاس حر'] },
    { key: 'for_gender', label: 'النوع', en: 'For', type: 'select', options: ['رجالي', 'حريمي', 'أطفال', 'للجنسين'] },
  ],
  kids: [
    { key: 'type', label: 'النوع', en: 'Type', type: 'select', options: ['عربية وكرسي عربية', 'سرير ومشاية', 'ألعاب', 'ملابس', 'مستلزمات رضاعة', 'دراجة / سكوتر', 'أخرى'] },
    { key: 'age', label: 'السن المناسب', en: 'Suitable age', type: 'select', options: ['حديث ولادة', '1-3 سنين', '3-6 سنين', '6-12 سنة', 'أكبر من 12'] },
  ],
  sports: [
    { key: 'sport_kind', label: 'النوع', en: 'Kind', type: 'select', options: ['جيم ولياقة', 'كورة', 'دراجات', 'تخييم', 'صيد', 'ألعاب إلكترونية', 'أخرى'] },
  ],
  pets: [
    { key: 'pet_type', label: 'النوع', en: 'Type', type: 'select', options: ['كلاب', 'قطط', 'طيور', 'أسماك زينة', 'أخرى'] },
    { key: 'pet_age', label: 'السن', en: 'Age', type: 'select', options: ['أقل من 3 شهور', '3-12 شهر', '1-3 سنين', 'أكتر من 3 سنين'] },
    { key: 'vaccinated', label: 'متطعّم', en: 'Vaccinated', type: 'select', options: ['نعم', 'لا', 'مش ينطبق'] },
    { key: 'pet_gender', label: 'الجنس', en: 'Sex', type: 'select', options: ['ذكر', 'أنثى'] },
  ],
  tools: [
    { key: 'tool_type', label: 'النوع', en: 'Type', type: 'select', options: ['ماكينات ورش', 'عدد يدوية وكهربائية', 'مولدات كهرباء', 'معدات مطاعم وكافيهات', 'معدات طبية', 'معدات زراعة', 'معدات مكتبية وطباعة', 'أخرى'] },
    { key: 'age_years', label: 'عمر المعدة (سنين)', en: 'Age (years)', type: 'number', min: 0, max: 50 },
    { key: 'warranty', label: 'الضمان', en: 'Warranty', type: 'select', options: ['ساري', 'منتهي', 'بدون ضمان'] },
  ],
  parts: [
    { key: 'part_type', label: 'نوع القطعة', en: 'Part', type: 'select', options: ['كاوتش وجنوط', 'بطاريات', 'زيوت وفلاتر', 'قطع ميكانيكا', 'صوتيات وشاشات', 'إكسسوارات داخلية', 'موتوسيكل', 'أخرى'] },
    { key: 'fits_brand', label: 'مناسبة لماركة', en: 'Fits brand', type: 'select', options: ['هيونداي', 'تويوتا', 'نيسان', 'كيا', 'شيفروليه', 'فيات', 'رينو', 'إم جي', 'شيري', 'هوندا', 'أي ماركة'] },
  ],
  services: [],
};

// attrs for a category slug (fallback: no extra fields)
export function attrsForSlug(slug) { return CATEGORY_ATTRS[slug] || []; }

// Validate a user-supplied attrs object against the category schema.
// Returns { ok: true, clean } with only known keys, or { ok: false, error }.
export function validateAttrs(slug, attrs) {
  if (attrs === undefined || attrs === null) return { ok: true, clean: {} };
  if (typeof attrs !== 'object' || Array.isArray(attrs)) return { ok: false, error: 'attrs must be an object' };
  const schema = attrsForSlug(slug);
  const allowed = new Map(schema.map(f => [f.key, f]));
  const clean = {};
  const keys = Object.keys(attrs);
  if (keys.length > 12) return { ok: false, error: 'too many attrs' };
  for (const k of keys) {
    const f = allowed.get(k);
    if (!f) continue; // unknown keys are dropped, not rejected (forward-compatible clients)
    const v = attrs[k];
    if (v === undefined || v === null || v === '') continue;
    if (f.type === 'select') {
      if (typeof v !== 'string' || !f.options.includes(v)) return { ok: false, error: `bad value for ${k}` };
      clean[k] = v;
    } else { // number
      const n = Number(v);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < f.min || n > f.max) return { ok: false, error: `bad value for ${k}` };
      clean[k] = n;
    }
  }
  return { ok: true, clean };
}

// Whitelisted attr keys per slug for safe dynamic filtering (json_extract keys are interpolated).
export function attrKeysForSlug(slug) { return new Set(attrsForSlug(slug).map(f => f.key)); }
export function attrFieldFor(slug, key) { return attrsForSlug(slug).find(f => f.key === key) || null; }
