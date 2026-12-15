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
    marker = `Department HTTP ${randomUUID()}`;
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
            await tx.$executeRaw`SAVEPOINT department_check`;
            try {
              const result = await work(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT department_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT department_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT department_check`;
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
            { name: marker + ' B', address },
            201,
          )
        ).data.id;
        const routeA = `/hospitals/${hospitalA}/departments`,
          routeB = `/hospitals/${hospitalB}/departments`;
        await mutate(platform, routeA, 'POST', { name: 'Demo' }, 409);
        await mutate(platform, `/hospitals/${hospitalA}/status`, 'PATCH', {
          status: 'VERIFIED',
        });
        await mutate(platform, `/hospitals/${hospitalB}/status`, 'PATCH', {
          status: 'VERIFIED',
        });
        const admin = await fixture('HOSPITAL_ADMIN', hospitalA),
          foreign = await fixture('HOSPITAL_ADMIN', hospitalB),
          nurse = await fixture('NURSE', hospitalA);
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        for (const c of [admin, foreign, nurse]) await login(c);
        stage = 'role scope and validation';
        await request(anonymous, routeA, { expected: 401 });
        await request(foreign, routeA, { expected: 404 });
        await request(admin, routeB, { expected: 404 });
        await mutate(admin, routeB, 'POST', { name: 'Forbidden' }, 404);
        await mutate(nurse, routeA, 'POST', { name: 'Forbidden' }, 403);
        await request(admin, routeA + '?page=1&page=2', { expected: 400 });
        await request(admin, routeA + '?active=yes', { expected: 400 });
        await request(admin, routeA + '?hospitalId=' + hospitalB, {
          expected: 400,
        });
        await request(admin, routeA, {
          method: 'POST',
          body: { name: 'No CSRF' },
          expected: 403,
          csrf: false,
        });
        await mutate(
          admin,
          routeA,
          'POST',
          { name: 'No', hospitalId: hospitalB },
          400,
        );
        await mutate(
          admin,
          routeA,
          'POST',
          { name: 'No', consultationFee: 5 },
          400,
        );
        await mutate(
          admin,
          routeA,
          'POST',
          { name: 'No', consultationFee: '1.123' },
          400,
        );
        const first = (
          await mutate(
            admin,
            routeA,
            'POST',
            { name: 'Fictional Cardiology', consultationFee: '500.5' },
            201,
          )
        ).data;
        assert.deepEqual(first, {
          id: first.id,
          hospitalId: hospitalA,
          name: 'Fictional Cardiology',
          active: true,
          consultationFee: '500.50',
        });
        await mutate(
          platform,
          routeA,
          'POST',
          { name: 'fictional cardiology' },
          409,
        );
        const second = (
          await mutate(
            platform,
            routeA,
            'POST',
            { name: 'Fictional General Medicine' },
            201,
          )
        ).data;
        const independent = (
          await mutate(foreign, routeB, 'POST', { name: first.name }, 201)
        ).data;
        assert.equal(independent.hospitalId, hospitalB);
        assert.equal(independent.consultationFee, '0.00');
        const page = await request(
          nurse,
          routeA + '?limit=1&page=2&search=Fictional&active=true',
        );
        assert.equal(page.meta.total, 2);
        assert.equal(page.meta.totalPages, 2);
        assert.equal(page.data[0].id, second.id);
        assert.deepEqual((await request(platform, routeB)).data, [independent]);
        console.log(
          'PASS role scope, CSRF, strict decimal validation, tenant-specific duplicate names and pagination',
        );
        stage = 'edit and dependency protection';
        const editPath = `/departments/${first.id}`;
        await mutate(platform, editPath, 'PATCH', { name: 'No' }, 403);
        await mutate(nurse, editPath, 'PATCH', { active: false }, 403);
        await mutate(foreign, editPath, 'PATCH', { active: false }, 404);
        await mutate(
          admin,
          editPath,
          'PATCH',
          { name: second.name.toLowerCase() },
          409,
        );
        await mutate(admin, editPath, 'PATCH', { hospitalId: hospitalB }, 400);
        const updated = (
          await mutate(admin, editPath, 'PATCH', {
            name: 'Fictional Heart Care',
            consultationFee: '625.75',
          })
        ).data;
        assert.equal(updated.consultationFee, '625.75');
        assert.equal(updated.name, 'Fictional Heart Care');
        const assignment = randomUUID();
        await tx.$executeRaw`INSERT INTO "StaffDepartment" ("id","hospitalId","userId","departmentId","updatedAt") VALUES (${assignment}::uuid,${hospitalA}::uuid,${nurse.id}::uuid,${first.id}::uuid,clock_timestamp())`;
        const denied = await mutate(
          admin,
          editPath,
          'PATCH',
          { active: false },
          409,
        );
        assert.equal(denied.error.code, 'DEPARTMENT_IN_USE');
        await tx.$executeRaw`DELETE FROM "StaffDepartment" WHERE "id"=${assignment}::uuid`;
        assert.equal(
          (await mutate(admin, editPath, 'PATCH', { active: false })).data
            .active,
          false,
        );
        assert.deepEqual(
          (await request(admin, routeA + '?active=false')).data.map(
            (d) => d.id,
          ),
          [first.id],
        );
        assert.equal(
          (await mutate(admin, editPath, 'PATCH', { active: true })).data
            .active,
          true,
        );
        await mutate(admin, editPath, 'PATCH', { active: true });
        const events =
          await tx.$queryRaw`SELECT "action",count(*)::int AS count FROM "AuditLog" WHERE "hospitalId"=${hospitalA}::uuid AND "entityType"='Department' AND "entityId"=${first.id} GROUP BY "action"`;
        assert.deepEqual(
          Object.fromEntries(events.map((row) => [row.action, row.count])),
          {
            DEPARTMENT_CREATED: 1,
            DEPARTMENT_UPDATED: 1,
            DEPARTMENT_DEACTIVATED: 1,
            DEPARTMENT_REACTIVATED: 1,
          },
        );
        await mutate(platform, `/hospitals/${hospitalA}/status`, 'PATCH', {
          status: 'SUSPENDED',
        });
        await request(admin, routeA, { expected: 401 });
        await mutate(platform, routeA, 'POST', { name: 'No' }, 409);
        await request(foreign, routeB);
        console.log(
          'PASS own-hospital edit, dependency guard, soft deactivation, reactivation, durable audit and suspension isolation',
        );
        throw rollback;
      },
      { timeout: 120000, maxWait: 10000 },
    );
  } catch (error) {
    if (error !== rollback) {
      console.error(
        `Department HTTP integration failed at ${stage}. No secrets logged.`,
      );
      process.exitCode = 1;
    } else
      console.log(
        'All department HTTP checks passed; temporary database fixtures rolled back.',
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
  console.error('Department HTTP integration failed. No secrets logged.');
  process.exitCode = 1;
});
