import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  // Emoji stay as colorful emoji (owner preference). Lucide is used only for nav, admin and status icons.
  build: { outDir: 'dist', sourcemap: false },
});
