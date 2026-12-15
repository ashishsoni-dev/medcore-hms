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
    marker = `Hospital HTTP ${randomUUID()}`;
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
            await tx.$executeRaw`SAVEPOINT hospital_admin_check`;
            try {
              const result = await work(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT hospital_admin_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT hospital_admin_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT hospital_admin_check`;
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
        stage = 'provisioning validation';
        const target = (
          await mutate(platform, '/hospitals', 'POST', input, 201)
        ).data.id;
        const other = (
          await mutate(
            platform,
            '/hospitals',
            'POST',
            { ...input, name: marker + ' B' },
            201,
          )
        ).data.id;
        const adminInput = {
          name: 'Fictional Administrator',
          email: `${randomUUID()}@example.invalid`,
          phone: '+919876543210',
        };
        const inviteKey = runtime.delivery.mailbox(
          'STAFF_INVITATION',
          adminInput.email,
        );
        cleanup.add(inviteKey);
        cleanup.add(
          runtime.delivery.mailbox('PASSWORD_RESET', adminInput.email),
        );
        const adminPath = `/hospitals/${target}/admins`,
          detailPath = `/hospitals/${target}?adminPage=1`;
        await mutate(platform, adminPath, 'POST', adminInput, 409);
        await mutate(platform, `/hospitals/${target}/status`, 'PATCH', {
          status: 'VERIFIED',
        });
        await mutate(platform, `/hospitals/${other}/status`, 'PATCH', {
          status: 'VERIFIED',
        });
        const foreign = await fixture('HOSPITAL_ADMIN', other),
          doctor = await fixture('DOCTOR', target);
        await login(foreign);
        await login(doctor);
        await request(anonymous, detailPath, { expected: 401 });
        await request(foreign, `/hospitals/${other}?adminPage=1`, {
          expected: 403,
        });
        await request(doctor, detailPath, { expected: 403 });
        await mutate(
          foreign,
          `/hospitals/${other}/admins`,
          'POST',
          adminInput,
          403,
        );
        await mutate(doctor, adminPath, 'POST', adminInput, 403);
        await request(platform, adminPath, {
          method: 'POST',
          body: adminInput,
          expected: 403,
          csrf: false,
        });
        for (const extra of [
          { role: 'SUPER_ADMIN' },
          { hospitalId: other },
          { active: true },
          { password: 'not-allowed' },
        ])
          await mutate(
            platform,
            adminPath,
            'POST',
            { ...adminInput, ...extra },
            400,
          );
        await request(platform, detailPath + '&adminPage=2', { expected: 400 });
        const created = (
          await mutate(platform, adminPath, 'POST', adminInput, 201)
        ).data;
        assert.deepEqual(created, {
          id: created.id,
          hospitalId: target,
          ...adminInput,
          role: 'HOSPITAL_ADMIN',
          active: false,
          activation: 'UNACTIVATED',
        });
        const adminId = created.id,
          path = `${adminPath}/${adminId}`;
        await mutate(
          platform,
          `/hospitals/${other}/admins`,
          'POST',
          adminInput,
          409,
        );
        await mutate(
          platform,
          `/hospitals/${other}/admins/${adminId}`,
          'PATCH',
          { active: true },
          404,
        );
        await mutate(
          platform,
          `${adminPath}/${doctor.id}`,
          'PATCH',
          { active: false },
          404,
        );
        const detail = (await request(platform, detailPath)).data;
        assert.equal(detail.administrators.meta.total, 1);
        assert.deepEqual(detail.administrators.data, [created]);
        assert.equal(
          (
            await request(platform, `/hospitals/${other}?adminPage=1`)
          ).data.administrators.data.some((u) => u.id === adminId),
          false,
        );
        assert.equal(
          (await request(platform, `/hospitals/${target}`)).data.administrators,
          undefined,
        );
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
        const invitation = await runtime.delivery.read(
          'STAFF_INVITATION',
          adminInput.email,
        );
        assert.ok(invitation && invitation.purpose === 'STAFF_INVITATION');
        const [stored] =
          await tx.$queryRaw`SELECT u."active",u."emailVerifiedAt",u."passwordChangedAt",u."passwordHash",c."secretDigest",c."purpose"::text AS purpose FROM "User" u JOIN "AuthChallenge" c ON c."userId"=u."id" WHERE c."id"=${invitation.challengeId}::uuid`;
        assert.ok(
          !stored.active &&
            stored.emailVerifiedAt === null &&
            stored.passwordChangedAt === null &&
            /^\$2[ab]\$12\$/.test(stored.passwordHash) &&
            stored.secretDigest !== invitation.secret &&
            stored.purpose === 'STAFF_INVITATION',
        );
        console.log(
          'PASS platform-only provisioning, strict DTO, pending hospital restriction, private digest-only invitation and tenant-scoped directory',
        );
        stage = 'activation and cancellation';
        const resetBody = (d) => ({
          token: `${d.challengeId}.${d.secret}`,
          password,
        });
        await mutate(
          anonymous,
          '/auth/login',
          'POST',
          { email: adminInput.email, password },
          401,
        );
        const generic = (
          await mutate(anonymous, '/auth/forgot-password', 'POST', {
            email: adminInput.email,
          })
        ).data;
        assert.deepEqual(
          generic,
          (
            await mutate(anonymous, '/auth/forgot-password', 'POST', {
              email: `${randomUUID()}@example.invalid`,
            })
          ).data,
        );
        assert.equal(
          await runtime.delivery.read('PASSWORD_RESET', adminInput.email),
          null,
        );
        await mutate(platform, path, 'PATCH', { active: true }, 429);
        await mutate(platform, path, 'PATCH', { active: false });
        await mutate(
          anonymous,
          '/auth/reset-password',
          'POST',
          resetBody(invitation),
          400,
        );
        await tx.$executeRaw`UPDATE "AuthChallenge" SET "createdAt"=clock_timestamp()-interval '61 seconds' WHERE "id"=${invitation.challengeId}::uuid`;
        const reissued = (
          await mutate(platform, path, 'PATCH', { active: true })
        ).data;
        assert.equal(reissued.active, false);
        assert.equal(reissued.activation, 'UNACTIVATED');
        const replacement = await runtime.delivery.read(
          'STAFF_INVITATION',
          adminInput.email,
        );
        assert.ok(
          replacement && replacement.challengeId !== invitation.challengeId,
        );
        await mutate(
          anonymous,
          '/auth/reset-password',
          'POST',
          resetBody(invitation),
          400,
        );
        await mutate(
          anonymous,
          '/auth/reset-password',
          'POST',
          {
            token: `${replacement.challengeId}.${randomBytes(32).toString('base64url')}`,
            password,
          },
          400,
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
        const [activated] =
          await tx.$queryRaw`SELECT "active","emailVerifiedAt","passwordChangedAt" FROM "User" WHERE "id"=${adminId}::uuid`;
        assert.ok(
          activated.active &&
            activated.emailVerifiedAt &&
            activated.passwordChangedAt,
        );
        const admin = {
            ...client(),
            id: adminId,
            email: adminInput.email,
            tenant: target,
          },
          second = {
            ...client(),
            id: adminId,
            email: adminInput.email,
            tenant: target,
          };
        await login(admin);
        await login(second);
        const profile = (await request(admin, '/auth/me')).data;
        assert.equal(profile.role, 'HOSPITAL_ADMIN');
        assert.equal(profile.hospitalId, target);
        assert.equal(profile.emailVerified, true);
        await request(admin, detailPath, { expected: 403 });
        await request(admin, `/hospitals/${other}`, { expected: 404 });
        await mutate(
          admin,
          adminPath,
          'POST',
          { ...adminInput, email: `${randomUUID()}@example.invalid` },
          403,
        );
        console.log(
          'PASS no login before activation, generic recovery cannot activate, cancellation, cooldown, reissue, wrong token and single-use activation',
        );
        stage = 'editing and durable revocation';
        await tx.$executeRaw`UPDATE "User" SET "phoneVerifiedAt"=clock_timestamp() WHERE "id"=${adminId}::uuid`;
        const edited = (
          await mutate(platform, path, 'PATCH', {
            name: 'Updated Fictional Administrator',
            phone: '',
          })
        ).data;
        assert.equal(edited.phone, null);
        assert.equal(edited.name, 'Updated Fictional Administrator');
        assert.equal(edited.email, adminInput.email);
        const [phone] =
          await tx.$queryRaw`SELECT "phoneVerifiedAt" FROM "User" WHERE "id"=${adminId}::uuid`;
        assert.equal(phone.phoneVerifiedAt, null);
        await mutate(
          platform,
          path,
          'PATCH',
          { email: 'other@example.invalid' },
          400,
        );
        assert.equal(
          (await mutate(platform, path, 'PATCH', { active: false })).data
            .activation,
          'DISABLED',
        );
        const [revoked] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "AuthSession" WHERE "userId"=${adminId}::uuid AND "revokedAt" IS NOT NULL`;
        assert.equal(revoked.count, 2);
        await request(admin, '/auth/me', { expected: 401 });
        await request(second, '/auth/me', { expected: 401 });
        await request(foreign, '/auth/me');
        await mutate(
          anonymous,
          '/auth/login',
          'POST',
          { email: adminInput.email, password },
          401,
        );
        assert.equal(
          (await mutate(platform, path, 'PATCH', { active: true })).data
            .activation,
          'ACTIVE',
        );
        await request(admin, '/auth/me', { expected: 401 });
        await mutate(second, '/auth/refresh', 'POST', {}, 401);
        const fresh = {
          ...client(),
          id: adminId,
          email: adminInput.email,
          tenant: target,
        };
        await login(fresh);
        console.log(
          'PASS scoped profile editing, phone verification reset, device revocation, re-enable without old-session resurrection',
        );
        stage = 'hospital suspension and audit';
        const another = {
          ...adminInput,
          email: `${randomUUID()}@example.invalid`,
        };
        cleanup.add(
          runtime.delivery.mailbox('STAFF_INVITATION', another.email),
        );
        const awaiting = (
          await mutate(platform, adminPath, 'POST', another, 201)
        ).data;
        const oldInvite = await runtime.delivery.read(
          'STAFF_INVITATION',
          another.email,
        );
        assert.ok(oldInvite);
        await mutate(platform, `/hospitals/${target}/status`, 'PATCH', {
          status: 'SUSPENDED',
        });
        await mutate(
          platform,
          `${adminPath}/${awaiting.id}`,
          'PATCH',
          { active: true },
          409,
        );
        await mutate(
          anonymous,
          '/auth/reset-password',
          'POST',
          resetBody(oldInvite),
          400,
        );
        await mutate(platform, `/hospitals/${target}/status`, 'PATCH', {
          status: 'VERIFIED',
        });
        await mutate(
          anonymous,
          '/auth/reset-password',
          'POST',
          resetBody(oldInvite),
          400,
        );
        await request(fresh, '/auth/me', { expected: 401 });
        await request(foreign, '/auth/me');
        const events =
          await tx.$queryRaw`SELECT "action","actorId" FROM "AuditLog" WHERE "hospitalId"=${target}::uuid AND "entityId"=${adminId} AND "entityType"='User'`;
        for (const action of [
          'HOSPITAL_ADMIN_PROVISIONED',
          'HOSPITAL_ADMIN_INVITATION_CANCELLED',
          'HOSPITAL_ADMIN_INVITATION_REISSUED',
          'HOSPITAL_ADMIN_UPDATED',
          'HOSPITAL_ADMIN_DISABLED',
          'HOSPITAL_ADMIN_ENABLED',
        ])
          assert.ok(
            events.some(
              (e) => e.action === action && e.actorId === platform.id,
            ),
          );
        assert.ok(
          events.some(
            (e) =>
              e.action === 'HOSPITAL_ADMIN_ACTIVATED' && e.actorId === adminId,
          ),
        );
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        console.log(
          'PASS hospital suspension cancels invitations, tenant isolation, immutable activation audit and database constraints',
        );
        throw rollback;
      },
      { timeout: 120000, maxWait: 10000 },
    );
  } catch (error) {
    if (error !== rollback) {
      console.error(
        `Hospital administrator HTTP integration failed at ${stage}. No secrets logged.`,
      );
      process.exitCode = 1;
    } else
      console.log(
        'All hospital administrator HTTP checks passed; temporary database fixtures rolled back.',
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
  console.error(
    'Hospital administrator HTTP integration failed. No secrets logged.',
  );
  process.exitCode = 1;
});
