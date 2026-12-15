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
    marker = `Patient HTTP ${randomUUID()}`;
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
            await tx.$executeRaw`SAVEPOINT patient_check`;
            try {
              const result = await work(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT patient_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT patient_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT patient_check`;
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
          if (res.status !== expected) {
            console.error(
              `HTTP ${method} status mismatch: expected ${expected}, received ${res.status}.`,
            );
          }
          assert.equal(res.status, expected);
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
        stage = 'verified hospitals and fictional staff';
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
        for (const hospital of [hospitalA, hospitalB])
          await mutate(platform, `/hospitals/${hospital}/status`, 'PATCH', {
            status: 'VERIFIED',
          });
        const receptionist = await fixture('RECEPTIONIST', hospitalA),
          foreign = await fixture('RECEPTIONIST', hospitalB),
          admin = await fixture('HOSPITAL_ADMIN', hospitalA),
          nurse = await fixture('NURSE', hospitalA),
          doctor = await fixture('DOCTOR', hospitalA),
          pharmacist = await fixture('PHARMACIST', hospitalA),
          lab = await fixture('LAB_TECHNICIAN', hospitalA),
          accountant = await fixture('ACCOUNTANT', hospitalA);
        const doctorId = randomUUID();
        await tx.$executeRaw`INSERT INTO "Doctor" ("id","hospitalId","userId","specialisation","active","updatedAt") VALUES (${doctorId}::uuid,${hospitalA}::uuid,${doctor.id}::uuid,'Fictional Medicine',true,clock_timestamp())`;
        for (const c of [
          receptionist,
          foreign,
          admin,
          nurse,
          doctor,
          pharmacist,
          lab,
          accountant,
        ])
          await login(c);
        const fields = {
          name: 'Fictional Intake ' + randomUUID(),
          dateOfBirth: '2000-02-29',
          sex: 'female',
          email: `${randomUUID()}@example.invalid`,
          phone: '+12025550101',
          address,
          emergencyContact: {
            name: 'Fictional Emergency Contact',
            phone: '+12025550102',
            relationship: 'Sibling',
          },
        };
        stage = 'authentication, role and request validation';
        await request(anonymous, '/patients', { expected: 401 });
        for (const c of [
          platform,
          admin,
          doctor,
          nurse,
          pharmacist,
          lab,
          accountant,
        ])
          await mutate(c, '/patients', 'POST', fields, 403);
        for (const c of [platform, pharmacist, lab, accountant])
          await request(c, '/patients', { expected: 403 });
        await request(receptionist, '/patients', {
          method: 'POST',
          body: fields,
          csrf: false,
          expected: 403,
        });
        await mutate(
          receptionist,
          '/patients',
          'POST',
          { ...fields, hospitalId: hospitalB },
          400,
        );
        await mutate(
          receptionist,
          '/patients',
          'POST',
          { ...fields, dateOfBirth: '2001-02-29' },
          400,
        );
        await mutate(
          receptionist,
          '/patients',
          'POST',
          { ...fields, address: { ...address, hospitalId: hospitalB } },
          400,
        );
        await request(receptionist, `/patients?hospitalId=${hospitalB}`, {
          expected: 400,
        });
        await request(receptionist, '/patients?limit=101', { expected: 400 });
        stage = 'receptionist registration and tenant boundaries';
        const created = (
          await mutate(receptionist, '/patients', 'POST', fields, 201)
        ).data;
        assert.equal(created.patientNumber, `P-${created.id}`);
        assert.equal(created.phone, fields.phone);
        assert.deepEqual(created.address, address);
        assert.deepEqual(created.emergencyContact, fields.emergencyContact);
        const path = `/patients/${created.id}`;
        assert.deepEqual((await request(receptionist, path)).data, created);
        const duplicate = await mutate(
          receptionist,
          '/patients',
          'POST',
          fields,
          409,
        );
        assert.equal(duplicate.error.code, 'PATIENT_POSSIBLE_DUPLICATE');
        const foreignPatient = (
          await mutate(foreign, '/patients', 'POST', fields, 201)
        ).data;
        assert.notEqual(foreignPatient.id, created.id);
        await request(foreign, path, { expected: 404 });
        await request(receptionist, `/patients/${foreignPatient.id}`, {
          expected: 404,
        });
        const [account] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "PatientAccount" WHERE "hospitalId"=${hospitalA}::uuid AND "patientId"=${created.id}::uuid`;
        assert.equal(account.count, 0);
        stage =
          'directory pagination, filters, masked fields and administrative projection';
        const otherFields = {
          name: 'Fictional Second ' + randomUUID(),
          dateOfBirth: '1995-01-01',
          sex: 'male',
        };
        const other = (
          await mutate(receptionist, '/patients', 'POST', otherFields, 201)
        ).data;
        const first = await request(receptionist, '/patients?page=1&limit=1');
        const second = await request(receptionist, '/patients?page=2&limit=1');
        assert.equal(first.meta.total, 2);
        assert.equal(first.meta.totalPages, 2);
        assert.equal(second.meta.page, 2);
        assert.notEqual(first.data[0].id, second.data[0].id);
        const filtered = await request(
          receptionist,
          `/patients?search=${encodeURIComponent(created.patientNumber)}&sex=female&registered=today`,
        );
        assert.equal(filtered.meta.total, 1);
        assert.equal(filtered.data[0].id, created.id);
        assert.equal(filtered.data[0].phoneMasked, '••••• 0101');
        assert.ok(
          !('phone' in filtered.data[0]) &&
            !('email' in filtered.data[0]) &&
            !('address' in filtered.data[0]),
        );
        assert.equal(
          (await request(receptionist, '/patients?search=%25_')).meta.total,
          0,
        );
        const adminView = (await request(admin, path)).data;
        assert.deepEqual(Object.keys(adminView).sort(), [
          'id',
          'name',
          'patientNumber',
          'registeredAt',
        ]);
        await request(admin, '/patients?sex=female', { expected: 403 });
        assert.equal((await request(admin, '/patients')).meta.total, 2);
        for (const [role, c] of [
          ['doctor', doctor],
          ['nurse', nurse],
        ]) {
          stage = `${role}: unassigned patient exclusion`;
          assert.equal((await request(c, '/patients')).meta.total, 0);
          await request(c, path, { expected: 404 });
          stage = `${role}: active and historical care fixtures`;
          await tx.$executeRaw`INSERT INTO "PatientCareAssignment" ("id","hospitalId","patientId","staffId","startsAt","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalA}::uuid,${created.id}::uuid,${c.id}::uuid,CURRENT_TIMESTAMP - interval '1 hour',clock_timestamp())`;
          await tx.$executeRaw`INSERT INTO "PatientCareAssignment" ("id","hospitalId","patientId","staffId","startsAt","endsAt","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalA}::uuid,${other.id}::uuid,${c.id}::uuid,CURRENT_TIMESTAMP - interval '2 days',CURRENT_TIMESTAMP - interval '1 day',clock_timestamp())`;
          stage = `${role}: assigned patient directory and detail`;
          const assigned = await request(c, '/patients');
          assert.equal(assigned.meta.total, 1);
          assert.equal(assigned.data[0].id, created.id);
          const detail = (await request(c, path)).data;
          assert.equal(detail.dateOfBirth, fields.dateOfBirth);
          assert.ok(
            !('phone' in detail) &&
              !('email' in detail) &&
              !('emergencyContact' in detail),
          );
          stage = `${role}: historical patient detail exclusion`;
          await request(c, `/patients/${other.id}`, { expected: 404 });
        }
        stage = 'active care archive dependency';
        assert.equal(
          (await mutate(receptionist, path, 'DELETE', {}, 409)).error.code,
          'PATIENT_ARCHIVE_BLOCKED',
        );
        stage = 'close care assignments at representable transaction boundary';
        // The integration suite uses a single outer transaction: CURRENT_TIMESTAMP
        // stays fixed. Assignments store timestamptz(3), which rounds a raw
        // microsecond timestamp and can leave endsAt > CURRENT_TIMESTAMP.
        // Truncate to the latest representable millisecond at or before now.
        // Keep the production half-open interval checks unchanged.
        const closed =
          await tx.$executeRaw`UPDATE "PatientCareAssignment" SET "endsAt"=date_trunc('milliseconds', CURRENT_TIMESTAMP),"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalA}::uuid AND "patientId"=${created.id}::uuid AND "endsAt" IS NULL`;
        assert.equal(closed, 2);
        const [ended] =
          await tx.$queryRaw`SELECT count(*)::int AS total, count(*) FILTER (WHERE "endsAt"=date_trunc('milliseconds', CURRENT_TIMESTAMP) AND "endsAt"<=CURRENT_TIMESTAMP)::int AS expired FROM "PatientCareAssignment" WHERE "hospitalId"=${hospitalA}::uuid AND "patientId"=${created.id}::uuid`;
        assert.deepEqual(ended, { total: 2, expired: 2 });
        for (const [role, c] of [
          ['doctor', doctor],
          ['nurse', nurse],
        ]) {
          stage = `${role}: ended assignment directory exclusion`;
          assert.equal((await request(c, '/patients')).meta.total, 0);
          stage = `${role}: ended assignment detail exclusion`;
          await request(c, path, { expected: 404 });
        }
        stage =
          'public registration: no silent account linking, own patient access';
        const newEmail = `${randomUUID()}@example.invalid`;
        const selfFields = {
          name: fields.name,
          dateOfBirth: fields.dateOfBirth,
          sex: fields.sex,
          email: newEmail,
          phone: fields.phone,
          hospitalId: hospitalA,
          password,
          consent: true,
        };
        const publicClient = client();
        cleanup.add(runtime.delivery.mailbox('EMAIL_VERIFICATION', newEmail));
        const blocked = await mutate(
          publicClient,
          '/auth/register',
          'POST',
          selfFields,
          409,
        );
        assert.equal(blocked.error.code, 'REGISTRATION_UNAVAILABLE');
        const newName = 'Fictional Self Registration ' + randomUUID();
        await mutate(
          publicClient,
          '/auth/register',
          'POST',
          { ...selfFields, name: newName },
          201,
        );
        const mail = await runtime.delivery.read(
          'EMAIL_VERIFICATION',
          newEmail,
        );
        assert.ok(mail);
        await mutate(publicClient, '/auth/verify-email', 'POST', {
          action: 'verify',
          challengeId: mail.challengeId,
          otp: mail.secret,
        });
        const [patientUser] =
          await tx.$queryRaw`SELECT u."id",a."patientId" FROM "User" u JOIN "PatientAccount" a ON a."userId"=u."id" WHERE u."email"=${newEmail} AND a."hospitalId"=${hospitalA}::uuid`;
        const patient = {
          ...client(),
          id: patientUser.id,
          email: newEmail,
          tenant: hospitalA,
        };
        await login(patient);
        assert.equal(
          (await request(patient, `/patients/${patientUser.patientId}`)).data
            .name,
          newName,
        );
        await request(patient, path, { expected: 404 });
        await request(patient, '/patients', { expected: 403 });
        await mutate(patient, '/patients', 'POST', fields, 403);
        await mutate(
          receptionist,
          '/patients',
          'POST',
          {
            name: newName,
            dateOfBirth: fields.dateOfBirth,
            sex: fields.sex,
            email: newEmail,
          },
          409,
        );
        stage = 'profile updates, ownership and credential separation';
        const ownPath = `/patients/${patientUser.patientId}`,
          otherPath = `/patients/${other.id}`;
        for (const c of [
          platform,
          admin,
          doctor,
          nurse,
          pharmacist,
          lab,
          accountant,
        ])
          await mutate(c, path, 'PATCH', { phone: null }, 403);
        await mutate(foreign, path, 'PATCH', { phone: null }, 404);
        await mutate(patient, path, 'PATCH', { phone: null }, 404);
        await mutate(patient, ownPath, 'PATCH', { name: 'Forged name' }, 403);
        await mutate(patient, ownPath, 'DELETE', {}, 403);
        await request(receptionist, path, {
          method: 'PATCH',
          body: { phone: null },
          csrf: false,
          expected: 403,
        });
        await mutate(
          receptionist,
          path,
          'PATCH',
          { hospitalId: hospitalB },
          400,
        );
        await mutate(receptionist, path, 'PATCH', {}, 400);
        await mutate(
          receptionist,
          otherPath,
          'PATCH',
          {
            name: fields.name,
            dateOfBirth: fields.dateOfBirth,
            email: fields.email,
          },
          409,
        );
        const contactEmail = `${randomUUID()}@example.invalid`;
        const own = (
          await mutate(patient, ownPath, 'PATCH', {
            email: contactEmail,
            phone: null,
            address,
          })
        ).data;
        assert.equal(own.email, contactEmail);
        assert.equal(own.name, newName);
        assert.equal(own.phone, undefined);
        assert.deepEqual(own.address, address);
        const accountAfter = (await request(patient, '/auth/me')).data;
        assert.equal(accountAfter.email, newEmail);
        assert.equal(
          (await request(patient, ownPath)).data.email,
          contactEmail,
        );
        assert.equal(
          (await mutate(receptionist, ownPath, 'DELETE', {}, 409)).error.code,
          'PATIENT_ARCHIVE_BLOCKED',
        );
        const corrected = (
          await mutate(receptionist, path, 'PATCH', {
            name: fields.name + ' Corrected',
            phone: null,
            address: { ...address, city: 'Corrected City' },
            emergencyContact: null,
          })
        ).data;
        assert.equal(corrected.patientNumber, created.patientNumber);
        assert.equal(corrected.registeredAt, created.registeredAt);
        assert.equal(corrected.phone, undefined);
        assert.equal(corrected.emergencyContact, undefined);
        assert.equal(corrected.address.city, 'Corrected City');
        assert.deepEqual((await request(receptionist, path)).data, corrected);
        assert.deepEqual(
          (await mutate(receptionist, path, 'PATCH', { name: corrected.name }))
            .data,
          corrected,
        );
        stage = 'archive authorization, CORS and dependency checks';
        const preflight = await fetch(base + otherPath, {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Method': 'DELETE',
            'Access-Control-Request-Headers':
              'authorization,content-type,x-csrf-token',
          },
        });
        assert.equal(preflight.status, 204);
        assert.ok(
          preflight.headers
            .get('access-control-allow-methods')
            .includes('DELETE'),
        );
        await request(receptionist, otherPath, {
          method: 'DELETE',
          body: {},
          csrf: false,
          expected: 403,
        });
        await mutate(
          receptionist,
          otherPath,
          'DELETE',
          { hospitalId: hospitalA },
          400,
        );
        await mutate(foreign, otherPath, 'DELETE', {}, 404);
        await mutate(admin, otherPath, 'DELETE', {}, 403);
        const department = randomUUID(),
          slot = randomUUID(),
          appointment = randomUUID(),
          record = randomUUID(),
          invoice = randomUUID();
        await tx.$executeRaw`INSERT INTO "Department" ("id","hospitalId","name","updatedAt") VALUES (${department}::uuid,${hospitalA}::uuid,'Fictional Department',clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "StaffDepartment" ("id","hospitalId","departmentId","userId","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalA}::uuid,${department}::uuid,${doctor.id}::uuid,clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "DoctorDepartment" ("id","hospitalId","departmentId","doctorId","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalA}::uuid,${department}::uuid,${doctorId}::uuid,clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt") VALUES (${slot}::uuid,${hospitalA}::uuid,${doctorId}::uuid,${department}::uuid,CURRENT_TIMESTAMP-interval '2 days',CURRENT_TIMESTAMP-interval '2 days'+interval '15 minutes',clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","doctorId","patientId","departmentId","startsAt","endsAt","slotId","status","updatedAt") SELECT ${appointment}::uuid,s."hospitalId",s."doctorId",${other.id}::uuid,s."departmentId",s."startsAt",s."endsAt",s."id",'PENDING',clock_timestamp() FROM "AppointmentSlot" s WHERE s."id"=${slot}::uuid AND s."hospitalId"=${hospitalA}::uuid`;
        assert.equal(
          (await mutate(receptionist, otherPath, 'DELETE', {}, 409)).error.code,
          'PATIENT_ARCHIVE_BLOCKED',
        );
        await tx.$executeRaw`UPDATE "Appointment" SET "status"='COMPLETED' WHERE "id"=${appointment}::uuid AND "hospitalId"=${hospitalA}::uuid`;
        await tx.$executeRaw`INSERT INTO "MedicalRecord" ("id","hospitalId","doctorId","patientId","appointmentId","updatedAt") VALUES (${record}::uuid,${hospitalA}::uuid,${doctorId}::uuid,${other.id}::uuid,${appointment}::uuid,clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Invoice" ("id","hospitalId","patientId","appointmentId","invoiceNumber","updatedAt") VALUES (${invoice}::uuid,${hospitalA}::uuid,${other.id}::uuid,${appointment}::uuid,${'I-' + invoice},clock_timestamp())`;
        assert.equal(
          (await mutate(receptionist, otherPath, 'DELETE', {}, 409)).error.code,
          'PATIENT_ARCHIVE_BLOCKED',
        );
        await tx.$executeRaw`UPDATE "Invoice" SET "status"='VOID' WHERE "id"=${invoice}::uuid AND "hospitalId"=${hospitalA}::uuid`;
        const ward = randomUUID(),
          room = randomUUID(),
          bed = randomUUID(),
          allocation = randomUUID();
        await tx.$executeRaw`INSERT INTO "Ward" ("id","hospitalId","name","updatedAt") VALUES (${ward}::uuid,${hospitalA}::uuid,'Fictional Ward',clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Room" ("id","hospitalId","wardId","name","updatedAt") VALUES (${room}::uuid,${hospitalA}::uuid,${ward}::uuid,'Fictional Room',clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Bed" ("id","hospitalId","roomId","name","updatedAt") VALUES (${bed}::uuid,${hospitalA}::uuid,${room}::uuid,'Fictional Bed',clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "BedAllocation" ("id","hospitalId","bedId","patientId","admittedById","admittedAt","chargePerDay","updatedAt") VALUES (${allocation}::uuid,${hospitalA}::uuid,${bed}::uuid,${other.id}::uuid,${nurse.id}::uuid,CURRENT_TIMESTAMP-interval '1 hour',0,clock_timestamp())`;
        assert.equal(
          (await mutate(receptionist, otherPath, 'DELETE', {}, 409)).error.code,
          'PATIENT_ARCHIVE_BLOCKED',
        );
        await tx.$executeRaw`UPDATE "BedAllocation" SET "dischargedAt"=CURRENT_TIMESTAMP,"dischargedById"=${nurse.id}::uuid WHERE "id"=${allocation}::uuid AND "hospitalId"=${hospitalA}::uuid`;
        stage = 'archived record exclusion and audit';
        assert.deepEqual(
          (await mutate(receptionist, otherPath, 'DELETE', {})).data,
          { accepted: true },
        );
        const [history] =
          await tx.$queryRaw`SELECT p."deletedAt" IS NOT NULL AS archived, EXISTS (SELECT 1 FROM "MedicalRecord" m WHERE m."id"=${record}::uuid AND m."patientId"=p."id" AND m."hospitalId"=p."hospitalId") AS record, EXISTS (SELECT 1 FROM "BedAllocation" b WHERE b."id"=${allocation}::uuid AND b."patientId"=p."id" AND b."hospitalId"=p."hospitalId") AS allocation, EXISTS (SELECT 1 FROM "Invoice" i WHERE i."id"=${invoice}::uuid AND i."patientId"=p."id" AND i."hospitalId"=p."hospitalId") AS invoice FROM "Patient" p WHERE p."id"=${other.id}::uuid AND p."hospitalId"=${hospitalA}::uuid`;
        assert.deepEqual(history, {
          archived: true,
          record: true,
          allocation: true,
          invoice: true,
        });
        await mutate(receptionist, otherPath, 'PATCH', { phone: null }, 404);
        await mutate(receptionist, otherPath, 'DELETE', {}, 404);
        await request(receptionist, `/patients/${other.id}`, { expected: 404 });
        assert.equal(
          (
            await request(
              receptionist,
              `/patients?search=${encodeURIComponent(other.patientNumber)}`,
            )
          ).meta.total,
          0,
        );
        await mutate(receptionist, '/patients', 'POST', otherFields, 409);
        const events =
          await tx.$queryRaw`SELECT "action","actorId","entityId","metadata" FROM "AuditLog" WHERE "hospitalId"=${hospitalA}::uuid AND "entityType"='Patient'`;
        assert.ok(
          events.some(
            (e) =>
              e.action === 'PATIENT_REGISTERED' &&
              e.actorId === receptionist.id &&
              e.entityId === created.id &&
              e.metadata === null,
          ),
        );
        assert.ok(
          events.some(
            (e) =>
              e.action === 'PATIENT_REGISTERED' &&
              e.actorId === null &&
              e.entityId === patientUser.patientId,
          ),
        );
        assert.equal(
          events.filter(
            (e) =>
              e.action === 'PATIENT_UPDATED' &&
              e.actorId === receptionist.id &&
              e.entityId === created.id &&
              e.metadata === null,
          ).length,
          1,
        );
        assert.equal(
          events.filter(
            (e) =>
              e.action === 'PATIENT_UPDATED' &&
              e.actorId === patient.id &&
              e.entityId === patientUser.patientId &&
              e.metadata === null,
          ).length,
          1,
        );
        assert.equal(
          events.filter(
            (e) =>
              e.action === 'PATIENT_ARCHIVED' &&
              e.actorId === receptionist.id &&
              e.entityId === other.id &&
              e.metadata === null,
          ).length,
          1,
        );
        assert.ok(
          (await request(admin, '/audit-logs')).data.every(
            (e) => e.entityType !== 'Patient',
          ),
        );
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        console.log(
          'PASS patient registration, tenant isolation, role projections, validation, ownership, duplicate protection, profile updates, archive dependencies, history preservation and audit',
        );
        throw rollback;
      },
      { timeout: 120000, maxWait: 10000 },
    );
  } catch (error) {
    if (error !== rollback) {
      console.error(
        `Patient HTTP integration failed at ${stage}. No secrets logged.`,
      );
      // Never print raw exception messages, queries, payloads, IDs or stack traces.
      if (error?.code === 'ERR_ASSERTION') {
        console.error('A test assertion failed.');
      } else if (
        typeof error?.code === 'string' &&
        /^P[0-9]{4}$/.test(error.code)
      ) {
        console.error(`Prisma error code: ${error.code}.`);
        if (
          typeof error?.meta?.code === 'string' &&
          /^[0-9A-Z]{5}$/.test(error.meta.code)
        ) {
          console.error(`Database SQLSTATE: ${error.meta.code}.`);
        }
      }
      process.exitCode = 1;
    } else
      console.log(
        'All patient HTTP checks passed; temporary database fixtures rolled back.',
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
  console.error('Patient HTTP integration failed. No secrets logged.');
  process.exitCode = 1;
});
