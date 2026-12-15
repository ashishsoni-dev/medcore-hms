import { test as base, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const frontend = 'http://127.0.0.1:3000';
const api = 'http://127.0.0.1:3001';
const publicApi = new Set(['/hospitals/public', '/auth/google']);
const protectedPages = [
  ['/dashboard', 'DOCTOR'], ['/hospitals', 'SUPER_ADMIN'],
  ['/hospital-admin', 'HOSPITAL_ADMIN'], ['/availability', 'DOCTOR'],
  ['/patients', 'RECEPTIONIST'], ['/appointments', 'RECEPTIONIST'],
  ['/medical-records', 'DOCTOR'], ['/wards', 'NURSE'],
  ['/laboratory', 'LAB_TECHNICIAN'], ['/pharmacy', 'PHARMACIST'],
  ['/billing', 'ACCOUNTANT'], ['/analytics', 'ACCOUNTANT'],
  ['/portal', 'PATIENT'], ['/notifications', 'PATIENT'],
];

// These guest journeys use the real compiled frontend and real local API.
// No fixture accounts, mocks, API writes, provider connections or saved cookies.
const test = base.extend({
  guestBoundary: [async ({ context, page }, use) => {
    let blocked = 0;
    let errors = 0;
    page.on('pageerror', () => { errors++; });
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      const allowed = (
        url.origin === frontend && ['GET', 'HEAD'].includes(method)
      ) || (
        url.origin === api && publicApi.has(url.pathname) && ['GET', 'OPTIONS'].includes(method)
      ) || ['data:', 'blob:'].includes(url.protocol);
      if (allowed) await route.continue();
      else {
        blocked++;
        await route.abort();
      }
    });
    await context.routeWebSocket('**/*', async socket => {
      blocked++;
      await socket.close();
    });
    await use();
    expect(blocked, 'Guest pages must not attempt external requests, sockets or writes').toBe(0);
    expect(errors, 'No uncaught browser JavaScript errors').toBe(0);
    const cookies = await context.cookies();
    expect(cookies.some(cookie => ['medcore_refresh', '__Host-medcore_refresh'].includes(cookie.name)), 'Guest must not receive a refresh session').toBe(false);
  }, { auto: true }],
});

test.beforeAll(async () => {
  const health = await fetch(`${api}/health`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ status: 'ok', service: 'medcore-api' });
});

function directoryResponse(response) {
  const url = new URL(response.url());
  return url.origin === api && url.pathname === '/hospitals/public' && response.request().method() === 'GET';
}
async function assertLogin(page) {
  await expect(page).toHaveURL(`${frontend}/login`);
  await expect(page.locator('form.auth-form #login-email')).toBeVisible();
  await expect(page.locator('form.auth-form #login-password')).toBeVisible();
  await expect(page.locator('.dash-preview-toolbar, #dashboard-role, nav[aria-label="Main navigation"]')).toHaveCount(0);
}
async function assertNoHorizontalOverflow(page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}

test('desktop homepage role dialog, keyboard dismissal and sign-in navigation', async ({ page }) => {
  const response = await page.goto('/');
  expect(response.status()).toBe(200);
  expect(await response.headerValue('x-frame-options')).toBe('DENY');
  expect(await response.headerValue('x-content-type-options')).toBe('nosniff');
  expect(await response.headerValue('referrer-policy')).toBe('no-referrer');
  expect(await response.headerValue('content-security-policy')).toContain("frame-ancestors 'none'");
  await expect(page.locator('#hero-title')).toBeVisible();
  await expect(page.locator('.public-module-card')).toHaveCount(8);
  await expect.poll(() => page.locator('.public-hero-image').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  const trigger = page.getByRole('button', { name: 'User Roles', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'User roles', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('listitem')).toHaveCount(9);
  for (const name of ['Super Admin', 'Hospital Admin', 'Doctor', 'Nurse', 'Receptionist', 'Lab Technician', 'Pharmacist', 'Accountant', 'Patient']) {
    await expect(dialog.getByText(name, { exact: true })).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.getByRole('link', { name: 'Login to System', exact: true }).click();
  await assertLogin(page);
});

test('mobile homepage menu and login journey have no document overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('#hero-title')).toBeVisible();
  await assertNoHorizontalOverflow(page);
  const menu = page.getByRole('button', { name: 'Open navigation menu' });
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await menu.click();
  const expanded = page.getByRole('button', { name: 'Close navigation menu' });
  await expect(expanded).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('navigation', { name: 'Public navigation' })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await page.locator('#public-header-content').getByRole('link', { name: 'Login', exact: true }).click();
  await assertLogin(page);
  await assertNoHorizontalOverflow(page);
});

test('login uses masked password and rejects invalid email without sending credentials', async ({ page }) => {
  const google = page.waitForResponse(response => new URL(response.url()).origin === api && new URL(response.url()).pathname === '/auth/google' && response.request().method() === 'GET');
  await page.goto('/login');
  await assertLogin(page);
  const availability = await google;
  expect(availability.status()).toBe(200);
  expect((await availability.json()).data.enabled).toBe(false);
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeDisabled();
  const email = page.locator('#login-email');
  const password = page.locator('#login-password');
  await email.fill('not-an-email');
  await password.fill('FictionalOnly123!');
  await expect(password).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Show password', exact: true }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password', exact: true }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  expect(await email.evaluate(input => input.validity.typeMismatch)).toBe(true);
  await expect(page).toHaveURL(`${frontend}/login`);
});

test('registration renders the actual verified hospital directory and empty search', async ({ page }) => {
  const pending = page.waitForResponse(directoryResponse);
  await page.goto('/register');
  const response = await pending;
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.success).toBe(true);
  expect(Array.isArray(body.data)).toBe(true);
  const select = page.locator('#register-hospital');
  await expect(select.locator('option')).toHaveCount(body.data.length + 1);
  await expect(select.locator('option').first()).toHaveText(body.data.length ? 'Select a hospital' : 'No verified hospitals available');
  for (let i = 0; i < body.data.length; i++) {
    const hospital = body.data[i];
    await expect(select.locator('option').nth(i + 1)).toHaveAttribute('value', hospital.id);
    await expect(select.locator('option').nth(i + 1)).toHaveText(hospital.city ? `${hospital.name} · ${hospital.city}` : hospital.name);
  }
  await expect(page.getByRole('button', { name: 'Register account', exact: true })).toBeDisabled();
  const search = `no-match-${randomUUID()}`;
  await page.getByRole('searchbox', { name: 'Search verified hospitals' }).fill(search);
  const empty = page.waitForResponse(res => directoryResponse(res) && new URL(res.url()).searchParams.get('search') === search);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const emptyResponse = await empty;
  expect(emptyResponse.status()).toBe(200);
  expect((await emptyResponse.json()).data).toEqual([]);
  await expect(select.locator('option')).toHaveCount(1);
  await expect(select).toBeDisabled();
  await expect(page.getByText('No matching verified hospitals. Try another search.')).toBeVisible();
});

test('recovery, invalid reset token and absent verification challenge remain safe', async ({ page }) => {
  await page.goto('/login');
  await assertLogin(page);
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page).toHaveURL(`${frontend}/password-recovery`);
  await expect(page.locator('#recovery-email')).toBeVisible();
  await page.getByRole('button', { name: 'I have a reset or activation token', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible();
  await page.locator('#reset-token').fill('invalid-fictional-token');
  await page.locator('#reset-password').fill('FictionalOnly123!');
  await page.locator('#reset-confirm').fill('FictionalOnly123!');
  await page.getByRole('button', { name: 'Reset password', exact: true }).click();
  await expect(page.locator('.auth-feedback.auth-error[role="alert"]')).toHaveText('Enter the complete reset or activation token from the authorized message.');
  await page.getByRole('button', { name: 'Return to recovery form', exact: true }).click();
  await expect(page.locator('#reset-token')).toHaveCount(0);
  await expect(page.locator('#recovery-email')).toBeVisible();
  await page.goto('/verify');
  await expect(page.getByRole('heading', { name: 'Verify your identity' })).toBeVisible();
  await expect(page.getByText(/No active challenge\. Sign in or register/)).toBeVisible();
  await expect(page.locator('#verify-otp')).toHaveCount(0);
});

for (const [path, role] of protectedPages) {
  test(`guest cannot open ${path}, directly or by unsigned ${role} preview`, async ({ page }) => {
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    await assertLogin(page);
    await page.goto(`${path}?preview=${role}`, { waitUntil: 'domcontentloaded' });
    await assertLogin(page);
  });
}
