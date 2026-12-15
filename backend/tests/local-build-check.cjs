// Smoke-check an explicitly opted-in Next production build against the local API.
// Uses a fresh browser profile; no credentials, mutations or external requests.
const assert = require('node:assert/strict');
const { loadPuppeteer } = require('../dist/documents/puppeteer-loader.cjs');
const { chromePath } = require('../dist/prescriptions/prescription-pdf.js');
const frontend = 'http://127.0.0.1:3000';
const api = 'http://127.0.0.1:3001';
const timeout = 20000;
let stage = 'browser startup';
async function main() {
  const puppeteer = await loadPuppeteer();
  const browser = await puppeteer.launch({
    executablePath: chromePath(), headless: true, pipe: true,
    timeout: 12000, protocolTimeout: 25000,
    args: ['--disable-background-networking', '--disable-sync', '--disable-component-update', '--no-first-run', '--no-default-browser-check'],
  });
  try {
    const page = await browser.newPage();
    let externalRequest = false;
    let interceptionFailed = false;
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = new URL(request.url());
      const allowed = [frontend, api].includes(url.origin) || ['data:', 'blob:'].includes(url.protocol);
      if (!allowed) externalRequest = true;
      void (allowed ? request.continue() : request.abort()).catch(() => { interceptionFailed = true; });
    });
    stage = 'compiled registration transport';
    const [directory, navigation] = await Promise.all([
      page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === api && url.pathname === '/hospitals/public' && response.request().method() === 'GET';
      }, { timeout }),
      page.goto(`${frontend}/register`, { waitUntil: 'domcontentloaded', timeout }),
    ]);
    assert.equal(navigation.status(), 200);
    assert.equal(directory.status(), 200);
    const payload = await directory.json();
    assert.equal(payload.success, true);
    assert.ok(Array.isArray(payload.data));
    await page.waitForFunction(count => {
      const select = document.querySelector('#register-hospital');
      return !!select && select.options.length === count + 1 &&
        select.options[0].textContent.trim() === (count ? 'Select a hospital' : 'No verified hospitals available') &&
        select.disabled === (count === 0);
    }, { timeout }, payload.data.length);
    console.log('PASS compiled registration page loads and renders real local hospital directory');
    stage = 'unsigned preview navigation';
    await page.goto(`${frontend}/dashboard?preview=DOCTOR`, { waitUntil: 'domcontentloaded', timeout });
    // A Next App Router redirect may be delivered in a streamed response.
    // DOMContentLoaded alone does not guarantee that the redirect has settled.
    stage = 'unsigned preview content must not render';
    const previewSelector = '.dash-preview-toolbar, #dashboard-role, nav[aria-label="Main navigation"]';
    assert.equal(await page.evaluate(selector => !!document.querySelector(selector), previewSelector), false);
    stage = 'waiting for login redirect';
    await page.waitForFunction(origin => location.origin === origin && location.pathname === '/login', { timeout, polling: 100 }, frontend);
    stage = 'waiting for actual login form';
    await page.waitForSelector('form.auth-form #login-email', { visible: true, timeout });
    await page.waitForSelector('form.auth-form #login-password', { visible: true, timeout });
    stage = 'final unauthenticated route and preview denial';
    assert.equal(new URL(page.url()).origin, frontend);
    assert.equal(new URL(page.url()).pathname, '/login');
    assert.equal(await page.evaluate(selector => !!document.querySelector(selector), previewSelector), false);
    stage = 'external page request denial';
    assert.equal(externalRequest, false);
    stage = 'browser request interception';
    assert.equal(interceptionFailed, false);
    console.log('PASS compiled app denies unsigned development preview; login form rendered; no external page requests');
  } finally {
    await browser.close();
  }
  console.log('STEP 4.1l LOCAL BUILD SMOKE PASSED');
}
main().catch(() => { console.error(`LOCAL BUILD SMOKE FAILED: ${stage}`); process.exitCode = 1; });
