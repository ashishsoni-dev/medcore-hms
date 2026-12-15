import { defineConfig } from 'vitest/config';

// This config is for isolated React tests only; Next.js remains the app bundler.
export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    include: ['tests/components/**/*.test.tsx'],
    environment: 'jsdom',
    environmentOptions: { jsdom: { url: 'http://127.0.0.1:3000/' } },
    globals: false,
    testTimeout: 10000,
    fileParallelism: false,
  },
});
