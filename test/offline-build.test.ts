/** What the build puts on the list of files that every browser downloads in advance. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import { expect, it } from 'vitest';
import config from '../vite.config.ts';
import { dependencies } from '../package.json';

it('leaves the online library out when no server is configured', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'openlabanda-build-'));
  try {
    const [publicDir, dist] = [join(dir, 'public'), join(dir, 'dist')];
    await Promise.all([mkdir(publicDir), mkdir(join(dist, 'assets'), { recursive: true })]);
    const chunk = (id: string, isDynamicEntry = true) => ({ type: 'chunk', isDynamicEntry, moduleIds: [`C:/x/${id}`] });
    // Copied as they are. The privacy page has to open without internet too, and nobody in the studio needs the others.
    const copied = ['404.html', 'preview.png', 'privacy.html', 'robots.txt'];
    const bundle = { 'index.html': { type: 'asset' }, 'assets/app.js': chunk('src/main.tsx', false), 'assets/mp3.js': chunk('src/export/mp3-core.ts'), 'assets/online.js': chunk('node_modules/@firebase/database/dist/index.esm.js') };
    for (const name of [...Object.keys(bundle), ...copied]) writeFileSync(join(dist, name), name);
    for (const name of copied) writeFileSync(join(publicDir, name), name);
    const plugin = (config.plugins as unknown[]).flat().find((p) => (p as Plugin).name === 'offline') as { configResolved(c: object): void; writeBundle: { handler(o: object, b: object): void } };
    const build = (env: object) => {
      plugin.configResolved({ publicDir, env });
      plugin.writeBundle.handler({ dir: dist }, bundle);
      return [...readFileSync(join(dist, 'sw.js'), 'utf8').matchAll(/"([^"]+)": "sha256/g)].map((m) => m[1]);
    };
    expect(build({})).toEqual(['assets/app.js', 'assets/mp3.js', 'index.html', 'privacy.html']);
    expect(build({ VITE_FIREBASE_API_KEY: 'k', VITE_DOORMAN_URL: 'https://x' })).toContain('assets/online.js');
  } finally { rmSync(dir, { recursive: true }); }
});

it('names everything the app is built with in the licences that come with it', () => {
  const text = readFileSync(new URL('../public/licenses.txt', import.meta.url), 'utf8');
  for (const name of [...Object.keys(dependencies), 'LAME 3.100', 'Basic Pitch']) expect(text).toContain(name);
});
