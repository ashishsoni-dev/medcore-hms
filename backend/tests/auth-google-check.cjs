// Real Nest HTTP, Passport, restricted PostgreSQL and Redis; Google provider is explicitly mocked.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { localConfig } = require('../prisma/local-db.cjs');
const { createDatabaseClient } = require('../dist/database/client.js');
const { loadAuthConfig } = require('../dist/auth/auth-env.js');
const { connectAuthRedis, rateKey } = require('../dist/auth/auth-redis.js');
const { AuthRuntime } = require('../dist/auth/auth-runtime.js');
const { createAuthApplication } = require('../dist/auth/http-application.js');
const { hashPassword } = require('../dist/auth/password.js');
const {
  sessionKey,
  sessionEpochKey,
} = require('../dist/auth/session-store.js');
const { RefreshCredentials } = require('../dist/auth/refresh-credential.js');
const {
  parseGoogleConfig,
  digest,
  identityFromClaims,
} = require('../dist/auth/google-policy.js');
const { googleFlowKey } = require('../dist/auth/google-flow.js');
const { newOpaqueSecret } = require('../dist/auth/auth-secrets.js');
const rollback = new Error('intentional rollback');
async function main() {
  const config = {
    ...loadAuthConfig('development'),
    jwtSecret: randomBytes(32),
    csrfSecret: randomBytes(32),
    challengeSecret: randomBytes(32),
  };
  const google = parseGoogleConfig('development', {
    AUTH_GOOGLE_CLIENT_ID: 'fictional-123456.apps.googleusercontent.com',
    AUTH_GOOGLE_CLIENT_SECRET: 'fictional-not-a-real-secret',
    AUTH_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:3001/auth/google/callback',
  });
  const redis = await connectAuthRedis(config);
  const db = createDatabaseClient(localConfig().app.toString());
  const cleanup = new Set();
  const creds = new RefreshCredentials(config.challengeSecret);
  let app,
    stage = 'startup';
  for (const subject of ['127.0.0.1', '::ffff:127.0.0.1'])
    for (const bucket of ['api', 'auth'])
      cleanup.add(rateKey(config, bucket, subject));
  const email = `${randomUUID()}@example.invalid`,
    otherEmail = `${randomUUID()}@example.invalid`,
    password = 'Fictional9!',
    replacement = 'Replacement8!',
    hospitalId = randomUUID(),
    otherHospital = randomUUID(),
    subject = randomUUID(),
    otherSubject = randomUUID();
  const mockCodes = new Map();
  let calls = 0;
  try {
    await db.$transaction(
      async (tx) => {
        const [connection] =
          await tx.$queryRaw`SELECT current_user AS username,current_database() AS db`;
        assert.ok(
          connection.username === 'medcore_app' && connection.db === 'medcore',
        );
        await tx.$executeRaw`INSERT INTO "Hospital" ("id","name","status","updatedAt") VALUES (${hospitalId}::uuid,${'OAuth fictional ' + hospitalId},'VERIFIED',now()),(${otherHospital}::uuid,${'OAuth fictional ' + otherHospital},'VERIFIED',now())`;
        const database = {
          $transaction: async (work) => {
            await tx.$executeRaw`SAVEPOINT google_check`;
            try {
              const result = await work(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT google_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT google_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT google_check`;
              throw error;
            }
          },
        };
        const runtime = new AuthRuntime(
          config,
          database,
          redis,
          await hashPassword('Dummy-test1!'),
          async () => {},
          google,
          async (code, verifier, nonce) => {
            calls++;
            const issued = mockCodes.get(code);
            mockCodes.delete(code);
            if (
              !issued ||
              digest(verifier) !== issued.challenge ||
              nonce !== issued.nonce
            )
              return null;
            const now = Math.floor(Date.now() / 1000);
            return identityFromClaims(
              {
                iss: 'https://accounts.google.com',
                aud: google.clientId,
                nonce,
                email_verified: true,
                email: issued.email,
                sub: issued.subject,
                iat: now - 1,
                exp: now + 300,
              },
              google,
              nonce,
              now,
            );
          },
        );
        const challenge = runtime.accounts.challenges({
          ip: '127.0.0.1',
          requestId: randomUUID(),
        });
        for (const [address, hospital] of [
          [email, hospitalId],
          [otherEmail, otherHospital],
        ]) {
          const reg = await challenge.register({
            name: 'Fictional Google Patient',
            email: address,
            password,
            hospitalId: hospital,
            dateOfBirth: '2000-01-01',
            sex: 'unknown',
            consent: true,
          });
          assert.ok(reg);
          assert.ok(await challenge.verifyEmail(reg.challengeId, reg.secret));
        }
        const [user] =
          await tx.$queryRaw`SELECT "id" FROM "User" WHERE "email"=${email}`;
        const [other] =
          await tx.$queryRaw`SELECT "id" FROM "User" WHERE "email"=${otherEmail}`;
        assert.ok(user && other);
        app = await createAuthApplication(runtime);
        await app.listen(0, '127.0.0.1');
        const base = await app.getUrl();
        const browser = () => ({ cookies: new Map(), access: null });
        async function req(
          c,
          path,
          { body, expected = 200, csrf, origin = config.allowedOrigin } = {},
        ) {
          const headers = { Origin: origin };
          if (c.cookies.size)
            headers.Cookie = [...c.cookies]
              .map(([k, v]) => `${k}=${v}`)
              .join('; ');
          if (c.access) headers.Authorization = `Bearer ${c.access}`;
          if (csrf) headers['X-CSRF-Token'] = csrf;
          if (body !== undefined) headers['Content-Type'] = 'application/json';
          const res = await fetch(base + path, {
            headers,
            method: body === undefined ? 'GET' : 'POST',
            redirect: 'manual',
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          assert.equal(res.status, expected);
          assert.equal(res.headers.get('cache-control'), 'no-store');
          for (const value of res.headers.getSetCookie()) {
            const pair = value.split(';')[0],
              i = pair.indexOf('='),
              name = pair.slice(0, i),
              secret = pair.slice(i + 1);
            if (secret) c.cookies.set(name, secret);
            else c.cookies.delete(name);
            assert.ok(value.includes('HttpOnly') && !value.includes('Domain='));
            assert.ok(
              value.includes(
                name === 'medcore_google' ? 'SameSite=Lax' : 'SameSite=Strict',
              ),
            );
            if (name === 'medcore_google' && secret)
              for (const kind of ['pending', 'ready'])
                cleanup.add(googleFlowKey(config, secret, kind));
            if (name === 'medcore_refresh' && secret) {
              const ref = creds.parse(secret);
              assert.ok(ref);
              cleanup.add(sessionKey(ref.userId, ref.sessionId));
              cleanup.add(sessionEpochKey(ref.userId));
            }
          }
          return expected === 303 ? res : await res.json();
        }
        async function post(c, body, expected = 200) {
          const { data } = await req(c, '/csrf');
          return req(c, '/auth/google', {
            body,
            expected,
            csrf: data.csrfToken,
          });
        }
        async function begin(
          c,
          body,
          claimEmail = email,
          claimSubject = subject,
        ) {
          const response = await post(c, body);
          const url = new URL(response.data.authorizationUrl);
          const code = randomUUID();
          mockCodes.set(code, {
            nonce: url.searchParams.get('nonce'),
            challenge: url.searchParams.get('code_challenge'),
            email: claimEmail,
            subject: claimSubject,
          });
          return { state: url.searchParams.get('state'), code };
        }
        async function callback(c, params, expected) {
          const res = await req(
            c,
            `/auth/google/callback?${new URLSearchParams(params)}`,
            { expected: 303 },
          );
          assert.equal(
            res.headers.get('location'),
            `${config.allowedOrigin}/login?reason=${expected}`,
          );
          assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
        }
        async function accept(c, expectedUser) {
          const response = await post(c, { action: 'complete' });
          const session = response.data.session;
          assert.equal(session.user.id, expectedUser);
          assert.equal(session.user.role, 'PATIENT');
          assert.equal(session.expiresIn, 900);
          assert.ok(
            c.cookies.has('medcore_refresh') &&
              !c.cookies.has('medcore_google'),
          );
          c.access = session.accessToken;
          const me = await req(c, '/auth/me');
          assert.equal(me.data.id, expectedUser);
          return session.user;
        }
        async function logout(c) {
          const { data } = await req(c, '/csrf');
          await req(c, '/auth/logout', { body: {}, csrf: data.csrfToken });
          c.access = null;
          assert.ok(!c.cookies.has('medcore_refresh'));
        }
        const a = browser(),
          b = browser();
        stage = 'state and request protection';
        assert.deepEqual((await req(a, '/auth/google')).data, {
          enabled: true,
        });
        await req(a, '/auth/google', {
          body: { action: 'start' },
          expected: 403,
        });
        await post(a, { action: 'start', role: 'SUPER_ADMIN' }, 400);
        let p = await begin(a, { action: 'start' });
        await callback(b, p, 'google-failed');
        await callback(a, { ...p, state: newOpaqueSecret() }, 'google-failed');
        assert.equal(calls, 0);
        await callback(a, p, 'google-ready');
        assert.equal(calls, 1);
        await callback(a, p, 'google-failed');
        assert.equal(calls, 1);
        await post(a, { action: 'complete' }, 401);
        assert.ok(!a.cookies.has('medcore_refresh'));
        await post(a, { action: 'complete' }, 400);
        console.log(
          'PASS Passport callback state, browser binding, CSRF, replay and no auto-link by email',
        );
        stage = 'credential linking';
        await post(
          a,
          { action: 'link', email, password: 'WrongPassword9!' },
          401,
        );
        p = await begin(
          a,
          { action: 'link', email, password },
          otherEmail,
          subject,
        );
        await callback(a, p, 'google-ready');
        await post(a, { action: 'complete' }, 401);
        p = await begin(a, { action: 'link', email, password });
        await callback(a, p, 'google-ready');
        const profile = await accept(a, user.id);
        assert.equal(profile.hospitalId, hospitalId);
        await post(a, { action: 'start' }, 409);
        await logout(a);
        const [linked] =
          await tx.$queryRaw`SELECT "userId" FROM "AuthIdentity" WHERE "provider"='GOOGLE' AND "providerSubject"=${subject}`;
        assert.equal(linked.userId, user.id);
        console.log(
          'PASS explicit verified credential linking and existing-session protection',
        );
        stage = 'immutable identity and conflict';
        p = await begin(b, { action: 'start' });
        await callback(b, p, 'google-ready');
        await accept(b, user.id);
        await logout(b);
        p = await begin(
          b,
          { action: 'link', email: otherEmail, password },
          otherEmail,
          subject,
        );
        await callback(b, p, 'google-ready');
        await post(b, { action: 'complete' }, 401);
        p = await begin(
          b,
          { action: 'link', email, password },
          email,
          otherSubject,
        );
        await callback(b, p, 'google-ready');
        await post(b, { action: 'complete' }, 401);
        p = await begin(b, { action: 'start' }, otherEmail, subject);
        await callback(b, p, 'google-ready');
        await post(b, { action: 'complete' }, 401);
        console.log(
          'PASS subject uniqueness, immutable identity, matching email and cross-tenant isolation',
        );
        stage = 'account revalidation';
        p = await begin(
          b,
          { action: 'link', email: otherEmail, password },
          otherEmail,
          otherSubject,
        );
        await callback(b, p, 'google-ready');
        const changedHash = await hashPassword(replacement);
        await tx.$executeRaw`UPDATE "User" SET "passwordHash"=${changedHash},"passwordChangedAt"=now(),"updatedAt"=now() WHERE "id"=${other.id}::uuid`;
        await post(b, { action: 'complete' }, 401);
        p = await begin(a, { action: 'start' });
        await callback(a, p, 'google-ready');
        await tx.$executeRaw`UPDATE "Hospital" SET "status"='SUSPENDED',"updatedAt"=now() WHERE "id"=${hospitalId}::uuid`;
        await post(a, { action: 'complete' }, 401);
        await tx.$executeRaw`UPDATE "Hospital" SET "status"='VERIFIED',"updatedAt"=now() WHERE "id"=${hospitalId}::uuid`;
        p = await begin(a, { action: 'start' });
        await callback(a, p, 'google-ready');
        await tx.$executeRaw`UPDATE "User" SET "active"=false,"updatedAt"=now() WHERE "id"=${user.id}::uuid`;
        await post(a, { action: 'complete' }, 401);
        await tx.$executeRaw`UPDATE "User" SET "active"=true,"updatedAt"=now() WHERE "id"=${user.id}::uuid`;
        const [audit] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "AuditLog" WHERE "actorId"=${user.id}::uuid AND "action" IN ('AUTH_GOOGLE_LINK','AUTH_GOOGLE_LOGIN')`;
        assert.equal(audit.count, 3);
        const [identities] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "AuthIdentity" WHERE "userId" IN (${user.id}::uuid,${other.id}::uuid)`;
        assert.equal(identities.count, 1);
        console.log(
          'PASS password-change invalidation, suspended tenant and disabled account denial, audit consistency',
        );
        throw rollback;
      },
      { timeout: 120000, maxWait: 10000 },
    );
  } catch (error) {
    if (error !== rollback) {
      console.error(
        `Google OAuth integration check failed at ${stage}. No secrets logged.`,
      );
      process.exitCode = 1;
    } else
      console.log(
        'All Google OAuth HTTP checks passed with fictional provider; database fixtures rolled back.',
      );
  } finally {
    try {
      if (app) await app.close();
    } finally {
      try {
        if (cleanup.size) await redis.del([...cleanup]);
      } finally {
        if (redis.isOpen) redis.destroy();
        await db.$disconnect();
      }
    }
  }
}
main().catch(() => {
  console.error('Google OAuth integration check failed. No secrets logged.');
  process.exitCode = 1;
});
