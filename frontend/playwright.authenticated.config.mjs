import { defineConfig } from '@playwright/test';
import guest from './playwright.config.mjs';

// The ordinary guest suite never picks up these isolated authenticated tests.
// Run only through backend/tests/authenticated-browser-check.cjs.
export default defineConfig({
  ...guest,
  testMatch: '**/*.journey.mjs',
  timeout: 120_000,
  globalTimeout: 300_000,
});
