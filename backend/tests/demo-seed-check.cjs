// Live seed verification: only a randomly named disposable local PostgreSQL database.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const { readFileSync, readdirSync, mkdtempSync, rmSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve, join } = require('node:path');
const { LocalAttachmentStorage } = require('../dist/medical-records/attachment-storage.js');
const { Client } = require('pg');
const { localConfig } = require('../prisma/local-db.cjs');
const { createDemoFileJournal } = require('../prisma/demo-local-files.cjs');
const { hashPassword, verifyPassword } = require('../dist/auth/password.js');
const { ROLES, TABLES, buildDemoPlan, createDemoCredentials, seedDemoFoundation, dayOffset, demoId, demoSignatureBytes } = require('../prisma/demo-foundation.cjs');
const database = 'medcore_test_seed_' + randomBytes(12).toString('hex');

async function counts(client, expected) {
  for (const table of ['Role', ...TABLES]) {
    const result = await client.query(`SELECT count(*)::int AS n FROM "${table}"`);
    assert.equal(result.rows[0].n, expected[table], table);
  }
}
async function verify(client, plan, credentials, key) {
  const expected = { Role: 9, ...Object.fromEntries(TABLES.map(t => [t, plan.tables[t].length])) };
  await counts(client, expected);
  const { rows: hospitals } = await client.query(`SELECT "id","name","status"::text,"timeZone" FROM "Hospital" ORDER BY "name"`);
  assert.deepEqual(hospitals, plan.tables.Hospital.map(({ id, name, status, timeZone }) => ({ id, name, status, timeZone })));
  for (const hospital of hospitals) {
    const h = hospital.id;
    const { rows: [totals] } = await client.query(`SELECT
      (SELECT count(*)::int FROM "Doctor" WHERE "hospitalId"=$1 AND active) AS doctors,
      (SELECT count(*)::int FROM "Patient" WHERE "hospitalId"=$1 AND "deletedAt" IS NULL) AS patients,
      (SELECT count(*)::int FROM "Bed" WHERE "hospitalId"=$1 AND active) AS beds,
      (SELECT count(*)::int FROM "Department" WHERE "hospitalId"=$1 AND active) AS departments,
      (SELECT count(*)::int FROM "Appointment" WHERE "hospitalId"=$1 AND ("startsAt" AT TIME ZONE 'Asia/Kolkata')::date<$2::date) AS history,
      (SELECT count(DISTINCT ("startsAt" AT TIME ZONE 'Asia/Kolkata')::date)::int FROM "Appointment" WHERE "hospitalId"=$1 AND ("startsAt" AT TIME ZONE 'Asia/Kolkata')::date<$2::date) AS days,
      (SELECT count(*)::int FROM "Appointment" WHERE "hospitalId"=$1 AND "startsAt">clock_timestamp() AND status IN ('PENDING','CONFIRMED')) AS upcoming`, [h, plan.day]);
    assert.deepEqual(totals, { doctors: 4, patients: 15, beds: 6, departments: 4, history: 28, days: 14, upcoming: 4 });
    const { rows: dates } = await client.query(`SELECT DISTINCT to_char("startsAt" AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS day FROM "Appointment" WHERE "hospitalId"=$1 AND ("startsAt" AT TIME ZONE 'Asia/Kolkata')::date<$2::date ORDER BY day`, [h, plan.day]);
    assert.deepEqual(dates.map(r => r.day), Array.from({ length: 14 }, (_, i) => dayOffset(plan.day, i - 14)));
    const { rows: roles } = await client.query(`SELECT DISTINCT u."roleCode"::text AS role FROM "User" u JOIN "HospitalMembership" m ON m."userId"=u.id WHERE m."hospitalId"=$1 AND u.active ORDER BY role`, [h]);
    assert.deepEqual(roles.map(r => r.role), ROLES.filter(r => r !== 'SUPER_ADMIN').sort());
  }
  const { rows: accounts } = await client.query(`SELECT u.id,u.email,u."roleCode"::text AS role,u."passwordHash",u.active,u."emailVerifiedAt" IS NOT NULL AS verified,m."hospitalId",d.id AS "doctorId",p."patientId" FROM "User" u LEFT JOIN "HospitalMembership" m ON m."userId"=u.id LEFT JOIN "Doctor" d ON d."userId"=u.id AND d."hospitalId"=m."hospitalId" LEFT JOIN "PatientAccount" p ON p."userId"=u.id AND p."hospitalId"=m."hospitalId"`);
  for (const c of credentials) {
    const a = accounts.find(r => r.id === c.id);
    assert.ok(a && a.email === c.email && a.role === c.role && a.active && a.verified && a.hospitalId === c.hospitalId);
    assert.equal(Boolean(a.doctorId), c.role === 'DOCTOR');
    assert.equal(Boolean(a.patientId), c.role === 'PATIENT');
    assert.ok(a.passwordHash === c.hash && await verifyPassword(c.password, a.passwordHash), 'Bcrypt password verification failed');
  }
  const { rows: [integrity] } = await client.query(`SELECT
    (SELECT count(*)::int FROM "Doctor" d JOIN "DoctorDepartment" dd ON dd."hospitalId"=d."hospitalId" AND dd."doctorId"=d.id JOIN "StaffDepartment" sd ON sd."hospitalId"=d."hospitalId" AND sd."userId"=d."userId" AND sd."departmentId"=dd."departmentId") AS "doctorLinks",
    (SELECT count(*)::int FROM "Appointment" a JOIN "AppointmentSlot" s ON s."hospitalId"=a."hospitalId" AND s.id=a."slotId" AND s."doctorId"=a."doctorId" AND s."departmentId"=a."departmentId" AND s."startsAt"=a."startsAt" AND s."endsAt"=a."endsAt") AS slots,
    (SELECT count(*)::int FROM "MedicalRecord" r JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a.id=r."appointmentId" AND a."doctorId"=r."doctorId" AND a."patientId"=r."patientId" WHERE a.status='COMPLETED') AS records,
    (SELECT count(*)::int FROM "MedicineBatch" b WHERE b.quantity=(SELECT sum(s."quantityDelta") FROM "StockMovement" s WHERE s."hospitalId"=b."hospitalId" AND s."batchId"=b.id)) AS "balancedStock",
    (SELECT count(*)::int FROM "MedicineBatch" WHERE "expiresOn"<CURRENT_DATE) AS expired,
    (SELECT count(*)::int FROM "MedicineBatch" WHERE quarantined) AS quarantined,
    (SELECT count(*)::int FROM "HospitalMembership" WHERE "labApprovalAllowed") AS approvers,
    (SELECT count(*)::int FROM "MedicalRecord" WHERE "releasedAt" IS NOT NULL) AS released`);
  assert.deepEqual(integrity, { doctorLinks: 8, slots: 64, records: 44, balancedStock: 8, expired: 2, quarantined: 2, approvers: 2, released: plan.tables.MedicalRecord.filter(r => r.releasedAt).length });
  const { rows: notes } = await client.query(`SELECT n.id,n."noteCiphertext",pgp_sym_decrypt(n."noteCiphertext",$1::text) AS note FROM "ClinicalNote" n`, [key]);
  assert.equal(notes.length, 46);
  for (const note of notes) {
    assert.equal(note.note, plan.tables.ClinicalNote.find(n => n.id === note.id).noteCiphertext);
    assert.ok(Buffer.isBuffer(note.noteCiphertext) && !note.noteCiphertext.includes(Buffer.from(note.note)));
  }
  const { rows: reminders } = await client.query(`SELECT a.id,count(r."leadMinutes")::int AS n FROM "Appointment" a JOIN "AppointmentReminder" r ON r."hospitalId"=a."hospitalId" AND r."appointmentId"=a.id GROUP BY a.id`);
  // Tomorrow's 24h reminder may already be past; the real DB trigger must create every remaining future intent.
  const { rows: [missing] } = await client.query(`SELECT count(*)::int AS n FROM "Appointment" a CROSS JOIN (VALUES (60),(1440)) AS lead(minutes) WHERE a.status IN ('PENDING','CONFIRMED') AND a."startsAt"-lead.minutes*interval '1 minute'>clock_timestamp() AND NOT EXISTS(SELECT 1 FROM "AppointmentReminder" r WHERE r."hospitalId"=a."hospitalId" AND r."appointmentId"=a.id AND r."leadMinutes"=lead.minutes AND r."scheduleVersion"=a.version AND r."dueAt"=a."startsAt"-lead.minutes*interval '1 minute')`);
  assert.equal(missing.n, 0);
  assert.equal(reminders.length, 8);
  return expected;
}
/** Verify database invariants AND the actual compiled read-side services.
 * The adapter binds tagged-template values via pg; it exposes no write method.
 * Only internal application SELECT/WITH statements can reach the disposable database. */
async function verifyOperationalFixtures(client, plan, key, storage, attachmentRoot) {
  const { roleGrants } = require('../dist/auth/role-grants.js');
  const { readLabReport } = require('../dist/laboratory/report-service.js');
  const { invoiceDetail } = require('../dist/billing/invoice-service.js');
  const { listClaims, listPatientClaims } = require('../dist/billing/insurance-service.js');
  const { listNotifications, readNotificationDetail } = require('../dist/notifications/inbox-service.js');
  const { eventId, currentPublishedRecipient } = require('../dist/notifications/notification-publisher.js');
  const { listPrescriptions, readPrescriptionDocument, searchMedicines } = require('../dist/prescriptions/prescription-service.js');
  const { listStays } = require('../dist/wards/admission-service.js');
  const { listFacilities } = require('../dist/wards/facility-service.js');
  const { signatureFile } = require('../dist/prescriptions/prescription-policy.js');
  const { paise, decimal } = require('../dist/billing/invoice-policy.js');
  const t = plan.tables;
  const exactCounts = { LabOrder: 6, LabOrderTest: 6, LabResult: 4, LabApproval: 2, Invoice: 8, InvoiceItem: 14, Payment: 4, InsuranceClaim: 4, Notification: 12, NotificationDelivery: 12, Attachment: 4, Prescription: 6, PrescriptionItem: 6, Dispense: 4, DispenseItem: 2, StockMovement: 10, BedAllocation: 4, PatientCareAssignment: 2 };
  for (const [table, count] of Object.entries(exactCounts)) assert.equal(t[table].length, count);
  for (const [table, column] of [['Prescription', 'snapshotCiphertext'], ['PrescriptionItem', 'instructionsCiphertext'], ['LabResult', 'valueCiphertext'], ['LabApproval', 'reasonCiphertext'], ['InsuranceClaim', 'policyNumberCiphertext']]) {
    const { rows } = await client.query(`SELECT id,"${column}" AS ciphertext,pgp_sym_decrypt("${column}",$1::text) AS plaintext FROM "${table}"`, [key]);
    assert.equal(rows.length, exactCounts[table]);
    for (const row of rows) {
      assert.ok(Buffer.isBuffer(row.ciphertext) && !row.ciphertext.includes(Buffer.from(row.plaintext)));
      assert.equal(row.plaintext, t[table].find(r => r.id === row.id)[column]);
    }
  }
  const { rows: ledger } = await client.query(`SELECT i.id,i."hospitalId",i.status::text,i.total::text,i."issuedAt",(SELECT sum(l.amount)::numeric(14,2)::text FROM "InvoiceItem" l WHERE l."hospitalId"=i."hospitalId" AND l."invoiceId"=i.id) AS lines,coalesce((SELECT sum(p.amount) FROM "Payment" p WHERE p."hospitalId"=i."hospitalId" AND p."invoiceId"=i.id AND p.status='SUCCEEDED'),0)::numeric(14,2)::text AS paid FROM "Invoice" i`);
  assert.equal(ledger.length, 8);
  for (const row of ledger) {
    const expected = t.Invoice.find(i => i.id === row.id);
    assert.ok(expected && expected.hospitalId === row.hospitalId && expected.total === row.total && expected.status === row.status);
    assert.equal(row.lines, row.total);
    assert.equal(row.paid, row.status === 'PAID' ? row.total : row.status === 'PARTIALLY_PAID' ? '200.00' : '0.00');
    assert.equal(Boolean(row.issuedAt), row.status !== 'DRAFT');
  }
  const { rows: [integrity] } = await client.query(`SELECT
    (SELECT count(*)::int FROM "InvoiceItem" l JOIN "Invoice" i ON i."hospitalId"=l."hospitalId" AND i.id=l."invoiceId" JOIN "Appointment" a ON a."hospitalId"=i."hospitalId" AND a.id=i."appointmentId" JOIN "Doctor" d ON d."hospitalId"=a."hospitalId" AND d.id=a."doctorId" WHERE l.source='CONSULTATION' AND l."sourceId"=a.id AND l.quantity=1 AND l."unitPrice"=d."consultationFee") AS consultations,
    (SELECT count(*)::int FROM "InvoiceItem" l JOIN "Invoice" i ON i."hospitalId"=l."hospitalId" AND i.id=l."invoiceId" JOIN "LabOrderTest" t ON t."hospitalId"=l."hospitalId" AND t.id=l."sourceId" JOIN "LabOrder" o ON o."hospitalId"=t."hospitalId" AND o.id=t."orderId" JOIN "MedicalRecord" r ON r."hospitalId"=o."hospitalId" AND r.id=o."medicalRecordId" WHERE l.source='LAB' AND o.status='APPROVED' AND r."appointmentId"=i."appointmentId" AND r."patientId"=i."patientId" AND l.quantity=1 AND l."unitPrice"=t.charge) AS labcharges,
    (SELECT count(*)::int FROM "Payment" p JOIN "Invoice" i ON i."hospitalId"=p."hospitalId" AND i.id=p."invoiceId" JOIN "User" u ON u.id=p."recordedById" JOIN "HospitalMembership" m ON m."hospitalId"=p."hospitalId" AND m."userId"=u.id WHERE p.method='CASH' AND p.status='SUCCEEDED' AND p."providerReference" IS NULL AND p."confirmedAt"=p."createdAt" AND p."confirmedAt">=i."issuedAt" AND u."roleCode"='ACCOUNTANT') AS cash,
    (SELECT count(*)::int FROM "Payment" WHERE "reconciledAt" IS NOT NULL AND "reconciledById"="recordedById" AND "reconciledAt">="confirmedAt") AS reconciled,
    (SELECT count(*)::int FROM "LabApproval" l JOIN "LabOrder" o ON o."hospitalId"=l."hospitalId" AND o.id=l."orderId" JOIN "HospitalMembership" m ON m."hospitalId"=l."hospitalId" AND m."userId"=l."reviewedById" WHERE l.approved AND o.status='APPROVED' AND o."approvedAt"=l."createdAt" AND m."labApprovalAllowed" AND l."reviewedById"<>o."collectedById") AS approvals,
    (SELECT count(*)::int FROM "NotificationDelivery" WHERE channel='IN_APP' AND status='SENT' AND attempts=1 AND "providerReference" IS NULL AND "sentAt" IS NOT NULL) AS inbox,
    (SELECT count(*)::int FROM "PaymentEvent") AS "providerEvents",
    (SELECT count(*)::int FROM "AuditLog") AS "fabricatedAudits"`);
  assert.deepEqual(integrity, { consultations: 8, labcharges: 2, cash: 4, reconciled: 2, approvals: 2, inbox: 12, providerEvents: 0, fabricatedAudits: 0 });
  console.log('PASS exact invoice lines, confirmed fictional cash ledger, independent lab approvals, no provider events or fabricated audits');
  const { rows: [clinical] } = await client.query(`SELECT
    (SELECT count(*)::int FROM "Appointment" WHERE emergency AND status='IN_PROGRESS' AND "slotId" IS NULL) AS "activeVisits",
    (SELECT count(*)::int FROM "BedAllocation" b JOIN "Appointment" a ON a."hospitalId"=b."hospitalId" AND a.id=b."appointmentId" AND a."patientId"=b."patientId" WHERE a.status='IN_PROGRESS' AND b."dischargedAt" IS NULL AND medcore_has_ward_care(b."hospitalId",b."patientId",b."admittedById",a.id)) AS "activeStays",
    (SELECT count(*)::int FROM "BedAllocation" b JOIN "Appointment" a ON a."hospitalId"=b."hospitalId" AND a.id=b."appointmentId" AND a."patientId"=b."patientId" WHERE a.status='COMPLETED' AND b."dischargedAt">b."admittedAt" AND b."dischargedById"=b."admittedById") AS "closedStays",
    (SELECT count(*)::int FROM "Prescription" s JOIN "Attachment" f ON f."hospitalId"=s."hospitalId" AND f.id=s."signatureAttachmentId" JOIN "MedicalRecord" r ON r."hospitalId"=s."hospitalId" AND r.id=s."medicalRecordId" JOIN "Doctor" d ON d."hospitalId"=r."hospitalId" AND d.id=r."doctorId" WHERE f."uploadedById"=d."userId" AND f.status='AVAILABLE' AND s."signedAt"=s."issuedAt" AND s."signedAt"<=r."releasedAt") AS signed,
    (SELECT count(*)::int FROM "DispenseItem" di JOIN "Dispense" d ON d."hospitalId"=di."hospitalId" AND d.id=di."dispenseId" JOIN "Prescription" p ON p."hospitalId"=d."hospitalId" AND p.id=d."prescriptionId" JOIN "PrescriptionItem" pi ON pi."hospitalId"=di."hospitalId" AND pi.id=di."prescriptionItemId" AND pi."prescriptionId"=p.id JOIN "MedicineBatch" b ON b."hospitalId"=di."hospitalId" AND b.id=di."batchId" AND b."medicineId"=pi."medicineId" JOIN "StockMovement" m ON m."hospitalId"=di."hospitalId" AND m."dispenseItemId"=di.id AND m."batchId"=b.id WHERE p."fulfillmentStatus"='FULFILLED' AND d."verifiedAt">=p."signedAt" AND d."fulfilledAt">=d."verifiedAt" AND b."receivedAt"<=d."fulfilledAt" AND NOT b.quarantined AND b."expiresOn">=(d."fulfilledAt" AT TIME ZONE 'Asia/Kolkata')::date AND b."manufacturedOn"<=(d."fulfilledAt" AT TIME ZONE 'Asia/Kolkata')::date AND di.quantity=6 AND m."quantityDelta"=-di.quantity AND m.reason='DISPENSE' AND m."actorId"=d."pharmacistId" AND di."unitPrice"=b.mrp) AS dispensed,
    (SELECT count(*)::int FROM "InvoiceItem" l JOIN "Invoice" i ON i."hospitalId"=l."hospitalId" AND i.id=l."invoiceId" JOIN "DispenseItem" di ON di."hospitalId"=l."hospitalId" AND di.id=l."sourceId" JOIN "Dispense" d ON d."hospitalId"=di."hospitalId" AND d.id=di."dispenseId" JOIN "Prescription" s ON s."hospitalId"=d."hospitalId" AND s.id=d."prescriptionId" JOIN "MedicalRecord" r ON r."hospitalId"=s."hospitalId" AND r.id=s."medicalRecordId" WHERE l.source='PHARMACY' AND r."appointmentId"=i."appointmentId" AND r."patientId"=i."patientId" AND l.quantity=di.quantity AND l."unitPrice"=di."unitPrice" AND l.amount=48.00) AS "pharmacyCharges",
    (SELECT count(*)::int FROM "InvoiceItem" l JOIN "Invoice" i ON i."hospitalId"=l."hospitalId" AND i.id=l."invoiceId" JOIN "BedAllocation" b ON b."hospitalId"=l."hospitalId" AND b.id=l."sourceId" AND b."appointmentId"=i."appointmentId" AND b."patientId"=i."patientId" WHERE l.source='ROOM' AND b."dischargedAt" IS NOT NULL AND l.quantity=1 AND l."unitPrice"=b."chargePerDay" AND l.amount=450.50) AS "roomCharges"`);
  assert.deepEqual(clinical, { activeVisits: 2, activeStays: 2, closedStays: 2, signed: 6, dispensed: 2, pharmacyCharges: 2, roomCharges: 2 });
  for (const a of t.Attachment) {
    const bytes = demoSignatureBytes();
    assert.ok(signatureFile({ originalname: a.fileName, mimetype: a.mimeType, size: bytes.length, buffer: bytes }));
    assert.deepEqual(await storage.read(a, key, a.sha256), bytes);
    const encrypted = readFileSync(join(attachmentRoot, a.hospitalId, `${a.id}.bin`));
    assert.equal(encrypted.length, bytes.length + 29);
    assert.equal(encrypted.includes(bytes), false);
  }
  console.log('PASS signed snapshots, encrypted private signature files, eligible stock deduction, active/closed bed stays and source-linked pharmacy and room charges');


  function actor(tenant, account) {
    const a = plan.accounts.find(a => a.email === `demo.${tenant}.${account}@example.invalid`);
    assert.ok(a);
    const membership = t.HospitalMembership.find(m => m.hospitalId === a.hospitalId && m.userId === a.id);
    assert.ok(membership);
    return { ...a, active: true, emailVerified: true, permissions: roleGrants(a.role, membership.labApprovalAllowed), doctorId: t.Doctor.find(d => d.userId === a.id)?.id ?? null, patientId: t.PatientAccount.find(p => p.userId === a.id)?.patientId ?? null };
  }
  const tx = Object.freeze({ $queryRaw: async (strings, ...values) => {
    assert.ok(Array.isArray(strings) && Object.isFrozen(strings) && strings.length === values.length + 1);
    const sql = strings.reduce((text, part, i) => text + (i === 0 ? '' : '$' + i) + part, '');
    assert.match(sql.trim(), /^(SELECT|WITH)\b/i);
    return (await client.query(sql, values)).rows;
  } });
  await client.query('BEGIN');
  try {
    for (const tenant of ['a', 'b']) {
      const patient = actor(tenant, 'patient'), doctor = actor(tenant, 'doctor1'), lab = actor(tenant, 'lab'), accountant = actor(tenant, 'accounts');
      const foreign = actor(tenant === 'a' ? 'b' : 'a', 'patient');
      const pharmacist = actor(tenant, 'pharmacy'), nurse = actor(tenant, 'nurse'), admin = actor(tenant, 'admin'), wardDoctor = actor(tenant, 'doctor3');
      const foreignNurse = actor(tenant === 'a' ? 'b' : 'a', 'nurse');
      const query = { page: 1, limit: 20 };
      const fulfilledId = demoId(`${tenant}:rx:0`), pendingId = demoId(`${tenant}:rx:15`), verifiedId = demoId(`${tenant}:rx:8`);
      const queue = await listPrescriptions(tx, pharmacist, { ...query, pharmacyView: 'queue' }, key);
      assert.deepEqual(queue.data.map(r => [r.id, r.fulfillmentStatus]).sort(), [[pendingId, 'PENDING'], [verifiedId, 'VERIFIED']].sort());
      const history = await listPrescriptions(tx, pharmacist, { ...query, pharmacyView: 'history' }, key);
      assert.equal(history.data.length, 1); assert.equal(history.data[0].id, fulfilledId); assert.ok(history.data[0].fulfilledAt);
      const own = await listPrescriptions(tx, patient, query, key);
      assert.deepEqual(own.data.map(r => r.id).sort(), [fulfilledId, pendingId].sort());
      assert.ok(own.data.every(r => r.pdfAvailable && r.items.length === 1 && r.items[0].authorizedQuantity === 6));
      for (const id of [fulfilledId, pendingId]) {
        const document = await readPrescriptionDocument(tx, patient, id, key, storage);
        assert.deepEqual(document.document, JSON.parse(t.Prescription.find(r => r.id === id).snapshotCiphertext));
        assert.deepEqual(document.signature, demoSignatureBytes());
        await assert.rejects(readPrescriptionDocument(tx, foreign, id, key, storage), e => e.status === 404);
      }
      await assert.rejects(readPrescriptionDocument(tx, patient, verifiedId, key, storage), e => e.status === 404);
      const medicines = await searchMedicines(tx, pharmacist, { ...query, search: '' });
      assert.deepEqual(medicines.data.map(m => [m.form, m.availableQuantity]).sort(), [['TABLET',74], ['SYRUP',3], ['CAPSULE',0], ['TOPICAL',0]].sort());
      const stayQuery = { ...query, wardId: null, bedId: null, active: null };
      const stays = await listStays(tx, nurse, stayQuery);
      assert.equal(stays.data.length, 2);
      const active = stays.data.find(r => r.id === demoId(demoId(`${tenant}:live-ward`) + ':stay'));
      const closed = stays.data.find(r => r.id === demoId(`${tenant}:closed-stay`));
      assert.ok(active && active.canDischarge && active.dischargedAt === null && active.roomChargeTotal === null);
      assert.ok(closed && !closed.canDischarge && closed.billableDays === 1 && closed.roomChargeTotal === '450.50');
      const wards = await listFacilities(tx, nurse, 'WARD', { ...query, search: '', parentId: null });
      assert.equal(wards.data.length, 1); assert.equal(wards.data[0].activeBeds, 6); assert.equal(wards.data[0].occupiedBeds, 1);
      const administrative = await listStays(tx, admin, stayQuery);
      assert.equal(administrative.data.length, 2); assert.ok(administrative.data.every(r => r.patientId === null && r.patientName === null && !r.canDischarge));
      const treating = await listStays(tx, wardDoctor, stayQuery);
      assert.equal(treating.data.length, 1); assert.equal(treating.data[0].id, active.id);
      assert.equal((await listStays(tx, foreignNurse, { ...stayQuery, id: active.id })).data.length, 0);
      const approved = demoId(`${tenant}:order:0`), pending = demoId(`${tenant}:order:1`), ordered = demoId(`${tenant}:order:2`);
      const report = await readLabReport(tx, patient, approved, key, true);
      assert.equal(report.status, 'APPROVED'); assert.equal(report.patientId, patient.patientId); assert.equal(report.revision, 1);
      assert.equal(report.results.length, 1); assert.equal(report.results[0].value, '1.5000'); assert.equal(report.results[0].abnormal, false);
      assert.equal((await readLabReport(tx, doctor, approved, key, true)).id, approved);
      const waiting = await readLabReport(tx, lab, pending, key);
      assert.equal(waiting.status, 'PENDING_APPROVAL'); assert.equal(waiting.results[0].value, '2.5000'); assert.equal(waiting.results[0].abnormal, true);
      const unsampled = await readLabReport(tx, lab, ordered, key);
      assert.equal(unsampled.status, 'ORDERED'); assert.equal(unsampled.revision, 0); assert.deepEqual(unsampled.results, []);
      await assert.rejects(readLabReport(tx, patient, pending, key, true), e => e.status === 404);
      await assert.rejects(readLabReport(tx, foreign, approved, key, true), e => e.status === 404);
      for (const [n, outstanding] of [[0, '0.00'], [15, '700.00'], [8, '300.00'], [6, '0.00']]) {
        const id = demoId(`${tenant}:invoice:${n}`), expected = t.Invoice.find(i => i.id === id);
        const invoice = await invoiceDetail(tx, accountant, id);
        assert.equal(invoice.status, expected.status); assert.equal(invoice.total, expected.total); assert.equal(invoice.outstanding, outstanding);
        assert.equal(decimal(invoice.items.reduce((sum, line) => sum + paise(line.amount), 0n)), expected.total);
        if (n === 0 || n === 15) assert.equal((await invoiceDetail(tx, patient, id)).id, id);
        else await assert.rejects(invoiceDetail(tx, patient, id), e => e.status === 404);
        await assert.rejects(invoiceDetail(tx, foreign, id), e => e.status === 404);
      }
      const claims = await listClaims(tx, accountant, {}, key);
      assert.equal(claims.data.length, 2);
      const submitted = claims.data.find(c => c.status === 'SUBMITTED'), accepted = claims.data.find(c => c.status === 'APPROVED');
      assert.ok(submitted && accepted);
      assert.equal(submitted.policyNumber, `FICTIONAL-${tenant.toUpperCase()}-15`); assert.equal(submitted.outstanding, '700.00');
      assert.equal(accepted.approvedAmount, '150.00'); assert.equal(accepted.outstanding, '300.00'); // Approval is not a payment.
      const ownClaims = await listPatientClaims(tx, patient, {});
      assert.equal(ownClaims.data.length, 1); assert.equal(ownClaims.data[0].id, submitted.id); assert.ok(!Object.hasOwn(ownClaims.data[0], 'policyNumber'));
      for (const recipient of [patient, doctor]) {
        const expected = t.Notification.filter(n => n.userId === recipient.id);
        const inbox = await listNotifications(tx, recipient, {});
        assert.equal(inbox.data.length, expected.length);
        assert.equal(inbox.unreadCount, expected.filter(n => !n.readAt).length);
        for (const n of expected) {
          assert.equal(n.id, eventId(n.type, n.hospitalId, n.linkedEntityId, n.userId));
          assert.ok(await currentPublishedRecipient(tx, n.type, n.hospitalId, n.linkedEntityId, n.userId));
          assert.ok(inbox.data.some(item => item.id === n.id));
          const detail = await readNotificationDetail(tx, recipient, n.id, {});
          assert.equal(detail.notification.id, n.id); assert.equal(detail.deliveries.length, 1); assert.equal(detail.deliveries[0].channel, 'IN_APP');
          await assert.rejects(readNotificationDetail(tx, foreign, n.id, {}), e => e.status === 404);
        }
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
  console.log('PASS real prescriptions, private signature reads, pharmacy queues, ward views, lab, billing, claims and inbox services: correct scoped projections and cross-hospital denial');
}
async function main() {
  let admin, client, attachmentRoot, credentialRoot, created = false, stage = 'local configuration';
  try {
    assert.equal(process.env.NODE_ENV, 'development');
    assert.equal(process.argv.length, 2);
    assert.match(database, /^medcore_test_seed_[0-9a-f]{24}$/);
    const { owner } = localConfig();
    admin = new Client({ connectionString: owner.toString(), connectionTimeoutMillis: 5000 });
    await admin.connect();
    assert.deepEqual((await admin.query('SELECT current_database() AS db,current_user AS username')).rows[0], { db: 'medcore', username: 'medcore' });
    stage = 'disposable database creation';
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    created = true;
    console.log(`Disposable demo-seed database created: ${database}`);
    owner.pathname = '/' + database;
    client = new Client({ connectionString: owner.toString(), connectionTimeoutMillis: 5000 });
    await client.connect();
    assert.deepEqual((await client.query('SELECT current_database() AS db,current_user AS username')).rows[0], { db: database, username: 'medcore' });
    const migrationRoot = resolve(__dirname, '../prisma/migrations');
    const migrations = readdirSync(migrationRoot, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
    assert.equal(migrations.length, 9);
    for (const migration of migrations) await client.query(readFileSync(resolve(migrationRoot, migration, 'migration.sql'), 'utf8'));
    console.log('PASS all nine migrations applied');
    stage = 'seed plan and generated credentials';
    const now = (await client.query('SELECT clock_timestamp() AS now')).rows[0].now;
    const plan = buildDemoPlan(now), key = randomBytes(32).toString('hex');
    attachmentRoot = mkdtempSync(join(tmpdir(), 'medcore-seed-'));
    const storage = new LocalAttachmentStorage(attachmentRoot);
    const credentials = await createDemoCredentials(plan, hashPassword);
    assert.equal(credentials.length, 25);
    assert.equal(new Set(credentials.map(c => c.password)).size, 25);
    stage = 'normal database refusal';
    await assert.rejects(seedDemoFoundation(admin, 'medcore', plan, credentials, key, storage));
    console.log('PASS normal local database is refused');
    stage = 'atomic rollback on invalid relationship';
    const bad = buildDemoPlan(now);
    bad.tables.PatientAccount[0].patientId = randomUUID();
    await assert.rejects(seedDemoFoundation(client, database, bad, credentials, key, storage), error => error.code === '23503');
    await counts(client, Object.fromEntries(['Role', ...TABLES].map(t => [t, 0])));
    console.log('PASS invalid relationship rolls back the entire seed');
    stage = 'late cross-tenant notification rollback';
    const crossTenant = buildDemoPlan(now);
    crossTenant.tables.NotificationDelivery.at(-1).hospitalId = crossTenant.tables.Hospital[0].id;
    await assert.rejects(seedDemoFoundation(client, database, crossTenant, credentials, key, storage), error => error.code === '23514');
    await counts(client, Object.fromEntries(['Role', ...TABLES].map(t => [t, 0])));
    console.log('PASS late cross-tenant delivery rejected; all foundation and operational rows rolled back');
    stage = 'private storage failure rollback';
    await assert.rejects(seedDemoFoundation(client, database, plan, credentials, key, { write: async () => { throw Object.assign(new Error('Test storage refusal'), { code: 'TEST_STORAGE_REFUSAL' }); } }), e => e.code === 'TEST_STORAGE_REFUSAL');
    await counts(client, Object.fromEntries(['Role', ...TABLES].map(t => [t, 0])));
    assert.deepEqual(readdirSync(attachmentRoot), []);
    console.log('PASS storage refusal rolls back the entire seed; no normal attachment storage touched');
    stage = 'journaled files and credential rollback';
    credentialRoot = mkdtempSync(join(tmpdir(), 'medcore-seed-access-'));
    const credentialFile = join(credentialRoot, 'demo-credentials.dpapi');
    // Windows verifies the actual DPAPI round trip. A non-Windows disposable test uses
    // only a one-way digest test double; the permanent CLI is deliberately Windows-only.
    const fileJournal = () => createDemoFileJournal({ attachmentRoot, credentialFile, storage, plan, credentials, key,
      ...(process.platform === 'win32' ? {} : { protect: json => 'TEST-ONLY-' + createHash('sha256').update(json).digest('hex') }) });
    function assertNoPlaintextCredentials() {
      const encrypted = readFileSync(credentialFile, 'utf8');
      assert.ok(process.platform === 'win32' ? /^01000000d08c9ddf[0-9a-f]+\s*$/i.test(encrypted) : encrypted.startsWith('TEST-ONLY-'));
      assert.ok(credentials.every(c => !encrypted.includes(c.password) && !encrypted.includes(c.email) && !encrypted.includes(c.hash)));
      return encrypted;
    }
    const failingJournal = fileJournal();
    await failingJournal.preflight();
    await assert.rejects(seedDemoFoundation(client, database, plan, credentials, key, failingJournal, {
      rollback: failingJournal.rollback,
      prepareCommit: async () => {
        await failingJournal.prepareCommit();
        assertNoPlaintextCredentials();
        for (const a of plan.tables.Attachment) assert.ok(existsSync(join(attachmentRoot, a.hospitalId, `${a.id}.bin`)));
        throw Object.assign(new Error('Forced pre-commit rollback'), { code: 'TEST_PRECOMMIT_ROLLBACK' });
      },
    }), e => e.code === 'TEST_PRECOMMIT_ROLLBACK');
    await counts(client, Object.fromEntries(['Role', ...TABLES].map(t => [t, 0])));
    assert.ok(!existsSync(credentialFile));
    for (const a of plan.tables.Attachment) assert.ok(!existsSync(join(attachmentRoot, a.hospitalId, `${a.id}.bin`)));
    console.log('PASS confirmed rollback removed only newly created signature and credential files' + (process.platform === 'win32' ? '; Windows DPAPI round trip verified' : '; non-Windows credential test double'));
    stage = 'valid additive fictional seed';
    // Preserve a pre-existing unrelated fictional hospital, administrator and role name.
    // These sentinel rows exist only in this disposable database and are removed after comparison
    // so the prior full-database exact-count assertions still apply.
    const sentinelHospital = randomUUID(), sentinelUser = randomUUID();
    await client.query(`INSERT INTO "Role" (code,name) VALUES ('SUPER_ADMIN','Unrelated Demo Role Name')`);
    await client.query('INSERT INTO "Hospital" (id,name,"updatedAt") VALUES ($1,$2,$3)', [sentinelHospital, 'Unrelated Fictional Hospital', now]);
    await client.query(`INSERT INTO "User" (id,name,email,"roleCode","passwordHash",active,"emailVerifiedAt","updatedAt") VALUES ($1,$2,$3,'SUPER_ADMIN',$4,true,$5,$5)`, [sentinelUser,'Unrelated Fictional Administrator','unrelated-demo@example.invalid',credentials[0].hash,now]);
    async function sentinelState() {
      const { rows: [r] } = await client.query(`SELECT (SELECT to_jsonb(h) FROM "Hospital" h WHERE h.id=$1) AS hospital,(SELECT to_jsonb(u) FROM "User" u WHERE u.id=$2) AS account,(SELECT name FROM "Role" WHERE code='SUPER_ADMIN') AS role`, [sentinelHospital,sentinelUser]);
      return r;
    }
    const sentinelBefore = await sentinelState();
    const journal = fileJournal();
    await journal.preflight();
    await seedDemoFoundation(client, database, plan, credentials, key, journal, journal);
    assert.deepEqual(await sentinelState(), sentinelBefore);
    const savedCredentialFile = assertNoPlaintextCredentials();
    await assert.rejects(fileJournal().preflight(), e => e.code === 'DEMO_CREDENTIAL_FILE_EXISTS');
    assert.equal(readFileSync(credentialFile, 'utf8'), savedCredentialFile);
    console.log('PASS additive seed preserved existing hospital, user and role; protected credential file cannot be overwritten');
    await client.query('DELETE FROM "User" WHERE id=$1', [sentinelUser]);
    await client.query('DELETE FROM "Hospital" WHERE id=$1', [sentinelHospital]);
    await verify(client, plan, credentials, key);
    console.log('PASS two verified hospitals, eight doctors, 30 patients, 25 unique-password accounts covering all nine roles');
    console.log('PASS 56 historical visits across 14 days, eight upcoming visits, 46 encrypted encounter notes, 12 beds (two occupied), stock and lab catalogues');
    stage = 'operational seed projections and ledger';
    await verifyOperationalFixtures(client, plan, key, storage, attachmentRoot);
    stage = 'repeat seed refusal';
    await assert.rejects(seedDemoFoundation(client, database, plan, credentials, key, storage), error => error.code === 'DEMO_SEED_CONFLICT');
    await counts(client, { Role: 9, ...Object.fromEntries(TABLES.map(t => [t, plan.tables[t].length])) });
    const { rows: savedHashes } = await client.query('SELECT id,"passwordHash" FROM "User"');
    assert.ok(credentials.every(c => savedHashes.some(row => row.id === c.id && row.passwordHash === c.hash)), 'Repeat seed changed password hashes');
    console.log('PASS repeat seed refused without changing counts or resetting accounts');
  } catch (error) {
    // Never print query values, credentials, error detail, or clinical plaintext.
    console.error(`DEMO SEED CHECK FAILED: ${stage} (${error.code || error.name || 'Error'})`);
    process.exitCode = 1;
  } finally {
    if (client) try { await client.end(); } catch { process.exitCode = 1; }
    if (created) try {
      assert.match(database, /^medcore_test_seed_[0-9a-f]{24}$/);
      await admin.query(`DROP DATABASE "${database}"`);
      console.log('Disposable demo-seed database removed.');
    } catch { console.error('Disposable database cleanup failed; inspect only the printed test database name.'); process.exitCode = 1; }
    if (admin) try { await admin.end(); } catch { process.exitCode = 1; }
    if (attachmentRoot) try { rmSync(attachmentRoot, { recursive: true, force: true }); console.log('Disposable private signature directory removed.'); } catch { console.error('Disposable private signature cleanup failed.'); process.exitCode = 1; }
    if (credentialRoot) try { rmSync(credentialRoot, { recursive: true, force: true }); console.log('Disposable encrypted credential directory removed.'); } catch { console.error('Disposable credential cleanup failed.'); process.exitCode = 1; }
  }
  if (!process.exitCode) console.log('STEP 4.4d LOCAL DEMO SEED REGRESSION PASSED');
}
main().catch(() => { console.error('Demo seed check failed.'); process.exitCode = 1; });
