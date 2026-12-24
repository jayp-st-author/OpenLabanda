import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const browserBuild = (path: string) => fileURLToPath(new URL(`node_modules/@firebase/${path}`, import.meta.url));
/** The tests that need the Firebase emulators. `npm run test:online` starts those first. */
export default defineConfig({
  // The build of the Firebase library that browsers get, a fresh one for each tab of a test.
  resolve: { alias: { '@firebase/auth': browserBuild('auth/dist/esm/index.js'), '@firebase/database': browserBuild('database/dist/index.esm.js'), '@firebase/util': browserBuild('util/dist/index.esm.js') } },
  test: {
    setupFiles: ['test/setup.ts'], include: ['test/online/*.emulator.ts'], testTimeout: 60_000, hookTimeout: 60_000, maxWorkers: 2,
    // The numbers it prints are part of what it is for.
    silent: false,
    server: { deps: { inline: [/firebase/, /[\\/]idb[\\/]/] } },
  },
});
