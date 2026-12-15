// Real Nest/Passport JWT, PostgreSQL and Redis. All fixture rows roll back. Never modifies existing accounts.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Controller, Get } = require('@nestjs/common');
const { AppModule } = require('../dist/app.module.js');
const { Roles } = require('../dist/auth/roles.guard.js');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const {
  bootstrapInitialAdmin,
  INITIAL_ADMIN_EMAIL,
} = require('../dist/auth/bootstrap-admin.js');
const { localConfig } = require('../prisma/local-db.cjs');
const { createDatabaseClient } = require('../dist/database/client.js');
const { loadAuthConfig } = require('../dist/auth/auth-env.js');
const { connectAuthRedis, rateKey } = require('../dist/auth/auth-redis.js');
const { AuthRuntime } = require('../dist/auth/auth-runtime.js');
const { createAuthApplication } = require('../dist/auth/http-application.js');
const { hashPassword, verifyPassword } = require('../dist/auth/password.js');
const {
  sessionKey,
  sessionEpochKey,
} = require('../dist/auth/session-store.js');
const { RefreshCredentials } = require('../dist/auth/refresh-credential.js');
const rollback = new Error('intentional rollback');
// These policy probes exist ONLY in this test's temporary Nest module.
class GuardProbe {
  platform() {
    return { allowed: true };
  }
  lab() {
    return { allowed: true };
  }
  unclassified() {
    return { allowed: true };
  }
}
Controller('rbac-test')(GuardProbe);
for (const [name, permission] of [
  ['platform', 'GET /hospitals'],
  ['lab', 'POST /lab-orders/:id/review'],
  ['unclassified', null],
]) {
  const descriptor = Object.getOwnPropertyDescriptor(
    GuardProbe.prototype,
    name,
  );
  Get(name)(GuardProbe.prototype, name, descriptor);
  if (permission) Roles(permission)(GuardProbe.prototype, name, descriptor);
}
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
  const credentials = new RefreshCredentials(config.challengeSecret);
  let app,
    stage = 'startup';
  const password = 'FictionalIntegrationOnly9!',
    hospitalId = randomUUID(),
    otherHospital = randomUUID(),
    actors = new Map();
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
            await tx.$executeRaw`SAVEPOINT rbac_check`;
            try {
              const result = await work(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT rbac_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT rbac_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT rbac_check`;
              throw error;
            }
          },
        };
        stage = 'bootstrap';
        const [prior] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "User" WHERE "roleCode"='SUPER_ADMIN'`;
        const [collision] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "User" WHERE "email"=${INITIAL_ADMIN_EMAIL}`;
        const result = await bootstrapInitialAdmin(
          database,
          'development',
          password,
          hashPassword,
        );
        assert.equal(
          result,
          prior.count
            ? 'already-exists'
            : collision.count
              ? 'email-conflict'
              : 'created',
        );
        if (result === 'created') {
          const [created] =
            await tx.$queryRaw`SELECT u."id",u."active",u."roleCode"::text AS role,u."passwordHash",u."emailVerifiedAt",m."hospitalId" FROM "User" u LEFT JOIN "HospitalMembership" m ON m."userId"=u."id" WHERE u."email"=${INITIAL_ADMIN_EMAIL}`;
          assert.ok(
            created.active &&
              created.emailVerifiedAt &&
              created.hospitalId === null &&
              created.role === 'SUPER_ADMIN' &&
              (await verifyPassword(password, created.passwordHash)),
          );
          const [audit] =
            await tx.$queryRaw`SELECT count(*)::int AS count FROM "AuditLog" WHERE "actorId"=${created.id}::uuid AND "action"='AUTH_LOCAL_ADMIN_BOOTSTRAP'`;
          assert.equal(audit.count, 1);
          assert.equal(
            await bootstrapInitialAdmin(
              database,
              'development',
              'AnotherFictionalOnly8!',
              hashPassword,
            ),
            'already-exists',
          );
          const [same] =
            await tx.$queryRaw`SELECT "passwordHash" FROM "User" WHERE "id"=${created.id}::uuid`;
          assert.equal(same.passwordHash, created.passwordHash);
        }
        const competitor = createDatabaseClient(localConfig().app.toString());
        try {
          const [lock] =
            await competitor.$queryRaw`SELECT pg_try_advisory_xact_lock(714803921, 1) AS acquired`;
          assert.equal(lock.acquired, false);
        } finally {
          await competitor.$disconnect();
        }
        console.log(
          'PASS local bootstrap policy, exclusive database lock, first-account checks and no overwrite (fixture transaction only)',
        );
        stage = 'fixture identities';
        await tx.$executeRaw`INSERT INTO "Hospital" ("id","name","status","updatedAt") VALUES (${hospitalId}::uuid,${'RBAC fictional ' + hospitalId},'VERIFIED',now()),(${otherHospital}::uuid,${'RBAC fictional ' + otherHospital},'VERIFIED',now())`;
        const encoded = await hashPassword(password);
        const runtime = new AuthRuntime(
          config,
          database,
          redis,
          encoded,
          async () => {},
        );
        async function fixture(role, tenant = hospitalId, lab = false) {
          const email = `${randomUUID()}@example.invalid`;
          let id = randomUUID();
          if (role === 'PATIENT') {
            const challenges = runtime.accounts.challenges({
              ip: '127.0.0.1',
              requestId: randomUUID(),
            });
            const delivery = await challenges.register({
              name: 'RBAC Fictional Patient',
              email,
              password,
              hospitalId: tenant,
              dateOfBirth: '2000-01-01',
              sex: 'unknown',
              consent: true,
            });
            assert.ok(
              delivery &&
                (await challenges.verifyEmail(
                  delivery.challengeId,
                  delivery.secret,
                )),
            );
            const [row] =
              await tx.$queryRaw`SELECT "id" FROM "User" WHERE "email"=${email}`;
            id = row.id;
          } else {
            await tx.$executeRaw`INSERT INTO "User" ("id","name","email","roleCode","active","emailVerifiedAt","passwordHash","updatedAt") VALUES (${id}::uuid,${'RBAC Fictional ' + role},${email},${role}::"RoleCode",true,now(),${encoded},now())`;
            if (role !== 'SUPER_ADMIN')
              await tx.$executeRaw`INSERT INTO "HospitalMembership" ("userId","hospitalId","labApprovalAllowed","updatedAt") VALUES (${id}::uuid,${tenant}::uuid,${lab},now())`;
          }
          return {
            id,
            email,
            role,
            tenant: role === 'SUPER_ADMIN' ? null : tenant,
            lab,
            cookies: new Map(),
            access: null,
          };
        }
        for (const role of ROLES) actors.set(role, await fixture(role));
        const other = await fixture('NURSE', otherHospital),
          senior = await fixture('LAB_TECHNICIAN', hospitalId, true);
        // Exercise the deferred membership constraints before the rollback-only transaction ends.
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        // Add test-only guard probes without altering the production module or exposing new routes.
        const original = AppModule.withAuth;
        AppModule.withAuth = (value) => {
          const module = original.call(AppModule, value);
          return {
            ...module,
            controllers: [...module.controllers, GuardProbe],
          };
        };
        try {
          app = await createAuthApplication(runtime);
        } finally {
          AppModule.withAuth = original;
        }
        await app.listen(0, '127.0.0.1');
        const base = await app.getUrl();
        const anonymous = { cookies: new Map(), access: null };
        async function request(
          actor,
          path,
          { body, expected = 200, csrf, headers: extra = {} } = {},
        ) {
          const headers = { Origin: config.allowedOrigin, ...extra };
          if (actor.cookies.size)
            headers.Cookie = [...actor.cookies]
              .map(([k, v]) => `${k}=${v}`)
              .join('; ');
          if (actor.access) headers.Authorization = `Bearer ${actor.access}`;
          if (csrf) headers['X-CSRF-Token'] = csrf;
          if (body !== undefined) headers['Content-Type'] = 'application/json';
          const res = await fetch(base + path, {
            headers,
            method: body === undefined ? 'GET' : 'POST',
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          assert.equal(res.status, expected);
          assert.equal(res.headers.get('cache-control'), 'no-store');
          for (const setCookie of res.headers.getSetCookie()) {
            const pair = setCookie.split(';')[0],
              i = pair.indexOf('='),
              name = pair.slice(0, i),
              value = pair.slice(i + 1);
            if (value) actor.cookies.set(name, value);
            else actor.cookies.delete(name);
            if (name === 'medcore_refresh' && value) {
              const ref = credentials.parse(value);
              assert.ok(ref);
              cleanup.add(sessionKey(ref.userId, ref.sessionId));
              cleanup.add(sessionEpochKey(ref.userId));
            }
          }
          return await res.json();
        }
        async function login(actor) {
          const token = (await request(actor, '/csrf')).data.csrfToken;
          const reply = await request(actor, '/auth/login', {
            body: { email: actor.email, password },
            csrf: token,
          });
          assert.equal(reply.data.status, 'AUTHENTICATED');
          actor.access = reply.data.session.accessToken;
          assert.equal(reply.data.session.user.id, actor.id);
          assert.equal(reply.data.session.user.hospitalId, actor.tenant);
          assert.deepEqual(
            reply.data.session.user.permissions,
            roleGrants(actor.role, actor.lab),
          );
        }
        stage = 'live Passport and default deny';
        await request(anonymous, '/health');
        await request(anonymous, '/auth/me', { expected: 401 });
        await request(anonymous, '/rbac-test/platform', { expected: 401 });
        await request(anonymous, '/rbac-test/unclassified', { expected: 403 });
        for (const actor of [...actors.values(), other, senior])
          await login(actor);
        for (const actor of actors.values()) {
          const me = (await request(actor, '/auth/me')).data;
          assert.equal(me.role, actor.role);
          const dashboard = (await request(actor, '/dashboard')).data;
          assert.equal(dashboard.role, actor.role);
          const self = (await request(actor, `/users/${actor.id}`)).data;
          assert.deepEqual(Object.keys(self).sort(), [
            'active',
            'email',
            'hospitalId',
            'id',
            'name',
            'role',
          ]);
          assert.equal(self.id, actor.id);
          assert.equal(self.role, actor.role);
          await request(actor, '/rbac-test/platform', {
            expected: actor.role === 'SUPER_ADMIN' ? 200 : 403,
          });
          await request(actor, '/rbac-test/lab', { expected: 403 });
          await request(actor, '/rbac-test/unclassified', { expected: 403 });
        }
        await request(senior, '/rbac-test/lab');
        console.log(
          'PASS all nine role sessions, Passport JWT guard, explicit platform grant, senior lab grant and unclassified route denial',
        );
        stage = 'scope and projection';
        const platform = actors.get('SUPER_ADMIN'),
          admin = actors.get('HOSPITAL_ADMIN'),
          doctor = actors.get('DOCTOR'),
          patient = actors.get('PATIENT');
        for (const target of [doctor, other])
          assert.equal(
            (await request(platform, `/users/${target.id}`)).data.id,
            target.id,
          );
        assert.equal(
          (await request(admin, `/users/${doctor.id}`)).data.hospitalId,
          hospitalId,
        );
        await request(admin, `/users/${other.id}`, {
          expected: 404,
          headers: { 'X-Hospital-Id': otherHospital, 'X-Role': 'SUPER_ADMIN' },
        });
        for (const actor of [platform, admin, doctor])
          await request(actor, `/users/${patient.id}`, { expected: 404 });
        for (const actor of actors.values())
          if (!['SUPER_ADMIN', 'HOSPITAL_ADMIN', 'DOCTOR'].includes(actor.role))
            await request(actor, `/users/${doctor.id}`, { expected: 404 });
        await request(doctor, `/users/${other.id}`, { expected: 404 });
        await request(admin, `/users/${platform.id}`, { expected: 404 });
        await request(admin, `/users/${randomUUID()}`, { expected: 404 });
        await request(admin, '/users/not-a-uuid', { expected: 400 });
        console.log(
          'PASS self and explicit administrative projections; cross-tenant, patient directory and missing-record denial',
        );
        stage = 'revalidation';
        await tx.$executeRaw`UPDATE "HospitalMembership" SET "labApprovalAllowed"=false,"updatedAt"=now() WHERE "userId"=${senior.id}::uuid`;
        await request(senior, '/rbac-test/lab', { expected: 403 });
        await tx.$executeRaw`UPDATE "User" SET "active"=false,"updatedAt"=now() WHERE "id"=${doctor.id}::uuid`;
        await request(doctor, '/auth/me', { expected: 401 });
        await request(doctor, `/users/${doctor.id}`, { expected: 401 });
        await tx.$executeRaw`UPDATE "Hospital" SET "status"='SUSPENDED',"updatedAt"=now() WHERE "id"=${hospitalId}::uuid`;
        await request(admin, '/dashboard', { expected: 401 });
        await request(patient, '/auth/me', { expected: 401 });
        await request(other, '/auth/me');
        await request(platform, '/auth/me');
        await runtime.sessions.revokeAll(other.id);
        await request(other, '/auth/me', { expected: 401 });
        console.log(
          'PASS live role grant changes, inactive accounts, suspended hospitals and Redis revocation fail closed',
        );
        throw rollback;
      },
      { timeout: 120000, maxWait: 10000 },
    );
  } catch (error) {
    if (error !== rollback) {
      console.error(
        `RBAC integration check failed at ${stage}. No secrets logged.`,
      );
      process.exitCode = 1;
    } else
      console.log(
        'All RBAC HTTP checks passed; database fixtures rolled back.',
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
  console.error('RBAC integration check failed. No secrets logged.');
  process.exitCode = 1;
});
