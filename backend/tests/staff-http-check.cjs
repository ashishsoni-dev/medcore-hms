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
    marker = `Staff HTTP ${randomUUID()}`;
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
            await tx.$executeRaw`SAVEPOINT staff_check`;
            try {
              const result = await work(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT staff_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT staff_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT staff_check`;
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
            { name: 'Fictional Cardiology' },
            201,
          )
        ).data;
        const second = (
          await mutate(
            admin,
            routeA,
            'POST',
            { name: 'Fictional General Medicine' },
            201,
          )
        ).data;
        const other = (
          await mutate(foreign, routeB, 'POST', { name: 'Fictional Lab' }, 201)
        ).data;
        const staffInput = {
          name: 'Fictional Nurse',
          email: `${randomUUID()}@example.invalid`,
          role: 'NURSE',
          departmentIds: [first.id],
          labApprovalAllowed: false,
        };
        cleanup.add(
          runtime.delivery.mailbox('STAFF_INVITATION', staffInput.email),
        );
        cleanup.add(
          runtime.delivery.mailbox('PASSWORD_RESET', staffInput.email),
        );
        stage = 'scope and provisioning';
        await request(anonymous, '/staff', { expected: 401 });
        await request(nurse, '/staff', { expected: 403 });
        await request(admin, `/staff?hospitalId=${hospitalB}`, {
          expected: 404,
        });
        await mutate(platform, '/staff', 'POST', staffInput, 403);
        await mutate(nurse, '/staff', 'POST', staffInput, 403);
        await request(admin, '/staff', {
          method: 'POST',
          body: staffInput,
          expected: 403,
          csrf: false,
        });
        for (const extra of [
          { role: 'SUPER_ADMIN' },
          { role: 'HOSPITAL_ADMIN' },
          { role: 'PATIENT' },
          { hospitalId: hospitalB },
          { password: 'not-allowed' },
          { labApprovalAllowed: true },
          { active: true },
          { departmentIds: [first.id, first.id] },
        ])
          await mutate(
            admin,
            '/staff',
            'POST',
            { ...staffInput, ...extra },
            400,
          );
        await mutate(
          admin,
          '/staff',
          'POST',
          { ...staffInput, departmentIds: [other.id] },
          409,
        );
        const created = (await mutate(admin, '/staff', 'POST', staffInput, 201))
          .data;
        cleanup.add(sessionEpochKey(created.id));
        assert.deepEqual(created, {
          id: created.id,
          hospitalId: hospitalA,
          name: staffInput.name,
          email: staffInput.email,
          role: 'NURSE',
          active: false,
          phone: null,
          activation: 'UNACTIVATED',
          departmentIds: [first.id],
          departments: [{ id: first.id, name: first.name, active: true }],
          labApprovalAllowed: false,
        });
        const path = `/staff/${created.id}`;
        await mutate(foreign, path, 'PATCH', { active: true }, 404);
        await mutate(platform, path, 'PATCH', { active: true }, 403);
        await mutate(
          admin,
          `/staff/${admin.id}`,
          'PATCH',
          { active: false },
          404,
        );
        await mutate(admin, '/staff', 'POST', staffInput, 409);
        assert.deepEqual(
          (
            await request(
              platform,
              `/staff?hospitalId=${hospitalA}&role=NURSE&search=${encodeURIComponent(staffInput.email)}`,
            )
          ).data,
          [created],
        );
        assert.equal(
          (
            await request(
              foreign,
              `/staff?search=${encodeURIComponent(staffInput.email)}`,
            )
          ).data.length,
          0,
        );
        await request(admin, '/staff?page=1&page=2', { expected: 400 });
        const invitation = await runtime.delivery.read(
          'STAFF_INVITATION',
          staffInput.email,
        );
        assert.ok(invitation);
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
        const [stored] =
          await tx.$queryRaw`SELECT u."active",u."emailVerifiedAt",u."passwordHash",c."secretDigest" FROM "User" u JOIN "AuthChallenge" c ON c."userId"=u."id" WHERE c."id"=${invitation.challengeId}::uuid`;
        assert.equal(stored.active, false);
        assert.equal(stored.emailVerifiedAt, null);
        assert.match(stored.passwordHash, /^\$2[ab]\$12\$/);
        assert.notEqual(stored.secretDigest, invitation.secret);
        console.log(
          'PASS scoped staff directory, strict roles/CSRF, active department validation and private invitation',
        );
        stage = 'activation and dependency lock';
        const resetBody = (d) => ({
          token: `${d.challengeId}.${d.secret}`,
          password,
        });
        await mutate(
          anonymous,
          '/auth/login',
          'POST',
          { email: staffInput.email, password },
          401,
        );
        await mutate(anonymous, '/auth/forgot-password', 'POST', {
          email: staffInput.email,
        });
        assert.equal(
          await runtime.delivery.read('PASSWORD_RESET', staffInput.email),
          null,
        );
        await mutate(admin, `/departments/${first.id}`, 'PATCH', {
          active: false,
        });
        await mutate(
          anonymous,
          '/auth/reset-password',
          'POST',
          resetBody(invitation),
          400,
        );
        await mutate(admin, `/departments/${first.id}`, 'PATCH', {
          active: true,
        });
        await mutate(admin, path, 'PATCH', { active: false });
        await mutate(
          anonymous,
          '/auth/reset-password',
          'POST',
          resetBody(invitation),
          400,
        );
        await tx.$executeRaw`UPDATE "AuthChallenge" SET "createdAt"=clock_timestamp()-interval '61 seconds' WHERE "id"=${invitation.challengeId}::uuid`;
        assert.equal(
          (await mutate(admin, path, 'PATCH', { active: true })).data
            .activation,
          'UNACTIVATED',
        );
        const replacement = await runtime.delivery.read(
          'STAFF_INVITATION',
          staffInput.email,
        );
        assert.ok(
          replacement && replacement.challengeId !== invitation.challengeId,
        );
        await mutate(
          anonymous,
          '/auth/reset-password',
          'POST',
          resetBody(replacement),
        );
        await mutate(
          anonymous,
          '/auth/reset-password',
          'POST',
          resetBody(replacement),
          400,
        );
        const member = {
            ...client(),
            id: created.id,
            email: staffInput.email,
            tenant: hospitalA,
          },
          secondDevice = {
            ...client(),
            id: created.id,
            email: staffInput.email,
            tenant: hospitalA,
          };
        await login(member);
        await login(secondDevice);
        const profile = (await request(member, '/auth/me')).data;
        assert.equal(profile.role, 'NURSE');
        assert.equal(profile.hospitalId, hospitalA);
        assert.equal(profile.permissions.includes('lab:approve'), false);
        await mutate(
          admin,
          `/departments/${first.id}`,
          'PATCH',
          { active: false },
          409,
        );
        console.log(
          'PASS no login before invitation, inactive department denial, cancellation, reissue and single-use activation',
        );
        stage = 'access changes and durable revocation';
        await mutate(admin, path, 'PATCH', { role: 'LAB_TECHNICIAN' }, 409);
        await mutate(admin, path, 'PATCH', { labApprovalAllowed: true }, 409);
        await mutate(admin, path, 'PATCH', { departmentIds: [other.id] }, 409);
        const edited = (
          await mutate(admin, path, 'PATCH', {
            name: 'Updated Fictional Staff',
            departmentIds: [second.id],
          })
        ).data;
        assert.deepEqual(edited.departmentIds, [second.id]);
        assert.equal(edited.name, 'Updated Fictional Staff');
        await request(member, '/auth/me', { expected: 401 });
        await request(secondDevice, '/auth/me', { expected: 401 });
        await mutate(admin, `/departments/${first.id}`, 'PATCH', {
          active: false,
        });
        await mutate(admin, path, 'PATCH', { active: false });
        await mutate(
          anonymous,
          '/auth/login',
          'POST',
          { email: staffInput.email, password },
          401,
        );
        const changed = (
          await mutate(admin, path, 'PATCH', {
            role: 'LAB_TECHNICIAN',
            labApprovalAllowed: true,
          })
        ).data;
        assert.equal(changed.role, 'LAB_TECHNICIAN');
        assert.equal(changed.labApprovalAllowed, true);
        await mutate(admin, path, 'PATCH', { active: true });
        await request(member, '/auth/me', { expected: 401 });
        await mutate(secondDevice, '/auth/refresh', 'POST', {}, 401);
        const fresh = {
          ...client(),
          id: created.id,
          email: staffInput.email,
          tenant: hospitalA,
        };
        await login(fresh);
        const lab = (await request(fresh, '/auth/me')).data;
        assert.equal(lab.role, 'LAB_TECHNICIAN');
        assert.ok(lab.permissions.includes('lab:approve'));
        assert.ok(lab.permissions.includes('POST /lab-orders/:id/review'));
        await mutate(admin, path, 'PATCH', { labApprovalAllowed: false });
        await request(fresh, '/auth/me', { expected: 401 });
        const latest = {
          ...client(),
          id: created.id,
          email: staffInput.email,
          tenant: hospitalA,
        };
        await login(latest);
        assert.equal(
          (await request(latest, '/auth/me')).data.permissions.includes(
            'lab:approve',
          ),
          false,
        );
        const events =
          await tx.$queryRaw`SELECT "action","actorId" FROM "AuditLog" WHERE "hospitalId"=${hospitalA}::uuid AND "entityId"=${created.id} AND "entityType"='User'`;
        for (const action of [
          'STAFF_PROVISIONED',
          'STAFF_INVITATION_CANCELLED',
          'STAFF_INVITATION_REISSUED',
          'STAFF_ACCESS_UPDATED',
          'STAFF_DISABLED',
          'STAFF_ENABLED',
        ])
          assert.ok(
            events.some((e) => e.action === action && e.actorId === admin.id),
          );
        assert.ok(
          events.some(
            (e) => e.action === 'STAFF_ACTIVATED' && e.actorId === created.id,
          ),
        );
        await mutate(platform, `/hospitals/${hospitalA}/status`, 'PATCH', {
          status: 'SUSPENDED',
        });
        await request(latest, '/auth/me', { expected: 401 });
        await request(foreign, '/auth/me');
        await mutate(platform, `/hospitals/${hospitalA}/status`, 'PATCH', {
          status: 'VERIFIED',
        });
        await request(latest, '/auth/me', { expected: 401 });
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        console.log(
          'PASS reassignment, disable/enable, explicit senior lab grant, session revocation, audit and tenant suspension',
        );
        throw rollback;
      },
      { timeout: 120000, maxWait: 10000 },
    );
  } catch (error) {
    if (error !== rollback) {
      console.error(
        `Staff HTTP integration failed at ${stage}. No secrets logged.`,
      );
      process.exitCode = 1;
    } else
      console.log(
        'All staff HTTP checks passed; temporary database fixtures rolled back.',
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
  console.error('Staff HTTP integration failed. No secrets logged.');
  process.exitCode = 1;
});
