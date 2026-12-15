// Run only against the configured local database. All database fixtures roll back.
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
async function main() {
  const config = {
    ...loadAuthConfig('development'),
    jwtSecret: randomBytes(32),
    csrfSecret: randomBytes(32),
    challengeSecret: randomBytes(32),
  };
  const redis = await connectAuthRedis(config);
  const db = createDatabaseClient(localConfig().app.toString());
  const cleanup = new Set();
  const creds = new RefreshCredentials(config.challengeSecret);
  let app,
    stage = 'startup';
  const password = 'FictionalIntegrationOnly9!',
    marker = `Audit HTTP ${randomUUID()}`;
  const address = {
    line1: 'Fictional Demo Address',
    city: 'Demo City',
    state: 'Demo State',
    postalCode: '000000',
    country: 'India',
  };
  const input = { name: marker, address };
  const origin = config.allowedOrigin;
  for (const subject of ['127.0.0.1', '::ffff:127.0.0.1'])
    for (const bucket of ['api', 'auth'])
      cleanup.add(rateKey(config, bucket, subject));
  try {
    await db.$transaction(
      async (tx) => {
        const [connection] =
          await tx.$queryRaw`SELECT current_user AS username,current_database() AS db`;
        assert.deepEqual(connection, {
          username: 'medcore_app',
          db: 'medcore',
        });
        const database = {
          $transaction: async (work) => {
            await tx.$executeRaw`SAVEPOINT audit_check`;
            try {
              const result = await work(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT audit_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT audit_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT audit_check`;
              throw error;
            }
          },
        };
        const encoded = await hashPassword(password);
        const runtime = new AuthRuntime(
          config,
          database,
          redis,
          encoded,
          async () => {},
        );
        app = await createAuthApplication(runtime);
        await app.listen(0, '127.0.0.1');
        const base = await app.getUrl();
        const client = () => ({ cookies: new Map(), csrf: null, access: null });
        async function request(
          c,
          path,
          {
            method = 'GET',
            body,
            expected = 200,
            csrf = true,
            allowedOrigin = origin,
            extra = {},
          } = {},
        ) {
          const headers = { Origin: allowedOrigin, ...extra };
          if (c.cookies.size)
            headers.Cookie = [...c.cookies]
              .map(([k, v]) => `${k}=${v}`)
              .join('; ');
          if (c.access) headers.Authorization = `Bearer ${c.access}`;
          if (csrf && c.csrf) headers['X-CSRF-Token'] = c.csrf;
          if (method !== 'GET') headers['Content-Type'] = 'application/json';
          const res = await fetch(base + path, {
            method,
            headers,
            ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
          });
          assert.equal(
            res.status,
            expected,
            `${method} ${path.replace(/\/[^/]+\?/, '/resource?').split('?')[0]}`,
          );
          assert.equal(res.headers.get('cache-control'), 'no-store');
          const data = await res.json();
          for (const setCookie of res.headers.getSetCookie()) {
            const pair = setCookie.split(';')[0],
              i = pair.indexOf('='),
              key = pair.slice(0, i),
              value = pair.slice(i + 1);
            if (value) c.cookies.set(key, value);
            else c.cookies.delete(key);
            if (key === 'medcore_refresh' && value) {
              const ref = creds.parse(value);
              assert.ok(ref);
              cleanup.add(sessionKey(ref.userId, ref.sessionId));
              cleanup.add(sessionEpochKey(ref.userId));
            }
          }
          return data;
        }
        async function csrf(c) {
          c.csrf = (await request(c, '/csrf')).data.csrfToken;
        }
        async function mutate(c, path, method, body, expected = 200) {
          await csrf(c);
          return request(c, path, { method, body, expected });
        }
        async function fixture(role, tenant) {
          const id = randomUUID(),
            email = `${randomUUID()}@example.invalid`;
          await tx.$executeRaw`INSERT INTO "User" ("id","name","email","roleCode","active","emailVerifiedAt","passwordHash","updatedAt") VALUES (${id}::uuid,${'Fictional ' + role},${email},${role}::"RoleCode",true,clock_timestamp(),${encoded},clock_timestamp())`;
          if (tenant)
            await tx.$executeRaw`INSERT INTO "HospitalMembership" ("userId","hospitalId","updatedAt") VALUES (${id}::uuid,${tenant}::uuid,clock_timestamp())`;
          return { ...client(), id, email, tenant };
        }
        async function login(c) {
          const r = await mutate(c, '/auth/login', 'POST', {
            email: c.email,
            password,
          });
          assert.equal(r.data.status, 'AUTHENTICATED');
          c.access = r.data.session.accessToken;
          assert.equal(r.data.session.user.id, c.id);
        }
        const anonymous = client(),
          platform = await fixture('SUPER_ADMIN', null);
        await login(platform);
        stage = 'setup';
        const hospitalA = (
          await mutate(platform, '/hospitals', 'POST', input, 201)
        ).data.id;
        const hospitalB = (
          await mutate(
            platform,
            '/hospitals',
            'POST',
            { ...input, name: marker + ' B' },
            201,
          )
        ).data.id;
        await mutate(platform, `/hospitals/${hospitalA}/status`, 'PATCH', {
          status: 'VERIFIED',
        });
        await mutate(platform, `/hospitals/${hospitalB}/status`, 'PATCH', {
          status: 'VERIFIED',
        });
        const admin = await fixture('HOSPITAL_ADMIN', hospitalA),
          foreign = await fixture('HOSPITAL_ADMIN', hospitalB),
          nurse = await fixture('NURSE', hospitalA);
        for (const c of [admin, foreign, nurse]) await login(c);
        const routeA = `/hospitals/${hospitalA}/departments`,
          routeB = `/hospitals/${hospitalB}/departments`;
        const first = (
          await mutate(
            admin,
            routeA,
            'POST',
            { name: 'Fictional Activity Department' },
            201,
          )
        ).data;
        const other = (
          await mutate(
            foreign,
            routeB,
            'POST',
            { name: 'Fictional Other Department' },
            201,
          )
        ).data;
        await mutate(admin, `/departments/${first.id}`, 'PATCH', {
          consultationFee: '300.50',
        });
        stage = 'read scope and query validation';
        const route = '/audit-logs';
        await request(anonymous, route, { expected: 401 });
        await request(nurse, `${route}?hospitalId=${hospitalA}`, {
          expected: 403,
        });
        await request(platform, route, { expected: 404 });
        await request(platform, `${route}?hospitalId=${randomUUID()}`, {
          expected: 404,
        });
        await request(admin, `${route}?hospitalId=${hospitalB}`, {
          expected: 404,
        });
        for (const suffix of [
          '?limit=101',
          '?page=0',
          '?page=1&page=2',
          '?from=2026-02-29',
          '?from=2026-12-12&to=2026-12-11',
          '?hospitalId=bad',
          '?metadata=true',
        ])
          await request(admin, route + suffix, { expected: 400 });
        const own = await request(admin, route);
        assert.equal(own.data.length, 4);
        assert.equal(own.meta.total, 4);
        assert.ok(own.data.every((event) => event.hospitalId === hospitalA));
        assert.ok(
          own.data.some(
            (event) =>
              event.action === 'DEPARTMENT_CREATED' &&
              event.actorId === admin.id &&
              event.entityId === first.id &&
              event.actorName === 'Fictional HOSPITAL_ADMIN',
          ),
        );
        assert.ok(
          own.data.some(
            (event) =>
              event.action === 'DEPARTMENT_UPDATED' &&
              event.entityId === first.id,
          ),
        );
        assert.ok(
          own.data.some(
            (event) =>
              event.action === 'HOSPITAL_VERIFIED' &&
              event.actorId === platform.id,
          ),
        );
        assert.deepEqual(
          (await request(platform, `${route}?hospitalId=${hospitalA}`)).data,
          own.data,
        );
        const otherEvents = (
          await request(platform, `${route}?hospitalId=${hospitalB}`)
        ).data;
        assert.ok(otherEvents.every((event) => event.hospitalId === hospitalB));
        assert.ok(otherEvents.some((event) => event.entityId === other.id));
        assert.ok(!otherEvents.some((event) => event.entityId === first.id));
        console.log(
          'PASS administrator-only access, explicit platform hospital scope, tenant isolation and real administrative writes',
        );
        stage = 'safe projection and UTC date boundaries';
        const before = randomUUID(),
          tieA = randomUUID(),
          tieB = randomUUID(),
          after = randomUUID();
        async function auditFixture(
          id,
          date,
          action = 'DEPARTMENT_UPDATED',
          entityType = 'Department',
          entityId = first.id,
        ) {
          await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","createdAt","metadata","ipAddress","requestId") VALUES (${id}::uuid,${hospitalA}::uuid,${admin.id}::uuid,${action},${entityType},${entityId},${new Date(date)},${JSON.stringify({ privateTestMarker: 'not exposed' })}::jsonb,'127.0.0.1',${randomUUID()})`;
        }
        await auditFixture(before, '2024-02-28T23:59:59.999Z');
        await auditFixture(tieA, '2024-02-29T23:59:59.999Z');
        await auditFixture(tieB, '2024-02-29T23:59:59.999Z');
        await auditFixture(after, '2024-03-01T00:00:00.000Z');
        await auditFixture(
          randomUUID(),
          '2024-02-29T12:00:00.000Z',
          'AUTH_REFRESH',
          'AuthSession',
        );
        await auditFixture(
          randomUUID(),
          '2024-02-29T12:00:00.000Z',
          'DEPARTMENT_UPDATED',
          'AuthChallenge',
        );
        await auditFixture(
          randomUUID(),
          '2024-02-29T12:00:00.000Z',
          'DEPARTMENT_UPDATED',
          'Department',
          'not-a-resource-id',
        );
        const dateRoute = `${route}?from=2024-02-29&to=2024-02-29&limit=1`;
        const page1 = await request(admin, dateRoute + '&page=1'),
          page2 = await request(admin, dateRoute + '&page=2'),
          page3 = await request(admin, dateRoute + '&page=3');
        const order = [tieA, tieB].sort().reverse();
        assert.deepEqual(page1.meta, {
          page: 1,
          limit: 1,
          total: 2,
          totalPages: 2,
        });
        assert.deepEqual(page2.meta, {
          page: 2,
          limit: 1,
          total: 2,
          totalPages: 2,
        });
        assert.deepEqual([page1.data[0].id, page2.data[0].id], order);
        assert.deepEqual(page3.data, []);
        for (const event of [...own.data, ...page1.data, ...page2.data]) {
          assert.deepEqual(
            Object.keys(event).sort(),
            [
              'id',
              'hospitalId',
              'actorId',
              'actorName',
              'action',
              'entityType',
              'entityId',
              'timestamp',
            ].sort(),
          );
          assert.equal(
            new Date(event.timestamp).toISOString(),
            event.timestamp,
          );
        }
        assert.equal(page1.data[0].timestamp, '2024-02-29T23:59:59.999Z');
        assert.equal(
          (await request(admin, `${route}?from=2020-01-01&to=2020-01-01`)).meta
            .total,
          0,
        );
        console.log(
          'PASS read-only safe projection, strict allowlist, UTC day boundaries, deterministic pagination and empty state',
        );
        stage = 'live tenant suspension';
        await mutate(platform, `/hospitals/${hospitalA}/status`, 'PATCH', {
          status: 'SUSPENDED',
        });
        await request(admin, route, { expected: 401 });
        const suspended = await request(
          platform,
          `${route}?hospitalId=${hospitalA}`,
        );
        assert.ok(
          suspended.data.some((event) => event.action === 'HOSPITAL_SUSPENDED'),
        );
        assert.ok(
          (await request(foreign, route)).data.every(
            (event) => event.hospitalId === hospitalB,
          ),
        );
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        console.log(
          'PASS live revocation, suspended-hospital platform history and unaffected tenant',
        );
        throw rollback;
      },
      { timeout: 120000, maxWait: 10000 },
    );
  } catch (error) {
    if (error !== rollback) {
      console.error(
        `Audit HTTP integration failed at ${stage}. No secrets logged.`,
      );
      process.exitCode = 1;
    } else
      console.log(
        'All audit HTTP checks passed; temporary database fixtures rolled back.',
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
  console.error('Audit HTTP integration failed. No secrets logged.');
  process.exitCode = 1;
});
