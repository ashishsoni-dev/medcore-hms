const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { newOpaqueSecret } = require('../dist/auth/auth-secrets.js');
const {
  parseGoogleConfig,
  googleAction,
  googleAuthorizationUrl,
  identityFromClaims,
  callbackParams,
  digest,
} = require('../dist/auth/google-policy.js');
const {
  GoogleFlow,
  googleCookie,
  googleFlowKey,
  hasRefreshCookie,
} = require('../dist/auth/google-flow.js');
const env = {
  AUTH_GOOGLE_CLIENT_ID: 'fictional-123456.apps.googleusercontent.com',
  AUTH_GOOGLE_CLIENT_SECRET: 'fictional-not-a-real-secret',
  AUTH_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:3001/auth/google/callback',
};
const config = parseGoogleConfig('development', env);
const auth = { mode: 'development', challengeSecret: randomBytes(32) };
const identity = {
  subject: 'fictionalGoogleSubject',
  email: 'demo@example.invalid',
};
function memoryRedis() {
  let now = 0;
  const rows = new Map();
  return {
    rows,
    advance(seconds) {
      now += seconds;
    },
    async eval(script, { keys: [key], arguments: args }) {
      let row = rows.get(key);
      if (row && row.expires <= now) {
        rows.delete(key);
        row = undefined;
      }
      if (script.includes("'SET'")) {
        if (row) return null;
        rows.set(key, { value: args[0], expires: now + Number(args[1]) });
        return 'OK';
      }
      if (!row) return null;
      if (script.includes('x.state') && JSON.parse(row.value).state !== args[0])
        return null;
      rows.delete(key);
      return row.value;
    },
  };
}
function flowHarness(provider = async () => identity) {
  const redis = memoryRedis();
  return { redis, flow: new GoogleFlow(redis, auth, config, provider) };
}
const headers = (flow) => ({
  cookie: googleCookie(auth, flow, 300).split(';')[0],
});
function query(started, code = 'fictional-code') {
  return {
    state: new URL(started.authorizationUrl).searchParams.get('state'),
    code,
  };
}
test('OAuth remains disabled with no credentials; incomplete, insecure and non-canonical callback configuration fails closed', () => {
  assert.equal(parseGoogleConfig('development', {}), null);
  assert.throws(() =>
    parseGoogleConfig('development', {
      AUTH_GOOGLE_CLIENT_ID: env.AUTH_GOOGLE_CLIENT_ID,
    }),
  );
  for (const redirect of [
    'http://localhost:3001/auth/google/callback',
    'http://127.0.0.1:3001/auth/google/callback?x=1',
    'http://127.0.0.1:3001/auth/google/callback#x',
    'https://example.invalid/auth/google/callback',
  ])
    assert.throws(() =>
      parseGoogleConfig('development', {
        ...env,
        AUTH_GOOGLE_REDIRECT_URI: redirect,
      }),
    );
  assert.throws(() => parseGoogleConfig('production', env));
  assert.ok(
    parseGoogleConfig('production', {
      ...env,
      AUTH_GOOGLE_REDIRECT_URI:
        'https://api.example.invalid/auth/google/callback',
    }),
  );
});
test('only strict start/link/complete actions and unambiguous provider callback parameters are accepted', () => {
  assert.deepEqual(googleAction({ action: 'start' }), { action: 'start' });
  assert.deepEqual(
    googleAction({
      action: 'link',
      email: ' DEMO@example.invalid ',
      password: 'Fictional9!',
    }),
    { action: 'link', email: 'demo@example.invalid', password: 'Fictional9!' },
  );
  for (const bad of [
    { action: 'start', role: 'SUPER_ADMIN' },
    {
      action: 'link',
      email: identity.email,
      password: 'x',
      userId: randomUUID(),
    },
    { action: 'complete', subject: 'attacker' },
    { action: 'link', email: identity.email, password: 'x'.repeat(73) },
    null,
  ])
    assert.equal(googleAction(bad), null);
  const state = newOpaqueSecret();
  assert.deepEqual(callbackParams({ state, error: 'access_denied' }), {
    state,
    code: null,
  });
  for (const bad of [
    { state: [state], code: 'ok' },
    { state, code: ['ok'] },
    { state, code: 'ok', error: 'no' },
    { state, code: 'x&y' },
  ])
    assert.equal(callbackParams(bad), null);
});
test('authorization uses only openid/email scope, exact redirect and SHA256 PKCE; no credential or proof leaks to Google URL', () => {
  const p = {
    state: newOpaqueSecret(),
    nonce: newOpaqueSecret(),
    verifier: newOpaqueSecret(),
    link: { userId: randomUUID(), proof: newOpaqueSecret() },
  };
  const url = new URL(googleAuthorizationUrl(config, p));
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.pathname, '/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('scope'), 'openid email');
  assert.equal(url.searchParams.get('redirect_uri'), config.redirectUri);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('code_challenge'), digest(p.verifier));
  for (const secret of [
    p.verifier,
    p.link.proof,
    p.link.userId,
    config.clientSecret,
  ])
    assert.ok(!url.href.includes(secret));
});
test('identity claims require exact issuer, client, nonce, time, verified email and immutable subject', () => {
  const nonce = newOpaqueSecret(),
    now = 100000;
  const claims = {
    iss: 'https://accounts.google.com',
    aud: config.clientId,
    azp: config.clientId,
    nonce,
    email_verified: true,
    email: identity.email,
    sub: identity.subject,
    iat: now - 1,
    exp: now + 300,
  };
  assert.deepEqual(identityFromClaims(claims, config, nonce, now), identity);
  for (const bad of [
    { iss: 'https://other.invalid' },
    { aud: 'other' },
    { azp: 'other' },
    { nonce: newOpaqueSecret() },
    { email_verified: 'true' },
    { exp: now },
    { iat: now - 601 },
    { iat: now + 61 },
    { sub: '' },
    { email: 'bad' },
  ])
    assert.equal(
      identityFromClaims({ ...claims, ...bad }, config, nonce, now),
      null,
    );
});
test('OAuth uses a dedicated short-lived host-only Lax cookie; session cookies are not weakened', () => {
  const id = newOpaqueSecret();
  assert.match(
    googleCookie(auth, id, 300),
    /^medcore_google=.*; Path=\/; Max-Age=300; HttpOnly; SameSite=Lax$/,
  );
  assert.match(
    googleCookie({ ...auth, mode: 'production' }, id, 120),
    /^__Host-medcore_google=.*SameSite=Lax; Secure$/,
  );
  assert.throws(() => googleCookie(auth, 'x; evil', 300));
  assert.throws(() => googleCookie(auth, id, 301));
  assert.ok(
    hasRefreshCookie(auth, {
      cookie: 'medcore_refresh=bad; medcore_refresh=duplicate',
    }),
  );
  assert.ok(!hasRefreshCookie(auth, headers(id)));
});
test('callback is bound to browser and exact state, consumed atomically, and uses saved PKCE verifier and nonce', async () => {
  let providerCalls = 0;
  const { redis, flow } = flowHarness(async (code, verifier, nonce) => {
    providerCalls++;
    assert.equal(code, 'fictional-code');
    assert.equal(
      digest(verifier),
      new URL(started.authorizationUrl).searchParams.get('code_challenge'),
    );
    assert.equal(
      nonce,
      new URL(started.authorizationUrl).searchParams.get('nonce'),
    );
    return identity;
  });
  const started = await flow.start(null);
  const pending = JSON.parse(
    redis.rows.get(googleFlowKey(auth, started.flow, 'pending')).value,
  );
  assert.equal(pending.state, digest(query(started).state));
  assert.equal(
    await flow.callback(headers(newOpaqueSecret()), query(started)),
    false,
  );
  assert.equal(
    await flow.callback(headers(started.flow), {
      ...query(started),
      state: newOpaqueSecret(),
    }),
    false,
  );
  assert.equal(providerCalls, 0);
  const callbacks = await Promise.all([
    flow.callback(headers(started.flow), query(started)),
    flow.callback(headers(started.flow), query(started)),
  ]);
  assert.equal(callbacks.filter(Boolean).length, 1);
  assert.equal(providerCalls, 1);
  assert.equal(await flow.complete(headers(newOpaqueSecret())), null);
  assert.equal(
    await flow.complete({
      cookie: headers(started.flow).cookie + '; medcore_refresh=existing',
    }),
    null,
  );
  const results = await Promise.all([
    flow.complete(headers(started.flow)),
    flow.complete(headers(started.flow)),
  ]);
  assert.deepEqual(results.filter(Boolean), [{ identity, link: null }]);
  assert.equal(redis.rows.size, 0);
});
test('denial, expiry, provider failure and completion expiry cannot issue a session', async () => {
  const { redis, flow } = flowHarness();
  let started = await flow.start(null);
  assert.equal(
    await flow.callback(headers(started.flow), {
      state: query(started).state,
      error: 'access_denied',
    }),
    false,
  );
  assert.equal(
    await flow.callback(headers(started.flow), query(started)),
    false,
  );
  started = await flow.start(null);
  redis.advance(300);
  assert.equal(
    await flow.callback(headers(started.flow), query(started)),
    false,
  );
  started = await flow.start(null);
  assert.equal(
    await flow.callback(headers(started.flow), query(started)),
    true,
  );
  redis.advance(120);
  assert.equal(await flow.complete(headers(started.flow)), null);
  const failure = flowHarness(async () => null);
  const failed = await failure.flow.start(null);
  assert.equal(
    await failure.flow.callback(headers(failed.flow), query(failed)),
    false,
  );
  assert.equal(await failure.flow.complete(headers(failed.flow)), null);
});
test('explicit link proof remains server-only and bound to the single-use flow; Redis errors fail closed', async () => {
  const { flow } = flowHarness();
  const link = { userId: randomUUID(), proof: newOpaqueSecret() };
  const started = await flow.start(link);
  assert.ok(!started.authorizationUrl.includes(link.proof));
  assert.equal(
    await flow.callback(headers(started.flow), query(started)),
    true,
  );
  assert.deepEqual(await flow.complete(headers(started.flow)), {
    identity,
    link,
  });
  const unavailable = new GoogleFlow(
    {
      eval: async () => {
        throw Error('unavailable');
      },
    },
    auth,
    config,
    async () => identity,
  );
  await assert.rejects(unavailable.start(null));
  await assert.rejects(
    unavailable.callback(headers(started.flow), query(started)),
  );
  await assert.rejects(unavailable.complete(headers(started.flow)));
});
