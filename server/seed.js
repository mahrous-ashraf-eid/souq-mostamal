// Seed demo data on a fresh database. Run directly with --force to wipe + reseed.
import db, { UPLOADS_DIR, CHAT_MEDIA_DIR, setSetting } from './db.js';
import { writePlaceholder } from './svg.js';
import { fileBytes, fileChecksum } from './media.js';
import { RENT_CATEGORIES, rentAllowed } from './rent-policy.js';
import fs from 'node:fs';

export const GOVERNORATES = [
  'القاهرة','الجيزة','الإسكندرية','القليوبية','الدقهلية','الشرقية','الغربية','المنوفية',
  'البحيرة','كفر الشيخ','دمياط','بورسعيد','الإسماعيلية','السويس','الفيوم','بني سويف',
  'المنيا','أسيوط','سوهاج','قنا','الأقصر','أسوان','البحر الأحمر','مطروح','شمال سيناء','جنوب سيناء','الوادي الجديد'
];

export const CATEGORIES = [
  ['mobiles',   'موبايلات وإكسسوارات', '📱'],
  ['electronics','إلكترونيات وكمبيوتر', '💻'],
  ['appliances','أجهزة منزلية', '🧺'],
  ['furniture', 'أثاث وديكور', '🛋️'],
  ['vehicles',  'عربيات وموتوسيكلات', '🚗'],
  ['property',  'عقارات', '🏠'],
  ['fashion',   'موضة وملابس', '👕'],
  ['kids',      'أطفال وألعاب', '🧸'],
  ['sports',    'رياضة وهوايات', '⚽'],
  ['pets',      'حيوانات وطيور', '🐾'],
  ['tools',     'معدات وأدوات شغل', '🧰'],
  ['parts',     'قطع غيار وإكسسوارات عربيات', '🔧'],
  ['services',  'خدمات', '🛠️'],
];

export const CONDITIONS = ['جديد', 'كالجديد', 'جيد', 'مستعمل', 'يحتاج تصليح'];

const DEMO_PIN = '1234';

export const DEMO_PHONES = ['01000000000', '01110000001', '01110000002', '01110000003', '01110000004'];

const USERS = [
  { name: 'أدمن السوق', phone: '01000000000', pin: '0000', governorate: 'القاهرة', is_admin: 1 },
  { name: 'سارة محمود', phone: '01110000001', pin: DEMO_PIN, governorate: 'القاهرة' },
  { name: 'أحمد حسن', phone: '01110000002', pin: DEMO_PIN, governorate: 'الجيزة' },
  { name: 'محمد علي', phone: '01110000003', pin: DEMO_PIN, governorate: 'الإسكندرية' },
  { name: 'منى إبراهيم', phone: '01110000004', pin: DEMO_PIN, governorate: 'الدقهلية' },
];

// [title, price, category slug, condition, governorate, city, negotiable, description, owner phone, featured]
const LISTINGS = [
  ['آيفون 12 برو 256 جيجا بحالة ممتازة', 24500, 'mobiles', 'كالجديد', 'القاهرة', 'مدينة نصر', 1, 'آيفون 12 برو 256 جيجا، بطارية 89%، معاه العلبة والشاحن الأصلي. استخدام سنة ونص بجراب من أول يوم.', '01110000001', 1],
  ['سامسونج جالاكسي S21 FE', 11500, 'mobiles', 'جيد', 'الجيزة', 'فيصل', 1, 'موبايل سامسونج S21 FE شاشة سليمة، فيه خدش صغير في الظهر. البيع لعدم الحاجة.', '01110000002', 0],
  ['لابتوب HP Core i7 جيل 11 رام 16', 21000, 'electronics', 'كالجديد', 'القاهرة', 'مصر الجديدة', 1, 'لابتوب HP بروسيسور i7 جيل 11، رام 16، SSD 512. شغال مفيش فيه أي عطل، مناسب للشغل والجرافيك.', '01110000001', 1],
  ['شاشة LG 43 بوصة سمارت', 7500, 'electronics', 'جيد', 'الإسكندرية', 'سموحة', 0, 'شاشة LG سمارت 43 بوصة، ريموت أصلي، جودة صورة ممتازة.', '01110000003', 0],
  ['بلايستيشن 4 سليم 500 جيجا + دراعين', 9500, 'electronics', 'جيد', 'القاهرة', 'المعادي', 1, 'بلايستيشن 4 سليم معاه دراعين ولعبتين (فيفا + جود أوف وور).', '01110000004', 0],
  ['تلاجة سامسونج 18 قدم نوفروست', 13000, 'appliances', 'جيد', 'القاهرة', 'شبرا', 1, 'تلاجة سامسونج 18 قدم نوفروست، تبريد ممتاز، البيع بسبب النقل.', '01110000002', 0],
  ['غسالة فول أوتوماتيك توشيبا 8 كيلو', 8500, 'appliances', 'كالجديد', 'الجيزة', 'الهرم', 0, 'غسالة توشيبا 8 كيلو فول أوتوماتيك، استخدام 8 شهور فقط ولسه في الضمان.', '01110000001', 1],
  ['مكيف كاريير 1.5 حصان بارد ساخن', 11000, 'appliances', 'جيد', 'الدقهلية', 'المنصورة', 1, 'مكيف كاريير 1.5 حصان بارد ساخن، شغال تمام ومعمله صيانة جديدة.', '01110000004', 0],
  ['كنبة 3 قطع خشب زان + ترابيزة', 15000, 'furniture', 'جيد', 'القاهرة', 'عين شمس', 1, 'كنبة 3 قطع خشب زان أصلي + ترابيزة وسط. القماش محتاج تغيير بسيط.', '01110000002', 0],
  ['سرير أطفال دورين خشب', 6000, 'furniture', 'جيد', 'الجيزة', 'أكتوبر', 0, 'سرير أطفال دورين خشب متين مع سلم أمان، مناسب من 3 لـ 12 سنة.', '01110000003', 0],
  ['مكتب مذاكرة + كرسي مريح', 2800, 'furniture', 'كالجديد', 'الإسكندرية', 'العجمي', 1, 'مكتب مذاكرة حديث + كرسي مكتب مريح قابل للتعديل.', '01110000004', 0],
  ['هيونداي فيرنا 2015 فابريكا', 385000, 'vehicles', 'جيد', 'القاهرة', 'حلوان', 1, 'فيرنا 2015، عداد 120 ألف، فابريكا بالكامل ما عدا رفرف أمامي. رخصة سنة.', '01110000002', 1],
  ['موتوسيكل حلاوة 150 سي سي', 28000, 'vehicles', 'مستعمل', 'الدقهلية', 'طلخا', 1, 'موتوسيكل حلاوة 150، موديل 2021، محتاج كاوتش خلفي.', '01110000003', 0],
  ['شقة 120 متر للبيع بالمقطم', 1350000, 'property', 'جيد', 'القاهرة', 'المقطم', 1, 'شقة 120 متر، 3 غرف، الدور التالت، تشطيب سوبر لوكس، بجانب الخدمات.', '01110000001', 0],
  ['غرفة للإيجار للطلبة بجوار جامعة القاهرة', 3500, 'property', 'جيد', 'الجيزة', 'بين السرايات', 0, 'غرفة مفروشة للإيجار للطلبة، بجوار جامعة القاهرة، عداد منفصل.', '01110000004', 0],
  ['جاكيت جلد رجالي أصلي مقاس L', 1800, 'fashion', 'كالجديد', 'الإسكندرية', 'ميامي', 1, 'جاكيت جلد طبيعي أصلي، اتلبس مرتين بس. مقاس L.', '01110000003', 0],
  ['شنطة يد نسائية ماركة', 950, 'fashion', 'جيد', 'القاهرة', 'التجمع', 1, 'شنطة يد نسائية، استخدام خفيف، بدون عيوب.', '01110000004', 0],
  ['عربية أطفال قابلة للطي', 2200, 'kids', 'جيد', 'الجيزة', 'الشيخ زايد', 1, 'عربية أطفال قابلة للطي، خفيفة وسهلة التخزين، نظيفة جداً.', '01110000001', 0],
  ['بيبي سايت + مشاية', 1300, 'kids', 'جيد', 'الدقهلية', 'المنصورة', 0, 'بيبي سايت + مشاية أطفال بحالة جيدة.', '01110000003', 0],
  ['عجلة ترين 26 بوصة', 4500, 'sports', 'جيد', 'القاهرة', 'مدينتي', 1, 'عجلة ترين 26 بوصة، 21 سرعة، فرامل ديسك. محتاجة ضبط نمرة بسيط.', '01110000002', 0],
  ['جهاز مشي كهربائي مستعمل', 9000, 'sports', 'جيد', 'الإسكندرية', 'المنتزه', 1, 'جهاز مشي كهربائي، شغال تمام، البيع لظروف السفر.', '01110000004', 0],
  ['مجموعة كتب ثانوية عامة حديثة', 600, 'sports', 'كالجديد', 'الجيزة', 'إمبابة', 0, 'مجموعة كتب خارجية ثانوية عامة (فيزياء وكيمياء وأحياء) نسخة حديثة.', '01110000001', 0],
  ['صيانة موبايلات وتابلت في البيت', 0, 'services', 'جديد', 'القاهرة', 'كل المحافظة', 1, 'خدمة صيانة موبايلات وتابلت لحد البيت: تغيير شاشات وبطاريات وسوفتوير. السعر حسب العطل.', '01110000002', 0],
  ['نقل عفش داخل القاهرة والجيزة', 0, 'services', 'جديد', 'الجيزة', 'كل المحافظة', 1, 'ونش نقل عفش + فك وتركيب على أيدي نجارين. الأسعار حسب المسافة والدور.', '01110000003', 0],
];

// M69: listings for the new categories (inserted after rentals so earlier demo IDs stay stable)
const EXTRA_LISTINGS = [
  ['قطة شيرازي عمر 4 شهور متطعمة', 3500, 'pets', 'جديد', 'القاهرة', 'التجمع الخامس', 1, 'قطة شيرازي أنثى عمرها 4 شهور، متطعمة وبتاكل أكل جاف. معاها كارنيه التطعيم.', '01110000004', 0, { pet_type: 'قطط', pet_age: '3-12 شهر', vaccinated: 'نعم', pet_gender: 'أنثى' }],
  ['ماكينة قهوة إسبريسو للكافيهات', 38000, 'tools', 'جيد', 'الجيزة', 'المهندسين', 1, 'ماكينة إسبريسو مجموعتين، شغالة بكفاءة، اتغير ليها الجاسكيت من شهرين. البيع لتغيير النشاط.', '01110000003', 0, { tool_type: 'معدات مطاعم وكافيهات', age_years: 3, warranty: 'منتهي' }],
  ['طقم كاوتش 4 قطع هيونداي إلنترا', 6500, 'parts', 'كالجديد', 'القاهرة', 'مدينة نصر', 1, 'كاوتش 205/55 R16 اتركب ومشي أقل من 3000 كم. النقش كامل.', '01110000002', 0, { part_type: 'كاوتش وجنوط', fits_brand: 'هيونداي' }],
];

// M48: rental demo listings (إيجار) — rate per period + min/max duration + deposit
// [title, rate, slug, cond, gov, city, desc, phone, period, min, max, deposit]
// Only vehicles/property/services can carry a rental (server/rent-policy.js), so the demo holds the
// two real rentals and nothing else. It used to hold eight, six of them in electronics, appliances
// and sports, inserted straight through SQL where the API's check could not see them: the form hid
// the option and the browse page showed the ad anyway.
const RENT_LISTINGS = [
  ['موتوسيكل هوندا CG 125 للإيجار', 150, 'vehicles', 'جيد', 'الجيزة', 'فيصل', 'موتوسيكل بحالة ميكانيكية ممتازة، رخصة سارية. للمشاوير اليومية أو الشغل. الخوذة متاحة.', '01110000003', 'day', 2, 30, 1500],
  ['عربية هيونداي فيرنا للإيجار (من المالك)', 7000, 'vehicles', 'جيد', 'القاهرة', 'حلوان', 'فيرنا 2015 فابريكا، تكييف شغال، استهلاك بنزين ممتاز. للاستخدام الشخصي جوه القاهرة والجيزة.', '01110000002', 'week', 1, 8, 10000],
];

// The six that used to be rentals in categories the API refuses. They were never rentals in the
// first place: a laptop, a camera, a washer, a console, a freezer and a bike are things you sell.
// Same categories, same sellers, same descriptions, sale instead of rent.
// [title, price, slug, cond, gov, city, desc, phone, views]
const SALE_FROM_RENT = [
  ['كاميرا كانون EOS 250D', 9500, 'electronics', 'كالجديد', 'القاهرة', 'مدينة نصر', 'كاميرا DSLR مع عدسة 18-55 وبطاريتين وشاحن وشنطة. استعمال خفيف، والاستلام بمعاينة.', '01110000002', 140],
  ['لاب توب HP Core i7 جيل 11', 14500, 'electronics', 'كالجديد', 'الجيزة', 'الهرم', 'لاب توب i7 جيل 11، رام 16، SSD — مناسب للشغل والمونتاج والبرمجة. بيتسلم بشاحن وماوس.', '01110000001', 96],
  ['غسالة توشيبا 8 كيلو فول أوتوماتيك', 6200, 'appliances', 'كالجديد', 'الجيزة', 'الهرم', 'غسالة فول أوتوماتيك شغالة تمام. اشتغلت سنة واحدة في بيت صغير.', '01110000001', 63],
  ['بلايستيشن 5 مع يدين ولعبتين', 21000, 'sports', 'كالجديد', 'الدقهلية', 'المنصورة', 'PS5 نسخة ديجيتال مع ذراعين ولعبتين (فيفا + لعبة مغامرات). مفيش خدش ولا صيانة.', '01110000004', 210],
  ['ديب فريزر كريازي 5 درج', 7800, 'appliances', 'جيد', 'الإسكندرية', 'سيدي جابر', 'ديب فريزر كريازي 5 درج، تجميد ممتاز. البيع لسفر.', '01110000001', 44],
  ['دراجة هوائية جبلية 26 بوصة', 3500, 'sports', 'جيد', 'القاهرة', 'المعادي', 'عجلة جبلية 26 بوصة، فرامل ديسك، حالة كويسة جدًا. مناسبة للتريض اليومي على الكورنيش.', '01110000004', 71],
];

export function seed({ force = false } = {}) {
  const count = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (count > 0 && !force) return false;
  // production guard: the demo admin uses PIN 0000, so demo data must never reach a real database
  if (process.env.NODE_ENV === 'production' && process.env.SOUQ_ALLOW_DEMO !== '1') {
    // production: no demo users or listings. Only the categories, plus one admin from SOUQ_ADMIN_PHONE / SOUQ_ADMIN_PIN (set once, then change the PIN in the app).
    const ph = String(process.env.SOUQ_ADMIN_PHONE || ''), pn = String(process.env.SOUQ_ADMIN_PIN || '');
    if (!/^01\d{9}$/.test(ph) || !/^\d{6}$/.test(pn) || ['0000', '1234', '000000', '123456'].includes(pn)) {
      throw new Error('[security] empty production database: set SOUQ_ADMIN_PHONE (01xxxxxxxxx) and SOUQ_ADMIN_PIN (exactly 6 digits, not 123456) in .env to create the first admin. Demo data is never created in production (SOUQ_ALLOW_DEMO=1 only for a throwaway demo).');
    }
    const insC = db.prepare('INSERT INTO categories(slug,name_ar,icon,sort) VALUES (?,?,?,?)');
    CATEGORIES.forEach(([slug, name, icon], i) => insC.run(slug, name, icon, i));
    db.prepare('INSERT INTO users(name,phone,pin,governorate,is_admin,deals_completed) VALUES (?,?,?,?,1,0)').run('مدير السوق', ph, pn, 'القاهرة');
    return true;
  }
  if (force) {
    for (const t of ['messages','conversations','offers','ratings','reports','saved_searches','favorites','listing_images','listings','sessions','users','categories','settings','notifications','wanted_posts','search_terms','listing_views','price_history','blocks','rent_requests']) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    db.prepare("DELETE FROM sqlite_sequence").run();
    // A forced reseed empties the box: every uploaded file goes, chat media included, so every row in
    // media goes with them. Leaving the chat rows behind would point at files that no longer exist, and
    // leaving the chat files behind would leave the disk holding pictures no row can account for.
    db.prepare('DELETE FROM media').run();
    for (const dir of [UPLOADS_DIR, CHAT_MEDIA_DIR]) {
      try { for (const f of fs.readdirSync(dir)) fs.unlinkSync(`${dir}/${f}`); } catch {}
    }
  }

  const insCat = db.prepare('INSERT INTO categories(slug,name_ar,icon,sort) VALUES (?,?,?,?)');
  CATEGORIES.forEach(([slug, name, icon], i) => insCat.run(slug, name, icon, i));

  const insUser = db.prepare('INSERT INTO users(name,phone,pin,governorate,is_admin,deals_completed) VALUES (?,?,?,?,?,?)');
  const userIds = {};
  for (const u of USERS) userIds[u.phone] = insUser.run(u.name, u.phone, u.pin, u.governorate, u.is_admin ? 1 : 0, Math.floor(Math.random() * 6)).lastInsertRowid;
  // M63: two sellers are phone-verified in the demo data (سارة و منى)
  db.prepare("UPDATE users SET verified=1 WHERE phone IN ('01110000001','01110000004')").run();

  const catId = Object.fromEntries(db.prepare('SELECT slug,id FROM categories').all().map(r => [r.slug, r.id]));
  const catIcon = Object.fromEntries(CATEGORIES.map(([s, , i]) => [s, i]));

  const insListing = db.prepare(`INSERT INTO listings(user_id,title,description,price,negotiable,category_id,condition,governorate,city,status,featured,views,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?, datetime('now', ?))`);
  const insImg = db.prepare('INSERT INTO listing_images(listing_id,filename,position) VALUES (?,?,?)');

  const listingIds = [];
  LISTINGS.forEach((L, i) => {
    const [title, price, slug, cond, gov, city, neg, desc, phone, feat] = L;
    const id = insListing.run(userIds[phone], title, desc, price, neg ? 1 : 0, catId[slug], cond, gov, city, 'active', feat ? 1 : 0, 20 + Math.floor(Math.random() * 400), `-${LISTINGS.length - i} hours`).lastInsertRowid;
    listingIds.push(id);
    insImg.run(id, writePlaceholder(UPLOADS_DIR, title, catIcon[slug], i), 0);
    if (i % 3 === 0) insImg.run(id, writePlaceholder(UPLOADS_DIR, title, catIcon[slug], i + 1), 1);
  });

  // M62: structured specs for seeded listings (المواصفات)
  const SEED_ATTRS = {
    'آيفون 12 برو 256 جيجا بحالة ممتازة': { brand: 'آيفون', storage: '256 جيجا', ram: '6 جيجا', tax: 'مدفوع الضريبة', battery: 89, box: 'بالعلبة والشاحن' },
    'سامسونج جالاكسي S21 FE': { brand: 'سامسونج', storage: '128 جيجا', ram: '8 جيجا', tax: 'مدفوع الضريبة', battery: 92, box: 'الجهاز والشاحن' },
    'لابتوب HP Core i7 جيل 11 رام 16': { type: 'لاب توب', brand: 'إتش بي', processor: 'Core i7', ram: '16 جيجا', warranty: 'منتهي' },
    'شاشة LG 43 بوصة سمارت': { type: 'شاشة / تلفزيون', brand: 'إل جي', warranty: 'منتهي' },
    'بلايستيشن 4 سليم 500 جيجا + دراعين': { type: 'بلايستيشن وألعاب', brand: 'سوني', warranty: 'بدون ضمان' },
    'تلاجة سامسونج 18 قدم نوفروست': { type: 'تلاجة', brand: 'سامسونج', warranty: 'منتهي', age_years: 4 },
    'غسالة فول أوتوماتيك توشيبا 8 كيلو': { type: 'غسالة', brand: 'توشيبا', warranty: 'ساري', age_years: 1 },
    'مكيف كاريير 1.5 حصان بارد ساخن': { type: 'تكييف', brand: 'أخرى', warranty: 'ساري', age_years: 2 },
    'كنبة 3 قطع خشب زان + ترابيزة': { material: 'خشب', rooms_fit: 'انتريه/صالون' },
    'سرير أطفال دورين خشب': { material: 'خشب', rooms_fit: 'أطفال' },
    'مكتب مذاكرة + كرسي مريح': { material: 'خشب', rooms_fit: 'مكتب' },
    'هيونداي فيرنا 2015 فابريكا': { brand: 'هيونداي', year: 2015, kilometers: 120000, transmission: 'مانيوال', fuel: 'بنزين' },
    'موتوسيكل حلاوة 150 سي سي': { brand: 'أخرى', year: 2021, kilometers: 8000, fuel: 'بنزين' },
    'شقة 120 متر للبيع بالمقطم': { rooms: 3, area: 120, finishing: 'سوبر لوكس', furnished: 'لا' },
    'غرفة للإيجار للطلبة بجوار جامعة القاهرة': { rooms: 1, area: 25, finishing: 'لوكس', furnished: 'نعم' },
    'جاكيت جلد رجالي أصلي مقاس L': { size: 'L', for_gender: 'رجالي' },
    'شنطة يد نسائية ماركة': { for_gender: 'حريمي' },
    'عربية أطفال قابلة للطي': { age: '1-3 سنين' },
    'بيبي سايت + مشاية': { age: 'حديث ولادة' },
    'عجلة ترين 26 بوصة': { sport_kind: 'دراجات' },
    'جهاز مشي كهربائي مستعمل': { sport_kind: 'جيم ولياقة' },
    'لاب توب HP Core i7 جيل 11': { type: 'لاب توب', brand: 'إتش بي', processor: 'Core i7', ram: '16 جيجا', warranty: 'منتهي' },
    'غسالة توشيبا 8 كيلو فول أوتوماتيك': { type: 'غسالة', brand: 'توشيبا', warranty: 'ساري', age_years: 1 },
    'بلايستيشن 5 مع يدين ولعبتين': { brand: 'سوني', warranty: 'ساري' },
    'كاميرا كانون EOS 250D': { brand: 'أخرى', warranty: 'منتهي' },
    'موتوسيكل هوندا CG 125 للإيجار': { brand: 'هوندا', year: 2019, kilometers: 22000, fuel: 'بنزين' },
    'عربية هيونداي فيرنا للإيجار (من المالك)': { brand: 'هيونداي', year: 2018, kilometers: 160000, transmission: 'مانيوال', fuel: 'بنزين' },
    'ديب فريزر كريازي 5 درج': { brand: 'كريازي', warranty: 'ساري' },
    'دراجة هوائية جبلية 26 بوصة': { sport_kind: 'دراجات' },
  };
  const upAttrs = db.prepare('UPDATE listings SET attrs=? WHERE title=?');
  for (const [t, a] of Object.entries(SEED_ATTRS)) upAttrs.run(JSON.stringify(a), t);

  const insRent = db.prepare(`INSERT INTO listings(user_id,title,description,price,negotiable,category_id,condition,governorate,city,status,featured,views,listing_type,rent_period,rent_min,rent_max,rent_deposit,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now', ?))`);
  for (const row of RENT_LISTINGS) {
    if (!rentAllowed(row[2])) throw new Error(`[seed] rental ad in a category the API refuses: ${row[0]} (${row[2]})`);
  }
  RENT_LISTINGS.forEach((L, i) => {
    const [title, rate, slug, cond, gov, city, desc, phone, period, rmin, rmax, dep] = L;
    const id = insRent.run(userIds[phone], title, desc, rate, 1, catId[slug], cond, gov, city, 'active', 0, 15 + Math.floor(Math.random() * 200), 'rent', period, rmin, rmax, dep, `-${25 + i * 3} days`).lastInsertRowid;
    insImg.run(id, writePlaceholder(UPLOADS_DIR, title, catIcon[slug], 40 + i), 0);
  });

  SALE_FROM_RENT.forEach((L, i) => {
    const [title, price, slug, cond, gov, city, desc, phone, views] = L;
    const id = insListing.run(userIds[phone], title, desc, price, 1, catId[slug], cond, gov, city, 'active', 0, views, `-${20 + i * 5} days`).lastInsertRowid;
    insImg.run(id, writePlaceholder(UPLOADS_DIR, title, catIcon[slug], 60 + i), 0);
  });

  EXTRA_LISTINGS.forEach((L, i) => {
    const [title, price, slug, cond, gov, city, neg, desc, phone, feat, at] = L;
    const id = insListing.run(userIds[phone], title, desc, price, neg ? 1 : 0, catId[/** @type {string} */ (slug)], cond, gov, city, 'active', feat ? 1 : 0, 30 + Math.floor(Math.random() * 100), `-${3 + i} hours`).lastInsertRowid;
    db.prepare('UPDATE listings SET attrs=? WHERE id=?').run(JSON.stringify(at), id);
    insImg.run(id, writePlaceholder(UPLOADS_DIR, title, catIcon[/** @type {string} */ (slug)], 60 + i), 0);
  });

  // M74: donation-at-symbolic-price demo listings (price is a token amount, fixed, not negotiable)
  const DONATE_LISTINGS = [
    ['سرير أطفال خشب بحالة كويسة', 50, 'kids', 'جيد', 'القاهرة', 'شبرا', 'سرير أطفال خشب مع مرتبة. بنتبرع بيه لأي أسرة محتاجة بسعر رمزي.', '01110000003'],
    ['كتب مدرسية إعدادي (طقم كامل)', 20, 'sports', 'جيد', 'الجيزة', 'إمبابة', 'طقم كتب إعدادي كامل، متبرع بيه بسعر رمزي لطالب محتاج.', '01110000002'],
    ['غسالة نص أوتوماتيك شغالة', 100, 'appliances', 'جيد', 'الدقهلية', 'المنصورة', 'غسالة شغالة بتتبرع بيها بسعر رمزي لأسرة محتاجة. الاستلام من المكان.', '01110000003'],
  ];
  DONATE_LISTINGS.forEach((L, i) => {
    const [title, price, slug, cond, gov, city, desc, phone] = L;
    const id = insListing.run(userIds[phone], title, desc, price, 0, catId[slug], cond, gov, city, 'active', 0, 20 + i, `-${2 + i} hours`).lastInsertRowid;
    db.prepare("UPDATE listings SET listing_type='donate', attrs='{}' WHERE id=?").run(id);
    insImg.run(id, writePlaceholder(UPLOADS_DIR, title, catIcon[slug], 80 + i), 0);
  });

  // Past/completed rentals (accepted, end_reminded=1) so rental yield analytics have realistic history.
  // Story: rented, returned. The motorbike is out right now. Both rows point at real rentals: the
  // demo used to attach this history to cameras and washing machines that are now sale ads.
  const insPastRent = db.prepare("INSERT INTO rent_requests(listing_id,renter_id,start_date,periods,total,status,end_reminded,created_at) VALUES (?,?,?,?,?,'accepted',1,datetime('now','-30 days'))");
  const pastRentals = [
    ['موتوسيكل هوندا CG 125 للإيجار', '01110000004', '-20 days', 5, 750],            // mona rode mohamed's bike 5 days
    ['عربية هيونداي فيرنا للإيجار (من المالك)', '01110000003', '-28 days', 2, 14000],  // mohamed rented ahmed's car 2 weeks
    ['موتوسيكل هوندا CG 125 للإيجار', '01110000002', '-5 days', 12, 1800],            // ahmed has it NOW, 12 days
  ];
  for (const [t, renter, since, periods, total] of pastRentals) {
    const l = db.prepare('SELECT id FROM listings WHERE title=?').get(t);
    const sd = db.prepare("SELECT date('now', ?) d").get(since).d;
    if (l) insPastRent.run(l.id, userIds[renter], sd, periods, total);
  }

  // One pending rental request for the demo (سارة تطلب عربية أحمد)
  const rentable = db.prepare("SELECT id FROM listings WHERE listing_type='rent' AND user_id=? ORDER BY id LIMIT 1").get(userIds['01110000002']);
  if (rentable) db.prepare('INSERT INTO rent_requests(listing_id,renter_id,start_date,periods,total) VALUES (?,?,?,?,?)')
    .run(rentable.id, userIds['01110000004'], '2026-12-01', 3, 21000);

  // M58 sold history so time-to-sell analytics have realistic market data
  const insSold = db.prepare(`INSERT INTO listings(user_id,title,description,price,negotiable,category_id,condition,governorate,city,status,featured,views,created_at,sold_at)
    VALUES (?,?,?,?,1,?,'جيد','القاهرة','مدينة نصر','sold',0,50,datetime('now',?),datetime('now',?))`);
  const soldSeed = [
    ['آيفون 11 128 جيجا بحالة كويسة', 8500, 'electronics', '01110000001', 30, 25], // sara: 5 days to sell
    ['ساعة كاسيو أصلية بالعلبة', 900, 'fashion', '01110000001', 20, 12],             // sara: 8 days
    ['عجلة رياضية 27 سرعة', 1500, 'sports', '01110000004', 25, 5],                   // mona: 20 days
    ['تلاجة نوفروست 14 قدم', 4200, 'appliances', '01110000002', 40, 28],             // ahmed: 12 days
    ['كنبة قطيفة 4 مقاعد', 2800, 'furniture', '01110000003', 50, 20],                // mohamed: 30 days
  ];
  for (const [t, p, slug, phone, cd, sd] of soldSeed)
    insSold.run(userIds[phone], t, 'إعلان اتباع — سجل تاريخي للتحليلات.', p, catId[slug], `-${cd} days`, `-${sd} days`);

  // Seed ratings so trust badges show
  const insRating = db.prepare('INSERT INTO ratings(rater_id,ratee_id,listing_id,stars,comment) VALUES (?,?,?,?,?)');
  insRating.run(userIds['01110000002'], userIds['01110000001'], listingIds[0], 5, 'بائع محترم والموبايل زي الوصف بالظبط.');
  insRating.run(userIds['01110000003'], userIds['01110000001'], listingIds[2], 5, 'تعامل راقي وتسليم في المعاد.');
  insRating.run(userIds['01110000004'], userIds['01110000001'], listingIds[11], 4, 'كويس بس اتأخر شوية في الرد.');
  insRating.run(userIds['01110000001'], userIds['01110000002'], listingIds[5], 4, 'التلاجة كويسة والتعامل سهل.');
  db.prepare("UPDATE users SET deals_completed=7 WHERE phone='01110000001'").run();
  db.prepare("UPDATE users SET deals_completed=3 WHERE phone='01110000002'").run();

  // Seed wanted posts (اطلبها)
  const insWanted = db.prepare('INSERT INTO wanted_posts(user_id,title,category_id,max_budget,governorate,description) VALUES (?,?,?,?,?,?)');
  insWanted.run(userIds['01110000004'], 'مطلوب آيفون 11 أو 12 بحالة كويسة', catId['mobiles'], 15000, 'الدقهلية', 'مطلوب آيفون 11 أو 12، بطارية فوق 85%، مفيش خدوش في الشاشة. الميزانية لحد 15 ألف.');
  insWanted.run(userIds['01110000002'], 'مطلوب ترابيزة أطفال للمذاكرة', catId['furniture'], 2000, 'الجيزة', 'ترابيزة مذاكرة لطفل 7 سنين مع كرسي، حالة جيدة.');
  insWanted.run(userIds['01110000003'], 'مطلوب غسالة أوتوماتيك مستعملة', catId['appliances'], 7000, 'الإسكندرية', 'غسالة 7 أو 8 كيلو شغالة تمام، معاينة قبل الدفع.');

  // Initial price history for seeded listings (نزل سعرها)
  db.prepare('INSERT INTO price_history(listing_id,price) SELECT id, price FROM listings').run();

  // Migration 13 made places data. Seeded listings carry the governorate and city as text, so they are
  // linked here the same way the migration links existing rows: by name, inside the same governorate.
  // A listing whose city is not in the starter list keeps its text and a null city_id, which is a valid
  // shape (the picker offers the cities the table has, and the text stays for display).
  db.prepare('UPDATE listings SET governorate_id=(SELECT id FROM governorates g WHERE g.name_ar=listings.governorate) WHERE governorate_id IS NULL').run();
  db.prepare('UPDATE listings SET city_id=(SELECT c.id FROM cities c WHERE c.name_ar=listings.city AND c.governorate_id=listings.governorate_id) WHERE city_id IS NULL AND governorate_id IS NOT NULL').run();
  db.prepare('UPDATE users SET governorate_id=(SELECT id FROM governorates g WHERE g.name_ar=users.governorate) WHERE governorate_id IS NULL').run();

  // Demo data follows the same rule as real data: a file the app wrote has an owner row (legacy=0).
  // Leaving the demo files unrecorded would hand them to the cleanup job as garbage while
  // listing_images still points at them, and every demo card would break. The backfill skips them by
  // name for a different reason: legacy=1 promises "never delete", and these are regenerated.
  db.prepare(`INSERT OR IGNORE INTO media(user_id,kind,key,legacy)
    SELECT l.user_id, 'listing', '/uploads/' || li.filename, 0
    FROM listing_images li JOIN listings l ON l.id = li.listing_id`).run();
  // The byte count is a stat, so it is written here and not in SQL: a row left at 0 bytes is
  // invisible to the storage cap (SUM(bytes)) and reads as a file that was never written.
  const setSize = db.prepare('UPDATE media SET bytes=?, checksum=? WHERE key=?');
  for (const row of db.prepare("SELECT key FROM media WHERE kind='listing'").all()) {
    const name = String(row.key).replace('/uploads/', '');
    setSize.run(fileBytes(UPLOADS_DIR, name), fileChecksum(UPLOADS_DIR, name), row.key);
  }

  // Seed trending searches (الأكتر بحثًا)
  const insTerm = db.prepare("INSERT INTO search_terms(q,count,last_at) VALUES (?,?,datetime('now'))");
  [['آيفون', 42], ['موبايل سامسونج', 31], ['كنبة', 27], ['تلاجة', 24], ['لاب توب', 19], ['ترابيزة', 12], ['غسالة', 11], ['بلايستيشن', 8]]
    .forEach(([q, c]) => insTerm.run(q, c));

  setSetting('store_name', 'سوق المستعمل');
  setSetting('announcement', 'نسخة عرض تجريبية — كل البيانات والصور للتوضيح فقط');
  setSetting('featured_price', '15');
  assertRentCategories();
  // Seeding is a bulk import, so it invalidates the planner's statistics: a database seeded in
  // production would otherwise start with an empty sqlite_stat1 and a ~30ms feed page. Migration 17
  // explains what that costs; this is the second place that has to re-run it.
  db.exec('ANALYZE');
  return true;
}

// A rule the demo data can ignore is not a rule. The seed writes listings with raw SQL, so the API's
// check never runs on them: on 10 Dec 2026 the form hid «إيجار» for electronics and the browse page
// showed six rental ads there anyway. This reads the database instead of the arrays, so a new insert
// path is covered too, and seed() calls it before it reports success.
export function assertRentCategories() {
  const bad = db.prepare(`SELECT l.title, c.slug FROM listings l JOIN categories c ON c.id=l.category_id
    WHERE l.listing_type='rent' AND c.slug NOT IN (${RENT_CATEGORIES.map(() => '?').join(',')})`).all(...RENT_CATEGORIES);
  if (bad.length) throw new Error(`[seed] rental ads in categories the API refuses: ${bad.map((b) => `${b.title} (${b.slug})`).join(', ')}`);
  return true;
}

if (process.argv[1] && process.argv[1].endsWith('seed.js')) {
  const done = seed({ force: process.argv.includes('--force') });
  console.log(done ? 'Seeded demo data.' : 'Database already seeded.');
}
