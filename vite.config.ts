import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // GitHub Pages serves the app from /openlab-studio/; relative URLs work there and anywhere else.
  base: './',
  plugins: [react()],
  build: { target: 'es2023' },
  test: { setupFiles: ['test/setup.ts'], include: ['test/**/*.test.ts'], testTimeout: 20_000 },
});
