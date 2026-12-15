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
    marker = `Doctor HTTP ${randomUUID()}`;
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
            await tx.$executeRaw`SAVEPOINT doctor_check`;
            try {
              const result = await work(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT doctor_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT doctor_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT doctor_check`;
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
        const doctor = await fixture('DOCTOR', hospitalA),
          foreignDoctor = await fixture('DOCTOR', hospitalB);
        for (const c of [admin, foreign, nurse, doctor, foreignDoctor])
          await login(c);
        const patientEmail = `${randomUUID()}@example.invalid`;
        const patientChallenge = await runtime.accounts
          .challenges({ ip: '127.0.0.1', requestId: randomUUID() })
          .register({
            name: 'Fictional Patient',
            email: patientEmail,
            password,
            hospitalId: hospitalA,
            dateOfBirth: '2000-01-01',
            sex: 'unknown',
            consent: true,
          });
        assert.ok(
          patientChallenge &&
            (await runtime.accounts
              .challenges({ ip: '127.0.0.1', requestId: randomUUID() })
              .verifyEmail(
                patientChallenge.challengeId,
                patientChallenge.secret,
              )),
        );
        const [patientUser] =
          await tx.$queryRaw`SELECT "id" FROM "User" WHERE "email"=${patientEmail}`;
        const patient = {
          ...client(),
          id: patientUser.id,
          email: patientEmail,
          tenant: hospitalA,
        };
        await login(patient);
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
        await mutate(admin, `/staff/${doctor.id}`, 'PATCH', {
          departmentIds: [first.id, second.id],
        });
        await mutate(foreign, `/staff/${foreignDoctor.id}`, 'PATCH', {
          departmentIds: [other.id],
        });
        await request(doctor, '/auth/me', { expected: 401 });
        const preProfileDoctor = {
          ...client(),
          id: doctor.id,
          email: doctor.email,
          tenant: hospitalA,
        };
        await login(preProfileDoctor);
        assert.equal(
          (await request(preProfileDoctor, '/auth/me')).data.doctorId,
          undefined,
        );
        const doctorBody = {
          userId: doctor.id,
          specialisation: 'Fictional Cardiology',
          departmentIds: [first.id],
          consultationFee: '625.75',
        };
        stage = 'scope, strict profile validation and creation';
        await request(anonymous, '/doctors', { expected: 401 });
        await request(admin, `/doctors?hospitalId=${hospitalB}`, {
          expected: 404,
        });
        await request(patient, `/doctors?hospitalId=${hospitalB}`, {
          expected: 404,
        });
        await mutate(platform, '/doctors', 'POST', doctorBody, 403);
        await mutate(nurse, '/doctors', 'POST', doctorBody, 403);
        await request(admin, '/doctors', {
          method: 'POST',
          body: doctorBody,
          expected: 403,
          csrf: false,
        });
        for (const extra of [
          { hospitalId: hospitalB },
          { role: 'DOCTOR' },
          { active: true },
          { consultationFee: 1 },
          { consultationFee: '1.999' },
          { departmentIds: [] },
          { departmentIds: [first.id, first.id] },
        ])
          await mutate(
            admin,
            '/doctors',
            'POST',
            { ...doctorBody, ...extra },
            400,
          );
        await mutate(
          admin,
          '/doctors',
          'POST',
          { ...doctorBody, userId: nurse.id },
          404,
        );
        await mutate(
          admin,
          '/doctors',
          'POST',
          { ...doctorBody, userId: foreignDoctor.id },
          404,
        );
        await mutate(
          admin,
          '/doctors',
          'POST',
          { ...doctorBody, departmentIds: [other.id] },
          409,
        );
        const created = (
          await mutate(admin, '/doctors', 'POST', doctorBody, 201)
        ).data;
        assert.equal(created.hospitalId, hospitalA);
        assert.equal(created.userId, doctor.id);
        assert.equal(created.accountActive, true);
        assert.equal(created.active, true);
        assert.equal(created.consultationFee, '625.75');
        assert.deepEqual(created.departmentIds, [first.id]);
        await request(preProfileDoctor, '/auth/me', { expected: 401 });
        await mutate(admin, '/doctors', 'POST', doctorBody, 409);
        const path = `/doctors/${created.id}`;
        await mutate(foreign, path, 'PATCH', { active: false }, 404);
        await mutate(platform, path, 'PATCH', { active: false }, 403);
        await mutate(patient, path, 'PATCH', { active: false }, 403);
        await mutate(admin, path, 'PATCH', { userId: foreignDoctor.id }, 400);
        await mutate(
          admin,
          `/staff/${doctor.id}`,
          'PATCH',
          { departmentIds: [second.id] },
          409,
        );
        await mutate(
          admin,
          `/departments/${first.id}`,
          'PATCH',
          { active: false },
          409,
        );
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
        console.log(
          'PASS strict input, own-hospital doctor linkage, department assignment and role/CSRF denial',
        );
        stage = 'directory projections and doctor identity';
        const foreignProfile = (
          await mutate(
            foreign,
            '/doctors',
            'POST',
            {
              userId: foreignDoctor.id,
              specialisation: 'Fictional Lab',
              departmentIds: [other.id],
              consultationFee: '200',
            },
            201,
          )
        ).data;
        assert.equal((await request(foreign, '/doctors')).data.length, 1);
        assert.deepEqual(
          (await request(platform, `/doctors?hospitalId=${hospitalB}`)).data,
          [foreignProfile],
        );
        assert.deepEqual(
          (
            await request(
              admin,
              `/doctors?departmentId=${first.id}&specialisation=Cardio`,
            )
          ).data,
          [created],
        );
        assert.equal(
          (await request(admin, `/doctors?departmentId=${other.id}`)).data
            .length,
          0,
        );
        assert.deepEqual((await request(patient, '/doctors')).data, [
          {
            id: created.id,
            name: created.name,
            specialisation: created.specialisation,
            departmentIds: [first.id],
            consultationFee: '625.75',
            active: true,
          },
        ]);
        const freshDoctor = () => ({
          ...client(),
          id: doctor.id,
          email: doctor.email,
          tenant: hospitalA,
        });
        let signedDoctor = freshDoctor();
        await login(signedDoctor);
        assert.equal(
          (await request(signedDoctor, '/auth/me')).data.doctorId,
          created.id,
        );
        const edited = (
          await mutate(admin, path, 'PATCH', {
            specialisation: 'Fictional Internal Medicine',
            consultationFee: '700.5',
            departmentIds: [second.id],
          })
        ).data;
        assert.deepEqual(edited.departmentIds, [second.id]);
        assert.equal(edited.consultationFee, '700.50');
        await request(signedDoctor, '/auth/me', { expected: 401 });
        await mutate(admin, `/staff/${doctor.id}`, 'PATCH', {
          departmentIds: [second.id],
        });
        signedDoctor = freshDoctor();
        await login(signedDoctor);
        console.log(
          'PASS paginated directory filters, patient safe projection, isolated tenants and live doctor identity',
        );
        stage = 'dependency protection: preserve scheduled department';
        const availability = randomUUID();
        await tx.$executeRaw`INSERT INTO "DoctorAvailability" ("id","hospitalId","doctorId","departmentId","weekday","startMinute","endMinute","slotMinutes","updatedAt") VALUES (${availability}::uuid,${hospitalA}::uuid,${created.id}::uuid,${second.id}::uuid,1,540,600,15,clock_timestamp())`;
        await mutate(admin, `/staff/${doctor.id}`, 'PATCH', {
          departmentIds: [first.id, second.id],
        });
        await mutate(admin, path, 'PATCH', { departmentIds: [first.id] }, 409);
        const [patientAccount] =
          await tx.$queryRaw`SELECT "patientId" FROM "PatientAccount" WHERE "hospitalId"=${hospitalA}::uuid AND "userId"=${patient.id}::uuid`;
        stage =
          'dependency protection: create matching appointment slot and booking';
        const appointment = randomUUID(),
          slot = randomUUID();
        // Ordinary bookings require a real slot and its exact stored interval.
        await tx.$executeRaw`INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt") VALUES (${slot}::uuid,${hospitalA}::uuid,${created.id}::uuid,${second.id}::uuid,CURRENT_TIMESTAMP+interval '1 day',CURRENT_TIMESTAMP+interval '1 day 15 minutes',clock_timestamp())`;
        const inserted =
          await tx.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","doctorId","patientId","departmentId","startsAt","endsAt","slotId","status","updatedAt") SELECT ${appointment}::uuid,s."hospitalId",s."doctorId",${patientAccount.patientId}::uuid,s."departmentId",s."startsAt",s."endsAt",s."id",'PENDING',clock_timestamp() FROM "AppointmentSlot" s WHERE s."id"=${slot}::uuid AND s."hospitalId"=${hospitalA}::uuid`;
        assert.equal(inserted, 1);
        stage =
          'dependency protection: reject deactivation with open appointment';
        await mutate(admin, path, 'PATCH', { active: false }, 409);
        await tx.$executeRaw`UPDATE "Appointment" SET "status"='CANCELLED',"updatedAt"=clock_timestamp() WHERE "id"=${appointment}::uuid`;
        stage = 'revocation: deactivate profile and reject old session';
        signedDoctor = freshDoctor();
        await login(signedDoctor);
        const disabled = (await mutate(admin, path, 'PATCH', { active: false }))
          .data;
        assert.equal(disabled.active, false);
        assert.equal(disabled.accountActive, true);
        assert.equal((await request(patient, '/doctors')).data.length, 0);
        await request(signedDoctor, '/auth/me', { expected: 401 });
        const shell = freshDoctor();
        await login(shell);
        assert.equal(
          (await request(shell, '/auth/me')).data.doctorId,
          undefined,
        );
        stage = 'revocation: reactivate profile and reject old shell session';
        await mutate(admin, path, 'PATCH', { active: true });
        await request(shell, '/auth/me', { expected: 401 });
        const reactivated = freshDoctor();
        await login(reactivated);
        assert.equal(
          (await request(reactivated, '/auth/me')).data.doctorId,
          created.id,
        );
        stage = 'revocation: disable and re-enable staff account';
        await mutate(admin, `/staff/${doctor.id}`, 'PATCH', { active: false });
        assert.equal((await request(patient, '/doctors')).data.length, 0);
        await request(reactivated, '/auth/me', { expected: 401 });
        await mutate(admin, `/staff/${doctor.id}`, 'PATCH', { active: true });
        assert.equal((await request(patient, '/doctors')).data.length, 1);
        await request(reactivated, '/auth/me', { expected: 401 });
        stage = 'doctor audit and final integrity constraints';
        const events =
          await tx.$queryRaw`SELECT "action","actorId" FROM "AuditLog" WHERE "hospitalId"=${hospitalA}::uuid AND "entityId"=${created.id} AND "entityType"='Doctor'`;
        for (const action of [
          'DOCTOR_PROFILE_CREATED',
          'DOCTOR_PROFILE_UPDATED',
          'DOCTOR_PROFILE_DISABLED',
          'DOCTOR_PROFILE_ENABLED',
        ])
          assert.ok(
            events.some((e) => e.action === action && e.actorId === admin.id),
          );
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        console.log(
          'PASS historical assignment protection, open appointment guard, soft deactivation, durable session revocation and audit',
        );
        throw rollback;
      },
      { timeout: 120000, maxWait: 10000 },
    );
  } catch (error) {
    if (error !== rollback) {
      console.error(
        `Doctor HTTP integration failed at ${stage}. No secrets logged.`,
      );
      process.exitCode = 1;
    } else
      console.log(
        'All doctor HTTP checks passed; temporary database fixtures rolled back.',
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
  console.error('Doctor HTTP integration failed. No secrets logged.');
  process.exitCode = 1;
});
