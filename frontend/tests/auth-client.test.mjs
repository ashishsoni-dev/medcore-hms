import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authClient,
  createAuthClient,
  AuthClientError,
  authErrorMessage,
  localApiOrigin,
  profileFrom,
  challengeFrom,
  canOpenWorkspace,
  workspaceKind,
} from '../lib/auth-client.ts';
import {
  roles,
  navigationFor,
  previewWorkspacePaths,
} from '../constants/navigation.ts';
import { roleGrants } from '../../backend/src/auth/role-grants.ts';
import { patientChanges } from '../lib/patient-update.ts';
import { passwordIssue } from '../lib/auth-preview.ts';

const id = '11111111-1111-4111-8111-111111111111',
  hospitalId = '22222222-2222-4222-8222-222222222222',
  patientId = '33333333-3333-4333-8333-333333333333';
const challengeId = '44444444-4444-4444-8444-444444444444';
const cs = 'c1.1234567890.' + 'A'.repeat(43);
const time = Date.parse('2026-12-09T04:45:00Z');
const challenge = {
  challengeId,
  channel: 'EMAIL',
  expiresAt: new Date(time + 600000).toISOString(),
  resendAvailableAt: new Date(time + 60000).toISOString(),
  delivery: 'LOCAL_RESTRICTED',
};
function profile(role = 'PATIENT', extra = {}) {
  return {
    id,
    hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
    name: 'Fictional Account',
    email: 'patient@example.invalid',
    role,
    active: true,
    emailVerified: true,
    phoneVerified: false,
    permissions: roleGrants(role, false),
    ...(role === 'PATIENT' ? { patientId } : {}),
    ...extra,
  };
}
const grant = (role = 'PATIENT', token = 'header.payload.signature') => ({
  accessToken: token,
  expiresIn: 900,
  user: profile(role),
});
const good = (data) => ({ success: true, data });
const failure = (status, code = 'REQUEST_FAILED') => ({
  status,
  payload: {
    success: false,
    error: { code, message: 'private diagnostic must never display' },
  },
});
const requestData = (init) =>
  init.method !== 'GET'
    ? init.body instanceof FormData
      ? init.body
      : JSON.parse(init.body)
    : null;
function serialized() {
  let tail = Promise.resolve();
  return async (work) => {
    const result = tail.then(work);
    tail = result.catch(() => {});
    return result;
  };
}
function harness(handler, { lock = serialized(), now = () => time } = {}) {
  const calls = [];
  let changes = 0;
  const client = createAuthClient({
    origin: 'http://127.0.0.1:3001',
    lock,
    now,
    changed: () => {
      changes++;
    },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      const headers = new Headers(init.headers);
      calls.push({ path, url, init, body: requestData(init), headers });
      assert.equal(new URL(url).origin, 'http://127.0.0.1:3001');
      assert.equal(init.credentials, 'include');
      assert.equal(init.cache, 'no-store');
      assert.equal(init.redirect, 'error');
      assert.equal(init.referrerPolicy, 'no-referrer');
      if (init.method !== 'GET') {
        assert.equal(
          headers.get('content-type'),
          init.body instanceof FormData ? null : 'application/json',
        );
        assert.equal(headers.get('x-csrf-token'), cs);
        assert.ok(init.body);
      }
      let result =
        path === '/csrf'
          ? good({ csrfToken: cs })
          : await handler(path, requestData(init), headers, url);
      if (result instanceof Error) throw result;
      if (result instanceof Response) return result;
      return new Response(JSON.stringify(result.payload ?? result), {
        status: result.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  return { client, calls, changes: () => changes };
}

test('local authentication accepts only the configured loopback origin and dev mode; preview requires explicit selection without cookie', () => {
  assert.equal(
    localApiOrigin('development', 'http://127.0.0.1:3000'),
    'http://127.0.0.1:3001',
  );
  for (const origin of [
    'http://localhost:3000',
    'http://127.0.0.1:3002',
    'https://example.invalid',
    'null',
  ])
    assert.throws(() => localApiOrigin('development', origin));
  assert.throws(() => localApiOrigin('production', 'http://127.0.0.1:3000'));
  for (const mode of ['production', 'development'])
    for (const preview of [
      undefined,
      'DOCTOR',
      ['DOCTOR', 'PATIENT'],
      'UNKNOWN',
    ]) {
      assert.equal(workspaceKind(mode, preview, true), 'live');
      assert.equal(
        workspaceKind(mode, preview, false),
        mode === 'development' && preview !== undefined ? 'preview' : 'login',
      );
    }
});

test('compiled local demo transport is explicitly enabled and only accepts the exact loopback origin', () => {
  const local = 'http://127.0.0.1:3000';
  assert.equal(localApiOrigin('production', local, 'true'), 'http://127.0.0.1:3001');
  for (const flag of [undefined, '', 'false', 'TRUE', '1']) {
    assert.throws(() => localApiOrigin('production', local, flag), (error) => error.code === 'ONLINE_SERVICE_REQUIRED');
  }
  for (const origin of ['http://localhost:3000', 'http://127.0.0.1:3002', 'https://example.invalid', 'http://127.0.0.1:3000.evil.invalid', 'http://127.0.0.1:3000@evil.invalid', 'null']) {
    assert.throws(() => localApiOrigin('production', origin, 'true'), (error) => error.code === 'LOCAL_ORIGIN_REQUIRED');
  }
  for (const mode of [undefined, 'test', 'staging']) {
    assert.throws(() => localApiOrigin(mode, local, 'true'), (error) => error.code === 'ONLINE_SERVICE_REQUIRED');
  }
  assert.equal(workspaceKind('production', 'DOCTOR', false), 'login');
  assert.equal(workspaceKind('production', 'DOCTOR', true), 'live');
});

test('hosted transport uses only same-origin HTTPS on Render and cannot enable local mode', () => {
  const host = 'https://medcore-hms.onrender.com';
  assert.equal(localApiOrigin('production', host, undefined, 'true'), `${host}/api/medcore`);
  for (const origin of ['http://medcore-hms.onrender.com', 'https://medcore-hms.onrender.com.evil.invalid', 'https://evil.invalid', 'https://medcore-hms.onrender.com:444', 'https://medcore-hms.onrender.com/path', 'http://127.0.0.1:3000', 'https://user@medcore-hms.onrender.com'])
    assert.throws(() => localApiOrigin('production', origin, undefined, 'true'));
  assert.throws(() => localApiOrigin('production', host, 'true', 'true'));
  assert.throws(() => localApiOrigin('development', host, undefined, 'true'));
  assert.throws(() => localApiOrigin('production', host, undefined, 'false'));
});

test('hosted login fetches preserve same-origin referrer policy for CSRF and writes', async () => {
  const calls = [];
  const client = createAuthClient({
    origin: localApiOrigin('production', 'https://medcore-hms.onrender.com', undefined, 'true'),
    lock: serialized(), now: () => time, changed: () => {},
    fetch: async (url, init) => {
      calls.push([new URL(url).pathname, init.referrerPolicy]);
      return new Response(JSON.stringify(new URL(url).pathname.endsWith('/csrf')
        ? good({ csrfToken: cs }) : { success: false, error: { code: 'UNAUTHORIZED' } }),
        { status: new URL(url).pathname.endsWith('/csrf') ? 200 : 401 });
    },
  });
  await assert.rejects(client.login({ email: 'x@example.invalid', password: 'Sample123!' }));
  assert.deepEqual(calls, [['/api/medcore/csrf', 'same-origin'], ['/api/medcore/auth/login', 'same-origin']]);
});

test('every approved role menu matches a real backend grant and cannot open another role workspace', () => {
  for (const role of roles) {
    const user = profileFrom(profile(role));
    for (const path of previewWorkspacePaths)
      assert.equal(
        canOpenWorkspace(user, path),
        navigationFor(role).some((item) => item.href === path),
        `${role} ${path}`,
      );
    assert.equal(canOpenWorkspace(user, '/unknown'), false);
    assert.equal(
      canOpenWorkspace({ ...user, permissions: [] }, '/dashboard'),
      false,
    );
  }
  assert.equal(canOpenWorkspace(profile('PATIENT'), '/hospital-admin'), false);
});

test('runtime profile projection rejects unknown roles, inactive accounts, incorrect tenant and missing patient scope', () => {
  for (const extra of [
    { role: 'ROOT' },
    { active: false },
    { emailVerified: false },
    { hospitalId: null },
    { patientId: undefined },
    { permissions: 'all' },
    { doctorId: id },
    { id: 'bad' },
  ])
    assert.throws(
      () => profileFrom(profile('PATIENT', extra)),
      AuthClientError,
    );
  assert.throws(() => profileFrom(profile('SUPER_ADMIN', { hospitalId })));
  assert.throws(() => profileFrom(profile('NURSE', { patientId })));
  const safe = profileFrom({
    ...profile(),
    passwordHash: 'sensitive',
    refreshToken: 'not allowed',
  });
  assert.equal('passwordHash' in safe, false);
  assert.equal('refreshToken' in safe, false);
});

test('challenge projection validates channel, expiry and resend timing without retaining extra secret fields', () => {
  assert.deepEqual(
    challengeFrom({ ...challenge, otp: '000001', secret: 'hidden' }),
    challenge,
  );
  for (const invalid of [
    { channel: 'SMS' },
    { expiresAt: 'bad' },
    { resendAvailableAt: new Date(time + 900000).toISOString() },
    { challengeId: 'bad' },
    { delivery: 'sent' },
  ])
    assert.throws(
      () => challengeFrom({ ...challenge, ...invalid }),
      AuthClientError,
    );
});

test('hospital registration choices come from server pagination and fail closed on malformed projection', async () => {
  const { client, calls } = harness((path, _body, _headers, url) => {
    assert.equal(path, '/hospitals/public');
    const query = new URL(url).searchParams;
    assert.equal(query.get('search'), 'Delhi & care');
    assert.equal(query.get('page'), '2');
    assert.equal(query.get('limit'), '20');
    return {
      ...good([
        {
          id: hospitalId,
          name: 'Fictional hospital',
          city: 'Delhi',
          privateValue: 'hidden',
        },
      ]),
      meta: { page: 2, total: 21, totalPages: 2 },
    };
  });
  const result = await client.hospitals(2, 'Delhi & care');
  assert.deepEqual(result, {
    items: [{ id: hospitalId, name: 'Fictional hospital', city: 'Delhi' }],
    page: 2,
    total: 21,
    totalPages: 2,
  });
  assert.equal(calls.length, 1);
  await assert.rejects(client.hospitals(0, ''));
  const malformed = harness(() => ({
    ...good([]),
    meta: { page: 1, total: 21, totalPages: 1 },
  }));
  await assert.rejects(malformed.client.hospitals(1, ''), AuthClientError);
});

test('registration whitelists patient data, sends fresh CSRF, and email OTP/resend uses the exact challenge', async () => {
  const next = {
    ...challenge,
    challengeId: '55555555-5555-4555-8555-555555555555',
  };
  const { client, calls } = harness((path, body, headers) => {
    assert.equal(headers.has('authorization'), false);
    if (path === '/auth/register') {
      assert.equal('role' in body, false);
      assert.equal('patientId' in body, false);
      assert.equal(body.consent, true);
      return good(challenge);
    }
    assert.equal(path, '/auth/verify-email');
    if (body.action === 'resend') {
      assert.equal(body.challengeId, challengeId);
      return good({ status: 'CHALLENGE', challenge: next });
    }
    assert.deepEqual(body, {
      action: 'verify',
      challengeId: next.challengeId,
      otp: '000012',
    });
    return good({ status: 'VERIFIED' });
  });
  assert.deepEqual(
    await client.register({
      hospitalId,
      name: 'Fictional Patient',
      email: 'patient@example.invalid',
      password: 'Sample123!',
      dateOfBirth: '2000-01-01',
      sex: 'unknown',
      consent: true,
      role: 'SUPER_ADMIN',
      patientId,
    }),
    challenge,
  );
  assert.deepEqual(client.pendingChallenge(), challenge);
  await client.verifyEmail({ action: 'resend', challengeId });
  assert.deepEqual(client.pendingChallenge(), next);
  await client.verifyEmail({
    action: 'verify',
    challengeId: next.challengeId,
    otp: '000012',
  });
  assert.equal(client.pendingChallenge(), null);
  assert.deepEqual(
    calls.map((c) => c.path),
    [
      '/csrf',
      '/auth/register',
      '/csrf',
      '/auth/verify-email',
      '/csrf',
      '/auth/verify-email',
    ],
  );
});

test('login distinguishes verification requirement from authenticated session; protected reads use only the in-memory bearer', async () => {
  let verify = true;
  const { client, calls, changes } = harness((path, body, headers) => {
    if (path === '/auth/login') {
      assert.deepEqual(body, {
        email: 'patient@example.invalid',
        password: 'Sample123!',
      });
      return good(
        verify
          ? { status: 'VERIFICATION_REQUIRED', challenge }
          : { status: 'AUTHENTICATED', session: grant() },
      );
    }
    assert.equal(
      headers.get('authorization'),
      'Bearer header.payload.signature',
    );
    if (path === '/auth/me') return good(profile());
    if (path === '/dashboard')
      return good({
        role: 'PATIENT',
        widgets: [
          { key: 'account', state: 'AVAILABLE' },
          { key: 'module-data', state: 'DEFERRED' },
        ],
      });
    throw Error('unexpected');
  });
  const input = {
    email: 'patient@example.invalid',
    password: 'Sample123!',
    role: 'SUPER_ADMIN',
  };
  assert.equal((await client.login(input)).status, 'VERIFICATION_REQUIRED');
  assert.equal(changes(), 0);
  assert.deepEqual(client.pendingChallenge(), challenge);
  verify = false;
  assert.equal((await client.login(input)).status, 'AUTHENTICATED');
  assert.equal(changes(), 1);
  assert.equal(client.pendingChallenge(), null);
  assert.equal((await client.currentUser()).id, id);
  assert.equal((await client.dashboard()).summary.role, 'PATIENT');
  assert.equal(
    calls.some((c) => c.path === '/auth/refresh'),
    false,
  );
});

test('shared cross-tab lock serializes refresh/CSRF sequences without replay and access expiry triggers one rotation', async () => {
  let refreshing = false,
    rotations = 0,
    clock = time;
  const lock = serialized();
  async function handler(path, _body, headers) {
    if (path === '/auth/refresh') {
      assert.equal(refreshing, false);
      refreshing = true;
      const next = ++rotations;
      await new Promise((r) => setTimeout(r, 5));
      refreshing = false;
      return good(grant('PATIENT', `header.payload.sig${next}`));
    }
    assert.equal(path, '/auth/me');
    assert.match(
      headers.get('authorization'),
      /^Bearer header\.payload\.sig\d+$/,
    );
    return good(profile());
  }
  const a = harness(handler, { lock, now: () => clock }),
    b = harness(handler, { lock, now: () => clock });
  await Promise.all([
    a.client.currentUser(),
    b.client.currentUser(),
    a.client.currentUser(),
  ]);
  assert.equal(rotations, 2);
  clock += 875000;
  await Promise.all([a.client.currentUser(), a.client.currentUser()]);
  assert.equal(rotations, 3);
});

test('revoked/mismatched identities and malformed dashboard responses never become authorized', async () => {
  let revoked = false;
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? revoked
        ? failure(401, 'UNAUTHORIZED')
        : good(grant())
      : path === '/auth/me'
        ? revoked
          ? failure(401, 'UNAUTHORIZED')
          : good(profile())
        : good({ role: 'DOCTOR', widgets: [] }),
  );
  await client.currentUser();
  await assert.rejects(client.dashboard(), AuthClientError);
  revoked = true;
  await assert.rejects(client.currentUser(), (e) => e.status === 401);
  const mismatch = harness((path) =>
    path === '/auth/refresh' ? good(grant()) : good(profile('DOCTOR')),
  );
  await mismatch.client.currentUser();
  await assert.rejects(
    mismatch.client.currentUser(),
    (e) => e.code === 'SESSION_CHANGED',
  );
});

test('phone verification is bearer-bound, reset tokens stay in POST bodies, logout clears memory and broadcasts only a signal', async () => {
  const phoneChallenge = { ...challenge, channel: 'PHONE' };
  let signedOut = false;
  const { client, calls, changes } = harness((path, body, headers, url) => {
    if (path === '/auth/refresh')
      return signedOut ? failure(401, 'UNAUTHORIZED') : good(grant());
    if (path === '/auth/me') return good(profile());
    if (path === '/auth/verify-phone') {
      assert.equal(
        headers.get('authorization'),
        'Bearer header.payload.signature',
      );
      return good(
        body.action === 'request'
          ? { status: 'CHALLENGE', challenge: phoneChallenge }
          : { status: 'VERIFIED' },
      );
    }
    if (path === '/auth/forgot-password') return good({ accepted: true });
    if (path === '/auth/reset-password') {
      assert.ok(!url.includes(body.token));
      assert.equal(body.password, 'Reset123!');
      return good({ accepted: true });
    }
    if (path === '/auth/logout') {
      signedOut = true;
      return good({ accepted: true });
    }
    throw Error('unexpected');
  });
  await client.verifyPhone({ action: 'request', phone: '+12025550100' });
  assert.deepEqual(client.pendingChallenge(), phoneChallenge);
  await client.verifyPhone({ action: 'verify', challengeId, otp: '001234' });
  assert.equal(client.pendingChallenge(), null);
  await client.forgot('patient@example.invalid');
  await client.reset({
    token: challengeId + '.' + 'A'.repeat(43),
    password: 'Reset123!',
  });
  assert.equal(changes(), 1);
  await client.currentUser();
  await client.logout();
  assert.equal(changes(), 2);
  await assert.rejects(client.currentUser(), (e) => e.status === 401);
  assert.ok(
    calls.some(
      (c) => c.path === '/auth/logout' && c.headers.has('authorization'),
    ),
  );
});

test('uncertain mutation or refresh failure does not retry automatically and messages do not expose server diagnostics', async () => {
  const { client, calls } = harness(() => Error('private network detail'));
  await assert.rejects(client.currentUser(), (e) => e.code === 'NETWORK_ERROR');
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/csrf', '/auth/refresh'],
  );
  const denied = harness(() => failure(429, 'RATE_LIMITED'));
  await assert.rejects(
    denied.client.login({ email: 'x@example.invalid', password: 'Sample123!' }),
    (e) => {
      assert.equal(e.status, 429);
      assert.ok(!authErrorMessage(e).includes('private'));
      return true;
    },
  );
  assert.deepEqual(
    denied.calls.map((c) => c.path),
    ['/csrf', '/auth/login'],
  );
  assert.ok(!authErrorMessage(new Error('secret')).includes('secret'));
  assert.ok(passwordIssue('Sample123!\0'));
});

test('cross-tab invalidation during in-flight refresh discards the stale profile', async () => {
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const { client } = harness(async (path) => {
    assert.equal(path, '/auth/refresh');
    entered();
    await wait;
    return good(grant());
  });
  const pending = client.currentUser();
  await started;
  client.invalidate();
  release();
  await assert.rejects(pending, (e) => e.code === 'SESSION_CHANGED');
});

test('browser lock adapter awaits the complete request and releases on rejection', async () => {
  const originalEnv = process.env.NODE_ENV;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  const originalChannel = globalThis.BroadcastChannel;
  const lock = serialized();
  const calls = [];
  let held = false;
  let failProfile = false;
  try {
    process.env.NODE_ENV = 'development';
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (name, options, work) => {
          assert.equal(name, 'medcore-auth-session-v1');
          assert.deepEqual(options, { mode: 'exclusive' });
          return lock(async () => {
            assert.equal(held, false);
            held = true;
            try {
              return await work();
            } finally {
              held = false;
            }
          });
        },
      },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { origin: 'http://127.0.0.1:3000' },
        fetch: async (url) => {
          assert.equal(held, true);
          await Promise.resolve();
          assert.equal(held, true);
          const path = new URL(url).pathname;
          calls.push(path);
          if (path === '/auth/me' && failProfile)
            return new Response(
              JSON.stringify({
                success: false,
                error: { code: 'REQUEST_FAILED' },
              }),
              { status: 503 },
            );
          const data =
            path === '/csrf'
              ? { csrfToken: cs }
              : path === '/auth/refresh'
                ? grant()
                : profile();
          return new Response(JSON.stringify(good(data)));
        },
      },
    });
    globalThis.BroadcastChannel = class {
      postMessage() {}
    };
    const client = authClient();
    const users = await Promise.all([
      client.currentUser(),
      client.currentUser(),
    ]);
    assert.deepEqual(
      users.map((user) => user.id),
      [id, id],
    );
    assert.deepEqual(calls, ['/csrf', '/auth/refresh', '/auth/me']);
    assert.equal(held, false);
    failProfile = true;
    await assert.rejects(client.currentUser(), (error) => error.status === 503);
    assert.equal(held, false);
    failProfile = false;
    assert.equal((await client.currentUser()).id, id);
    assert.deepEqual(calls.slice(3), ['/auth/me', '/csrf', '/auth/refresh']);
    assert.equal(held, false);
  } finally {
    if (originalEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalEnv;
    if (originalWindow)
      Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
    if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
    else delete navigator.locks;
    globalThis.BroadcastChannel = originalChannel;
  }
});

test('Google status, explicit linking and completion use the trusted origin and existing CSRF/session lock', async () => {
  const googleUrl =
    'https://accounts.google.com/o/oauth2/v2/auth?state=fictional';
  const { client, calls, changes } = harness((path, body) => {
    assert.equal(path, '/auth/google');
    if (!body) return good({ enabled: true });
    if (body.action === 'complete') return good({ session: grant() });
    if (body.action === 'link')
      assert.deepEqual(body, {
        action: 'link',
        email: 'patient@example.invalid',
        password: 'Sample123!',
      });
    else assert.deepEqual(body, { action: 'start' });
    return good({ authorizationUrl: googleUrl });
  });
  assert.equal(await client.googleAvailable(), true);
  assert.equal(await client.startGoogle(), googleUrl);
  assert.equal(
    await client.startGoogle({
      email: 'patient@example.invalid',
      password: 'Sample123!',
      role: 'SUPER_ADMIN',
    }),
    googleUrl,
  );
  assert.equal((await client.completeGoogle()).user.id, id);
  assert.equal(changes(), 1);
  assert.deepEqual(
    calls.map((c) => c.path),
    [
      '/auth/google',
      '/csrf',
      '/auth/google',
      '/csrf',
      '/auth/google',
      '/csrf',
      '/auth/google',
    ],
  );
});
test('Google client rejects malformed status, redirects to foreign sites and invalid session responses', async () => {
  const badStatus = harness(() => good({ enabled: 'true' }));
  await assert.rejects(badStatus.client.googleAvailable(), AuthClientError);
  for (const authorizationUrl of [
    'https://accounts.google.com.evil.invalid/o/oauth2/v2/auth',
    'https://accounts.google.com/other',
    'http://accounts.google.com/o/oauth2/v2/auth',
    'https://user@accounts.google.com/o/oauth2/v2/auth',
    'https://accounts.google.com/o/oauth2/v2/auth#bad',
  ]) {
    const h = harness(() => good({ authorizationUrl }));
    await assert.rejects(h.client.startGoogle(), AuthClientError);
  }
  const bad = harness(() => good({ session: { accessToken: 'invalid' } }));
  await assert.rejects(bad.client.completeGoogle(), AuthClientError);
  assert.equal(bad.changes(), 0);
});

const liveHospital = {
  id: hospitalId,
  name: 'Fictional Hospital',
  city: 'Demo City',
  status: 'PENDING',
  address: {
    line1: 'Demo Address',
    city: 'Demo City',
    state: 'Demo State',
    postalCode: '000000',
    country: 'India',
  },
};
const hospitalData = { name: liveHospital.name, address: liveHospital.address };
test('hospital directory uses live platform grant, server pagination and a safe nested projection', async () => {
  const { client, calls } = harness((path, body, headers, url) => {
    if (path === '/auth/refresh') return good(grant('SUPER_ADMIN'));
    if (path === '/auth/me') return good(profile('SUPER_ADMIN'));
    assert.equal(path, '/hospitals');
    assert.equal(
      headers.get('authorization'),
      'Bearer header.payload.signature',
    );
    assert.equal(body, null);
    const q = new URL(url).searchParams;
    assert.equal(q.get('page'), '2');
    assert.equal(q.get('search'), 'Demo & care');
    assert.equal(q.get('status'), 'PENDING');
    assert.equal(q.get('limit'), '20');
    return {
      ...good([
        {
          ...liveHospital,
          privateData: 'ignored',
          address: { ...liveHospital.address, patientId },
        },
      ]),
      meta: { page: 2, limit: 20, total: 21, totalPages: 2 },
    };
  });
  assert.deepEqual(
    await client.adminHospitals(id, 2, 'Demo & care', 'PENDING'),
    { items: [liveHospital], page: 2, total: 21, totalPages: 2 },
  );
  assert.equal(calls.filter((c) => c.path === '/hospitals').length, 1);
});
test('hospital mutations use strict field selection, bearer, signed CSRF and exact PATCH route', async () => {
  let record = { ...liveHospital };
  const { client, calls } = harness((path, body, headers) => {
    if (path === '/auth/refresh') return good(grant('SUPER_ADMIN'));
    if (path === '/auth/me') return good(profile('SUPER_ADMIN'));
    assert.equal(
      headers.get('authorization'),
      'Bearer header.payload.signature',
    );
    if (path === '/hospitals') {
      assert.deepEqual(body, hospitalData);
      return good(record);
    }
    if (path === `/hospitals/${hospitalId}/status`) {
      assert.deepEqual(body, { status: 'VERIFIED' });
      record = { ...record, status: 'VERIFIED' };
      return good(record);
    }
    assert.equal(path, `/hospitals/${hospitalId}`);
    if (body === null) return good(record);
    assert.deepEqual(body, { ...hospitalData, name: 'Changed' });
    record = { ...record, name: 'Changed' };
    return good(record);
  });
  const created = await client.createHospital(id, {
    ...hospitalData,
    status: 'VERIFIED',
    address: { ...hospitalData.address, hospitalId },
  });
  assert.equal(created.status, 'PENDING');
  assert.equal(
    (
      await client.updateHospital(id, hospitalId, {
        ...hospitalData,
        name: 'Changed',
      })
    ).name,
    'Changed',
  );
  assert.equal(
    (await client.changeHospitalStatus(id, hospitalId, 'VERIFIED')).status,
    'VERIFIED',
  );
  assert.equal((await client.hospitalDetail(id, hospitalId)).name, 'Changed');
  const writes = calls.filter(
    (c) => c.path.startsWith('/hospitals') && c.init.method !== 'GET',
  );
  assert.deepEqual(
    writes.map((c) => c.init.method),
    ['POST', 'PATCH', 'PATCH'],
  );
  for (const call of writes) assert.equal(call.headers.get('x-csrf-token'), cs);
});
test('hospital admin own configuration only, and an unexpected identity cannot submit a stale form', async () => {
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : good(liveHospital),
  );
  await client.hospitalDetail(id, hospitalId);
  await client.updateHospital(id, hospitalId, hospitalData);
  for (const action of [
    () => client.adminHospitals(id, 1, '', ''),
    () => client.createHospital(id, hospitalData),
    () => client.changeHospitalStatus(id, hospitalId, 'VERIFIED'),
    () => client.hospitalDetail(id, patientId),
    () => client.updateHospital(id, patientId, hospitalData),
  ])
    await assert.rejects(action(), (e) => e.status === 403);
  await assert.rejects(
    client.updateHospital(patientId, hospitalId, hospitalData),
    (e) => e.code === 'SESSION_CHANGED',
  );
  assert.equal(calls.filter((c) => c.path.startsWith('/hospitals')).length, 2);
});
test('hospital response rejects inconsistent status, address, pagination and wrong identity', async () => {
  let reply = good({ ...liveHospital, id: patientId });
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('SUPER_ADMIN'))
      : path === '/auth/me'
        ? good(profile('SUPER_ADMIN'))
        : reply,
  );
  await assert.rejects(client.hospitalDetail(id, hospitalId), AuthClientError);
  reply = good({
    ...liveHospital,
    address: { ...liveHospital.address, city: 'Other' },
  });
  await assert.rejects(client.hospitalDetail(id, hospitalId), AuthClientError);
  reply = good({ ...liveHospital, status: 'VERIFIED' });
  await assert.rejects(
    client.createHospital(id, hospitalData),
    AuthClientError,
  );
  reply = {
    ...good([liveHospital]),
    meta: { page: 1, limit: 20, total: 21, totalPages: 2 },
  };
  await assert.rejects(client.adminHospitals(id, 1, '', ''), AuthClientError);
  reply = {
    ...good([liveHospital]),
    meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
  };
  await assert.rejects(
    client.adminHospitals(id, 1, '', 'VERIFIED'),
    AuthClientError,
  );
});
test('hospital writes are not retried on an uncertain response and in-flight session changes discard the result', async () => {
  let enter, release;
  const entered = new Promise((r) => {
    enter = r;
  });
  const waiting = new Promise((r) => {
    release = r;
  });
  let writes = 0;
  const { client } = harness(async (path) => {
    if (path === '/auth/refresh') return good(grant('SUPER_ADMIN'));
    if (path === '/auth/me') return good(profile('SUPER_ADMIN'));
    writes++;
    enter();
    await waiting;
    return good(liveHospital);
  });
  const pending = client.createHospital(id, hospitalData);
  await entered;
  client.invalidate();
  release();
  await assert.rejects(pending, (e) => e.code === 'SESSION_CHANGED');
  assert.equal(writes, 1);
  const failureClient = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('SUPER_ADMIN'))
      : path === '/auth/me'
        ? good(profile('SUPER_ADMIN'))
        : Error('uncertain write'),
  );
  await assert.rejects(
    failureClient.client.createHospital(id, hospitalData),
    (e) => e.code === 'NETWORK_ERROR',
  );
  assert.equal(
    failureClient.calls.filter((c) => c.path === '/hospitals').length,
    1,
  );
});

const administratorId = '55555555-5555-4555-8555-555555555555';
const administrator = {
  id: administratorId,
  hospitalId,
  name: 'Fictional Hospital Admin',
  email: 'hospital.admin@example.invalid',
  phone: null,
  role: 'HOSPITAL_ADMIN',
  active: false,
  activation: 'UNACTIVATED',
};
function adminPage(items = [administrator], page = 1, total = items.length) {
  return good({
    ...liveHospital,
    administrators: {
      success: true,
      data: items,
      meta: { page, limit: 20, total, totalPages: Math.ceil(total / 20) },
    },
  });
}
test('administrator listing uses explicit platform access, server pagination and safe scoped records', async () => {
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('SUPER_ADMIN'))
      : path === '/auth/me'
        ? good(profile('SUPER_ADMIN'))
        : adminPage([
            {
              ...administrator,
              passwordHash: 'must-not-retain',
              secret: 'must-not-retain',
            },
          ]),
  );
  assert.deepEqual(await client.hospitalAdministrators(id, hospitalId, 1), {
    items: [administrator],
    page: 1,
    total: 1,
    totalPages: 1,
  });
  assert.equal(new URL(calls.at(-1).url).search, '?adminPage=1');
  assert.equal(
    calls.at(-1).headers.get('authorization'),
    'Bearer header.payload.signature',
  );
  const denied = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : good(profile('HOSPITAL_ADMIN')),
  );
  await assert.rejects(
    denied.client.hospitalAdministrators(id, hospitalId, 1),
    (e) => e.status === 403,
  );
  assert.equal(
    denied.calls.filter((c) => c.path.startsWith('/hospitals')).length,
    0,
  );
});
test('administrator provisioning and status changes use exact server paths and never accept role, hospital or password overrides', async () => {
  let result = administrator;
  const { client, calls } = harness((path, body) => {
    if (path === '/auth/refresh') return good(grant('SUPER_ADMIN'));
    if (path === '/auth/me') return good(profile('SUPER_ADMIN'));
    return good(
      body?.active === false
        ? { ...result, active: false, activation: 'DISABLED' }
        : result,
    );
  });
  const initial = {
    name: administrator.name,
    email: administrator.email,
    password: 'never-send',
    role: 'SUPER_ADMIN',
    hospitalId: patientId,
  };
  assert.deepEqual(
    await client.provisionHospitalAdmin(id, hospitalId, initial),
    administrator,
  );
  const create = calls.at(-1);
  assert.equal(create.path, `/hospitals/${hospitalId}/admins`);
  assert.deepEqual(create.body, {
    name: administrator.name,
    email: administrator.email,
  });
  assert.equal(create.init.method, 'POST');
  assert.equal(
    (
      await client.updateHospitalAdmin(id, hospitalId, administratorId, {
        active: true,
      })
    ).activation,
    'UNACTIVATED',
  );
  assert.deepEqual(calls.at(-1).body, { active: true });
  assert.equal(
    calls.at(-1).path,
    `/hospitals/${hospitalId}/admins/${administratorId}`,
  );
  assert.equal(calls.at(-1).init.method, 'PATCH');
  result = { ...administrator, active: true, activation: 'ACTIVE' };
  assert.equal(
    (
      await client.updateHospitalAdmin(id, hospitalId, administratorId, {
        active: false,
      })
    ).activation,
    'DISABLED',
  );
  await assert.rejects(
    client.updateHospitalAdmin(id, hospitalId, administratorId, {
      active: true,
      name: 'No',
    }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    client.updateHospitalAdmin(patientId, hospitalId, administratorId, {
      active: false,
    }),
    (e) => e.code === 'SESSION_CHANGED',
  );
});
test('administrator client rejects cross-tenant, inconsistent activation, duplicate and malformed admin projections', async () => {
  let reply = adminPage([{ ...administrator, hospitalId: patientId }]);
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('SUPER_ADMIN'))
      : path === '/auth/me'
        ? good(profile('SUPER_ADMIN'))
        : reply,
  );
  await assert.rejects(
    client.hospitalAdministrators(id, hospitalId, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = adminPage([{ ...administrator, active: true }]);
  await assert.rejects(
    client.hospitalAdministrators(id, hospitalId, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = adminPage([administrator, administrator]);
  await assert.rejects(
    client.hospitalAdministrators(id, hospitalId, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = adminPage([administrator], 1, 21);
  await assert.rejects(
    client.hospitalAdministrators(id, hospitalId, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = good({ ...administrator, id: patientId });
  await assert.rejects(
    client.updateHospitalAdmin(id, hospitalId, administratorId, {
      active: false,
    }),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = good({ ...administrator, active: true, activation: 'ACTIVE' });
  await assert.rejects(
    client.provisionHospitalAdmin(id, hospitalId, administrator),
    (e) => e.code === 'INVALID_RESPONSE',
  );
});
test('administrator mutation is not retried on delivery failure; a stale response is discarded on session change', async () => {
  const uncertain = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('SUPER_ADMIN'))
      : path === '/auth/me'
        ? good(profile('SUPER_ADMIN'))
        : failure(503, 'INVITATION_DELIVERY_UNAVAILABLE'),
  );
  await assert.rejects(
    uncertain.client.provisionHospitalAdmin(id, hospitalId, administrator),
    (e) => e.code === 'INVITATION_DELIVERY_UNAVAILABLE',
  );
  assert.equal(
    uncertain.calls.filter((c) => c.path.endsWith('/admins')).length,
    1,
  );
  let enter, release;
  const entered = new Promise((r) => {
    enter = r;
  });
  const waiting = new Promise((r) => {
    release = r;
  });
  const pending = harness(async (path) => {
    if (path === '/auth/refresh') return good(grant('SUPER_ADMIN'));
    if (path === '/auth/me') return good(profile('SUPER_ADMIN'));
    enter();
    await waiting;
    return good(administrator);
  });
  const change = pending.client.updateHospitalAdmin(
    id,
    hospitalId,
    administratorId,
    { active: true },
  );
  await entered;
  pending.client.invalidate();
  release();
  await assert.rejects(change, (e) => e.code === 'SESSION_CHANGED');
  assert.equal(
    pending.calls.filter((c) => c.path.endsWith(administratorId)).length,
    1,
  );
});

const deptId = '66666666-6666-4666-8666-666666666666';
const liveDept = {
  id: deptId,
  hospitalId,
  name: 'Fictional Cardiology',
  active: true,
  consultationFee: '500.50',
};
function deptPage(items = [liveDept], page = 1, total = items.length) {
  return {
    ...good(items),
    meta: { page, limit: 20, total, totalPages: Math.ceil(total / 20) },
  };
}
test('department client validates exact tenant, filtered pagination, safe projection and canonical fee', async () => {
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : deptPage([{ ...liveDept, passwordHash: 'ignore' }]),
  );
  assert.deepEqual(
    await client.departments(id, hospitalId, 1, 'Demo & care', true),
    { items: [liveDept], page: 1, total: 1, totalPages: 1 },
  );
  assert.equal(calls.at(-1).path, `/hospitals/${hospitalId}/departments`);
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('search'),
    'Demo & care',
  );
  assert.equal(new URL(calls.at(-1).url).searchParams.get('active'), 'true');
  await assert.rejects(
    client.departments(id, patientId, 1, '', null),
    (e) => e.status === 403,
  );
});
test('department mutations send whitelisted decimal strings and CSRF; role and tenant overrides cannot be submitted', async () => {
  const { client, calls } = harness((path, body) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : good({ ...liveDept, ...body }),
  );
  assert.deepEqual(
    await client.createDepartment(id, hospitalId, {
      name: ' Fictional Cardiology ',
      consultationFee: '500.5',
      hospitalId: patientId,
      role: 'SUPER_ADMIN',
    }),
    liveDept,
  );
  assert.deepEqual(calls.at(-1).body, {
    name: liveDept.name,
    active: true,
    consultationFee: '500.50',
  });
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  assert.equal(
    (await client.updateDepartment(id, hospitalId, deptId, { active: false }))
      .active,
    false,
  );
  assert.equal(calls.at(-1).path, `/departments/${deptId}`);
  assert.equal(calls.at(-1).init.method, 'PATCH');
  await client.updateDepartment(id, hospitalId, deptId, { consultationFee: '501.2' });
  assert.deepEqual(calls.at(-1).body, { consultationFee: '501.20' });
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  for (const fee of ['-1', '1.234', '1e3', 1, '1000000000000'])
    await assert.rejects(
      client.createDepartment(id, hospitalId, {
        name: 'Demo',
        consultationFee: fee,
      }),
      (e) => e.status === 400,
    );
  await assert.rejects(
    client.updateDepartment(id, patientId, deptId, { active: true }),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.updateDepartment(patientId, hospitalId, deptId, { active: true }),
    (e) => e.code === 'SESSION_CHANGED',
  );
  const platform = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('SUPER_ADMIN'))
      : path === '/auth/me'
        ? good(profile('SUPER_ADMIN'))
        : good(liveDept),
  );
  await assert.rejects(
    platform.client.updateDepartment(id, hospitalId, deptId, { active: true }),
    (e) => e.status === 403,
  );
  await platform.client.createDepartment(id, hospitalId, {
    name: liveDept.name,
    consultationFee: '500.50',
  });
});
test('department response rejects foreign hospital, noncanonical decimal, duplicate rows, wrong status and inconsistent pagination', async () => {
  let reply = deptPage([{ ...liveDept, hospitalId: patientId }]);
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : reply,
  );
  for (const malformed of [
    reply,
    deptPage([{ ...liveDept, consultationFee: '500.5' }]),
    deptPage([liveDept, liveDept]),
    deptPage([liveDept], 1, 21),
    deptPage([{ ...liveDept, active: false }]),
  ]) {
    reply = malformed;
    await assert.rejects(
      client.departments(id, hospitalId, 1, '', true),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  reply = good({ ...liveDept, id: patientId, active: false });
  await assert.rejects(
    client.updateDepartment(id, hospitalId, deptId, { active: false }),
    (e) => e.code === 'INVALID_RESPONSE',
  );
});
test('department mutations fail without automatic replay and discard stale session results', async () => {
  const uncertain = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : Error('uncertain'),
  );
  await assert.rejects(
    uncertain.client.updateDepartment(id, hospitalId, deptId, {
      active: false,
    }),
    (e) => e.code === 'NETWORK_ERROR',
  );
  assert.equal(
    uncertain.calls.filter((c) => c.path === `/departments/${deptId}`).length,
    1,
  );
  let enter, release;
  const entered = new Promise((r) => {
    enter = r;
  });
  const waiting = new Promise((r) => {
    release = r;
  });
  const pending = harness(async (path) => {
    if (path === '/auth/refresh') return good(grant('HOSPITAL_ADMIN'));
    if (path === '/auth/me') return good(profile('HOSPITAL_ADMIN'));
    enter();
    await waiting;
    return good({ ...liveDept, active: false });
  });
  const change = pending.client.updateDepartment(id, hospitalId, deptId, {
    active: false,
  });
  await entered;
  pending.client.invalidate();
  release();
  await assert.rejects(change, (e) => e.code === 'SESSION_CHANGED');
});

const liveStaff = {
  id: '77777777-7777-4777-8777-777777777777',
  hospitalId,
  name: 'Fictional Nurse',
  email: 'staff@example.invalid',
  phone: null,
  role: 'NURSE',
  active: false,
  activation: 'UNACTIVATED',
  departmentIds: [deptId],
  departments: [{ id: deptId, name: liveDept.name, active: true }],
  labApprovalAllowed: false,
};
const staffPage = (items = [liveStaff], page = 1, total = items.length) => ({
  ...good(items),
  meta: { page, limit: 20, total, totalPages: Math.ceil(total / 20) },
});
test('staff directory validates scope and returns only safe fields and exact department assignments', async () => {
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : staffPage([{ ...liveStaff, passwordHash: 'ignore' }]),
  );
  assert.deepEqual(await client.staff(id, hospitalId, 1, 'Nurse', 'NURSE'), {
    items: [liveStaff],
    page: 1,
    total: 1,
    totalPages: 1,
  });
  assert.equal(calls.at(-1).path, '/staff');
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('hospitalId'),
    hospitalId,
  );
  await assert.rejects(
    client.staff(id, patientId, 1, '', ''),
    (e) => e.status === 403,
  );
});
test('staff writes use scoped paths and whitelist role, assignments and approval grant without tenant/password overrides', async () => {
  const { client, calls } = harness((path, body) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : good({ ...liveStaff, ...body }),
  );
  await client.provisionStaff(id, hospitalId, {
    ...liveStaff,
    phone: undefined,
    hospitalId: patientId,
    password: 'no',
  });
  assert.deepEqual(calls.at(-1).body, {
    name: liveStaff.name,
    email: liveStaff.email,
    role: 'NURSE',
    departmentIds: [deptId],
    labApprovalAllowed: false,
  });
  await client.updateStaff(id, hospitalId, liveStaff.id, { active: false });
  assert.equal(calls.at(-1).path, `/staff/${liveStaff.id}`);
  assert.deepEqual(calls.at(-1).body, { active: false });
  await assert.rejects(
    client.provisionStaff(id, hospitalId, {
      ...liveStaff,
      phone: undefined,
      role: 'SUPER_ADMIN',
    }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    client.updateStaff(id, hospitalId, liveStaff.id, {
      departmentIds: [deptId, deptId],
    }),
    (e) => e.status === 400,
  );
  const platform = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('SUPER_ADMIN'))
      : path === '/auth/me'
        ? good(profile('SUPER_ADMIN'))
        : staffPage(),
  );
  await platform.client.staff(id, hospitalId, 1, '', '');
  await assert.rejects(
    platform.client.provisionStaff(id, hospitalId, {
      name: liveStaff.name,
      email: liveStaff.email,
      role: 'NURSE',
    }),
    (e) => e.status === 403,
  );
});
test('staff response rejects foreign tenants, privileged role, mismatched departments and invalid approval state', async () => {
  let reply = staffPage();
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : reply,
  );
  for (const bad of [
    staffPage([{ ...liveStaff, hospitalId: patientId }]),
    staffPage([{ ...liveStaff, role: 'PATIENT' }]),
    staffPage([{ ...liveStaff, departments: [] }]),
    staffPage([{ ...liveStaff, labApprovalAllowed: true }]),
    staffPage([liveStaff, liveStaff]),
    staffPage([{ ...liveStaff, active: true }]),
  ]) {
    reply = bad;
    await assert.rejects(
      client.staff(id, hospitalId, 1, '', ''),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
});
test('staff mutations never automatically replay uncertain results and discard stale responses on session change', async () => {
  const uncertain = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : failure(503, 'INVITATION_DELIVERY_UNAVAILABLE'),
  );
  await assert.rejects(
    uncertain.client.provisionStaff(id, hospitalId, {
      name: liveStaff.name,
      email: liveStaff.email,
      role: 'NURSE',
    }),
    (e) => e.code === 'INVITATION_DELIVERY_UNAVAILABLE',
  );
  assert.equal(uncertain.calls.filter((c) => c.path === '/staff').length, 1);
  let enter, release;
  const entered = new Promise((r) => {
    enter = r;
  });
  const waiting = new Promise((r) => {
    release = r;
  });
  const pending = harness(async (path) => {
    if (path === '/auth/refresh') return good(grant('HOSPITAL_ADMIN'));
    if (path === '/auth/me') return good(profile('HOSPITAL_ADMIN'));
    enter();
    await waiting;
    return good(liveStaff);
  });
  const change = pending.client.updateStaff(id, hospitalId, liveStaff.id, {
    active: false,
  });
  await entered;
  pending.client.invalidate();
  release();
  await assert.rejects(change, (e) => e.code === 'SESSION_CHANGED');
});

const liveDoctor = {
  id: '88888888-8888-4888-8888-888888888888',
  userId: liveStaff.id,
  hospitalId,
  name: 'Fictional Doctor',
  specialisation: 'Cardiology',
  consultationFee: '625.75',
  active: true,
  accountActive: false,
  departmentIds: [deptId],
  staffDepartments: [{ id: deptId, name: liveDept.name, active: true }],
};
const doctorPage = (items = [liveDoctor], page = 1, total = items.length) => ({
  ...good(items),
  meta: { page, limit: 20, total, totalPages: Math.ceil(total / 20) },
});
test('doctor administration reads are tenant-bound, paginated and strictly projected', async () => {
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : doctorPage([
            {
              ...liveDoctor,
              passwordHash: 'ignore',
              staffDepartments: [
                { ...liveDoctor.staffDepartments[0], privateValue: 'ignore' },
              ],
            },
          ]),
  );
  assert.deepEqual(
    await client.doctors(id, hospitalId, 1, 'Demo & care', 'Cardio'),
    { items: [liveDoctor], page: 1, total: 1, totalPages: 1 },
  );
  const last = new URL(calls.at(-1).url);
  assert.equal(last.pathname, '/doctors');
  assert.equal(last.searchParams.get('hospitalId'), hospitalId);
  assert.equal(last.searchParams.get('search'), 'Demo & care');
  assert.equal(last.searchParams.get('specialisation'), 'Cardio');
  await assert.rejects(
    client.doctors(id, patientId, 1, ''),
    (e) => e.status === 403,
  );
  const platform = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('SUPER_ADMIN'))
      : path === '/auth/me'
        ? good(profile('SUPER_ADMIN'))
        : doctorPage(),
  );
  await platform.client.doctors(id, hospitalId, 1, '');
  await assert.rejects(
    platform.client.createDoctor(id, hospitalId, liveDoctor),
    (e) => e.status === 403,
  );
});
test('doctor create and edit preserve immutable account identity, exact money, tenant binding and separate status actions', async () => {
  const { client, calls } = harness((path, body) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : good({ ...liveDoctor, ...body }),
  );
  const created = await client.createDoctor(id, hospitalId, {
    ...liveDoctor,
    specialisation: ' Cardiology ',
    consultationFee: '625.7',
    role: 'SUPER_ADMIN',
    hospitalId: patientId,
  });
  assert.equal(created.consultationFee, '625.70');
  assert.deepEqual(calls.at(-1).body, {
    userId: liveDoctor.userId,
    specialisation: 'Cardiology',
    departmentIds: [deptId],
    consultationFee: '625.70',
  });
  assert.equal(calls.at(-1).init.method, 'POST');
  await client.updateDoctor(id, hospitalId, liveDoctor.id, {
    active: false,
    userId: patientId,
  });
  assert.deepEqual(calls.at(-1).body, { active: false });
  assert.equal(calls.at(-1).path, `/doctors/${liveDoctor.id}`);
  assert.equal(calls.at(-1).init.method, 'PATCH');
  await client.updateDoctor(id, hospitalId, liveDoctor.id, { consultationFee: '700.5' });
  assert.deepEqual(calls.at(-1).body, { consultationFee: '700.50' });
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  for (const bad of [
    { departmentIds: [] },
    { departmentIds: [deptId, deptId] },
    { consultationFee: '1.999' },
    { consultationFee: 1 },
    { specialisation: ' ' },
    { active: true, consultationFee: '1' },
  ])
    await assert.rejects(
      client.updateDoctor(id, hospitalId, liveDoctor.id, bad),
      (e) => e.status === 400,
    );
});
test('doctor client rejects malformed, cross-hospital, duplicate, inconsistent and stale projections', async () => {
  let reply = doctorPage();
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : reply,
  );
  for (const bad of [
    doctorPage([{ ...liveDoctor, hospitalId: patientId }]),
    doctorPage([{ ...liveDoctor, consultationFee: '625.7' }]),
    doctorPage([{ ...liveDoctor, departmentIds: [] }]),
    doctorPage([{ ...liveDoctor, staffDepartments: [] }]),
    doctorPage([
      {
        ...liveDoctor,
        staffDepartments: [
          { ...liveDoctor.staffDepartments[0], active: false },
        ],
      },
    ]),
    doctorPage([liveDoctor, liveDoctor]),
    doctorPage([liveDoctor, { ...liveDoctor, id: patientId }]),
    doctorPage([liveDoctor], 1, 21),
  ]) {
    reply = bad;
    await assert.rejects(
      client.doctors(id, hospitalId, 1, ''),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  reply = good({ ...liveDoctor, userId: patientId });
  await assert.rejects(
    client.createDoctor(id, hospitalId, liveDoctor),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = good({ ...liveDoctor, id: patientId, active: false });
  await assert.rejects(
    client.updateDoctor(id, hospitalId, liveDoctor.id, { active: false }),
    (e) => e.code === 'INVALID_RESPONSE',
  );
});
test('doctor mutations do not replay on uncertain responses and discard results after session invalidation', async () => {
  const uncertain = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : failure(503, 'SERVICE_UNAVAILABLE'),
  );
  await assert.rejects(
    uncertain.client.createDoctor(id, hospitalId, liveDoctor),
    (e) => e.code === 'SERVICE_UNAVAILABLE',
  );
  assert.equal(uncertain.calls.filter((c) => c.path === '/doctors').length, 1);
  let enter, release;
  const entered = new Promise((r) => {
    enter = r;
  });
  const waiting = new Promise((r) => {
    release = r;
  });
  const pending = harness(async (path) => {
    if (path === '/auth/refresh') return good(grant('HOSPITAL_ADMIN'));
    if (path === '/auth/me') return good(profile('HOSPITAL_ADMIN'));
    enter();
    await waiting;
    return good({ ...liveDoctor, active: false });
  });
  const change = pending.client.updateDoctor(id, hospitalId, liveDoctor.id, {
    active: false,
  });
  await entered;
  pending.client.invalidate();
  release();
  await assert.rejects(change, (e) => e.code === 'SESSION_CHANGED');
});

const liveAudit = {
  id: challengeId,
  hospitalId,
  actorId: id,
  actorName: 'Fictional Admin',
  action: 'DEPARTMENT_CREATED',
  entityType: 'Department',
  entityId: deptId,
  timestamp: '2026-12-11T00:00:00.000Z',
};
const auditPage = (items = [liveAudit], page = 1, total = items.length) => ({
  ...good(items),
  meta: { page, limit: 20, total, totalPages: Math.ceil(total / 20) },
});
test('audit history revalidates role and tenant and sends only bounded UTC filters', async () => {
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : auditPage([
            {
              ...liveAudit,
              metadata: { hidden: 'ignore' },
              ipAddress: 'ignore',
              requestId: 'ignore',
            },
          ]),
  );
  assert.deepEqual(
    await client.auditEntries(id, hospitalId, 1, '2026-12-11', '2026-12-11'),
    { items: [liveAudit], page: 1, total: 1, totalPages: 1 },
  );
  const url = new URL(calls.at(-1).url);
  assert.equal(url.pathname, '/audit-logs');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    hospitalId,
    page: '1',
    limit: '20',
    from: '2026-12-11',
    to: '2026-12-11',
  });
  await assert.rejects(
    client.auditEntries(id, patientId, 1),
    (e) => e.status === 403,
  );
  for (const args of [
    [0, '', ''],
    [1, '2026-02-29', ''],
    [1, '2026-12-12', '2026-12-11'],
  ])
    await assert.rejects(
      client.auditEntries(id, hospitalId, ...args),
      (e) => e.status === 400,
    );
  const platform = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('SUPER_ADMIN'))
      : path === '/auth/me'
        ? good(profile('SUPER_ADMIN'))
        : auditPage(),
  );
  await platform.client.auditEntries(id, hospitalId, 1);
  const nurse = harness((path) =>
    path === '/auth/refresh' ? good(grant('NURSE')) : good(profile('NURSE')),
  );
  await assert.rejects(
    nurse.client.auditEntries(id, hospitalId, 1),
    (e) => e.status === 403,
  );
  assert.ok(!nurse.calls.some((c) => c.path === '/audit-logs'));
});
test('audit responses reject unknown events, wrong entity type, foreign hospitals, duplicates, invalid dates and inconsistent pagination', async () => {
  let reply = auditPage();
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : reply,
  );
  for (const bad of [
    auditPage([{ ...liveAudit, hospitalId: patientId }]),
    auditPage([{ ...liveAudit, action: 'AUTH_REFRESH' }]),
    auditPage([{ ...liveAudit, action: '__proto__' }]),
    auditPage([{ ...liveAudit, entityType: 'AuthSession' }]),
    auditPage([{ ...liveAudit, entityId: 'not-an-id' }]),
    auditPage([{ ...liveAudit, timestamp: 'bad' }]),
    auditPage([{ ...liveAudit, timestamp: '2026-12-10T23:59:59.999Z' }]),
    auditPage([liveAudit, liveAudit]),
    auditPage([liveAudit], 1, 21),
    auditPage([
      liveAudit,
      { ...liveAudit, id: patientId, timestamp: '2026-12-11T01:00:00.000Z' },
    ]),
  ]) {
    reply = bad;
    await assert.rejects(
      client.auditEntries(id, hospitalId, 1, '2026-12-11', '2026-12-11'),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  reply = auditPage([{ ...liveAudit, actorName: null }]);
  assert.equal(
    (await client.auditEntries(id, hospitalId, 1)).items[0].actorName,
    null,
  );
  reply = auditPage([]);
  assert.deepEqual((await client.auditEntries(id, hospitalId, 1)).items, []);
});
test('audit read discards results after session invalidation', async () => {
  let enter, release;
  const entered = new Promise((r) => {
    enter = r;
  });
  const waiting = new Promise((r) => {
    release = r;
  });
  const pending = harness(async (path) => {
    if (path === '/auth/refresh') return good(grant('HOSPITAL_ADMIN'));
    if (path === '/auth/me') return good(profile('HOSPITAL_ADMIN'));
    enter();
    await waiting;
    return auditPage();
  });
  const read = pending.client.auditEntries(id, hospitalId, 1);
  await entered;
  pending.client.invalidate();
  release();
  await assert.rejects(read, (e) => e.code === 'SESSION_CHANGED');
});

const livePatient = {
  id: patientId,
  patientNumber: `P-${patientId}`,
  name: 'Fictional Patient',
  registeredAt: '2026-12-11T10:00:00.000Z',
  dateOfBirth: '2000-02-29',
  sex: 'female',
  phoneMasked: '••••• 3210',
};
const patientPage = (
  items = [livePatient],
  page = 1,
  total = items.length,
) => ({
  ...good(items),
  meta: { page, limit: 20, total, totalPages: Math.ceil(total / 20) },
});
const patientBody = {
  name: livePatient.name,
  dateOfBirth: livePatient.dateOfBirth,
  sex: livePatient.sex,
  phone: '+919876543210',
};
test('patient directory sends scoped query with literal search, masks contact and strips private response fields', async () => {
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(profile('RECEPTIONIST'))
        : patientPage([
            {
              ...livePatient,
              diagnosis: 'ignore',
              phone: patientBody.phone,
              email: 'ignore',
            },
          ]),
  );
  assert.deepEqual(
    await client.patients(profile('RECEPTIONIST'), 1, 'Demo & care', {
      sex: 'female',
      registered: 'last7',
    }),
    { items: [livePatient], page: 1, total: 1, totalPages: 1 },
  );
  const url = new URL(calls.at(-1).url);
  assert.equal(url.searchParams.get('search'), 'Demo & care');
  assert.equal(url.searchParams.get('sex'), 'female');
  assert.equal(url.searchParams.get('registered'), 'last7');
  assert.equal(url.searchParams.has('hospitalId'), false);
  await assert.rejects(
    client.patients(profile('RECEPTIONIST', { hospitalId: patientId }), 1, ''),
    (e) => e.code === 'SESSION_CHANGED',
  );
  const admin = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : patientPage(),
  );
  const summary = {
    id: livePatient.id,
    patientNumber: livePatient.patientNumber,
    name: livePatient.name,
    registeredAt: livePatient.registeredAt,
  };
  assert.deepEqual(
    (await admin.client.patients(profile('HOSPITAL_ADMIN'), 1, '')).items,
    [summary],
  );
  await assert.rejects(
    admin.client.patients(profile('HOSPITAL_ADMIN'), 1, '', { sex: 'female' }),
    (e) => e.status === 400,
  );
});
test('patient detail binds own identity and rejects mismatching record IDs and malformed profiles', async () => {
  let reply = good({ ...livePatient, phone: patientBody.phone });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(profile())
        : reply,
  );
  const result = await client.patient(profile(), patientId);
  assert.equal(result.phone, patientBody.phone);
  assert.equal('phoneMasked' in result, false);
  const before = calls.length;
  await assert.rejects(client.patient(profile(), id), (e) => e.status === 403);
  assert.equal(calls.length, before);
  reply = good({ ...livePatient, id });
  await assert.rejects(
    client.patient(profile(), patientId),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = good({ ...livePatient, address: { city: 'Demo' } });
  await assert.rejects(
    client.patient(profile(), patientId),
    (e) => e.code === 'INVALID_RESPONSE',
  );
});
test('patient directory rejects duplicate, malformed and inconsistent list responses', async () => {
  let reply = patientPage();
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(profile('RECEPTIONIST'))
        : reply,
  );
  for (const bad of [
    patientPage([livePatient, livePatient]),
    patientPage([{ ...livePatient, registeredAt: 'bad' }]),
    patientPage([{ ...livePatient, dateOfBirth: 'bad' }]),
    patientPage([livePatient], 1, 21),
  ]) {
    reply = bad;
    await assert.rejects(
      client.patients(profile('RECEPTIONIST'), 1, ''),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
});
test('patient registration is receptionist-only, CSRF-protected and never replays uncertain writes', async () => {
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(profile('RECEPTIONIST'))
        : good({ ...livePatient, ...patientBody }),
  );
  const created = await client.createPatient(
    profile('RECEPTIONIST'),
    patientBody,
  );
  assert.equal(created.id, patientId);
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.deepEqual(calls.at(-1).body, patientBody);
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  await assert.rejects(
    client.createPatient(profile('HOSPITAL_ADMIN'), patientBody),
    (e) => e.status === 403,
  );
  const uncertain = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(profile('RECEPTIONIST'))
        : failure(503, 'SERVICE_UNAVAILABLE'),
  );
  await assert.rejects(
    uncertain.client.createPatient(profile('RECEPTIONIST'), patientBody),
    (e) => e.code === 'SERVICE_UNAVAILABLE',
  );
  assert.equal(uncertain.calls.filter((c) => c.path === '/patients').length, 1);
});

test('patient edit client sends only authorized profile fields, explicit null and fresh CSRF', async () => {
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(profile())
        : good({ ...livePatient, phone: patientBody.phone }),
  );
  const updated = await client.updatePatient(profile(), patientId, {
    name: 'forged',
    email: null,
    phone: patientBody.phone,
    hospitalId,
  });
  assert.equal(updated.id, patientId);
  assert.equal(calls.at(-1).init.method, 'PATCH');
  assert.deepEqual(calls.at(-1).body, {
    email: null,
    phone: patientBody.phone,
  });
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  const before = calls.length;
  await assert.rejects(
    client.updatePatient(profile(), id, { phone: null }),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.updatePatient(profile(), patientId, { name: 'forged' }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    client.archivePatient(profile(), patientId),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, before);
});
test('receptionist updates whitelist fields and archive uses the exact DELETE route with no replay', async () => {
  let reply = good({ ...livePatient, name: 'Corrected' });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(profile('RECEPTIONIST'))
        : reply,
  );
  const a = profile('RECEPTIONIST');
  await client.updatePatient(a, patientId, {
    name: 'Corrected',
    address: {
      line1: 'Demo',
      city: 'Demo',
      state: 'Demo',
      postalCode: '000000',
      country: 'India',
      hospitalId,
    },
    patientNumber: 'forged',
  });
  assert.deepEqual(calls.at(-1).body, {
    name: 'Corrected',
    address: {
      line1: 'Demo',
      city: 'Demo',
      state: 'Demo',
      postalCode: '000000',
      country: 'India',
    },
  });
  reply = good({ accepted: true });
  await client.archivePatient(a, patientId);
  assert.equal(calls.at(-1).path, `/patients/${patientId}`);
  assert.equal(calls.at(-1).init.method, 'DELETE');
  assert.deepEqual(calls.at(-1).body, {});
  reply = good({ accepted: false });
  await assert.rejects(
    client.archivePatient(a, patientId),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = failure(503, 'SERVICE_UNAVAILABLE');
  const before = calls.filter((c) => c.init.method === 'DELETE').length;
  await assert.rejects(
    client.archivePatient(a, patientId),
    (e) => e.status === 503,
  );
  assert.equal(
    calls.filter((c) => c.init.method === 'DELETE').length,
    before + 1,
  );
  await assert.rejects(
    client.updatePatient(a, patientId, { phone: null }),
    (e) => e.status === 503,
  );
  assert.equal(calls.filter((c) => c.init.method === 'PATCH').length, 2);
});
test('patient mutation responses reject mismatching patient and discard results after session invalidation', async () => {
  let reply = good({ ...livePatient, id });
  let release, entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(profile('RECEPTIONIST'))
        : reply,
  );
  const a = profile('RECEPTIONIST');
  await assert.rejects(
    client.updatePatient(a, patientId, { phone: null }),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = null;
  const delayed = harness((path) => {
    if (path === '/auth/refresh') return good(grant('RECEPTIONIST'));
    if (path === '/auth/me') return good(profile('RECEPTIONIST'));
    entered();
    return pending;
  });
  const write = delayed.client.archivePatient(a, patientId);
  await started;
  delayed.client.invalidate();
  release(good({ accepted: true }));
  await assert.rejects(write, (e) => e.code === 'SESSION_CHANGED');
});
test('patient edit form computes only changes, treats blank optional values as removal and does not overwrite self identity', () => {
  const address = {
    line1: 'Demo',
    city: 'Demo',
    state: 'Demo',
    postalCode: '000000',
    country: 'India',
  };
  const initial = {
    ...livePatient,
    ...patientBody,
    address,
    emergencyContact: {
      name: 'Demo',
      phone: patientBody.phone,
      relationship: 'Sibling',
    },
  };
  assert.deepEqual(
    patientChanges(
      initial,
      { ...initial, address: { ...address, line2: '' } },
      false,
    ),
    {},
  );
  const next = {
    name: 'Corrected',
    dateOfBirth: initial.dateOfBirth,
    sex: 'other',
    address: { ...address, city: 'New City' },
  };
  assert.deepEqual(patientChanges(initial, next, false), {
    name: 'Corrected',
    sex: 'other',
    phone: null,
    address: next.address,
    emergencyContact: null,
  });
  assert.deepEqual(patientChanges(initial, next, true), {
    phone: null,
    address: next.address,
    emergencyContact: null,
  });
});

const scheduleDoctorId = '99999999-9999-4999-8999-999999999999';
const scheduleDepartmentId = '88888888-8888-4888-8888-888888888888';
const availabilityWindow = {
  weekday: 1,
  startTime: '09:00',
  endTime: '12:00',
  slotMinutes: 30,
  departmentId: scheduleDepartmentId,
};
const scheduleData = {
  doctorId: scheduleDoctorId,
  hospitalId,
  doctorName: 'Fictional Doctor',
  timeZone: 'Asia/Kolkata',
  revision: 'a'.repeat(64),
  departments: [
    { id: scheduleDepartmentId, name: 'Fictional Department', active: true },
  ],
  windows: [availabilityWindow],
  exceptions: [{ date: '2028-02-29', unavailable: true }],
};
test('availability read uses scoped doctor identity and validates the projected department, timezone and windows', async () => {
  let reply = good({ ...scheduleData, private: 'discard' });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : reply,
  );
  const a = profile('HOSPITAL_ADMIN');
  assert.deepEqual(
    await client.doctorSchedule(a, scheduleDoctorId),
    scheduleData,
  );
  assert.equal(calls.at(-1).path, `/doctors/${scheduleDoctorId}/availability`);
  for (const value of [
    { ...scheduleData, hospitalId: id },
    { ...scheduleData, doctorId: id },
    { ...scheduleData, timeZone: 'not-a-zone' },
    { ...scheduleData, departments: [] },
    {
      ...scheduleData,
      windows: [
        availabilityWindow,
        { ...availabilityWindow, startTime: '10:00' },
      ],
    },
    {
      ...scheduleData,
      exceptions: [{ date: '2027-02-29', unavailable: true }],
    },
  ]) {
    reply = good(value);
    await assert.rejects(
      client.doctorSchedule(a, scheduleDoctorId),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
});
test('doctor can access only their own schedule and unrelated roles are denied without a request', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : good(scheduleData),
  );
  await assert.rejects(
    client.doctorSchedule(user, id),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.updateDoctorSchedule(user, id, scheduleData),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.doctorSchedule(profile('NURSE'), scheduleDoctorId),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(
    await client.doctorSchedule(user, scheduleDoctorId),
    scheduleData,
  );
});
test('schedule PUT whitelists body and fields, validates the response, uses CSRF and does not replay uncertain writes', async () => {
  let reply = good(scheduleData);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : reply,
  );
  const a = profile('HOSPITAL_ADMIN');
  assert.deepEqual(
    await client.updateDoctorSchedule(a, scheduleDoctorId, {
      ...scheduleData,
      windows: [{ ...availabilityWindow, hospitalId }],
    }),
    scheduleData,
  );
  assert.equal(calls.at(-1).init.method, 'PUT');
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  assert.deepEqual(calls.at(-1).body, {
    timeZone: scheduleData.timeZone,
    revision: scheduleData.revision,
    windows: scheduleData.windows,
    exceptions: scheduleData.exceptions,
  });
  reply = good({ ...scheduleData, windows: [] });
  await assert.rejects(
    client.updateDoctorSchedule(a, scheduleDoctorId, scheduleData),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = failure(503, 'SERVICE_UNAVAILABLE');
  const before = calls.filter((c) => c.init.method === 'PUT').length;
  await assert.rejects(
    client.updateDoctorSchedule(a, scheduleDoctorId, scheduleData),
    (e) => e.status === 503,
  );
  assert.equal(calls.filter((c) => c.init.method === 'PUT').length, before + 1);
  await assert.rejects(
    client.updateDoctorSchedule(a, scheduleDoctorId, {
      ...scheduleData,
      windows: [{ ...availabilityWindow, slotMinutes: 0 }],
    }),
    (e) => e.status === 400,
  );
  assert.equal(calls.filter((c) => c.init.method === 'PUT').length, before + 1);
});
test('schedule mutation discards a late response after session invalidation', async () => {
  let entered, release;
  const started = new Promise((r) => {
    entered = r;
  });
  const pending = new Promise((r) => {
    release = r;
  });
  const { client } = harness((path) => {
    if (path === '/auth/refresh') return good(grant('HOSPITAL_ADMIN'));
    if (path === '/auth/me') return good(profile('HOSPITAL_ADMIN'));
    entered();
    return pending;
  });
  const write = client.updateDoctorSchedule(
    profile('HOSPITAL_ADMIN'),
    scheduleDoctorId,
    scheduleData,
  );
  await started;
  client.invalidate();
  release(good(scheduleData));
  await assert.rejects(write, (e) => e.code === 'SESSION_CHANGED');
});

const slotDay = '2027-01-04';
const slotId = '77777777-7777-4777-8777-777777777777';
const slotData = {
  id: slotId,
  doctorId: scheduleDoctorId,
  departmentId: scheduleDepartmentId,
  startsAt: slotDay + 'T03:30:00.000Z',
  endsAt: slotDay + 'T04:00:00.000Z',
};
const slotsData = {
  hospitalId,
  doctorId: scheduleDoctorId,
  timeZone: 'Asia/Kolkata',
  from: slotDay,
  to: slotDay,
  departmentId: scheduleDepartmentId,
  slots: [slotData],
  occupied: [],
};
test('dated slot reads validate query, tenant, doctor, department, time zone and safe projections', async () => {
  let reply = good({
    ...slotsData,
    slots: [{ ...slotData, private: 'discard' }],
  });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('PATIENT'))
      : path === '/auth/me'
        ? good(profile('PATIENT'))
        : reply,
  );
  const p = profile('PATIENT');
  assert.deepEqual(
    await client.doctorSlots(
      p,
      scheduleDoctorId,
      slotDay,
      slotDay,
      scheduleDepartmentId,
    ),
    slotsData,
  );
  assert.equal(
    calls.at(-1).url,
    `http://127.0.0.1:3001/doctors/${scheduleDoctorId}/slots?from=${slotDay}&to=${slotDay}&departmentId=${scheduleDepartmentId}`,
  );
  for (const data of [
    { ...slotsData, hospitalId: id },
    { ...slotsData, doctorId: id },
    { ...slotsData, timeZone: 'bad' },
    { ...slotsData, slots: [{ ...slotData, doctorId: id }] },
    { ...slotsData, slots: [{ ...slotData, departmentId: id }] },
    { ...slotsData, slots: [slotData, slotData] },
    { ...slotsData, slots: [{ ...slotData, endsAt: slotData.startsAt }] },
    {
      ...slotsData,
      slots: [
        {
          ...slotData,
          startsAt: '2027-01-03T03:30:00.000Z',
          endsAt: '2027-01-03T04:00:00.000Z',
        },
      ],
    },
    {
      ...slotsData,
      occupied: [
        {
          departmentId: scheduleDepartmentId,
          startsAt: slotData.startsAt,
          endsAt: slotData.endsAt,
        },
      ],
    },
  ]) {
    reply = good(data);
    await assert.rejects(
      client.doctorSlots(
        p,
        scheduleDoctorId,
        slotDay,
        slotDay,
        scheduleDepartmentId,
      ),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  const count = calls.length;
  await assert.rejects(
    client.doctorSlots(
      p,
      scheduleDoctorId,
      slotDay,
      '2027-01-11',
      scheduleDepartmentId,
    ),
    (e) => e.status === 400,
  );
  await assert.rejects(
    client.doctorSlots(
      profile('LAB_TECHNICIAN'),
      scheduleDoctorId,
      slotDay,
      slotDay,
      scheduleDepartmentId,
    ),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, count);
});
test('occupied schedule windows are restricted to administrators or own doctor and must not overlap available slots', async () => {
  const occupied = {
    departmentId: scheduleDepartmentId,
    startsAt: slotDay + 'T04:00:00.000Z',
    endsAt: slotDay + 'T04:30:00.000Z',
  };
  let reply = good({ ...slotsData, occupied: [{ ...occupied, patientId }] });
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(profile('HOSPITAL_ADMIN'))
        : reply,
  );
  const a = profile('HOSPITAL_ADMIN');
  assert.deepEqual(
    await client.doctorSlots(
      a,
      scheduleDoctorId,
      slotDay,
      slotDay,
      scheduleDepartmentId,
    ),
    { ...slotsData, occupied: [occupied] },
  );
  reply = good({
    ...slotsData,
    occupied: [{ ...occupied, startsAt: slotData.startsAt }],
  });
  await assert.rejects(
    client.doctorSlots(
      a,
      scheduleDoctorId,
      slotDay,
      slotDay,
      scheduleDepartmentId,
    ),
    (e) => e.code === 'INVALID_RESPONSE',
  );
});
test('bookable departments and filtered doctor directory validate pagination, active scope and omit private fields', async () => {
  const dept = { id: scheduleDepartmentId, name: 'Fictional Department' },
    doctor = {
      id: scheduleDoctorId,
      name: 'Fictional Doctor',
      specialisation: 'Cardiology',
      departmentIds: [scheduleDepartmentId],
      consultationFee: '500.00',
      active: true,
    };
  const meta = { page: 1, limit: 20, total: 1, totalPages: 1 };
  let deptReply = {
      ...good([{ ...dept, hospitalId, private: 'discard' }]),
      meta,
    },
    doctorReply = { ...good([{ ...doctor, userId: id, hospitalId }]), meta };
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(profile('RECEPTIONIST'))
        : path === '/departments/bookable'
          ? deptReply
          : doctorReply,
  );
  const r = profile('RECEPTIONIST');
  assert.deepEqual(await client.bookableDepartments(r, 1), {
    items: [dept],
    page: 1,
    total: 1,
    totalPages: 1,
  });
  assert.deepEqual(
    await client.bookableDoctors(r, scheduleDepartmentId, 1, 'A & B'),
    { items: [doctor], page: 1, total: 1, totalPages: 1 },
  );
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('departmentId'),
    scheduleDepartmentId,
  );
  assert.equal(new URL(calls.at(-1).url).searchParams.get('search'), 'A & B');
  deptReply = { ...deptReply, meta: { ...meta, total: 2 } };
  await assert.rejects(
    client.bookableDepartments(r, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  doctorReply = { ...doctorReply, data: [{ ...doctor, departmentIds: [id] }] };
  await assert.rejects(
    client.bookableDoctors(r, scheduleDepartmentId, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  doctorReply = { ...doctorReply, data: [{ ...doctor, active: false }] };
  await assert.rejects(
    client.bookableDoctors(r, scheduleDepartmentId, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
});
test('slot and booking directory reads discard responses after session invalidation', async () => {
  let enter, release;
  const started = new Promise((r) => {
    enter = r;
  });
  const pending = new Promise((r) => {
    release = r;
  });
  const { client } = harness((path) => {
    if (path === '/auth/refresh') return good(grant('PATIENT'));
    if (path === '/auth/me') return good(profile('PATIENT'));
    enter();
    return pending;
  });
  const read = client.doctorSlots(
    profile('PATIENT'),
    scheduleDoctorId,
    slotDay,
    slotDay,
    scheduleDepartmentId,
  );
  await started;
  client.invalidate();
  release(good(slotsData));
  await assert.rejects(read, (e) => e.code === 'SESSION_CHANGED');
});

const appointmentData = {
  id: challengeId,
  hospitalId,
  patientId,
  doctorId: scheduleDoctorId,
  departmentId: scheduleDepartmentId,
  startsAt: slotData.startsAt,
  endsAt: slotData.endsAt,
  status: 'PENDING',
  emergency: false,
  version: 0,
  patientName: 'Fictional Patient',
  patientNumber: 'DEMO-1',
  doctorName: 'Fictional Doctor',
  departmentName: 'Fictional Department',
  hospitalName: 'Fictional Hospital',
  timeZone: 'Asia/Kolkata',
};
test('appointment list validates pagination, tenant, own patient, local date and safe projection', async () => {
  const meta = { page: 1, limit: 20, total: 1, totalPages: 1 };
  let reply = { ...good([{ ...appointmentData, private: 'discard' }]), meta };
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(profile())
        : reply,
  );
  assert.deepEqual(
    await client.appointments(profile(), 1, {
      search: 'A & B',
      from: slotDay,
      to: slotDay,
      status: 'PENDING',
      departmentId: scheduleDepartmentId,
    }),
    { items: [appointmentData], page: 1, total: 1, totalPages: 1 },
  );
  const query = new URL(calls.at(-1).url).searchParams;
  assert.equal(query.get('search'), 'A & B');
  assert.equal(query.get('departmentId'), scheduleDepartmentId);
  assert.equal(query.has('patientId'), false);
  for (const data of [
    { ...appointmentData, hospitalId: id },
    { ...appointmentData, patientId: id },
    { ...appointmentData, timeZone: 'bad' },
    { ...appointmentData, status: 'CANCELLED' },
    { ...appointmentData, startsAt: slotData.endsAt },
    { ...appointmentData, departmentId: id },
  ]) {
    reply = { ...good([data]), meta };
    await assert.rejects(
      client.appointments(profile(), 1, {
        status: 'PENDING',
        departmentId: scheduleDepartmentId,
      }),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  reply = {
    ...good([appointmentData, appointmentData]),
    meta: { ...meta, total: 2 },
  };
  await assert.rejects(
    client.appointments(profile(), 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
});
test('appointment detail validates the requested record and doctor assignment', async () => {
  const doctor = profile('DOCTOR', { doctorId: scheduleDoctorId });
  const detail = {
    ...appointmentData,
    history: [
      {
        action: 'APPOINTMENT_BOOKED',
        status: 'PENDING',
        at: appointmentData.startsAt,
      },
    ],
    historyTruncated: false,
  };
  let reply = good(detail);
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user: doctor })
      : path === '/auth/me'
        ? good(doctor)
        : reply,
  );
  assert.deepEqual(await client.appointment(doctor, challengeId), detail);
  for (const bad of [
    { ...detail, id },
    { ...detail, doctorId: id },
    {
      ...detail,
      history: [{ action: 'UNKNOWN', status: 'PENDING', at: detail.startsAt }],
    },
    { ...detail, version: -1 },
  ]) {
    reply = good(bad);
    await assert.rejects(
      client.appointment(doctor, challengeId),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
});
test('self booking omits patient identity, receptionist booking requires patient, CSRF and exact selected slot', async () => {
  for (const role of ['PATIENT', 'RECEPTIONIST']) {
    const user = profile(role);
    const { client, calls } = harness((path) =>
      path === '/auth/refresh'
        ? good(grant(role))
        : path === '/auth/me'
          ? good(user)
          : good(appointmentData),
    );
    assert.deepEqual(
      await client.bookAppointment(
        user,
        { ...slotData, hospitalId: id, status: 'CONFIRMED', price: 1 },
        role === 'RECEPTIONIST' ? patientId : undefined,
      ),
      appointmentData,
    );
    const call = calls.at(-1);
    assert.equal(call.path, '/appointments');
    assert.equal(call.init.method, 'POST');
    assert.equal(
      call.headers.get('authorization'),
      'Bearer header.payload.signature',
    );
    assert.deepEqual(call.body, {
      doctorId: scheduleDoctorId,
      departmentId: scheduleDepartmentId,
      slotId,
      ...(role === 'RECEPTIONIST' ? { patientId } : {}),
    });
    const count = calls.length;
    await assert.rejects(
      client.bookAppointment(
        user,
        slotData,
        role === 'PATIENT' ? patientId : undefined,
      ),
      (e) => e.status === 400,
    );
    assert.equal(calls.length, count);
  }
});
test('booking conflict, network failure and malformed success never automatically replay a booking', async () => {
  let reply = failure(409, 'SLOT_UNAVAILABLE');
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(profile())
        : reply,
  );
  for (const result of [
    failure(409, 'SLOT_UNAVAILABLE'),
    new Error('uncertain'),
    good({ ...appointmentData, status: 'CONFIRMED' }),
    good({ ...appointmentData, doctorId: id }),
  ]) {
    reply = result;
    const before = calls.filter(
      (c) => c.path === '/appointments' && c.init.method === 'POST',
    ).length;
    await assert.rejects(client.bookAppointment(profile(), slotData));
    assert.equal(
      calls.filter(
        (c) => c.path === '/appointments' && c.init.method === 'POST',
      ).length,
      before + 1,
    );
  }
});
test('late appointment mutation response is discarded when the authenticated session changes', async () => {
  let enter, release;
  const started = new Promise((r) => {
    enter = r;
  });
  const pending = new Promise((r) => {
    release = r;
  });
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(profile())
        : (enter(), pending),
  );
  const write = client.bookAppointment(profile(), slotData);
  await started;
  client.invalidate();
  release(good(appointmentData));
  await assert.rejects(write, (e) => e.code === 'SESSION_CHANGED');
});

test('appointment management sends exact revision, slot and CSRF without accepting identity overrides', async () => {
  const user = profile('RECEPTIONIST'),
    newSlot = {
      ...slotData,
      id,
      startsAt: new Date(Date.parse(slotData.startsAt) + 3600000).toISOString(),
      endsAt: new Date(Date.parse(slotData.endsAt) + 3600000).toISOString(),
    };
  let reply = good({
    ...appointmentData,
    startsAt: newSlot.startsAt,
    endsAt: newSlot.endsAt,
    version: 1,
  });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  await client.changeAppointment(user, appointmentData, {
    kind: 'reschedule',
    slot: { ...newSlot, hospitalId: id, status: 'CONFIRMED' },
  });
  assert.equal(calls.at(-1).path, `/appointments/${challengeId}/reschedule`);
  assert.equal(calls.at(-1).init.method, 'PATCH');
  assert.deepEqual(calls.at(-1).body, { version: 0, slotId: id });
  assert.ok(calls.at(-1).headers.get('x-csrf-token'));
  reply = good({ ...appointmentData, version: 1, status: 'CONFIRMED' });
  await client.changeAppointment(user, appointmentData, { kind: 'confirm' });
  assert.deepEqual(calls.at(-1).body, { version: 0, status: 'CONFIRMED' });
  reply = good({ accepted: true });
  assert.equal(
    await client.changeAppointment(
      user,
      { ...appointmentData, status: 'CANCELLED', version: 2 },
      { kind: 'archive' },
    ),
    null,
  );
  assert.equal(calls.at(-1).init.method, 'DELETE');
  assert.deepEqual(calls.at(-1).body, { version: 2 });
  const before = calls.length;
  await assert.rejects(
    client.changeAppointment(user, appointmentData, {
      kind: 'reschedule',
      slot: { ...newSlot, doctorId: id },
    }),
    (e) => e.status === 400,
  );
  assert.equal(calls.length, before);
});
test('patient cancellation is own-account only; malformed, conflicting or uncertain mutations are not replayed', async () => {
  const user = profile(),
    result = { ...appointmentData, version: 1, status: 'CANCELLED' };
  let reply = good(result);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.changeAppointment(user, appointmentData, { kind: 'cancel' }),
    result,
  );
  assert.equal(calls.at(-1).path, `/appointments/${challengeId}/cancel`);
  const before = calls.length;
  await assert.rejects(
    client.changeAppointment(
      user,
      { ...appointmentData, patientId: id },
      { kind: 'cancel' },
    ),
  );
  await assert.rejects(
    client.changeAppointment(user, appointmentData, { kind: 'confirm' }),
  );
  assert.equal(calls.length, before);
  for (const bad of [
    failure(409, 'APPOINTMENT_CHANGED'),
    new Error('uncertain'),
    good({ ...result, version: 0 }),
    good({ ...result, doctorId: id }),
  ]) {
    reply = bad;
    const n = calls.filter((c) => c.path.endsWith('/cancel')).length;
    await assert.rejects(
      client.changeAppointment(user, appointmentData, { kind: 'cancel' }),
    );
    assert.equal(calls.filter((c) => c.path.endsWith('/cancel')).length, n + 1);
  }
});
test('appointment actions follow role and timing, terminal states do not offer rescheduling', async () => {
  const { appointmentActions } = await import('../lib/appointment-wire.ts');
  const before = Date.parse(appointmentData.startsAt) - 1000,
    after = Date.parse(appointmentData.startsAt);
  assert.deepEqual(
    appointmentActions(profile('RECEPTIONIST'), appointmentData, before),
    ['confirm', 'reschedule', 'cancel'],
  );
  assert.deepEqual(appointmentActions(profile(), appointmentData, before), [
    'reschedule',
    'cancel',
  ]);
  assert.deepEqual(appointmentActions(profile(), appointmentData, after), []);
  assert.deepEqual(
    appointmentActions(
      profile('RECEPTIONIST'),
      { ...appointmentData, status: 'CONFIRMED' },
      after,
    ),
    ['no-show'],
  );
  assert.deepEqual(
    appointmentActions(
      profile('RECEPTIONIST'),
      { ...appointmentData, status: 'CANCELLED' },
      before,
    ),
    ['archive'],
  );
  assert.deepEqual(
    appointmentActions(profile('HOSPITAL_ADMIN'), appointmentData, before),
    [],
  );
});

test('emergency booking uses only the authorized patient, doctor, department and encrypted-reason input', async () => {
  const user = profile('RECEPTIONIST'),
    input = {
      patientId,
      doctorId: scheduleDoctorId,
      departmentId: scheduleDepartmentId,
      reason: '  Fictional urgent reason  ',
    };
  const result = {
    ...appointmentData,
    emergency: true,
    endsAt: new Date(
      Date.parse(appointmentData.startsAt) + 30 * 60000,
    ).toISOString(),
  };
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(user)
        : good({ ...result, reason: 'discard' }),
  );
  assert.deepEqual(
    await client.bookEmergency(user, {
      ...input,
      status: 'CONFIRMED',
      hospitalId: id,
      slotId: id,
    }),
    result,
  );
  const call = calls.at(-1);
  assert.equal(call.path, '/appointments/emergency');
  assert.equal(call.init.method, 'POST');
  assert.deepEqual(call.body, {
    patientId,
    doctorId: scheduleDoctorId,
    departmentId: scheduleDepartmentId,
    reason: input.reason.trim(),
  });
  assert.ok(call.headers.get('x-csrf-token'));
  const before = calls.length;
  for (const role of ['PATIENT', 'DOCTOR', 'HOSPITAL_ADMIN'])
    await assert.rejects(
      client.bookEmergency(profile(role), input),
      (e) => e.status === 403,
    );
  for (const reason of ['', 'x'.repeat(501), 'a\nb'])
    await assert.rejects(
      client.bookEmergency(user, { ...input, reason }),
      (e) => e.status === 400,
    );
  assert.equal(calls.length, before);
});
test('emergency booking never replays a conflict, uncertain result or invalid projection', async () => {
  const user = profile('RECEPTIONIST'),
    input = {
      patientId,
      doctorId: scheduleDoctorId,
      departmentId: scheduleDepartmentId,
      reason: 'Fictional urgent reason',
    };
  let reply = good(appointmentData);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  for (const bad of [
    failure(409, 'SLOT_UNAVAILABLE'),
    new Error('uncertain'),
    good({ ...appointmentData, emergency: false }),
    good({ ...appointmentData, emergency: true, patientId: id }),
    good({
      ...appointmentData,
      emergency: true,
      endsAt: new Date(
        Date.parse(appointmentData.startsAt) + 60000,
      ).toISOString(),
    }),
  ]) {
    reply = bad;
    const before = calls.filter(
      (c) => c.path === '/appointments/emergency',
    ).length;
    await assert.rejects(client.bookEmergency(user, input));
    assert.equal(
      calls.filter((c) => c.path === '/appointments/emergency').length,
      before + 1,
    );
  }
});
test('doctor encounter mutations are assignment-bound, versioned, CSRF-protected and project only scheduling data', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId }),
    confirmed = { ...appointmentData, status: 'CONFIRMED', version: 1 },
    started = { ...confirmed, status: 'IN_PROGRESS', version: 2 },
    completed = { ...started, status: 'COMPLETED', version: 3 };
  let reply = good(started);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.changeAppointment(user, confirmed, { kind: 'start' }),
    started,
  );
  assert.equal(calls.at(-1).path, `/appointments/${challengeId}/status`);
  assert.equal(calls.at(-1).init.method, 'PATCH');
  assert.deepEqual(calls.at(-1).body, { status: 'IN_PROGRESS', version: 1 });
  assert.ok(calls.at(-1).headers.get('x-csrf-token'));
  reply = good(completed);
  assert.deepEqual(
    await client.changeAppointment(user, started, { kind: 'complete' }),
    completed,
  );
  assert.deepEqual(calls.at(-1).body, { status: 'COMPLETED', version: 2 });
  const before = calls.length;
  await assert.rejects(
    client.changeAppointment(
      user,
      { ...confirmed, doctorId: id },
      { kind: 'start' },
    ),
  );
  await assert.rejects(
    client.changeAppointment(user, confirmed, { kind: 'confirm' }),
  );
  await assert.rejects(
    client.changeAppointment(profile('RECEPTIONIST'), confirmed, {
      kind: 'start',
    }),
  );
  assert.equal(calls.length, before);
  reply = good({ ...completed, version: 2 });
  await assert.rejects(
    client.changeAppointment(user, started, { kind: 'complete' }),
    (e) => e.code === 'INVALID_RESPONSE',
  );
});
test('encounter and emergency history is safely projected; doctor and receptionist actions match lifecycle and timing', async () => {
  const { appointmentActions, appointmentDetailProjection } =
    await import('../lib/appointment-wire.ts');
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId }),
    before = Date.parse(appointmentData.startsAt) - 1000,
    after = Date.parse(appointmentData.startsAt),
    confirmed = { ...appointmentData, status: 'CONFIRMED' },
    inProgress = { ...confirmed, status: 'IN_PROGRESS' },
    emergency = { ...confirmed, emergency: true };
  assert.deepEqual(appointmentActions(user, confirmed, before), []);
  assert.deepEqual(appointmentActions(user, confirmed, after), ['start']);
  assert.deepEqual(appointmentActions(user, inProgress, after), ['complete']);
  assert.deepEqual(
    appointmentActions(profile('DOCTOR', { doctorId: id }), confirmed, after),
    [],
  );
  assert.deepEqual(
    appointmentActions(profile('RECEPTIONIST'), emergency, after),
    ['cancel', 'no-show'],
  );
  assert.deepEqual(appointmentActions(profile(), emergency, after), []);
  const history = [
    {
      action: 'APPOINTMENT_COMPLETED',
      status: 'COMPLETED',
      at: appointmentData.endsAt,
      reason: 'discard',
    },
    {
      action: 'APPOINTMENT_STARTED',
      status: 'IN_PROGRESS',
      at: appointmentData.startsAt,
    },
    {
      action: 'APPOINTMENT_EMERGENCY_BOOKED',
      status: 'PENDING',
      at: appointmentData.startsAt,
    },
  ];
  const detail = {
    ...emergency,
    status: 'COMPLETED',
    history,
    historyTruncated: false,
  };
  const projected = appointmentDetailProjection(detail, user);
  assert.ok(projected);
  assert.equal(projected.history[0].reason, undefined);
  assert.equal(
    appointmentDetailProjection(
      { ...detail, history: [{ ...history[0], status: 'PENDING' }] },
      user,
    ),
    null,
  );
});

test('appointment filter options are opt-in, tenant-scoped, bounded, and strip extra fields', async () => {
  const filters = {
    hospitalId,
    timeZone: 'Asia/Kolkata',
    today: slotDay,
    doctors: [{ id: scheduleDoctorId, name: 'Fictional Doctor' }],
    departments: [{ id: scheduleDepartmentId, name: 'Fictional Department' }],
    truncated: false,
  };
  const base = { page: 1, limit: 20, total: 0, totalPages: 0 };
  let reply = {
    ...good([]),
    meta: {
      ...base,
      filters: {
        ...filters,
        doctors: [{ ...filters.doctors[0], email: 'discard' }],
        private: 'discard',
      },
    },
  };
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(profile())
        : reply,
  );
  assert.deepEqual(
    await client.appointments(profile(), 1, { includeFilters: true }),
    { items: [], page: 1, total: 0, totalPages: 0, filters },
  );
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('includeFilters'),
    'true',
  );
  for (const bad of [
    { ...filters, hospitalId: id },
    { ...filters, timeZone: 'bad' },
    { ...filters, today: '2026-02-30' },
    { ...filters, doctors: [filters.doctors[0], filters.doctors[0]] },
    { ...filters, departments: Array(201).fill(filters.departments[0]) },
    { ...filters, truncated: true },
    undefined,
  ]) {
    reply = { ...good([]), meta: { ...base, filters: bad } };
    await assert.rejects(
      client.appointments(profile(), 1, { includeFilters: true }),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  const count = calls.length;
  await assert.rejects(
    client.appointments(profile(), 1, { includeFilters: false }),
    (e) => e.code === 'VALIDATION_ERROR',
  );
  assert.equal(calls.length, count);
  const { appointmentFiltersProjection } =
    await import('../lib/appointment-wire.ts');
  const doctor = profile('DOCTOR', { doctorId: scheduleDoctorId });
  assert.deepEqual(appointmentFiltersProjection(filters, doctor), filters);
  assert.equal(
    appointmentFiltersProjection(
      { ...filters, doctors: [{ id, name: 'Another doctor' }] },
      doctor,
    ),
    null,
  );
});
test('weekly appointment grouping uses hospital-local dates, stable order and explicit page-only groups', async () => {
  const { appointmentWeek, groupAppointmentWeek } =
    await import('../lib/appointment-wire.ts');
  assert.equal(appointmentWeek('2027-02-29'), null);
  assert.equal(appointmentWeek('9999-12-26'), null);
  const week = appointmentWeek('2026-12-29');
  assert.equal(week.to, '2027-01-04');
  assert.equal(week.days.length, 7);
  const early = {
      ...appointmentData,
      id: challengeId,
      startsAt: '2026-12-28T19:00:00.000Z',
      endsAt: '2026-12-28T19:30:00.000Z',
    },
    late = {
      ...early,
      id,
      startsAt: '2026-12-29T05:00:00.000Z',
      endsAt: '2026-12-29T05:30:00.000Z',
    },
    outside = {
      ...early,
      id: patientId,
      startsAt: '2027-01-04T19:00:00.000Z',
      endsAt: '2027-01-04T19:30:00.000Z',
    };
  const result = groupAppointmentWeek(week.from, [late, outside, early]);
  assert.deepEqual(result[0].items, [early, late]);
  assert.ok(result.slice(1).every((d) => d.items.length === 0));
  assert.deepEqual(groupAppointmentWeek('bad', []), []);
});

const emrRecord = {
  id: challengeId,
  hospitalId,
  patientId,
  patientName: 'Fictional Patient',
  patientNumber: 'DEMO-1',
  doctorId: scheduleDoctorId,
  doctorName: 'Fictional Doctor',
  appointmentId: scheduleDepartmentId,
  status: 'IN_PROGRESS',
  createdAt: '2026-12-12T04:00:00.000Z',
  releasedAt: null,
  canAddNotes: true,
  canAddVitals: true,
  canAddHistory: true,
  canRelease: false,
};
const emrPage = (items, number = 1, total = items.length) => ({
  success: true,
  data: items,
  meta: { page: number, limit: 20, total, totalPages: Math.ceil(total / 20) },
});
const emrNote = {
  id,
  authorId: id,
  hospitalId,
  medicalRecordId: emrRecord.id,
  createdAt: emrRecord.createdAt,
  chiefComplaint: 'Fictional encounter',
  note: 'Illustrative note only',
};
const emrVital = {
  id,
  hospitalId,
  medicalRecordId: emrRecord.id,
  recordedAt: emrRecord.createdAt,
  systolic: 118,
  diastolic: 76,
  heightCm: 162,
  weightKg: 60,
  bmi: 22.86,
};
test('medical record timeline validates patient, hospital, role, pagination and released-only patient access', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId });
  let reply = emrPage([{ ...emrRecord, private: 'discard' }]);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.medicalRecords(user, patientId, 1),
    emrPage([emrRecord]),
  );
  assert.equal(calls.at(-1).path, `/medical-records/${patientId}`);
  assert.equal(new URL(calls.at(-1).url).searchParams.get('limit'), '20');
  for (const bad of [
    { ...emrRecord, hospitalId: id },
    { ...emrRecord, patientId: id },
    { ...emrRecord, doctorId: id },
    { ...emrRecord, status: 'COMPLETED' },
    { ...emrRecord, releasedAt: '2026-12-12T05:00:00.000Z' },
  ]) {
    reply = emrPage([bad]);
    await assert.rejects(
      client.medicalRecords(user, patientId, 1),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  const own = profile(),
    released = {
      ...emrRecord,
      status: 'COMPLETED',
      releasedAt: '2026-12-12T05:00:00.000Z',
      canAddNotes: false,
      canAddVitals: false,
      canAddHistory: false,
      canRelease: false,
    };
  let patientReply = emrPage([released]);
  const ownHarness = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(own)
        : patientReply,
  );
  assert.deepEqual(
    await ownHarness.client.medicalRecords(own, patientId, 1),
    emrPage([released]),
  );
  patientReply = emrPage([emrRecord]);
  await assert.rejects(
    ownHarness.client.medicalRecords(own, patientId, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  const count = ownHarness.calls.length;
  await assert.rejects(
    ownHarness.client.medicalRecords(own, id, 1),
    (e) => e.status === 403,
  );
  assert.equal(ownHarness.calls.length, count);
});
test('medical record detail scopes nested notes and vitals, validates BMI and strips ciphertext and audit metadata', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId });
  const expected = {
    ...emrRecord,
    notes: emrPage([emrNote]),
    vitals: emrPage([emrVital]),
  };
  let reply = good({
    ...expected,
    notes: emrPage([{ ...emrNote, ciphertext: 'discard' }]),
    audit: 'discard',
  });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.medicalRecord(user, patientId, emrRecord.id),
    expected,
  );
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('recordId'),
    emrRecord.id,
  );
  for (const bad of [
    { ...expected, id },
    { ...expected, notes: emrPage([{ ...emrNote, medicalRecordId: id }]) },
    { ...expected, vitals: emrPage([{ ...emrVital, bmi: 99 }]) },
    { ...expected, notes: emrPage([emrNote, emrNote]) },
    { ...expected, vitals: emrPage([{ ...emrVital, hospitalId: id }]) },
  ]) {
    reply = good(bad);
    await assert.rejects(
      client.medicalRecord(user, patientId, emrRecord.id),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  reply = good({ ...expected, notes: emrPage([], 2, 1) });
  assert.equal(
    (await client.medicalRecord(user, patientId, emrRecord.id, 2, 1)).notes.meta
      .page,
    2,
  );
});
test('clinical note writes use exact scoped path, canonical field selection and CSRF with no replay on uncertain or forged replies', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId });
  let reply = good(emrNote);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  const input = {
    chiefComplaint: ' Fictional encounter ',
    note: 'Illustrative note only',
    authorId: id,
    hospitalId: id,
  };
  assert.deepEqual(
    await client.addClinicalNote(user, emrRecord, input),
    emrNote,
  );
  const call = calls.at(-1);
  assert.equal(call.path, `/medical-records/${emrRecord.id}/notes`);
  assert.equal(call.init.method, 'POST');
  assert.ok(call.headers.get('x-csrf-token'));
  assert.deepEqual(call.body, {
    chiefComplaint: 'Fictional encounter',
    note: 'Illustrative note only',
  });
  for (const bad of [
    failure(409, 'RECORD_STATE'),
    new Error('uncertain'),
    good({ ...emrNote, authorId: patientId }),
    good({ ...emrNote, medicalRecordId: patientId }),
    good({ ...emrNote, confirmedDiagnosis: 'unexpected' }),
  ]) {
    reply = bad;
    const before = calls.filter((c) => c.path.endsWith('/notes')).length;
    await assert.rejects(client.addClinicalNote(user, emrRecord, input));
    assert.equal(
      calls.filter((c) => c.path.endsWith('/notes')).length,
      before + 1,
    );
  }
  const n = calls.length;
  await assert.rejects(
    client.addClinicalNote(profile('NURSE'), emrRecord, input),
  );
  await assert.rejects(
    client.addClinicalNote(user, { ...emrRecord, canAddNotes: false }, input),
  );
  await assert.rejects(client.addClinicalNote(user, emrRecord, { note: '' }));
  assert.equal(calls.length, n);
});
test('assigned nurse vitals client omits caller BMI and identity, validates measurements and rejects inconsistent server BMI', async () => {
  const user = profile('NURSE'),
    record = { ...emrRecord, canAddNotes: false, canAddHistory: false };
  let reply = good(emrVital);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('NURSE'))
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.addVitals(user, record, {
      systolic: 118,
      diastolic: 76,
      heightCm: 162,
      weightKg: 60,
      bmi: 999,
      recordedAt: 'invalid',
    }),
    emrVital,
  );
  assert.deepEqual(calls.at(-1).body, {
    systolic: 118,
    diastolic: 76,
    heightCm: 162,
    weightKg: 60,
  });
  assert.equal(calls.at(-1).path, `/medical-records/${record.id}/vitals`);
  reply = good({ ...emrVital, bmi: 10 });
  await assert.rejects(
    client.addVitals(user, record, {
      systolic: 118,
      diastolic: 76,
      heightCm: 162,
      weightKg: 60,
    }),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  const n = calls.length;
  for (const input of [
    { systolic: 118 },
    { spo2: 101 },
    { heightCm: 0 },
    { weightKg: '60' },
  ])
    await assert.rejects(
      client.addVitals(user, record, input),
      (e) => e.status === 400,
    );
  assert.equal(calls.length, n);
});
test('late clinical response cannot restore data after session invalidation', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId });
  let resolveResponse, entered;
  const pending = new Promise((r) => {
    resolveResponse = r;
  });
  const started = new Promise((r) => {
    entered = r;
  });
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : (entered(), pending),
  );
  const result = client.medicalRecords(user, patientId, 1);
  await started;
  client.invalidate();
  resolveResponse(emrPage([emrRecord]));
  await assert.rejects(result, (e) => e.code === 'SESSION_CHANGED');
});

const emrHistory = {
  kind: 'ALLERGY',
  substance: 'Fictional substance',
  reaction: 'Fictional reaction',
  id,
  hospitalId,
  patientId,
  medicalRecordId: emrRecord.id,
  createdAt: emrRecord.createdAt,
};
const completedRecord = {
  ...emrRecord,
  status: 'COMPLETED',
  canAddNotes: false,
  canAddVitals: false,
  canAddHistory: false,
  canRelease: true,
};
const releasedRecord = {
  ...completedRecord,
  canRelease: false,
  releasedAt: '2026-12-12T05:00:00.000Z',
};
test('released history projection rejects unlinked, foreign and later encounter entries and strips private fields', async () => {
  const user = profile(),
    expected = {
      ...releasedRecord,
      notes: emrPage([]),
      vitals: emrPage([]),
      history: emrPage([emrHistory]),
    };
  let reply = good({
    ...expected,
    history: emrPage([{ ...emrHistory, ciphertext: 'discard' }]),
  });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.medicalRecord(user, patientId, emrRecord.id, 1, 1, 1),
    expected,
  );
  assert.equal(new URL(calls.at(-1).url).searchParams.get('historyPage'), '1');
  for (const bad of [
    { ...emrHistory, hospitalId: id },
    { ...emrHistory, patientId: id },
    { ...emrHistory, medicalRecordId: null },
    { ...emrHistory, medicalRecordId: id },
    { ...emrHistory, createdAt: '2026-12-13T04:00:00.000Z' },
  ]) {
    reply = good({ ...expected, history: emrPage([bad]) });
    await assert.rejects(
      client.medicalRecord(user, patientId, emrRecord.id, 1, 1, 1),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
});
test('history write binds source and current role, sends only typed input and never replays a mutation', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId });
  let reply = good(emrHistory);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  const body = {
    kind: 'ALLERGY',
    substance: ' Fictional substance ',
    reaction: 'Fictional reaction',
    patientId: id,
  };
  assert.deepEqual(
    await client.addMedicalHistory(user, emrRecord, body),
    emrHistory,
  );
  assert.deepEqual(calls.at(-1).body, {
    kind: 'ALLERGY',
    substance: 'Fictional substance',
    reaction: 'Fictional reaction',
  });
  assert.ok(calls.at(-1).headers.get('x-csrf-token'));
  for (const bad of [
    good({ ...emrHistory, medicalRecordId: id }),
    good({ ...emrHistory, reaction: 'Other' }),
    new Error('uncertain'),
  ]) {
    reply = bad;
    const before = calls.filter((c) => c.path.endsWith('/history')).length;
    await assert.rejects(client.addMedicalHistory(user, emrRecord, body));
    assert.equal(
      calls.filter((c) => c.path.endsWith('/history')).length,
      before + 1,
    );
  }
  const n = calls.length;
  await assert.rejects(
    client.addMedicalHistory(profile('NURSE'), emrRecord, body),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.addMedicalHistory(user, emrRecord, {
      kind: 'VACCINATION',
      vaccine: 'Fictional',
      date: '2021-02-29',
    }),
    (e) => e.status === 400,
  );
  assert.equal(calls.length, n);
});
test('release client requires completed own encounter, sends explicit confirmation and verifies released projection', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId });
  let reply = good(releasedRecord);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.releaseMedicalRecord(user, completedRecord),
    releasedRecord,
  );
  assert.equal(calls.at(-1).path, `/medical-records/${emrRecord.id}/release`);
  assert.deepEqual(calls.at(-1).body, { confirm: true });
  assert.ok(calls.at(-1).headers.get('x-csrf-token'));
  for (const bad of [
    good(completedRecord),
    good({ ...releasedRecord, appointmentId: id }),
    failure(409, 'RECORD_STATE'),
    new Error('uncertain'),
  ]) {
    reply = bad;
    const before = calls.filter((c) => c.path.endsWith('/release')).length;
    await assert.rejects(client.releaseMedicalRecord(user, completedRecord));
    assert.equal(
      calls.filter((c) => c.path.endsWith('/release')).length,
      before + 1,
    );
  }
  const n = calls.length;
  await assert.rejects(
    client.releaseMedicalRecord(user, emrRecord),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.releaseMedicalRecord(profile(), completedRecord),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, n);
});

const attachmentBytes = new Uint8Array([37, 80, 68, 70]);
const emrAttachment = {
  id,
  hospitalId,
  medicalRecordId: emrRecord.id,
  fileName: 'Fictional scan.pdf',
  mimeType: 'application/pdf',
  sizeBytes: attachmentBytes.length,
  createdAt: emrRecord.createdAt,
};
const scanFile = new File([attachmentBytes], emrAttachment.fileName, {
  type: emrAttachment.mimeType,
});
test('attachment page validates scoped metadata and does not retain storage internals or later unreleased files', async () => {
  const user = profile(),
    expected = {
      ...releasedRecord,
      notes: emrPage([]),
      vitals: emrPage([]),
      attachments: emrPage([emrAttachment]),
    };
  let reply = good({
    ...expected,
    attachments: emrPage([
      { ...emrAttachment, storageKey: 'private', sha256: 'private' },
    ]),
  });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.medicalRecord(
      user,
      patientId,
      emrRecord.id,
      1,
      1,
      undefined,
      1,
    ),
    expected,
  );
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('attachmentsPage'),
    '1',
  );
  for (const bad of [
    { ...emrAttachment, hospitalId: id },
    { ...emrAttachment, medicalRecordId: id },
    { ...emrAttachment, fileName: '../scan.pdf' },
    { ...emrAttachment, mimeType: 'text/html' },
    { ...emrAttachment, sizeBytes: 20971521 },
    { ...emrAttachment, createdAt: '2026-12-13T05:00:00.000Z' },
  ]) {
    reply = good({ ...expected, attachments: emrPage([bad]) });
    await assert.rejects(
      client.medicalRecord(user, patientId, emrRecord.id, 1, 1, undefined, 1),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
});
test('attachment upload is doctor-only, multipart with exact file field and fresh CSRF, and never replayed', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId });
  let reply = good(emrAttachment);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.uploadMedicalAttachment(user, emrRecord, scanFile),
    emrAttachment,
  );
  const call = calls.at(-1);
  assert.equal(call.path, `/medical-records/${emrRecord.id}/attachments`);
  assert.equal(call.init.method, 'POST');
  assert.equal(call.headers.get('content-type'), null);
  assert.equal(call.headers.get('x-csrf-token'), cs);
  assert.deepEqual([...call.body.keys()], ['file']);
  assert.equal(call.body.get('file').name, scanFile.name);
  assert.deepEqual(
    new Uint8Array(await call.body.get('file').arrayBuffer()),
    attachmentBytes,
  );
  for (const bad of [
    good({ ...emrAttachment, medicalRecordId: id }),
    good({ ...emrAttachment, sizeBytes: 99 }),
    failure(409, 'RECORD_STATE'),
    new Error('uncertain'),
  ]) {
    reply = bad;
    const before = calls.filter((c) => c.path.endsWith('/attachments')).length;
    await assert.rejects(
      client.uploadMedicalAttachment(user, emrRecord, scanFile),
    );
    assert.equal(
      calls.filter((c) => c.path.endsWith('/attachments')).length,
      before + 1,
    );
  }
  const n = calls.length;
  await assert.rejects(
    client.uploadMedicalAttachment(user, completedRecord, scanFile),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.uploadMedicalAttachment(profile(), releasedRecord, scanFile),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.uploadMedicalAttachment(
      user,
      emrRecord,
      new File([attachmentBytes], 'scan.exe.pdf', { type: 'application/pdf' }),
    ),
    (e) => e.status === 400,
  );
  assert.equal(calls.length, n);
});
test('binary download is authorized and bounded, rejects wrong MIME/length and stale session without replay', async () => {
  const user = profile();
  const binary = (
    bytes = attachmentBytes,
    type = 'application/octet-stream',
    length = bytes.length,
  ) =>
    new Response(bytes, {
      headers: { 'content-type': type, 'content-length': String(length) },
    });
  let reply = binary();
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  const blob = await client.downloadMedicalAttachment(
    user,
    releasedRecord,
    emrAttachment,
  );
  assert.equal(blob.type, 'application/octet-stream');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), attachmentBytes);
  assert.equal(calls.at(-1).path, `/attachments/${emrAttachment.id}`);
  assert.ok(calls.at(-1).headers.get('authorization'));
  for (const bad of [
    binary(attachmentBytes, 'text/html'),
    binary(attachmentBytes, 'application/octet-stream', 99),
    binary(new Uint8Array([1, 2, 3, 4, 5]), 'application/octet-stream', 4),
    failure(404),
  ]) {
    reply = bad;
    const before = calls.filter((c) =>
      c.path.startsWith('/attachments/'),
    ).length;
    await assert.rejects(
      client.downloadMedicalAttachment(user, releasedRecord, emrAttachment),
    );
    assert.equal(
      calls.filter((c) => c.path.startsWith('/attachments/')).length,
      before + 1,
    );
  }
  const n = calls.length;
  await assert.rejects(
    client.downloadMedicalAttachment(user, emrRecord, emrAttachment),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.downloadMedicalAttachment(user, releasedRecord, {
      ...emrAttachment,
      medicalRecordId: id,
    }),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, n);
  let entered, release;
  const started = new Promise((r) => {
      entered = r;
    }),
    pending = new Promise((r) => {
      release = r;
    });
  const late = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(user)
        : (entered(), pending),
  );
  const download = late.client.downloadMedicalAttachment(
    user,
    releasedRecord,
    emrAttachment,
  );
  await started;
  late.client.invalidate();
  release(binary());
  await assert.rejects(download, (e) => e.code === 'SESSION_CHANGED');
});

const demoRxMedicine = {
  id: scheduleDepartmentId,
  hospitalId,
  name: 'Fictional medicine',
  form: 'TABLET',
  category: 'Demo',
  strength: 'Demo strength',
  reorderLevel: 0,
  availableQuantity: 7,
};
const demoRxItem = {
  medicineId: demoRxMedicine.id,
  form: demoRxMedicine.form,
  dosage: 'Fictional dosage',
  frequency: 'BD',
  durationDays: 5,
  authorizedQuantity: 10,
  instructions: 'Fictional instructions',
};
const demoRx = {
  id,
  hospitalId,
  medicalRecordId: emrRecord.id,
  patientId,
  patientName: emrRecord.patientName,
  patientNumber: emrRecord.patientNumber,
  doctorId: scheduleDoctorId,
  doctorName: emrRecord.doctorName,
  issuedAt: emrRecord.createdAt,
  signedAt: emrRecord.createdAt,
  fulfillmentStatus: 'PENDING',
  pdfAvailable: true,
  items: [
    {
      ...demoRxItem,
      medicineName: demoRxMedicine.name,
      strength: demoRxMedicine.strength,
    },
  ],
};
test('prescribing catalogue requests are tenant-scoped and validate active inventory projection', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId });
  let reply = emrPage([{ ...demoRxMedicine, unitCost: 'private' }]);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual((await client.medicines(user, 1, 'Fictional')).data, [
    demoRxMedicine,
  ]);
  assert.equal(calls.at(-1).path, '/medicines');
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('search'),
    'Fictional',
  );
  assert.ok(!new URL(calls.at(-1).url).searchParams.has('hospitalId'));
  for (const bad of [
    { ...demoRxMedicine, hospitalId: id },
    { ...demoRxMedicine, availableQuantity: -1 },
    { ...demoRxMedicine, form: 'OTHER' },
  ]) {
    reply = emrPage([bad]);
    await assert.rejects(
      client.medicines(user, 1, ''),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  const n = calls.length;
  await assert.rejects(
    client.medicines(profile(), 1, ''),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, n);
});
test('signed prescription creation uses scoped encounter and canonical items; conflict and uncertain writes never replay', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId });
  let reply = good(demoRx);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.issuePrescription(user, emrRecord, [
      { ...demoRxItem, patientId: id },
    ]),
    demoRx,
  );
  assert.deepEqual(calls.at(-1).body, {
    medicalRecordId: emrRecord.id,
    items: [demoRxItem],
  });
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  for (const bad of [
    good({ ...demoRx, doctorId: id }),
    good({ ...demoRx, items: [{ ...demoRx.items[0], durationDays: 6 }] }),
    good({ ...demoRx, items: [{ ...demoRx.items[0], authorizedQuantity: 11 }] }),
    failure(409, 'PRESCRIPTION_STATE'),
    new Error('uncertain'),
  ]) {
    reply = bad;
    const before = calls.filter((c) => c.path === '/prescriptions').length;
    await assert.rejects(
      client.issuePrescription(user, emrRecord, [demoRxItem]),
    );
    assert.equal(
      calls.filter((c) => c.path === '/prescriptions').length,
      before + 1,
    );
  }
  const n = calls.length;
  await assert.rejects(
    client.issuePrescription(user, completedRecord, [demoRxItem]),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.issuePrescription(user, emrRecord, [demoRxItem, demoRxItem]),
    (e) => e.status === 400,
  );
  assert.equal(calls.length, n);
});
test('own patient prescription list rejects foreign records, invalid dates and extra private metadata', async () => {
  const user = profile();
  let reply = emrPage([
    {
      ...demoRx,
      signatureAttachmentId: id,
      items: [{ ...demoRx.items[0], instructionsCiphertext: 'private' }],
    },
  ]);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    (await client.prescriptions(user, 1, patientId, emrRecord.id)).data,
    [demoRx],
  );
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('medicalRecordId'),
    emrRecord.id,
  );
  for (const bad of [
    { ...demoRx, patientId: id },
    { ...demoRx, hospitalId: id },
    { ...demoRx, signedAt: null },
    { ...demoRx, medicalRecordId: id },
  ]) {
    reply = emrPage([bad]);
    await assert.rejects(
      client.prescriptions(user, 1, patientId, emrRecord.id),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  const n = calls.length;
  await assert.rejects(
    client.prescriptions(user, 1, id),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, n);
});
test('pharmacy fulfillment uses signed units, explicit confirmation, live grants and exact status receipts', async () => {
  const user = profile('PHARMACIST'),
    verified = { ...demoRx, fulfillmentStatus: 'VERIFIED' },
    verifyReceipt = { id: demoRx.id, dispenseId: challengeId, fulfillmentStatus: 'VERIFIED' },
    dispenseReceipt = { id: demoRx.id, dispenseId: challengeId, fulfillmentStatus: 'FULFILLED', invoiceId: patientId };
  let reply = good({ ...verifyReceipt, privateField: 'discard' });
  let active = user;
  const { client, calls } = harness((path) =>
    path === '/auth/refresh' ? good({ ...grant('PHARMACIST'), user: active })
      : path === '/auth/me' ? good(active) : reply,
  );
  assert.deepEqual(await client.processPrescription(user, demoRx, 'verify', true), verifyReceipt);
  assert.equal(calls.at(-1).path, `/prescriptions/${demoRx.id}/verify`);
  assert.deepEqual(calls.at(-1).body, { confirm: true });
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  assert.ok(calls.at(-1).headers.get('authorization'));
  reply = good(dispenseReceipt);
  assert.deepEqual(await client.processPrescription(user, verified, 'dispense', true), dispenseReceipt);
  assert.equal(calls.at(-1).path, `/prescriptions/${demoRx.id}/dispense`);
  assert.deepEqual(calls.at(-1).body, { confirm: true });
  const before = calls.length;
  for (const [actor, rx, action, confirm, status] of [
    [profile(), demoRx, 'verify', true, 403],
    [user, { ...demoRx, hospitalId: id }, 'verify', true, 403],
    [user, demoRx, 'verify', false, 400],
    [user, demoRx, 'dispense', true, 403],
    [user, verified, 'verify', true, 403],
    [user, { ...demoRx, fulfillmentStatus: 'FULFILLED' }, 'dispense', true, 403],
    [user, { ...demoRx, pdfAvailable: false }, 'verify', true, 403],
    [user, { ...demoRx, items: [{ ...demoRx.items[0], authorizedQuantity: undefined }] }, 'verify', true, 403],
    [user, { ...demoRx, items: [{ ...demoRx.items[0], authorizedQuantity: 0 }] }, 'verify', true, 403],
    [{ ...user, permissions: [] }, demoRx, 'verify', true, 403],
  ]) {
    await assert.rejects(client.processPrescription(actor, rx, action, confirm), (e) => e.status === status);
  }
  assert.equal(calls.length, before);
  active = { ...user, permissions: user.permissions.filter((p) => p !== 'POST /prescriptions/:id/verify') };
  const writesBefore = calls.filter((c) => c.path.endsWith('/verify')).length;
  await assert.rejects(client.processPrescription(user, demoRx, 'verify', true), (e) => e.status === 403);
  assert.equal(calls.filter((c) => c.path.endsWith('/verify')).length, writesBefore);
});

test('pharmacy fulfillment rejects malformed, conflicting and uncertain receipts without automatic replay', async () => {
  const user = profile('PHARMACIST'), verified = { ...demoRx, fulfillmentStatus: 'VERIFIED' },
    receipt = { id: demoRx.id, dispenseId: challengeId, fulfillmentStatus: 'FULFILLED', invoiceId: patientId };
  let reply;
  const { client, calls } = harness((path) =>
    path === '/auth/refresh' ? good(grant('PHARMACIST')) : path === '/auth/me' ? good(user) : reply,
  );
  for (const bad of [
    good({ ...receipt, id: hospitalId }),
    good({ ...receipt, dispenseId: 'invalid' }),
    good({ ...receipt, invoiceId: undefined }),
    good({ ...receipt, fulfillmentStatus: 'VERIFIED' }),
    failure(409, 'DISPENSING_STATE'),
    new Error('uncertain'),
  ]) {
    reply = bad;
    const before = calls.filter((c) => c.path.endsWith('/dispense')).length;
    await assert.rejects(client.processPrescription(user, verified, 'dispense', true));
    assert.equal(calls.filter((c) => c.path.endsWith('/dispense')).length, before + 1);
  }
  assert.match(authErrorMessage(new AuthClientError(409, 'DISPENSING_STATE')), /stock or invoice/);
  let entered, release;
  const started = new Promise((r) => { entered = r; }), pending = new Promise((r) => { release = r; });
  const late = harness((path) => path === '/auth/refresh' ? good(grant('PHARMACIST'))
    : path === '/auth/me' ? good(user) : (entered(), pending));
  const work = late.client.processPrescription(user, verified, 'dispense', true);
  await started;
  late.client.invalidate();
  release(good(receipt));
  await assert.rejects(work, (e) => e.code === 'SESSION_CHANGED');
});

test('doctor signature upload is private, bounded multipart and never exposes storage metadata', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId }),
    file = new File([new Uint8Array([1, 2, 3])], 'Fictional.png', {
      type: 'image/png',
    }),
    saved = {
      id,
      fileName: 'signature.png',
      mimeType: 'image/png',
      sizeBytes: 3,
    };
  let reply = good({ ...saved, storageKey: 'discard' });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(await client.saveDoctorSignature(user, file), saved);
  assert.equal(calls.at(-1).path, `/doctors/${scheduleDoctorId}/signature`);
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  assert.deepEqual([...calls.at(-1).body.keys()], ['file']);
  reply = new Error('uncertain');
  const before = calls.filter((c) => c.path.endsWith('/signature')).length;
  await assert.rejects(client.saveDoctorSignature(user, file));
  assert.equal(
    calls.filter((c) => c.path.endsWith('/signature')).length,
    before + 1,
  );
  const n = calls.length;
  await assert.rejects(
    client.saveDoctorSignature(profile(), file),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.saveDoctorSignature(
      user,
      new File(['svg'], 'signature.svg', { type: 'image/svg+xml' }),
    ),
    (e) => e.status === 400,
  );
  assert.equal(calls.length, n);
});

test('signed PDF fetch is permission-scoped, binary-bounded, rejects wrong media, size, prefix and stale sessions', async () => {
  const user = profile(),
    bytes = new Uint8Array(120);
  bytes.set(new TextEncoder().encode('%PDF-1.4'));
  const binary = (
    type = 'application/pdf',
    length = bytes.length,
    value = bytes,
  ) =>
    new Response(value, {
      headers: { 'content-type': type, 'content-length': String(length) },
    });
  let reply = binary();
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  const blob = await client.downloadPrescriptionPdf(user, demoRx);
  assert.equal(blob.type, 'application/pdf');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
  assert.equal(calls.at(-1).path, `/prescriptions/${demoRx.id}/pdf`);
  assert.equal(calls.at(-1).headers.get('accept'), 'application/pdf');
  assert.ok(calls.at(-1).headers.get('authorization'));
  for (const bad of [
    binary('text/html'),
    binary('application/pdf', 200),
    binary('application/pdf', 99),
    binary('application/pdf', 8388609),
    binary('application/pdf', 120, new Uint8Array(120)),
    failure(404),
  ]) {
    reply = bad;
    await assert.rejects(client.downloadPrescriptionPdf(user, demoRx));
  }
  const before = calls.length;
  await assert.rejects(
    client.downloadPrescriptionPdf(user, { ...demoRx, patientId: id }),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.downloadPrescriptionPdf(user, { ...demoRx, pdfAvailable: false }),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.downloadPrescriptionPdf(profile('PHARMACIST'), demoRx),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, before);
  let entered, release;
  const started = new Promise((r) => {
      entered = r;
    }),
    pending = new Promise((r) => {
      release = r;
    });
  const late = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(user)
        : (entered(), pending),
  );
  const download = late.client.downloadPrescriptionPdf(user, demoRx);
  await started;
  late.client.invalidate();
  release(binary());
  await assert.rejects(download, (e) => e.code === 'SESSION_CHANGED');
});

const demoWard = {
  id: scheduleDepartmentId,
  hospitalId,
  kind: 'WARD',
  name: 'Fictional Ward',
  active: true,
  parentId: null,
  wardId: scheduleDepartmentId,
  chargePerDay: null,
  activeBeds: 2,
  occupiedBeds: 1,
  nurses: [],
};
const demoRoom = {
  ...demoWard,
  id: challengeId,
  kind: 'ROOM',
  name: 'Fictional Room',
  parentId: demoWard.id,
  chargePerDay: '500.00',
};
test('facility directories validate tenant, parent and scoped occupancy without patient identities', async () => {
  const user = profile('NURSE');
  let reply = emrPage([{ ...demoRoom, patientName: 'private', patientId }]);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('NURSE'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    (await client.facilities(user, 'ROOM', 1, 'Fictional', demoWard.id)).data,
    [demoRoom],
  );
  assert.equal(calls.at(-1).path, '/rooms');
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('wardId'),
    demoWard.id,
  );
  for (const bad of [
    { ...demoRoom, hospitalId: id },
    { ...demoRoom, parentId: id },
    { ...demoRoom, occupiedBeds: 3 },
    { ...demoRoom, chargePerDay: '500' },
    { ...demoRoom, nurses: [{ id, name: 'Hidden', active: true }] },
  ]) {
    reply = emrPage([bad]);
    await assert.rejects(
      client.facilities(user, 'ROOM', 1, '', demoWard.id),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  const before = calls.length;
  await assert.rejects(
    client.facilities(profile(), 'WARD', 1, ''),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, before);
});
test('facility writes whitelist admin fields, protect parent identity, use CSRF and do not replay', async () => {
  const user = profile('HOSPITAL_ADMIN');
  let reply = good(demoRoom);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('HOSPITAL_ADMIN'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.saveFacility(user, 'ROOM', {
      name: demoRoom.name,
      parentId: demoWard.id,
      chargePerDay: '500',
      hospitalId: id,
    }),
    demoRoom,
  );
  assert.deepEqual(calls.at(-1).body, {
    name: demoRoom.name,
    parentId: demoWard.id,
    chargePerDay: '500.00',
  });
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  reply = good({ ...demoRoom, active: false, activeBeds: 0, occupiedBeds: 0 });
  await client.saveFacility(
    user,
    'ROOM',
    { active: false, parentId: id },
    demoRoom.id,
  );
  assert.deepEqual(calls.at(-1).body, { active: false });
  assert.equal(calls.at(-1).path, `/rooms/${demoRoom.id}`);
  reply = new Error('uncertain');
  const n = calls.filter((c) => c.path === `/rooms/${demoRoom.id}`).length;
  await assert.rejects(
    client.saveFacility(user, 'ROOM', { active: false }, demoRoom.id),
  );
  assert.equal(
    calls.filter((c) => c.path === `/rooms/${demoRoom.id}`).length,
    n + 1,
  );
  const before = calls.length;
  await assert.rejects(
    client.saveFacility(profile('NURSE'), 'WARD', { name: 'W' }),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, before);
});
test('ward assignments are separate admin actions and verify the returned assigned nurse', async () => {
  const user = profile('HOSPITAL_ADMIN'),
    nurse = { id: challengeId, name: 'Fictional Nurse', active: true };
  let reply = good({ ...demoWard, nurses: [{ ...nurse, email: 'discard' }] });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('HOSPITAL_ADMIN'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  const saved = await client.saveFacility(
    user,
    'WARD',
    { addNurseId: nurse.id },
    demoWard.id,
  );
  assert.deepEqual(saved.nurses, [nurse]);
  assert.deepEqual(calls.at(-1).body, { addNurseId: nurse.id });
  reply = good(demoWard);
  await assert.rejects(
    client.saveFacility(user, 'WARD', { addNurseId: nurse.id }, demoWard.id),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  await client.saveFacility(
    user,
    'WARD',
    { removeNurseId: nurse.id },
    demoWard.id,
  );
  assert.deepEqual(calls.at(-1).body, { removeNurseId: nurse.id });
});

const demoBed = {
  ...demoRoom,
  id: emrRecord.id,
  kind: 'BED',
  name: 'Fictional Bed',
  parentId: demoRoom.id,
  activeBeds: 1,
  occupiedBeds: 0,
};
const demoAdmission = {
  hospitalId,
  bedId: demoBed.id,
  patientId,
  patientName: 'Fictional Patient',
  patientNumber: 'P-123',
  appointmentId: emrRecord.appointmentId,
};
const demoStay = {
  ...demoAdmission,
  id: challengeId,
  wardId: demoWard.id,
  roomId: demoRoom.id,
  wardName: demoWard.name,
  roomName: demoRoom.name,
  bedName: demoBed.name,
  admittedAt: '2026-01-01T00:00:00.000Z',
  dischargedAt: null,
  chargePerDay: '500.00',
  billableDays: null,
  roomChargeTotal: null,
  canDischarge: true,
};
test('admission lookup uses exact patient number and selected available bed, validates tenant and strips private fields', async () => {
  const user = profile('NURSE');
  let reply = good({ ...demoAdmission, email: 'discard' });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('NURSE'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.admissionCandidate(user, demoBed, 'P-123'),
    demoAdmission,
  );
  assert.equal(calls.at(-1).path, '/bed-allocations/admission-candidate');
  assert.equal(new URL(calls.at(-1).url).searchParams.get('bedId'), demoBed.id);
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('patientNumber'),
    'P-123',
  );
  reply = good({ ...demoAdmission, hospitalId: id });
  await assert.rejects(
    client.admissionCandidate(user, demoBed, 'P-123'),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  const n = calls.length;
  await assert.rejects(
    client.admissionCandidate(user, { ...demoBed, occupiedBeds: 1 }, 'P-123'),
    (e) => e.status === 400,
  );
  await assert.rejects(
    client.admissionCandidate(profile('HOSPITAL_ADMIN'), demoBed, 'P-123'),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, n);
});
test('bed stay directory rejects cross-tenant, wrong bed and charge arithmetic; administrative views mask identity', async () => {
  const user = profile('HOSPITAL_ADMIN'),
    masked = {
      ...demoStay,
      patientId: null,
      patientName: null,
      patientNumber: null,
      appointmentId: null,
      canDischarge: false,
    };
  let reply = emrPage([masked]);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('HOSPITAL_ADMIN'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    (await client.bedStays(user, 1, { bedId: demoBed.id, active: true })).data,
    [masked],
  );
  assert.equal(new URL(calls.at(-1).url).searchParams.get('active'), 'true');
  for (const bad of [
    { ...masked, patientId },
    { ...masked, hospitalId: id },
    { ...masked, bedId: id },
    { ...masked, roomChargeTotal: '500.00' },
    { ...masked, canDischarge: true },
  ]) {
    reply = emrPage([bad]);
    await assert.rejects(
      client.bedStays(user, 1, { bedId: demoBed.id, active: true }),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
});
test('admission and discharge are explicit scoped CSRF writes with exact frozen charges and no replay', async () => {
  const user = profile('NURSE');
  let reply = good(demoStay);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('NURSE'), user })
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.admitPatient(user, demoBed, demoAdmission),
    demoStay,
  );
  assert.deepEqual(calls.at(-1).body, {
    bedId: demoBed.id,
    patientId,
    appointmentId: demoAdmission.appointmentId,
  });
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  const closed = {
    ...demoStay,
    dischargedAt: '2026-01-02T00:00:00.001Z',
    billableDays: 2,
    roomChargeTotal: '1000.00',
    canDischarge: false,
  };
  reply = good(closed);
  assert.deepEqual(await client.dischargePatient(user, demoStay), closed);
  assert.deepEqual(calls.at(-1).body, { confirm: true });
  reply = good({ ...closed, roomChargeTotal: '500.00' });
  await assert.rejects(
    client.dischargePatient(user, demoStay),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = new Error('uncertain');
  const n = calls.filter((c) => c.path === '/bed-allocations').length;
  await assert.rejects(client.admitPatient(user, demoBed, demoAdmission));
  assert.equal(
    calls.filter((c) => c.path === '/bed-allocations').length,
    n + 1,
  );
});

const givenNote = {
  medicineName: 'Fictional medicine',
  dose: 'Fictional dose',
  administeredAt: emrRecord.createdAt,
  note: 'Fictional documentation',
};
const givenBy = profile('NURSE');
const givenEntry = {
  ...givenNote,
  id,
  hospitalId,
  medicalRecordId: emrRecord.id,
  administeredById: givenBy.id,
  administeredByName: givenBy.name,
  createdAt: '2026-12-12T04:05:00.000Z',
};
test('medication notes are nurse-only scoped documentation, with exact timestamp, CSRF and no replay', async () => {
  const record = { ...emrRecord, canAddNotes: false, canAddHistory: false };
  let reply = good(givenEntry);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('NURSE'))
      : path === '/auth/me'
        ? good(givenBy)
        : reply,
  );
  assert.deepEqual(
    await client.addMedicationNote(givenBy, record, {
      ...givenNote,
      medicineName: ' Fictional medicine ',
      hospitalId: id,
      administeredById: patientId,
    }),
    givenEntry,
  );
  assert.deepEqual(calls.at(-1).body, givenNote);
  assert.equal(
    calls.at(-1).path,
    `/medical-records/${record.id}/medication-notes`,
  );
  assert.ok(calls.at(-1).headers.get('x-csrf-token'));
  for (const response of [
    failure(409, 'RECORD_STATE'),
    new Error('uncertain'),
    good({ ...givenEntry, administeredById: patientId }),
    good({ ...givenEntry, medicalRecordId: patientId }),
    good({ ...givenEntry, dose: 'Forged' }),
  ]) {
    reply = response;
    const n = calls.filter((c) => c.path.endsWith('/medication-notes')).length;
    await assert.rejects(client.addMedicationNote(givenBy, record, givenNote));
    assert.equal(
      calls.filter((c) => c.path.endsWith('/medication-notes')).length,
      n + 1,
    );
  }
  const n = calls.length;
  for (const input of [
    { ...givenNote, administeredAt: '2026-02-30T04:00:00.000Z' },
    { ...givenNote, dose: '' },
    { ...givenNote, administeredAt: '2026-12-12T03:59:59.999Z' },
    { ...givenNote, prescriptionItemId: 'bad' },
  ])
    await assert.rejects(
      client.addMedicationNote(givenBy, record, input),
      (e) => e.status === 400,
    );
  await assert.rejects(
    client.addMedicationNote(
      profile('DOCTOR', { doctorId: scheduleDoctorId }),
      emrRecord,
      givenNote,
    ),
    (e) => e.status === 403,
  );
  await assert.rejects(
    client.addMedicationNote(
      givenBy,
      { ...record, canAddVitals: false },
      givenNote,
    ),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, n);
});
test('released medication history validates exact record, actor, timestamps, pagination and never exposes ciphertext', async () => {
  const own = profile(),
    expected = {
      ...releasedRecord,
      notes: emrPage([]),
      vitals: emrPage([]),
      medicationNotes: emrPage([givenEntry]),
    };
  let reply = good({
    ...expected,
    medicationNotes: emrPage([{ ...givenEntry, noteCiphertext: 'discard' }]),
  });
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(own)
        : reply,
  );
  assert.deepEqual(
    await client.medicalRecord(
      own,
      patientId,
      emrRecord.id,
      1,
      1,
      undefined,
      undefined,
      1,
    ),
    expected,
  );
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('medicationPage'),
    '1',
  );
  for (const bad of [
    { ...givenEntry, hospitalId: id },
    { ...givenEntry, medicalRecordId: id },
    { ...givenEntry, administeredById: 'bad' },
    { ...givenEntry, administeredAt: '2026-12-12T03:59:00.000Z' },
    { ...givenEntry, administeredAt: '2026-12-12T04:06:00.000Z' },
    { ...givenEntry, createdAt: '2026-12-12T05:01:00.000Z' },
  ]) {
    reply = good({ ...expected, medicationNotes: emrPage([bad]) });
    await assert.rejects(
      client.medicalRecord(
        own,
        patientId,
        emrRecord.id,
        1,
        1,
        undefined,
        undefined,
        1,
      ),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  reply = good({ ...expected, medicationNotes: emrPage([], 2, 1) });
  assert.equal(
    (
      await client.medicalRecord(
        own,
        patientId,
        emrRecord.id,
        1,
        1,
        undefined,
        undefined,
        2,
      )
    ).medicationNotes.meta.page,
    2,
  );
});

const coreCounts = {
  PENDING: 1,
  CONFIRMED: 0,
  IN_PROGRESS: 0,
  COMPLETED: 0,
  CANCELLED: 0,
  NO_SHOW: 0,
};
const coreBase = {
  hospitalId,
  hospitalName: appointmentData.hospitalName,
  timeZone: appointmentData.timeZone,
  today: slotDay,
  asOf: slotDay + 'T02:00:00.000Z',
  statusCounts: coreCounts,
  appointments: [appointmentData],
};
const coreDoctor = {
  ...coreBase,
  role: 'DOCTOR',
  upcomingDates: [{ date: slotDay, count: 1 }],
  admittedPatients: 0,
  labStatusCounts: { ORDERED: 1, SAMPLE_COLLECTED: 0, PROCESSING: 2, PENDING_APPROVAL: 3, APPROVED: 4, REJECTED: 0 },
  recentPrescriptions: [],
};
const coreReception = {
  ...coreBase,
  role: 'RECEPTIONIST',
  registrationsToday: 1,
  draftInvoices: 2,
  recentRegistrations: [
    {
      id: patientId,
      hospitalId,
      name: 'Fictional patient',
      patientNumber: 'DEMO-1',
      registeredAt: slotDay + 'T01:00:00.000Z',
    },
  ],
};
const coreSummary = (role, core) => ({
  role,
  widgets: [
    { key: 'account', state: 'AVAILABLE' },
    { key: 'module-data', state: 'DEFERRED' },
    ...(core ? [{ key: 'clinical-core', state: 'AVAILABLE' }] : []),
  ],
  ...(core ? { core } : {}),
});
test('clinical dashboard opts in on the existing endpoint, projects exact role data and strips extraneous fields', async () => {
  for (const [role, core] of [
    ['DOCTOR', coreDoctor],
    ['RECEPTIONIST', coreReception],
  ]) {
    const user = profile(
      role,
      role === 'DOCTOR' ? { doctorId: scheduleDoctorId } : {},
    );
    const { client, calls } = harness((path) =>
      path === '/auth/refresh'
        ? good({ ...grant(role), user })
        : path === '/auth/me'
          ? good(user)
          : good(
              coreSummary(role, {
                ...core,
                private: 'discard',
                appointments: [{ ...appointmentData, secret: 'discard' }],
              }),
            ),
    );
    assert.deepEqual(
      (await client.dashboard(true)).summary,
      coreSummary(role, core),
    );
    assert.equal(new URL(calls.at(-1).url).searchParams.get('core'), 'true');
    assert.equal(
      calls.at(-1).headers.get('authorization'),
      'Bearer header.payload.signature',
    );
  }
});
test('dashboard rejects cross-tenant and wrong doctor data, malformed counts, wrong local dates, invalid role sections and missing live core', async () => {
  const user = profile('DOCTOR', { doctorId: scheduleDoctorId });
  let core = coreDoctor;
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good({ ...grant('DOCTOR'), user })
      : path === '/auth/me'
        ? good(user)
        : good(coreSummary('DOCTOR', core)),
  );
  for (const invalid of [
    null,
    { ...coreDoctor, hospitalId: id },
    { ...coreDoctor, today: '2027-01-05' },
    { ...coreDoctor, timeZone: 'bad' },
    { ...coreDoctor, statusCounts: { ...coreCounts, PENDING: 2 } },
    { ...coreDoctor, appointments: [{ ...appointmentData, doctorId: id }] },
    { ...coreDoctor, upcomingDates: [{ date: '2027-02-01', count: 1 }] },
    { ...coreDoctor, upcomingDates: [{ date: slotDay, count: 2 }] },
    { ...coreDoctor, registrationsToday: 0 },
    { ...coreDoctor, labStatusCounts: undefined },
    { ...coreDoctor, labStatusCounts: { ...coreDoctor.labStatusCounts, PENDING_APPROVAL: -1 } },
    { ...coreDoctor, labStatusCounts: { ...coreDoctor.labStatusCounts, APPROVED: '2' } },
    { ...coreDoctor, labStatusCounts: { ...coreDoctor.labStatusCounts, foreign: 0 } },
    {
      ...coreDoctor,
      recentPrescriptions: [
        {
          hospitalId,
          id: challengeId,
          doctorId: id,
          patientId,
          medicalRecordId: id,
          patientName: 'Fictional patient',
          patientNumber: 'DEMO-1',
          issuedAt: coreBase.asOf,
        },
      ],
    },
  ]) {
    core = invalid;
    await assert.rejects(
      client.dashboard(true),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  const p = profile();
  const { client: patient } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(p)
        : good(coreSummary('PATIENT', coreDoctor)),
  );
  await assert.rejects(
    patient.dashboard(true),
    (e) => e.code === 'INVALID_RESPONSE',
  );
});
test('dashboard calendar uses actual month lengths and Monday-first dates, and late reads are discarded', async () => {
  const { dashboardMonth } =
    await import('../lib/scheduling-dashboard-wire.ts');
  assert.equal(dashboardMonth('2028-02-29').dates.length, 29);
  assert.equal(dashboardMonth('2027-02-01').first, 0);
  assert.equal(dashboardMonth('2027-02-01').dates.length, 28);
  assert.equal(dashboardMonth('2027-02-29').dates.length, 0);
  const user = profile('RECEPTIONIST');
  let enter, release;
  const started = new Promise((r) => {
      enter = r;
    }),
    pending = new Promise((r) => {
      release = r;
    });
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(user)
        : (enter(), pending),
  );
  const request = client.dashboard(true);
  await started;
  client.invalidate();
  release(good(coreSummary('RECEPTIONIST', coreReception)));
  await assert.rejects(request, (e) => e.code === 'INVALID_RESPONSE');
});

const careBase = {
  hospitalId,
  hospitalName: coreBase.hospitalName,
  timeZone: coreBase.timeZone,
  today: coreBase.today,
  asOf: coreBase.asOf,
};
const carePatient = {
  id: patientId,
  hospitalId,
  patientName: emrRecord.patientName,
  patientNumber: emrRecord.patientNumber,
  bed: {
    wardId: demoWard.id,
    wardName: demoWard.name,
    roomName: demoRoom.name,
    bedName: demoBed.name,
  },
};
const careWard = {
  id: demoWard.id,
  hospitalId,
  name: demoWard.name,
  activeBeds: 2,
  occupiedBeds: 1,
};
const careEvent = {
  id: challengeId,
  hospitalId,
  patientId,
  patientName: carePatient.patientName,
  patientNumber: carePatient.patientNumber,
  medicalRecordId: emrRecord.id,
  at: givenEntry.createdAt,
};
const nurseCore = {
  ...careBase,
  role: 'NURSE',
  assignedPatients: 1,
  assignedWards: 1,
  activeBeds: 2,
  occupiedBeds: 1,
  patients: [carePatient],
  wards: [careWard],
  recentVitals: [
    { ...careEvent, measurements: { systolic: 118, diastolic: 76, pulse: 76 } },
  ],
  recentCareNotes: [careEvent],
};
const careRecord = {
  id: emrRecord.id,
  hospitalId,
  patientId,
  doctorId: scheduleDoctorId,
  doctorName: emrRecord.doctorName,
  appointmentId: emrRecord.appointmentId,
  createdAt: emrRecord.createdAt,
  releasedAt: releasedRecord.releasedAt,
};
const careRx = {
  id: scheduleDepartmentId,
  hospitalId,
  patientId,
  doctorId: scheduleDoctorId,
  doctorName: emrRecord.doctorName,
  medicalRecordId: careRecord.id,
  issuedAt: careRecord.createdAt,
  releasedAt: careRecord.releasedAt,
  pdfAvailable: true,
};
const patientCore = {
  ...careBase,
  role: 'PATIENT',
  patientId,
  upcomingAppointments: 1,
  releasedRecords: 1,
  releasedPrescriptions: 1,
  approvedLabReports: 2,
  issuedInvoices: 3,
  outstandingBalance: '1250.50',
  appointments: [appointmentData],
  recentRecords: [careRecord],
  recentPrescriptions: [careRx],
};
test('nursing dashboard validates current scoped patient and ward counts, recorded measurements, chronological care summaries and strips extra fields', async () => {
  const user = profile('NURSE');
  let core = {
    ...nurseCore,
    recentCareNotes: [{ ...careEvent, noteCiphertext: 'discard' }],
    patients: [{ ...carePatient, email: 'discard' }],
  };
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('NURSE'))
      : path === '/auth/me'
        ? good(user)
        : good(coreSummary('NURSE', core)),
  );
  assert.deepEqual(
    (await client.dashboard(true)).summary,
    coreSummary('NURSE', nurseCore),
  );
  assert.equal(new URL(calls.at(-1).url).searchParams.get('core'), 'true');
  for (const bad of [
    null,
    { ...nurseCore, hospitalId: id },
    { ...nurseCore, assignedPatients: 2 },
    { ...nurseCore, occupiedBeds: 3 },
    { ...nurseCore, activeBeds: 3 },
    { ...nurseCore, wards: [{ ...careWard, hospitalId: id }] },
    {
      ...nurseCore,
      patients: [{ ...carePatient, bed: { ...carePatient.bed, wardId: id } }],
    },
    { ...nurseCore, recentCareNotes: [{ ...careEvent, patientId: id }] },
    {
      ...nurseCore,
      recentCareNotes: [{ ...careEvent, at: '2027-02-01T00:00:00.000Z' }],
    },
    {
      ...nurseCore,
      recentVitals: [{ ...careEvent, measurements: { pulse: 401 } }],
    },
    {
      ...nurseCore,
      recentVitals: [
        { ...careEvent, measurements: { heightCm: 162, weightKg: 60, bmi: 1 } },
      ],
    },
    { ...nurseCore, recentPrescriptions: [] },
    { ...nurseCore, outstandingBalance: '0.00' },
  ]) {
    core = bad;
    await assert.rejects(
      client.dashboard(true),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  core = {
    ...nurseCore,
    assignedPatients: 0,
    assignedWards: 0,
    activeBeds: 0,
    occupiedBeds: 0,
    patients: [],
    wards: [],
    recentVitals: [],
    recentCareNotes: [],
  };
  assert.deepEqual(
    (await client.dashboard(true)).summary,
    coreSummary('NURSE', core),
  );
});
test('patient dashboard validates exact own-account appointments and released encounter and prescription identities without retaining private fields', async () => {
  const user = profile();
  let core = {
    ...patientCore,
    recentRecords: [{ ...careRecord, note: 'discard' }],
    recentPrescriptions: [{ ...careRx, snapshotCiphertext: 'discard' }],
  };
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(user)
        : good(coreSummary('PATIENT', core)),
  );
  assert.deepEqual(
    (await client.dashboard(true)).summary,
    coreSummary('PATIENT', patientCore),
  );
  for (const bad of [
    null,
    { ...patientCore, patientId: id },
    { ...patientCore, hospitalId: id },
    { ...patientCore, upcomingAppointments: 2 },
    { ...patientCore, approvedLabReports: -1 },
    { ...patientCore, approvedLabReports: undefined },
    { ...patientCore, issuedInvoices: 0 },
    ...['-1.00','1.2','01.00','0.00\n',10,null,undefined].map(outstandingBalance => ({ ...patientCore, outstandingBalance })),
    { ...patientCore, appointments: [{ ...appointmentData, patientId: id }] },
    {
      ...patientCore,
      appointments: [{ ...appointmentData, status: 'COMPLETED' }],
    },
    { ...patientCore, recentRecords: [{ ...careRecord, releasedAt: null }] },
    { ...patientCore, recentRecords: [{ ...careRecord, patientId: id }] },
    {
      ...patientCore,
      recentPrescriptions: [{ ...careRx, medicalRecordId: id }],
    },
    { ...patientCore, recentPrescriptions: [{ ...careRx, doctorId: id }] },
    {
      ...patientCore,
      recentPrescriptions: [
        { ...careRx, issuedAt: '2027-02-01T00:00:00.000Z' },
      ],
    },
    {
      ...patientCore,
      recentPrescriptions: [
        { ...careRx, releasedAt: '2027-02-01T00:00:00.000Z' },
      ],
    },
    { ...patientCore, recentPrescriptions: [{ ...careRx, pdfAvailable: 1 }] },
    { ...patientCore, wards: [] },
  ]) {
    core = bad;
    await assert.rejects(
      client.dashboard(true),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
});
test('care dashboards preserve opt-in behavior and reject a late snapshot after session invalidation', async () => {
  const user = profile('NURSE');
  let enter, release;
  const started = new Promise((r) => {
      enter = r;
    }),
    pending = new Promise((r) => {
      release = r;
    });
  const { client, calls } = harness((path, _body, _headers, url) =>
    path === '/auth/refresh'
      ? good(grant('NURSE'))
      : path === '/auth/me'
        ? good(user)
        : new URL(url).searchParams.get('core') === 'true'
          ? (enter(), pending)
          : good(coreSummary('NURSE')),
  );
  // Check the existing no-opt-in endpoint independently of the pending request fixture.
  const shell = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('NURSE'))
      : path === '/auth/me'
        ? good(user)
        : good(coreSummary('NURSE')),
  );
  assert.deepEqual(
    (await shell.client.dashboard()).summary,
    coreSummary('NURSE'),
  );
  assert.equal(new URL(shell.calls.at(-1).url).search, '');
  // The harness passes the original URL, preserving the query.
  const request = client.dashboard(true);
  await Promise.race([
    started,
    request.then(
      () => assert.fail('Missing opt-in request'),
      () => assert.fail('Request did not reach fixture'),
    ),
  ]);
  client.invalidate();
  release(good(coreSummary('NURSE', nurseCore)));
  await assert.rejects(request, (e) => e.code === 'INVALID_RESPONSE');
  assert.equal(new URL(calls.at(-1).url).searchParams.get('core'), 'true');
});

const invoiceId = '12345678-1234-4123-8123-123456789abc',
  roomChargeId = '23456789-2345-4234-8234-23456789abcd',
  consultLineId = '34567890-3456-4345-8345-34567890abcd',
  roomLineId = '45678901-4567-4456-8456-45678901abcd';
const invoiceVisit = {
  id: appointmentData.id,
  hospitalId,
  patientId,
  patientName: appointmentData.patientName,
  patientNumber: appointmentData.patientNumber,
  doctorName: appointmentData.doctorName,
  startsAt: appointmentData.startsAt,
  status: 'COMPLETED',
  consultationFee: '500.00',
};
const invoiceSummary = {
  id: invoiceId,
  hospitalId,
  patientId,
  patientName: invoiceVisit.patientName,
  patientNumber: invoiceVisit.patientNumber,
  appointmentId: invoiceVisit.id,
  invoiceNumber: 'INV-' + invoiceId,
  status: 'DRAFT',
  currency: 'INR',
  createdAt: '2026-12-12T05:00:00.000Z',
  total: '500.00',
  outstanding: '0.00',
};
const invoiceConsult = {
  id: consultLineId,
  source: 'CONSULTATION',
  sourceId: invoiceVisit.id,
  description: 'Consultation fee',
  quantity: 1,
  unitPrice: '500.00',
  amount: '500.00',
};
const invoiceDraft = { ...invoiceSummary, items: [invoiceConsult] };
const invoiceRoom = {
  id: roomChargeId,
  hospitalId,
  invoiceId,
  appointmentId: invoiceVisit.id,
  admittedAt: '2026-12-10T05:00:00.000Z',
  dischargedAt: '2026-12-11T05:00:00.001Z',
  quantity: 2,
  unitPrice: '450.50',
  amount: '901.00',
};
const invoiceRoomLine = {
  id: roomLineId,
  source: 'ROOM',
  sourceId: roomChargeId,
  description: 'Room charge',
  quantity: 2,
  unitPrice: '450.50',
  amount: '901.00',
};
const invoiceCharged = {
  ...invoiceDraft,
  total: '1401.00',
  items: [invoiceConsult, invoiceRoomLine],
};
test('invoice directory and detail validate tenant, role, issued-only patient access and exact line arithmetic', async () => {
  const user = profile('ACCOUNTANT');
  let reply = emrPage([{ ...invoiceSummary, secret: 'discard' }]);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('ACCOUNTANT'))
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.invoices(user, 1, 'DEMO_%', 'DRAFT'),
    emrPage([invoiceSummary]),
  );
  const q = new URL(calls.at(-1).url).searchParams;
  assert.equal(q.get('status'), 'DRAFT');
  assert.equal(q.get('search'), 'DEMO_%');
  for (const bad of [
    { ...invoiceSummary, hospitalId: id },
    { ...invoiceSummary, total: '500' },
    { ...invoiceSummary, outstanding: '1.00' },
    { ...invoiceSummary, status: 'ISSUED' },
    { ...invoiceSummary, appointmentId: null },
  ]) {
    reply = emrPage([bad]);
    await assert.rejects(
      client.invoices(user, 1, '', 'DRAFT'),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  reply = emrPage([invoiceSummary, invoiceSummary]);
  await assert.rejects(
    client.invoices(user, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = good({
    ...invoiceCharged,
    secret: 'discard',
    items: [{ ...invoiceConsult, hidden: 'discard' }, invoiceRoomLine],
  });
  assert.deepEqual(await client.invoice(user, invoiceSummary), invoiceCharged);
  for (const bad of [
    { ...invoiceCharged, id },
    { ...invoiceCharged, total: '1400.99' },
    {
      ...invoiceCharged,
      items: [invoiceConsult, { ...invoiceRoomLine, amount: '900.99' }],
    },
    {
      ...invoiceCharged,
      total: '1000.00',
      items: [invoiceConsult, { ...invoiceConsult, id: roomLineId }],
    },
    { ...invoiceDraft, items: [{ ...invoiceConsult, sourceId: id }] },
  ]) {
    reply = good(bad);
    await assert.rejects(
      client.invoice(user, invoiceSummary),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  const own = profile(),
    issued = { ...invoiceSummary, status: 'ISSUED', outstanding: '500.00' };
  const patient = harness((path) =>
    path === '/auth/refresh'
      ? good(grant())
      : path === '/auth/me'
        ? good(own)
        : reply,
  ).client;
  reply = emrPage([invoiceSummary]);
  await assert.rejects(
    patient.invoices(own, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = emrPage([{ ...issued, patientId: id }]);
  await assert.rejects(
    patient.invoices(own, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  reply = emrPage([issued]);
  assert.deepEqual(await patient.invoices(own, 1), reply);
  reply = good({ ...issued, items: [invoiceConsult] });
  assert.deepEqual(await patient.invoice(own, issued), reply.data);
  const admin = profile('HOSPITAL_ADMIN'),
    masked = {
      ...invoiceSummary,
      patientId: null,
      patientName: null,
      patientNumber: null,
      appointmentId: null,
      invoiceNumber: null,
    };
  const ha = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('HOSPITAL_ADMIN'))
      : path === '/auth/me'
        ? good(admin)
        : reply,
  ).client;
  reply = emrPage([masked]);
  assert.deepEqual(await ha.invoices(admin, 1), reply);
  reply = good({ ...masked, items: [invoiceConsult] });
  await assert.rejects(
    ha.invoice(admin, masked),
    (e) => e.code === 'INVALID_RESPONSE',
  );
});
test('billing-only selection views reject unrelated roles, mixed invoice identity, open stays and forged money', async () => {
  const user = profile('ACCOUNTANT');
  let reply = emrPage([{ ...invoiceVisit, clinicalNote: 'discard' }]);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('ACCOUNTANT'))
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.billingVisits(user, 1, 'DEMO_%'),
    emrPage([invoiceVisit]),
  );
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('view'),
    'eligible-visits',
  );
  for (const bad of [
    { ...invoiceVisit, hospitalId: id },
    { ...invoiceVisit, status: 'PENDING' },
    { ...invoiceVisit, consultationFee: 500 },
  ]) {
    reply = emrPage([bad]);
    await assert.rejects(
      client.billingVisits(user, 1),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  reply = emrPage([{ ...invoiceRoom, patientName: 'discard' }]);
  assert.deepEqual(
    await client.billingRooms(user, invoiceDraft, 1),
    emrPage([invoiceRoom]),
  );
  assert.equal(
    new URL(calls.at(-1).url).searchParams.get('invoiceId'),
    invoiceId,
  );
  for (const bad of [
    { ...invoiceRoom, invoiceId: id },
    { ...invoiceRoom, appointmentId: id },
    { ...invoiceRoom, hospitalId: id },
    { ...invoiceRoom, dischargedAt: null },
    { ...invoiceRoom, quantity: 1 },
    { ...invoiceRoom, amount: '901.01' },
  ]) {
    reply = emrPage([bad]);
    await assert.rejects(
      client.billingRooms(user, invoiceDraft, 1),
      (e) => e.code === 'INVALID_RESPONSE',
    );
  }
  reply = emrPage([invoiceRoom]);
  await assert.rejects(
    client.billingRooms(user, invoiceCharged, 1),
    (e) => e.code === 'INVALID_RESPONSE',
  );
  for (const role of [
    'PATIENT',
    'HOSPITAL_ADMIN',
    'DOCTOR',
    'NURSE',
    'SUPER_ADMIN',
    'PHARMACIST',
    'LAB_TECHNICIAN',
  ]) {
    const a = profile(role);
    const denied = harness(() =>
      assert.fail('Forbidden request reached network'),
    );
    await assert.rejects(
      denied.client.billingVisits(a, 1),
      (e) => e.status === 403,
    );
    await assert.rejects(
      denied.client.billingRooms(a, invoiceDraft, 1),
      (e) => e.status === 403,
    );
    assert.equal(denied.calls.length, 0);
  }
});
test('invoice creation and charge confirmation send only server-priced source identifiers and never replay conflicts or uncertain writes', async () => {
  const user = profile('RECEPTIONIST');
  let reply = good(invoiceDraft);
  const { client, calls } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('RECEPTIONIST'))
      : path === '/auth/me'
        ? good(user)
        : reply,
  );
  assert.deepEqual(
    await client.createInvoice(user, { ...invoiceVisit, total: '0.01' }),
    invoiceDraft,
  );
  assert.deepEqual(calls.at(-1).body, { appointmentId: invoiceVisit.id });
  assert.equal(calls.at(-1).path, '/invoices');
  reply = good(invoiceCharged);
  assert.deepEqual(
    await client.addInvoiceRoom(user, invoiceDraft, {
      ...invoiceRoom,
      patientId: id,
    }),
    invoiceCharged,
  );
  assert.deepEqual(calls.at(-1).body, {
    source: 'ROOM',
    sourceId: roomChargeId,
    quantity: 2,
  });
  assert.equal(calls.at(-1).path, `/invoices/${invoiceId}/items`);
  for (const problem of [
    failure(409, 'INVOICE_STATE'),
    new Error('offline'),
    good({ ...invoiceCharged, total: '1401.01' }),
  ]) {
    reply = problem;
    const before = calls.filter(
      (c) => c.path === `/invoices/${invoiceId}/items`,
    ).length;
    await assert.rejects(
      client.addInvoiceRoom(user, invoiceDraft, invoiceRoom),
    );
    assert.equal(
      calls.filter((c) => c.path === `/invoices/${invoiceId}/items`).length,
      before + 1,
    );
  }
  const before = calls.length;
  await assert.rejects(
    client.addInvoiceRoom(user, invoiceDraft, { ...invoiceRoom, quantity: 1 }),
    (e) => e.status === 400,
  );
  assert.equal(calls.length, before);
});
test('late invoice responses are discarded after session invalidation and exact money display preserves paise', async () => {
  const { billingMoney } = await import('../lib/invoice-wire.ts');
  assert.equal(billingMoney('123456789012.09'), '₹1,23,45,67,89,012.09');
  const user = profile('ACCOUNTANT');
  let enter, release;
  const started = new Promise((r) => {
      enter = r;
    }),
    pending = new Promise((r) => {
      release = r;
    });
  const { client } = harness((path) =>
    path === '/auth/refresh'
      ? good(grant('ACCOUNTANT'))
      : path === '/auth/me'
        ? good(user)
        : (enter(), pending),
  );
  const request = client.invoices(user, 1);
  await started;
  client.invalidate();
  release(emrPage([invoiceSummary]));
  await assert.rejects(request, (e) => e.code === 'SESSION_CHANGED');
});

test('protected resource reads do not exhaust the stricter authentication bucket or cache resource responses', async () => {
  let reads = 0;
  let denied = false;
  const { client, calls } = harness((path, body, headers) => {
    if (path === '/auth/refresh') return good(grant('HOSPITAL_ADMIN'));
    if (path === '/auth/me') return good(profile('HOSPITAL_ADMIN'));
    assert.equal(
      headers.get('authorization'),
      'Bearer header.payload.signature',
    );
    if (denied) return failure(401, 'UNAUTHORIZED');
    reads++;
    return good({ ...liveHospital, name: `Fictional Hospital ${reads}` });
  });
  await client.currentUser();
  for (let i = 1; i <= 120; i++) {
    const hospital = await client.hospitalDetail(id, hospitalId);
    assert.equal(hospital.name, `Fictional Hospital ${i}`);
  }
  assert.equal(calls.filter((c) => c.path === '/auth/me').length, 0);
  assert.equal(calls.filter((c) => c.path === '/auth/refresh').length, 1);
  assert.equal(
    calls.filter((c) => c.path === `/hospitals/${hospitalId}`).length,
    120,
  );
  await client.currentUser();
  assert.equal(calls.filter((c) => c.path === '/auth/me').length, 1);
  denied = true;
  const count = calls.length;
  await assert.rejects(
    client.hospitalDetail(id, hospitalId),
    (e) => e.status === 401,
  );
  assert.equal(calls.length, count + 1, 'denied GET must not be replayed');
  assert.equal(calls.at(-1).path, `/hospitals/${hospitalId}`);
});

test('clinical directory reads use the guarded endpoint directly but writes still recheck the current profile and obtain fresh CSRF', async () => {
  const user = profile('RECEPTIONIST');
  const { client, calls } = harness((path) => {
    if (path === '/auth/refresh') return good(grant('RECEPTIONIST'));
    if (path === '/auth/me') return good(user);
    if (path === '/patients') return patientPage([livePatient]);
    return good({ ...livePatient, ...patientBody });
  });
  await client.currentUser();
  await client.patients(user, 1, '');
  await client.patients(user, 1, '');
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/csrf', '/auth/refresh', '/patients', '/patients'],
  );
  await client.updatePatient(user, livePatient.id, { name: patientBody.name });
  assert.deepEqual(
    calls.slice(-3).map((c) => c.path),
    ['/auth/me', '/csrf', `/patients/${livePatient.id}`],
  );
});

test('server Retry-After suppresses auth request storms until expiry without treating a blocked check as authorization', async () => {
  let clock = time,
    denied = false;
  const { client, calls } = harness(
    (path) => {
      if (path === '/auth/refresh') return good(grant());
      assert.equal(path, '/auth/me');
      if (!denied) return good(profile());
      return new Response(
        JSON.stringify(failure(429, 'RATE_LIMITED').payload),
        {
          status: 429,
          headers: { 'Retry-After': '120' },
        },
      );
    },
    { now: () => clock },
  );
  await client.currentUser();
  denied = true;
  await assert.rejects(client.currentUser(), (e) => {
    assert.equal(e.retryAfterSeconds, 120);
    assert.match(authErrorMessage(e), /2 minutes/);
    return e.status === 429;
  });
  const count = calls.length;
  clock += 119000;
  await assert.rejects(
    client.currentUser(),
    (e) => e.status === 429 && e.retryAfterSeconds === 1,
  );
  assert.equal(calls.length, count);
  denied = false;
  clock += 1000;
  assert.deepEqual(await client.currentUser(), profile());
  assert.equal(calls.length, count + 1);
  assert.equal(calls.at(-1).path, '/auth/me');
});

test('inventory catalogue and batch receipts require scoped medicine, explicit confirmation, canonical inputs and fresh CSRF', async () => {
  const user = profile('PHARMACIST');
  const input = { name: ' Fictional medicine ', form: 'TABLET', category: 'Demo', strength: '', reorderLevel: 2 };
  const receipt = { batchNumber: ' DEMO-001 ', manufacturedOn: '2026-01-01', expiresOn: '2027-01-01', quantity: 5, unitCost: '1.2', mrp: '2.5' };
  const { client, calls } = harness((path) => path === '/auth/refresh' ? good(grant('PHARMACIST'))
    : path === '/auth/me' ? good(user) : good({ id: path.endsWith(demoRxMedicine.id) ? demoRxMedicine.id : challengeId, internal: 'discard' }));
  assert.deepEqual(await client.createInventoryMedicine(user, input, true), { id: challengeId });
  assert.equal(calls.at(-1).path, '/medicines');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.deepEqual(calls.at(-1).body, { ...input, name: 'Fictional medicine', strength: null });
  const update = { category: 'New category', reorderLevel: 0 };
  assert.deepEqual(await client.updateInventoryMedicine(user, demoRxMedicine, update, true), { id: demoRxMedicine.id });
  assert.equal(calls.at(-1).path, `/medicines/${demoRxMedicine.id}`);
  assert.equal(calls.at(-1).init.method, 'PATCH');
  assert.deepEqual(calls.at(-1).body, update);
  assert.deepEqual(await client.receiveInventoryBatch(user, demoRxMedicine, receipt, true), { id: challengeId });
  assert.equal(calls.at(-1).path, '/medicine-batches');
  assert.deepEqual(calls.at(-1).body, { ...receipt, medicineId: demoRxMedicine.id, batchNumber: 'DEMO-001', unitCost: '1.20', mrp: '2.50' });
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  assert.ok(calls.at(-1).headers.get('authorization'));
  const before = calls.length;
  for (const action of [
    () => client.createInventoryMedicine(profile(), input, true),
    () => client.createInventoryMedicine({ ...user, permissions: [] }, input, true),
    () => client.createInventoryMedicine(user, input, false),
    () => client.createInventoryMedicine(user, { ...input, hospitalId }, true),
    () => client.createInventoryMedicine(user, { ...input, name: 'Bad\nname' }, true),
    () => client.createInventoryMedicine(user, { ...input, reorderLevel: 2147483648 }, true),
    () => client.updateInventoryMedicine(user, { ...demoRxMedicine, hospitalId: id }, update, true),
    () => client.updateInventoryMedicine(user, demoRxMedicine, { ...update, strength: 'Other' }, true),
    () => client.receiveInventoryBatch(user, { ...demoRxMedicine, hospitalId: id }, receipt, true),
    () => client.receiveInventoryBatch(user, demoRxMedicine, { ...receipt, medicineId: id }, true),
    () => client.receiveInventoryBatch(user, demoRxMedicine, { ...receipt, manufacturedOn: '2026-02-30' }, true),
    () => client.receiveInventoryBatch(user, demoRxMedicine, { ...receipt, quantity: 0 }, true),
    () => client.receiveInventoryBatch(user, demoRxMedicine, { ...receipt, mrp: '1.10' }, true),
    () => client.receiveInventoryBatch(user, demoRxMedicine, { ...receipt, unitCost: '1e2' }, true),
    () => client.receiveInventoryBatch(user, demoRxMedicine, { ...receipt, unitCost: '1.123' }, true),
  ]) await assert.rejects(action(), (e) => e.status === 400 || e.status === 403);
  assert.equal(calls.length, before);
});

test('inventory mutations respect live permission revocation, reject incorrect receipts and never replay uncertain changes', async () => {
  const user = profile('PHARMACIST'), update = { category: 'New', reorderLevel: 5 };
  let active = user, reply = good({ id: demoRxMedicine.id });
  const path = `/medicines/${demoRxMedicine.id}`;
  const { client, calls } = harness((p) => p === '/auth/refresh' ? good({ ...grant('PHARMACIST'), user: active }) : p === '/auth/me' ? good(active) : reply);
  await client.updateInventoryMedicine(user, demoRxMedicine, update, true);
  for (const bad of [good({ id: hospitalId }), good({ id: 'wrong' }), failure(409, 'INVENTORY_STATE'), new Error('uncertain')]) {
    reply = bad;
    const before = calls.filter((c) => c.path === path).length;
    await assert.rejects(client.updateInventoryMedicine(user, demoRxMedicine, update, true));
    assert.equal(calls.filter((c) => c.path === path).length, before + 1);
  }
  assert.match(authErrorMessage(new AuthClientError(409, 'INVENTORY_STATE')), /batch/);
  active = { ...user, permissions: user.permissions.filter((p) => p !== 'PATCH /medicines/:id') };
  const before = calls.filter((c) => c.path === path).length;
  await assert.rejects(client.updateInventoryMedicine(user, demoRxMedicine, update, true), (e) => e.status === 403);
  assert.equal(calls.filter((c) => c.path === path).length, before);
});

test('inventory discards a committed receipt after session invalidation without replaying it', async () => {
  const user = profile('PHARMACIST'), input = { name: 'Fictional', category: 'Demo', form: 'TABLET', strength: null, reorderLevel: 1 };
  let entered, release;
  const started = new Promise((r) => { entered = r; }), pending = new Promise((r) => { release = r; });
  const { client, calls } = harness((p) => p === '/auth/refresh' ? good(grant('PHARMACIST')) : p === '/auth/me' ? good(user) : (entered(), pending));
  const work = client.createInventoryMedicine(user, input, true);
  await started;
  client.invalidate();
  release(good({ id: challengeId }));
  await assert.rejects(work, (e) => e.code === 'SESSION_CHANGED');
  assert.equal(calls.filter((c) => c.path === '/medicines').length, 1);
});

const liveBatch = {
  id: challengeId, hospitalId, medicineId: demoRxMedicine.id, medicineName: 'Fictional tablet',
  form: 'TABLET', strength: null, category: 'Demo', medicineActive: true, batchNumber: 'DEMO-BATCH',
  manufacturedOn: '2026-01-01', expiresOn: '2027-01-01', receivedAt: '2026-12-09T04:45:00+00:00',
  quantity: 8, unitCost: '1.25', mrp: '2.50', quarantined: false, expired: false, expiringSoon: true, eligible: true,
};
const liveMovement = {
  id: patientId, hospitalId, batchId: liveBatch.id, medicineId: liveBatch.medicineId,
  medicineName: liveBatch.medicineName, batchNumber: liveBatch.batchNumber, quantityDelta: -2,
  reason: 'ADJUSTMENT', reference: 'DAMAGED', createdAt: '2026-12-09T04:45:01.23+00:00', actorId: id,
};
const inventoryPage = (rows) => ({ success: true, data: rows, meta: { page: 1, limit: 20, total: rows.length, totalPages: Math.ceil(rows.length / 20) } });

test('live batch and movement lists validate filters, hospital IDs, safe projections, exact money and PostgreSQL timestamps', async () => {
  const user = profile('PHARMACIST');
  let batches = inventoryPage([{ ...liveBatch, internal: 'discard' }]), movements = inventoryPage([liveMovement]);
  const { client, calls } = harness((p) => p === '/auth/refresh' ? good(grant('PHARMACIST')) : p === '/auth/me' ? good(user) : p === '/medicine-batches' ? batches : movements);
  const result = await client.inventoryBatches(user, 1, 'Demo%_', 'EXPIRING', liveBatch.medicineId);
  assert.deepEqual(result.data, [{ ...liveBatch, receivedAt: '2026-12-09T04:45:00.000Z' }]);
  assert.deepEqual(Object.fromEntries(new URL(calls.at(-1).url).searchParams), { page: '1', limit: '20', search: 'Demo%_', status: 'EXPIRING', medicineId: liveBatch.medicineId });
  const safeMovement = { ...liveMovement };
  delete safeMovement.actorId;
  assert.deepEqual((await client.stockMovements(user, 1, liveBatch.id, liveBatch.medicineId)).data, [{ ...safeMovement, createdAt: '2026-12-09T04:45:01.230Z' }]);
  assert.deepEqual(Object.fromEntries(new URL(calls.at(-1).url).searchParams), { page: '1', limit: '20', batchId: liveBatch.id, medicineId: liveBatch.medicineId });
  for (const row of [
    { ...liveBatch, hospitalId: id }, { ...liveBatch, hospitalId: undefined }, { ...liveBatch, medicineId: id },
    { ...liveBatch, quantity: -1 }, { ...liveBatch, quantity: 0 }, { ...liveBatch, quarantined: true },
    { ...liveBatch, expired: true }, { ...liveBatch, expiringSoon: false }, { ...liveBatch, mrp: '0.50' },
    { ...liveBatch, expiresOn: '2027-02-30' }, { ...liveBatch, receivedAt: '2026-12-09T04:45:00' },
  ]) { batches = inventoryPage([row]); await assert.rejects(client.inventoryBatches(user, 1, '', 'EXPIRING', liveBatch.medicineId)); }
  batches = inventoryPage([liveBatch, liveBatch]);
  await assert.rejects(client.inventoryBatches(user, 1, '', ''));
  for (const row of [{ ...liveMovement, hospitalId: id }, { ...liveMovement, batchId: id }, { ...liveMovement, quantityDelta: 0 }, { ...liveMovement, reason: 'RECEIPT' }, { ...liveMovement, quantityDelta: 1, reason: 'DISPENSE' }]) {
    movements = inventoryPage([row]); await assert.rejects(client.stockMovements(user, 1, liveBatch.id));
  }
  const before = calls.length;
  for (const action of [() => client.inventoryBatches(profile(), 1, '', ''), () => client.inventoryBatches(user, 0, '', ''), () => client.inventoryBatches(user, 1, '', 'UNKNOWN'), () => client.stockMovements(user, 1, 'invalid'), () => client.stockMovements({ ...user, permissions: [] }, 1)]) await assert.rejects(action(), (e) => e.status === 400 || e.status === 403);
  assert.equal(calls.length, before);
});

test('batch adjustments and quarantine use confirmed scoped requests, live permissions and bounded changes', async () => {
  const user = profile('PHARMACIST');
  let active = user;
  const { client, calls } = harness((p) => p === '/auth/refresh' ? good({ ...grant('PHARMACIST'), user: active }) : p === '/auth/me' ? good(active) : p.endsWith('/adjust') ? good({ id: liveBatch.id, quantity: 6 }) : good({ id: liveBatch.id, quarantined: true }));
  const change = { quantityDelta: -2, reason: 'DAMAGED' };
  assert.deepEqual(await client.adjustInventoryBatch(user, liveBatch, change, true), { id: liveBatch.id, quantity: 6 });
  assert.deepEqual(calls.at(-1).body, change);
  assert.equal(calls.at(-1).path, `/medicine-batches/${liveBatch.id}/adjust`);
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  assert.deepEqual(await client.quarantineInventoryBatch(user, liveBatch, { reason: 'QUALITY_CONCERN' }, true), { id: liveBatch.id, quarantined: true });
  assert.deepEqual(calls.at(-1).body, { reason: 'QUALITY_CONCERN' });
  const before = calls.length;
  for (const task of [
    () => client.adjustInventoryBatch(user, liveBatch, change, false),
    () => client.adjustInventoryBatch(user, { ...liveBatch, hospitalId: id }, change, true),
    () => client.adjustInventoryBatch(user, liveBatch, { ...change, quantityDelta: -9 }, true),
    () => client.adjustInventoryBatch(user, liveBatch, { ...change, quantityDelta: 1 }, true),
    () => client.adjustInventoryBatch(user, liveBatch, { ...change, quantityDelta: 0 }, true),
    () => client.adjustInventoryBatch(user, liveBatch, { ...change, quantityDelta: 0.5 }, true),
    () => client.adjustInventoryBatch(user, liveBatch, { ...change, hospitalId }, true),
    () => client.adjustInventoryBatch(user, { ...liveBatch, quarantined: true, eligible: false }, { quantityDelta: 1, reason: 'STOCK_COUNT' }, true),
    () => client.adjustInventoryBatch(user, { ...liveBatch, quantity: 2147483647 }, { quantityDelta: 1, reason: 'STOCK_COUNT' }, true),
    () => client.quarantineInventoryBatch(user, liveBatch, { reason: 'EXPIRED' }, true),
    () => client.quarantineInventoryBatch(user, { ...liveBatch, quarantined: true, eligible: false }, { reason: 'QUALITY_CONCERN' }, true),
    () => client.quarantineInventoryBatch(user, liveBatch, { reason: 'QUALITY_CONCERN' }, false),
  ]) await assert.rejects(task(), (e) => e.status === 400 || e.status === 403);
  assert.equal(calls.length, before);
  active = { ...user, permissions: user.permissions.filter((p) => p !== 'POST /medicine-batches/:id/adjust') };
  await assert.rejects(client.adjustInventoryBatch(user, liveBatch, change, true), (e) => e.status === 403);
  assert.equal(calls.filter((c) => c.path.endsWith('/adjust')).length, 1);
});

test('batch writes reject malformed or uncertain receipts without replay and discard late committed responses', async () => {
  const user = profile('PHARMACIST'), change = { quantityDelta: -2, reason: 'DAMAGED' };
  let reply = good({ id: liveBatch.id, quantity: 6 });
  const { client, calls } = harness((p) => p === '/auth/refresh' ? good(grant('PHARMACIST')) : p === '/auth/me' ? good(user) : reply);
  for (const bad of [good({ id: hospitalId, quantity: 6 }), good({ id: liveBatch.id, quantity: -1 }), failure(409, 'INVENTORY_STATE'), new Error('uncertain')]) {
    reply = bad;
    const before = calls.filter((c) => c.path.endsWith('/adjust')).length;
    await assert.rejects(client.adjustInventoryBatch(user, liveBatch, change, true));
    assert.equal(calls.filter((c) => c.path.endsWith('/adjust')).length, before + 1);
  }
  reply = good({ id: liveBatch.id, quarantined: false });
  await assert.rejects(client.quarantineInventoryBatch(user, liveBatch, { reason: 'QUALITY_CONCERN' }, true));
  let entered, release;
  const started = new Promise((r) => { entered = r; }), pending = new Promise((r) => { release = r; });
  const late = harness((p) => p === '/auth/refresh' ? good(grant('PHARMACIST')) : p === '/auth/me' ? good(user) : (entered(), pending));
  const work = late.client.adjustInventoryBatch(user, liveBatch, change, true);
  await started;
  late.client.invalidate();
  release(good({ id: liveBatch.id, quantity: 6 }));
  await assert.rejects(work, (e) => e.code === 'SESSION_CHANGED');
  assert.equal(late.calls.filter((c) => c.path.endsWith('/adjust')).length, 1);
});

test('low-stock filter requests server pagination, validates threshold and tenant and denies other roles', async () => {
  const user = profile('PHARMACIST');
  const low = { ...demoRxMedicine, availableQuantity: 0, reorderLevel: 3 };
  let reply = emrPage([{ ...low, unitCost: 'discard' }]);
  const { client, calls } = harness((path) => path === '/auth/refresh' ? good(grant('PHARMACIST')) : path === '/auth/me' ? good(user) : reply);
  assert.deepEqual((await client.medicines(user, 1, 'Fictional', true)).data, [low]);
  const params = new URL(calls.at(-1).url).searchParams;
  assert.equal(params.get('lowStock'), 'true');
  assert.equal(params.get('page'), '1');
  assert.equal(params.get('search'), 'Fictional');
  for (const bad of [{ ...low, availableQuantity: 3 }, { ...low, hospitalId: id }, { ...low, reorderLevel: 0 }]) {
    reply = emrPage([bad]);
    await assert.rejects(client.medicines(user, 1, '', true), e => e.code === 'INVALID_RESPONSE');
  }
  const n = calls.length;
  await assert.rejects(client.medicines(profile('DOCTOR', { doctorId: scheduleDoctorId }), 1, '', true), e => e.status === 403);
  await assert.rejects(client.medicines(user, 1, '', 'true'), e => e.status === 400);
  assert.equal(calls.length, n);
});

test('pharmacy queue and history reject wrong status, missing or invalid timestamps and foreign scope', async () => {
  const user = profile('PHARMACIST');
  const fulfilledAt = new Date(Date.parse(demoRx.signedAt) + 3600000).toISOString();
  const fulfilled = { ...demoRx, fulfillmentStatus: 'FULFILLED', fulfilledAt };
  let reply = emrPage([demoRx]);
  const { client, calls } = harness((path) => path === '/auth/refresh' ? good(grant('PHARMACIST')) : path === '/auth/me' ? good(user) : reply);
  assert.deepEqual((await client.prescriptions(user, 1, undefined, undefined, 'queue')).data, [demoRx]);
  assert.equal(new URL(calls.at(-1).url).searchParams.get('pharmacyView'), 'queue');
  reply = emrPage([fulfilled]);
  await assert.rejects(client.prescriptions(user, 1, undefined, undefined, 'queue'), e => e.code === 'INVALID_RESPONSE');
  reply = emrPage([{ ...fulfilled, privateField: 'discard' }]);
  assert.deepEqual((await client.prescriptions(user, 1, undefined, undefined, 'history')).data, [fulfilled]);
  assert.equal(new URL(calls.at(-1).url).searchParams.get('pharmacyView'), 'history');
  assert.deepEqual((await client.prescriptions(user, 1)).data, [{ ...demoRx, fulfillmentStatus: 'FULFILLED' }]);
  for (const bad of [{ ...fulfilled, fulfillmentStatus: 'VERIFIED' }, { ...fulfilled, fulfilledAt: undefined }, { ...fulfilled, fulfilledAt: 'bad' }, { ...fulfilled, fulfilledAt: new Date(Date.parse(demoRx.signedAt) - 1).toISOString() }, { ...fulfilled, hospitalId: id }]) {
    reply = emrPage([bad]);
    await assert.rejects(client.prescriptions(user, 1, undefined, undefined, 'history'), e => e.code === 'INVALID_RESPONSE');
  }
  const n = calls.length;
  await assert.rejects(client.prescriptions(profile(), 1, undefined, undefined, 'history'), e => e.status === 403);
  await assert.rejects(client.prescriptions(user, 1, undefined, undefined, 'all'), e => e.status === 400);
  assert.equal(calls.length, n);
});

const demoLabTest = { id: challengeId, hospitalId, name: 'Fictional test', category: 'Demo', charge: '100.00', active: true, referenceRanges: [{ id: patientId, unit: 'demo units', lower: '1.0000', upper: '5.0000', sex: 'female', minAgeYears: 18, maxAgeYears: null }] };
const demoLabOrder = { id: challengeId, hospitalId, medicalRecordId: '55555555-5555-4555-8555-555555555555', patientId, patientName: 'Fictional Patient', patientNumber: 'DEMO-001', doctorId: '66666666-6666-4666-8666-666666666666', doctorName: 'Fictional Doctor', status: 'ORDERED', createdAt: '2026-12-09T04:00:00.000Z', sampleCollectedAt: null, approvedAt: null, testIds: [demoLabTest.id], tests: [{ id: '77777777-7777-4777-8777-777777777777', testId: demoLabTest.id, name: demoLabTest.name, charge: '100.00' }] };
const seniorLab = () => profile('LAB_TECHNICIAN', { permissions: roleGrants('LAB_TECHNICIAN', true) });
const labPage = (rows) => ({ success: true, data: rows, meta: { page: 1, limit: 20, total: rows.length, totalPages: Math.ceil(rows.length / 20) } });
const labTestInput = { name: 'Fictional test', category: 'Demo', charge: '100', referenceRanges: [{ unit: 'demo units', lower: '1', upper: '5', sex: 'female', minAgeYears: 18, maxAgeYears: null }] };

test('lab catalogue reads and senior writes validate scope, exact decimal bounds, disjoint ranges and fresh CSRF', async () => {
  const user = seniorLab();
  let active = user, reply = labPage([{ ...demoLabTest, secret: 'strip' }]);
  const { client, calls } = harness((p, body) => p === '/auth/refresh' ? good({ ...grant('LAB_TECHNICIAN'), user: active }) : p === '/auth/me' ? good(active) : body ? good({ id: demoLabTest.id, secret: 'strip' }) : reply);
  assert.deepEqual((await client.labTests(user, 1, 'Fictional', 'ALL')).data, [demoLabTest]);
  assert.equal(new URL(calls.at(-1).url).searchParams.get('status'), 'ALL');
  assert.deepEqual(await client.saveLabTest(user, null, labTestInput, true), { id: demoLabTest.id });
  assert.deepEqual(calls.at(-1).body, { ...labTestInput, charge: '100.00', referenceRanges: [{ ...labTestInput.referenceRanges[0], lower: '1.0000', upper: '5.0000' }] });
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  const update = { category: 'Updated', charge: '120.00', active: true };
  await client.saveLabTest(user, demoLabTest, update, true);
  assert.equal(calls.at(-1).path, `/lab-tests/${demoLabTest.id}`);
  assert.equal(calls.at(-1).init.method, 'PATCH');
  assert.deepEqual(calls.at(-1).body, update);
  const before = calls.length;
  for (const action of [
    () => client.saveLabTest(profile('LAB_TECHNICIAN'), null, labTestInput, true),
    () => client.saveLabTest(user, null, labTestInput, false),
    () => client.saveLabTest(user, null, { ...labTestInput, hospitalId }, true),
    () => client.saveLabTest(user, null, { ...labTestInput, charge: '1e2' }, true),
    () => client.saveLabTest(user, null, { ...labTestInput, referenceRanges: [...labTestInput.referenceRanges, { ...labTestInput.referenceRanges[0], sex: null }] }, true),
    () => client.saveLabTest(user, { ...demoLabTest, hospitalId: id }, update, true),
    () => client.saveLabTest(user, demoLabTest, { ...update, name: 'Renamed' }, true),
    () => client.labTests(profile(), 1, '', 'ALL'),
    () => client.labTests(profile('DOCTOR', { doctorId: demoLabOrder.doctorId }), 1, '', 'ALL'),
  ]) await assert.rejects(action(), e => e.status === 400 || e.status === 403);
  assert.equal(calls.length, before);
  for (const row of [{ ...demoLabTest, hospitalId: id }, { ...demoLabTest, charge: '1.001' }, { ...demoLabTest, referenceRanges: [{ ...demoLabTest.referenceRanges[0], upper: '0.0000' }] }]) {
    reply = labPage([row]); await assert.rejects(client.labTests(user, 1, '', 'ALL'));
  }
  active = profile('LAB_TECHNICIAN');
  await assert.rejects(client.saveLabTest(user, demoLabTest, update, true), e => e.status === 403);
  assert.equal(calls.filter(c => c.path === `/lab-tests/${demoLabTest.id}`).length, 1);
});

test('lab order pages enforce tenant, role identities, exact chronology and filter scope without retaining results', async () => {
  const user = seniorLab();
  let reply = labPage([{ ...demoLabOrder, result: 'private' }]);
  const { client, calls } = harness(p => p === '/auth/refresh' ? good({ ...grant('LAB_TECHNICIAN'), user }) : reply);
  assert.deepEqual((await client.labOrders(user, 1, 'DEMO-001', 'ORDERED', demoLabOrder.medicalRecordId)).data, [demoLabOrder]);
  const params = new URL(calls.at(-1).url).searchParams;
  assert.equal(params.get('status'), 'ORDERED'); assert.equal(params.get('medicalRecordId'), demoLabOrder.medicalRecordId);
  for (const row of [{ ...demoLabOrder, hospitalId: id }, { ...demoLabOrder, sampleCollectedAt: demoLabOrder.createdAt }, { ...demoLabOrder, status: 'PROCESSING' }, { ...demoLabOrder, testIds: [id] }, { ...demoLabOrder, tests: [...demoLabOrder.tests, ...demoLabOrder.tests] }, { ...demoLabOrder, medicalRecordId: id }]) {
    reply = labPage([row]); await assert.rejects(client.labOrders(user, 1, '', 'ORDERED', demoLabOrder.medicalRecordId));
  }
  const patient = profile(), patientClient = harness(p => p === '/auth/refresh' ? good(grant()) : labPage([demoLabOrder])).client;
  await assert.rejects(patientClient.labOrders(patient, 1, '', 'ORDERED'), e => e.status === 400);
  await assert.rejects(patientClient.labOrders(patient, 1, '', ''));
  const doctor = profile('DOCTOR', { doctorId: id });
  const doctorClient = harness(p => p === '/auth/refresh' ? good({ ...grant('DOCTOR'), user: doctor }) : labPage([demoLabOrder])).client;
  await assert.rejects(doctorClient.labOrders(doctor, 1, '', ''));
});

test('sample collection and processing require confirmed scoped transitions and do not replay uncertain writes', async () => {
  const user = seniorLab(), sampleCollectedAt = '2026-12-09T04:10:00.000Z';
  const collected = { ...demoLabOrder, status: 'SAMPLE_COLLECTED', sampleCollectedAt };
  let active = user, reply = good({ id: demoLabOrder.id, hospitalId, status: 'SAMPLE_COLLECTED', sampleCollectedAt, internal: 'discard' });
  const { client, calls } = harness(p => p === '/auth/refresh' ? good({ ...grant('LAB_TECHNICIAN'), user: active }) : p === '/auth/me' ? good(active) : reply);
  assert.deepEqual(await client.processLabSample(user, demoLabOrder, 'collect', true), { id: demoLabOrder.id, hospitalId, status: 'SAMPLE_COLLECTED', sampleCollectedAt });
  assert.equal(calls.at(-1).path, `/lab-orders/${demoLabOrder.id}/collect`); assert.deepEqual(calls.at(-1).body, { confirmed: true });
  reply = good({ id: demoLabOrder.id, hospitalId, status: 'PROCESSING', sampleCollectedAt });
  await client.processLabSample(user, collected, 'process', true);
  assert.equal(calls.at(-1).path, `/lab-orders/${demoLabOrder.id}/status`); assert.deepEqual(calls.at(-1).body, { status: 'PROCESSING' }); assert.equal(calls.at(-1).init.method, 'PATCH');
  const before = calls.length;
  for (const fn of [() => client.processLabSample(user, collected, 'collect', true), () => client.processLabSample(user, demoLabOrder, 'process', true), () => client.processLabSample(user, demoLabOrder, 'collect', false), () => client.processLabSample(user, { ...demoLabOrder, hospitalId: id }, 'collect', true), () => client.processLabSample(profile('RECEPTIONIST'), collected, 'process', true)]) await assert.rejects(fn(), e => e.status === 400 || e.status === 403);
  assert.equal(calls.length, before);
  for (const bad of [good({ id: demoLabOrder.id, hospitalId, status: 'PROCESSING', sampleCollectedAt: demoLabOrder.createdAt }), failure(409, 'LAB_ORDER_STATE'), new Error('uncertain')]) {
    reply = bad; const count = calls.filter(c => c.path.endsWith('/status')).length;
    await assert.rejects(client.processLabSample(user, collected, 'process', true));
    assert.equal(calls.filter(c => c.path.endsWith('/status')).length, count + 1);
  }
  active = { ...user, permissions: user.permissions.filter(p => p !== 'POST /lab-orders/:id/collect') };
  await assert.rejects(client.processLabSample(user, demoLabOrder, 'collect', true), e => e.status === 403);
  assert.equal(calls.filter(c => c.path.endsWith('/collect')).length, 1);
});

test('late laboratory sample receipts cannot restore an invalidated session', async () => {
  const user = seniorLab(); let enter, release;
  const started = new Promise(r => { enter = r; }), pending = new Promise(r => { release = r; });
  const { client, calls } = harness(p => p === '/auth/refresh' ? good({ ...grant('LAB_TECHNICIAN'), user }) : p === '/auth/me' ? good(user) : (enter(), pending));
  const work = client.processLabSample(user, demoLabOrder, 'collect', true);
  await started; client.invalidate(); release(good({ id: demoLabOrder.id, hospitalId, status: 'SAMPLE_COLLECTED', sampleCollectedAt: '2026-12-09T04:10:00.000Z' }));
  await assert.rejects(work, e => e.code === 'SESSION_CHANGED');
  assert.equal(calls.filter(c => c.path.endsWith('/collect')).length, 1);
});

const labSampleTime = '2026-12-09T04:10:00.000Z';
const labApprovedTime = '2026-12-09T04:20:00.000Z';
const processingLab = { ...demoLabOrder, status: 'PROCESSING', sampleCollectedAt: labSampleTime };
const submittedLab = { ...processingLab, status: 'PENDING_APPROVAL' };
const approvedLab = { ...processingLab, status: 'APPROVED', approvedAt: labApprovedTime };
const rejectedLab = { ...processingLab, status: 'REJECTED' };
const pdfId = '88888888-8888-4888-8888-888888888888';
const fakeLabPdf = new File(['%PDF-1.4\n', 'x'.repeat(120), '\n%%EOF'], 'fictional-report.pdf', { type: 'application/pdf' });
const stagedLabPdf = { id: pdfId, hospitalId, orderId: demoLabOrder.id, fileName: fakeLabPdf.name, mimeType: 'application/pdf', sizeBytes: fakeLabPdf.size, createdAt: '2026-12-09T04:15:00.000Z' };
const labValue = { testId: demoLabTest.id, value: '5.1', unit: 'demo units' };
const evaluatedLabValue = { ...labValue, abnormal: true, referenceRange: { id: patientId, lower: '1.0000', upper: '5.0000' } };
function reportFor(order, result = evaluatedLabValue) {
  const { id, hospitalId, status, medicalRecordId, patientId, patientName, patientNumber, doctorId, doctorName, createdAt, sampleCollectedAt, approvedAt } = order;
  const submitted = ['PENDING_APPROVAL', 'APPROVED', 'REJECTED'].includes(status);
  return { id, hospitalId, hospitalName: 'Fictional Hospital', medicalRecordId, patientId, patientName, patientNumber, doctorId, doctorName, status, createdAt, sampleCollectedAt, approvedAt, revision: submitted ? 1 : 0, tests: order.tests.map(t => ({ testId: t.testId, name: t.name })), results: submitted ? [{ ...result, testName: demoLabTest.name }] : [], rejectionReason: status === 'REJECTED' ? 'Repeat fictional test' : null };
}
function labHarness(user, handler) {
  return harness((path, body, headers, url) => path === '/auth/refresh' ? good({ ...grant(user.role), user }) : path === '/auth/me' ? good(user) : handler(path, body, headers, url));
}

test('laboratory report reads bind the selected hospital, encounter, test and revision, validate exact flags and keep unapproved data staff-only', async () => {
  const user = seniorLab(), detail = reportFor(submittedLab);
  let reply = good({ ...detail, storageKey: 'private' });
  const { client, calls } = labHarness(user, () => reply);
  assert.deepEqual(await client.labReport(user, submittedLab), detail);
  assert.equal(new URL(calls.at(-1).url).searchParams.get('format'), 'detail');
  for (const bad of [{ ...detail, hospitalId: id }, { ...detail, patientId: id }, { ...detail, status: 'APPROVED' }, { ...detail, revision: 0 }, { ...detail, results: [] }, { ...detail, results: [{ ...detail.results[0], abnormal: false }] }, { ...detail, results: [{ ...detail.results[0], testId: id }] }, { ...detail, rejectionReason: 'private' }, { ...detail, results: [{ ...detail.results[0], referenceRange: null }] }]) {
    reply = good(bad); await assert.rejects(client.labReport(user, submittedLab), e => e.code === 'INVALID_RESPONSE');
  }
  reply = good(reportFor(rejectedLab)); assert.equal((await client.labReport(user, rejectedLab)).rejectionReason, 'Repeat fictional test');
  const patient = profile(), doctor = profile('DOCTOR', { doctorId: demoLabOrder.doctorId });
  for (const actor of [patient, doctor]) {
    const approved = reportFor(approvedLab), h = labHarness(actor, () => good(approved));
    assert.deepEqual(await h.client.labReport(actor, approvedLab), approved);
    const count = h.calls.length;
    await assert.rejects(h.client.labReport(actor, submittedLab), e => e.status === 403);
    await assert.rejects(h.client.labReport(actor, { ...approvedLab, hospitalId: id }), e => e.status === 403);
    assert.equal(h.calls.length, count);
  }
});

test('private laboratory PDF staging uses confirmed multipart with exact metadata and rejects old revision files and malformed receipts', async () => {
  const user = seniorLab(), detail = reportFor(processingLab);
  let reply = good([stagedLabPdf]);
  const { client, calls } = labHarness(user, () => reply);
  assert.deepEqual(await client.labUploads(user, processingLab, detail), [stagedLabPdf]);
  assert.equal(new URL(calls.at(-1).url).searchParams.get('format'), 'uploads');
  reply = good({ ...stagedLabPdf, storageKey: 'strip' });
  assert.deepEqual(await client.uploadLabPdf(user, processingLab, detail, fakeLabPdf, true), stagedLabPdf);
  assert.equal(calls.at(-1).path, `/lab-orders/${detail.id}/attachments`);
  assert.deepEqual([...calls.at(-1).body.keys()], ['file']);
  assert.equal(calls.at(-1).body.get('file').name, fakeLabPdf.name);
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  const before = calls.length;
  for (const file of [new File(['bad'], 'bad.pdf', { type: 'application/pdf' }), new File(['%PDF-'], 'bad.png', { type: 'image/png' })]) await assert.rejects(client.uploadLabPdf(user, processingLab, detail, file, true), e => e.status === 400);
  await assert.rejects(client.uploadLabPdf(user, submittedLab, reportFor(submittedLab), fakeLabPdf, true), e => e.status === 403);
  assert.equal(calls.length, before);
  reply = good({ ...stagedLabPdf, orderId: id });
  await assert.rejects(client.uploadLabPdf(user, processingLab, detail, fakeLabPdf, true), e => e.code === 'INVALID_RESPONSE');
  reply = good([stagedLabPdf, stagedLabPdf]); await assert.rejects(client.labUploads(user, processingLab, detail));
  reply = good([stagedLabPdf]); await assert.rejects(client.labUploads(user, rejectedLab, reportFor(rejectedLab, { ...evaluatedLabValue, attachmentId: pdfId })), e => e.code === 'INVALID_RESPONSE');
});

test('result submission requires the exact complete revision and selected staged files, never replays and validates returned flags and values', async () => {
  const user = seniorLab(), detail = reportFor(processingLab);
  const entry = { testId: demoLabTest.id, value: null, unit: null, attachmentId: pdfId };
  const input = { expectedRevision: 0, results: [entry] };
  const receipt = { id: detail.id, hospitalId, status: 'PENDING_APPROVAL', sampleCollectedAt: labSampleTime, revision: 1, results: [{ ...entry, abnormal: null, referenceRange: null }] };
  let reply = good(receipt);
  const { client, calls } = labHarness(user, () => reply);
  assert.deepEqual(await client.submitLabResults(user, processingLab, detail, input, [stagedLabPdf], true), receipt);
  assert.equal(calls.at(-1).init.method, 'PATCH'); assert.equal(calls.at(-1).path, `/lab-orders/${detail.id}/result`); assert.deepEqual(calls.at(-1).body, input);
  const before = calls.length;
  for (const bad of [{ ...input, expectedRevision: 1 }, { ...input, results: [] }, { ...input, results: [{ ...entry, unit: 'invalid' }] }, { ...input, results: [{ ...entry, testId: id }] }, { ...input, hospitalId }]) await assert.rejects(client.submitLabResults(user, processingLab, detail, bad, [stagedLabPdf], true), e => e.status === 400);
  await assert.rejects(client.submitLabResults(user, processingLab, detail, input, [], true));
  await assert.rejects(client.submitLabResults(user, processingLab, detail, input, [{ ...stagedLabPdf, hospitalId: id }], true));
  await assert.rejects(client.submitLabResults(user, rejectedLab, reportFor(rejectedLab, { ...evaluatedLabValue, attachmentId: pdfId }), { ...input, expectedRevision: 1 }, [stagedLabPdf], true));
  assert.equal(calls.length, before);
  for (const bad of [good({ ...receipt, revision: 2 }), good({ ...receipt, results: [{ ...receipt.results[0], abnormal: false }] }), failure(409, 'LAB_ORDER_STATE'), new Error('uncertain')]) {
    reply = bad; const n = calls.filter(c => c.path.endsWith('/result')).length;
    await assert.rejects(client.submitLabResults(user, processingLab, detail, input, [stagedLabPdf], true));
    assert.equal(calls.filter(c => c.path.endsWith('/result')).length, n + 1);
  }
});

test('senior laboratory review requires current grant and exact revision, explicit decision and rejection reason; stale and uncertain replies are not replayed', async () => {
  const user = seniorLab(), detail = reportFor(submittedLab), input = { expectedRevision: 1, approved: true };
  const approved = { id: detail.id, hospitalId, status: 'APPROVED', revision: 1, sampleCollectedAt: labSampleTime, approvedAt: labApprovedTime };
  let active = user, reply = good(approved);
  const { client, calls } = harness(path => path === '/auth/refresh' ? good({ ...grant(user.role), user: active }) : path === '/auth/me' ? good(active) : reply);
  assert.deepEqual(await client.reviewLabResults(user, submittedLab, detail, input, true), approved);
  assert.equal(calls.at(-1).path, `/lab-orders/${detail.id}/review`); assert.deepEqual(calls.at(-1).body, input);
  const before = calls.length;
  for (const bad of [{ ...input, expectedRevision: 2 }, { ...input, approved: false }, { ...input, hospitalId }]) await assert.rejects(client.reviewLabResults(user, submittedLab, detail, bad, true), e => e.status === 400);
  await assert.rejects(client.reviewLabResults(profile('LAB_TECHNICIAN'), submittedLab, detail, input, true), e => e.status === 403);
  assert.equal(calls.length, before);
  reply = good({ ...approved, status: 'REJECTED', approvedAt: null });
  await client.reviewLabResults(user, submittedLab, detail, { ...input, approved: false, reason: 'Repeat fictional test' }, true);
  for (const bad of [good({ ...approved, revision: 2 }), new Error('uncertain')]) {
    reply = bad; const n = calls.filter(c => c.path.endsWith('/review')).length;
    await assert.rejects(client.reviewLabResults(user, submittedLab, detail, input, true));
    assert.equal(calls.filter(c => c.path.endsWith('/review')).length, n + 1);
  }
  active = profile('LAB_TECHNICIAN');
  await assert.rejects(client.reviewLabResults(user, submittedLab, detail, input, true), e => e.status === 403);
});

test('report downloads use exact routes, bounded PDF bytes and revision-bound attachment IDs; late reads are discarded', async () => {
  const user = seniorLab(), detail = reportFor(approvedLab, { ...evaluatedLabValue, attachmentId: pdfId });
  const binary = (mime = 'application/pdf', length = fakeLabPdf.size, content = fakeLabPdf) => new Response(content, { headers: { 'content-type': mime, 'content-length': String(length) } });
  let reply = binary();
  const { client, calls } = labHarness(user, () => reply);
  assert.equal((await client.downloadLabReport(user, approvedLab, detail)).size, fakeLabPdf.size);
  assert.equal(new URL(calls.at(-1).url).search, '');
  reply = binary('application/octet-stream');
  assert.equal((await client.downloadLabAttachment(user, approvedLab, detail, pdfId)).size, fakeLabPdf.size);
  assert.equal(new URL(calls.at(-1).url).searchParams.get('attachmentId'), pdfId);
  reply = binary('application/octet-stream');
  assert.equal((await client.downloadLabAttachment(user, processingLab, reportFor(processingLab), pdfId, stagedLabPdf)).size, fakeLabPdf.size);
  const before = calls.length;
  await assert.rejects(client.downloadLabAttachment(user, approvedLab, detail, id), e => e.status === 403);
  await assert.rejects(client.downloadLabReport(user, submittedLab, reportFor(submittedLab)), e => e.status === 403);
  assert.equal(calls.length, before);
  for (const bad of [binary('text/html'), binary('application/pdf', 99_000_000), binary('application/pdf', fakeLabPdf.size + 1), binary('application/pdf', 100, 'x'.repeat(100))]) { reply = bad; await assert.rejects(client.downloadLabReport(user, approvedLab, detail)); }
  let enter, release; const started = new Promise(r => { enter = r; }), pending = new Promise(r => { release = r; });
  const late = labHarness(user, () => { enter(); return pending; }).client;
  const work = late.downloadLabReport(user, approvedLab, detail); await started; late.invalidate(); release(binary());
  await assert.rejects(work, e => e.code === 'SESSION_CHANGED');
});

test('hybrid replacement results preserve the reviewed revision and late committed submissions cannot restore a changed session', async () => {
  const user = seniorLab(), detail = reportFor(rejectedLab);
  const entry = { ...labValue, attachmentId: pdfId }, input = { expectedRevision: 1, results: [entry] };
  const receipt = { id: detail.id, hospitalId, status: 'PENDING_APPROVAL', sampleCollectedAt: labSampleTime, revision: 2, results: [{ ...evaluatedLabValue, attachmentId: pdfId }] };
  const { client, calls } = labHarness(user, () => good(receipt));
  assert.deepEqual(await client.submitLabResults(user, rejectedLab, detail, input, [stagedLabPdf], true), receipt);
  assert.deepEqual(calls.at(-1).body, input);
  let enter, release;
  const started = new Promise(r => { enter = r; }), pending = new Promise(r => { release = r; });
  const late = labHarness(user, () => { enter(); return pending; });
  const work = late.client.submitLabResults(user, rejectedLab, detail, input, [stagedLabPdf], true);
  await started; late.client.invalidate(); release(good(receipt));
  await assert.rejects(work, e => e.code === 'SESSION_CHANGED');
  assert.equal(late.calls.filter(c => c.path.endsWith('/result')).length, 1);
});

test('doctor creates multi-test orders only for a scoped open encounter, whitelists sorted test IDs and requires confirmation', async () => {
  const doctor = profile('DOCTOR', { doctorId: emrRecord.doctorId });
  const secondTest = { ...demoLabTest, id: patientId, name: 'Second fictional test' };
  const receipt = { id: demoLabOrder.id, hospitalId, status: 'ORDERED', sampleCollectedAt: null };
  const { client, calls } = labHarness(doctor, () => good({ ...receipt, internal: 'discard' }));
  assert.deepEqual(await client.createLabOrder(doctor, emrRecord, [demoLabTest, secondTest], true), receipt);
  assert.equal(calls.at(-1).path, '/lab-orders');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).headers.get('x-csrf-token'), cs);
  assert.deepEqual(calls.at(-1).body, { medicalRecordId: emrRecord.id, testIds: [secondTest.id, demoLabTest.id] });
  const before = calls.length;
  for (const action of [
    () => client.createLabOrder(profile(), emrRecord, [demoLabTest], true),
    () => client.createLabOrder(profile('RECEPTIONIST'), emrRecord, [demoLabTest], true),
    () => client.createLabOrder(doctor, { ...emrRecord, hospitalId: id }, [demoLabTest], true),
    () => client.createLabOrder(doctor, { ...emrRecord, doctorId: id }, [demoLabTest], true),
    () => client.createLabOrder(doctor, { ...emrRecord, status: 'COMPLETED', canAddNotes: false, canAddVitals: false, canAddHistory: false }, [demoLabTest], true),
    () => client.createLabOrder(doctor, { ...emrRecord, canAddNotes: false }, [demoLabTest], true),
    () => client.createLabOrder(doctor, emrRecord, [demoLabTest], false),
    () => client.createLabOrder(doctor, emrRecord, [], true),
    () => client.createLabOrder(doctor, emrRecord, [demoLabTest, demoLabTest], true),
    () => client.createLabOrder(doctor, emrRecord, Array(31).fill(demoLabTest), true),
    () => client.createLabOrder(doctor, emrRecord, [{ ...demoLabTest, active: false }], true),
    () => client.createLabOrder(doctor, emrRecord, [{ ...demoLabTest, hospitalId: id }], true),
  ]) await assert.rejects(action(), e => e.status === 400 || e.status === 403);
  assert.equal(calls.length, before);
});

test('lab order creation denies revoked live grants, rejects malformed receipts and never replays conflicts or uncertain writes', async () => {
  const doctor = profile('DOCTOR', { doctorId: emrRecord.doctorId });
  const receipt = { id: demoLabOrder.id, hospitalId, status: 'ORDERED', sampleCollectedAt: null };
  let active = doctor, reply = good(receipt);
  const { client, calls } = harness(p => p === '/auth/refresh' ? good({ ...grant('DOCTOR'), user: active }) : p === '/auth/me' ? good(active) : reply);
  for (const bad of [good({ ...receipt, hospitalId: id }), good({ ...receipt, id: 'bad' }), good({ ...receipt, status: 'PROCESSING' }), good({ ...receipt, sampleCollectedAt: labSampleTime }), failure(409, 'LAB_ORDER_STATE'), new Error('uncertain')]) {
    reply = bad;
    const before = calls.filter(c => c.path === '/lab-orders').length;
    await assert.rejects(client.createLabOrder(doctor, emrRecord, [demoLabTest], true));
    assert.equal(calls.filter(c => c.path === '/lab-orders').length, before + 1);
  }
  active = { ...doctor, permissions: doctor.permissions.filter(p => p !== 'POST /lab-orders') };
  await assert.rejects(client.createLabOrder(doctor, emrRecord, [demoLabTest], true), e => e.status === 403);
  assert.equal(calls.filter(c => c.path === '/lab-orders').length, 6);
});

test('late lab order creation cannot restore a changed session and the patient report directory is approved-only', async () => {
  const doctor = profile('DOCTOR', { doctorId: emrRecord.doctorId });
  let enter, release;
  const started = new Promise(r => { enter = r; }), pending = new Promise(r => { release = r; });
  const h = labHarness(doctor, () => (enter(), pending));
  const work = h.client.createLabOrder(doctor, emrRecord, [demoLabTest], true);
  await started; h.client.invalidate();
  release(good({ id: demoLabOrder.id, hospitalId, status: 'ORDERED', sampleCollectedAt: null }));
  await assert.rejects(work, e => e.code === 'SESSION_CHANGED');
  assert.equal(h.calls.filter(c => c.path === '/lab-orders').length, 1);
  const patient = profile(); let reply = labPage([approvedLab]);
  const p = labHarness(patient, () => reply);
  assert.deepEqual((await p.client.labOrders(patient, 1, '', 'APPROVED')).data, [approvedLab]);
  assert.equal(new URL(p.calls.at(-1).url).searchParams.get('status'), 'APPROVED');
  for (const bad of [submittedLab, { ...approvedLab, patientId: id }, { ...approvedLab, hospitalId: id }]) {
    reply = labPage([bad]); await assert.rejects(p.client.labOrders(patient, 1, '', 'APPROVED'), e => e.code === 'INVALID_RESPONSE');
  }
});

const issuedBilling = { ...invoiceCharged, status: 'ISSUED', outstanding: invoiceCharged.total };
const partialBilling = { ...issuedBilling, status: 'PARTIALLY_PAID', outstanding: '1000.00' };
const recordedBillingPayment = { id: challengeId, hospitalId, invoiceId, method: 'CASH', status: 'SUCCEEDED', amount: '401.00', createdAt: '2026-12-12T05:10:00.000Z', confirmedAt: '2026-12-12T05:10:00.000Z' };
test('draft removal and finalization send only confirmed source or exact reviewed total and validate frozen lines', async () => {
  const user = profile('ACCOUNTANT'); let reply = good(issuedBilling);
  const { client, calls } = harness(path => path === '/auth/refresh' ? good(grant('ACCOUNTANT')) : path === '/auth/me' ? good(user) : reply);
  assert.deepEqual(await client.finalizeInvoice(user, invoiceCharged, true), issuedBilling);
  assert.equal(calls.at(-1).path, `/invoices/${invoiceId}/finalize`);
  assert.deepEqual(calls.at(-1).body, { confirmed: true, expectedTotal: '1401.00' });
  reply = good(invoiceDraft);
  assert.deepEqual(await client.removeInvoiceRoom(user, invoiceCharged, roomLineId, true), invoiceDraft);
  assert.equal(calls.at(-1).init.method, 'DELETE');
  assert.equal(calls.at(-1).path, `/invoices/${invoiceId}/items/${roomLineId}`);
  assert.deepEqual(calls.at(-1).body, {});
  const count = calls.length;
  await assert.rejects(client.removeInvoiceRoom(user, invoiceCharged, consultLineId, true), e => e.status === 400);
  await assert.rejects(client.finalizeInvoice(user, invoiceCharged, false), e => e.status === 400);
  await assert.rejects(client.finalizeInvoice(user, issuedBilling, true), e => e.status === 400);
  assert.equal(calls.length, count);
  for (const value of [ { ...issuedBilling, patientId: id }, { ...issuedBilling, items: [invoiceConsult, { ...invoiceRoomLine, description: 'Changed' }] }, { ...issuedBilling, outstanding: '1.00' } ]) {
    reply = good(value); await assert.rejects(client.finalizeInvoice(user, invoiceCharged, true), e => e.code === 'INVALID_RESPONSE');
  }
  reply = good(invoiceCharged); await assert.rejects(client.removeInvoiceRoom(user, invoiceCharged, roomLineId, true), e => e.code === 'INVALID_RESPONSE');
});
test('cash recording uses exact paise, selected invoice, explicit confirmation and the supplied request UUID', async () => {
  const user = profile('RECEPTIONIST'); let reply = good({ ...recordedBillingPayment, idempotencyKey: 'private', recordedById: id });
  const { client, calls } = harness(path => path === '/auth/refresh' ? good(grant('RECEPTIONIST')) : path === '/auth/me' ? good(user) : reply);
  assert.deepEqual(await client.recordCashPayment(user, issuedBilling, '401.00', challengeId, true), recordedBillingPayment);
  assert.equal(calls.at(-1).path, `/invoices/${invoiceId}/cash-payments`);
  assert.deepEqual(calls.at(-1).body, { amount:'401.00', idempotencyKey: challengeId });
  const count = calls.length;
  for (const amount of ['0.00', '1401.01', '01.00', '1', '1e2', '1.001', '401.00\n']) await assert.rejects(client.recordCashPayment(user, issuedBilling, amount, challengeId, true), e => e.status === 400);
  await assert.rejects(client.recordCashPayment(user, issuedBilling, '401.00', 'bad', true), e => e.status === 400);
  await assert.rejects(client.recordCashPayment(user, issuedBilling, '401.00', challengeId, false), e => e.status === 400);
  await assert.rejects(client.recordCashPayment(user, invoiceCharged, '401.00', challengeId, true), e => e.status === 400);
  assert.equal(calls.length, count);
  for (const bad of [ { ...recordedBillingPayment, amount: '1.00' }, { ...recordedBillingPayment, invoiceId: id }, { ...recordedBillingPayment, method:'STRIPE' }, { ...recordedBillingPayment, status:'PENDING', confirmedAt:null } ]) {
    reply = good(bad); await assert.rejects(client.recordCashPayment(user, issuedBilling, '401.00', challengeId, true), e => e.code === 'INVALID_RESPONSE');
  }
});
test('payment history is invoice-scoped, patient-owned, paginated and rejects malformed confirmations', async () => {
  const user = profile('PATIENT');
  const failed = { ...recordedBillingPayment, id: roomLineId, method:'RAZORPAY', status:'FAILED', confirmedAt:null };
  let reply = emrPage([{ ...recordedBillingPayment, providerReference:'private' }, failed]);
  const { client, calls } = harness(path => path === '/auth/refresh' ? good(grant('PATIENT')) : path === '/auth/me' ? good(user) : reply);
  assert.deepEqual(await client.invoicePayments(user, partialBilling, 1), emrPage([recordedBillingPayment, failed]));
  assert.equal(calls.at(-1).path, `/invoices/${invoiceId}/payments`);
  assert.equal(new URL(calls.at(-1).url).searchParams.get('limit'), '20');
  const count = calls.length;
  await assert.rejects(client.invoicePayments(user, { ...partialBilling, patientId:id }, 1), e => e.status === 403);
  await assert.rejects(client.invoicePayments(user, invoiceDraft, 1), e => e.status === 403);
  await assert.rejects(client.recordCashPayment(user, partialBilling, '1.00', challengeId, true), e => e.status === 403);
  assert.equal(calls.length, count);
  for (const bad of [ { ...recordedBillingPayment, hospitalId:id }, { ...recordedBillingPayment, confirmedAt:null }, { ...recordedBillingPayment, confirmedAt:invoiceSummary.createdAt }, { ...failed, confirmedAt:recordedBillingPayment.confirmedAt }, { ...recordedBillingPayment, amount:'1401.01' } ]) {
    reply = emrPage([bad]); await assert.rejects(client.invoicePayments(user, partialBilling, 1), e => e.code === 'INVALID_RESPONSE');
  }
  reply = emrPage([recordedBillingPayment, recordedBillingPayment]); await assert.rejects(client.invoicePayments(user, partialBilling, 1), e => e.code === 'INVALID_RESPONSE');
});
test('billing mutation revocation, conflict and uncertain delivery never trigger an automatic replay', async () => {
  const user = profile('ACCOUNTANT'); let live = user, reply = good(recordedBillingPayment);
  const { client, calls } = harness(path => path === '/auth/refresh' ? good(grant('ACCOUNTANT')) : path === '/auth/me' ? good(live) : reply);
  await client.recordCashPayment(user, issuedBilling, '401.00', challengeId, true);
  live = { ...user, permissions:user.permissions.filter(p => p !== 'POST /invoices/:id/cash-payments') };
  const path = `/invoices/${invoiceId}/cash-payments`, count = () => calls.filter(c => c.path === path).length;
  let before = count(); await assert.rejects(client.recordCashPayment(user, issuedBilling, '401.00', challengeId, true), e => e.status === 403); assert.equal(count(), before);
  live = user;
  for (const issue of [failure(409, 'INVOICE_STATE'), new Error('offline')]) { reply = issue; before = count(); await assert.rejects(client.recordCashPayment(user, issuedBilling, '401.00', challengeId, true)); assert.equal(count(), before + 1); }
});
test('issued invoice PDF and confirmed receipt downloads use authorized exact routes and bounded PDF bytes', async () => {
  const user = profile('PATIENT');
  const pdf = (mime = 'application/pdf', length = fakeLabPdf.size, bytes = fakeLabPdf) => new Response(bytes, { headers: { 'content-type':mime, 'content-length':String(length) } });
  let reply = pdf();
  const { client, calls } = harness(path => path === '/auth/refresh' ? good(grant('PATIENT')) : path === '/auth/me' ? good(user) : reply);
  assert.equal((await client.downloadInvoicePdf(user, partialBilling)).size, fakeLabPdf.size);
  assert.equal(calls.at(-1).path, `/invoices/${invoiceId}/pdf`);
  reply = pdf(); assert.equal((await client.downloadPaymentReceipt(user, partialBilling, recordedBillingPayment)).type, 'application/pdf');
  assert.equal(calls.at(-1).path, `/payments/${challengeId}/receipt`);
  const before = calls.length;
  await assert.rejects(client.downloadInvoicePdf(user, invoiceDraft), e => e.status === 403);
  await assert.rejects(client.downloadPaymentReceipt(user, partialBilling, { ...recordedBillingPayment, status:'FAILED', confirmedAt:null }), e => e.status === 403);
  await assert.rejects(client.downloadPaymentReceipt(user, partialBilling, { ...recordedBillingPayment, invoiceId:id }), e => e.status === 403);
  assert.equal(calls.length, before);
  for (const bad of [pdf('text/html'), pdf('application/pdf', 9_000_000), pdf('application/pdf', fakeLabPdf.size+1), pdf('application/pdf', 120, 'x'.repeat(120))]) { reply = bad; await assert.rejects(client.downloadInvoicePdf(user, partialBilling), e => e.code === 'INVALID_RESPONSE'); }
});
test('late cash receipt is discarded when a session is invalidated, without repeating the mutation', async () => {
  const user = profile('ACCOUNTANT'); let enter, release;
  const started = new Promise(r => { enter = r; }), pending = new Promise(r => { release = r; });
  const { client, calls } = harness(path => path === '/auth/refresh' ? good(grant('ACCOUNTANT')) : path === '/auth/me' ? good(user) : (enter(), pending));
  const work = client.recordCashPayment(user, issuedBilling, '401.00', challengeId, true); await started; client.invalidate(); release(good(recordedBillingPayment));
  await assert.rejects(work, e => e.code === 'SESSION_CHANGED');
  assert.equal(calls.filter(c => c.path.endsWith('/cash-payments')).length, 1);
});

const claimId = '76543210-7654-4765-8765-76543210abcd';
const claimDocumentId = '65432109-6543-4654-8654-65432109abcd';
const draftClaim = {
  id: claimId, hospitalId, invoiceId, invoiceNumber: issuedBilling.invoiceNumber,
  patientId, patientName: issuedBilling.patientName, patientNumber: issuedBilling.patientNumber,
  provider: 'Fictional Insurance', policyNumber: 'FICTIONAL-001', requestedAmount: '800.00',
  status: 'DRAFT', attachmentIds: [], outstanding: issuedBilling.outstanding,
  createdAt: '2026-12-12T05:15:00.000Z', updatedAt: '2026-12-12T05:15:00.000Z',
};
const claimInput = { provider: draftClaim.provider, policyNumber: draftClaim.policyNumber, requestedAmount: draftClaim.requestedAmount };
const claimDoc = { id: claimDocumentId, claimId, hospitalId, fileName: fakeLabPdf.name, mimeType: fakeLabPdf.type, sizeBytes: fakeLabPdf.size, createdAt: '2026-12-12T05:16:00.000Z' };
const claimWithFile = { ...draftClaim, attachmentIds: [claimDoc.id], updatedAt: claimDoc.createdAt };
const submittedClaim = { ...claimWithFile, status:'SUBMITTED', updatedAt:'2026-12-12T05:17:00.000Z', tpaReference:'TPA-FICTIONAL' };
const approvedClaim = { ...submittedClaim, status:'APPROVED', approvedAmount:'700.00', updatedAt:'2026-12-12T05:18:00.000Z' };
const reconciliationPayment = { ...recordedBillingPayment, invoiceNumber: issuedBilling.invoiceNumber, patientId, patientName: issuedBilling.patientName, patientNumber: issuedBilling.patientNumber, outstanding: partialBilling.outstanding, reconciledAt: null };
const reconciliationRecord = { id: reconciliationPayment.id, hospitalId, invoiceId, amount: reconciliationPayment.amount, reconciledAt:'2026-12-12T05:19:00.000Z' };
function financeHarness(handler, user = profile('ACCOUNTANT')) {
  return harness((path, ...args) => path === '/auth/refresh' ? good({ ...grant(user.role), user }) : path === '/auth/me' ? good(user) : handler(path, ...args));
}
test('claim directory is accountant-only, paginated, tenant-bound and strips internal encryption and attachment metadata', async () => {
  const user = profile('ACCOUNTANT'); let reply = emrPage([{...draftClaim, policyNumberCiphertext:'private', keyVersion:1}]);
  const {client,calls} = financeHarness(() => reply, user);
  assert.deepEqual(await client.insuranceClaims(user,1,'Fictional %',{id:claimId,status:'DRAFT',invoiceId}),emrPage([draftClaim]));
  assert.equal(calls.at(-1).path,'/insurance-claims');
  assert.deepEqual(Object.fromEntries(new URL(calls.at(-1).url).searchParams),{page:'1',limit:'20',search:'Fictional %',id:claimId,status:'DRAFT',invoiceId});
  const before=calls.length;
  for (const role of roles.filter(r=>r!=='ACCOUNTANT')) await assert.rejects(client.insuranceClaims(profile(role),1),e=>e.status===403);
  for (const filter of [{hospitalId},{status:'VOID'},{id:'bad'}]) await assert.rejects(client.insuranceClaims(user,1,'',filter),e=>e.status===400);
  assert.equal(calls.length,before);
  for (const bad of [{...draftClaim,hospitalId:id},{...draftClaim,id:id},{...draftClaim,approvedAmount:'10.00'},{...draftClaim,attachmentIds:[id,id]},{...draftClaim,requestedAmount:'0.00'},{...draftClaim,updatedAt:'2026-12-11T05:00:00.000Z'}]) {
    reply=emrPage([bad]); await assert.rejects(client.insuranceClaims(user,1,'',{id:claimId}),e=>e.code==='INVALID_RESPONSE');
  }
  reply=emrPage([draftClaim,draftClaim]); await assert.rejects(client.insuranceClaims(user,1),e=>e.code==='INVALID_RESPONSE');
});
test('claim creation uses an eligible scoped invoice, exact positive amount, confirmation and whitelisted fields',async()=>{
  const user=profile('ACCOUNTANT');let reply=good(draftClaim);
  const {client,calls}=financeHarness(()=>reply,user);
  assert.deepEqual(await client.createInsuranceClaim(user,issuedBilling,{...claimInput,provider:' '+claimInput.provider+' '},true),draftClaim);
  assert.equal(calls.at(-1).path,'/insurance-claims'); assert.deepEqual(calls.at(-1).body,{invoiceId,...claimInput}); assert.equal(calls.at(-1).headers.get('x-csrf-token'),cs);
  const before=calls.length;
  for (const input of [{...claimInput,requestedAmount:'1401.01'},{...claimInput,requestedAmount:'0.00'},{...claimInput,requestedAmount:'1e2'},{...claimInput,requestedAmount:'1.00\n'},{...claimInput,policyNumber:'\n'},{...claimInput,attachmentIds:[id]},{...claimInput,invoiceId:id}]) await assert.rejects(client.createInsuranceClaim(user,issuedBilling,input,true),e=>e.status===400);
  await assert.rejects(client.createInsuranceClaim(user,invoiceDraft,claimInput,true),e=>e.status===400);
  await assert.rejects(client.createInsuranceClaim(user,issuedBilling,claimInput,false),e=>e.status===400);
  assert.equal(calls.length,before);
  for(const bad of [{...draftClaim,invoiceId:id},{...draftClaim,patientId:id},{...draftClaim,requestedAmount:'100.00'},{...draftClaim,attachmentIds:[id]},submittedClaim]) {reply=good(bad);await assert.rejects(client.createInsuranceClaim(user,issuedBilling,claimInput,true),e=>e.code==='INVALID_RESPONSE');}
});
test('claim submission and terminal decisions preserve identity, policy, requested amount and supporting document links',async()=>{
  const user=profile('ACCOUNTANT');let reply=good(submittedClaim);const {client,calls}=financeHarness(()=>reply,user);
  const submission={status:'SUBMITTED',tpaReference:submittedClaim.tpaReference};
  assert.deepEqual(await client.updateInsuranceClaim(user,claimWithFile,submission,true),submittedClaim);assert.equal(calls.at(-1).path,`/insurance-claims/${claimId}`);assert.equal(calls.at(-1).init.method,'PATCH');assert.deepEqual(calls.at(-1).body,submission);
  reply=good(approvedClaim);const approval={status:'APPROVED',approvedAmount:approvedClaim.approvedAmount};assert.deepEqual(await client.updateInsuranceClaim(user,submittedClaim,approval,true),approvedClaim);
  const before=calls.length;
  for(const decision of [{status:'DRAFT'},{status:'APPROVED',approvedAmount:'800.01'},{status:'APPROVED',approvedAmount:'0.00'},{status:'REJECTED',approvedAmount:'1.00'},{status:'APPROVED',approvedAmount:'1.00',hospitalId}]) await assert.rejects(client.updateInsuranceClaim(user,submittedClaim,decision,true),e=>e.status===400);
  await assert.rejects(client.updateInsuranceClaim(user,approvedClaim,{status:'REJECTED'},true),e=>e.status===400);
  await assert.rejects(client.updateInsuranceClaim(user,draftClaim,approval,true),e=>e.status===400);assert.equal(calls.length,before);
  for(const bad of [{...approvedClaim,policyNumber:'Changed'},{...approvedClaim,approvedAmount:'699.00'},{...approvedClaim,attachmentIds:[]},{...approvedClaim,tpaReference:'Changed'}]) {reply=good(bad);await assert.rejects(client.updateInsuranceClaim(user,submittedClaim,approval,true),e=>e.code==='INVALID_RESPONSE');}
  const rejected={...submittedClaim,status:'REJECTED',updatedAt:approvedClaim.updatedAt};reply=good(rejected);assert.deepEqual(await client.updateInsuranceClaim(user,submittedClaim,{status:'REJECTED'},true),rejected);
});
test('claim document upload and list bind exact claim, tenant, immutable submission and safe metadata',async()=>{
  const user=profile('ACCOUNTANT');let reply=good({...claimDoc,storageKey:'private',sha256:'private'});const {client,calls}=financeHarness(()=>reply,user);
  assert.deepEqual(await client.uploadInsuranceDocument(user,draftClaim,fakeLabPdf,true),claimDoc);
  assert.equal(calls.at(-1).path,`/insurance-claims/${claimId}/attachments`);assert.deepEqual([...calls.at(-1).body.keys()],['file']);assert.equal(calls.at(-1).body.get('file').name,fakeLabPdf.name);
  const before=calls.length;await assert.rejects(client.uploadInsuranceDocument(user,submittedClaim,fakeLabPdf,true),e=>e.status===403);
  await assert.rejects(client.uploadInsuranceDocument(user,draftClaim,fakeLabPdf,false),e=>e.status===400);
  await assert.rejects(client.uploadInsuranceDocument(user,draftClaim,new File(['x'],'x.exe',{type:'application/octet-stream'}),true),e=>e.status===400);assert.equal(calls.length,before);
  for(const bad of [{...claimDoc,claimId:id},{...claimDoc,hospitalId:id},{...claimDoc,fileName:'../x.pdf'},{...claimDoc,sizeBytes:claimDoc.sizeBytes+1}]) {reply=good(bad);await assert.rejects(client.uploadInsuranceDocument(user,draftClaim,fakeLabPdf,true),e=>e.code==='INVALID_RESPONSE');}
  reply=good([{...claimDoc,storageKey:'private'}]);assert.deepEqual(await client.insuranceDocuments(user,approvedClaim),[claimDoc]);assert.equal(calls.at(-1).path,`/insurance-claims/${claimId}/attachments`);
  for(const data of [[],[claimDoc,claimDoc],[{...claimDoc,id:id}],[{...claimDoc,createdAt:'2026-12-13T00:00:00.000Z'}],[{...claimDoc,claimId:id}]]) {reply=good(data);await assert.rejects(client.insuranceDocuments(user,approvedClaim),e=>e.code==='INVALID_RESPONSE');}
});
test('claim document download requires an exact linked file and bounds binary length without public access',async()=>{
  const user=profile('ACCOUNTANT');const fileReply=(type='application/octet-stream',length=claimDoc.sizeBytes,body=fakeLabPdf)=>new Response(body,{headers:{'content-type':type,'content-length':String(length)}});
  let reply=fileReply();const {client,calls}=financeHarness(()=>reply,user);
  const result=await client.downloadInsuranceDocument(user,approvedClaim,claimDoc);assert.equal(result.size,claimDoc.sizeBytes);assert.equal(result.type,'application/octet-stream');assert.equal(calls.at(-1).path,`/insurance-claims/${claimId}/attachments`);assert.equal(new URL(calls.at(-1).url).searchParams.get('attachmentId'),claimDoc.id);
  const before=calls.length;await assert.rejects(client.downloadInsuranceDocument(user,draftClaim,claimDoc),e=>e.status===403);await assert.rejects(client.downloadInsuranceDocument(user,approvedClaim,{...claimDoc,claimId:id}),e=>e.status===403);await assert.rejects(client.downloadInsuranceDocument(profile('PATIENT'),approvedClaim,claimDoc),e=>e.status===403);assert.equal(calls.length,before);
  for(const bad of [fileReply('text/html'),fileReply('application/octet-stream',1),fileReply('application/octet-stream',claimDoc.sizeBytes,'short'),fileReply('application/octet-stream',claimDoc.sizeBytes,'x'.repeat(claimDoc.sizeBytes+1))]){reply=bad;await assert.rejects(client.downloadInsuranceDocument(user,approvedClaim,claimDoc),e=>e.code==='INVALID_RESPONSE');}
});
test('reconciliation directory separates confirmed and failed attempts, applies bounded filters and strips provider internals',async()=>{
  const user=profile('ACCOUNTANT');let reply=emrPage([{...reconciliationPayment,idempotencyKey:'private',providerReference:'private'}]);const {client,calls}=financeHarness(()=>reply,user);
  assert.deepEqual(await client.reconciliationPayments(user,1,' INV ',{from:'2026-12-01',to:'2026-12-12',reconciled:false}),emrPage([reconciliationPayment]));assert.deepEqual(Object.fromEntries(new URL(calls.at(-1).url).searchParams),{page:'1',limit:'20',search:'INV',status:'SUCCEEDED',from:'2026-12-01',to:'2026-12-12',reconciled:'false'});
  const failed={...reconciliationPayment,method:'STRIPE',status:'FAILED',confirmedAt:null};reply=emrPage([failed]);assert.deepEqual(await client.reconciliationPayments(user,1,'',{status:'FAILED'}),emrPage([failed]));
  const before=calls.length;for(const filter of [{status:'FAILED',reconciled:false},{from:'2026-02-30'},{from:'2026-12-12',to:'2026-12-01'},{hospitalId}]) await assert.rejects(client.reconciliationPayments(user,1,'',filter),e=>e.status===400);assert.equal(calls.length,before);
  for(const bad of [failed,{...reconciliationPayment,hospitalId:id},{...reconciliationPayment,confirmedAt:null},{...reconciliationPayment,reconciledAt:reconciliationPayment.createdAt,createdAt:'2026-12-12T05:11:00.000Z'},{...reconciliationPayment,amount:'0.00'},{...reconciliationPayment,reconciledAt:reconciliationRecord.reconciledAt}]) {reply=emrPage([bad]);await assert.rejects(client.reconciliationPayments(user,1,'',{reconciled:false}),e=>e.code==='INVALID_RESPONSE');}
});
test('reconciliation confirmation sends exact amount, rejects unsuccessful and stale receipts, and preserves duplicate review timestamp',async()=>{
  const user=profile('ACCOUNTANT');let reply=good(reconciliationRecord);const {client,calls}=financeHarness(()=>reply,user);
  assert.deepEqual(await client.reconcilePayment(user,reconciliationPayment,true),reconciliationRecord);assert.equal(calls.at(-1).path,`/payments/${reconciliationPayment.id}/reconcile`);assert.deepEqual(calls.at(-1).body,{confirmed:true,expectedAmount:reconciliationPayment.amount});
  const reconciled={...reconciliationPayment,reconciledAt:reconciliationRecord.reconciledAt};assert.deepEqual(await client.reconcilePayment(user,reconciled,true),reconciliationRecord);
  const before=calls.length;await assert.rejects(client.reconcilePayment(user,reconciliationPayment,false),e=>e.status===400);await assert.rejects(client.reconcilePayment(user,{...reconciliationPayment,status:'FAILED',confirmedAt:null},true),e=>e.status===400);await assert.rejects(client.reconcilePayment(profile('RECEPTIONIST'),reconciliationPayment,true),e=>e.status===403);assert.equal(calls.length,before);
  for(const bad of [{...reconciliationRecord,amount:'1.00'},{...reconciliationRecord,invoiceId:id},{...reconciliationRecord,reconciledAt:'2026-12-12T05:00:00.000Z'},{...reconciliationRecord,reconciledAt:'2026-12-12T05:20:00.000Z'}]){reply=good(bad);await assert.rejects(client.reconcilePayment(user,reconciled,true),e=>e.code==='INVALID_RESPONSE');}
});
test('claim writes and reconciliation honor live revocation, do not replay uncertain writes, and discard late session results',async()=>{
  const user=profile('ACCOUNTANT');let live=user,reply=good(draftClaim);const {client,calls}=harness(path=>path==='/auth/refresh'?good(grant('ACCOUNTANT')):path==='/auth/me'?good(live):reply);
  await client.createInsuranceClaim(user,issuedBilling,claimInput,true);
  live={...user,permissions:user.permissions.filter(p=>p!=='POST /insurance-claims')};const count=()=>calls.filter(c=>c.path==='/insurance-claims').length;let before=count();await assert.rejects(client.createInsuranceClaim(user,issuedBilling,claimInput,true),e=>e.status===403);assert.equal(count(),before);
  live=user;for(const error of [failure(409,'INVOICE_STATE'),new Error('offline')]){reply=error;before=count();await assert.rejects(client.createInsuranceClaim(user,issuedBilling,claimInput,true));assert.equal(count(),before+1);}
  let enter,release;const started=new Promise(r=>{enter=r;}),pending=new Promise(r=>{release=r;});const other=financeHarness(()=>{enter();return pending;},user);const work=other.client.reconcilePayment(user,reconciliationPayment,true);await started;other.client.invalidate();release(good(reconciliationRecord));await assert.rejects(work,e=>e.code==='SESSION_CHANGED');assert.equal(other.calls.filter(c=>c.path.endsWith('/reconcile')).length,1);
});

const subscriptionId = 'edcba987-6543-4210-8765-43210fedcba9';
const subscriptionRecord = {
  id: subscriptionId, hospitalId, status: 'ACTIVE', periodStart: '2026-12-01', periodEnd: '2026-12-31', amount: '5000.00', currency: 'INR', effectiveStatus: 'ACTIVE', asOfDate: '2026-12-09', createdAt: '2026-12-01T05:00:00.000Z', updatedAt: '2026-12-01T05:00:00.000Z',
};
const subscriptionInput = { status: subscriptionRecord.status, periodStart: subscriptionRecord.periodStart, periodEnd: subscriptionRecord.periodEnd, amount: subscriptionRecord.amount };
const inactiveSubscription = { ...subscriptionRecord, status: 'INACTIVE', effectiveStatus: 'INACTIVE', updatedAt: '2026-12-09T05:00:00.000Z' };
const expiredSubscription = { ...subscriptionRecord, effectiveStatus: 'EXPIRED', asOfDate: '2027-01-01' };
function subscriptionHarness(handler, user = profile('SUPER_ADMIN')) {
  return harness((path, ...args) => path === '/auth/refresh' ? good({ ...grant(user.role), user }) : path === '/auth/me' ? good(user) : handler(path, ...args));
}
test('subscription history requires a platform account, exact hospital, server pagination and consistent effective status', async () => {
  const user = profile('SUPER_ADMIN'); let reply = emrPage([{ ...subscriptionRecord, providerSecret: 'ignored' }]);
  const {client,calls} = subscriptionHarness(() => reply, user);
  assert.deepEqual(await client.subscriptions(user,hospitalId,1),emrPage([subscriptionRecord]));
  assert.equal(calls.at(-1).path,`/hospitals/${hospitalId}/subscriptions`);
  assert.deepEqual(Object.fromEntries(new URL(calls.at(-1).url).searchParams),{page:'1',limit:'20'});
  assert.equal(calls.at(-1).headers.get('authorization'),'Bearer header.payload.signature');
  reply = emrPage([expiredSubscription]); assert.deepEqual(await client.subscriptions(user,hospitalId,1),reply);
  const before = calls.length;
  for (const role of roles.filter(role => role !== 'SUPER_ADMIN')) await assert.rejects(client.subscriptions(profile(role),hospitalId,1),e=>e.status===403);
  for (const denied of [{...user,active:false},{...user,emailVerified:false},{...user,hospitalId},{...user,permissions:[]}]) await assert.rejects(client.subscriptions(denied,hospitalId,1),e=>e.status===403);
  for (const page of [0,1.5,100001]) await assert.rejects(client.subscriptions(user,hospitalId,page),e=>e.status===400);
  await assert.rejects(client.subscriptions(user,'bad-id',1),e=>e.status===400);
  await assert.rejects(client.subscriptions(user,hospitalId+'\n',1),e=>e.status===400);
  assert.equal(calls.length,before);
  for (const bad of [{...subscriptionRecord,hospitalId:id},{...subscriptionRecord,periodStart:'2026-02-30'},{...subscriptionRecord,periodEnd:'2026-11-30'},{...subscriptionRecord,amount:'1.00\n'},{...subscriptionRecord,currency:'USD'},{...subscriptionRecord,effectiveStatus:'EXPIRED'},{...subscriptionRecord,updatedAt:'2026-11-01T05:00:00.000Z'}]) {
    reply=emrPage([bad]); await assert.rejects(client.subscriptions(user,hospitalId,1),e=>e.code==='INVALID_RESPONSE');
  }
  const older = {...subscriptionRecord,id:challengeId,periodStart:'2026-11-01',periodEnd:'2026-11-30',effectiveStatus:'EXPIRED'};
  reply=emrPage([subscriptionRecord,older]); assert.deepEqual(await client.subscriptions(user,hospitalId,1),reply);
  for (const rows of [[subscriptionRecord,subscriptionRecord],[older,subscriptionRecord],[subscriptionRecord,{...older,periodEnd:'2026-12-01'}],[subscriptionRecord,{...older,asOfDate:'2026-12-08'}]]) {
    reply=emrPage(rows); await assert.rejects(client.subscriptions(user,hospitalId,1),e=>e.code==='INVALID_RESPONSE');
  }
  reply={...emrPage([subscriptionRecord]),meta:{page:1,limit:20,total:21,totalPages:2}};
  await assert.rejects(client.subscriptions(user,hospitalId,1),e=>e.code==='INVALID_RESPONSE');
});
test('subscription creation explicitly confirms exact dates and decimal amount without accepting identity overrides', async () => {
  const user=profile('SUPER_ADMIN');let reply=good(subscriptionRecord);const {client,calls}=subscriptionHarness(()=>reply,user);
  assert.deepEqual(await client.createSubscription(user,hospitalId,subscriptionInput,true),subscriptionRecord);
  assert.equal(calls.at(-1).path,`/hospitals/${hospitalId}/subscriptions`);assert.equal(calls.at(-1).init.method,'POST');assert.deepEqual(calls.at(-1).body,{...subscriptionInput,confirmed:true});assert.equal(calls.at(-1).headers.get('x-csrf-token'),cs);
  const before=calls.length;
  for(const input of [{...subscriptionInput,hospitalId:id},{...subscriptionInput,confirmed:true},{...subscriptionInput,amount:'1e2'},{...subscriptionInput,amount:'-1.00'},{...subscriptionInput,amount:'1.000'},{...subscriptionInput,amount:5000},{...subscriptionInput,amount:'1000000000000.00'},{...subscriptionInput,periodStart:'2026-02-30'},{...subscriptionInput,periodEnd:'2026-11-30'},{...subscriptionInput,status:'PAID'}]) await assert.rejects(client.createSubscription(user,hospitalId,input,true),e=>e.status===400);
  await assert.rejects(client.createSubscription(user,hospitalId,subscriptionInput,false),e=>e.status===400);
  await assert.rejects(client.createSubscription(profile('HOSPITAL_ADMIN'),hospitalId,subscriptionInput,true),e=>e.status===403);assert.equal(calls.length,before);
  for(const bad of [{...subscriptionRecord,hospitalId:id},{...subscriptionRecord,amount:'5000.01'},{...subscriptionRecord,periodEnd:'2026-12-30'},{...subscriptionRecord,status:'INACTIVE',effectiveStatus:'INACTIVE'},expiredSubscription]) {reply=good(bad);await assert.rejects(client.createSubscription(user,hospitalId,subscriptionInput,true),e=>e.code==='INVALID_RESPONSE');}
  reply=good({...subscriptionRecord,amount:'0.00'});assert.equal((await client.createSubscription(user,hospitalId,{...subscriptionInput,amount:'0.00'},true)).amount,'0.00');
});
test('subscription status change is hospital-bound and revision-bound, preserves recorded amount and dates and rejects reactivation of expired history',async()=>{
  const user=profile('SUPER_ADMIN');let reply=good(inactiveSubscription);const {client,calls}=subscriptionHarness(()=>reply,user);
  assert.deepEqual(await client.updateSubscription(user,hospitalId,subscriptionRecord,'INACTIVE',true),inactiveSubscription);
  assert.equal(calls.at(-1).path,`/subscriptions/${subscriptionId}`);assert.equal(calls.at(-1).init.method,'PATCH');assert.deepEqual(calls.at(-1).body,{hospitalId,expectedStatus:'ACTIVE',expectedUpdatedAt:subscriptionRecord.updatedAt,status:'INACTIVE',confirmed:true});
  const before=calls.length;
  for(const [record,next] of [[subscriptionRecord,'ACTIVE'],[subscriptionRecord,'EXPIRED'],[expiredSubscription,'INACTIVE'],[{...expiredSubscription,status:'EXPIRED'},'ACTIVE'],[{...subscriptionRecord,hospitalId:id},'INACTIVE'],[{...inactiveSubscription,periodStart:'2026-12-10'},'ACTIVE']]) await assert.rejects(client.updateSubscription(user,hospitalId,record,next,true),e=>e.status===400);
  await assert.rejects(client.updateSubscription(user,hospitalId,subscriptionRecord,'INACTIVE',false),e=>e.status===400);assert.equal(calls.length,before);
  for(const bad of [{...inactiveSubscription,amount:'1.00'},{...inactiveSubscription,periodStart:'2026-12-02'},{...inactiveSubscription,createdAt:'2026-12-02T05:00:00.000Z'},{...inactiveSubscription,updatedAt:subscriptionRecord.updatedAt},{...inactiveSubscription,id:challengeId}]){reply=good(bad);await assert.rejects(client.updateSubscription(user,hospitalId,subscriptionRecord,'INACTIVE',true),e=>e.code==='INVALID_RESPONSE');}
  reply=good({...expiredSubscription,status:'EXPIRED',updatedAt:'2027-01-01T05:00:00.000Z'});assert.equal((await client.updateSubscription(user,hospitalId,expiredSubscription,'EXPIRED',true)).status,'EXPIRED');
});
test('subscription writes recheck live permissions and never replay uncertain or conflicting requests',async()=>{
  const user=profile('SUPER_ADMIN');let live=user,reply=good(subscriptionRecord);
  const {client,calls}=harness(path=>path==='/auth/refresh'?good(grant('SUPER_ADMIN')):path==='/auth/me'?good(live):reply);
  await client.createSubscription(user,hospitalId,subscriptionInput,true);
  const count=()=>calls.filter(c=>c.path.includes('/subscriptions')&&c.init.method!=='GET').length;let before=count();
  live={...user,permissions:user.permissions.filter(p=>p!=='POST /hospitals/:id/subscriptions'&&p!=='PATCH /subscriptions/:id')};
  await assert.rejects(client.createSubscription(user,hospitalId,subscriptionInput,true),e=>e.status===403);
  await assert.rejects(client.updateSubscription(user,hospitalId,subscriptionRecord,'INACTIVE',true),e=>e.status===403);assert.equal(count(),before);
  live=user;
  for(const error of [failure(409,'SUBSCRIPTION_CONFLICT'),new Error('offline')]){reply=error;before=count();await assert.rejects(client.createSubscription(user,hospitalId,subscriptionInput,true));assert.equal(count(),before+1);}
});
test('late subscription read and committed write cannot restore invalidated session data',async()=>{
  const user=profile('SUPER_ADMIN');
  for(const write of [false,true]){
    let enter,release;const started=new Promise(r=>{enter=r;}),pending=new Promise(r=>{release=r;});
    const {client,calls}=subscriptionHarness(()=>{enter();return pending;},user);
    const work=write?client.createSubscription(user,hospitalId,subscriptionInput,true):client.subscriptions(user,hospitalId,1);
    await started;client.invalidate();release(write?good(subscriptionRecord):emrPage([subscriptionRecord]));
    await assert.rejects(work,e=>e.code==='SESSION_CHANGED');assert.equal(calls.filter(c=>c.path.endsWith('/subscriptions')).length,1);
  }
});


test('patient claim history is own-account only, exact GET, read-only and strips all accountant fields',async()=>{
  const user=profile('PATIENT');
  const expected={id:claimId,hospitalId,patientId,invoiceId,invoiceNumber:approvedClaim.invoiceNumber,provider:approvedClaim.provider,status:'APPROVED',requestedAmount:approvedClaim.requestedAmount,approvedAmount:approvedClaim.approvedAmount,outstanding:approvedClaim.outstanding,createdAt:approvedClaim.createdAt,updatedAt:approvedClaim.updatedAt};
  let reply=emrPage([{...approvedClaim,policyNumberCiphertext:'private',providerReference:'private'}]);
  const {client,calls}=financeHarness(()=>reply,user);
  assert.deepEqual(await client.patientInsuranceClaims(user,1,'Fictional %','APPROVED'),emrPage([expected]));
  assert.equal(calls.at(-1).path,'/insurance-claims/me');assert.equal(calls.at(-1).init.method,'GET');
  assert.deepEqual(Object.fromEntries(new URL(calls.at(-1).url).searchParams),{page:'1',limit:'20',search:'Fictional %',status:'APPROVED'});
  const before=calls.length;
  for(const role of roles.filter(r=>r!=='PATIENT'))await assert.rejects(client.patientInsuranceClaims(profile(role),1),e=>e.status===403);
  await assert.rejects(client.patientInsuranceClaims(profile('PATIENT',{permissions:[]}),1),e=>e.status===403);
  for(const args of [[0,''],[1,'','DRAFT'],[1,'',{patientId}],[1,'bad\n']])await assert.rejects(client.patientInsuranceClaims(user,...args),e=>e.status===400);
  assert.equal(calls.length,before);
  for(const bad of [{...expected,patientId:id},{...expected,hospitalId:id},{...expected,status:'DRAFT'},{...expected,status:'REJECTED'},{...expected,approvedAmount:'801.00'},{...expected,requestedAmount:'0.00'},{...expected,outstanding:'-1.00'},{...expected,updatedAt:'invalid'}]){
    reply=emrPage([bad]);await assert.rejects(client.patientInsuranceClaims(user,1),e=>e.code==='INVALID_RESPONSE');
  }
  reply=emrPage([expected,expected]);await assert.rejects(client.patientInsuranceClaims(user,1),e=>e.code==='INVALID_RESPONSE');
  reply=emrPage([{...expected,status:'SUBMITTED',approvedAmount:null}]);assert.equal((await client.patientInsuranceClaims(user,1)).data[0].approvedAmount,null);
  reply=emrPage([expected]);await assert.rejects(client.patientInsuranceClaims(user,1,'','REJECTED'),e=>e.code==='INVALID_RESPONSE');
});
test('late patient claim history cannot restore a changed session',async()=>{
  const user=profile('PATIENT');let enter,release;
  const started=new Promise(r=>{enter=r;}),pending=new Promise(r=>{release=r;});
  const {client,calls}=financeHarness(()=>{enter();return pending;},user);
  const work=client.patientInsuranceClaims(user,1);await started;client.invalidate();release(emrPage([]));
  await assert.rejects(work,e=>e.code==='SESSION_CHANGED');assert.equal(calls.filter(c=>c.path==='/insurance-claims/me').length,1);
});

// Test-only payment controls and transport match the verified checkout route.
const stripeTestRef = 'cs_test_123456789abc';
const stripeTestCheckout = { method:'STRIPE', reference:stripeTestRef, url:`https://checkout.stripe.com/c/pay/${stripeTestRef}#fictional` };
const razorTestCheckout = { method:'RAZORPAY', reference:'order_123456789abc', publicKey:'rzp_test_123456789abc' };
const checkoutPending = { ...recordedBillingPayment, method:'STRIPE', status:'PENDING', amount:issuedBilling.outstanding, confirmedAt:null };
const checkoutBase = { paymentId:checkoutPending.id, amount:checkoutPending.amount };
const checkoutPath = `/invoices/${invoiceId}/checkout`;

test('checkout wire gates exact patient-owned invoice, required grants, confirmed balance and pending attempt', async () => {
  const { checkoutPaise, startCheckoutBody, resumeCheckoutBody, stripeCheckoutAction } = await import('../lib/checkout-wire.ts');
  const user = profile('PATIENT');
  assert.deepEqual(startCheckoutBody(user,issuedBilling,'STRIPE',challengeId,true), { method:'STRIPE', expectedOutstanding:'1401.00', idempotencyKey:challengeId, confirmed:true });
  assert.deepEqual(resumeCheckoutBody(user,issuedBilling,checkoutPending,true), { paymentId:checkoutPending.id, expectedOutstanding:'1401.00', confirmed:true });
  assert.equal(checkoutPaise('STRIPE','0.50'),50);
  assert.equal(checkoutPaise('RAZORPAY','0.50'),null);
  assert.equal(checkoutPaise('RAZORPAY','1.00'),100);
  assert.equal(checkoutPaise('STRIPE','9999999.99'),999999999);
  for (const amount of ['0.49','10000000.00','01.00','1.00\n','1e2','1.0','-1.00',1]) assert.equal(checkoutPaise('STRIPE',amount),null);
  for (const invalid of [profile('ACCOUNTANT'), {...user,active:false}, {...user,emailVerified:false}, {...user,permissions:user.permissions.filter(p=>p!=='GET /invoices/:id/payments')}, {...user,hospitalId:id}]) assert.equal(startCheckoutBody(invalid,issuedBilling,'STRIPE',challengeId,true),null);
  for (const invalid of [invoiceDraft, {...issuedBilling,patientId:id}, {...issuedBilling,status:'PAID',outstanding:'0.00'}]) assert.equal(startCheckoutBody(user,invalid,'STRIPE',challengeId,true),null);
  assert.equal(startCheckoutBody(user,issuedBilling,'STRIPE',challengeId,false),null);
  for (const invalid of [{...checkoutPending,invoiceId:id}, {...checkoutPending,hospitalId:id}, {...checkoutPending,amount:'1.00'}, {...checkoutPending,status:'FAILED'}, {...checkoutPending,method:'CASH'}]) assert.equal(resumeCheckoutBody(user,issuedBilling,invalid,true),null);
  assert.equal(stripeCheckoutAction(user,issuedBilling,[],1),'start');
  assert.equal(stripeCheckoutAction(user,issuedBilling,[],2),null);
  assert.deepEqual(stripeCheckoutAction(user,issuedBilling,[checkoutPending],2),checkoutPending);
  assert.equal(stripeCheckoutAction(user,issuedBilling,[{...checkoutPending,method:'RAZORPAY'}],1),null);
  assert.equal(stripeCheckoutAction(user,issuedBilling,[checkoutPending,{...checkoutPending,id:roomLineId}],1),null);
});
test('checkout descriptors reject unsafe navigation, arbitrary fields, live keys and mismatched test references', async () => {
  const { checkoutDescriptor } = await import('../lib/checkout-wire.ts');
  assert.deepEqual(checkoutDescriptor(stripeTestCheckout,'STRIPE'),stripeTestCheckout);
  assert.deepEqual(checkoutDescriptor(razorTestCheckout,'RAZORPAY'),razorTestCheckout);
  for (const url of [`http://checkout.stripe.com/c/pay/${stripeTestRef}`, `https://checkout.stripe.com.evil.invalid/c/pay/${stripeTestRef}`, `https://checkout.stripe.com:444/c/pay/${stripeTestRef}`, `https://u@checkout.stripe.com/c/pay/${stripeTestRef}`, `https://checkout.stripe.com/c/pay/cs_test_other1234`, `https://checkout.stripe.com/c/pay/${stripeTestRef}?other=1`, `https://checkout.stripe.com/c/pay/${stripeTestRef}\u0000`, `https://checkout.stripe.com/c/pay/${stripeTestRef}\u007f`, `${stripeTestCheckout.url}\n`]) assert.equal(checkoutDescriptor({...stripeTestCheckout,url},'STRIPE'),null);
  assert.equal(checkoutDescriptor({...stripeTestCheckout,reference:'cs_live_123456789abc'},'STRIPE'),null);
  assert.equal(checkoutDescriptor({...stripeTestCheckout,secret:'private'},'STRIPE'),null);
  assert.equal(checkoutDescriptor({...razorTestCheckout,publicKey:'rzp_live_123456789abc'},'RAZORPAY'),null);
  assert.equal(checkoutDescriptor({...razorTestCheckout,publicKey:'rzp_test_123456789abc\n'},'RAZORPAY'),null);
  assert.equal(checkoutDescriptor(razorTestCheckout,'STRIPE'),null);
});
test('checkout initiation and resume use exact CSRF protected patient route, scoped balance and response', async () => {
  const user = profile('PATIENT');
  let response = { ...checkoutBase,status:'created',checkout:stripeTestCheckout };
  const {client,calls} = harness(path=>path==='/auth/refresh'?good(grant('PATIENT')):path==='/auth/me'?good(user):good(response));
  assert.deepEqual(await client.beginTestCheckout(user,issuedBilling,'STRIPE',challengeId,true),response);
  assert.equal(calls.at(-1).path,checkoutPath);
  assert.equal(calls.at(-1).init.method,'POST');
  assert.equal(calls.at(-1).headers.get('authorization'),'Bearer header.payload.signature');
  assert.deepEqual(calls.at(-1).body,{ method:'STRIPE',expectedOutstanding:'1401.00',idempotencyKey:challengeId,confirmed:true });
  response = {...checkoutBase,status:'created',checkout:razorTestCheckout};
  assert.deepEqual(await client.beginTestCheckout(user,issuedBilling,'RAZORPAY',roomLineId,true),response);
  response = {...checkoutBase,status:'resumed',checkout:stripeTestCheckout};
  assert.deepEqual(await client.resumeTestCheckout(user,issuedBilling,checkoutPending,true),response);
  assert.equal(calls.at(-1).path,checkoutPath);
  assert.deepEqual(calls.at(-1).body,{ paymentId:checkoutPending.id,expectedOutstanding:'1401.00',confirmed:true });
  response = {...checkoutBase,status:'pending'};
  assert.deepEqual(await client.resumeTestCheckout(user,issuedBilling,checkoutPending,true),response);
  response = {...checkoutBase,status:'existing',paymentStatus:'SUCCEEDED'};
  assert.deepEqual(await client.resumeTestCheckout(user,issuedBilling,checkoutPending,true),response);
  assert.equal(calls.filter(c=>c.path===checkoutPath).length,5);
});
test('checkout client rejects malformed or mismatched responses rather than exposing a redirect or inventing confirmation', async () => {
  const user = profile('PATIENT');
  const valid = {...checkoutBase,status:'created',checkout:stripeTestCheckout}; let reply = good(valid);
  const {client,calls} = harness(path=>path==='/auth/refresh'?good(grant('PATIENT')):path==='/auth/me'?good(user):reply);
  for (const bad of [{...valid,amount:'1.00'},{...valid,paymentId:'bad'}, {...valid,status:'resumed'}, {...valid,checkout:razorTestCheckout},{...valid,providerSecret:'secret'}, {...checkoutBase,status:'SUCCEEDED'}, {...checkoutBase,status:'existing',paymentStatus:'PAID'}, {...checkoutBase,status:'pending',checkout:stripeTestCheckout}]) {
    reply=good(bad); const before=calls.filter(c=>c.path===checkoutPath).length;
    await assert.rejects(client.beginTestCheckout(user,issuedBilling,'STRIPE',challengeId,true),e=>e.code==='INVALID_RESPONSE');
    assert.equal(calls.filter(c=>c.path===checkoutPath).length,before+1);
  }
  reply=good({...checkoutBase,status:'resumed',paymentId:roomLineId,checkout:stripeTestCheckout});
  await assert.rejects(client.resumeTestCheckout(user,issuedBilling,checkoutPending,true),e=>e.code==='INVALID_RESPONSE');
});
test('checkout offline and uncertain outcomes never automatically replay and revoked grants stop transport', async () => {
  const user=profile('PATIENT'); let live=user, reply=failure(503,'SERVICE_UNAVAILABLE');
  const {client,calls}=harness(path=>path==='/auth/refresh'?good(grant('PATIENT')):path==='/auth/me'?good(live):reply);
  const count=()=>calls.filter(c=>c.path===checkoutPath).length;
  await assert.rejects(client.beginTestCheckout(user,issuedBilling,'STRIPE',challengeId,true),e=>e.status===503);
  assert.equal(count(),1);
  reply=new Error('connection lost'); await assert.rejects(client.beginTestCheckout(user,issuedBilling,'STRIPE',challengeId,true),e=>e.code==='NETWORK_ERROR'); assert.equal(count(),2);
  live={...user,permissions:user.permissions.filter(p=>p!=='POST /invoices/:id/checkout')};
  await assert.rejects(client.resumeTestCheckout(user,issuedBilling,checkoutPending,true),e=>e.status===403); assert.equal(count(),2);
  const before=calls.length;
  await assert.rejects(client.beginTestCheckout(profile('ACCOUNTANT'),issuedBilling,'STRIPE',challengeId,true),e=>e.status===403);
  await assert.rejects(client.beginTestCheckout(user,issuedBilling,'STRIPE',challengeId,false),e=>e.status===400);
  assert.equal(calls.length,before);
});
test('checkout response arriving after session invalidation is discarded and is never replayed', async () => {
  const user=profile('PATIENT'); let enter,release;
  const started=new Promise(r=>{enter=r;}), pending=new Promise(r=>{release=r;});
  const {client,calls}=harness(path=>path==='/auth/refresh'?good(grant('PATIENT')):path==='/auth/me'?good(user):(enter(),pending));
  const work=client.beginTestCheckout(user,issuedBilling,'STRIPE',challengeId,true);
  await started; client.invalidate(); release(good({...checkoutBase,status:'created',checkout:stripeTestCheckout}));
  await assert.rejects(work,e=>e.code==='SESSION_CHANGED'); assert.equal(calls.filter(c=>c.path===checkoutPath).length,1);
});

test('online checkout allows either gateway only for the exact balance and resumes only the original visible pending attempt', async () => {
  const { onlineCheckoutAction } = await import('../lib/checkout-wire.ts');
  const user=profile('PATIENT'), razorPending={...checkoutPending,method:'RAZORPAY'};
  for (const method of ['STRIPE','RAZORPAY']) {
    assert.equal(onlineCheckoutAction(user,issuedBilling,[],1,method),'start');
    assert.equal(onlineCheckoutAction(user,issuedBilling,[],2,method),null);
    assert.equal(onlineCheckoutAction(profile('ACCOUNTANT'),issuedBilling,[],1,method),null);
    assert.equal(onlineCheckoutAction(user,issuedBilling,[checkoutPending,razorPending],1,method),null);
    assert.equal(onlineCheckoutAction(user,issuedBilling,[{...razorPending,hospitalId:id}],1,method),null);
    assert.equal(onlineCheckoutAction(user,issuedBilling,[{...razorPending,amount:'1.00'}],1,method),null);
  }
  assert.deepEqual(onlineCheckoutAction(user,issuedBilling,[razorPending],2,'RAZORPAY'),razorPending);
  assert.equal(onlineCheckoutAction(user,issuedBilling,[razorPending],1,'STRIPE'),null);
  assert.equal(onlineCheckoutAction(user,issuedBilling,[checkoutPending],1,'RAZORPAY'),null);
  assert.equal(onlineCheckoutAction(user,issuedBilling,[],1,'CASH'),null);
});
test('Razorpay resumes the exact existing payment through the ordinary CSRF route, never via a browser provider ID', async () => {
  const user=profile('PATIENT'), payment={...checkoutPending,method:'RAZORPAY'};
  const response={...checkoutBase,status:'resumed',checkout:razorTestCheckout};
  const {client,calls}=harness(path=>path==='/auth/refresh'?good(grant('PATIENT')):path==='/auth/me'?good(user):good(response));
  assert.deepEqual(await client.resumeTestCheckout(user,issuedBilling,payment,true),response);
  assert.equal(calls.at(-1).path,checkoutPath);
  assert.deepEqual(calls.at(-1).body,{paymentId:payment.id,expectedOutstanding:payment.amount,confirmed:true});
  assert.equal(calls.filter(c=>c.path===checkoutPath).length,1);
});
function fakeRazorpayScript() {
  const script={removed:false,remove(){this.removed=true;}};
  const appended=[];
  const doc={createElement(tag){assert.equal(tag,'script');return script;},head:{appendChild(element){appended.push(element);}}};
  return {script,doc,appended};
}
test('Razorpay SDK is lazy, fixed-origin, coalesced, bounded and does not trust an existing foreign global', async () => {
  const { createRazorpayLoader, razorpaySdkUrl }=await import('../lib/razorpay-checkout.ts');
  const {script,doc,appended}=fakeRazorpayScript();
  let constructor;
  const load=createRazorpayLoader(doc,()=>constructor);
  assert.equal(appended.length,0);
  const first=load(),second=load();
  assert.equal(first,second);
  assert.equal(appended.length,1);
  assert.equal(script.src,razorpaySdkUrl);
  assert.equal(script.src,'https://checkout.razorpay.com/v1/checkout.js');
  assert.equal(script.referrerPolicy,'no-referrer');
  assert.equal(script.async,true);
  constructor=class {};
  script.onload();
  assert.equal(await first,constructor);
  assert.equal(await load(),constructor);
  assert.equal(appended.length,1);
  assert.equal(script.onload,null);
  const foreign=fakeRazorpayScript();
  await assert.rejects(createRazorpayLoader(foreign.doc,()=>constructor)(),/unavailable/);
  assert.equal(foreign.appended.length,0);
});
test('failed, missing and timed-out Razorpay SDK loads remain unavailable without automatic replay', async () => {
  const { createRazorpayLoader }=await import('../lib/razorpay-checkout.ts');
  for (const outcome of ['error','missing','timeout']) {
    const {script,doc,appended}=fakeRazorpayScript();
    const load=createRazorpayLoader(doc,()=>undefined,outcome==='timeout'?10:1000);
    const result=load();
    if(outcome==='error') script.onerror();
    if(outcome==='missing') script.onload();
    await assert.rejects(result,/unavailable/);
    assert.equal(script.removed,true);
    assert.equal(script.onload,null);
    assert.equal(script.onerror,null);
    await assert.rejects(load(),/unavailable/);
    assert.equal(appended.length,1);
  }
});
function fakeRazorpayInstance() {
  const events={options:null,constructed:0,opened:0,closed:0};
  class Sdk {
    constructor(options){events.options=options;events.constructed++;}
    open(){events.opened++;}
    close(){events.closed++;events.options.modal.ondismiss();}
  }
  return {Sdk,events};
}
test('Razorpay launch uses exact test order, public key and integer INR paise only; callbacks never report a payment result', async () => {
  const { prepareRazorpayCheckout }=await import('../lib/razorpay-checkout.ts');
  for (const outcome of ['success','dismiss']) {
    const {Sdk,events}=fakeRazorpayInstance();
    const messages=[];
    const session=await prepareRazorpayCheckout(razorTestCheckout,'1401.00',()=>true,(...args)=>messages.push(args),async()=>Sdk);
    assert.equal(events.constructed,0);
    assert.equal(session.open(),true);
    assert.equal(session.open(),false);
    assert.equal(events.opened,1);
    const {handler,modal,...options}=events.options;
    assert.deepEqual(options,{key:razorTestCheckout.publicKey,amount:140100,currency:'INR',order_id:razorTestCheckout.reference,name:'MedCore HMS',description:'Fictional test payment',theme:{color:'#007e78'},retry:{enabled:false},remember_customer:false});
    assert.deepEqual(Object.keys(modal).sort(),['animation','ondismiss']);
    assert.equal(modal.animation,false);
    if(outcome==='success') handler({razorpay_payment_id:'forged',razorpay_signature:'forged',status:'PAID',private:'discard'});
    else modal.ondismiss({status:'FAILED'});
    handler(); modal.ondismiss(); session.close();
    assert.deepEqual(messages,[[]]);
    assert.equal(events.closed,1);
    assert.equal(session.open(),false);
  }
});
test('malformed Razorpay descriptors, live keys, invalid money and stale authorization never launch the SDK', async () => {
  const { prepareRazorpayCheckout }=await import('../lib/razorpay-checkout.ts');
  const {Sdk,events}=fakeRazorpayInstance();
  let loads=0, current=true, callbacks=0;
  const load=async()=>{loads++;return Sdk;};
  for (const [raw,amount] of [[stripeTestCheckout,'1401.00'],[{...razorTestCheckout,publicKey:'rzp_live_123456789abc'},'1401.00'],[{...razorTestCheckout,reference:'order_bad\n'},'1401.00'],[{...razorTestCheckout,patientId},'1401.00'],[razorTestCheckout,'0.99'],[razorTestCheckout,'1.001']]) await assert.rejects(prepareRazorpayCheckout(raw,amount,()=>current,()=>callbacks++,load),/unavailable/);
  assert.equal(loads,0);
  current=false;
  assert.equal(await prepareRazorpayCheckout(razorTestCheckout,'1401.00',()=>current,()=>callbacks++,load),null);
  current=true;
  assert.equal(await prepareRazorpayCheckout(razorTestCheckout,'1401.00',()=>current,()=>callbacks++,async()=>{current=false;return Sdk;}),null);
  current=true;
  const session=await prepareRazorpayCheckout(razorTestCheckout,'1401.00',()=>current,()=>callbacks++,load);
  current=false;
  assert.equal(session.open(),false);
  session.close();
  assert.equal(events.constructed,0);
  assert.equal(callbacks,0);
});
test('closing Razorpay on workspace departure prevents late callbacks and a second launch', async () => {
  const { prepareRazorpayCheckout }=await import('../lib/razorpay-checkout.ts');
  const {Sdk,events}=fakeRazorpayInstance();
  let callbacks=0, current=true;
  const session=await prepareRazorpayCheckout(razorTestCheckout,'1401.00',()=>current,()=>callbacks++,async()=>Sdk);
  assert.equal(session.open(),true);
  current=false; session.close();
  events.options.handler(); events.options.modal.ondismiss(); session.close();
  assert.equal(callbacks,0);
  assert.equal(events.closed,1);
  assert.equal(session.open(),false);
});
test('Razorpay SDK construction or open failure is sanitized, closes the instance and never retries', async () => {
  const { prepareRazorpayCheckout }=await import('../lib/razorpay-checkout.ts');
  let callbacks=0, opens=0, closes=0;
  for (const Sdk of [class {constructor(){throw new Error('PRIVATE');}},class {open(){opens++;throw new Error('PRIVATE');}close(){closes++;}},class {open(){opens++;}}]) {
    const session=await prepareRazorpayCheckout(razorTestCheckout,'1401.00',()=>true,()=>callbacks++,async()=>Sdk);
    assert.throws(()=>session.open(),{message:'Razorpay test checkout is unavailable.'});
    assert.equal(session.open(),false);
    session.close();
  }
  assert.equal(callbacks,0);
  assert.equal(opens,1);
  assert.equal(closes,1);
});


test('simulated checkout sends exact own-invoice request with CSRF and accepts only explicit simulated receipt',async()=>{
  const user=profile('PATIENT');const result={...checkoutBase,status:'simulated',simulated:true};
  let reply=good(result);
  const {client,calls}=harness(path=>path==='/auth/refresh'?good(grant('PATIENT')):path==='/auth/me'?good(user):reply);
  for(const method of ['STRIPE','RAZORPAY']){
    assert.deepEqual(await client.simulateCheckout(user,issuedBilling,method,challengeId,true),result);
    assert.equal(calls.at(-1).path,checkoutPath);assert.equal(calls.at(-1).init.method,'POST');
    assert.deepEqual(calls.at(-1).body,{method,expectedOutstanding:'1401.00',idempotencyKey:challengeId,confirmed:true,simulation:true});
    assert.equal(calls.at(-1).headers.get('authorization'),'Bearer header.payload.signature');
  }
  for(const bad of [{...result,simulated:false},{...result,amount:'1.00'},{...result,paymentId:'bad'},{...result,checkout:stripeTestCheckout},{...checkoutBase,status:'existing',paymentStatus:'SUCCEEDED'}]){
    reply=good(bad);await assert.rejects(client.simulateCheckout(user,issuedBilling,'STRIPE',challengeId,true),e=>e.code==='INVALID_RESPONSE');
  }
  const before=calls.filter(c=>c.path===checkoutPath).length;
  await assert.rejects(client.simulateCheckout(user,issuedBilling,'STRIPE',challengeId,false),e=>e.code==='VALIDATION_ERROR');
  assert.equal(calls.filter(c=>c.path===checkoutPath).length,before);
});
test('simulated payment history preserves only the derived marker and never raw gateway keys',async()=>{
  const {paymentProjection}=await import('../lib/invoice-wire.ts');
  const raw={...recordedBillingPayment,method:'STRIPE',simulated:true,providerReference:'private',idempotencyKey:'private'};
  const projected=paymentProjection(raw,issuedBilling);assert.equal(projected.simulated,true);assert.ok(!('providerReference' in projected));assert.ok(!('idempotencyKey' in projected));
  assert.equal(paymentProjection({...raw,method:'CASH'},issuedBilling),null);
  assert.equal(paymentProjection({...raw,simulated:'true'},issuedBilling),null);
});

// Operational dashboards use the same live session gate and never trust arbitrary response fields.
const opDate = '2026-12-09', opAt = '2026-12-09T04:45:00.000Z';
const opRow = (extra = {}) => ({ id: challengeId, hospitalId, label: 'Fictional record', detail: '', status: 'RECORDED', at: opAt, amount: null, balance: null, quantity: null, capacity: null, ...extra });
const opGroup = (...rows) => ({ total: rows.length, rows });
const opAmounts = { cashToday: '10.00', simulatedToday: '20.00', providerTestToday: '0.00' };
const opModels = {
  SUPER_ADMIN: { counts: { registeredHospitals: 1, verifiedHospitals: 1, pendingHospitals: 0, suspendedHospitals: 0, activeSubscriptions: 1 }, amounts: {}, groups: { hospitals: opGroup(opRow({id: hospitalId, status: 'VERIFIED'})), subscriptions: opGroup(opRow({status: 'ACTIVE', amount: '100.00'})), activity: opGroup(opRow({label: 'HOSPITAL_VERIFIED'})) }, trend: [] },
  HOSPITAL_ADMIN: { counts: { registrationsToday: 1, appointmentsToday: 1, activeBeds: 2, occupiedBeds: 1, activeDoctors: 1, labTestsToday: 1 }, amounts: opAmounts, groups: { appointments: opGroup(opRow({status: 'CONFIRMED'})), wards: opGroup(opRow({status: 'AVAILABLE', at: null, quantity: 1, capacity: 2})), lowStock: opGroup(opRow({status: 'LOW_STOCK', at: null, quantity: 1, capacity: 2})), activity: opGroup(opRow({label: 'PATIENT_REGISTERED'})) }, trend: Array.from({length: 7}, (_, i) => ({date: `2026-12-0${i+3}`, count: i === 6 ? 1 : 0})) },
  LAB_TECHNICIAN: { counts: { ordered: 1, sampleCollected: 0, processing: 0, pendingApproval: 0, approved: 1, rejected: 0 }, amounts: {}, groups: {queue: opGroup(opRow({status: 'ORDERED'})), reviewed: opGroup(opRow({status: 'APPROVED'}))}, trend: [] },
  PHARMACIST: { counts: {pending: 1, verified: 0, fulfilledToday: 1, activeMedicines: 1, expiringBatches: 0, expiredBatches: 1, quarantinedBatches: 1}, amounts: {}, groups: {queue: opGroup(opRow({status: 'PENDING'})), lowStock: opGroup(opRow({status: 'LOW_STOCK', at: null, quantity: 1, capacity: 2})), expiry: opGroup(opRow({status: 'EXPIRED', at: null, quantity: 1}))}, trend: [] },
  ACCOUNTANT: { counts: {draftInvoices: 0, outstandingInvoices: 1, pendingClaims: 1, unreconciledPayments: 1}, amounts: {...opAmounts, outstanding: '50.00'}, groups: {invoices: opGroup(opRow({status: 'ISSUED', amount: '50.00', balance: '50.00'})), payments: opGroup(opRow({status: 'SIMULATED', amount: '20.00'})), claims: opGroup(opRow({status: 'SUBMITTED', amount: '50.00'}))}, trend: [] },
};
function opModel(role) { return { role, hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId, hospitalName: role === 'SUPER_ADMIN' ? 'Platform workspace' : 'Fictional hospital', timeZone: 'Asia/Kolkata', today: opDate, asOf: opAt, ...structuredClone(opModels[role]) }; }
test('all five operational dashboards use the existing authenticated read and strip extra row and root fields', async () => {
  for (const role of Object.keys(opModels)) {
    const core = opModel(role), user = profile(role), extra = structuredClone(core);
    extra.private = 'discard';
    Object.values(extra.groups)[0].rows[0].private = 'discard';
    const {client, calls} = harness(path => path === '/auth/refresh' ? good({...grant(role), user}) : path === '/auth/me' ? good(user) : good(coreSummary(role, extra)));
    assert.deepEqual((await client.dashboard(true)).summary, coreSummary(role, core));
    assert.equal(new URL(calls.at(-1).url).searchParams.get('core'), 'true');
    assert.equal(calls.at(-1).headers.get('authorization'), 'Bearer header.payload.signature');
  }
});
test('operational dashboard wire rejects revoked grants, invalid scope, chronology, status, amounts and aggregate inconsistencies', async () => {
  const { operationalDashboardProjection, hasOperationalDashboard } = await import('../lib/operational-dashboard-wire.ts');
  for (const role of Object.keys(opModels)) {
    const user = profile(role);
    assert.equal(hasOperationalDashboard(user), true);
    assert.equal(hasOperationalDashboard({...user, permissions:['GET /dashboard']}), false);
    assert.equal(operationalDashboardProjection(opModel(role), {...user, active:false}), null);
    for (const mutate of [c => { c.hospitalId = id; }, c => { c.today = '2026-12-10'; }, c => { c.counts.extra = 1; }, c => { Object.values(c.groups)[0].rows[0].status = 'BOGUS'; }, c => { Object.values(c.groups)[0].rows[0].at = '2026-12-10T00:00:00.000Z'; }, c => { const g = Object.values(c.groups)[0]; g.rows.push({...g.rows[0]}); g.total++; }]) {
      const core = opModel(role); mutate(core);
      assert.equal(operationalDashboardProjection(core, user), null);
    }
    if (role !== 'SUPER_ADMIN') {
      const core = opModel(role); Object.values(core.groups)[0].rows[0].hospitalId = id;
      assert.equal(operationalDashboardProjection(core, user), null);
    }
  }
  const admin = opModel('HOSPITAL_ADMIN'); admin.trend[6].count = 2;
  assert.equal(operationalDashboardProjection(admin, profile('HOSPITAL_ADMIN')), null);
  const accountant = opModel('ACCOUNTANT'); accountant.groups.invoices.rows[0].balance = '51.00';
  assert.equal(operationalDashboardProjection(accountant, profile('ACCOUNTANT')), null);
});

// Live aggregate reports use the already approved financial and operations grants.
const analyticsDay = '2026-12-09';
const analyticsQuery = (report = 'revenue', extra = {}) => ({report,from:analyticsDay,to:analyticsDay,...extra});
const analyticsData = (user, q) => {
  const scope=user.role==='SUPER_ADMIN'?q.hospitalId??null:user.hospitalId;
  const width={revenue:6,invoices:4,services:1,appointments:4,doctors:3,occupancy:3,beds:3,patients:1}[q.report];
  const row=(key,label=key)=>({key,label,values:Array(width).fill(0)});
  const rows=q.report==='services'?['CONSULTATION','LAB','PHARMACY','ROOM'].map(k=>row(k)):q.report==='beds'?[row('all','All beds')]:q.report==='occupancy'?[row(challengeId,'Fictional ward')]:[row(q.from)];
  return {report:q.report,hospitalId:scope,departmentId:q.departmentId??null,from:q.from,to:q.to,today:analyticsDay,asOf:'2026-12-09T04:45:00.000Z',hospitals:user.role==='SUPER_ADMIN'?[{id:hospitalId,label:'Fictional hospital'}]:[],departments:scope?[{id:challengeId,label:'Fictional department'}]:[],rows};
};
test('live reports enforce the financial and operational permission matrix and strict bounded filters',async()=>{
  const {canReadAnalytics,reportQuery,reportIds}=await import('../lib/analytics-live.ts');
  for(const role of roles){const user=profile(role);for(const report of reportIds){const permitted=['SUPER_ADMIN','HOSPITAL_ADMIN'].includes(role)||(role==='ACCOUNTANT'&&['revenue','invoices','services'].includes(report));assert.equal(canReadAnalytics(user,report),permitted);assert.equal(!!reportQuery(user,analyticsQuery(report)),permitted);}}
  const user=profile('HOSPITAL_ADMIN');
  for(const q of [analyticsQuery('revenue',{hospitalId}),analyticsQuery('revenue',{from:'2026-11-08'}),analyticsQuery('revenue',{from:'2026-02-30'}),analyticsQuery('revenue',{patientId}),analyticsQuery('patients',{departmentId:challengeId}),analyticsQuery('revenue',{report:['revenue']}),analyticsQuery('beds',{departmentId:challengeId})]) assert.equal(reportQuery(user,q),null);
  assert.equal(reportQuery(profile('SUPER_ADMIN'),analyticsQuery('revenue',{departmentId:challengeId})),null);
  assert.ok(reportQuery(profile('SUPER_ADMIN'),analyticsQuery('revenue',{hospitalId,departmentId:challengeId})));
});
test('all eight live reports bind the exact authenticated route, date, report and permitted scope',async()=>{
  const {reportIds,liveReportPermission}=await import('../lib/analytics-live.ts');
  for(const role of ['SUPER_ADMIN','HOSPITAL_ADMIN','ACCOUNTANT']){
    const user=profile(role);
    for(const report of reportIds){if(role==='ACCOUNTANT'&&liveReportPermission(report)!=='GET /analytics/revenue')continue;const q=analyticsQuery(report,role==='SUPER_ADMIN'?{hospitalId}:{});const data=analyticsData(user,q);const {client,calls}=harness(path=>path==='/auth/refresh'?good(grant(role)):good({...data,private:'discard',rows:data.rows.map(r=>({...r,private:'discard'}))}));
      assert.deepEqual(await client.analytics(user,q),data);assert.equal(calls.at(-1).path,liveReportPermission(report).slice(4));assert.equal(calls.at(-1).headers.get('authorization'),'Bearer header.payload.signature');assert.deepEqual(Object.fromEntries(new URL(calls.at(-1).url).searchParams),q);assert.equal(calls.at(-1).init.method,'GET');}
  }
});
test('report wire rejects missing dates, duplicate groups, wrong scope and unsafe or inconsistent values',async()=>{
  const {liveReportProjection}=await import('../lib/analytics-live.ts');const user=profile('HOSPITAL_ADMIN'),q=analyticsQuery(),raw=analyticsData(user,q);
  for(const v of [{...raw,hospitalId:id},{...raw,report:'patients'},{...raw,asOf:'2026-12-10T00:00:00.000Z'},{...raw,rows:[]},{...raw,rows:[...raw.rows,...raw.rows]},{...raw,hospitals:[{id,label:'Foreign hospital'}]},{...raw,rows:[{...raw.rows[0],values:[0,0,0,0,1,0]}]},{...raw,rows:[{...raw.rows[0],values:[Number.MAX_SAFE_INTEGER+1,0,0,0,0,0]}]},{...raw,rows:[{...raw.rows[0],values:[-1,0,0,0,0,0]}]}])assert.equal(liveReportProjection(v,user,q),null);
  assert.equal(liveReportProjection(raw,{...user,permissions:[]},q),null);
});
test('aggregate export labels demo payments and neutralizes spreadsheet formulas',async()=>{
  const {aggregateCsv}=await import('../lib/analytics-live.ts');const user=profile('SUPER_ADMIN');const q=analyticsQuery('occupancy',{hospitalId});const data=analyticsData(user,q);data.rows[0].label='=HYPERLINK("bad")';const csv=aggregateCsv(data);assert.match(csv,/"'=HYPERLINK\(""bad""\)"/);assert.match(csv,/Current snapshot/);const revenue=analyticsData(user,analyticsQuery());revenue.rows[0].values=[1001,2002,3003,5000,1000,3];const csv2=aggregateCsv(revenue);assert.match(csv2,/"Simulated payments \(INR\)"/);assert.match(csv2,/"10.01","20.02","30.03","50.00","10.00","3"/);
});
test('analytics read rejects an in-flight invalidated session and never calls a forbidden report route',async()=>{
  const user=profile('ACCOUNTANT'),q=analyticsQuery();let resolve;const blocked=new Promise(r=>{resolve=r;});let started;const entered=new Promise(r=>{started=r;});const {client,calls}=harness(async path=>{if(path==='/auth/refresh')return good(grant('ACCOUNTANT'));started();return blocked;});
  await assert.rejects(client.analytics(user,analyticsQuery('patients')),e=>e.code==='FORBIDDEN');assert.equal(calls.length,0);
  const pending=client.analytics(user,q);await entered;client.invalidate();resolve(good(analyticsData(user,q)));await assert.rejects(pending,e=>e.code==='SESSION_CHANGED');assert.equal(calls.filter(c=>c.path==='/analytics/revenue').length,1);
});

const globalQuery=(type='PATIENT',page=1)=>({type,search:'Demo_% & care',page});
const globalPage=(user,q)=>({...q,hospitalId:user.hospitalId,limit:10,total:1,totalPages:1,rows:[{type:q.type,id:q.type==='PATIENT'&&user.role==='PATIENT'?user.patientId:challengeId,hospitalId:user.hospitalId??hospitalId,name:'Fictional record',detail:'Fictional detail'}]});
test('global search category permissions match all nine roles and never accept injected scope or malformed filters',async()=>{
  const {searchTypes,searchQueryString}=await import('../lib/global-search.ts');
  const expected={SUPER_ADMIN:['DOCTOR'],HOSPITAL_ADMIN:['PATIENT','DOCTOR'],DOCTOR:['PATIENT','DOCTOR','MEDICINE'],NURSE:['PATIENT','DOCTOR'],RECEPTIONIST:['PATIENT','DOCTOR'],LAB_TECHNICIAN:['DOCTOR'],PHARMACIST:['DOCTOR','MEDICINE'],ACCOUNTANT:['DOCTOR'],PATIENT:['PATIENT','DOCTOR']};
  for(const role of roles){const user=profile(role,role==='DOCTOR'?{doctorId:challengeId}:{});assert.deepEqual(searchTypes(user),expected[role]);assert.deepEqual(searchTypes({...user,permissions:[]}),[]);}
  const user=profile('RECEPTIONIST');for(const q of [{...globalQuery(),search:'a'},{...globalQuery(),page:0},{...globalQuery(),search:'bad\nterm'},{...globalQuery(),page:10001},{...globalQuery(),hospitalId},{...globalQuery(),type:'MEDICINE'}])assert.equal(searchQueryString(user,q),null);
});
test('global search uses exact protected GET, literal query and validated minimal results for tenant, platform and own patient',async()=>{
  for(const [role,type] of [['RECEPTIONIST','PATIENT'],['SUPER_ADMIN','DOCTOR'],['PATIENT','PATIENT'],['PHARMACIST','MEDICINE']]){
    const user=profile(role),q=globalQuery(type),result=globalPage(user,q);const {client,calls}=harness(path=>path==='/auth/refresh'?good(grant(role)):good({...result,secret:'discard',rows:result.rows.map(r=>({...r,private:'discard'}))}));
    assert.deepEqual(await client.globalSearch(user,q),result);assert.equal(calls.at(-1).path,'/search');assert.equal(calls.at(-1).headers.get('authorization'),'Bearer header.payload.signature');assert.deepEqual(Object.fromEntries(new URL(calls.at(-1).url).searchParams),{...q,page:'1'});assert.equal(calls.at(-1).init.method,'GET');
  }
});
test('global search rejects malformed, foreign, duplicate, changed category, and foreign patient results',async()=>{
  const {searchProjection}=await import('../lib/global-search.ts');const user=profile('PATIENT'),q=globalQuery(),raw=globalPage(user,q);
  for(const v of [{...raw,hospitalId:id},{...raw,type:'DOCTOR'},{...raw,search:'Other term'},{...raw,rows:[{...raw.rows[0],id:challengeId}]},{...raw,rows:[{...raw.rows[0],hospitalId:id}]},{...raw,rows:[{...raw.rows[0],detail:'bad\nvalue'}]},{...raw,total:2,rows:[...raw.rows,...raw.rows]},{...raw,rows:[]},{...raw,totalPages:2}])assert.equal(searchProjection(v,user,q),null);
});
test('global search rejects revoked grants and discards late responses after session invalidation',async()=>{
  const user=profile('RECEPTIONIST'),q=globalQuery();let enter,release;const started=new Promise(r=>{enter=r;}),blocked=new Promise(r=>{release=r;});const {client,calls}=harness(async path=>{if(path==='/auth/refresh')return good(grant('RECEPTIONIST'));enter();return blocked;});
  await assert.rejects(client.globalSearch(user,globalQuery('MEDICINE')),e=>e.code==='FORBIDDEN');assert.equal(calls.length,0);const pending=client.globalSearch(user,q);await started;client.invalidate();release(good(globalPage(user,q)));await assert.rejects(pending,e=>e.code==='SESSION_CHANGED');assert.equal(calls.filter(c=>c.path==='/search').length,1);
  const revoked=harness(path=>{assert.equal(path,'/auth/refresh');return good({...grant('RECEPTIONIST'),user:{...user,permissions:['GET /search']}});});await assert.rejects(revoked.client.globalSearch(user,q),e=>e.code==='FORBIDDEN');assert.equal(revoked.calls.filter(c=>c.path==='/search').length,0);
});
