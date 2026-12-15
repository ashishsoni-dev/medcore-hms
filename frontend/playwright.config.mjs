import { defineConfig } from '@playwright/test';
import { createRequire } from 'node:module';

// Reuse the already tested local Chrome/Edge discovery. A fresh backend build
// is required. Do not download another browser or fall back to a remote one.
const require = createRequire(import.meta.url);
const { chromePath } = require('../backend/dist/prescriptions/prescription-pdf.js');

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.mjs',
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 60_000,
  globalTimeout: 600_000,
  expect: { timeout: 20_000 },
  reporter: 'list',
  outputDir: './test-results',
  use: {
    baseURL: 'http://127.0.0.1:3000',
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    actionTimeout: 20_000,
    navigationTimeout: 25_000,
    serviceWorkers: 'block',
    screenshot: 'off',
    trace: 'off',
    video: 'off',
    launchOptions: {
      executablePath: chromePath(),
      chromiumSandbox: true,
      args: [
        '--disable-background-networking', '--disable-sync',
        '--disable-component-update', '--no-first-run', '--no-default-browser-check',
      ],
    },
  },
});
