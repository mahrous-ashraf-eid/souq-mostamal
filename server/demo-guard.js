// v1.0.9: هل القاعدة فيها بيانات العرض؟ (حسابات 011100000xx أو الأدمن التجريبي 01000000000)
// الغرض: التشغيل الحقيقي (NODE_ENV=production) يرفض يقوم على قاعدة فيها بيانات عرض،
// وكمان عشان الشاشة تقدر تقول للمالك إن فيه داتا تجريبية لسه.
import db from './db.js';
import { DEMO_PHONES } from './seed.js';

export function demoData() {
  const ph = DEMO_PHONES.map(() => '?').join(',');
  const users = db.prepare(`SELECT COUNT(*) c FROM users WHERE phone IN (${ph})`).get(...DEMO_PHONES).c;
  const listings = db.prepare(`SELECT COUNT(*) c FROM listings WHERE user_id IN (SELECT id FROM users WHERE phone IN (${ph}))`).get(...DEMO_PHONES).c;
  return { users, listings, total: users + listings };
}
