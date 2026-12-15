// Real independent connections and committed writes, but only in a new randomly named disposable local database.
// No constraints/triggers are disabled and no application data is copied, reset or deleted.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { readFileSync, mkdtempSync, rmSync, readdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { fictionalPdf } = require('./attachment-fixture.cjs');
const { assertPublished, assertInbox, assertLinkedRecord } = require('./notification-publisher-http.cjs');
const { publishNotification } = require('../dist/notifications/notification-publisher.js');
const { resolve, join } = require('node:path');
const { Client } = require('pg');
const { localConfig } = require('../prisma/local-db.cjs');
const { createDatabaseClient } = require('../dist/database/client.js');
const { loadAuthConfig } = require('../dist/auth/auth-env.js');
const { connectAuthRedis, rateKey } = require('../dist/auth/auth-redis.js');
const { AuthRuntime } = require('../dist/auth/auth-runtime.js');
const { createAuthApplication } = require('../dist/auth/http-application.js');
const { hashPassword } = require('../dist/auth/password.js');
const { ROLES } = require('../dist/auth/role-grants.js');
const {
  sessionKey,
  sessionEpochKey,
} = require('../dist/auth/session-store.js');
const { RefreshCredentials } = require('../dist/auth/refresh-credential.js');
const { localDate, addDays } = require('../dist/availability/slot-policy.js');
const { slotCacheKey } = require('../dist/availability/slot-cache.js');

async function main() {
  const { owner, app: appUrl } = localConfig();
  const name = 'medcore_test_booking_' + randomBytes(12).toString('hex');
  assert.match(name, /^medcore_test_booking_[0-9a-f]{24}$/);
  const admin = new Client({
    connectionString: owner.toString(),
    connectionTimeoutMillis: 5000,
  });
  let created = false,
    setup,
    db,
    redis,
    server,
    stage = 'disposable database setup';
  const cleanup = new Set(),
    config = {
      ...loadAuthConfig('development'),
      jwtSecret: randomBytes(32),
      csrfSecret: randomBytes(32),
      challengeSecret: randomBytes(32),
    };
  const origin = config.allowedOrigin,
    creds = new RefreshCredentials(config.challengeSecret),
    password = 'FictionalBookingOnly9!';
  const zone = 'Asia/Kolkata',
    clinicalKey = randomBytes(32).toString('hex');
  const priorStorage = process.env.MEDCORE_ATTACHMENT_DIR,
    attachmentRoot = mkdtempSync(join(tmpdir(), 'medcore-attachment-http-'));
  process.env.MEDCORE_ATTACHMENT_DIR = attachmentRoot;
  try {
    await admin.connect();
    assert.deepEqual(
      (
        await admin.query(
          'SELECT current_database() AS db,current_user AS username',
        )
      ).rows[0],
      { db: 'medcore', username: 'medcore' },
    );
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    created = true;
    owner.pathname = '/' + name;
    appUrl.pathname = '/' + name;
    setup = new Client({
      connectionString: owner.toString(),
      connectionTimeoutMillis: 5000,
    });
    await setup.connect();
    assert.equal(
      (await setup.query('SELECT current_database() AS db')).rows[0].db,
      name,
    );
    for (const migration of [
      '20261210000100_initial',
      '20261210000200_native_integrity',
      '20261212000300_appointment_reminders',
      '20261212000400_emr_history_source',
      '20261212000500_prescription_snapshot',
      '20261212000600_ward_assignments',
      '20261212000700_admission_visit',
      '20261212000800_medication_administration',
      '20261213000900_notification_realtime',
    ])
      await setup.query(
        readFileSync(
          resolve(
            __dirname,
            '../prisma/migrations',
            migration,
            'migration.sql',
          ),
          'utf8',
        ),
      );
    for (const role of ROLES)
      await setup.query(
        'INSERT INTO "Role" ("code","name") VALUES ($1::"RoleCode",$2::text)',
        [role, role],
      );
    // The runtime login in this disposable database has the same privileges as the local application.
    await setup.query(`GRANT CONNECT ON DATABASE "${name}" TO medcore_app;
      GRANT USAGE ON SCHEMA public TO medcore_app;
      GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO medcore_app;
      REVOKE INSERT,UPDATE,DELETE ON TABLE "Role" FROM medcore_app;
      REVOKE UPDATE,DELETE ON TABLE "ClinicalNote","Vitals","MedicationAdministration","MedicalRecordAttachment","LabResult","LabApproval","AuditLog","StockMovement","Allergy","MedicationHistory","Vaccination","FamilyHistory","PrescriptionItem" FROM medcore_app;
      REVOKE DELETE ON TABLE "MedicalRecord","Prescription","BedAllocation" FROM medcore_app;`);
    await setup.end();
    setup = null;
    db = createDatabaseClient(appUrl.toString());
    await db.$connect();
    assert.deepEqual(
      (
        await db.$queryRaw`SELECT current_database() AS db,current_user AS username`
      )[0],
      { db: name, username: 'medcore_app' },
    );
    redis = await connectAuthRedis(config);
    const rateSubjects = ['127.0.0.1', '::ffff:127.0.0.1'];
    const scenarioRateKeys = rateSubjects.flatMap((subject) =>
      ['auth', 'api'].map((bucket) => rateKey(config, bucket, subject)),
    );
    for (const key of scenarioRateKeys) cleanup.add(key);
    // Each major scenario represents separate auth and API rate windows. The HMAC
    // secret above is freshly randomized for this disposable run, so only this run's
    // four exact keys are removed. Never reset in request(), retry 429, or change RATE_LIMITS.
    // Dedicated auth:check-infra and auth:check-http still test real limit enforcement.
    async function nextScenarioRateWindow() {
      await redis.del(scenarioRateKeys);
    }
    const encoded = await hashPassword(password),
      hospitalA = randomUUID(),
      hospitalB = randomUUID(),
      dept = randomUUID(),
      foreignDept = randomUUID();
    const clients = await db.$transaction(
      async (tx) => {
        for (const h of [hospitalA, hospitalB])
          await tx.$executeRaw`INSERT INTO "Hospital" ("id","name","status","timeZone","verifiedAt","updatedAt") VALUES (${h}::uuid,'Fictional Booking Hospital','VERIFIED',${zone},clock_timestamp(),clock_timestamp())`;
        for (const [h, d] of [
          [hospitalA, dept],
          [hospitalB, foreignDept],
        ])
          await tx.$executeRaw`INSERT INTO "Department" ("id","hospitalId","name","updatedAt") VALUES (${d}::uuid,${h}::uuid,'Fictional Department',clock_timestamp())`;
        async function fixture(role, tenant, labApproval = false) {
          const id = randomUUID(),
            email = `${randomUUID()}@example.invalid`;
          await tx.$executeRaw`INSERT INTO "User" ("id","name","email","roleCode","active","emailVerifiedAt","passwordHash","updatedAt") VALUES (${id}::uuid,${'Fictional ' + role},${email},${role}::"RoleCode",true,clock_timestamp(),${encoded},clock_timestamp())`;
          if (tenant)
            await tx.$executeRaw`INSERT INTO "HospitalMembership" ("userId","hospitalId","labApprovalAllowed","updatedAt") VALUES (${id}::uuid,${tenant}::uuid,${labApproval},clock_timestamp())`;
          return {
            id,
            email,
            tenant,
            role,
            cookies: new Map(),
            access: null,
            csrf: null,
          };
        }
        async function patient(tenant) {
          const c = await fixture('PATIENT', tenant);
          c.patientId = randomUUID();
          await tx.$executeRaw`INSERT INTO "Patient" ("id","hospitalId","patientNumber","name","dateOfBirth","sex","updatedAt") VALUES (${c.patientId}::uuid,${tenant}::uuid,${'DEMO-' + c.patientId},'Fictional Patient','2000-01-01'::date,'unknown',clock_timestamp())`;
          await tx.$executeRaw`INSERT INTO "PatientAccount" ("id","hospitalId","patientId","userId","updatedAt") VALUES (${randomUUID()}::uuid,${tenant}::uuid,${c.patientId}::uuid,${c.id}::uuid,clock_timestamp())`;
          return c;
        }
        async function doctor(tenant, department) {
          const c = await fixture('DOCTOR', tenant);
          c.doctorId = randomUUID();
          await tx.$executeRaw`INSERT INTO "StaffDepartment" ("id","hospitalId","userId","departmentId","updatedAt") VALUES (${randomUUID()}::uuid,${tenant}::uuid,${c.id}::uuid,${department}::uuid,clock_timestamp())`;
          await tx.$executeRaw`INSERT INTO "Doctor" ("id","hospitalId","userId","specialisation","consultationFee","active","updatedAt") VALUES (${c.doctorId}::uuid,${tenant}::uuid,${c.id}::uuid,'Fictional Medicine',500,true,clock_timestamp())`;
          await tx.$executeRaw`INSERT INTO "DoctorDepartment" ("id","hospitalId","doctorId","departmentId","updatedAt") VALUES (${randomUUID()}::uuid,${tenant}::uuid,${c.doctorId}::uuid,${department}::uuid,clock_timestamp())`;
          for (let weekday = 0; weekday < 7; weekday++)
            await tx.$executeRaw`INSERT INTO "DoctorAvailability" ("id","hospitalId","doctorId","departmentId","weekday","startMinute","endMinute","slotMinutes","updatedAt") VALUES (${randomUUID()}::uuid,${tenant}::uuid,${c.doctorId}::uuid,${department}::uuid,${weekday},540,720,30,clock_timestamp())`;
          return c;
        }
        return {
          admin: await fixture('HOSPITAL_ADMIN', hospitalA),
          reception: await fixture('RECEPTIONIST', hospitalA),
          accountant: await fixture('ACCOUNTANT', hospitalA),
          foreignAccountant: await fixture('ACCOUNTANT', hospitalB),
          foreign: await fixture('RECEPTIONIST', hospitalB),
          nurse: await fixture('NURSE', hospitalA),
          otherNurse: await fixture('NURSE', hospitalA),
          foreignNurse: await fixture('NURSE', hospitalB),
          pharmacist: await fixture('PHARMACIST', hospitalA),
          secondPharmacist: await fixture('PHARMACIST', hospitalA),
          foreignPharmacist: await fixture('PHARMACIST', hospitalB),
          lab: await fixture('LAB_TECHNICIAN', hospitalA),
          seniorLab: await fixture('LAB_TECHNICIAN', hospitalA, true),
          secondSeniorLab: await fixture('LAB_TECHNICIAN', hospitalA, true),
          foreignSeniorLab: await fixture('LAB_TECHNICIAN', hospitalB, true),
          platform: await fixture('SUPER_ADMIN', null),
          doctor1: await doctor(hospitalA, dept),
          doctor2: await doctor(hospitalA, dept),
          foreignDoctor: await doctor(hospitalB, foreignDept),
          patient1: await patient(hospitalA),
          patient2: await patient(hospitalA),
          foreignPatient: await patient(hospitalB),
        };
      },
      { timeout: 30000 },
    );
    let race = null,
      dispensingRace = null,
      failEncounterAudit = false,
      failBookingAudit = false,
      failClinicalAudit = false,
      failFacilityAudit = false,
      failInvoiceAudit = false,
      failInventoryAudit = false,
      failLabAudit = false,
      failNotificationDelivery = false;
    // Test-only barrier immediately before the booking service acquires the target doctor's row lock.
    // Both actual transactions must be active on different PostgreSQL connections at the same time.
    const database = {
      $transaction: (work) =>
        db.$transaction(
          async (tx) =>
            work({
              $queryRaw: async (parts, ...args) => {
                const active = race;
                if (active && parts.join('?').includes('FOR UPDATE OF u')) {
                  const [row] =
                    await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
                  active.pids.add(row.pid);
                  active.arrivals++;
                  if (active.arrivals === 2) active.release();
                  await active.ready;
                }
                // Stop both fulfillment transactions after authorization has locked
                // their own accounts, but before either obtains the shared tenant
                // patient/inventory lock. A single request can acquire that tenant
                // lock again during billing; count only its first arrival.
                const dispensing = dispensingRace;
                if (dispensing && dispensing.arrivals < 2 && args[0] === hospitalA
                  && parts.join('?').includes('pg_advisory_xact_lock(hashtextextended(?::text, 94672778::bigint))')) {
                  const [row] = await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
                  if (!dispensing.pids.has(row.pid)) {
                    dispensing.pids.add(row.pid);
                    dispensing.arrivals++;
                    if (dispensing.arrivals === 2) dispensing.release();
                  }
                  await dispensing.ready;
                }
                return tx.$queryRaw(parts, ...args);
              },
              $executeRaw: (parts, ...args) => {
                if (failNotificationDelivery && parts.join('?').includes('INSERT INTO "NotificationDelivery"'))
                  throw new Error('Simulated notification delivery-record failure');
                if (failLabAudit && args.some(a => ['LAB_TEST_CREATED', 'LAB_TEST_UPDATED', 'LAB_ORDER_CREATED', 'LAB_SAMPLE_COLLECTED', 'LAB_PROCESSING_STARTED', 'LAB_RESULTS_SUBMITTED', 'LAB_PDF_UPLOADED', 'LAB_REPORT_APPROVED', 'LAB_REPORT_REJECTED'].includes(a)))
                  throw new Error('Simulated lab audit failure');
                if (failInventoryAudit && args.some(a => ['MEDICINE_BATCH_RECEIVED', 'PRESCRIPTION_VERIFIED'].includes(a)))
                  throw new Error('Simulated inventory audit failure');
                if (
                  failInvoiceAudit &&
                  args.some((a) =>
                    [
                      'INVOICE_DRAFT_CREATED',
                      'INVOICE_DRAFT_ITEM_ADDED',
                      'INVOICE_DEPARTMENT_ITEMS_ADDED',
                      'INVOICE_FINALIZED',
                      'INVOICE_DRAFT_ITEM_REMOVED',
                      'CASH_PAYMENT_RECORDED',
                      'ONLINE_CHECKOUT_RESERVED',
                      'ONLINE_CHECKOUT_REFERENCE_BOUND',
                      'ONLINE_CHECKOUT_EXPIRED',
                      'ONLINE_PAYMENT_CONFIRMED',
                      'DEMO_PAYMENT_CONFIRMED',
                      'INSURANCE_CLAIM_CREATED',
                      'INSURANCE_CLAIM_STATUS_CHANGED',
                      'INSURANCE_DOCUMENT_UPLOADED',
                      'PAYMENT_RECONCILED',
                    ].includes(a),
                  )
                )
                  throw new Error('Simulated invoice audit failure');
                if (failFacilityAudit && args.includes('BED_CREATED'))
                  throw new Error('Simulated facility audit failure');
                if (
                  failClinicalAudit &&
                  args.some((a) =>
                    [
                      'CLINICAL_NOTE_ADDED',
                      'MEDICAL_HISTORY_ADDED',
                      'MEDICAL_RECORD_RELEASED',
                      'MEDICAL_ATTACHMENT_ADDED',
                      'DOCTOR_SIGNATURE_UPDATED',
                      'PRESCRIPTION_ISSUED',
                      'BED_ADMITTED',
                      'BED_DISCHARGED',
                      'VITALS_RECORDED',
                      'MEDICATION_ADMINISTRATION_RECORDED',
                    ].includes(a),
                  )
                )
                  throw new Error('Simulated clinical audit failure');
                if (failEncounterAudit && args.includes('APPOINTMENT_STARTED'))
                  throw new Error('Simulated encounter audit failure');
                if (
                  failBookingAudit &&
                  parts.join('?').includes("'APPOINTMENT_BOOKED'")
                )
                  throw new Error('Simulated booking audit failure');
                return tx.$executeRaw(parts, ...args);
              },
            }),
          { timeout: 30000, maxWait: 10000 },
        ),
    };
    const runtime = new AuthRuntime(
      config,
      database,
      redis,
      encoded,
      async () => {},
      null,
      undefined,
      clinicalKey,
    );
    server = await createAuthApplication(runtime);
    await server.listen(0, '127.0.0.1');
    const base = await server.getUrl();
    const anon = { cookies: new Map(), access: null, csrf: null };
    async function request(
      c,
      path,
      {
        method = 'GET',
        body,
        expected = 200,
        csrf = true,
        binary = false,
        pdfResponse = false,
      } = {},
    ) {
      const headers = { Origin: origin };
      if (c.cookies.size)
        headers.Cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
      if (c.access) headers.Authorization = `Bearer ${c.access}`;
      if (csrf && c.csrf) headers['X-CSRF-Token'] = c.csrf;
      if (method !== 'GET' && !(body instanceof FormData))
        headers['Content-Type'] = 'application/json';
      const res = await fetch(base + path, {
        method,
        headers,
        signal: AbortSignal.timeout(pdfResponse ? 60000 : 35000),
        ...(method === 'GET'
          ? {}
          : {
              body:
                body instanceof FormData ? body : JSON.stringify(body ?? {}),
            }),
      });
      const allowed = Array.isArray(expected) ? expected : [expected];
      if (pdfResponse && res.ok) {
        assert.ok(allowed.includes(res.status));
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.equal(res.headers.get('content-type'), 'application/pdf');
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.match(
          res.headers.get('content-disposition'),
          path.startsWith('/lab-orders/')
            ? /^attachment; filename="lab-report-[0-9a-f-]+\.pdf"$/
            : path.startsWith('/invoices/')
              ? /^attachment; filename="invoice-[0-9a-f-]+\.pdf"$/
              : path.startsWith('/payments/')
                ? /^attachment; filename="receipt-[0-9a-f-]+\.pdf"$/
                : /^attachment; filename="prescription-[0-9a-f-]+\.pdf"$/,
        );
        const bytes = Buffer.from(await res.arrayBuffer());
        assert.equal(res.headers.get('content-length'), String(bytes.length));
        assert.ok(bytes.length > 100 && bytes.length <= 8 * 1024 * 1024);
        assert.equal(bytes.subarray(0, 5).toString('ascii'), '%PDF-');
        assert.match(bytes.subarray(-256).toString('ascii'), /%%EOF/);
        return { status: res.status, bytes };
      }
      if (binary && res.ok) {
        assert.ok(allowed.includes(res.status));
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.equal(
          res.headers.get('content-type'),
          'application/octet-stream',
        );
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.match(
          res.headers.get('content-disposition'),
          /^attachment; filename="[A-Za-z0-9 _.-]+"$/,
        );
        const bytes = Buffer.from(await res.arrayBuffer());
        assert.equal(res.headers.get('content-length'), String(bytes.length));
        return { status: res.status, bytes };
      }
      const data = await res.json();
      if (!allowed.includes(res.status))
        console.error(
          `HTTP ${method} mismatch: expected ${allowed.join('/')}, received ${res.status}.`,
        );
      assert.ok(allowed.includes(res.status));
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(data.success, res.ok);
      for (const cookie of res.headers.getSetCookie()) {
        const pair = cookie.split(';')[0],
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
      return { status: res.status, ...data };
    }
    async function csrf(c) {
      c.csrf = (await request(c, '/csrf')).data.csrfToken;
    }
    async function mutate(c, path, method, body, expected = 200) {
      await csrf(c);
      return request(c, path, { method, body, expected });
    }
    const {
      admin: ha,
      reception,
      accountant,
      foreign,
      nurse,
      otherNurse,
      foreignNurse,
      pharmacist,
      foreignPharmacist,
      platform,
      doctor1,
      doctor2,
      patient1,
      patient2,
      foreignPatient,
    } = clients;
    stage = 'real authenticated sessions';
    for (const c of Object.values(clients)) {
      const result = await mutate(c, '/auth/login', 'POST', {
        email: c.email,
        password,
      });
      assert.equal(result.data.status, 'AUTHENTICATED');
      assert.equal(result.data.session.user.id, c.id);
      c.access = result.data.session.accessToken;
    }
    stage = 'account lock compatibility for notification recipient references';
    const lockPeer = new Client({ connectionString: appUrl.toString(), connectionTimeoutMillis: 5000, query_timeout: 5000 });
    try {
      await lockPeer.connect();
      const checked = await runtime.accounts.authorized(pharmacist.access, async (_tx, account) => {
        assert.equal(account.profile.id, pharmacist.id);
        // A foreign-key insert needs KEY SHARE. It must not wait on an
        // authorized transaction holding the recipient's account row.
        const shared = await lockPeer.query('SELECT 1 FROM "User" WHERE "id"=$1::uuid FOR KEY SHARE NOWAIT', [pharmacist.id]);
        assert.equal(shared.rowCount, 1);
        // The same lock must still block concurrent account updates or a
        // competing authorization transaction; NOWAIT fails immediately.
        await assert.rejects(lockPeer.query('SELECT 1 FROM "User" WHERE "id"=$1::uuid FOR NO KEY UPDATE NOWAIT', [pharmacist.id]), { code: '55P03' });
        return true;
      });
      assert.equal(checked, true);
    } finally {
      await lockPeer.end();
    }
    console.log('PASS live account writer serialization and compatible notification foreign-key locking on independent connections');
    stage = 'facility directory and scoped ward assignment';
    const ward = (
      await mutate(ha, '/wards', 'POST', { name: 'Fictional Ward A' }, 201)
    ).data;
    assert.equal(ward.hospitalId, hospitalA);
    assert.equal(ward.kind, 'WARD');
    assert.equal(ward.activeBeds, 0);
    await mutate(ha, '/wards', 'POST', { name: 'fictional ward a' }, 409);
    await mutate(
      ha,
      '/wards',
      'POST',
      { name: 'Forged', hospitalId: hospitalB },
      400,
    );
    for (const c of [reception, patient1, pharmacist, platform])
      await request(c, '/wards', { expected: 403 });
    await mutate(nurse, '/wards', 'POST', { name: 'Unauthorized' }, 403);
    await request(ha, '/wards', { expected: 200 });
    await request(ha, '/wards?limit=101', { expected: 400 });
    await request(ha, '/wards', {
      method: 'POST',
      body: { name: 'No CSRF' },
      csrf: false,
      expected: 403,
    });
    const otherWardId = randomUUID();
    await db.$executeRaw`INSERT INTO "Ward" ("id","hospitalId","name","updatedAt") VALUES (${otherWardId}::uuid,${hospitalB}::uuid,'Fictional Foreign Ward',clock_timestamp())`;
    await mutate(
      ha,
      '/rooms',
      'POST',
      { name: 'Foreign parent', parentId: otherWardId, chargePerDay: '1.00' },
      404,
    );
    await mutate(
      ha,
      `/wards/${otherWardId}`,
      'PATCH',
      { name: 'Foreign' },
      404,
    );
    const room = (
      await mutate(
        ha,
        '/rooms',
        'POST',
        { name: 'Fictional Room 1', parentId: ward.id, chargePerDay: '450.5' },
        201,
      )
    ).data;
    assert.equal(room.chargePerDay, '450.50');
    assert.equal(room.parentId, ward.id);
    failFacilityAudit = true;
    try {
      await mutate(
        ha,
        '/beds',
        'POST',
        { name: 'Rollback bed', parentId: room.id },
        503,
      );
    } finally {
      failFacilityAudit = false;
    }
    assert.equal((await request(ha, `/beds?roomId=${room.id}`)).meta.total, 0);
    const bed = (
      await mutate(
        ha,
        '/beds',
        'POST',
        { name: 'Fictional Bed 1', parentId: room.id },
        201,
      )
    ).data;
    const bed2 = (
      await mutate(
        ha,
        '/beds',
        'POST',
        { name: 'Fictional Bed 2', parentId: room.id },
        201,
      )
    ).data;
    assert.equal(bed.chargePerDay, '450.50');
    assert.equal(bed.activeBeds, 1);
    assert.equal(bed.occupiedBeds, 0);
    assert.equal((await request(ha, '/wards')).data[0].activeBeds, 2);
    await mutate(ha, `/wards/${ward.id}`, 'PATCH', { active: false }, 409);
    await mutate(ha, `/rooms/${room.id}`, 'PATCH', { active: false }, 409);
    await mutate(
      ha,
      `/beds/${bed2.id}`,
      'PATCH',
      { parentId: randomUUID() },
      400,
    );
    assert.equal((await request(nurse, '/wards')).meta.total, 0);
    assert.equal((await request(otherNurse, '/wards')).meta.total, 0);
    assert.equal((await request(doctor1, '/wards')).meta.total, 0);
    await mutate(
      ha,
      `/wards/${ward.id}`,
      'PATCH',
      { addNurseId: foreignNurse.id },
      404,
    );
    await mutate(
      ha,
      `/wards/${ward.id}`,
      'PATCH',
      { addNurseId: doctor1.id },
      404,
    );
    const assigned = (
      await mutate(ha, `/wards/${ward.id}`, 'PATCH', { addNurseId: nurse.id })
    ).data;
    assert.deepEqual(
      assigned.nurses.map((n) => n.id),
      [nurse.id],
    );
    assert.equal((await request(nurse, '/wards')).data[0].nurses.length, 0);
    assert.equal(
      (await request(nurse, `/rooms?wardId=${ward.id}`)).meta.total,
      1,
    );
    assert.equal(
      (await request(nurse, `/beds?roomId=${room.id}`)).meta.total,
      2,
    );
    assert.equal(
      (await request(otherNurse, `/rooms?wardId=${ward.id}`)).meta.total,
      0,
    );
    assert.equal(
      (await request(foreignNurse, `/rooms?wardId=${ward.id}`)).meta.total,
      0,
    );
    await mutate(ha, `/wards/${ward.id}`, 'PATCH', { removeNurseId: nurse.id });
    assert.equal((await request(nurse, '/wards')).meta.total, 0);
    await mutate(ha, `/wards/${ward.id}`, 'PATCH', { addNurseId: nurse.id });
    // A disposable fixture exercises real occupancy before the admission endpoint is implemented.
    const allocationId = randomUUID(),
      careId = randomUUID();
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`INSERT INTO "BedAllocation" ("id","hospitalId","bedId","patientId","admittedById","admittedAt","chargePerDay","updatedAt") VALUES (${allocationId}::uuid,${hospitalA}::uuid,${bed.id}::uuid,${patient2.patientId}::uuid,${nurse.id}::uuid,clock_timestamp()-interval '10 seconds',450.50,clock_timestamp())`;
      await tx.$executeRaw`INSERT INTO "PatientCareAssignment" ("id","hospitalId","patientId","staffId","startsAt","updatedAt") VALUES (${careId}::uuid,${hospitalA}::uuid,${patient2.patientId}::uuid,${doctor1.id}::uuid,clock_timestamp()-interval '10 seconds',clock_timestamp())`;
    });
    const occupied = (await request(nurse, `/beds?roomId=${room.id}`)).data;
    assert.equal(occupied.find((b) => b.id === bed.id).occupiedBeds, 1);
    assert.ok(
      occupied.every(
        (b) =>
          !Object.hasOwn(b, 'patientId') && !Object.hasOwn(b, 'patientName'),
      ),
    );
    assert.equal((await request(ha, '/wards')).data[0].occupiedBeds, 1);
    assert.deepEqual(
      (await request(doctor1, `/beds?roomId=${room.id}`)).data.map((b) => b.id),
      [bed.id],
    );
    assert.equal((await request(doctor2, '/wards')).meta.total, 0);
    await mutate(ha, `/beds/${bed.id}`, 'PATCH', { active: false }, 409);
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "BedAllocation" SET "dischargedAt"=clock_timestamp(),"dischargedById"=${nurse.id}::uuid,"updatedAt"=clock_timestamp() WHERE "id"=${allocationId}::uuid`;
      await tx.$executeRaw`UPDATE "PatientCareAssignment" SET "endsAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE "id"=${careId}::uuid`;
    });
    assert.equal((await request(doctor1, '/wards')).meta.total, 0);
    await mutate(ha, `/beds/${bed.id}`, 'PATCH', { active: false });
    await mutate(ha, `/beds/${bed2.id}`, 'PATCH', { active: false });
    await mutate(ha, `/rooms/${room.id}`, 'PATCH', { active: false });
    await mutate(ha, `/wards/${ward.id}`, 'PATCH', { active: false });
    await mutate(ha, `/rooms/${room.id}`, 'PATCH', { active: true }, 409);
    assert.equal((await request(nurse, '/wards')).meta.total, 0);
    await mutate(ha, `/wards/${ward.id}`, 'PATCH', { active: true });
    await mutate(ha, `/rooms/${room.id}`, 'PATCH', { active: true });
    await mutate(ha, `/beds/${bed.id}`, 'PATCH', { active: true });
    const auditCount =
      await db.$queryRaw`SELECT count(*)::int AS total FROM "AuditLog" WHERE "hospitalId"=${hospitalA}::uuid AND "entityType"='Bed' AND "action"='BED_CREATED'`;
    assert.equal(auditCount[0].total, 2);
    console.log(
      'PASS facility hierarchy, exact charges, role and tenant scope, nurse assignment revocation, occupied-bed protection, current care projection and audit rollback',
    );
    await nextScenarioRateWindow();
    const day = addDays(localDate(zone, Date.now()), 7);
    async function slots(doctor) {
      const query = { from: day, to: day, departmentId: dept },
        schedule = (
          await request(ha, `/doctors/${doctor.doctorId}/availability`)
        ).data;
      cleanup.add(slotCacheKey(schedule, query));
      return (
        await request(
          reception,
          `/doctors/${doctor.doctorId}/slots?from=${day}&to=${day}&departmentId=${dept}`,
        )
      ).data.slots;
    }
    const a = await slots(doctor1),
      b = await slots(doctor2);
    assert.equal(a.length, 6);
    assert.equal(b.length, 6);
    const input = (s) => ({
      doctorId: s.doctorId,
      departmentId: s.departmentId,
      slotId: s.id,
    });
    async function reminderIntents(id) {
      const rows =
        await db.$queryRaw`SELECT "leadMinutes","scheduleVersion","dueAt" FROM "AppointmentReminder" WHERE "hospitalId"=${hospitalA}::uuid AND "appointmentId"=${id}::uuid ORDER BY "leadMinutes"`;
      return rows.map((r) => ({
        leadMinutes: r.leadMinutes,
        scheduleVersion: r.scheduleVersion,
        dueAt: r.dueAt.toISOString(),
      }));
    }
    function expectedIntents(
      appointment,
      version = appointment.version,
      leads = [60, 1440],
    ) {
      return leads.map((leadMinutes) => ({
        leadMinutes,
        scheduleVersion: version,
        dueAt: new Date(
          new Date(appointment.startsAt).getTime() - leadMinutes * 60000,
        ).toISOString(),
      }));
    }

    const first = input(a[0]);
    stage = 'strict scope, CSRF, and input validation';
    await request(anon, '/appointments', { expected: 401 });
    await request(nurse, '/appointments', { expected: 403 });
    await request(platform, '/appointments', { expected: 403 });
    await request(patient1, '/appointments', {
      method: 'POST',
      body: first,
      csrf: false,
      expected: 403,
    });
    await mutate(ha, '/appointments', 'POST', first, 403);
    await mutate(nurse, '/appointments', 'POST', first, 403);
    await mutate(
      patient1,
      '/appointments',
      'POST',
      { ...first, patientId: patient2.patientId },
      403,
    );
    await mutate(
      reception,
      '/appointments',
      'POST',
      { ...first, patientId: foreignPatient.patientId },
      404,
    );
    await mutate(
      foreign,
      '/appointments',
      'POST',
      { ...first, patientId: foreignPatient.patientId },
      404,
    );
    await mutate(
      patient1,
      '/appointments',
      'POST',
      { ...first, hospitalId: hospitalB },
      400,
    );
    await mutate(
      patient1,
      '/appointments',
      'POST',
      { ...first, departmentId: foreignDept },
      404,
    );
    await mutate(
      patient1,
      '/appointments',
      'POST',
      { ...first, slotId: b[0].id },
      409,
    );
    await request(reception, '/appointments?hospitalId=' + hospitalB, {
      expected: 400,
    });
    async function runRace(
      c1,
      p1,
      c2,
      p2,
      firstPath = '/appointments',
      firstMethod = 'POST',
      firstSuccess = 201,
    ) {
      await Promise.all([csrf(c1), csrf(c2)]);
      let release;
      const ready = new Promise((r) => {
        release = r;
      });
      const active = { pids: new Set(), arrivals: 0, ready, release };
      race = active;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        release();
      }, 10000);
      try {
        const results = await Promise.all([
          request(c1, firstPath, {
            method: firstMethod,
            body: p1,
            expected: [firstSuccess, 409],
          }),
          request(c2, '/appointments', {
            method: 'POST',
            body: p2,
            expected: [201, 409],
          }),
        ]);
        assert.equal(timedOut, false);
        assert.equal(active.arrivals, 2);
        assert.equal(active.pids.size, 2);
        assert.equal(results.filter((r) => r.status === 409).length, 1);
        assert.equal(
          results.find((r) => r.status === 409).error.code,
          'SLOT_UNAVAILABLE',
        );
        assert.equal(
          results.filter((r, i) => r.status === (i === 0 ? firstSuccess : 201))
            .length,
          1,
        );
        return results.find((r) => r.status < 300).data;
      } finally {
        release();
        clearTimeout(timer);
        race = null;
      }
    }
    stage = 'simultaneous same doctor slot, different patients';
    const winner = await runRace(patient1, first, patient2, first);
    assert.equal(winner.status, 'PENDING');
    assert.equal(winner.startsAt, a[0].startsAt);
    assert.equal(winner.emergency, false);
    assert.ok(
      [patient1.patientId, patient2.patientId].includes(winner.patientId),
    );
    stage = 'simultaneous same patient, different doctors';
    const second = await runRace(patient1, input(a[1]), reception, {
      ...input(b[1]),
      patientId: patient1.patientId,
    });
    assert.equal(second.patientId, patient1.patientId);
    stage = 'half-open adjacency, duplicate prevention and safe projections';
    const third = (
      await mutate(
        reception,
        '/appointments',
        'POST',
        { ...input(a[2]), patientId: patient1.patientId },
        201,
      )
    ).data;
    await mutate(
      reception,
      '/appointments',
      'POST',
      { ...input(a[2]), patientId: patient2.patientId },
      409,
    );
    const page = await request(
      ha,
      `/appointments?from=${day}&to=${day}&status=PENDING&page=1&limit=2`,
    );
    assert.equal(page.meta.total, 3);
    assert.equal(page.data.length, 2);
    assert.equal(page.meta.totalPages, 2);
    const own = (await request(patient1, '/appointments')).data;
    assert.ok(own.every((x) => x.patientId === patient1.patientId));
    assert.ok(
      own.some((x) => x.id === second.id) && own.some((x) => x.id === third.id),
    );
    const other = winner.patientId === patient1.patientId ? patient2 : patient1;
    await request(other, `/appointments/${winner.id}`, { expected: 404 });
    await request(foreign, `/appointments/${winner.id}`, { expected: 404 });
    const doc1 = (await request(doctor1, '/appointments')).data;
    assert.ok(doc1.every((x) => x.doctorId === doctor1.doctorId));
    await request(doctor2, `/appointments/${third.id}`, { expected: 404 });
    const detail = (await request(patient1, `/appointments/${third.id}`)).data;
    const { history, historyTruncated, ...summary } = detail;
    assert.deepEqual(summary, third);
    assert.equal(third.version, 0);
    assert.equal(historyTruncated, false);
    assert.equal(history.length, 1);
    assert.equal(history[0].action, 'APPOINTMENT_BOOKED');
    assert.equal(history[0].status, 'PENDING');
    assert.deepEqual(Object.keys(history[0]).sort(), [
      'action',
      'at',
      'status',
    ]);
    assert.deepEqual(
      Object.keys(summary).sort(),
      [
        'id',
        'hospitalId',
        'patientId',
        'doctorId',
        'departmentId',
        'startsAt',
        'endsAt',
        'status',
        'emergency',
        'version',
        'patientName',
        'patientNumber',
        'doctorName',
        'departmentName',
        'hospitalName',
        'timeZone',
      ].sort(),
    );
    stage = 'scoped appointment filters and reminder intents';
    const filters = (
      await request(
        ha,
        `/appointments?includeFilters=true&from=${day}&to=${day}&status=CANCELLED`,
      )
    ).meta.filters;
    assert.deepEqual(
      Object.keys(filters).sort(),
      [
        'hospitalId',
        'timeZone',
        'today',
        'doctors',
        'departments',
        'truncated',
      ].sort(),
    );
    assert.equal(filters.hospitalId, hospitalA);
    assert.equal(filters.timeZone, zone);
    assert.match(filters.today, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(filters.truncated, false);
    assert.deepEqual(
      filters.doctors.map((d) => d.id).sort(),
      [...new Set([winner, second, third].map((x) => x.doctorId))].sort(),
    );
    assert.deepEqual(
      filters.departments.map((d) => d.id),
      [dept],
    );
    assert.ok(
      filters.doctors.every(
        (d) => Object.keys(d).sort().join(',') === 'id,name',
      ),
    );
    const ownFilters = (
      await request(patient1, '/appointments?includeFilters=true')
    ).meta.filters;
    assert.deepEqual(
      ownFilters.doctors.map((d) => d.id).sort(),
      [...new Set(own.map((x) => x.doctorId))].sort(),
    );
    const doctorFilters = (
      await request(doctor1, '/appointments?includeFilters=true')
    ).meta.filters;
    assert.deepEqual(
      doctorFilters.doctors.map((d) => d.id),
      [doctor1.doctorId],
    );
    const foreignFilters = (
      await request(foreign, '/appointments?includeFilters=true')
    ).meta.filters;
    assert.equal(foreignFilters.hospitalId, hospitalB);
    assert.deepEqual(foreignFilters.doctors, []);
    assert.deepEqual(foreignFilters.departments, []);
    await request(nurse, '/appointments?includeFilters=true', {
      expected: 403,
    });
    await request(ha, '/appointments?includeFilters=false', { expected: 400 });
    for (const booked of [winner, second, third])
      assert.deepEqual(
        await reminderIntents(booked.id),
        expectedIntents(booked),
      );
    stage = 'booking audit rollback includes reminder intent';
    failBookingAudit = true;
    try {
      await mutate(patient1, '/appointments', 'POST', input(a[4]), 503);
    } finally {
      failBookingAudit = false;
    }
    const [atomic] =
      await db.$queryRaw`SELECT (SELECT count(*)::int FROM "Appointment") AS bookings,(SELECT count(*)::int FROM "AppointmentReminder") AS reminders,(SELECT count(*)::int FROM "AuditLog" WHERE "action"='APPOINTMENT_BOOKED') AS audits`;
    assert.deepEqual(atomic, { bookings: 3, reminders: 6, audits: 3 });
    stage =
      'retired/forged slot, inactive doctor and archived patient rejection';
    await db.$executeRaw`UPDATE "AppointmentSlot" SET "active"=false,"updatedAt"=clock_timestamp() WHERE "id"=${a[3].id}::uuid`;
    await mutate(patient2, '/appointments', 'POST', input(a[3]), 409);
    await db.$executeRaw`UPDATE "User" SET "active"=false,"updatedAt"=clock_timestamp() WHERE "id"=${doctor2.id}::uuid`;
    await mutate(patient2, '/appointments', 'POST', input(b[4]), 404);
    const archived = randomUUID();
    await db.$executeRaw`INSERT INTO "Patient" ("id","hospitalId","patientNumber","name","dateOfBirth","sex","deletedAt","updatedAt") VALUES (${archived}::uuid,${hospitalA}::uuid,${'DEMO-' + archived},'Fictional Archived','2000-01-01'::date,'unknown',clock_timestamp(),clock_timestamp())`;
    await mutate(
      reception,
      '/appointments',
      'POST',
      { ...input(a[4]), patientId: archived },
      404,
    );
    stage = 'committed database invariant and audit count';
    const [counts] =
      await db.$queryRaw`SELECT (SELECT count(*)::int FROM "Appointment") AS bookings,(SELECT count(*)::int FROM "AuditLog" WHERE "action"='APPOINTMENT_BOOKED') AS audits`;
    assert.deepEqual(counts, { bookings: 3, audits: 3 });
    console.log(
      'PASS real simultaneous requests on distinct PostgreSQL connections, one winner per doctor/patient interval, safe scope, slot validation, exact projections and transactional audit',
    );
    stage = 'management authorization, stale version and slot validation';
    const path = `/appointments/${third.id}`;
    await mutate(patient2, path + '/cancel', 'POST', { version: 0 }, 404);
    await mutate(
      foreign,
      path + '/reschedule',
      'PATCH',
      { version: 0, slotId: a[5].id },
      404,
    );
    await mutate(
      ha,
      path + '/status',
      'PATCH',
      { version: 0, status: 'CONFIRMED' },
      403,
    );
    await mutate(
      patient1,
      path + '/status',
      'PATCH',
      { version: 0, status: 'CONFIRMED' },
      403,
    );
    await mutate(
      doctor1,
      path + '/status',
      'PATCH',
      { version: 0, status: 'CONFIRMED' },
      403,
    );
    await mutate(
      reception,
      path + '/status',
      'PATCH',
      { version: 0, status: 'IN_PROGRESS' },
      403,
    );
    await request(patient1, path + '/cancel', {
      method: 'POST',
      body: { version: 0 },
      csrf: false,
      expected: 403,
    });
    await mutate(
      patient1,
      path + '/reschedule',
      'PATCH',
      { version: 0, slotId: b[5].id },
      409,
    );
    await mutate(
      patient1,
      path + '/reschedule',
      'PATCH',
      { version: 0, slotId: a[0].id },
      409,
    );
    await mutate(
      patient1,
      path + '/reschedule',
      'PATCH',
      { version: 0, slotId: a[3].id },
      409,
    );
    assert.equal((await request(patient1, path)).data.version, 0);
    stage = 'real simultaneous rescheduling and new booking';
    const raceWinner = await runRace(
      patient1,
      { version: 0, slotId: a[4].id },
      patient2,
      input(a[4]),
      path + '/reschedule',
      'PATCH',
      200,
    );
    const afterRace = (await request(patient1, path)).data;
    assert.equal(afterRace.version, raceWinner.id === third.id ? 1 : 0);
    assert.equal(
      afterRace.startsAt,
      raceWinner.id === third.id ? a[4].startsAt : a[2].startsAt,
    );
    assert.deepEqual(
      await reminderIntents(afterRace.id),
      expectedIntents(afterRace),
    );
    assert.deepEqual(
      await reminderIntents(raceWinner.id),
      expectedIntents(raceWinner),
    );
    const [raceCount] =
      await db.$queryRaw`SELECT count(*)::int AS total FROM "Appointment" WHERE "hospitalId"=${hospitalA}::uuid AND "doctorId"=${doctor1.doctorId}::uuid AND "slotId"=${a[4].id}::uuid AND "deletedAt" IS NULL AND "status" NOT IN ('CANCELLED','NO_SHOW')`;
    assert.equal(raceCount.total, 1);
    stage = 'reschedule, confirm, cancel, stale version and history';
    const moved = (
      await mutate(patient1, path + '/reschedule', 'PATCH', {
        version: afterRace.version,
        slotId: a[5].id,
      })
    ).data;
    assert.equal(moved.startsAt, a[5].startsAt);
    assert.equal(moved.version, afterRace.version + 1);
    assert.equal(moved.doctorId, third.doctorId);
    assert.equal(moved.departmentId, third.departmentId);
    assert.equal(moved.patientId, third.patientId);
    assert.deepEqual(await reminderIntents(moved.id), expectedIntents(moved));
    await mutate(
      patient1,
      path + '/cancel',
      'POST',
      { version: afterRace.version },
      409,
    );
    await nextScenarioRateWindow();
    await assertPublished(db, 'APPOINTMENT_CONFIRMED', hospitalA, moved.id, []);
    failNotificationDelivery = true;
    try { await mutate(reception, path + '/status', 'PATCH', { version: moved.version, status: 'CONFIRMED' }, 503); } finally { failNotificationDelivery = false; }
    assert.equal((await request(patient1, path)).data.status, 'PENDING');
    await assertPublished(db, 'APPOINTMENT_CONFIRMED', hospitalA, moved.id, []);
    const confirmed = (
      await mutate(reception, path + '/status', 'PATCH', {
        version: moved.version,
        status: 'CONFIRMED',
      })
    ).data;
    assert.equal(confirmed.status, 'CONFIRMED');
    assert.equal(confirmed.version, moved.version + 1);
    const confirmationNotice = (await assertPublished(db, 'APPOINTMENT_CONFIRMED', hospitalA, confirmed.id, [patient1])).get(patient1.id);
    await nextScenarioRateWindow();
    await assertInbox(request, patient1, 'APPOINTMENT_CONFIRMED', confirmed.id, confirmationNotice);
    await assertInbox(request, patient2, 'APPOINTMENT_CONFIRMED', confirmed.id);
    await assertInbox(request, doctor1, 'APPOINTMENT_CONFIRMED', confirmed.id);
    await assertInbox(request, foreignPatient, 'APPOINTMENT_CONFIRMED', confirmed.id);
    console.log('PASS transactional appointment confirmation notifications, patient-only channels and rollback');
    await nextScenarioRateWindow();
    stage = 'authorized appointment notification record link';
    const linkedAppointment = await assertLinkedRecord(request, patient1, confirmationNotice, 'APPOINTMENT_CONFIRMED', 'Appointment', confirmed.id);
    assert.equal(linkedAppointment.startsAt,confirmed.startsAt);
    assert.equal(linkedAppointment.status,'CONFIRMED');
    for (const c of [patient2,foreignPatient,doctor1]) await request(c, `/notifications/${confirmationNotice}/record`, { expected:404 });
    await request(patient1, `/notifications/${confirmationNotice}/record?hospitalId=${hospitalB}`, {expected:400});
    await request(ha, `/notifications/${confirmationNotice}/record`, {expected:403});
    // Disposable adversarial fixture: even an owned inbox item must not
    // grant access to another patient's source record. External-only rows
    // also remain outside the in-app record-link endpoint.
    const forgedNotice = randomUUID(), externalNotice = randomUUID();
    await db.$transaction(async tx => {
      for (const [id, recipient, channel] of [[forgedNotice,patient2,'IN_APP'],[externalNotice,patient1,'EMAIL']]) {
        await tx.$executeRaw`INSERT INTO "Notification" ("id","hospitalId","userId","type","title","message","linkedEntityType","linkedEntityId") VALUES (${id}::uuid,${hospitalA}::uuid,${recipient.id}::uuid,'APPOINTMENT_CONFIRMED','Fictional adversarial fixture','Fictional test','Appointment',${confirmed.id}::uuid)`;
        await tx.$executeRaw`INSERT INTO "NotificationDelivery" ("id","hospitalId","notificationId","channel","status","attempts","sentAt","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalA}::uuid,${id}::uuid,${channel}::"DeliveryChannel",'SENT',1,clock_timestamp(),clock_timestamp())`;
      }
    });
    try {
      await request(patient2, `/notifications/${forgedNotice}`, {expected:200});
      await request(patient2, `/notifications/${forgedNotice}/record`, {expected:404});
      await request(patient1, `/notifications/${externalNotice}/record`, {expected:404});
    } finally {
      await db.$transaction(async tx => {
        await tx.$executeRaw`DELETE FROM "NotificationDelivery" WHERE "hospitalId"=${hospitalA}::uuid AND "notificationId" IN (${forgedNotice}::uuid,${externalNotice}::uuid)`;
        await tx.$executeRaw`DELETE FROM "Notification" WHERE "hospitalId"=${hospitalA}::uuid AND "id" IN (${forgedNotice}::uuid,${externalNotice}::uuid)`;
      });
    }
    console.log('PASS linked appointment record, exact notification ownership, tenant denial and strict query');
    await nextScenarioRateWindow();
    assert.deepEqual(
      await reminderIntents(confirmed.id),
      expectedIntents(confirmed, moved.version),
    );
    await mutate(
      reception,
      path + '/status',
      'PATCH',
      { version: confirmed.version, status: 'NO_SHOW' },
      409,
    );
    const cancelled = (
      await mutate(
        patient1,
        path + '/cancel',
        'POST',
        { version: confirmed.version },
        201,
      )
    ).data;
    assert.equal(cancelled.status, 'CANCELLED');
    assert.equal(cancelled.version, confirmed.version + 1);
    assert.equal((await assertLinkedRecord(request, patient1, confirmationNotice, 'APPOINTMENT_CONFIRMED', 'Appointment', confirmed.id)).status, 'CANCELLED');
    assert.deepEqual(await reminderIntents(cancelled.id), []);
    const finalDetail = (await request(patient1, path)).data;
    assert.deepEqual(
      finalDetail.history.map((h) => h.action),
      [
        'APPOINTMENT_CANCELLED',
        'APPOINTMENT_CONFIRMED',
        ...Array(moved.version).fill('APPOINTMENT_RESCHEDULED'),
        'APPOINTMENT_BOOKED',
      ],
    );
    assert.equal(finalDetail.historyTruncated, false);
    const freed = (
      await request(
        reception,
        `/doctors/${doctor1.doctorId}/slots?from=${day}&to=${day}&departmentId=${dept}`,
      )
    ).data.slots;
    assert.ok(freed.some((s) => s.id === a[5].id));
    stage =
      'dependency guard, eligible archive and clinical history preservation';
    const recordId = randomUUID();
    await db.$executeRaw`INSERT INTO "MedicalRecord" ("id","hospitalId","patientId","doctorId","appointmentId","updatedAt") VALUES (${recordId}::uuid,${hospitalA}::uuid,${third.patientId}::uuid,${third.doctorId}::uuid,${third.id}::uuid,clock_timestamp())`;
    await mutate(
      reception,
      path,
      'DELETE',
      { version: cancelled.version },
      409,
    );
    assert.equal((await request(patient1, path)).data.status, 'CANCELLED');
    const otherPath = `/appointments/${winner.id}`,
      ownerPatient =
        winner.patientId === patient1.patientId ? patient1 : patient2;
    const cancelledWinner = (
      await mutate(
        ownerPatient,
        otherPath + '/cancel',
        'POST',
        { version: winner.version },
        201,
      )
    ).data;
    await mutate(
      ownerPatient,
      otherPath,
      'DELETE',
      { version: cancelledWinner.version },
      403,
    );
    const archivedResult = await mutate(reception, otherPath, 'DELETE', {
      version: cancelledWinner.version,
    });
    assert.deepEqual(archivedResult.data, { accepted: true });
    await request(ownerPatient, otherPath, { expected: 404 });
    await request(reception, otherPath, { expected: 404 });
    assert.deepEqual(await reminderIntents(winner.id), []);
    const [retained] =
      await db.$queryRaw`SELECT EXISTS(SELECT 1 FROM "Appointment" WHERE "id"=${winner.id}::uuid AND "deletedAt" IS NOT NULL AND "status"='CANCELLED') AS archived,EXISTS(SELECT 1 FROM "MedicalRecord" WHERE "id"=${recordId}::uuid AND "appointmentId"=${third.id}::uuid) AS history,(SELECT count(*)::int FROM "AuditLog" WHERE "entityId"=${winner.id} AND "action"='APPOINTMENT_ARCHIVED') AS audits`;
    assert.deepEqual(retained, { archived: true, history: true, audits: 1 });
    stage = 'confirmed elapsed appointment can be marked no-show';
    const pastSlot = randomUUID(),
      pastAppointment = randomUUID();
    await db.$executeRaw`INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt") VALUES (${pastSlot}::uuid,${hospitalA}::uuid,${doctor1.doctorId}::uuid,${dept}::uuid,clock_timestamp()-interval '2 days',clock_timestamp()-interval '2 days'+interval '30 minutes',clock_timestamp())`;
    await db.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status","updatedAt") SELECT ${pastAppointment}::uuid,"hospitalId",${patient2.patientId}::uuid,"doctorId","departmentId","id","startsAt","endsAt",'CONFIRMED',clock_timestamp() FROM "AppointmentSlot" WHERE "id"=${pastSlot}::uuid`;
    assert.deepEqual(await reminderIntents(pastAppointment), []);
    const noShow = (
      await mutate(
        reception,
        `/appointments/${pastAppointment}/status`,
        'PATCH',
        { version: 0, status: 'NO_SHOW' },
      )
    ).data;
    assert.equal(noShow.status, 'NO_SHOW');
    assert.equal(noShow.version, 1);
    const invoiceId = randomUUID();
    await db.$executeRaw`INSERT INTO "Invoice" ("id","hospitalId","patientId","appointmentId","invoiceNumber","updatedAt") VALUES (${invoiceId}::uuid,${hospitalA}::uuid,${patient2.patientId}::uuid,${pastAppointment}::uuid,${'DEMO-' + invoiceId},clock_timestamp())`;
    await mutate(
      reception,
      `/appointments/${pastAppointment}`,
      'DELETE',
      { version: 1 },
      409,
    );
    const [invoiceRetained] =
      await db.$queryRaw`SELECT EXISTS(SELECT 1 FROM "Invoice" WHERE "id"=${invoiceId}::uuid AND "appointmentId"=${pastAppointment}::uuid) AS retained`;
    assert.equal(invoiceRetained.retained, true);

    console.log(
      'PASS rescheduling/booking race, revision conflicts, confirmation, cancellation, no-show, status history, safe archive and dependency preservation',
    );
    await nextScenarioRateWindow();
    stage = 'emergency booking scope, encryption and availability bypass';
    const emergencyReason = 'Fictional emergency reason ' + randomUUID();
    const emergencyBody = {
      patientId: patient1.patientId,
      doctorId: doctor1.doctorId,
      departmentId: dept,
      reason: emergencyReason,
    };
    await db.$executeRaw`UPDATE "User" SET "active"=true,"updatedAt"=clock_timestamp() WHERE "id"=${doctor2.id}::uuid`;
    // Prove the emergency path does not require a weekly schedule; disposable database only.
    await db.$executeRaw`DELETE FROM "DoctorAvailability" WHERE "hospitalId"=${hospitalA}::uuid AND "doctorId"=${doctor1.doctorId}::uuid`;
    await request(reception, '/appointments/emergency', {
      method: 'POST',
      body: emergencyBody,
      csrf: false,
      expected: 403,
    });
    for (const c of [patient1, ha, doctor1, nurse, platform])
      await mutate(c, '/appointments/emergency', 'POST', emergencyBody, 403);
    await mutate(
      reception,
      '/appointments/emergency',
      'POST',
      { ...emergencyBody, reason: '' },
      400,
    );
    await mutate(
      reception,
      '/appointments/emergency',
      'POST',
      { ...emergencyBody, slotId: a[0].id },
      400,
    );
    await mutate(
      reception,
      '/appointments/emergency',
      'POST',
      { ...emergencyBody, patientId: foreignPatient.patientId },
      404,
    );
    await mutate(
      foreign,
      '/appointments/emergency',
      'POST',
      { ...emergencyBody, patientId: foreignPatient.patientId },
      404,
    );
    await mutate(
      reception,
      '/appointments/emergency',
      'POST',
      { ...emergencyBody, departmentId: foreignDept },
      404,
    );
    const emergencyCount = async () => (await db.$queryRaw`SELECT count(*)::int AS n FROM "Appointment" WHERE "hospitalId"=${hospitalA}::uuid AND "patientId"=${patient1.patientId}::uuid AND "emergency"`)[0].n;
    const priorEmergencyCount = await emergencyCount();
    failNotificationDelivery = true;
    try { await mutate(reception, '/appointments/emergency', 'POST', emergencyBody, 503); } finally { failNotificationDelivery = false; }
    assert.equal(await emergencyCount(), priorEmergencyCount);
    const emergency = (
      await mutate(
        reception,
        '/appointments/emergency',
        'POST',
        emergencyBody,
        201,
      )
    ).data;
    assert.deepEqual(await reminderIntents(emergency.id), []);
    assert.equal(emergency.emergency, true);
    assert.equal(emergency.status, 'PENDING');
    assert.equal(emergency.version, 0);
    const emergencyNotice = (await assertPublished(db, 'EMERGENCY_APPOINTMENT', hospitalA, emergency.id, [doctor1])).get(doctor1.id);
    await nextScenarioRateWindow();
    const alert = await assertInbox(request, doctor1, 'EMERGENCY_APPOINTMENT', emergency.id, emergencyNotice);
    assert.ok(!JSON.stringify(alert).includes(emergencyReason));
    for (const c of [patient1, doctor2, foreignPatient, reception]) await assertInbox(request, c, 'EMERGENCY_APPOINTMENT', emergency.id);
    console.log('PASS emergency notification only for assigned doctor, no clinical reason disclosure and transactional rollback');
    const linkedEmergency = await assertLinkedRecord(request, doctor1, emergencyNotice, 'EMERGENCY_APPOINTMENT', 'Appointment', emergency.id);
    assert.equal(linkedEmergency.emergency,true);
    assert.ok(!JSON.stringify(linkedEmergency).includes(emergencyReason));
    await request(doctor2, `/notifications/${emergencyNotice}/record`, {expected:404});
    await nextScenarioRateWindow();
    assert.equal(
      Date.parse(emergency.endsAt) - Date.parse(emergency.startsAt),
      30 * 60000,
    );
    assert.ok(!JSON.stringify(emergency).includes(emergencyReason));
    const [encrypted] =
      await db.$queryRaw`SELECT "slotId", "keyVersion", pgp_sym_decrypt("emergencyReasonCiphertext",${clinicalKey}::text) AS reason FROM "Appointment" WHERE "id"=${emergency.id}::uuid`;
    assert.equal(encrypted.slotId, null);
    assert.equal(encrypted.keyVersion, 1);
    assert.equal(
      encrypted.reason,
      emergencyReason,
      'Encrypted emergency reason must round-trip',
    );
    const [audit] =
      await db.$queryRaw`SELECT count(*)::int AS events,bool_or("metadata"::text LIKE ${'%' + emergencyReason + '%'}) AS leaked FROM "AuditLog" WHERE "entityId"=${emergency.id} AND "action"='APPOINTMENT_EMERGENCY_BOOKED'`;
    assert.deepEqual(audit, { events: 1, leaked: false });
    await mutate(
      reception,
      '/appointments/emergency',
      'POST',
      { ...emergencyBody, patientId: patient2.patientId },
      409,
    );
    await mutate(
      reception,
      '/appointments/emergency',
      'POST',
      { ...emergencyBody, doctorId: doctor2.doctorId },
      409,
    );
    const ep = `/appointments/${emergency.id}`;
    stage = 'doctor encounter authorization and transaction rollback';
    await mutate(
      doctor1,
      ep + '/status',
      'PATCH',
      { version: 0, status: 'IN_PROGRESS' },
      409,
    );
    await mutate(
      reception,
      ep + '/status',
      'PATCH',
      { version: 0, status: 'IN_PROGRESS' },
      403,
    );
    await mutate(
      patient1,
      ep + '/status',
      'PATCH',
      { version: 0, status: 'IN_PROGRESS' },
      403,
    );
    const confirmedEmergency = (
      await mutate(reception, ep + '/status', 'PATCH', {
        version: 0,
        status: 'CONFIRMED',
      })
    ).data;
    assert.equal(confirmedEmergency.version, 1);
    await mutate(
      doctor2,
      ep + '/status',
      'PATCH',
      { version: 1, status: 'IN_PROGRESS' },
      404,
    );
    await mutate(
      doctor1,
      ep + '/status',
      'PATCH',
      { version: 1, status: 'COMPLETED' },
      409,
    );
    failEncounterAudit = true;
    try {
      await mutate(
        doctor1,
        ep + '/status',
        'PATCH',
        { version: 1, status: 'IN_PROGRESS' },
        503,
      );
    } finally {
      failEncounterAudit = false;
    }
    const [rolledBack] =
      await db.$queryRaw`SELECT (SELECT count(*)::int FROM "MedicalRecord" WHERE "appointmentId"=${emergency.id}::uuid) AS records,(SELECT count(*)::int FROM "PatientCareAssignment" WHERE "patientId"=${patient1.patientId}::uuid AND "staffId"=${doctor1.id}::uuid) AS assignments,(SELECT "status"::text FROM "Appointment" WHERE "id"=${emergency.id}::uuid) AS status`;
    assert.deepEqual(rolledBack, {
      records: 0,
      assignments: 0,
      status: 'CONFIRMED',
    });
    const started = (
      await mutate(doctor1, ep + '/status', 'PATCH', {
        version: 1,
        status: 'IN_PROGRESS',
      })
    ).data;
    assert.equal(started.status, 'IN_PROGRESS');
    assert.equal(started.version, 2);
    await mutate(
      doctor1,
      ep + '/status',
      'PATCH',
      { version: 1, status: 'IN_PROGRESS' },
      409,
    );
    await mutate(reception, ep + '/cancel', 'POST', { version: 2 }, 409);
    const [record] =
      await db.$queryRaw`SELECT r."id",r."releasedAt",c."staffId",c."endsAt" FROM "MedicalRecord" r JOIN "PatientCareAssignment" c ON c."id"=r."id" AND c."hospitalId"=r."hospitalId" AND c."patientId"=r."patientId" WHERE r."appointmentId"=${emergency.id}::uuid AND r."doctorId"=${doctor1.doctorId}::uuid AND r."patientId"=${patient1.patientId}::uuid`;
    assert.ok(record);
    assert.equal(record.staffId, doctor1.id);
    assert.equal(record.endsAt, null);
    assert.equal(record.releasedAt, null);
    assert.equal(
      (await request(doctor1, `/patients/${patient1.patientId}`)).data.id,
      patient1.patientId,
    );
    await nextScenarioRateWindow();
    stage = 'bed admission, ward care, discharge and room charges';
    const candidatePath = `/bed-allocations/admission-candidate?bedId=${bed.id}&patientNumber=${encodeURIComponent('DEMO-' + patient1.patientId)}`;
    const admissionBody = {
      bedId: bed.id,
      patientId: patient1.patientId,
      appointmentId: emergency.id,
    };
    for (const c of [ha, doctor1, reception, patient1])
      await request(c, candidatePath, { expected: 403 });
    await request(otherNurse, candidatePath, { expected: 404 });
    await request(foreignNurse, candidatePath, { expected: 404 });
    await request(
      nurse,
      `/bed-allocations/admission-candidate?bedId=${bed.id}&patientNumber=${encodeURIComponent('DEMO-' + foreignPatient.patientId)}`,
      { expected: 404 },
    );
    const found = (await request(nurse, candidatePath)).data;
    assert.deepEqual(found, {
      hospitalId: hospitalA,
      bedId: bed.id,
      patientId: patient1.patientId,
      patientName: 'Fictional Patient',
      patientNumber: 'DEMO-' + patient1.patientId,
      appointmentId: emergency.id,
    });
    await mutate(ha, '/bed-allocations', 'POST', admissionBody, 403);
    await mutate(otherNurse, '/bed-allocations', 'POST', admissionBody, 404);
    await mutate(
      nurse,
      '/bed-allocations',
      'POST',
      { ...admissionBody, chargePerDay: '0.01' },
      400,
    );
    await mutate(
      nurse,
      '/bed-allocations',
      'POST',
      { ...admissionBody, patientId: foreignPatient.patientId },
      404,
    );
    failClinicalAudit = true;
    try {
      await mutate(nurse, '/bed-allocations', 'POST', admissionBody, 503);
    } finally {
      failClinicalAudit = false;
    }
    assert.equal(
      (await request(nurse, `/bed-allocations?bedId=${bed.id}&active=true`))
        .meta.total,
      0,
    );
    await mutate(ha, `/wards/${ward.id}`, 'PATCH', {
      addNurseId: otherNurse.id,
    });
    await csrf(nurse);
    await csrf(otherNurse);
    const competing = await Promise.all(
      [nurse, otherNurse].map((c) =>
        request(c, '/bed-allocations', {
          method: 'POST',
          body: admissionBody,
          expected: [201, 409],
        }),
      ),
    );
    assert.deepEqual(competing.map((r) => r.status).sort(), [201, 409]);
    const stay = competing.find((r) => r.status === 201).data;
    assert.equal(stay.appointmentId, emergency.id);
    assert.equal(stay.chargePerDay, '450.50');
    assert.equal(stay.canDischarge, true);
    assert.equal(stay.dischargedAt, null);
    assert.equal(stay.roomChargeTotal, null);
    await mutate(ha, `/beds/${bed2.id}`, 'PATCH', { active: true });
    await mutate(
      nurse,
      '/bed-allocations',
      'POST',
      { ...admissionBody, bedId: bed2.id },
      404,
    );
    assert.equal(
      (
        await request(
          nurse,
          `/patients?search=${encodeURIComponent(found.patientNumber)}`,
        )
      ).meta.total,
      1,
    );
    assert.equal(
      (await request(nurse, `/medical-records/${patient1.patientId}`)).data[0]
        .canAddVitals,
      true,
    );
    // Exercise the derived ward WRITE grant without leaving an observation that would change the later EMR assertions.
    failClinicalAudit = true;
    try {
      await mutate(
        nurse,
        `/medical-records/${record.id}/vitals`,
        'POST',
        { pulse: 76 },
        503,
      );
    } finally {
      failClinicalAudit = false;
    }
    const [wardObservation] =
      await db.$queryRaw`SELECT count(*)::int AS total FROM "Vitals" WHERE "medicalRecordId"=${record.id}::uuid`;
    assert.equal(wardObservation.total, 0);

    await nextScenarioRateWindow();
    stage =
      'draft invoice creation during encounter and concurrent duplicate protection';
    const draftBody = { appointmentId: emergency.id };
    const eligiblePath = `/invoices?view=eligible-visits&search=${emergency.id}`;
    const eligible = (await request(accountant, eligiblePath)).data;
    assert.equal(eligible.length, 1);
    assert.equal(eligible[0].id, emergency.id);
    assert.equal(eligible[0].hospitalId, hospitalA);
    assert.equal(eligible[0].patientId, patient1.patientId);
    assert.equal(eligible[0].consultationFee, '500.00');
    assert.equal(eligible[0].status, 'IN_PROGRESS');
    assert.ok(
      !('emergencyReasonCiphertext' in eligible[0]) &&
        !('email' in eligible[0]),
    );
    assert.equal((await request(reception, eligiblePath)).meta.total, 1);
    assert.equal((await request(foreign, eligiblePath)).meta.total, 0);
    for (const c of [ha, patient1, doctor1, nurse, platform])
      await request(c, eligiblePath, { expected: 403 });
    await request(accountant, eligiblePath + '&status=DRAFT', {
      expected: 400,
    });
    await request(accountant, eligiblePath + '&hospitalId=' + hospitalB, {
      expected: 400,
    });
    assert.equal(
      (
        await request(
          accountant,
          `/invoices?view=eligible-visits&search=${pastAppointment}`,
        )
      ).meta.total,
      0,
    );
    for (const c of [ha, doctor1, nurse, patient1, platform]) {
      const denied = await mutate(c, '/invoices', 'POST', draftBody, 403);
      assert.equal(denied.error.code, 'FORBIDDEN');
    }
    await mutate(foreign, '/invoices', 'POST', draftBody, 404);
    await mutate(
      reception,
      '/invoices',
      'POST',
      { ...draftBody, total: '0.01' },
      400,
    );
    await mutate(
      reception,
      '/invoices',
      'POST',
      { appointmentId: pastAppointment },
      404,
    );
    const deniedInvoiceCsrf = await request(reception, '/invoices', {
      method: 'POST',
      body: draftBody,
      csrf: false,
      expected: 403,
    });
    assert.equal(deniedInvoiceCsrf.error.code, 'CSRF_DENIED');
    failInvoiceAudit = true;
    try {
      await mutate(reception, '/invoices', 'POST', draftBody, 503);
    } finally {
      failInvoiceAudit = false;
    }
    assert.equal(
      (
        await db.$queryRaw`SELECT count(*)::int AS total FROM "Invoice" WHERE "hospitalId"=${hospitalA}::uuid AND "appointmentId"=${emergency.id}::uuid`
      )[0].total,
      0,
    );
    await csrf(reception);
    await csrf(accountant);
    const concurrentDrafts = await Promise.all(
      [reception, accountant].map((c) =>
        request(c, '/invoices', {
          method: 'POST',
          body: draftBody,
          expected: [201, 409],
        }),
      ),
    );
    assert.deepEqual(concurrentDrafts.map((x) => x.status).sort(), [201, 409]);
    const draft = concurrentDrafts.find((x) => x.status === 201).data,
      draftPath = `/invoices/${draft.id}`,
      roomLine = { source: 'ROOM', sourceId: stay.id, quantity: 1 };
    assert.equal(draft.patientId, patient1.patientId);
    assert.equal(draft.appointmentId, emergency.id);
    assert.equal(draft.hospitalId, hospitalA);
    assert.equal(draft.status, 'DRAFT');
    assert.equal(draft.total, '500.00');
    assert.equal(draft.outstanding, '0.00');
    assert.equal(draft.items.length, 1);
    assert.equal(draft.items[0].source, 'CONSULTATION');
    assert.equal(draft.items[0].sourceId, emergency.id);
    assert.equal(draft.items[0].unitPrice, '500.00');
    await mutate(accountant, draftPath + '/finalize', 'POST', { confirmed: true, expectedTotal: '500.00' }, 409);
    const roomSelectionPath = `/invoices?view=available-room-charges&invoiceId=${draft.id}`;
    assert.equal((await request(accountant, eligiblePath)).meta.total, 0);
    assert.equal((await request(accountant, roomSelectionPath)).meta.total, 0);
    await request(foreign, roomSelectionPath, { expected: 404 });
    for (const c of [ha, patient1, doctor1])
      await request(c, roomSelectionPath, { expected: 403 });
    assert.equal(
      (await request(accountant, `/invoices?search=${draft.id}`)).meta.total,
      1,
    );
    assert.equal(
      (
        await request(
          ha,
          `/invoices?search=${encodeURIComponent(draft.patientName)}`,
        )
      ).meta.total,
      0,
    );
    await mutate(accountant, draftPath + '/items', 'POST', roomLine, 404);
    await mutate(
      accountant,
      draftPath + '/items',
      'POST',
      { source: 'CONSULTATION', sourceId: emergency.id, quantity: 1 },
      409,
    );
    await request(patient1, draftPath, { expected: 404 });
    assert.equal((await request(patient1, '/invoices')).meta.total, 0);
    await request(foreign, draftPath, { expected: 404 });
    assert.equal((await request(foreign, '/invoices')).meta.total, 0);
    const summaryOnly = (await request(ha, draftPath)).data;
    assert.equal(summaryOnly.total, '500.00');
    assert.equal(summaryOnly.patientId, null);
    assert.equal(summaryOnly.patientName, null);
    assert.equal(summaryOnly.patientNumber, null);
    assert.equal(summaryOnly.appointmentId, null);
    assert.equal(summaryOnly.invoiceNumber, null);
    assert.ok(!('items' in summaryOnly));
    assert.equal(
      (await request(accountant, '/invoices?status=DRAFT')).data.find(
        (i) => i.id === draft.id,
      ).appointmentId,
      emergency.id,
    );
    assert.deepEqual((await request(reception, draftPath)).data, draft);
    await nextScenarioRateWindow();
    stage = 'medication administration under live ward care';
    const medPath = `/medical-records/${record.id}/medication-notes`,
      medDetailPath = `/medical-records/${patient1.patientId}?recordId=${record.id}&medicationPage=1`;
    const [medClock] =
      await db.$queryRaw`SELECT clock_timestamp()::timestamptz(3) AS now`;
    const medBody = {
      medicineName: 'Fictional medication',
      dose: 'Fictional documented amount',
      administeredAt: medClock.now.toISOString(),
      note: 'Fictional care note ' + randomUUID(),
    };
    // A token issued before login is anonymous and cannot authorize a later session's write.
    // Obtain a fresh session-bound CSRF token before every medication POST so that
    // forbidden-role and missing-record assertions actually reach the clinical guards.
    const medPost = async (c, body = medBody, expected = 201) => {
      const result = await mutate(c, medPath, 'POST', body, expected);
      if (expected === 403) assert.equal(result.error.code, 'FORBIDDEN');
      if (expected === 404) assert.equal(result.error.code, 'NOT_FOUND');
      return result;
    };
    const deniedMedCsrf = await request(nurse, medPath, {
      method: 'POST',
      body: medBody,
      csrf: false,
      expected: 403,
    });
    assert.equal(deniedMedCsrf.error.code, 'CSRF_DENIED');
    for (const c of [ha, doctor1, reception, patient1, pharmacist, platform])
      await medPost(c, medBody, 403);
    await medPost(foreignNurse, medBody, 404);
    await medPost(nurse, { ...medBody, administeredById: doctor1.id }, 400);
    await medPost(
      nurse,
      { ...medBody, administeredAt: '2000-01-01T00:00:00.000Z' },
      400,
    );
    await medPost(
      nurse,
      {
        ...medBody,
        administeredAt: new Date(
          Date.parse(medBody.administeredAt) + 3600000,
        ).toISOString(),
      },
      400,
    );
    await medPost(nurse, { ...medBody, prescriptionItemId: randomUUID() }, 404);
    await request(patient1, medDetailPath, { expected: 404 });
    await request(doctor2, medDetailPath, { expected: 404 });
    failClinicalAudit = true;
    try {
      await medPost(nurse, medBody, 503);
    } finally {
      failClinicalAudit = false;
    }
    const [medRollback] =
      await db.$queryRaw`SELECT count(*)::int AS total FROM "MedicationAdministration" WHERE "hospitalId"=${hospitalA}::uuid AND "medicalRecordId"=${record.id}::uuid`;
    assert.equal(medRollback.total, 0);
    const savedMed = (await medPost(nurse)).data;
    assert.equal(savedMed.medicalRecordId, record.id);
    assert.equal(savedMed.hospitalId, hospitalA);
    assert.equal(savedMed.administeredById, nurse.id);
    assert.equal(savedMed.administeredByName, 'Fictional NURSE');
    assert.equal(savedMed.administeredAt, medBody.administeredAt);
    assert.equal(savedMed.note, medBody.note);
    assert.ok(
      Date.parse(savedMed.createdAt) >= Date.parse(savedMed.administeredAt),
    );
    const [medStored] =
      await db.$queryRaw`SELECT "noteCiphertext" AS ciphertext,pgp_sym_decrypt("noteCiphertext",${clinicalKey}::text) AS note FROM "MedicationAdministration" WHERE "id"=${savedMed.id}::uuid`;
    assert.equal(medStored.note, medBody.note);
    assert.equal(
      Buffer.from(medStored.ciphertext).includes(Buffer.from(medBody.note)),
      false,
    );
    for (const c of [nurse, otherNurse, doctor1])
      assert.deepEqual(
        (await request(c, medDetailPath)).data.medicationNotes.data,
        [savedMed],
      );
    assert.deepEqual(
      (
        await request(
          nurse,
          medDetailPath.replace('medicationPage=1', 'medicationPage=2'),
        )
      ).data.medicationNotes.data,
      [],
    );
    const nurseCore = (await request(nurse, '/dashboard?core=true')).data.core;
    assert.equal(nurseCore.role, 'NURSE');
    assert.equal(nurseCore.hospitalId, hospitalA);
    assert.equal(nurseCore.assignedWards, 1);
    assert.equal(nurseCore.activeBeds, 2);
    assert.equal(nurseCore.occupiedBeds, 1);
    assert.equal(nurseCore.assignedPatients, 1);
    assert.deepEqual(
      nurseCore.patients.map((p) => p.id),
      [patient1.patientId],
    );
    assert.equal(nurseCore.patients[0].bed.wardId, ward.id);
    assert.deepEqual(
      nurseCore.recentCareNotes.map((n) => n.id),
      [savedMed.id],
    );
    assert.ok(!JSON.stringify(nurseCore).includes(medBody.note));
    assert.equal(
      (await request(otherNurse, '/dashboard?core=true')).data.core
        .assignedPatients,
      1,
    );
    const foreignCore = (await request(foreignNurse, '/dashboard?core=true'))
      .data.core;
    assert.equal(foreignCore.hospitalId, hospitalB);
    assert.equal(foreignCore.assignedPatients, 0);
    assert.deepEqual(foreignCore.recentCareNotes, []);
    assert.equal(
      (await request(patient1, '/dashboard?core=true')).data.core
        .releasedRecords,
      0,
    );
    const [medAudit] =
      await db.$queryRaw`SELECT count(*)::int AS total,bool_or("metadata"::text LIKE ${'%' + medBody.note + '%'}) AS leaked FROM "AuditLog" WHERE "entityId"=${record.id} AND "action"='MEDICATION_ADMINISTRATION_RECORDED'`;
    assert.deepEqual(medAudit, { total: 1, leaked: false });
    await nextScenarioRateWindow();
    stage = 'ward discharge and medication scope revocation';
    const adminStay = (
      await request(ha, `/bed-allocations?bedId=${bed.id}&active=true`)
    ).data[0];
    assert.equal(adminStay.patientId, null);
    assert.equal(adminStay.patientName, null);
    assert.equal(adminStay.patientNumber, null);
    assert.equal(adminStay.appointmentId, null);
    assert.equal(adminStay.canDischarge, false);
    assert.equal(
      (await request(doctor1, `/bed-allocations?wardId=${ward.id}&active=true`))
        .data[0].patientId,
      patient1.patientId,
    );
    assert.equal(
      (await request(doctor2, `/bed-allocations?active=true`)).meta.total,
      0,
    );
    assert.equal(
      (await request(doctor1, '/dashboard?core=true')).data.core
        .admittedPatients,
      1,
    );
    assert.equal(
      (await request(doctor2, '/dashboard?core=true')).data.core
        .admittedPatients,
      0,
    );
    assert.equal(
      (await request(foreignNurse, `/bed-allocations?bedId=${bed.id}`)).meta
        .total,
      0,
    );
    await mutate(
      doctor1,
      ep + '/status',
      'PATCH',
      { version: 2, status: 'COMPLETED' },
      409,
    );
    await mutate(ha, `/wards/${ward.id}`, 'PATCH', {
      removeNurseId: otherNurse.id,
    });
    await request(otherNurse, `/patients/${patient1.patientId}`, {
      expected: 404,
    });
    await request(otherNurse, `/medical-records/${patient1.patientId}`, {
      expected: 404,
    });
    await mutate(
      otherNurse,
      `/bed-allocations/${stay.id}/discharge`,
      'POST',
      { confirm: true },
      404,
    );
    await medPost(otherNurse, medBody, 404);
    await request(otherNurse, medDetailPath, { expected: 404 });
    const removedNurseCore = (await request(otherNurse, '/dashboard?core=true'))
      .data.core;
    assert.equal(removedNurseCore.assignedWards, 0);
    assert.equal(removedNurseCore.assignedPatients, 0);
    assert.deepEqual(removedNurseCore.recentCareNotes, []);
    await mutate(ha, `/rooms/${room.id}`, 'PATCH', { chargePerDay: '900.00' });
    const closePath = `/bed-allocations/${stay.id}/discharge`;
    await mutate(nurse, closePath, 'POST', { confirm: false }, 400);
    failClinicalAudit = true;
    try {
      await mutate(nurse, closePath, 'POST', { confirm: true }, 503);
    } finally {
      failClinicalAudit = false;
    }
    assert.equal(
      (await request(nurse, `/bed-allocations?bedId=${bed.id}&active=true`))
        .data[0].id,
      stay.id,
    );
    const closed = (
      await mutate(nurse, closePath, 'POST', { confirm: true }, 201)
    ).data;
    assert.equal(closed.id, stay.id);
    assert.equal(closed.chargePerDay, '450.50');
    assert.equal(closed.billableDays, 1);
    assert.equal(closed.roomChargeTotal, '450.50');
    assert.equal(closed.canDischarge, false);
    assert.deepEqual(
      (await mutate(nurse, closePath, 'POST', { confirm: true }, 201)).data,
      closed,
    );
    assert.equal(
      (await request(doctor1, '/dashboard?core=true')).data.core
        .admittedPatients,
      0,
    );
    await medPost(nurse, medBody, 404);
    await request(nurse, medDetailPath, { expected: 404 });
    await request(nurse, `/patients/${patient1.patientId}`, { expected: 404 });
    await request(nurse, `/medical-records/${patient1.patientId}`, {
      expected: 404,
    });
    assert.equal(
      (await request(nurse, `/beds?roomId=${room.id}`)).data.find(
        (b) => b.id === bed.id,
      ).occupiedBeds,
      0,
    );
    assert.equal(
      (
        await request(nurse, `/bed-allocations?bedId=${bed.id}&active=false`)
      ).data.find((s) => s.id === stay.id).roomChargeTotal,
      '450.50',
    );
    const dischargedCore = (await request(nurse, '/dashboard?core=true')).data
      .core;
    assert.equal(dischargedCore.occupiedBeds, 0);
    assert.equal(dischargedCore.assignedPatients, 0);
    assert.deepEqual(dischargedCore.recentCareNotes, []);
    const [stayAudit] =
      await db.$queryRaw`SELECT count(*)::int AS events FROM "AuditLog" WHERE "hospitalId"=${hospitalA}::uuid AND "entityId"=${stay.id} AND "action" IN ('BED_ADMITTED','BED_DISCHARGED')`;
    assert.equal(stayAudit.events, 2);
    await nextScenarioRateWindow();
    stage = 'draft room charge snapshot, duplicate sources and rollback';
    const available = (await request(accountant, roomSelectionPath)).data;
    assert.deepEqual(available, [
      {
        id: stay.id,
        hospitalId: hospitalA,
        invoiceId: draft.id,
        appointmentId: emergency.id,
        admittedAt: closed.admittedAt,
        dischargedAt: closed.dischargedAt,
        quantity: 1,
        unitPrice: '450.50',
        amount: '450.50',
      },
    ]);
    await mutate(
      accountant,
      draftPath + '/items',
      'POST',
      { ...roomLine, quantity: 2 },
      409,
    );
    await mutate(
      accountant,
      draftPath + '/items',
      'POST',
      { ...roomLine, unitPrice: '0.01' },
      400,
    );
    await mutate(
      accountant,
      draftPath + '/items',
      'POST',
      { ...roomLine, sourceId: randomUUID() },
      404,
    );
    await mutate(foreign, draftPath + '/items', 'POST', roomLine, 404);
    await mutate(
      accountant,
      draftPath + '/items',
      'POST',
      { ...roomLine, source: 'LAB' },
      400,
    );
    failInvoiceAudit = true;
    try {
      await mutate(accountant, draftPath + '/items', 'POST', roomLine, 503);
    } finally {
      failInvoiceAudit = false;
    }
    assert.deepEqual((await request(accountant, draftPath)).data, draft);
    await csrf(reception);
    await csrf(accountant);
    const competingRoomLines = await Promise.all(
      [reception, accountant].map((c) =>
        request(c, draftPath + '/items', {
          method: 'POST',
          body: roomLine,
          expected: [201, 409],
        }),
      ),
    );
    assert.deepEqual(
      competingRoomLines.map((x) => x.status).sort(),
      [201, 409],
    );
    const charged = competingRoomLines.find((x) => x.status === 201).data;
    assert.equal(charged.total, '950.50');
    assert.equal(charged.outstanding, '0.00');
    assert.equal(charged.items.length, 2);
    assert.deepEqual(
      charged.items.find((i) => i.source === 'ROOM'),
      {
        id: charged.items.find((i) => i.source === 'ROOM').id,
        source: 'ROOM',
        sourceId: stay.id,
        description: 'Room charge',
        quantity: 1,
        unitPrice: '450.50',
        amount: '450.50',
      },
    );
    const [billingState] =
      await db.$queryRaw`SELECT i."total"::text AS total,(SELECT sum(l."amount")::text FROM "InvoiceItem" l WHERE l."hospitalId"=i."hospitalId" AND l."invoiceId"=i."id") AS sum,(SELECT count(*)::int FROM "AuditLog" a WHERE a."hospitalId"=i."hospitalId" AND a."entityId"=i."id"::text AND a."action" IN ('INVOICE_DRAFT_CREATED','INVOICE_DRAFT_ITEM_ADDED')) AS events FROM "Invoice" i WHERE i."id"=${draft.id}::uuid`;
    assert.deepEqual(billingState, {
      total: '950.50',
      sum: '950.50',
      events: 2,
    });
    assert.equal((await request(accountant, roomSelectionPath)).meta.total, 0);
    await nextScenarioRateWindow();
    stage = 'draft room-charge removal and restoration';
    const removalPath = draftPath + '/items/' + charged.items.find(i => i.source === 'ROOM').id;
    const consultationPath = draftPath + '/items/' + charged.items.find(i => i.source === 'CONSULTATION').id;
    await mutate(foreign, removalPath, 'DELETE', {}, 404);
    await mutate(patient1, removalPath, 'DELETE', {}, 403);
    await mutate(accountant, consultationPath, 'DELETE', {}, 409);
    await mutate(accountant, removalPath, 'DELETE', { amount: '0.00' }, 400);
    await request(accountant, removalPath, { method: 'DELETE', body: {}, csrf: false, expected: 403 });
    failInvoiceAudit = true;
    try { await mutate(accountant, removalPath, 'DELETE', {}, 503); } finally { failInvoiceAudit = false; }
    assert.deepEqual((await request(accountant, draftPath)).data, charged);
    await csrf(reception);
    await csrf(accountant);
    const removals = await Promise.all([reception, accountant].map(c => request(c, removalPath, { method: 'DELETE', body: {}, expected: [200,404] })));
    assert.deepEqual(removals.map(r => r.status).sort(), [200,404]);
    const reduced = removals.find(r => r.status === 200).data;
    assert.equal(reduced.total, '500.00');
    assert.equal(reduced.items.length, 1);
    assert.equal((await request(accountant, roomSelectionPath)).meta.total, 1);
    const restored = (await mutate(accountant, draftPath + '/items', 'POST', roomLine, 201)).data;
    assert.equal(restored.total, charged.total);
    assert.equal(restored.items.length, 2);
    assert.equal(restored.items.find(i => i.source === 'ROOM').sourceId, stay.id);
    assert.equal((await request(accountant, roomSelectionPath)).meta.total, 0);
    console.log('PASS draft room-charge removal, protected consultation, concurrent deletion, restoration and atomic audit rollback');
    await mutate(ha, `/rooms/${room.id}`, 'PATCH', { chargePerDay: '450.50' });
    console.log(
      'PASS concurrent bed admission, visit linkage, live ward care and revocation, charge snapshot, completion guard, discharge idempotence and audit rollback',
    );
    await nextScenarioRateWindow();
    stage = 'EMR scope, encrypted append-only notes and calculated vitals';
    const emr = `/medical-records/${patient1.patientId}`,
      recordPath = `${emr}?recordId=${record.id}`;
    assert.deepEqual((await request(patient1, emr)).data, []);
    await request(patient2, emr, { expected: 404 });
    await request(foreignPatient, emr, { expected: 404 });
    await request(ha, emr, { expected: 403 });
    await request(doctor2, emr, { expected: 404 });
    assert.equal(clients.foreignDoctor.tenant, hospitalB);
    assert.notEqual(clients.foreignDoctor.tenant, doctor1.tenant);
    await request(clients.foreignDoctor, emr, { expected: 404 });
    await request(clients.foreignDoctor, recordPath, { expected: 404 });
    console.log('PASS mandatory PRD: doctor from another hospital cannot list or read patient EMR');
    await request(nurse, emr, { expected: 404 });
    await request(patient1, recordPath, { expected: 404 });
    const recordSummary = (await request(doctor1, emr)).data;
    assert.equal(recordSummary.length, 1);
    assert.equal(recordSummary[0].id, record.id);
    assert.equal(recordSummary[0].canAddNotes, true);
    assert.equal(recordSummary[0].canAddVitals, true);
    // Reuse the already valid CSRF tokens for this isolated HTTP suite to stay within the auth rate budget.
    const clinicalPost = (c, path, body, expected = 201) =>
      request(c, path, { method: 'POST', body, expected });
    const noteText = 'Fictional clinical note ' + randomUUID(),
      note = {
        chiefComplaint: 'Fictional encounter',
        confirmedDiagnosis: noteText,
        icd10Code: 'Z00.0',
        treatmentPlan: 'Fictional instructions only',
      };
    await request(doctor1, `/medical-records/${record.id}/notes`, {
      method: 'POST',
      body: note,
      csrf: false,
      expected: 403,
    });
    await clinicalPost(
      doctor1,
      '/medical-records',
      { appointmentId: emergency.id },
      201,
    );
    await clinicalPost(
      doctor1,
      '/medical-records',
      { appointmentId: emergency.id, initialNote: note },
      201,
    );
    await clinicalPost(
      doctor1,
      '/medical-records',
      { appointmentId: emergency.id, initialNote: note },
      409,
    );
    await clinicalPost(
      doctor1,
      `/medical-records/${record.id}/notes`,
      { ...note, authorId: nurse.id },
      400,
    );
    await clinicalPost(
      doctor2,
      `/medical-records/${record.id}/notes`,
      note,
      404,
    );
    await clinicalPost(nurse, `/medical-records/${record.id}/notes`, note, 403);
    failClinicalAudit = true;
    try {
      await clinicalPost(
        doctor1,
        `/medical-records/${record.id}/notes`,
        { note: 'Rollback marker' },
        503,
      );
    } finally {
      failClinicalAudit = false;
    }
    const [afterFailure] =
      await db.$queryRaw`SELECT count(*)::int AS total FROM "ClinicalNote" WHERE "medicalRecordId"=${record.id}::uuid`;
    assert.equal(afterFailure.total, 1);
    const appended = (
      await clinicalPost(doctor1, `/medical-records/${record.id}/notes`, {
        note: 'Fictional follow-up',
      })
    ).data;
    assert.equal(appended.authorId, doctor1.id);
    assert.equal(appended.medicalRecordId, record.id);
    const [stored] =
      await db.$queryRaw`SELECT pgp_sym_decrypt("confirmedDiagnosisCiphertext",${clinicalKey}::text) AS diagnosis,"keyVersion" FROM "ClinicalNote" WHERE "medicalRecordId"=${record.id}::uuid AND "confirmedDiagnosisCiphertext" IS NOT NULL`;
    assert.equal(stored.diagnosis, noteText);
    assert.equal(stored.keyVersion, 1);
    const observation = {
      systolic: 118,
      diastolic: 76,
      pulse: 76,
      temperatureC: 36.8,
      spo2: 99,
      heightCm: 162,
      weightKg: 60,
    };
    await clinicalPost(
      nurse,
      `/medical-records/${record.id}/vitals`,
      observation,
      404,
    );
    const nurseAssignment = randomUUID();
    await db.$executeRaw`INSERT INTO "PatientCareAssignment" ("id","hospitalId","patientId","staffId","startsAt","updatedAt") VALUES (${nurseAssignment}::uuid,${hospitalA}::uuid,${patient1.patientId}::uuid,${nurse.id}::uuid,clock_timestamp()-interval '1 minute',clock_timestamp())`;
    const nurseView = (await request(nurse, recordPath)).data;
    assert.equal(nurseView.canAddNotes, false);
    assert.equal(nurseView.canAddVitals, true);
    assert.equal(nurseView.notes.meta.total, 2);
    assert.ok(
      nurseView.notes.data.some((n) => n.confirmedDiagnosis === noteText),
    );
    assert.ok(!JSON.stringify(nurseView).includes(clinicalKey));
    const measured = (
      await clinicalPost(
        nurse,
        `/medical-records/${record.id}/vitals`,
        observation,
      )
    ).data;
    assert.equal(measured.bmi, 22.86);
    assert.equal(measured.hospitalId, hospitalA);
    assert.equal(measured.medicalRecordId, record.id);
    const observationCore = (await request(nurse, '/dashboard?core=true')).data
      .core;
    assert.equal(observationCore.assignedPatients, 1);
    assert.equal(observationCore.patients[0].bed, null);
    assert.equal(observationCore.recentVitals[0].id, measured.id);
    assert.deepEqual(observationCore.recentVitals[0].measurements, {
      ...observation,
      bmi: 22.86,
    });
    await clinicalPost(
      doctor1,
      `/medical-records/${record.id}/vitals`,
      { ...observation, bmi: 1 },
      400,
    );
    const detailEmr = (await request(doctor1, recordPath)).data;
    assert.equal(detailEmr.vitals.meta.total, 1);
    assert.equal(detailEmr.vitals.data[0].bmi, 22.86);
    assert.equal(detailEmr.notes.meta.total, 2);
    assert.ok(
      detailEmr.notes.data.some((n) => n.confirmedDiagnosis === noteText),
    );
    assert.ok(
      detailEmr.notes.data.every(
        (n) => n.medicalRecordId === record.id && n.hospitalId === hospitalA,
      ),
    );
    assert.deepEqual(
      (await request(doctor1, recordPath + '&notesPage=2')).data.notes.data,
      [],
    );
    const [clinicalAudit] =
      await db.$queryRaw`SELECT count(*)::int AS events,bool_or("metadata"::text LIKE ${'%' + noteText + '%'}) AS leaked FROM "AuditLog" WHERE "entityId"=${record.id} AND "action" IN ('CLINICAL_NOTE_ADDED','VITALS_RECORDED')`;
    assert.deepEqual(clinicalAudit, { events: 3, leaked: false });
    stage = 'private medical attachment multipart upload and download';
    const pdf = fictionalPdf(),
      uploadUrl = `/medical-records/${record.id}/attachments`,
      scanName = 'Fictional scan.pdf';
    function scanForm(bytes = pdf, name = scanName, mime = 'application/pdf') {
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: mime }), name);
      return form;
    }
    const upload = (
      c,
      path = uploadUrl,
      body = scanForm(),
      expected = 201,
      csrf = true,
    ) => request(c, path, { method: 'POST', body, expected, csrf });
    const download = (c, id, expected = 200) =>
      request(c, `/attachments/${id}`, { expected, binary: true });
    await upload(doctor1, uploadUrl, scanForm(), 403, false);
    await upload(nurse, uploadUrl, scanForm(), 403);
    await upload(patient1, uploadUrl, scanForm(), 403);
    await upload(doctor2, uploadUrl, scanForm(), 404);
    await request(doctor1, uploadUrl, {
      method: 'POST',
      body: {},
      expected: 415,
    });
    await upload(doctor1, uploadUrl, scanForm(Buffer.from('MZ')), 400);
    await upload(doctor1, uploadUrl, scanForm(pdf, 'scan.exe.pdf'), 400);
    await upload(
      doctor1,
      uploadUrl,
      scanForm(pdf, 'scan.png', 'image/png'),
      400,
    );
    await upload(
      doctor1,
      uploadUrl,
      scanForm(fictionalPdf('/JavaScript (not allowed)')),
      400,
    );
    await upload(doctor1, uploadUrl, new FormData(), 400);
    const wrong = scanForm();
    wrong.append('hospitalId', hospitalB);
    await upload(doctor1, uploadUrl, wrong, [400, 413]);
    const duplicate = scanForm();
    duplicate.append(
      'file',
      new Blob([pdf], { type: 'application/pdf' }),
      'duplicate.pdf',
    );
    await upload(doctor1, uploadUrl, duplicate, [400, 413]);
    await request(doctor1, `/medical-records/${record.id}/notes`, {
      method: 'POST',
      body: scanForm(),
      expected: 415,
    });
    failClinicalAudit = true;
    try {
      await upload(doctor1, uploadUrl, scanForm(), 503);
    } finally {
      failClinicalAudit = false;
    }
    assert.equal(
      (await request(doctor1, recordPath + '&attachmentsPage=1')).data
        .attachments.meta.total,
      0,
    );
    assert.deepEqual(readdirSync(attachmentRoot), []);
    const savedAttachment = (await upload(doctor1)).data;
    assert.equal(savedAttachment.fileName, scanName);
    assert.equal(savedAttachment.mimeType, 'application/pdf');
    assert.equal(savedAttachment.sizeBytes, pdf.length);
    assert.equal(savedAttachment.medicalRecordId, record.id);
    assert.equal(savedAttachment.hospitalId, hospitalA);
    assert.ok(!('storageKey' in savedAttachment));
    assert.ok(!('sha256' in savedAttachment));
    const attachmentId = savedAttachment.id,
      encryptedFile = join(attachmentRoot, hospitalA, `${attachmentId}.bin`);
    const storedBytes = readFileSync(encryptedFile);
    assert.equal(storedBytes.length, pdf.length + 29);
    assert.equal(storedBytes.includes(pdf), false);
    const [attachmentAudit] =
      await db.$queryRaw`SELECT count(*)::int AS total FROM "AuditLog" WHERE "entityId"=${record.id} AND "action"='MEDICAL_ATTACHMENT_ADDED'`;
    assert.equal(attachmentAudit.total, 1);
    const listed = (await request(doctor1, recordPath + '&attachmentsPage=1'))
      .data.attachments;
    assert.equal(listed.meta.total, 1);
    assert.deepEqual(listed.data, [savedAttachment]);
    assert.deepEqual(
      (await request(doctor1, recordPath + '&attachmentsPage=2')).data
        .attachments.data,
      [],
    );
    assert.deepEqual((await download(doctor1, attachmentId)).bytes, pdf);
    assert.deepEqual((await download(nurse, attachmentId)).bytes, pdf);
    await download(patient1, attachmentId, 404);
    await download(patient2, attachmentId, 404);
    await download(foreignPatient, attachmentId, 404);
    await download(doctor2, attachmentId, 404);
    await download(reception, attachmentId, 403);
    await download(anon, attachmentId, 401);
    await db.$executeRaw`UPDATE "PatientCareAssignment" SET "endsAt"=clock_timestamp()-interval '1 second',"updatedAt"=clock_timestamp() WHERE "id"=${nurseAssignment}::uuid`;
    await download(nurse, attachmentId, 404);
    await request(nurse, recordPath, { expected: 404 });
    await clinicalPost(
      nurse,
      `/medical-records/${record.id}/vitals`,
      observation,
      404,
    );
    stage = 'structured medical history and release access';
    const historyPath = `/medical-records/${record.id}/history`,
      releasePath = `/medical-records/${record.id}/release`;
    const histories = [
      {
        kind: 'ALLERGY',
        substance: 'Fictional substance',
        reaction: 'Fictional adverse reaction',
      },
      {
        kind: 'MEDICATION',
        name: 'Fictional medicine',
        details: 'Fictional previous medication',
        startedOn: '2020-01-01',
        endedOn: '2021-01-01',
      },
      {
        kind: 'VACCINATION',
        vaccine: 'Fictional vaccine',
        date: '2021-01-01',
        batchNumber: 'DEMO-1',
        nextDueDate: '2030-01-01',
      },
      { kind: 'FAMILY', condition: 'Diabetes', relative: 'Fictional relative' },
    ];
    await clinicalPost(nurse, historyPath, histories[0], 403);
    await clinicalPost(doctor2, historyPath, histories[0], 404);
    await clinicalPost(
      doctor1,
      historyPath,
      { ...histories[0], patientId: patient2.patientId },
      400,
    );
    await clinicalPost(doctor1, releasePath, { confirm: true }, 409);
    failClinicalAudit = true;
    try {
      await clinicalPost(doctor1, historyPath, histories[0], 503);
    } finally {
      failClinicalAudit = false;
    }
    assert.equal(
      (await request(doctor1, recordPath + '&historyPage=1')).data.history.meta
        .total,
      0,
    );
    for (const input of histories) {
      const saved = (await clinicalPost(doctor1, historyPath, input)).data;
      assert.equal(saved.medicalRecordId, record.id);
      assert.equal(saved.patientId, patient1.patientId);
      assert.equal(saved.kind, input.kind);
    }
    const structuredHistory = (
      await request(doctor1, recordPath + '&historyPage=1')
    ).data.history;
    assert.equal(structuredHistory.meta.total, 4);
    assert.deepEqual(
      new Set(structuredHistory.data.map((h) => h.kind)),
      new Set(histories.map((h) => h.kind)),
    );
    assert.equal(
      structuredHistory.data.find((h) => h.kind === 'ALLERGY').reaction,
      histories[0].reaction,
    );
    assert.equal(
      structuredHistory.data.find((h) => h.kind === 'MEDICATION').endedOn,
      '2021-01-01',
    );
    assert.equal(
      structuredHistory.data.find((h) => h.kind === 'VACCINATION').nextDueDate,
      '2030-01-01',
    );
    assert.equal(
      structuredHistory.data.find((h) => h.kind === 'FAMILY').condition,
      'Diabetes',
    );
    assert.deepEqual(
      (await request(doctor1, recordPath + '&historyPage=2')).data.history.data,
      [],
    );
    const [storedHistory] =
      await db.$queryRaw`SELECT pgp_sym_decrypt("reactionCiphertext",${clinicalKey}::text) AS reaction,"medicalRecordId" FROM "Allergy" WHERE "hospitalId"=${hospitalA}::uuid AND "patientId"=${patient1.patientId}::uuid`;
    assert.equal(storedHistory.reaction, histories[0].reaction);
    assert.equal(storedHistory.medicalRecordId, record.id);
    await request(patient1, recordPath + '&historyPage=1', { expected: 404 });
    console.log(
      'PASS EMR record scope, encryption, initial-note guard, append-only notes, live nurse assignment, BMI, pagination and clinical audit rollback',
    );
    stage =
      'prescription catalogue, visual signature, issuance and fulfillment scope';
    const rxMedicine = randomUUID(),
      rxSecond = randomUUID(),
      rxForeign = randomUUID(),
      rxInactive = randomUUID();
    for (const [id, tenant, name, form, active] of [
      [rxMedicine, hospitalA, 'Fictional Rx Alpha', 'TABLET', true],
      [rxSecond, hospitalA, 'Fictional Rx Beta', 'SYRUP', true],
      [rxForeign, hospitalB, 'Fictional Rx Foreign', 'TABLET', true],
      [rxInactive, hospitalA, 'Fictional Rx Inactive', 'TABLET', false],
    ])
      await db.$executeRaw`INSERT INTO "Medicine" ("id","hospitalId","name","form","category","strength","active","updatedAt") VALUES (${id}::uuid,${tenant}::uuid,${name},${form}::"MedicineForm",'Fictional catalogue','Demonstration',${active},clock_timestamp())`;
    for (const [batch, quantity, expired, quarantined] of [
      ['Valid', 7, false, false],
      ['Expired', 20, true, false],
      ['Quarantine', 40, false, true],
    ])
      await db.$executeRaw`INSERT INTO "MedicineBatch" ("id","hospitalId","medicineId","batchNumber","manufacturedOn","expiresOn","quantity","unitCost","mrp","quarantined","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalA}::uuid,${rxMedicine}::uuid,${batch},CURRENT_DATE-30,CASE WHEN ${expired}::boolean THEN CURRENT_DATE-1 ELSE CURRENT_DATE+30 END,${quantity}::int,1,2,${quarantined},clock_timestamp())`;
    await request(anon, '/medicines', { expected: 401 });
    await request(patient1, '/medicines', { expected: 403 });
    await request(doctor1, `/medicines?hospitalId=${hospitalB}`, {
      expected: 400,
    });
    const rxCatalogue = (
      await request(doctor1, '/medicines?search=Fictional%20Rx')
    ).data;
    assert.deepEqual(
      rxCatalogue.map((m) => m.id),
      [rxMedicine, rxSecond],
    );
    assert.equal(rxCatalogue[0].availableQuantity, 7);
    assert.equal(rxCatalogue[1].availableQuantity, 0);
    assert.ok(
      rxCatalogue.every(
        (m) => m.hospitalId === hospitalA && !('unitCost' in m),
      ),
    );
    assert.deepEqual(
      (
        await request(foreignPharmacist, '/medicines?search=Fictional%20Rx')
      ).data.map((m) => m.id),
      [rxForeign],
    );
    const rxBody = {
      medicalRecordId: record.id,
      items: [
        {
          medicineId: rxMedicine,
          form: 'TABLET',
          dosage: 'Fictional dosage',
          frequency: 'BD',
          durationDays: 5,
          authorizedQuantity: 10,
          instructions: 'Fictional directions only',
        },
        {
          medicineId: rxSecond,
          form: 'SYRUP',
          dosage: 'Fictional second dosage',
          frequency: 'SOS',
          durationDays: 3,
          authorizedQuantity: 1,
        },
      ],
    };
    await clinicalPost(doctor1, '/prescriptions', { ...rxBody, items: rxBody.items.map(({ authorizedQuantity, ...item }) => item) }, 400);
    await clinicalPost(doctor1, '/prescriptions', rxBody, 409);
    await clinicalPost(doctor2, '/prescriptions', rxBody, 404);
    await clinicalPost(patient1, '/prescriptions', rxBody, 403);
    await clinicalPost(pharmacist, '/prescriptions', rxBody, 403);
    const signatureUrl = `/doctors/${doctor1.doctorId}/signature`,
      signaturePng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkaGhgYGBgYmBgYGBgAAALqgEE5z0TngAAAABJRU5ErkJggg==',
        'base64',
      );
    const signatureForm = () =>
      scanForm(signaturePng, 'Fictional.png', 'image/png');
    await upload(doctor1, signatureUrl, signatureForm(), 403, false);
    await upload(doctor2, signatureUrl, signatureForm(), 404);
    await upload(pharmacist, signatureUrl, signatureForm(), 403);
    await upload(doctor1, signatureUrl, scanForm(), 400);
    failClinicalAudit = true;
    try {
      await upload(doctor1, signatureUrl, signatureForm(), 503);
    } finally {
      failClinicalAudit = false;
    }
    const [beforeSignature] =
      await db.$queryRaw`SELECT "signatureAttachmentId" FROM "Doctor" WHERE "id"=${doctor1.doctorId}::uuid`;
    assert.equal(beforeSignature.signatureAttachmentId, null);
    const rxSignature = (await upload(doctor1, signatureUrl, signatureForm()))
      .data;
    assert.equal(rxSignature.mimeType, 'image/png');
    assert.equal(rxSignature.sizeBytes, signaturePng.length);
    assert.equal(rxSignature.fileName, 'signature.png');
    assert.ok(!('storageKey' in rxSignature));
    await download(doctor1, rxSignature.id, 404);
    const rxEncrypted = readFileSync(
      join(attachmentRoot, hospitalA, `${rxSignature.id}.bin`),
    );
    assert.equal(rxEncrypted.length, signaturePng.length + 29);
    assert.equal(rxEncrypted.includes(signaturePng), false);
    await clinicalPost(
      doctor1,
      '/prescriptions',
      { ...rxBody, items: [{ ...rxBody.items[0], medicineId: rxForeign }] },
      400,
    );
    await clinicalPost(
      doctor1,
      '/prescriptions',
      { ...rxBody, items: [{ ...rxBody.items[0], form: 'SYRUP' }] },
      400,
    );
    failClinicalAudit = true;
    try {
      await clinicalPost(doctor1, '/prescriptions', rxBody, 503);
    } finally {
      failClinicalAudit = false;
    }
    assert.deepEqual(
      (await request(doctor1, `/prescriptions?medicalRecordId=${record.id}`))
        .data,
      [],
    );
    const issuanceRace = await Promise.all([
      clinicalPost(doctor1, '/prescriptions', rxBody, [201, 409]),
      clinicalPost(doctor1, '/prescriptions', rxBody, [201, 409]),
    ]);
    assert.deepEqual(
      issuanceRace.map((r) => r.status).sort((a, b) => a - b),
      [201, 409],
    );
    const issued = issuanceRace.find((r) => r.status === 201).data;
    assert.equal(issued.medicalRecordId, record.id);
    assert.equal(issued.doctorId, doctor1.doctorId);
    assert.equal(issued.patientId, patient1.patientId);
    assert.equal(issued.items.length, 2);
    assert.deepEqual(issued.items.map(i => i.authorizedQuantity), [10, 1]);
    assert.equal(issued.fulfillmentStatus, 'PENDING');
    assert.equal(issued.signedAt, issued.issuedAt);
    assert.equal(issued.pdfAvailable, true);
    await clinicalPost(doctor1, '/prescriptions', rxBody, 409);
    const [rxStored] =
      await db.$queryRaw`SELECT s."signatureAttachmentId",pgp_sym_decrypt(s."snapshotCiphertext",${clinicalKey}::text) AS snapshot,s."snapshotCiphertext" AS ciphertext,pgp_sym_decrypt(i."instructionsCiphertext",${clinicalKey}::text) AS directions FROM "Prescription" s JOIN "PrescriptionItem" i ON i."hospitalId"=s."hospitalId" AND i."prescriptionId"=s."id" WHERE s."id"=${issued.id}::uuid AND i."medicineId"=${rxMedicine}::uuid`;
    assert.equal(rxStored.signatureAttachmentId, rxSignature.id);
    assert.equal(rxStored.directions, rxBody.items[0].instructions);
    const frozen = JSON.parse(rxStored.snapshot);
    assert.equal(frozen.hospitalName, 'Fictional Booking Hospital');
    assert.equal(frozen.signatureId, rxSignature.id);
    assert.equal(frozen.signedAt, issued.signedAt);
    assert.deepEqual(frozen.items, issued.items);
    assert.equal(
      Buffer.from(rxStored.ciphertext).includes(
        Buffer.from(rxBody.items[0].instructions),
      ),
      false,
    );
    stage =
      'medication note with an explicitly assigned nurse and signed prescription item';
    const linkedCareId = randomUUID();
    await db.$executeRaw`INSERT INTO "PatientCareAssignment" ("id","hospitalId","patientId","staffId","startsAt","updatedAt") VALUES (${linkedCareId}::uuid,${hospitalA}::uuid,${patient1.patientId}::uuid,${nurse.id}::uuid,clock_timestamp()-interval '1 minute',clock_timestamp())`;
    const [signedItem] =
      await db.$queryRaw`SELECT "id" FROM "PrescriptionItem" WHERE "hospitalId"=${hospitalA}::uuid AND "prescriptionId"=${issued.id}::uuid AND "medicineId"=${rxMedicine}::uuid`;
    const linkedMedBody = {
      ...medBody,
      prescriptionItemId: signedItem.id,
      administeredAt: issued.signedAt,
      note: 'Fictional signed-item documentation',
    };
    await medPost(
      nurse,
      { ...linkedMedBody, administeredAt: medBody.administeredAt },
      404,
    );
    const linkedMed = (await medPost(nurse, linkedMedBody)).data;
    assert.equal(linkedMed.prescriptionItemId, signedItem.id);
    assert.equal(linkedMed.administeredById, nurse.id);
    assert.equal(
      (await request(nurse, medDetailPath)).data.medicationNotes.meta.total,
      2,
    );
    await db.$executeRaw`UPDATE "PatientCareAssignment" SET "endsAt"=clock_timestamp()-interval '1 second',"updatedAt"=clock_timestamp() WHERE "id"=${linkedCareId}::uuid`;
    await medPost(nurse, linkedMedBody, 404);
    await nextScenarioRateWindow();
    const rxPdfPath = `/prescriptions/${issued.id}/pdf`;
    await request(anon, rxPdfPath, { expected: 401 });
    await request(patient1, rxPdfPath, { expected: 404 });
    await request(patient2, rxPdfPath, { expected: 404 });
    await request(doctor2, rxPdfPath, { expected: 404 });
    await request(pharmacist, rxPdfPath, { expected: 403 });
    await request(doctor1, rxPdfPath + '?hospitalId=' + hospitalB, {
      expected: 400,
    });
    // Use actual Puppeteer and installed Chrome; the request must produce a real protected PDF.
    stage = 'signed PDF rendering and protected access';
    const originalPdf = await request(doctor1, rxPdfPath, {
      pdfResponse: true,
    });
    assert.ok(originalPdf.bytes.length > 100);

    const replacement = (await upload(doctor1, signatureUrl, signatureForm()))
      .data;
    assert.notEqual(replacement.id, rxSignature.id);
    const [retainedSignature] =
      await db.$queryRaw`SELECT s."signatureAttachmentId" AS issued,d."signatureAttachmentId" AS current FROM "Prescription" s JOIN "Doctor" d ON d."id"=${doctor1.doctorId}::uuid WHERE s."id"=${issued.id}::uuid`;
    assert.deepEqual(retainedSignature, {
      issued: rxSignature.id,
      current: replacement.id,
    });
    await db.$executeRaw`UPDATE "Medicine" SET "name"='Changed fictional catalogue',"strength"='Changed strength',"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalA}::uuid AND "id"=${rxMedicine}::uuid`;
    const pharmacyRx = (await request(pharmacist, '/prescriptions')).data;
    assert.equal(pharmacyRx.length, 1);
    assert.equal(pharmacyRx[0].id, issued.id);
    assert.deepEqual(pharmacyRx[0].items, issued.items);
    assert.equal(pharmacyRx[0].pdfAvailable, true);
    assert.ok(
      pharmacyRx[0].items.some(
        (i) => i.instructions === rxBody.items[0].instructions,
      ),
    );
    assert.ok(!JSON.stringify(pharmacyRx).includes('signatureAttachmentId'));
    assert.ok(!JSON.stringify(pharmacyRx).includes(noteText));
    assert.deepEqual(
      (await request(foreignPharmacist, '/prescriptions')).data,
      [],
    );
    assert.deepEqual((await request(doctor2, '/prescriptions')).data, []);
    assert.deepEqual((await request(patient1, '/prescriptions')).data, []);
    await request(nurse, '/prescriptions', { expected: 403 });
    console.log(
      'PASS inventory tenant scope and stock eligibility, signature ownership and encryption, signed multi-item prescription, audit rollback and duplicate protection',
    );
    stage =
      'overdue encounters cannot overlap even when scheduled intervals are distinct';
    const earlierSlot = randomUUID(),
      earlierAppointment = randomUUID();
    await db.$executeRaw`INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt") VALUES (${earlierSlot}::uuid,${hospitalA}::uuid,${doctor2.doctorId}::uuid,${dept}::uuid,clock_timestamp()-interval '3 days',clock_timestamp()-interval '3 days'+interval '30 minutes',clock_timestamp())`;
    await db.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status","updatedAt") SELECT ${earlierAppointment}::uuid,"hospitalId",${patient1.patientId}::uuid,"doctorId","departmentId","id","startsAt","endsAt",'CONFIRMED',clock_timestamp() FROM "AppointmentSlot" WHERE "id"=${earlierSlot}::uuid`;
    const conflictingStart = await mutate(
      doctor2,
      `/appointments/${earlierAppointment}/status`,
      'PATCH',
      { version: 0, status: 'IN_PROGRESS' },
      409,
    );
    assert.equal(conflictingStart.error.code, 'ENCOUNTER_IN_PROGRESS');
    stage =
      'completion closes encounter assignment only and preserves record/history';
    const independentAssignment = randomUUID();
    await db.$executeRaw`INSERT INTO "PatientCareAssignment" ("id","hospitalId","patientId","staffId","startsAt","updatedAt") VALUES (${independentAssignment}::uuid,${hospitalA}::uuid,${patient1.patientId}::uuid,${doctor1.id}::uuid,clock_timestamp(),clock_timestamp())`;
    const completed = (
      await mutate(doctor1, ep + '/status', 'PATCH', {
        version: 2,
        status: 'COMPLETED',
      })
    ).data;
    assert.equal(completed.status, 'COMPLETED');
    assert.equal(completed.version, 3);
    await mutate(
      doctor1,
      ep + '/status',
      'PATCH',
      { version: 2, status: 'COMPLETED' },
      409,
    );
    await mutate(reception, ep, 'DELETE', { version: 3 }, 409);
    const [preserved] =
      await db.$queryRaw`SELECT (SELECT count(*)::int FROM "MedicalRecord" WHERE "appointmentId"=${emergency.id}::uuid AND "id"=${record.id}::uuid AND "releasedAt" IS NULL) AS records,(SELECT count(*)::int FROM "PatientCareAssignment" WHERE "id"=${record.id}::uuid AND "endsAt">"startsAt") AS closed,(SELECT count(*)::int FROM "PatientCareAssignment" WHERE "id"=${independentAssignment}::uuid AND "endsAt" IS NULL) AS independent,(SELECT count(*)::int FROM "AuditLog" WHERE "entityId"=${record.id} AND "action"='MEDICAL_RECORD_CREATED') AS audits`;
    assert.deepEqual(preserved, {
      records: 1,
      closed: 1,
      independent: 1,
      audits: 1,
    });
    stage =
      'completed EMR remains immutable; released read is own-account only';
    await clinicalPost(
      doctor1,
      `/medical-records/${record.id}/notes`,
      { note: 'Cannot change completed encounter' },
      409,
    );
    await request(patient1, recordPath, { expected: 404 });
    await clinicalPost(doctor2, releasePath, { confirm: true }, 404);
    await clinicalPost(patient1, releasePath, { confirm: true }, 403);
    await clinicalPost(doctor1, releasePath, { confirm: false }, 400);
    await clinicalPost(doctor1, historyPath, histories[0], 409);
    await upload(doctor1, uploadUrl, scanForm(), 409);
    await download(patient1, attachmentId, 404);
    failClinicalAudit = true;
    try {
      await clinicalPost(doctor1, releasePath, { confirm: true }, 503);
    } finally {
      failClinicalAudit = false;
    }
    await request(patient1, recordPath, { expected: 404 });
    const release = (
      await clinicalPost(doctor1, releasePath, { confirm: true })
    ).data;
    assert.ok(release.releasedAt);
    await assertPublished(db, 'PRESCRIPTION_READY', hospitalA, issued.id, []);
    assert.equal(release.canRelease, false);
    assert.equal(
      (await clinicalPost(doctor1, releasePath, { confirm: true })).data
        .releasedAt,
      release.releasedAt,
    );
    const ownRx = (
      await request(patient1, `/prescriptions?medicalRecordId=${record.id}`)
    ).data;
    assert.equal(ownRx.length, 1);
    assert.equal(ownRx[0].id, issued.id);
    assert.deepEqual(ownRx[0].items, issued.items);
    const releasedPdf = await request(patient1, rxPdfPath, {
      pdfResponse: true,
    });
    assert.ok(releasedPdf.bytes.length > 100);
    await request(patient2, rxPdfPath, { expected: 404 });
    await request(foreignPatient, rxPdfPath, { expected: 404 });
    assert.deepEqual((await request(patient2, '/prescriptions')).data, []);
    assert.deepEqual(
      (await request(foreignPatient, '/prescriptions')).data,
      [],
    );
    await request(patient2, `/prescriptions?patientId=${patient1.patientId}`, {
      expected: 404,
    });
    await download(patient1, rxSignature.id, 404);
    await clinicalPost(doctor1, '/prescriptions', rxBody, 409);
    console.log(
      'PASS signed PDF rendering, release isolation, frozen catalogue, historical signature retention and pharmacist-only fulfillment projection',
    );
    assert.deepEqual(
      (await request(patient1, recordPath + '&attachmentsPage=1')).data
        .attachments.data,
      [savedAttachment],
    );
    assert.deepEqual((await download(patient1, attachmentId)).bytes, pdf);
    await download(patient2, attachmentId, 404);
    await download(foreignPatient, attachmentId, 404);
    const releasedMeds = (await request(patient1, medDetailPath)).data
      .medicationNotes;
    assert.deepEqual(releasedMeds.data, [linkedMed, savedMed]);
    assert.equal(releasedMeds.meta.total, 2);
    await request(patient2, medDetailPath, { expected: 404 });
    await request(foreignPatient, medDetailPath, { expected: 404 });
    await request(nurse, medDetailPath, { expected: 404 });
    await db.$executeRaw`INSERT INTO "PatientCareAssignment" ("id","hospitalId","patientId","staffId","startsAt","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalA}::uuid,${patient1.patientId}::uuid,${otherNurse.id}::uuid,clock_timestamp()-interval '1 minute',clock_timestamp())`;
    await medPost(otherNurse, medBody, 409);
    await db.$executeRaw`UPDATE "PatientCareAssignment" SET "endsAt"=clock_timestamp()-interval '1 second',"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalA}::uuid AND "patientId"=${patient1.patientId}::uuid AND "staffId"=${otherNurse.id}::uuid AND "endsAt" IS NULL`;
    console.log(
      'PASS medication administration chronology, optional signed-item linkage, encrypted notes, audit rollback, current nurse scope and released-patient history',
    );
    const patientHistory = (
      await request(patient1, recordPath + '&historyPage=1')
    ).data.history;
    assert.equal(patientHistory.meta.total, 4);
    assert.ok(
      patientHistory.data.every((h) => h.medicalRecordId === record.id),
    );
    const [releaseAudit] =
      await db.$queryRaw`SELECT count(*)::int AS total FROM "AuditLog" WHERE "entityId"=${record.id} AND "action"='MEDICAL_RECORD_RELEASED'`;
    assert.equal(releaseAudit.total, 1);
    const released = (await request(patient1, recordPath)).data;
    assert.equal(released.id, record.id);
    assert.equal(released.canAddNotes, false);
    assert.equal(released.canAddVitals, false);
    assert.equal(released.notes.meta.total, 2);
    assert.equal(released.vitals.data[0].bmi, 22.86);
    assert.ok(released.releasedAt);
    await request(patient2, recordPath, { expected: 404 });
    await request(foreignPatient, recordPath, { expected: 404 });
    await request(clients.foreignDoctor, recordPath, { expected: 404 });
    console.log('PASS mandatory PRD: another patient cannot read released EMR');
    await db.$executeRaw`UPDATE "PatientCareAssignment" SET "endsAt"=GREATEST("startsAt"+interval '1 millisecond',clock_timestamp()-interval '1 second'),"updatedAt"=clock_timestamp() WHERE "id"=${independentAssignment}::uuid`;
    const historic = (await request(doctor1, recordPath)).data;
    assert.equal(historic.id, record.id);
    assert.equal(historic.canAddNotes, false);
    assert.equal(historic.canAddVitals, false);
    await request(doctor2, recordPath, { expected: 404 });
    stage =
      'later encounter history must not leak through previously released record';
    const newVisit = (
      await mutate(
        doctor2,
        `/appointments/${earlierAppointment}/status`,
        'PATCH',
        { version: 0, status: 'IN_PROGRESS' },
      )
    ).data;
    assert.equal(newVisit.status, 'IN_PROGRESS');
    const [newRecord] =
      await db.$queryRaw`SELECT "id" FROM "MedicalRecord" WHERE "appointmentId"=${earlierAppointment}::uuid`;
    await clinicalPost(doctor2, `/medical-records/${newRecord.id}/history`, {
      kind: 'ALLERGY',
      substance: 'Later fictional substance',
      reaction: 'Later fictional reaction',
    });
    const laterAttachment = (
      await upload(doctor2, `/medical-records/${newRecord.id}/attachments`)
    ).data;
    await download(patient1, laterAttachment.id, 404);
    assert.deepEqual(
      (await request(patient1, recordPath + '&attachmentsPage=1')).data
        .attachments.data,
      [savedAttachment],
    );
    assert.deepEqual((await download(doctor1, attachmentId)).bytes, pdf);
    await download(doctor1, laterAttachment.id, 404);
    assert.deepEqual(
      (
        await request(
          doctor2,
          `${emr}?recordId=${newRecord.id}&medicationPage=1`,
        )
      ).data.medicationNotes.data,
      [],
    );
    assert.deepEqual(
      (await request(patient1, medDetailPath)).data.medicationNotes.data,
      [linkedMed, savedMed],
    );
    const newPath = `${emr}?recordId=${newRecord.id}&historyPage=1`;
    const wide = (await request(doctor2, newPath)).data.history;
    assert.equal(wide.meta.total, 5);
    assert.equal(
      (await request(patient1, recordPath + '&historyPage=1')).data.history.meta
        .total,
      4,
    );
    await request(patient1, newPath, { expected: 404 });
    assert.equal(
      (await request(doctor1, recordPath + '&historyPage=1')).data.history.meta
        .total,
      4,
    );
    await request(doctor1, newPath, { expected: 404 });
    await mutate(
      doctor2,
      `/appointments/${earlierAppointment}/status`,
      'PATCH',
      { version: 1, status: 'COMPLETED' },
    );
    console.log(
      'PASS private multipart upload, content validation, encrypted storage, binary download, audit rollback, role scope and released-encounter attachment isolation',
    );
    console.log(
      'PASS structured history, encrypted details, irreversible release, audit rollback, historical and patient release isolation',
    );
    console.log(
      'PASS completed EMR immutability, historical treating doctor and own released patient access',
    );
    const ownDetail = (await request(patient1, ep)).data;
    assert.deepEqual(
      ownDetail.history.map((h) => h.action),
      [
        'APPOINTMENT_COMPLETED',
        'APPOINTMENT_STARTED',
        'APPOINTMENT_CONFIRMED',
        'APPOINTMENT_EMERGENCY_BOOKED',
      ],
    );
    assert.ok(!JSON.stringify(ownDetail).includes(emergencyReason));
    const secondEmergency = (
      await mutate(
        reception,
        '/appointments/emergency',
        'POST',
        {
          ...emergencyBody,
          doctorId: doctor2.doctorId,
          patientId: patient2.patientId,
        },
        201,
      )
    ).data;
    await mutate(
      patient2,
      `/appointments/${secondEmergency.id}/cancel`,
      'POST',
      { version: 0 },
      409,
    );
    const cancelledEmergency = (
      await mutate(
        reception,
        `/appointments/${secondEmergency.id}/cancel`,
        'POST',
        { version: 0 },
        201,
      )
    ).data;
    assert.equal(cancelledEmergency.status, 'CANCELLED');
    console.log(
      'PASS emergency encryption, schedule bypass, overlap, role/tenant scope, encounter rollback, single record, assignment, completion and history',
    );
    stage = 'short-notice reminder deadlines and terminal cleanup';
    // Database-only fixtures in the disposable DB. A booking less than 24h away schedules only the 1h reminder;
    // a booking less than 1h away schedules none. These times do not overlap the immediate emergency or week-ahead appointments.
    for (const minutes of [120, 45]) {
      const slotId = randomUUID(),
        appointmentId = randomUUID();
      await db.$executeRaw`INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt") SELECT ${slotId}::uuid,${hospitalA}::uuid,${doctor1.doctorId}::uuid,${dept}::uuid,t.starts,t.starts+interval '15 minutes',clock_timestamp() FROM (SELECT date_trunc('milliseconds',clock_timestamp())+${minutes}::int*interval '1 minute' AS starts) t`;
      const [row] =
        await db.$queryRaw`INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status","updatedAt") SELECT ${appointmentId}::uuid,"hospitalId",${patient1.patientId}::uuid,"doctorId","departmentId","id","startsAt","endsAt",'PENDING',clock_timestamp() FROM "AppointmentSlot" WHERE "id"=${slotId}::uuid RETURNING "id","startsAt","version"`;
      assert.deepEqual(
        await reminderIntents(row.id),
        expectedIntents(row, 0, minutes === 120 ? [60] : []),
      );
      await mutate(
        patient1,
        `/appointments/${row.id}/cancel`,
        'POST',
        { version: 0 },
        201,
      );
      assert.deepEqual(await reminderIntents(row.id), []);
    }
    console.log(
      'PASS scoped historical appointment filters, exact 24h/1h reminder deadlines, no retrospective reminders, rescheduling/confirmation/cancellation, emergency exclusion and rollback',
    );
    stage = 'live scheduling dashboards, hospital-local calendar and scope';
    await request(anon, '/dashboard?core=true', { expected: 401 });
    await request(doctor1, `/dashboard?core=true&hospitalId=${hospitalB}`, {
      expected: 400,
    });
    await request(reception, '/dashboard?core=true&core=true', {
      expected: 400,
    });
    for (const c of [ha, platform, pharmacist]) {
      const shell = (await request(c, '/dashboard')).data;
      assert.ok(!('core' in shell));
    }
    assert.ok(!('core' in (await request(doctor1, '/dashboard')).data));
    for (const c of [doctor1, doctor2, reception, foreign]) {
      const { core } = (await request(c, '/dashboard?core=true')).data;
      assert.equal(core.role, c.role);
      assert.equal(core.hospitalId, c.tenant);
      assert.equal(core.timeZone, zone);
      assert.equal(core.today, localDate(zone, Date.parse(core.asOf)));
      const daily =
        await db.$queryRaw`SELECT a."id",a."status"::text AS status FROM "Appointment" a WHERE a."hospitalId"=${c.tenant}::uuid AND a."deletedAt" IS NULL AND (${c.doctorId ?? null}::uuid IS NULL OR a."doctorId"=${c.doctorId ?? null}::uuid) AND (a."startsAt" AT TIME ZONE ${zone}::text)::date=${core.today}::date ORDER BY a."startsAt",a."id"`;
      for (const status of [
        'PENDING',
        'CONFIRMED',
        'IN_PROGRESS',
        'COMPLETED',
        'CANCELLED',
        'NO_SHOW',
      ])
        assert.equal(
          core.statusCounts[status],
          daily.filter((a) => a.status === status).length,
        );
      assert.deepEqual(
        core.appointments.map((a) => a.id),
        daily.slice(0, 12).map((a) => a.id),
      );
      assert.ok(
        core.appointments.every(
          (a) =>
            a.hospitalId === c.tenant &&
            (!c.doctorId || a.doctorId === c.doctorId) &&
            !('emergencyReasonCiphertext' in a),
        ),
      );
      if (c.role === 'DOCTOR') {
        assert.equal(core.admittedPatients, 0);
        assert.deepEqual(
          core.recentPrescriptions.map((r) => r.id),
          c === doctor1 ? [issued.id] : [],
        );
        const dates =
          await db.$queryRaw`SELECT to_char(a."startsAt" AT TIME ZONE ${zone}::text,'YYYY-MM-DD') AS date,count(*)::int AS count FROM "Appointment" a WHERE a."hospitalId"=${c.tenant}::uuid AND a."doctorId"=${c.doctorId}::uuid AND a."deletedAt" IS NULL AND a."status" IN ('PENDING','CONFIRMED') AND a."startsAt">${core.asOf}::timestamptz AND date_trunc('month',a."startsAt" AT TIME ZONE ${zone}::text)=date_trunc('month',${core.today}::date::timestamp) GROUP BY 1 ORDER BY 1`;
        assert.deepEqual(core.upcomingDates, dates);
        assert.ok(
          !('recentRegistrations' in core) && !('draftInvoices' in core),
        );
      } else {
        const registrations =
          await db.$queryRaw`SELECT p."id" FROM "Patient" p WHERE p."hospitalId"=${c.tenant}::uuid AND p."deletedAt" IS NULL AND (p."createdAt" AT TIME ZONE ${zone}::text)::date=${core.today}::date AND p."createdAt"<=${core.asOf}::timestamptz ORDER BY p."createdAt" DESC,p."id"`;
        const [invoiceCount] =
          await db.$queryRaw`SELECT count(*)::int AS total FROM "Invoice" WHERE "hospitalId"=${c.tenant}::uuid AND "status"='DRAFT'`;
        assert.equal(core.draftInvoices, invoiceCount.total);
        assert.equal(core.registrationsToday, registrations.length);
        assert.deepEqual(
          core.recentRegistrations.map((p) => p.id),
          registrations.slice(0, 6).map((p) => p.id),
        );
        assert.ok(
          core.recentRegistrations.every(
            (p) => p.hospitalId === c.tenant && !('phone' in p),
          ),
        );
        assert.ok(!('recentPrescriptions' in core));
      }
    }
    console.log(
      'PASS live doctor and receptionist dashboards, exact local-day counts, ordered timelines, upcoming month, admission changes, signed summaries and tenant isolation',
    );
    stage = 'live patient dashboard scope and released record isolation';
    for (const c of [patient1, patient2, foreignPatient]) {
      const { core } = (await request(c, '/dashboard?core=true')).data;
      assert.equal(core.role, 'PATIENT');
      assert.equal(core.hospitalId, c.tenant);
      assert.equal(core.patientId, c.patientId);
      assert.equal(core.today, localDate(zone, Date.parse(core.asOf)));
      const upcoming =
        await db.$queryRaw`SELECT "id" FROM "Appointment" WHERE "hospitalId"=${c.tenant}::uuid AND "patientId"=${c.patientId}::uuid AND "deletedAt" IS NULL AND "startsAt">${core.asOf}::timestamptz AND "status" IN ('PENDING','CONFIRMED') ORDER BY "startsAt","id"`;
      assert.equal(core.upcomingAppointments, upcoming.length);
      assert.deepEqual(
        core.appointments.map((a) => a.id),
        upcoming.slice(0, 12).map((a) => a.id),
      );
      assert.ok(
        core.appointments.every(
          (a) => a.patientId === c.patientId && a.hospitalId === c.tenant,
        ),
      );
      assert.equal(core.releasedRecords, c === patient1 ? 1 : 0);
      assert.deepEqual(
        core.recentRecords.map((r) => r.id),
        c === patient1 ? [record.id] : [],
      );
      assert.equal(core.releasedPrescriptions, c === patient1 ? 1 : 0);
      assert.deepEqual(
        core.recentPrescriptions.map((r) => r.id),
        c === patient1 ? [issued.id] : [],
      );
      assert.ok(
        !JSON.stringify(core).includes(noteText) &&
          !JSON.stringify(core).includes(medBody.note),
      );
      assert.ok(!('patients' in core) && !('recentVitals' in core));
      if (c === patient1) {
        assert.equal(core.recentPrescriptions[0].pdfAvailable, true);
        assert.equal(
          core.recentPrescriptions[0].releasedAt,
          release.releasedAt,
        );
      }
    }
    assert.ok(!('core' in (await request(patient1, '/dashboard')).data));
    console.log(
      'PASS live nursing and patient dashboards, current assignment and discharge revocation, exact occupancy, recent vitals, own upcoming appointments and release isolation',
    );
    await nextScenarioRateWindow();
    stage = 'draft completed-visit billing and patient issued-only read scope';
    const laterDraft = (
      await mutate(
        accountant,
        '/invoices',
        'POST',
        { appointmentId: earlierAppointment },
        201,
      )
    ).data;
    assert.equal(laterDraft.status, 'DRAFT');
    assert.equal(laterDraft.total, '500.00');
    assert.equal(laterDraft.items.length, 1);
    await mutate(
      accountant,
      '/invoices',
      'POST',
      { appointmentId: earlierAppointment },
      409,
    );
    assert.equal((await request(patient1, '/invoices')).meta.total, 0);
    await nextScenarioRateWindow();
    stage = 'signed prescription verification and FIFO dispensing';
    await mutate(accountant, draftPath + '/finalize', 'POST', { confirmed: true, expectedTotal: '950.50' }, 409);
    async function runDispensingRace(first, second, path, body) {
      await Promise.all([csrf(first), csrf(second)]);
      let release;
      const ready = new Promise(resolve => { release = resolve; });
      const active = { pids: new Set(), arrivals: 0, ready, release };
      dispensingRace = active;
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; release(); }, 10000);
      try {
        // Wait for both requests to settle before cleanup, even on failure.
        const results = await Promise.allSettled([first, second].map(c => request(c, path, { method: 'POST', body, expected: [201, 409] })));
        for (const result of results) if (result.status === 'rejected') throw result.reason;
        assert.equal(timedOut, false);
        assert.equal(active.arrivals, 2);
        assert.equal(active.pids.size, 2);
        return results.map(result => result.value);
      } finally {
        release();
        clearTimeout(timer);
        dispensingRace = null;
      }
    }
    await require('./dispensing-http-scenario.cjs').dispensingScenario({
      db, clients, request, mutate, zone, issued, rxMedicine, rxSecond,
      invoiceId: draft.id, runDispensingRace,
      setAuditFailure: value => { failInventoryAudit = value; },
      setInvoiceAuditFailure: value => { failInvoiceAudit = value; },
      setNotificationFailure: value => { failNotificationDelivery = value; },
    });
    await nextScenarioRateWindow();
    const prescriptionNotice = (await assertPublished(db, 'PRESCRIPTION_READY', hospitalA, issued.id, [patient1])).get(patient1.id);
    await assertInbox(request, patient1, 'PRESCRIPTION_READY', issued.id, prescriptionNotice);
    for (const c of [patient2, foreignPatient, doctor1, pharmacist]) await assertInbox(request, c, 'PRESCRIPTION_READY', issued.id);
    const linkedPrescription = await assertLinkedRecord(request, patient1, prescriptionNotice, 'PRESCRIPTION_READY', 'Prescription', issued.id);
    assert.ok(linkedPrescription.signedAt >= linkedPrescription.issuedAt);
    await request(patient2, `/notifications/${prescriptionNotice}/record`, {expected:404});
    await nextScenarioRateWindow();
    stage = 'invoice finalization after pharmacy and room charges';
    const finalizePath = draftPath + '/finalize', finalizeBody = { confirmed: true, expectedTotal: '979.00' };
    const beforeIssue = (await request(accountant, draftPath)).data;
    for (const c of [ha, doctor1, nurse, patient1, platform]) await mutate(c, finalizePath, 'POST', finalizeBody, 403);
    await mutate(foreign, finalizePath, 'POST', finalizeBody, 404);
    await mutate(accountant, finalizePath, 'POST', { ...finalizeBody, expectedTotal: '978.00' }, 409);
    await mutate(accountant, finalizePath, 'POST', { ...finalizeBody, total: '0.00' }, 400);
    await request(accountant, finalizePath, { method: 'POST', body: finalizeBody, csrf: false, expected: 403 });
    failInvoiceAudit = true;
    try { await mutate(accountant, finalizePath, 'POST', finalizeBody, 503); } finally { failInvoiceAudit = false; }
    assert.deepEqual((await request(accountant, draftPath)).data, beforeIssue);
    await request(patient1, draftPath, { expected: 404 });
    await assertPublished(db, 'INVOICE_GENERATED', hospitalA, draft.id, []);
    // Fail after the notification row is inserted: invoice and audit must roll back too.
    failNotificationDelivery = true;
    try { await mutate(accountant, finalizePath, 'POST', finalizeBody, 503); } finally { failNotificationDelivery = false; }
    assert.deepEqual((await request(accountant, draftPath)).data, beforeIssue);
    await assertPublished(db, 'INVOICE_GENERATED', hospitalA, draft.id, []);
    await csrf(reception);
    await csrf(accountant);
    const issuance = await Promise.all([reception, accountant].map(c => request(c, finalizePath, { method: 'POST', body: finalizeBody, expected: [201, 409] })));
    assert.deepEqual(issuance.map(r => r.status).sort(), [201, 409]);
    const issuedInvoice = issuance.find(r => r.status === 201).data;
    assert.deepEqual(issuedInvoice, { ...beforeIssue, status: 'ISSUED', outstanding: '979.00' });
    const [finalState] = await db.$queryRaw`SELECT i."issuedAt",(SELECT count(*)::int FROM "AuditLog" a WHERE a."hospitalId"=i."hospitalId" AND a."entityId"=i."id"::text AND a."action"='INVOICE_FINALIZED') AS audits,(SELECT count(*)::int FROM "Payment" p WHERE p."hospitalId"=i."hospitalId" AND p."invoiceId"=i."id") AS payments FROM "Invoice" i WHERE i."hospitalId"=${hospitalA}::uuid AND i."id"=${draft.id}::uuid`;
    assert.ok(finalState.issuedAt instanceof Date);
    assert.equal(finalState.audits, 1);
    assert.equal(finalState.payments, 0);
    await mutate(accountant, finalizePath, 'POST', finalizeBody, 409);
    console.log('PASS invoice finalization, pending source and stale total guards, CSRF, tenant scope, concurrent issuance and atomic audit rollback');
    const ownInvoice = (await request(patient1, draftPath)).data;
    assert.equal(ownInvoice.status, 'ISSUED');
    assert.equal(ownInvoice.total, '979.00');
    assert.equal(ownInvoice.outstanding, '979.00');
    assert.equal(ownInvoice.items.length, 5);
    assert.deepEqual(
      (await request(patient1, '/invoices')).data.map((i) => i.id),
      [draft.id],
    );
    await request(patient2, draftPath, { expected: 404 });
    await request(foreignPatient, draftPath, { expected: 404 });
    await mutate(accountant, draftPath + '/items', 'POST', roomLine, 409);
    await request(accountant, roomSelectionPath, { expected: 409 });
    console.log(
      'PASS billing selection views, literal search, draft-only charge options, masked administrative search and live draft count',
    );
    console.log(
      'PASS initial draft invoice APIs, concurrent duplicate protection, exact consultation and saved room charges, role scope, issued-only patient reads and audit rollback',
    );
    await nextScenarioRateWindow();
    stage = 'invoice notification publishing and idempotency';
    const noticeIds = await assertPublished(db, 'INVOICE_GENERATED', hospitalA, draft.id, [patient1]);
    const invoiceNoticeId = noticeIds.get(patient1.id);
    await assertPublished(db, 'INVOICE_GENERATED', hospitalA, laterDraft.id, []);
    await assertInbox(request, patient1, 'INVOICE_GENERATED', draft.id, invoiceNoticeId);
    for (const c of [patient2, foreignPatient, accountant, doctor1]) await assertInbox(request, c, 'INVOICE_GENERATED', draft.id);
    const marked = (await mutate(patient1, '/notifications/' + invoiceNoticeId, 'PATCH', { read: true })).data;
    assert.ok(marked.readAt);
    // Replay the internal publisher against the committed invoice. It must not
    // create another notification, reset read state or recreate deliveries.
    await db.$transaction(tx => publishNotification(tx, 'INVOICE_GENERATED', hospitalA, draft.id));
    assert.equal((await assertPublished(db, 'INVOICE_GENERATED', hospitalA, draft.id, [patient1])).get(patient1.id), invoiceNoticeId);
    assert.equal((await assertInbox(request, patient1, 'INVOICE_GENERATED', draft.id, invoiceNoticeId)).readAt, marked.readAt);
    console.log('PASS invoice event publication, recipient isolation, delivery failure rollback and duplicate-safe read state');
    const linkedInvoice = await assertLinkedRecord(request, patient1, invoiceNoticeId, 'INVOICE_GENERATED', 'Invoice', draft.id);
    assert.equal(linkedInvoice.status,'ISSUED');
    assert.equal(linkedInvoice.total,issuedInvoice.total);
    await request(patient2, `/notifications/${invoiceNoticeId}/record`, {expected:404});
    await nextScenarioRateWindow();
    stage = 'insurance claim lifecycle';
    const claimId = await require('./insurance-http-scenario.cjs').insuranceScenario({db,clients,request,mutate,csrf,invoice:issuedInvoice,draft:laterDraft,clinicalKey,attachmentRoot,setAuditFailure:value=>{failInvoiceAudit=value;}});
    await nextScenarioRateWindow();
    stage = 'cash payments and scoped payment history';
    const receiptIds = await require('./invoice-payments-http-scenario.cjs').cashPaymentsScenario({ db, clients, request, mutate, csrf, invoice: issuedInvoice, draft: laterDraft, setAuditFailure: value => { failInvoiceAudit = value; }, setNotificationFailure: value => { failNotificationDelivery = value; } });
    await nextScenarioRateWindow();
    stage = 'confirmed payment reconciliation directory';
    await require('./insurance-http-scenario.cjs').reconciliationScenario({db,clients,request,mutate,csrf,invoice:issuedInvoice,claimId,...receiptIds,setAuditFailure:value=>{failInvoiceAudit=value;}});
    await nextScenarioRateWindow();
    stage = 'printable billing documents';
    await require('./billing-documents-http-scenario.cjs').billingDocumentsScenario({ clients, request, invoice: issuedInvoice, draft: laterDraft, ...receiptIds });
    await nextScenarioRateWindow();
    stage = 'pharmacy catalogue, stock ledger and quarantine';
    await require('./inventory-http-scenario.cjs').inventoryScenario({ db, clients, request, mutate, zone, setAuditFailure: (value) => { failInventoryAudit = value; } });
    await nextScenarioRateWindow();
    stage = 'stock notification publishing';
    await require('./stock-alerts-http-scenario.cjs').stockAlertScenario({ db, clients, request, mutate, zone, setNotificationFailure: value => { failNotificationDelivery = value; } });
    await nextScenarioRateWindow();
    stage = 'laboratory catalogue and reference ranges';
    await require('./lab-catalogue-http-scenario.cjs').labCatalogueScenario({ db, clients, request, mutate, setAuditFailure: value => { failLabAudit = value; } });
    await nextScenarioRateWindow();
    stage = 'laboratory orders and sample collection';
    await require('./lab-orders-http-scenario.cjs').labOrdersScenario({
      db, clients, departmentId: dept, request, mutate, clinicalKey,
      nextScenarioRateWindow: async (nextStage = 'senior laboratory review and automatic billing') => {
        stage = nextStage;
        await nextScenarioRateWindow();
      },
      setAuditFailure: value => { failLabAudit = value; },
      setInvoiceAuditFailure: value => { failInvoiceAudit = value; },
      setNotificationFailure: value => { failNotificationDelivery = value; },
    });
    await nextScenarioRateWindow();
    stage = 'scheduled notification processing';
    await require('./scheduled-alerts-db-scenario.cjs').scheduledAlertsScenario({
      db, database, clients, departmentId: dept, request, zone,
      setNotificationFailure: value => { failNotificationDelivery = value; },
      setStage: value => { stage = value; },
    });
    await nextScenarioRateWindow();
    stage = 'test gateway checkout reservation';
    await require('./gateway-checkout-db-scenario.cjs').gatewayCheckoutScenario({
      db, database, runtime, clients, request, mutate, draft: laterDraft, paidInvoice: issuedInvoice,
      dummyHash: encoded, offlineBase: base,
      setAuditFailure: value => { failInvoiceAudit = value; },
      setNotificationFailure: value => { failNotificationDelivery = value; },
      setStage: value => { stage = value; },
    });
    await nextScenarioRateWindow();
    stage = 'live operational dashboards';
    await require('./operational-dashboard-http-scenario.cjs').operationalDashboardScenario({ db, clients, request });
    await nextScenarioRateWindow();
    stage = 'live analytics reports';
    await require('./analytics-http-scenario.cjs').analyticsScenario({ db, clients, request, dept, foreignDept });
    await nextScenarioRateWindow();
    stage = 'global search';
    await require('./global-search-http-scenario.cjs').globalSearchScenario({ clients, request });
    await nextScenarioRateWindow();
    stage = 'complete doctor and patient dashboard summaries';
    await require('./complete-dashboard-http-scenario.cjs').completeDashboardScenario({ clients, request });
    await nextScenarioRateWindow();
    stage = 'secure realtime inbox';
    await require('./realtime-db-scenario.cjs').realtimeScenario({
      db, runtime, clients, request, mutate, connectionString: appUrl.toString(),
      setStage: value => { stage = value; },
    });
  } catch (error) {
    console.error(
      `Appointment HTTP integration failed at ${stage}. No secrets logged.`,
    );
    process.exitCode = 1;
  } finally {
    // Always attempt each cleanup independently, even after an earlier cleanup error.
    for (const [label, action] of [
      [
        'HTTP',
        async () => {
          if (server) await server.close();
        },
      ],
      [
        'Redis',
        async () => {
          if (redis) {
            try {
              if (cleanup.size) await redis.del([...cleanup]);
            } finally {
              if (redis.isOpen) redis.destroy();
            }
          }
        },
      ],
      [
        'attachment fixtures',
        async () => {
          if (priorStorage === undefined)
            delete process.env.MEDCORE_ATTACHMENT_DIR;
          else process.env.MEDCORE_ATTACHMENT_DIR = priorStorage;
          rmSync(attachmentRoot, { recursive: true, force: true });
        },
      ],
      [
        'runtime connection',
        async () => {
          if (db) await db.$disconnect();
        },
      ],
      [
        'setup connection',
        async () => {
          if (setup) await setup.end();
        },
      ],
      [
        'disposable database',
        async () => {
          if (created) {
            assert.match(name, /^medcore_test_booking_[0-9a-f]{24}$/);
            await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
            console.log('Disposable booking-test database removed.');
          }
        },
      ],
      [
        'maintenance connection',
        async () => {
          await admin.end();
        },
      ],
    ]) {
      try {
        await action();
      } catch {
        console.error(`Appointment check cleanup failed: ${label}.`);
        process.exitCode = 1;
      }
    }
  }
  if (!process.exitCode)
    console.log('All appointment HTTP and concurrent booking checks passed.');
}
main().catch(() => {
  console.error('Appointment HTTP integration failed. No secrets logged.');
  process.exitCode = 1;
});
