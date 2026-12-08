// Owner-only lost-access tool, run on the server machine:  npm run reset-pin -- 01xxxxxxxxx
// Sets a random one-time 6-digit PIN, prints it in this window only (never stored in clear), signs the account out everywhere.
import crypto from 'node:crypto';
import db, { hashPin } from '../server/db.js';
const phone = process.argv[2];
if (!/^\d{11}$/.test(phone || '')) { console.error('Usage: npm run reset-pin -- <11-digit phone>'); process.exit(1); }
const u = db.prepare('SELECT id FROM users WHERE phone=?').get(phone);
if (!u) { console.error('No account with that phone.'); process.exit(1); }
let pin; do { pin = String(crypto.randomInt(100000, 1000000)); } while (/^(\d)\1{5}$/.test(pin) || pin === '123456' || pin === '654321');
db.prepare('UPDATE users SET pin=?, reset_hash=NULL, reset_expires=NULL WHERE id=?').run(hashPin(pin), u.id);
db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
console.log(`New PIN for ${phone}: ${pin}\nTell the person to log in and change it (Account > Change PIN). All their sessions were signed out.`);
