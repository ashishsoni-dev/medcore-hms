// Live HTTP + restricted PostgreSQL + real Redis. All fixture DB writes roll back; Redis keys are scoped/removed.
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
const rollback = new Error('intentional rollback');
async function runAuthHttpCheck(transport = (base, path, options) => fetch(base + path, options)) {
  const config = {
    ...loadAuthConfig('development'),
    jwtSecret: randomBytes(32),
    csrfSecret: randomBytes(32),
    challengeSecret: randomBytes(32),
  };
  const db = createDatabaseClient(localConfig().app.toString());
  let redis;
  const cleanup = new Set();
  const creds = new RefreshCredentials(config.challengeSecret);
  let stage = 'startup';
  let app;
  const origin = config.allowedOrigin,
    ip = '127.0.0.1';
  for (const subject of [ip, '::ffff:' + ip])
    for (const bucket of ['api', 'auth'])
      cleanup.add(rateKey(config, bucket, subject));
  const email = `${randomUUID()}@example.invalid`,
    phone = '+12025550100',
    password = 'Fictional9!',
    newPassword = 'Replacement8!';
  const hospitalId = randomUUID(),
    pendingId = randomUUID();
  const marker = `HTTP fixture ${randomUUID()}`;
  try {
    redis = await connectAuthRedis(config);
    await db.$transaction(
      async (tx) => {
        const [connection] =
          await tx.$queryRaw`SELECT current_user AS username,current_database() AS db`;
        assert.ok(
          connection.username === 'medcore_app' && connection.db === 'medcore',
        );
        await tx.$executeRaw`INSERT INTO "Hospital" ("id","name","status","updatedAt") VALUES (${hospitalId}::uuid,${marker},'VERIFIED',now()),(${pendingId}::uuid,${marker + ' pending'},'PENDING',now())`;
        const database = {
          $transaction: async (work) => {
            await tx.$executeRaw`SAVEPOINT http_check`;
            try {
              const result = await work(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT http_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT http_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT http_check`;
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
        );
        for (const [purpose, contact] of [
          ['EMAIL_VERIFICATION', email],
          ['PHONE_VERIFICATION', phone],
          ['PASSWORD_RESET', email],
        ])
          cleanup.add(runtime.delivery.mailbox(purpose, contact));
        app = await createAuthApplication(runtime);
        await app.listen(0, '127.0.0.1');
        const base = await app.getUrl();
        const client = () => ({ cookies: new Map(), csrf: null, access: null });
        const a = client(),
          b = client();
        async function request(
          c,
          path,
          {
            method = 'GET',
            body,
            expected = 200,
            csrf = true,
            allowedOrigin = origin,
            raw,
            contentType = 'application/json',
            save = true,
          } = {},
        ) {
          const headers = { Origin: allowedOrigin };
          if (c.cookies.size)
            headers.Cookie = [...c.cookies]
              .map(([k, v]) => `${k}=${v}`)
              .join('; ');
          if (c.access) headers.Authorization = `Bearer ${c.access}`;
          if (csrf && c.csrf) headers['X-CSRF-Token'] = c.csrf;
          if (method !== 'GET') headers['Content-Type'] = contentType;
          const res = await transport(base, path, {
            method,
            headers,
            ...(method === 'GET'
              ? {}
              : { body: raw ?? JSON.stringify(body ?? {}) }),
          }, expected);
          const data = await res.json();
          assert.equal(res.status, expected);
          assert.equal(
            res.headers.get('access-control-allow-origin'),
            allowedOrigin === origin ? origin : null,
          );
          assert.equal(res.headers.get('cache-control'), 'no-store');
          assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
          if (save)
            for (const setCookie of res.headers.getSetCookie()) {
              const pair = setCookie.split(';')[0],
                i = pair.indexOf('='),
                key = pair.slice(0, i),
                value = pair.slice(i + 1);
              if (value) c.cookies.set(key, value);
              else c.cookies.delete(key);
              assert.ok(
                setCookie.includes('HttpOnly') &&
                  setCookie.includes('SameSite=Strict') &&
                  !setCookie.includes('Domain='),
              );
              if (key === 'medcore_refresh' && value) {
                const ref = creds.parse(value);
                assert.ok(ref);
                cleanup.add(sessionKey(ref.userId, ref.sessionId));
                cleanup.add(sessionEpochKey(ref.userId));
                assert.ok(!JSON.stringify(data).includes(value));
              }
            }
          return { data, res };
        }
        async function csrf(c) {
          const { data } = await request(c, '/csrf');
          c.csrf = data.data.csrfToken;
        }
        async function post(c, path, body, expected = 200) {
          return (await request(c, path, { method: 'POST', body, expected }))
            .data;
        }
        async function login(c, pw = password) {
          const reply = await post(c, '/auth/login', { email, password: pw });
          assert.equal(reply.data.status, 'AUTHENTICATED');
          c.access = reply.data.session.accessToken;
          assert.equal(reply.data.session.expiresIn, 900);
          await csrf(c);
          return reply.data.session.user;
        }
        stage = 'request protection';
        assert.deepEqual((await request(a, '/auth/google')).data.data, {
          enabled: false,
        });
        await request(a, '/auth/me', { expected: 401 });
        await request(a, '/dashboard', { expected: 401 });
        await request(a, '/csrf', {
          allowedOrigin: 'https://example.invalid',
          expected: 403,
        });
        await csrf(a);
        // Disabled OAuth deliberately returns 503. Capture its operational log,
        // and an ordinary denied request, without printing any response content.
        const failureLines = [];
        const originalError = console.error;
        try {
          console.error = (...args) => failureLines.push(args);
          await request(a, '/auth/me', { expected: 401 });
          const failure = await request(a, '/auth/google', {
            method: 'POST', body: { action: 'start' }, expected: 503,
          });
          assert.equal(failureLines.length, 1);
          assert.equal(failureLines[0].length, 1);
          const logged = JSON.parse(failureLines[0][0]);
          assert.deepEqual(Object.keys(logged).sort(), ['event', 'level', 'requestId', 'status', 'timestamp']);
          assert.equal(logged.event, 'HTTP_SERVER_ERROR');
          assert.equal(logged.level, 'error');
          assert.equal(logged.status, 503);
          assert.equal(logged.requestId, failure.res.headers.get('x-request-id'));
          assert.ok(Number.isFinite(Date.parse(logged.timestamp)));
        } finally {
          console.error = originalError;
        }
        console.log('PASS structured HTTP error log is correlated and contains only safe fields');
        await request(a, '/auth/login', {
          method: 'POST',
          body: { email, password },
          expected: 403,
          csrf: false,
        });
        await request(a, '/auth/login', {
          method: 'POST',
          body: { email, password },
          expected: 403,
          allowedOrigin: 'https://example.invalid',
        });
        await request(a, '/auth/login', {
          method: 'POST',
          body: { email, password },
          expected: 415,
          contentType: 'text/plain',
        });
        await request(a, '/auth/login', {
          method: 'POST',
          body: { email, password, role: 'SUPER_ADMIN' },
          expected: 400,
        });
        await request(a, '/auth/login', {
          method: 'POST',
          raw: '{invalid',
          expected: 400,
        });
        await request(a, '/auth/login', {
          method: 'POST',
          raw: JSON.stringify({ email: 'x'.repeat(17000), password }),
          expected: 413,
        });
        const hospitals = (
          await request(
            a,
            `/hospitals/public?search=${encodeURIComponent(marker)}`,
          )
        ).data;
        assert.equal(hospitals.meta.total, 1);
        assert.equal(hospitals.data[0].id, hospitalId);
        assert.deepEqual(Object.keys(hospitals.data[0]).sort(), [
          'city',
          'id',
          'name',
        ]);
        console.log(
          'PASS HTTP request protection, CSRF, strict input, CORS/headers and safe verified hospital list',
        );
        stage = 'registration';
        const fields = {
          name: 'Fictional HTTP Patient',
          email,
          phone,
          password,
          hospitalId,
          dateOfBirth: '2000-01-01',
          sex: 'unknown',
          consent: true,
        };
        await post(
          a,
          '/auth/register',
          { ...fields, hospitalId: pendingId },
          409,
        );
        const registration = await post(a, '/auth/register', fields, 201);
        assert.equal(registration.data.delivery, 'LOCAL_RESTRICTED');
        const mail = await runtime.delivery.read('EMAIL_VERIFICATION', email);
        assert.ok(mail && registration.data.challengeId === mail.challengeId);
        assert.ok(
          !('secret' in registration.data) && !('otp' in registration.data),
        );
        await post(a, '/auth/register', fields, 409);
        await post(a, '/auth/login', { email, password }, 429);
        assert.ok(!a.cookies.has('medcore_refresh'));
        await post(
          a,
          '/auth/verify-email',
          {
            action: 'verify',
            challengeId: mail.challengeId,
            otp: mail.secret === '000000' ? '111111' : '000000',
          },
          400,
        );
        await post(a, '/auth/verify-email', {
          action: 'verify',
          challengeId: mail.challengeId,
          otp: mail.secret,
        });
        await post(
          a,
          '/auth/verify-email',
          { action: 'verify', challengeId: mail.challengeId, otp: mail.secret },
          400,
        );
        const user = await login(a);
        assert.ok(
          user.role === 'PATIENT' &&
            user.hospitalId === hospitalId &&
            user.patientId &&
            user.emailVerified &&
            !('passwordHash' in user),
        );
        assert.equal((await request(a, '/auth/me')).data.data.id, user.id);
        const shell = (await request(a, '/dashboard')).data.data;
        assert.deepEqual(shell, {
          role: 'PATIENT',
          widgets: [
            { key: 'account', state: 'AVAILABLE' },
            { key: 'module-data', state: 'DEFERRED' },
          ],
        });
        assert.equal(
          (await post(a, '/auth/login', { email, password }, 409)).error.code,
          'SESSION_EXISTS',
        );
        console.log(
          'PASS authenticated dashboard shell and existing cookie prevents unintended account switch',
        );
        console.log(
          'PASS registration, local inbox, single-use verification, login and current-user projection',
        );
        stage = 'phone';
        await csrf(b);
        await post(b, '/auth/verify-phone', { action: 'request', phone }, 401);
        await post(
          a,
          '/auth/verify-phone',
          { action: 'request', phone: '+12025550101' },
          400,
        );
        const phoneChallenge = await post(a, '/auth/verify-phone', {
          action: 'request',
          phone,
        });
        const sms = await runtime.delivery.read('PHONE_VERIFICATION', phone);
        assert.ok(
          sms && sms.challengeId === phoneChallenge.data.challenge.challengeId,
        );
        await post(a, '/auth/verify-phone', {
          action: 'verify',
          challengeId: sms.challengeId,
          otp: sms.secret,
        });
        assert.equal(
          (await request(a, '/auth/me')).data.data.phoneVerified,
          true,
        );
        console.log(
          'PASS phone verification requires authenticated account and bound contact',
        );
        stage = 'rotation and reuse';
        const old = {
          cookies: new Map(a.cookies),
          csrf: a.csrf,
          access: a.access,
        };
        const next = await post(a, '/auth/refresh', {});
        assert.ok(next.data.accessToken);
        a.access = next.data.accessToken;
        assert.notEqual(
          a.cookies.get('medcore_refresh'),
          old.cookies.get('medcore_refresh'),
        );
        await post(old, '/auth/refresh', {}, 401);
        await request(a, '/auth/me', { expected: 401 });
        const [auditReuse] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "AuthSession" WHERE "userId"=${user.id}::uuid AND "reuseDetectedAt" IS NOT NULL AND "revokedAt" IS NOT NULL`;
        assert.equal(auditReuse.count, 1);
        a.cookies.clear();
        a.access = null;
        await csrf(a);
        await login(a);
        await login(b);
        console.log(
          'PASS refresh rotation and replay revoke only affected session, persistent metadata recorded',
        );
        stage = 'password recovery';
        const generic = await post(a, '/auth/forgot-password', {
          email: `${randomUUID()}@example.invalid`,
        });
        const actual = await post(a, '/auth/forgot-password', { email });
        assert.deepEqual(actual, generic);
        const recovery = await runtime.delivery.read('PASSWORD_RESET', email);
        assert.ok(recovery);
        const reset = {
          token: `${recovery.challengeId}.${recovery.secret}`,
          password: newPassword,
        };
        await post(a, '/auth/reset-password', reset);
        await request(a, '/auth/me', { expected: 401 });
        await request(b, '/auth/me', { expected: 401 });
        await post(a, '/auth/reset-password', reset, 400);
        a.cookies.clear();
        a.access = null;
        await csrf(a);
        await post(a, '/auth/login', { email, password }, 401);
        await login(a, newPassword);
        await tx.$executeRaw`UPDATE "Hospital" SET "status"='SUSPENDED',"updatedAt"=now() WHERE "id"=${hospitalId}::uuid`;
        await request(a, '/auth/me', { expected: 401 });
        await request(a, '/dashboard', { expected: 401 });
        await post(a, '/auth/refresh', {}, 401);
        await tx.$executeRaw`UPDATE "Hospital" SET "status"='VERIFIED',"updatedAt"=now() WHERE "id"=${hospitalId}::uuid`;
        a.cookies.clear();
        a.access = null;
        await csrf(a);
        await login(a, newPassword);
        await post(a, '/auth/logout', {});
        assert.ok(!a.cookies.has('medcore_refresh'));
        await request(a, '/auth/me', { expected: 401 });
        const [audits] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "AuditLog" WHERE "hospitalId"=${hospitalId}::uuid AND "requestId" IS NOT NULL AND "ipAddress" IS NOT NULL`;
        assert.ok(audits.count >= 12);
        console.log(
          'PASS generic recovery, all-device revocation, account/tenant revalidation, logout and transactional audit',
        );
        stage = 'rate limit';
        const authKey = rateKey(config, 'auth', ip);
        await redis.set(authKey, '100', { EX: 60 });
        const denied = await request(a, '/csrf', { expected: 429 });
        assert.ok(Number(denied.res.headers.get('retry-after')) > 0);
        console.log('PASS real HTTP rate-limit enforcement');
        throw rollback;
      },
      { timeout: 120000, maxWait: 10000 },
    );
    throw new Error('Missing intentional rollback');
  } catch (error) {
    if (error !== rollback) throw new Error(`Authentication HTTP check failed at ${stage}. No secrets logged.`);
  } finally {
    try {
      if (app) await app.close();
    } finally {
      try {
        if (redis?.isOpen && cleanup.size) await redis.del([...cleanup]);
      } finally {
        if (redis?.isOpen) redis.destroy();
        await db.$disconnect();
      }
    }
  }
  console.log('All HTTP checks passed; database fixtures rolled back.');
}
module.exports = { runAuthHttpCheck };
if (require.main === module) {
  runAuthHttpCheck().catch(error => {
    const safe = /^Authentication HTTP check failed at [a-z ]+\. No secrets logged\.$/i.test(error?.message ?? '');
    console.error(safe ? error.message : 'Authentication HTTP check failed. No secrets logged.');
    process.exitCode = 1;
  });
}
