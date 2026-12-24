import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/** Writes sw.js: the service worker with every built file and its hash, so the studio opens without internet. */
function offline(): Plugin {
  let publicDir = '';
  let online = false;
  return {
    name: 'offline',
    apply: 'build',
    configResolved({ publicDir: dir, env }) { publicDir = dir; online = !!(env.VITE_FIREBASE_API_KEY && env.VITE_DOORMAN_URL); },
    writeBundle: {
      order: 'post',
      handler({ dir }, bundle) {
        // Without a server nothing ever loads its library, so nobody has to download it in advance.
        const needless = (f: string) => {
          const file = bundle[f];
          return !online && file?.type === 'chunk' && file.isDynamicEntry && file.moduleIds.some((id) => id.includes('/node_modules/@firebase/'));
        };
        // Browsers old enough for .woff have no service workers.
        const names = [...new Set([...Object.keys(bundle), ...readdirSync(publicDir)])].filter((f) => !/\.(woff|map)$/.test(f) && !needless(f)).sort();
        const files = Object.fromEntries(names.map((f) => [f, `sha256-${createHash('sha256').update(readFileSync(join(dir!, f))).digest('base64')}`]));
        const version = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 12);
        const code = readFileSync(new URL('./src/ui/offline-worker.js', import.meta.url), 'utf8')
          .replace('const FILES = {};', () => `const FILES = ${JSON.stringify(files, null, 2)};`)
          .replace("const VERSION = '';", `const VERSION = '${version}';`);
        if (!code.includes(version)) throw new Error('The service worker no longer has a place for its list of files.');
        writeFileSync(join(dir!, 'sw.js'), code);
      },
    },
  };
}

export default defineConfig({
  // GitHub Pages serves the app from /openlab-studio/; relative URLs work there and anywhere else.
  base: './',
  plugins: [react(), offline()],
  build: { target: 'es2023' },
  test: {
    setupFiles: ['test/setup.ts'], include: ['test/**/*.test.ts'],
    // Only reached when something hangs, also on a slow or busy computer. test/setup.ts does the same for vi.waitFor.
    testTimeout: 60_000, hookTimeout: 120_000, expect: { poll: { timeout: 20_000 } },
  },
});
