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
const { localDate, addDays } = require('../dist/availability/slot-policy.js');
const { slotCacheKey } = require('../dist/availability/slot-cache.js');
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
    marker = `Availability HTTP ${randomUUID()}`;
  const address = {
    line1: 'Fictional Schedule Address',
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
            await tx.$executeRaw`SAVEPOINT availability_check`;
            try {
              const result = await work(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT availability_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT availability_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT availability_check`;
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
          if (res.status !== expected)
            console.error(
              `HTTP ${method} status mismatch: expected ${expected}, received ${res.status}.`,
            );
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
        stage = 'schedule fixtures';
        const admin = await fixture('HOSPITAL_ADMIN', hospitalA),
          foreign = await fixture('HOSPITAL_ADMIN', hospitalB),
          doctor = await fixture('DOCTOR', hospitalA),
          otherDoctor = await fixture('DOCTOR', hospitalA),
          nurse = await fixture('NURSE', hospitalA),
          receptionist = await fixture('RECEPTIONIST', hospitalA);
        for (const c of [admin, foreign, nurse, receptionist]) await login(c);
        const dept = (
          await mutate(
            admin,
            `/hospitals/${hospitalA}/departments`,
            'POST',
            { name: 'Fictional Cardiology' },
            201,
          )
        ).data;
        const second = (
          await mutate(
            admin,
            `/hospitals/${hospitalA}/departments`,
            'POST',
            { name: 'Fictional Medicine' },
            201,
          )
        ).data;
        const foreignDept = (
          await mutate(
            foreign,
            `/hospitals/${hospitalB}/departments`,
            'POST',
            { name: 'Fictional Other Department' },
            201,
          )
        ).data;
        for (const c of [doctor, otherDoctor])
          await mutate(admin, `/staff/${c.id}`, 'PATCH', {
            departmentIds: [dept.id, second.id],
          });
        const profile = (
          await mutate(
            admin,
            '/doctors',
            'POST',
            {
              userId: doctor.id,
              specialisation: 'Fictional Medicine',
              departmentIds: [dept.id, second.id],
              consultationFee: '500.00',
            },
            201,
          )
        ).data;
        const otherProfile = (
          await mutate(
            admin,
            '/doctors',
            'POST',
            {
              userId: otherDoctor.id,
              specialisation: 'Fictional Medicine',
              departmentIds: [dept.id],
              consultationFee: '500.00',
            },
            201,
          )
        ).data;
        await login(doctor);
        await login(otherDoctor);
        const path = `/doctors/${profile.id}/availability`;
        stage = 'authorization, CORS and exact projection';
        await request(anonymous, path, { expected: 401 });
        for (const c of [platform, nurse, receptionist])
          await request(c, path, { expected: 403 });
        for (const c of [foreign, otherDoctor])
          await request(c, path, { expected: 404 });
        await request(admin, path + '?hospitalId=' + hospitalB, {
          expected: 400,
        });
        const initial = (await request(admin, path)).data;
        assert.equal(initial.hospitalId, hospitalA);
        assert.equal(initial.doctorId, profile.id);
        assert.equal(initial.timeZone, 'Asia/Kolkata');
        assert.equal(initial.departments.length, 2);
        assert.deepEqual(initial.windows, []);
        assert.deepEqual(initial.exceptions, []);
        assert.deepEqual((await request(doctor, path)).data, initial);
        const preflight = await fetch(base + path, {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Method': 'PUT',
            'Access-Control-Request-Headers':
              'content-type,authorization,x-csrf-token',
          },
        });
        assert.equal(preflight.status, 204);
        assert.ok(
          preflight.headers.get('access-control-allow-methods').includes('PUT'),
        );
        const { timeZone, revision } = initial;
        const window = {
          weekday: 1,
          startTime: '09:00',
          endTime: '12:00',
          slotMinutes: 30,
          departmentId: dept.id,
        };
        const next = {
          weekday: 1,
          startTime: '12:00',
          endTime: '14:00',
          slotMinutes: 20,
          departmentId: second.id,
        };
        const day = { date: '2028-02-29', unavailable: true };
        const partial = {
          date: '2028-03-01',
          unavailable: true,
          startTime: '09:00',
          endTime: '10:00',
        };
        const body = {
          timeZone,
          revision,
          windows: [window, next],
          exceptions: [day, partial],
        };
        stage = 'strict validation and authorization of PUT';
        await request(admin, path, {
          method: 'PUT',
          body,
          csrf: false,
          expected: 403,
        });
        for (const c of [platform, nurse, receptionist])
          await mutate(c, path, 'PUT', body, 403);
        for (const c of [foreign, otherDoctor])
          await mutate(c, path, 'PUT', body, 404);
        for (const bad of [
          { ...body, hospitalId: hospitalB },
          { ...body, windows: [window, { ...next, startTime: '11:00' }] },
          { ...body, windows: [{ ...window, slotMinutes: 0 }] },
          { ...body, exceptions: [{ ...day, date: '2027-02-29' }] },
          { ...body, exceptions: [day, { ...partial, date: day.date }] },
        ])
          await mutate(admin, path, 'PUT', bad, 400);
        await mutate(
          admin,
          path,
          'PUT',
          { ...body, windows: [{ ...window, departmentId: foreignDept.id }] },
          409,
        );
        await mutate(admin, path, 'PUT', { ...body, timeZone: 'UTC' }, 409);
        stage = 'schedule persistence and stale revision protection';
        const updated = (await mutate(doctor, path, 'PUT', body)).data;
        assert.notEqual(updated.revision, revision);
        assert.deepEqual(updated.windows, body.windows);
        assert.deepEqual(updated.exceptions, body.exceptions);
        assert.deepEqual((await request(admin, path)).data, updated);
        assert.equal(
          (await mutate(admin, path, 'PUT', body, 409)).error.code,
          'SCHEDULE_CHANGED',
        );
        const edited = {
          ...body,
          revision: updated.revision,
          windows: [window],
          exceptions: [partial],
        };
        const saved = (await mutate(admin, path, 'PUT', edited)).data;
        assert.deepEqual(saved.windows, edited.windows);
        assert.deepEqual(saved.exceptions, edited.exceptions);
        assert.deepEqual(
          (
            await mutate(admin, path, 'PUT', {
              ...edited,
              revision: saved.revision,
            })
          ).data,
          saved,
        );
        const [audit] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "AuditLog" WHERE "hospitalId"=${hospitalA}::uuid AND "entityType"='DoctorAvailability' AND "entityId"=${profile.id} AND "action"='DOCTOR_SCHEDULE_UPDATED'`;
        assert.equal(audit.count, 2);
        stage = 'bookable departments, doctor filters and slot scope';
        const today = localDate(timeZone, Date.now());
        const monday = addDays(
          today,
          7 + ((1 - new Date(today + 'T00:00:00Z').getUTCDay() + 7) % 7),
        );
        const slotQuery = { from: monday, to: monday, departmentId: dept.id };
        const slotPath = `/doctors/${profile.id}/slots?from=${monday}&to=${monday}&departmentId=${dept.id}`;
        const fresh = (
          await mutate(admin, path, 'PUT', {
            timeZone,
            revision: saved.revision,
            windows: [window, next],
            exceptions: [
              {
                date: monday,
                unavailable: true,
                startTime: '09:30',
                endTime: '10:00',
              },
            ],
          })
        ).data;
        const firstKey = slotCacheKey(fresh, slotQuery);
        cleanup.add(firstKey);
        await request(anonymous, slotPath, { expected: 401 });
        await request(platform, slotPath, { expected: 403 });
        await request(foreign, slotPath, { expected: 404 });
        await request(receptionist, slotPath + '&hospitalId=' + hospitalB, {
          expected: 400,
        });
        await request(receptionist, slotPath.replace(dept.id, foreignDept.id), {
          expected: 404,
        });
        await request(
          receptionist,
          `/doctors/${profile.id}/slots?from=${addDays(today, -1)}&to=${addDays(today, -1)}`,
          { expected: 400 },
        );
        const departments = await request(
          receptionist,
          '/departments/bookable?page=1&limit=1',
        );
        assert.equal(departments.meta.total, 2);
        assert.equal(departments.data.length, 1);
        assert.deepEqual(Object.keys(departments.data[0]).sort(), [
          'id',
          'name',
        ]);
        await request(admin, '/departments/bookable', { expected: 403 });
        await request(
          receptionist,
          '/departments/bookable?hospitalId=' + hospitalB,
          { expected: 400 },
        );
        const doctors = (
          await request(receptionist, '/doctors?departmentId=' + second.id)
        ).data;
        assert.deepEqual(
          doctors.map((d) => d.id),
          [profile.id],
        );
        assert.equal(doctors[0].userId, undefined);
        assert.deepEqual(
          (
            await request(
              receptionist,
              '/doctors?departmentId=' + foreignDept.id,
            )
          ).data,
          [],
        );
        stage = 'materialized slots and 60-second Redis cache';
        const available = (await request(receptionist, slotPath)).data;
        assert.equal(available.hospitalId, hospitalA);
        assert.equal(available.doctorId, profile.id);
        assert.equal(available.timeZone, timeZone);
        assert.equal(available.from, monday);
        assert.equal(available.to, monday);
        assert.equal(available.departmentId, dept.id);
        assert.deepEqual(available.occupied, []);
        assert.equal(available.slots.length, 5);
        assert.equal(available.slots[0].startsAt, monday + 'T03:30:00.000Z');
        assert.equal(available.slots[1].startsAt, monday + 'T04:30:00.000Z');
        assert.ok(available.slots.every((s) => s.departmentId === dept.id));
        assert.deepEqual((await request(nurse, slotPath)).data, available);
        assert.deepEqual(
          (await request(otherDoctor, slotPath)).data,
          available,
        );
        const ttl = await redis.ttl(firstKey);
        assert.ok(ttl > 0 && ttl <= 60);
        assert.ok(await redis.get(firstKey));
        const [stored] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "AppointmentSlot" WHERE "hospitalId"=${hospitalA}::uuid AND "doctorId"=${profile.id}::uuid AND "departmentId"=${dept.id}::uuid AND "active"`;
        assert.equal(stored.count, 5);
        const [generatedAudit] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "AuditLog" WHERE "hospitalId"=${hospitalA}::uuid AND "entityType"='Doctor' AND "entityId"=${profile.id} AND "action"='DOCTOR_SLOTS_MATERIALIZED'`;
        assert.equal(generatedAudit.count, 1);
        stage = 'live occupied and own-patient overlap with populated cache';
        const patient = (
          await mutate(
            receptionist,
            '/patients',
            'POST',
            {
              name: 'Fictional Schedule Patient ' + randomUUID(),
              dateOfBirth: '2000-01-01',
              sex: 'unknown',
            },
            201,
          )
        ).data;
        const patientAccount = await fixture('PATIENT', hospitalA);
        await tx.$executeRaw`INSERT INTO "PatientAccount" ("id","hospitalId","patientId","userId","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalA}::uuid,${patient.id}::uuid,${patientAccount.id}::uuid,clock_timestamp())`;
        await login(patientAccount);
        const first = available.slots[0],
          secondSlot = available.slots[1],
          appointment = randomUUID(),
          ownConflict = randomUUID();
        await tx.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","doctorId","patientId","departmentId","slotId","startsAt","endsAt","status","updatedAt") VALUES (${appointment}::uuid,${hospitalA}::uuid,${profile.id}::uuid,${patient.id}::uuid,${dept.id}::uuid,${first.id}::uuid,${first.startsAt}::timestamptz,${first.endsAt}::timestamptz,'PENDING',clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","doctorId","patientId","departmentId","startsAt","endsAt","status","emergency","updatedAt") VALUES (${ownConflict}::uuid,${hospitalA}::uuid,${otherProfile.id}::uuid,${patient.id}::uuid,${dept.id}::uuid,${secondSlot.startsAt}::timestamptz,${secondSlot.endsAt}::timestamptz,'PENDING',true,clock_timestamp())`;
        const receptionistAfter = (await request(receptionist, slotPath)).data;
        assert.deepEqual(receptionistAfter.slots, available.slots.slice(1));
        assert.deepEqual(receptionistAfter.occupied, []);
        const adminAfter = (await request(admin, slotPath)).data;
        assert.deepEqual(adminAfter.slots, receptionistAfter.slots);
        assert.deepEqual(adminAfter.occupied, [
          {
            departmentId: dept.id,
            startsAt: first.startsAt,
            endsAt: first.endsAt,
          },
        ]);
        const patientAfter = (await request(patientAccount, slotPath)).data;
        assert.deepEqual(patientAfter.slots, available.slots.slice(2));
        assert.deepEqual(patientAfter.occupied, []);
        assert.equal(
          (await request(patientAccount, '/departments/bookable')).meta.total,
          2,
        );
        stage =
          'open appointment guard, safe future-slot retirement and revision invalidation';
        const clear = {
          timeZone,
          revision: fresh.revision,
          windows: [],
          exceptions: [],
        };
        assert.equal(
          (await mutate(admin, path, 'PUT', clear, 409)).error.code,
          'SCHEDULE_IN_USE',
        );
        await tx.$executeRaw`UPDATE "Appointment" SET "status"='CANCELLED',"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalA}::uuid AND "id" IN (${appointment}::uuid,${ownConflict}::uuid)`;
        assert.deepEqual(
          (await request(receptionist, slotPath)).data,
          available,
        );
        const cleared = (await mutate(admin, path, 'PUT', clear)).data;
        assert.deepEqual(cleared.windows, []);
        assert.deepEqual(cleared.exceptions, []);
        cleanup.add(slotCacheKey(cleared, slotQuery));
        const noSlots = (await request(receptionist, slotPath)).data;
        assert.deepEqual(noSlots.slots, []);
        assert.deepEqual(noSlots.occupied, []);
        const [retired] =
          await tx.$queryRaw`SELECT "active","version" FROM "AppointmentSlot" WHERE "hospitalId"=${hospitalA}::uuid AND "id"=${first.id}::uuid`;
        assert.equal(retired.active, false);
        assert.ok(retired.version > 0);
        const [historical] =
          await tx.$queryRaw`SELECT "slotId","status" FROM "Appointment" WHERE "hospitalId"=${hospitalA}::uuid AND "id"=${appointment}::uuid`;
        assert.equal(historical.slotId, first.id);
        assert.equal(historical.status, 'CANCELLED');
        assert.ok(await redis.get(slotCacheKey(cleared, slotQuery)));
        stage = 'inactive doctor and department filtering';
        await mutate(admin, `/doctors/${profile.id}`, 'PATCH', {
          active: false,
        });
        await request(receptionist, slotPath, { expected: 404 });
        assert.deepEqual(
          (await request(receptionist, '/departments/bookable')).data,
          [{ id: dept.id, name: dept.name }],
        );
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        console.log(
          'PASS schedule access, timezone, exceptions, slot generation, Redis TTL, live overlap, role projections, department filters, transactional audit, revision invalidation and history preservation',
        );
        throw rollback;
      },
      { timeout: 120000, maxWait: 10000 },
    );
  } catch (error) {
    if (error !== rollback) {
      console.error(
        `Availability HTTP integration failed at ${stage}. No secrets logged.`,
      );
      process.exitCode = 1;
    } else
      console.log(
        'All availability HTTP checks passed; temporary database fixtures rolled back.',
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
  console.error('Availability HTTP integration failed. No secrets logged.');
  process.exitCode = 1;
});
