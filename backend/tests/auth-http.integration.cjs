const assert = require('node:assert/strict');
const supertest = require('supertest');
const { runAuthHttpCheck } = require('./auth-http-check.cjs');

test('live authentication, CSRF, registration, OTP, refresh replay, recovery and rate limiting via Supertest', async () => {
  let calls = 0;
  const paths = new Set();
  try {
    await runAuthHttpCheck(async (base, path, options, expected) => {
      const origin = new URL(base);
      assert.equal(origin.protocol, 'http:');
      assert.equal(origin.hostname, '127.0.0.1');
      assert.ok(origin.port && origin.pathname === '/' && !origin.search && !origin.hash);
      assert.match(path, /^\/(?!\/)/);
      const method = options.method.toLowerCase();
      assert.ok(method === 'get' || method === 'post');
      const req = supertest(base)[method](path)
        .set(options.headers)
        .redirects(0)
        .timeout({ response: 15000, deadline: 20000 });
      if (options.body !== undefined) req.send(options.body);
      const res = await req.expect(expected);
      calls++;
      paths.add(path.split('?')[0]);
      // Existing assertions use a small Fetch Response subset. Keep them intact.
      return {
        status: res.status,
        headers: {
          get: name => res.headers[name.toLowerCase()] ?? null,
          getSetCookie: () => res.headers['set-cookie'] ?? [],
        },
        json: async () => JSON.parse(res.text),
      };
    });
  } catch (error) {
    // The scenario sanitizes runtime failures. Do not expose request data,
    // cookies, secrets or database connection details in Jest diagnostics.
    const safe = /^Authentication HTTP check failed at [a-z ]+\. No secrets logged\.$/i.test(error?.message ?? '');
    throw new Error(safe ? error.message : 'Live Supertest authentication scenario failed. No secrets logged.');
  }
  assert.ok(calls >= 40, 'Authentication scenario did not execute its expected HTTP requests');
  for (const path of ['/csrf', '/auth/register', '/auth/verify-email', '/auth/login', '/auth/me', '/dashboard', '/auth/verify-phone', '/auth/refresh', '/auth/forgot-password', '/auth/reset-password', '/auth/logout']) {
    assert.ok(paths.has(path), `Missing integration endpoint: ${path}`);
  }
  console.log(`STEP 4.2e SUPERTEST AUTH CHECK PASSED (${calls} HTTP requests)`);
});
