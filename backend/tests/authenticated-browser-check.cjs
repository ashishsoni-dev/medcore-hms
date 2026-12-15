// Live Playwright journeys against a new disposable local database only.
// No existing application tables are modified; test credentials are ephemeral.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { readFileSync, existsSync, mkdtempSync, rmSync } = require('node:fs');
const { resolve, join, dirname } = require('node:path');
const { tmpdir } = require('node:os');
const { createRequire } = require('node:module');
const { createServer } = require('node:net');
const { spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { Client } = require('pg');
const { localConfig } = require('../prisma/local-db.cjs');
const { createDatabaseClient } = require('../dist/database/client.js');
const { loadAuthConfig } = require('../dist/auth/auth-env.js');
const { connectAuthRedis, rateKey } = require('../dist/auth/auth-redis.js');
const { sessionKey, sessionEpochKey } = require('../dist/auth/session-store.js');
const { AuthRuntime } = require('../dist/auth/auth-runtime.js');
const { createAuthApplication } = require('../dist/auth/http-application.js');
const { startNotificationRealtime } = require('../dist/notifications/realtime-server.js');
const { hashPassword } = require('../dist/auth/password.js');
const { localDate, addDays } = require('../dist/availability/slot-policy.js');
const { ROLES } = require('../dist/auth/role-grants.js');
const frontend = 'http://127.0.0.1:3000';
const api = 'http://127.0.0.1:3001';
// Separate complete runs keep the real per-IP auth rate budget intact.
const groups = Object.freeze({
  care: ['PATIENT', 'DOCTOR', 'NURSE', 'RECEPTIONIST'],
  operations: ['SUPER_ADMIN', 'HOSPITAL_ADMIN', 'LAB_TECHNICIAN', 'PHARMACIST', 'ACCOUNTANT'],
  booking: ['PATIENT', 'DOCTOR'],
  encounter: ['RECEPTIONIST', 'DOCTOR', 'PATIENT'],
  release: ['RECEPTIONIST', 'DOCTOR', 'PATIENT', 'PATIENT'],
  laboratory: ['DOCTOR', 'LAB_TECHNICIAN', 'PATIENT', 'LAB_TECHNICIAN'],
  payment: ['PATIENT', 'ACCOUNTANT', 'DOCTOR', 'PATIENT'],
  pharmacy: ['DOCTOR', 'PHARMACIST', 'PATIENT'],
  ward: ['DOCTOR', 'NURSE', 'ACCOUNTANT', 'PATIENT'],
});
const migrations = [
  '20261210000100_initial', '20261210000200_native_integrity',
  '20261212000300_appointment_reminders', '20261212000400_emr_history_source',
  '20261212000500_prescription_snapshot', '20261212000600_ward_assignments',
  '20261212000700_admission_visit', '20261212000800_medication_administration',
  '20261213000900_notification_realtime',
];

async function assertPortFree() {
  const probe = createServer();
  await new Promise((ok, fail) => {
    probe.once('error', fail);
    probe.listen(3001, '127.0.0.1', ok);
  });
  await new Promise((ok, fail) => probe.close(error => error ? fail(error) : ok()));
}

async function main() {
  let stage = 'preflight (stop normal backend; keep compiled frontend running)';
  let admin, setup, db, redis, server, realtime, child, attachmentRoot;
  let created = false, interrupted = false;
  const name = 'medcore_test_browser_' + randomBytes(12).toString('hex');
  const previousStorage = process.env.MEDCORE_ATTACHMENT_DIR;
  const cleanup = new Set();
  const accounts = [], hospitals = [];
  const group = process.argv[2] || 'care';
  const release = group === 'release';
  const encounter = group === 'encounter' || release;
  const laboratory = group === 'laboratory';
  const payment = group === 'payment';
  const pharmacy = group === 'pharmacy';
  const ward = group === 'ward';
  const stayFixture = ward ? { appointmentId: randomUUID(), wardId: randomUUID(), roomId: randomUUID(), bedId: randomUUID(), wardName: 'Fictional Browser Ward', roomName: 'Fictional Browser Room', bedName: 'Fictional Browser Bed', rate: '450.50', total: '950.50' } : null;
  const rx = pharmacy ? {
    appointmentId: randomUUID(), medicineId: randomUUID(), name: 'Fictional Browser Medicine',
    dosage: 'Fictional dosage', frequency: 'BD', durationDays: 3, authorizedQuantity: 6, instructions: 'Fictional directions only',
    batches: [
      { id: randomUUID(), name: 'Expired', quantity: 20, expired: true, quarantined: false, price: '1.00', age: 25 },
      { id: randomUUID(), name: 'Quarantined', quantity: 40, expired: false, quarantined: true, price: '1.00', age: 20 },
      { id: randomUUID(), name: 'First eligible', quantity: 4, expired: false, quarantined: false, price: '2.00', age: 10 },
      { id: randomUUID(), name: 'Second eligible', quantity: 6, expired: false, quarantined: false, price: '3.00', age: 5 },
    ],
  } : null;
  const bill = payment ? { appointmentId: randomUUID(), recordId: randomUUID(), invoiceId: randomUUID(), lineId: randomUUID(), number: 'INV-BROWSER-' + randomUUID(), total: '500.00', description: 'Fictional browser consultation' } : null;
  const sameTenant = group === 'booking' || encounter || laboratory || payment || pharmacy || ward;
  const lab = laboratory ? { appointmentId: randomUUID(), testId: randomUUID(), rangeId: randomUUID(), name: 'Fictional Browser Lab Test', unit: 'fictional unit', value: '2.5000', charge: '120.50' } : null;
  const clinicalKey = randomBytes(32).toString('hex');
  const encounterReason = 'Fictional emergency workflow test';
  const encounterNote = 'Fictional browser encounter note.';
  const bookingDay = group === 'booking' ? addDays(localDate('Asia/Kolkata', Date.now()), 7) : null;
  const interrupt = () => { interrupted = true; child?.kill(); };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    assert.equal(process.env.NODE_ENV, 'development');
    assert.ok(Object.hasOwn(groups, group) && process.argv.length <= 3);
    assert.deepEqual([...groups.care, ...groups.operations].sort(), [...ROLES].sort());
    const roles = groups[group];
    await assertPortFree();
    const login = await fetch(`${frontend}/login`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    assert.equal(login.status, 200);
    await login.body?.cancel();
    const frontendDir = resolve(__dirname, '../../frontend');
    const frontendRequire = createRequire(join(frontendDir, 'package.json'));
    const playwright = join(dirname(frontendRequire.resolve('@playwright/test')), 'cli.js');
    assert.ok(existsSync(playwright));
    const { owner, app } = localConfig();
    const config = { ...loadAuthConfig('development'), jwtSecret: randomBytes(32), csrfSecret: randomBytes(32), challengeSecret: randomBytes(32) };
    assert.equal(config.allowedOrigin, frontend);
    assert.match(name, /^medcore_test_browser_[0-9a-f]{24}$/);
    attachmentRoot = mkdtempSync(join(tmpdir(), 'medcore-browser-'));
    process.env.MEDCORE_ATTACHMENT_DIR = attachmentRoot;
    stage = 'disposable database setup';
    admin = new Client({ connectionString: owner.toString(), connectionTimeoutMillis: 5000 });
    await admin.connect();
    assert.deepEqual((await admin.query('SELECT current_database() AS db,current_user AS username')).rows[0], { db: 'medcore', username: 'medcore' });
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    created = true;
    console.log(`Disposable browser-test database created: ${name}`);
    owner.pathname = '/' + name;
    app.pathname = '/' + name;
    setup = new Client({ connectionString: owner.toString(), connectionTimeoutMillis: 5000 });
    await setup.connect();
    assert.equal((await setup.query('SELECT current_database() AS db')).rows[0].db, name);
    for (const migration of migrations) await setup.query(readFileSync(resolve(__dirname, '../prisma/migrations', migration, 'migration.sql'), 'utf8'));
    for (const role of ROLES) await setup.query('INSERT INTO "Role" ("code","name") VALUES ($1::"RoleCode",$2::text)', [role, role]);
    // Same restricted application privileges as the existing booking integration.
    await setup.query(`GRANT CONNECT ON DATABASE "${name}" TO medcore_app;
      GRANT USAGE ON SCHEMA public TO medcore_app;
      GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO medcore_app;
      REVOKE INSERT,UPDATE,DELETE ON TABLE "Role" FROM medcore_app;
      REVOKE UPDATE,DELETE ON TABLE "ClinicalNote","Vitals","MedicationAdministration","MedicalRecordAttachment","LabResult","LabApproval","AuditLog","StockMovement","Allergy","MedicationHistory","Vaccination","FamilyHistory","PrescriptionItem" FROM medcore_app;
      REVOKE DELETE ON TABLE "MedicalRecord","Prescription","BedAllocation" FROM medcore_app;`);
    await setup.end(); setup = undefined;
    db = createDatabaseClient(app.toString());
    await db.$connect();
    assert.deepEqual((await db.$queryRaw`SELECT current_database() AS db,current_user AS username`)[0], { db: name, username: 'medcore_app' });
    stage = 'fictional role fixtures';
    const password = 'Fictional9!' + randomBytes(18).toString('hex');
    const encoded = await hashPassword(password);
    const suffix = randomBytes(8).toString('hex');
    await db.$transaction(async tx => {
      for (const label of ['Alpha', 'Beta']) {
        const id = randomUUID(), name = `Fictional Browser ${label} ${suffix}`;
        hospitals.push({ id, name });
        await tx.$executeRaw`INSERT INTO "Hospital" ("id","name","status","timeZone","verifiedAt","updatedAt") VALUES (${id}::uuid,${name},'VERIFIED','Asia/Kolkata',clock_timestamp(),clock_timestamp())`;
      }
      for (const [index, role] of roles.entries()) {
        const id = randomUUID();
        const foreignPatient = (release || payment) && index === 3;
        const hospital = role === 'SUPER_ADMIN' ? null : hospitals[foreignPatient ? 1 : sameTenant ? 0 : index % hospitals.length];
        const hospitalId = hospital?.id ?? null, hospitalName = hospital?.name ?? 'Platform workspace';
        const senior = laboratory && index === 3;
        const userName = senior ? 'Fictional Browser Senior Lab Technician' : foreignPatient ? 'Fictional Browser Foreign Patient' : 'Fictional Browser ' + role.toLowerCase().split('_').map(word => word[0].toUpperCase() + word.slice(1)).join(' ');
        const email = `${randomUUID()}@example.invalid`;
        const account = { role, id, email, name: userName, hospitalId, hospitalName };
        accounts.push(account);
        await tx.$executeRaw`INSERT INTO "User" ("id","name","email","roleCode","active","emailVerifiedAt","passwordHash","updatedAt") VALUES (${id}::uuid,${userName},${email},${role}::"RoleCode",true,clock_timestamp(),${encoded},clock_timestamp())`;
        if (hospital) await tx.$executeRaw`INSERT INTO "HospitalMembership" ("userId","hospitalId","labApprovalAllowed","updatedAt") VALUES (${id}::uuid,${hospitalId}::uuid,${senior},clock_timestamp())`;
        if (role === 'PATIENT') {
          account.patientId = randomUUID();
          await tx.$executeRaw`INSERT INTO "Patient" ("id","hospitalId","patientNumber","name","dateOfBirth","sex","updatedAt") VALUES (${account.patientId}::uuid,${hospitalId}::uuid,${'DEMO-' + account.patientId},${userName},'2000-01-01'::date,'unknown',clock_timestamp())`;
          await tx.$executeRaw`INSERT INTO "PatientAccount" ("id","hospitalId","patientId","userId","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${account.patientId}::uuid,${id}::uuid,clock_timestamp())`;
        } else if (role === 'DOCTOR') {
          account.doctorId = randomUUID();
          const department = randomUUID();
          if (sameTenant) account.departmentId = department;
          await tx.$executeRaw`INSERT INTO "Department" ("id","hospitalId","name","updatedAt") VALUES (${department}::uuid,${hospitalId}::uuid,'Fictional Department',clock_timestamp())`;
          await tx.$executeRaw`INSERT INTO "StaffDepartment" ("id","hospitalId","userId","departmentId","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${id}::uuid,${department}::uuid,clock_timestamp())`;
          await tx.$executeRaw`INSERT INTO "Doctor" ("id","hospitalId","userId","specialisation","consultationFee","active","updatedAt") VALUES (${account.doctorId}::uuid,${hospitalId}::uuid,${id}::uuid,'Fictional Medicine',500,true,clock_timestamp())`;
          await tx.$executeRaw`INSERT INTO "DoctorDepartment" ("id","hospitalId","doctorId","departmentId","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${account.doctorId}::uuid,${department}::uuid,clock_timestamp())`;
          if (group === 'booking') {
            // Same schedule fixture as the verified appointment HTTP integration.
            for (let weekday = 0; weekday < 7; weekday++) {
              await tx.$executeRaw`INSERT INTO "DoctorAvailability" ("id","hospitalId","doctorId","departmentId","weekday","startMinute","endMinute","slotMinutes","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${account.doctorId}::uuid,${department}::uuid,${weekday},540,720,30,clock_timestamp())`;
            }
          }
        }
      }
      if (laboratory) {
        // Historical confirmed visit from the proven laboratory HTTP scenario.
        // All encounter state changes, lab order, collection, result and review use real UI actions.
        const doctor = accounts[0], patient = accounts[2], h = doctor.hospitalId, slot = randomUUID();
        await tx.$executeRaw`INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt") VALUES (${slot}::uuid,${h}::uuid,${doctor.doctorId}::uuid,${doctor.departmentId}::uuid,clock_timestamp()-interval '7 days',clock_timestamp()-interval '7 days'+interval '30 minutes',clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status","updatedAt") SELECT ${lab.appointmentId}::uuid,"hospitalId",${patient.patientId}::uuid,"doctorId","departmentId","id","startsAt","endsAt",'CONFIRMED',clock_timestamp() FROM "AppointmentSlot" WHERE "id"=${slot}::uuid`;
        await tx.$executeRaw`INSERT INTO "LabTest" ("id","hospitalId","name","category","charge","active","updatedAt") VALUES (${lab.testId}::uuid,${h}::uuid,${lab.name},'Fictional browser tests',${lab.charge}::numeric,true,clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "LabReferenceRange" ("id","hospitalId","testId","unit","lower","upper","updatedAt") VALUES (${lab.rangeId}::uuid,${h}::uuid,${lab.testId}::uuid,${lab.unit},1,2,clock_timestamp())`;
      }
      if (pharmacy) {
        // Seed only a confirmed past appointment, active catalogue and four stock batches.
        // All subsequent clinical, signature, dispensing and release writes use the actual UI.
        const [doctor, , patient] = accounts, h = doctor.hospitalId, slot = randomUUID();
        await tx.$executeRaw`INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt") VALUES (${slot}::uuid,${h}::uuid,${doctor.doctorId}::uuid,${doctor.departmentId}::uuid,clock_timestamp()-interval '7 days',clock_timestamp()-interval '7 days'+interval '30 minutes',clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status","updatedAt") SELECT ${rx.appointmentId}::uuid,"hospitalId",${patient.patientId}::uuid,"doctorId","departmentId","id","startsAt","endsAt",'CONFIRMED',clock_timestamp() FROM "AppointmentSlot" WHERE "id"=${slot}::uuid`;
        await tx.$executeRaw`INSERT INTO "Medicine" ("id","hospitalId","name","form","category","active","updatedAt") VALUES (${rx.medicineId}::uuid,${h}::uuid,${rx.name},'TABLET','Fictional catalogue',true,clock_timestamp())`;
        for (const batch of rx.batches) await tx.$executeRaw`INSERT INTO "MedicineBatch" ("id","hospitalId","medicineId","batchNumber","manufacturedOn","expiresOn","receivedAt","quantity","unitCost","mrp","quarantined","updatedAt") VALUES (${batch.id}::uuid,${h}::uuid,${rx.medicineId}::uuid,${batch.name},CURRENT_DATE-30,CASE WHEN ${batch.expired}::boolean THEN CURRENT_DATE-2 ELSE CURRENT_DATE+30 END,clock_timestamp()-(${batch.age}::int*interval '1 day'),${batch.quantity}::int,1,${batch.price}::numeric,${batch.quarantined},clock_timestamp())`;
      }
      if (ward) {
        // Seed only a past confirmed visit, facilities and current nurse assignment.
        // Encounter, admission, discharge, and billing writes must come from UI.
        const [doctor, nurse, , patient] = accounts, h = doctor.hospitalId, slot = randomUUID(), f = stayFixture;
        await tx.$executeRaw`INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt") VALUES (${slot}::uuid,${h}::uuid,${doctor.doctorId}::uuid,${doctor.departmentId}::uuid,clock_timestamp()-interval '7 days',clock_timestamp()-interval '7 days'+interval '30 minutes',clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status","updatedAt") SELECT ${f.appointmentId}::uuid,"hospitalId",${patient.patientId}::uuid,"doctorId","departmentId","id","startsAt","endsAt",'CONFIRMED',clock_timestamp() FROM "AppointmentSlot" WHERE "id"=${slot}::uuid`;
        await tx.$executeRaw`INSERT INTO "Ward" ("id","hospitalId","name","updatedAt") VALUES (${f.wardId}::uuid,${h}::uuid,${f.wardName},clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Room" ("id","hospitalId","wardId","name","chargePerDay","updatedAt") VALUES (${f.roomId}::uuid,${h}::uuid,${f.wardId}::uuid,${f.roomName},${f.rate}::numeric,clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Bed" ("id","hospitalId","roomId","name","updatedAt") VALUES (${f.bedId}::uuid,${h}::uuid,${f.roomId}::uuid,${f.bedName},clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "WardNurseAssignment" ("hospitalId","wardId","nurseId") VALUES (${h}::uuid,${f.wardId}::uuid,${nurse.id}::uuid)`;
      }
      if (payment) {
        // Historical completed encounter and consultation draft only. Issuance
        // and every payment transition are performed by the real browser UI.
        const [patient, , doctor] = accounts;
        const h = patient.hospitalId, slot = randomUUID();
        await tx.$executeRaw`INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt") VALUES (${slot}::uuid,${h}::uuid,${doctor.doctorId}::uuid,${doctor.departmentId}::uuid,clock_timestamp()-interval '7 days',clock_timestamp()-interval '7 days'+interval '30 minutes',clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status","updatedAt") SELECT ${bill.appointmentId}::uuid,"hospitalId",${patient.patientId}::uuid,"doctorId","departmentId","id","startsAt","endsAt",'COMPLETED',clock_timestamp() FROM "AppointmentSlot" WHERE "id"=${slot}::uuid`;
        await tx.$executeRaw`INSERT INTO "MedicalRecord" ("id","hospitalId","patientId","doctorId","appointmentId","updatedAt") VALUES (${bill.recordId}::uuid,${h}::uuid,${patient.patientId}::uuid,${doctor.doctorId}::uuid,${bill.appointmentId}::uuid,clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "Invoice" ("id","hospitalId","patientId","appointmentId","invoiceNumber","status","total","updatedAt") VALUES (${bill.invoiceId}::uuid,${h}::uuid,${patient.patientId}::uuid,${bill.appointmentId}::uuid,${bill.number},'DRAFT',${bill.total}::numeric,clock_timestamp())`;
        await tx.$executeRaw`INSERT INTO "InvoiceItem" ("id","hospitalId","invoiceId","source","sourceId","description","quantity","unitPrice","amount","updatedAt") VALUES (${bill.lineId}::uuid,${h}::uuid,${bill.invoiceId}::uuid,'CONSULTATION',${bill.appointmentId}::uuid,${bill.description},1,${bill.total}::numeric,${bill.total}::numeric,clock_timestamp())`;
      }
    }, { timeout: 30000 });
    stage = 'isolated API and realtime startup';
    redis = await connectAuthRedis(config);
    for (const subject of ['127.0.0.1', '::ffff:127.0.0.1']) for (const bucket of ['auth', 'api']) cleanup.add(rateKey(config, bucket, subject));
    for (const account of accounts) cleanup.add(sessionEpochKey(account.id));
    // Fresh secrets; disabled external providers. Runtime uses the disposable DB and real Redis.
    const runtime = new AuthRuntime(config, db, redis, encoded, async () => {}, null, undefined, clinicalKey, Object.freeze({}), payment);
    server = await createAuthApplication(runtime);
    realtime = startNotificationRealtime(server.getHttpServer(), runtime, app.toString());
    await server.listen(3001, '127.0.0.1');
    const deadline = Date.now() + 10000;
    while (!realtime.ready() && Date.now() < deadline) await sleep(50);
    assert.ok(realtime.ready());
    const marker = await fetch(`${api}/hospitals/public`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    assert.equal(marker.status, 200);
    const body = await marker.json();
    assert.equal(body.success, true);
    assert.deepEqual(body.data.map(h => h.id).sort(), hospitals.map(h => h.id).sort());
    console.log('PASS isolated API, fictional hospital directory and realtime listener ready');
    stage = 'authenticated Playwright journeys';
    assert.equal(interrupted, false);
    const code = await new Promise((ok, fail) => {
      child = spawn(process.execPath, [playwright, 'test', '--config', 'playwright.authenticated.config.mjs'], {
        cwd: frontendDir,
        env: { ...process.env, NODE_ENV: 'test', MEDCORE_BROWSER_FIXTURE: JSON.stringify({ group, accounts, hospitals, password, ...(bookingDay ? { bookingDay } : {}), ...(encounter ? { encounterReason, encounterNote } : {}), ...(laboratory ? { lab } : {}), ...(payment ? { bill } : {}), ...(pharmacy ? { rx } : {}), ...(ward ? { stayFixture } : {}) }) },
        stdio: 'inherit', windowsHide: true,
      });
      child.once('error', fail);
      child.once('exit', (exitCode, signal) => ok(signal ? -1 : exitCode));
    });
    child = undefined;
    assert.equal(code, 0);
    assert.equal(interrupted, false);
    stage = 'durable session verification';
    const sessions = await db.$queryRaw`SELECT "id","userId","revokedAt","reuseDetectedAt","createdAt","lastSeenAt" FROM "AuthSession"`;
    assert.equal(sessions.length, accounts.length + (release || ward ? 2 : laboratory || payment ? 1 : 0));
    for (const [index, account] of accounts.entries()) {
      const own = sessions.filter(s => s.userId === account.id);
      // The payment doctor is a historical-visit fixture, not a browser actor.
      assert.equal(own.length, payment ? [2, 2, 0, 1][index] : ward ? [2, 1, 2, 1][index] : (release && [1, 2].includes(index)) || (laboratory && index === 2) ? 2 : 1);
      for (const session of own) {
        assert.ok(session.revokedAt && !session.reuseDetectedAt);
        assert.ok(session.lastSeenAt > session.createdAt);
      }
    }
    console.log(`PASS all ${sessions.length} ${group} browser sessions rotated and were durably revoked by logout`);
    if (group === 'booking') {
      stage = 'persisted booking and audit verification';
      const patient = accounts.find(a => a.role === 'PATIENT');
      const doctor = accounts.find(a => a.role === 'DOCTOR');
      const rows = await db.$queryRaw`SELECT a."id",a."hospitalId",a."patientId",a."doctorId",a."departmentId",a."slotId",a."createdById",a."status",a."version",a."emergency",a."deletedAt",a."startsAt",a."endsAt",s."startsAt" AS "slotStart",s."endsAt" AS "slotEnd" FROM "Appointment" a JOIN "AppointmentSlot" s ON s."hospitalId"=a."hospitalId" AND s."id"=a."slotId" AND s."doctorId"=a."doctorId" AND s."departmentId"=a."departmentId"`;
      assert.equal((await db.$queryRaw`SELECT count(*)::int AS total FROM "Appointment"`)[0].total, 1);
      assert.equal(rows.length, 1);
      const row = rows[0];
      assert.equal(row.hospitalId, patient.hospitalId);
      assert.equal(row.patientId, patient.patientId);
      assert.equal(row.doctorId, doctor.doctorId);
      assert.equal(row.departmentId, doctor.departmentId);
      assert.equal(row.createdById, patient.id);
      assert.equal(row.status, 'PENDING');
      assert.equal(row.version, 0);
      assert.equal(row.emergency, false);
      assert.equal(row.deletedAt, null);
      assert.equal(row.startsAt.toISOString(), new Date(`${bookingDay}T09:00:00+05:30`).toISOString());
      assert.equal(row.endsAt.toISOString(), new Date(`${bookingDay}T09:30:00+05:30`).toISOString());
      assert.equal(row.slotStart.toISOString(), row.startsAt.toISOString());
      assert.equal(row.slotEnd.toISOString(), row.endsAt.toISOString());
      const audit = await db.$queryRaw`SELECT "hospitalId","actorId","entityId","entityType" FROM "AuditLog" WHERE "action"='APPOINTMENT_BOOKED'`;
      assert.deepEqual(audit, [{ hospitalId: patient.hospitalId, actorId: patient.id, entityId: row.id, entityType: 'Appointment' }]);
      console.log('PASS exactly one persisted patient booking, matching slot and transactional audit');
    }
    if (encounter) {
      stage = 'persisted encounter, encrypted note and audit verification';
      const patient = accounts.find(a => a.role === 'PATIENT');
      const doctor = accounts.find(a => a.role === 'DOCTOR');
      const receptionist = accounts.find(a => a.role === 'RECEPTIONIST');
      const rows = await db.$queryRaw`SELECT "id","hospitalId","patientId","doctorId","departmentId","createdById","status","version","emergency","slotId","deletedAt","startsAt","endsAt","keyVersion",pgp_sym_decrypt("emergencyReasonCiphertext",${clinicalKey}::text) AS reason FROM "Appointment"`;
      assert.equal(rows.length, 1);
      const a = rows[0];
      assert.equal(a.hospitalId, patient.hospitalId);
      assert.equal(a.patientId, patient.patientId);
      assert.equal(a.doctorId, doctor.doctorId);
      assert.equal(a.departmentId, doctor.departmentId);
      assert.equal(a.createdById, receptionist.id);
      assert.equal(a.status, 'COMPLETED');
      assert.equal(a.version, 3);
      assert.equal(a.emergency, true);
      assert.equal(a.slotId, null);
      assert.equal(a.deletedAt, null);
      assert.equal(a.endsAt.getTime() - a.startsAt.getTime(), 30 * 60000);
      assert.equal(a.keyVersion, 1);
      assert.equal(a.reason, encounterReason);
      const records = await db.$queryRaw`SELECT "id","hospitalId","patientId","doctorId","appointmentId","releasedAt" FROM "MedicalRecord"`;
      assert.equal(records.length, 1);
      const record = records[0];
      assert.deepEqual({ ...record, releasedAt: null }, { id: record.id, hospitalId: patient.hospitalId, patientId: patient.patientId, doctorId: doctor.doctorId, appointmentId: a.id, releasedAt: null });
      if (release) assert.ok(record.releasedAt instanceof Date && Number.isFinite(record.releasedAt.getTime()));
      else assert.equal(record.releasedAt, null);
      const assignments = await db.$queryRaw`SELECT "id","hospitalId","patientId","staffId","startsAt","endsAt" FROM "PatientCareAssignment"`;
      assert.equal(assignments.length, 1);
      const assignment = assignments[0];
      assert.deepEqual({ id: assignment.id, hospitalId: assignment.hospitalId, patientId: assignment.patientId, staffId: assignment.staffId }, { id: record.id, hospitalId: patient.hospitalId, patientId: patient.patientId, staffId: doctor.id });
      assert.ok(assignment.endsAt && assignment.endsAt > assignment.startsAt);
      if (release) assert.ok(record.releasedAt >= assignment.endsAt);
      const notes = await db.$queryRaw`SELECT "id","hospitalId","medicalRecordId","authorId","keyVersion",pgp_sym_decrypt("noteCiphertext",${clinicalKey}::text) AS note FROM "ClinicalNote"`;
      assert.equal(notes.length, 1);
      assert.deepEqual(notes[0], { id: notes[0].id, hospitalId: patient.hospitalId, medicalRecordId: record.id, authorId: doctor.id, keyVersion: 1, note: encounterNote });
      const audit = await db.$queryRaw`SELECT "hospitalId","actorId","entityId","action",("metadata"->>'version')::int AS version FROM "AuditLog" WHERE "entityType"='Appointment' ORDER BY ("metadata"->>'version')::int`;
      assert.deepEqual(audit, ['APPOINTMENT_EMERGENCY_BOOKED','APPOINTMENT_CONFIRMED','APPOINTMENT_STARTED','APPOINTMENT_COMPLETED'].map((action, version) => ({ hospitalId: patient.hospitalId, actorId: version < 2 ? receptionist.id : doctor.id, entityId: a.id, action, version })));
      const clinicalAudit = await db.$queryRaw`SELECT "hospitalId","actorId","entityId","action","metadata"->>'entryId' AS entry FROM "AuditLog" WHERE "entityType"='MedicalRecord' ORDER BY "action"`;
      assert.deepEqual(clinicalAudit, [{ hospitalId: patient.hospitalId, actorId: doctor.id, entityId: record.id, action: 'CLINICAL_NOTE_ADDED', entry: notes[0].id }, { hospitalId: patient.hospitalId, actorId: doctor.id, entityId: record.id, action: 'MEDICAL_RECORD_CREATED', entry: null }, ...(release ? [{ hospitalId: patient.hospitalId, actorId: doctor.id, entityId: record.id, action: 'MEDICAL_RECORD_RELEASED', entry: record.id }] : [])]);
      if (release) {
        const foreign = accounts[3];
        assert.notEqual(foreign.hospitalId, patient.hospitalId);
        const linked = await db.$queryRaw`SELECT "hospitalId","patientId","userId" FROM "PatientAccount" ORDER BY "hospitalId"`;
        assert.equal(linked.length, 2);
        for (const account of [patient, foreign]) assert.ok(linked.some(row => row.hospitalId === account.hospitalId && row.patientId === account.patientId && row.userId === account.id));
      }
      console.log(`PASS emergency encounter, encrypted reason/note, closed care assignment, ${release ? 'released record, single release audit and separate foreign patient' : 'unreleased record'} and transactional audit`);
    }
    if (laboratory) {
      stage = 'persisted laboratory revision, approval and invoice verification';
      const [doctor, technician, patient, senior] = accounts;
      const h = doctor.hospitalId;
      const visits = await db.$queryRaw`SELECT a."id",a."hospitalId",a."patientId",a."doctorId",a."status",a."version",m."id" AS "recordId" FROM "Appointment" a JOIN "MedicalRecord" m ON m."hospitalId"=a."hospitalId" AND m."appointmentId"=a."id"`;
      assert.equal(visits.length, 1);
      assert.deepEqual(visits[0], { id: lab.appointmentId, hospitalId: h, patientId: patient.patientId, doctorId: doctor.doctorId, status: 'COMPLETED', version: 2, recordId: visits[0].recordId });
      const orders = await db.$queryRaw`SELECT "id","hospitalId","medicalRecordId","status","collectedById","sampleCollectedAt","approvedAt" FROM "LabOrder"`;
      assert.equal(orders.length, 1);
      const order = orders[0];
      assert.deepEqual({ ...order, sampleCollectedAt: null, approvedAt: null }, { id: order.id, hospitalId: h, medicalRecordId: visits[0].recordId, status: 'APPROVED', collectedById: technician.id, sampleCollectedAt: null, approvedAt: null });
      assert.ok(order.sampleCollectedAt instanceof Date && order.approvedAt instanceof Date && order.approvedAt >= order.sampleCollectedAt);
      const tests = await db.$queryRaw`SELECT "id","hospitalId","orderId","testId","charge"::text AS charge FROM "LabOrderTest"`;
      assert.equal(tests.length, 1);
      assert.deepEqual(tests[0], { id: tests[0].id, hospitalId: h, orderId: order.id, testId: lab.testId, charge: lab.charge });
      const results = await db.$queryRaw`SELECT "id","hospitalId","orderTestId","recordedById","revision","unit","abnormal","keyVersion",pgp_sym_decrypt("valueCiphertext",${clinicalKey}::text) AS snapshot FROM "LabResult"`;
      assert.equal(results.length, 1);
      const result = results[0];
      const { snapshot, ...metadata } = result;
      assert.deepEqual(metadata, { id: result.id, hospitalId: h, orderTestId: tests[0].id, recordedById: technician.id, revision: 1, unit: lab.unit, abnormal: true, keyVersion: 1 });
      assert.deepEqual(JSON.parse(snapshot), { version: 1, value: lab.value, referenceRange: { id: lab.rangeId, lower: '1.0000', upper: '2.0000' } });
      const approvals = await db.$queryRaw`SELECT "hospitalId","orderId","reviewedById","approved","keyVersion",pgp_sym_decrypt("reasonCiphertext",${clinicalKey}::text) AS snapshot FROM "LabApproval"`;
      assert.equal(approvals.length, 1);
      const { snapshot: decision, ...review } = approvals[0];
      assert.deepEqual(review, { hospitalId: h, orderId: order.id, reviewedById: senior.id, approved: true, keyVersion: 1 });
      assert.deepEqual(JSON.parse(decision), { version: 1, revision: 1, resultIds: [result.id], reason: null });
      const invoices = await db.$queryRaw`SELECT "id","hospitalId","appointmentId","patientId","status","total"::text AS total FROM "Invoice"`;
      assert.equal(invoices.length, 1);
      assert.deepEqual(invoices[0], { id: invoices[0].id, hospitalId: h, appointmentId: lab.appointmentId, patientId: patient.patientId, status: 'DRAFT', total: '620.50' });
      const lines = await db.$queryRaw`SELECT "hospitalId","invoiceId","source"::text AS source,"sourceId","quantity","amount"::text AS amount FROM "InvoiceItem" ORDER BY "source"::text`;
      assert.deepEqual(lines, [{ hospitalId: h, invoiceId: invoices[0].id, source: 'CONSULTATION', sourceId: lab.appointmentId, quantity: 1, amount: '500.00' }, { hospitalId: h, invoiceId: invoices[0].id, source: 'LAB', sourceId: tests[0].id, quantity: 1, amount: lab.charge }]);
      const audit = await db.$queryRaw`SELECT "hospitalId","actorId","entityId","action" FROM "AuditLog" WHERE "entityType"='LabOrder' ORDER BY "action"`;
      const expected = [['LAB_ORDER_CREATED', doctor], ['LAB_SAMPLE_COLLECTED', technician], ['LAB_PROCESSING_STARTED', technician], ['LAB_RESULTS_SUBMITTED', technician], ['LAB_REPORT_APPROVED', senior]].map(([action, actor]) => ({ hospitalId: h, actorId: actor.id, entityId: order.id, action })).sort((a,b) => a.action.localeCompare(b.action));
      assert.deepEqual(audit, expected);
      console.log('PASS approved laboratory revision, encrypted result and review, exact audit actors and draft invoice total 620.50');
    }
    if (pharmacy) {
      stage = 'signed prescription, FIFO stock, invoice and notification verification';
      const [doctor, pharmacist, patient] = accounts, h = doctor.hospitalId;
      const visits = await db.$queryRaw`SELECT "id","hospitalId","patientId","doctorId","status"::text AS status,"version" FROM "Appointment"`;
      assert.deepEqual(visits, [{ id: rx.appointmentId, hospitalId: h, patientId: patient.patientId, doctorId: doctor.doctorId, status: 'COMPLETED', version: 2 }]);
      const records = await db.$queryRaw`SELECT "id","hospitalId","appointmentId","patientId","doctorId","releasedAt" FROM "MedicalRecord"`;
      assert.equal(records.length, 1);
      const record = records[0];
      assert.deepEqual({ ...record, releasedAt: undefined }, { id: record.id, hospitalId: h, appointmentId: rx.appointmentId, patientId: patient.patientId, doctorId: doctor.doctorId, releasedAt: undefined });
      assert.ok(record.releasedAt instanceof Date);
      // Identical tiny fictional PNG to the previously verified prescription HTTP test.
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkaGhgYGBgYmBgYGBgAAALqgEE5z0TngAAAABJRU5ErkJggg==', 'base64');
      const digest = createHash('sha256').update(png).digest('hex');
      const attachments = await db.$queryRaw`SELECT "id","hospitalId","fileName","mimeType","sizeBytes","sha256","status"::text AS status,"uploadedById" FROM "Attachment" WHERE "mimeType"='image/png'`;
      assert.equal(attachments.length, 1);
      const signature = attachments[0];
      assert.deepEqual(signature, { id: signature.id, hospitalId: h, fileName: 'signature.png', mimeType: 'image/png', sizeBytes: png.length, sha256: digest, status: 'AVAILABLE', uploadedById: doctor.id });
      const encrypted = readFileSync(join(attachmentRoot, h, `${signature.id}.bin`));
      assert.equal(encrypted.length, png.length + 29);
      assert.equal(encrypted.includes(png), false);
      const prescriptions = await db.$queryRaw`SELECT "id","hospitalId","medicalRecordId","signatureAttachmentId","fulfillmentStatus"::text AS status,"issuedAt","signedAt",pgp_sym_decrypt("snapshotCiphertext",${clinicalKey}::text) AS snapshot FROM "Prescription"`;
      assert.equal(prescriptions.length, 1);
      const { snapshot, issuedAt, signedAt, ...prescription } = prescriptions[0];
      assert.deepEqual(prescription, { id: prescription.id, hospitalId: h, medicalRecordId: record.id, signatureAttachmentId: signature.id, status: 'FULFILLED' });
      assert.ok(issuedAt instanceof Date && signedAt instanceof Date && +issuedAt === +signedAt && signedAt <= record.releasedAt);
      const document = JSON.parse(snapshot);
      const expectedItem = { medicineId: rx.medicineId, medicineName: rx.name, form: 'TABLET', dosage: rx.dosage, frequency: rx.frequency, durationDays: rx.durationDays, authorizedQuantity: rx.authorizedQuantity, instructions: rx.instructions };
      assert.deepEqual(document.items, [expectedItem]);
      assert.equal(document.signatureDigest, digest);
      assert.equal(document.signatureId, signature.id);
      assert.equal(document.patientId, patient.patientId);
      assert.equal(document.doctorId, doctor.doctorId);
      const items = await db.$queryRaw`SELECT "id","hospitalId","prescriptionId","medicineId","form"::text AS form,"dosage","frequency"::text AS frequency,"durationDays",pgp_sym_decrypt("instructionsCiphertext",${clinicalKey}::text) AS directions FROM "PrescriptionItem"`;
      assert.equal(items.length, 1);
      assert.deepEqual(items[0], { id: items[0].id, hospitalId: h, prescriptionId: prescription.id, medicineId: rx.medicineId, form: 'TABLET', dosage: rx.dosage, frequency: rx.frequency, durationDays: rx.durationDays, directions: rx.instructions });
      const batches = await db.$queryRaw`SELECT "id","hospitalId","medicineId","batchNumber","quantity","quarantined","mrp"::text AS price FROM "MedicineBatch" ORDER BY "receivedAt"`;
      assert.deepEqual(batches, rx.batches.map((b,i) => ({ id: b.id, hospitalId: h, medicineId: rx.medicineId, batchNumber: b.name, quantity: [20,40,0,4][i], quarantined: b.quarantined, price: b.price })));
      const dispensations = await db.$queryRaw`SELECT "id","hospitalId","prescriptionId","pharmacistId","verifiedAt","fulfilledAt" FROM "Dispense"`;
      assert.equal(dispensations.length, 1);
      const { verifiedAt, fulfilledAt, ...dispense } = dispensations[0];
      assert.deepEqual(dispense, { id: dispense.id, hospitalId: h, prescriptionId: prescription.id, pharmacistId: pharmacist.id });
      assert.ok(verifiedAt instanceof Date && fulfilledAt instanceof Date && verifiedAt >= signedAt && fulfilledAt >= verifiedAt);
      const deductions = await db.$queryRaw`SELECT di."id",di."hospitalId",di."dispenseId",di."prescriptionItemId",di."batchId",di."quantity",di."unitPrice"::text AS price FROM "DispenseItem" di JOIN "MedicineBatch" b ON b."hospitalId"=di."hospitalId" AND b."id"=di."batchId" ORDER BY b."receivedAt"`;
      assert.equal(deductions.length, 2);
      assert.deepEqual(deductions, rx.batches.slice(2).map((b,i) => ({ id: deductions[i].id, hospitalId: h, dispenseId: dispense.id, prescriptionItemId: items[0].id, batchId: b.id, quantity: [4,2][i], price: b.price })));
      const movements = await db.$queryRaw`SELECT s."hospitalId",s."batchId",s."dispenseItemId",s."actorId",s."quantityDelta",s."reason"::text AS reason,s."reference" FROM "StockMovement" s JOIN "MedicineBatch" b ON b."hospitalId"=s."hospitalId" AND b."id"=s."batchId" ORDER BY b."receivedAt"`;
      assert.deepEqual(movements, deductions.map(d => ({ hospitalId: h, batchId: d.batchId, dispenseItemId: d.id, actorId: pharmacist.id, quantityDelta: -d.quantity, reason: 'DISPENSE', reference: dispense.id })));
      const invoices = await db.$queryRaw`SELECT "id","hospitalId","appointmentId","patientId","status"::text AS status,"total"::text AS total FROM "Invoice"`;
      assert.equal(invoices.length, 1);
      assert.deepEqual(invoices[0], { id: invoices[0].id, hospitalId: h, appointmentId: rx.appointmentId, patientId: patient.patientId, status: 'DRAFT', total: '514.00' });
      const lines = await db.$queryRaw`SELECT "hospitalId","invoiceId","source"::text AS source,"sourceId","quantity","unitPrice"::text AS price,"amount"::text AS amount FROM "InvoiceItem" ORDER BY "source"::text,"sourceId"`;
      const expectedLines = [{ hospitalId: h, invoiceId: invoices[0].id, source: 'CONSULTATION', sourceId: rx.appointmentId, quantity: 1, price: '500.00', amount: '500.00' }, ...deductions.map((d,i) => ({ hospitalId: h, invoiceId: invoices[0].id, source: 'PHARMACY', sourceId: d.id, quantity: d.quantity, price: d.price, amount: ['8.00','6.00'][i] }))];
      assert.deepEqual(lines, expectedLines.sort((a,b) => a.source.localeCompare(b.source) || a.sourceId.localeCompare(b.sourceId)));
      const audit = await db.$queryRaw`SELECT "hospitalId","actorId","entityId","action" FROM "AuditLog" WHERE "action" IN ('DOCTOR_SIGNATURE_UPDATED','PRESCRIPTION_ISSUED','PRESCRIPTION_VERIFIED','PRESCRIPTION_FULFILLED') ORDER BY "action"`;
      assert.deepEqual(audit, [['DOCTOR_SIGNATURE_UPDATED',doctor,doctor.doctorId],['PRESCRIPTION_FULFILLED',pharmacist,prescription.id],['PRESCRIPTION_ISSUED',doctor,prescription.id],['PRESCRIPTION_VERIFIED',pharmacist,prescription.id]].map(([action,actor,entityId]) => ({ hospitalId: h, actorId: actor.id, entityId, action })));
      const notices = await db.$queryRaw`SELECT "hospitalId","userId","linkedEntityId","title" FROM "Notification" WHERE "type"='PRESCRIPTION_READY'`;
      assert.deepEqual(notices, [{ hospitalId: h, userId: patient.id, linkedEntityId: prescription.id, title: 'Prescription ready' }]);
      console.log('PASS encrypted signature and signed snapshot, eligible FIFO deductions only, stock ledger, exact 514.00 draft invoice, audit and patient notification');
    }
    if (ward) {
      stage = 'persisted ward stay and room billing verification';
      const [doctor, nurse, accountant, patient] = accounts, h = doctor.hospitalId, f = stayFixture;
      const visits = await db.$queryRaw`SELECT "id","hospitalId","patientId","doctorId","departmentId","status"::text AS status,"version" FROM "Appointment"`;
      assert.deepEqual(visits, [{ id: f.appointmentId, hospitalId: h, patientId: patient.patientId, doctorId: doctor.doctorId, departmentId: doctor.departmentId, status: 'COMPLETED', version: 2 }]);
      const records = await db.$queryRaw`SELECT "id","hospitalId","patientId","doctorId","appointmentId","releasedAt" FROM "MedicalRecord"`;
      assert.equal(records.length, 1);
      assert.deepEqual(records[0], { id: records[0].id, hospitalId: h, patientId: patient.patientId, doctorId: doctor.doctorId, appointmentId: f.appointmentId, releasedAt: null });
      const stays = await db.$queryRaw`SELECT "id","hospitalId","bedId","patientId","appointmentId","admittedById","dischargedById","admittedAt","dischargedAt","chargePerDay"::text AS rate FROM "BedAllocation"`;
      assert.equal(stays.length, 1);
      const { admittedAt, dischargedAt, ...saved } = stays[0];
      assert.deepEqual(saved, { id: saved.id, hospitalId: h, bedId: f.bedId, patientId: patient.patientId, appointmentId: f.appointmentId, admittedById: nurse.id, dischargedById: nurse.id, rate: f.rate });
      assert.ok(admittedAt instanceof Date && dischargedAt instanceof Date && dischargedAt > admittedAt && dischargedAt-admittedAt < 86400000);
      const assignments = await db.$queryRaw`SELECT "id","hospitalId","patientId","staffId","startsAt","endsAt" FROM "PatientCareAssignment"`;
      assert.equal(assignments.length, 1);
      const { startsAt, endsAt, ...assignment } = assignments[0];
      assert.deepEqual(assignment, { id: records[0].id, hospitalId: h, patientId: patient.patientId, staffId: doctor.id });
      assert.ok(startsAt instanceof Date && endsAt instanceof Date && endsAt >= dischargedAt && endsAt > startsAt);
      const invoices = await db.$queryRaw`SELECT "id","hospitalId","patientId","appointmentId","status"::text AS status,"total"::text AS total,"issuedAt" FROM "Invoice"`;
      assert.equal(invoices.length, 1);
      const { issuedAt, ...invoice } = invoices[0];
      assert.deepEqual(invoice, { id: invoice.id, hospitalId: h, patientId: patient.patientId, appointmentId: f.appointmentId, status: 'ISSUED', total: f.total });
      assert.ok(issuedAt instanceof Date && issuedAt >= endsAt);
      const lines = await db.$queryRaw`SELECT "hospitalId","invoiceId","source"::text AS source,"sourceId","quantity","unitPrice"::text AS price,"amount"::text AS amount FROM "InvoiceItem" ORDER BY "source"::text`;
      assert.deepEqual(lines, [{ hospitalId: h, invoiceId: invoice.id, source: 'CONSULTATION', sourceId: f.appointmentId, quantity: 1, price: '500.00', amount: '500.00' }, { hospitalId: h, invoiceId: invoice.id, source: 'ROOM', sourceId: saved.id, quantity: 1, price: f.rate, amount: f.rate }]);
      assert.equal((await db.$queryRaw`SELECT count(*)::int AS total FROM "Payment"`)[0].total, 0);
      const audit = await db.$queryRaw`SELECT "hospitalId","actorId","entityId","action" FROM "AuditLog" WHERE "action" IN ('APPOINTMENT_STARTED','APPOINTMENT_COMPLETED','BED_ADMITTED','BED_DISCHARGED','INVOICE_DRAFT_CREATED','INVOICE_DRAFT_ITEM_ADDED','INVOICE_FINALIZED') ORDER BY "action"`;
      assert.deepEqual(audit, [['APPOINTMENT_COMPLETED',doctor,f.appointmentId],['APPOINTMENT_STARTED',doctor,f.appointmentId],['BED_ADMITTED',nurse,saved.id],['BED_DISCHARGED',nurse,saved.id],['INVOICE_DRAFT_CREATED',accountant,invoice.id],['INVOICE_DRAFT_ITEM_ADDED',accountant,invoice.id],['INVOICE_FINALIZED',accountant,invoice.id]].map(([action,actor,entityId]) => ({ hospitalId: h, actorId: actor.id, entityId, action })));
      console.log('PASS one closed ward stay, saved daily rate, completed encounter, exact 950.50 issued invoice, no payment and transactional audit');
    }
    if (payment) {
      stage = 'issued invoice and simulated settlement verification';
      const [patient, accountant, doctor, foreign] = accounts, h = patient.hospitalId;
      assert.notEqual(foreign.hospitalId, h);
      assert.equal(doctor.hospitalId, h);
      const invoices = await db.$queryRaw`SELECT "id","hospitalId","patientId","appointmentId","invoiceNumber","status"::text AS status,"currency","total"::text AS total,"issuedAt" FROM "Invoice"`;
      assert.equal(invoices.length, 1);
      const { issuedAt, ...invoice } = invoices[0];
      assert.deepEqual(invoice, { id: bill.invoiceId, hospitalId: h, patientId: patient.patientId, appointmentId: bill.appointmentId, invoiceNumber: bill.number, status: 'PAID', currency: 'INR', total: bill.total });
      assert.ok(issuedAt instanceof Date);
      const lines = await db.$queryRaw`SELECT "id","hospitalId","invoiceId","source"::text AS source,"sourceId","description","quantity","unitPrice"::text AS "unitPrice","amount"::text AS amount FROM "InvoiceItem"`;
      assert.deepEqual(lines, [{ id: bill.lineId, hospitalId: h, invoiceId: bill.invoiceId, source: 'CONSULTATION', sourceId: bill.appointmentId, description: bill.description, quantity: 1, unitPrice: bill.total, amount: bill.total }]);
      const payments = await db.$queryRaw`SELECT "id","hospitalId","invoiceId","method"::text AS method,"status"::text AS status,"amount"::text AS amount,"recordedById","idempotencyKey","providerReference","confirmedAt","reconciledAt" FROM "Payment"`;
      assert.equal(payments.length, 1);
      const { idempotencyKey, providerReference, confirmedAt, ...paid } = payments[0];
      assert.deepEqual(paid, { id: paid.id, hospitalId: h, invoiceId: bill.invoiceId, method: 'STRIPE', status: 'SUCCEEDED', amount: bill.total, recordedById: patient.id, reconciledAt: null });
      const compact = paid.id.replaceAll('-', '');
      assert.equal(providerReference, 'cs_test_medcoredemo' + compact);
      assert.ok(idempotencyKey.startsWith(`online:demo:v1:${h}:`));
      assert.match(idempotencyKey.slice(`online:demo:v1:${h}:`.length), /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
      assert.ok(confirmedAt instanceof Date && confirmedAt >= issuedAt);
      const events = await db.$queryRaw`SELECT "hospitalId","paymentId","provider"::text AS provider,"providerEventId","processedAt" FROM "PaymentEvent" ORDER BY "providerEventId"`;
      assert.deepEqual(events.map(({ processedAt, ...event }) => { assert.ok(processedAt instanceof Date); return event; }), ['capture:v1:pi_medcoredemo' + compact, 'evt_medcoredemo' + compact].map(providerEventId => ({ hospitalId: h, paymentId: paid.id, provider: 'STRIPE', providerEventId })));
      const audit = await db.$queryRaw`SELECT "hospitalId","actorId","entityId","entityType","action" FROM "AuditLog" WHERE "entityType" IN ('Invoice','Payment') ORDER BY "action"`;
      assert.deepEqual(audit, [
        { hospitalId: h, actorId: null, entityId: paid.id, entityType: 'Payment', action: 'DEMO_PAYMENT_CONFIRMED' },
        { hospitalId: h, actorId: accountant.id, entityId: bill.invoiceId, entityType: 'Invoice', action: 'INVOICE_FINALIZED' },
        { hospitalId: h, actorId: null, entityId: paid.id, entityType: 'Payment', action: 'ONLINE_CHECKOUT_REFERENCE_RECOVERED' },
        { hospitalId: h, actorId: patient.id, entityId: paid.id, entityType: 'Payment', action: 'ONLINE_CHECKOUT_RESERVED' },
      ]);
      const notices = await db.$queryRaw`SELECT "hospitalId","userId","linkedEntityId","type"::text AS type,"title" FROM "Notification" WHERE "type" IN ('INVOICE_GENERATED','PAYMENT_RECEIVED') ORDER BY "type"::text`;
      assert.deepEqual(notices, [
        { hospitalId: h, userId: patient.id, linkedEntityId: bill.invoiceId, type: 'INVOICE_GENERATED', title: 'Invoice available' },
        { hospitalId: h, userId: patient.id, linkedEntityId: paid.id, type: 'PAYMENT_RECEIVED', title: 'Simulated payment recorded' },
      ]);
      console.log('PASS issued invoice, exact 500.00 settlement, one simulated ledger payment, capture/event markers, audit and patient-only notifications');
    }
  } catch {
    console.error(`AUTHENTICATED BROWSER CHECK FAILED: ${stage}`);
    process.exitCode = 1;
  } finally {
    // Each cleanup runs even if another fails. Never flush or reset shared Redis.
    for (const [label, action] of [
      ['realtime', async () => { if (realtime) await realtime.close(); }],
      ['HTTP', async () => { if (server) await server.close(); }],
      ['Redis fixture sessions', async () => {
        if (!redis) return;
        try {
          for (const account of accounts) {
            // Scan only this run's freshly generated user key namespace (also covers a failed durable insert).
            for await (const batch of redis.scanIterator({ MATCH: `medcore:auth:rt:{${account.id}}:*`, COUNT: 100 })) {
              for (const key of Array.isArray(batch) ? batch : [batch]) {
                const sessionId = key.slice(key.lastIndexOf(':') + 1);
                if (key === sessionKey(account.id, sessionId)) cleanup.add(key);
              }
            }
          }
          if (group === 'booking') {
            // Only this run's newly generated doctor/tenant cache namespace.
            const doctor = accounts.find(a => a.role === 'DOCTOR');
            if (doctor?.doctorId && doctor.hospitalId) {
              const prefix = `medcore:availability:v1:${doctor.hospitalId}:${doctor.doctorId}:`;
              for await (const batch of redis.scanIterator({ MATCH: `${prefix}*`, COUNT: 100 })) {
                for (const key of Array.isArray(batch) ? batch : [batch]) {
                  if (key.startsWith(prefix)) cleanup.add(key);
                }
              }
            }
          }
          if (cleanup.size) await redis.del([...cleanup]);
        } finally { if (redis.isOpen) redis.destroy(); }
      }],
      ['runtime database', async () => { if (db) await db.$disconnect(); }],
      ['setup database', async () => { if (setup) await setup.end(); }],
      ['disposable database', async () => {
        if (created) {
          assert.match(name, /^medcore_test_browser_[0-9a-f]{24}$/);
          await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
          console.log('Disposable browser-test database removed.');
        }
      }],
      ['maintenance connection', async () => { if (admin) await admin.end(); }],
      ['attachment directory', async () => {
        if (previousStorage === undefined) delete process.env.MEDCORE_ATTACHMENT_DIR;
        else process.env.MEDCORE_ATTACHMENT_DIR = previousStorage;
        if (attachmentRoot) rmSync(attachmentRoot, { recursive: true, force: true });
      }],
    ]) {
      try { await action(); } catch { console.error(`Browser check cleanup failed: ${label}.`); process.exitCode = 1; }
    }
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
  if (!process.exitCode) console.log(`STEP ${ward ? '4.3l' : pharmacy ? '4.3k' : payment ? '4.3j' : laboratory ? '4.3i' : release ? '4.3h' : group === 'encounter' ? '4.3g' : group === 'booking' ? '4.3f' : '4.3a'} ${group.toUpperCase()} BROWSER CHECK PASSED`);
}
main().catch(() => { console.error('Authenticated browser check failed. No secrets logged.'); process.exitCode = 1; });
