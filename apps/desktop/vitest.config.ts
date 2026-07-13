import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Pure-logic tests only (tour engine is DOM-free by design), so `node` env is
// enough — no jsdom needed. Mirror the `@` alias from vite.config.ts.
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'node',
  },
});
