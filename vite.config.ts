import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { minifySync, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { repository } from './package.json' with { type: 'json' };
import { wikiPage } from './wiki/page.ts';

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
        // Browsers old enough for .woff have no service workers. The last three are for other sites and search engines.
        const names = [...new Set([...Object.keys(bundle), ...readdirSync(publicDir).filter((name) => !name.startsWith('.'))])].filter((f) => !/\.(woff|map)$|^(404\.html|preview\.png|robots\.txt)$/.test(f) && !needless(f)).sort();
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

/**
 * Makes the exporter small enough for a bookmark, which Firefox cuts off at 65,536 characters. The file itself stays
 * readable. OPENLAB_HOME is where src/ui/bookmarklet.tsx puts the studio's address.
 */
function smallExporter(): Plugin {
  return {
    name: 'small-exporter',
    enforce: 'pre',
    load(id) {
      if (!id.endsWith('/exporter/openlabanda-exporter.js?raw')) return null;
      const file = id.replace('?raw', '');
      this.addWatchFile(file);
      const { code, errors } = minifySync(file, readFileSync(file, 'utf8').replace(/^const OPENLAB = .*;$/m, 'const OPENLAB = OPENLAB_HOME;'));
      if (errors.length || !code.includes('OPENLAB_HOME')) throw new Error(`The exporter can't be made small: ${errors[0]?.message ?? 'it no longer has an OPENLAB line'}`);
      return `export default ${JSON.stringify(code)}`;
    },
  };
}

/** Writes progress-wiki/index.html next to the studio. It isn't in the bundle, so nobody downloads it along with the studio. */
function progressWiki(): Plugin {
  return {
    name: 'progress-wiki',
    apply: 'build',
    writeBundle({ dir }, bundle) {
      const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
      const font = (family: string, weight: string, file: string) => {
        const built = Object.keys(bundle).find((f) => f.includes(file) && f.endsWith('.woff2'));
        if (!built) throw new Error(`The progress wiki needs the font ${file}, and the studio no longer has it.`);
        return `@font-face { font-family: '${family}'; font-weight: ${weight}; font-display: swap; src: url('../${built}') format('woff2'); }`;
      };
      const page = wikiPage({
        roadmap: read('./ROADMAP.md'), changelog: read('./CHANGELOG.md'), scope: read('./docs/scope.md'),
        css: read('./wiki/style.css'), js: read('./wiki/page.js'), today: new Date(),
        repo: repository.url.replace(/^git\+|\.git$/g, ''),
        fonts: [
          font('Jost Variable', '100 900', 'jost-latin-wght-normal'),
          ...['400', '500', '600'].map((w) => font('Barlow Semi Condensed', w, `barlow-semi-condensed-latin-${w}-normal`)),
        ].join('\n'),
      });
      mkdirSync(join(dir!, 'progress-wiki'), { recursive: true });
      writeFileSync(join(dir!, 'progress-wiki/index.html'), page);
    },
  };
}

export default defineConfig({
  // Relative URLs work at openlabanda.studio, in a folder of another site, and anywhere else.
  base: './',
  plugins: [smallExporter(), react(), offline(), progressWiki()],
  build: { target: 'es2023' },
  test: {
    setupFiles: ['test/setup.ts'], include: ['test/**/*.test.ts'],
    // The audio library for Node now and then loses a moment of sound when the computer is busy. The report names what was repeated.
    retry: process.env.CI ? 1 : 0,
    // Only reached when something hangs, also on a slow or busy computer. test/setup.ts does the same for vi.waitFor.
    testTimeout: 60_000, hookTimeout: 120_000, expect: { poll: { timeout: 20_000 } },
  },
});
