// Prepares ./www for Capacitor: a tiny offline page. The app itself loads from server.url in capacitor.config.json (your HTTPS address).
import { rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const here = fileURLToPath(new URL('..', import.meta.url));
const out = join(here, 'www');
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
copyFileSync(join(here, '../web/public/offline.html'), join(out, 'index.html'));
console.log('www ready');
