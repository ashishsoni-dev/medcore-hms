const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Client } = require('pg');
const { withLocalClient, localConfig, fail } = require('./local-db.cjs');
const { createDatabaseClient } = require('../dist/database/client.js');
const {
  encryptClinicalText,
  decryptClinicalText,
} = require('../dist/database/crypto.js');
const h1 = '10000000-0000-4000-8000-000000000001';
const h2 = '10000000-0000-4000-8000-000000000002';
const department = '30000000-0000-4000-8000-000000000011';
const address = '20000000-0000-4000-8000-000000000002';
async function expectRejected(client, label, code, action) {
  await client.query('SAVEPOINT integrity_test');
  let actual;
  try {
    await action();
  } catch (error) {
    actual = error.code;
  }
  await client.query('ROLLBACK TO SAVEPOINT integrity_test');
  await client.query('RELEASE SAVEPOINT integrity_test');
  if (actual !== code) {
    console.error(
      `FAIL ${label}: expected ${code}, got ${actual || 'no error'}`,
    );
    throw new Error('Database integrity check failed');
  }
  console.log(`PASS ${label}`);
}
async function main() {
  await withLocalClient(async (client) => {
    const counts = await client.query(
      `SELECT
      (SELECT count(*)::int FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations') AS tables,
      (SELECT count(*)::int FROM "Role") AS roles,
      (SELECT count(*)::int FROM "Hospital" WHERE "id" IN ($1,$2)) AS hospitals,
      (SELECT count(*)::int FROM "Department" WHERE "hospitalId" IN ($1,$2)) AS departments,
      (SELECT count(*)::int FROM pg_extension WHERE extname IN ('pgcrypto','btree_gist')) AS extensions`,
      [h1, h2],
    );
    assert.deepEqual(counts.rows[0], {
      tables: 60,
      roles: 9,
      hospitals: 2,
      departments: 4,
      extensions: 2,
    });
    console.log(
      'PASS migration and seed counts (60 tables, 9 roles, 2 hospitals, 4 departments, 2 extensions)',
    );
    await client.query('BEGIN');
    try {
      const doctorUser = randomUUID(),
        doctor = randomUUID(),
        patient = randomUUID(),
        patient2 = randomUUID(),
        slot = randomUUID(),
        appointment = randomUUID(),
        record = randomUUID(),
        note = randomUUID();
      const userInsert =
        'INSERT INTO "User" ("id", "name", "email", "roleCode", "updatedAt") VALUES ($1, $2, $3, $4::"RoleCode", now())';
      await client.query(userInsert, [
        doctorUser,
        'Fictional Test Doctor',
        `${doctorUser}@example.invalid`,
        'DOCTOR',
      ]);
      await client.query(
        'INSERT INTO "HospitalMembership" ("hospitalId", "userId", "updatedAt") VALUES ($1,$2,now())',
        [h1, doctorUser],
      );
      await client.query(
        `INSERT INTO "Doctor" ("id", "hospitalId", "userId", "specialisation", "updatedAt") VALUES ($1,$2,$3,'General Medicine',now())`,
        [doctor, h1, doctorUser],
      );
      await client.query(
        'INSERT INTO "DoctorDepartment" ("id", "hospitalId", "doctorId", "departmentId", "updatedAt") VALUES ($1,$2,$3,$4,now())',
        [randomUUID(), h1, doctor, department],
      );
      const patientInsert = `INSERT INTO "Patient" ("id", "hospitalId", "patientNumber", "name", "dateOfBirth", "sex", "updatedAt", "addressId") VALUES ($1,$2,$3,'Fictional Test Patient','1990-01-01','FEMALE',now(),$4)`;
      for (const id of [patient, patient2])
        await client.query(patientInsert, [id, h1, id, null]);
      const nurseUser = randomUUID(),
        ward = randomUUID(),
        foreignWard = randomUUID(),
        room = randomUUID(),
        bed = randomUUID(),
        secondBed = randomUUID();
      await client.query(userInsert, [
        nurseUser,
        'Fictional Test Nurse',
        `${nurseUser}@example.invalid`,
        'NURSE',
      ]);
      await client.query(
        'INSERT INTO "HospitalMembership" ("hospitalId","userId","updatedAt") VALUES ($1,$2,now())',
        [h1, nurseUser],
      );
      for (const [hospital, id] of [
        [h1, ward],
        [h2, foreignWard],
      ])
        await client.query(
          'INSERT INTO "Ward" ("id","hospitalId","name","updatedAt") VALUES ($1,$2,$3,now())',
          [id, hospital, 'Fictional Ward ' + id],
        );
      await client.query(
        'INSERT INTO "Room" ("id","hospitalId","wardId","name","chargePerDay","updatedAt") VALUES ($1,$2,$3,$4,450.50,now())',
        [room, h1, ward, 'Fictional Room'],
      );
      for (const id of [bed, secondBed])
        await client.query(
          'INSERT INTO "Bed" ("id","hospitalId","roomId","name","updatedAt") VALUES ($1,$2,$3,$4,now())',
          [id, h1, room, 'Fictional Bed ' + id],
        );
      const assignment =
        'INSERT INTO "WardNurseAssignment" ("hospitalId","wardId","nurseId") VALUES ($1,$2,$3)';
      await client.query(assignment, [h1, ward, nurseUser]);
      await expectRejected(
        client,
        'cross-tenant nurse ward assignment',
        '23503',
        () => client.query(assignment, [h2, foreignWard, nurseUser]),
      );
      await expectRejected(client, 'ward assignment wrong role', '23514', () =>
        client.query(assignment, [h1, ward, doctorUser]),
      );
      await expectRejected(
        client,
        'ward assignment identity mutation',
        '23514',
        () =>
          client.query(
            'UPDATE "WardNurseAssignment" SET "nurseId"="nurseId" WHERE "wardId"=$1',
            [ward],
          ),
      );
      const allocate =
        'INSERT INTO "BedAllocation" ("id","hospitalId","bedId","patientId","admittedById","admittedAt","chargePerDay","updatedAt") VALUES ($1,$2,$3,$4,$5,now(),450.50,now())';
      const legacyStay = randomUUID();
      await client.query(allocate, [legacyStay, h1, bed, patient, nurseUser]);
      await expectRejected(client, 'overlapping bed allocation', '23P01', () =>
        client.query(allocate, [randomUUID(), h1, bed, patient2, nurseUser]),
      );
      await expectRejected(
        client,
        'overlapping patient bed allocation',
        '23P01',
        () =>
          client.query(allocate, [
            randomUUID(),
            h1,
            secondBed,
            patient,
            nurseUser,
          ]),
      );
      await expectRejected(
        client,
        'allocation daily rate immutable',
        '23514',
        () =>
          client.query(
            'UPDATE "BedAllocation" SET "chargePerDay"=1 WHERE "id"=$1',
            [legacyStay],
          ),
      );
      await expectRejected(client, 'allocation history deletion', '23514', () =>
        client.query('DELETE FROM "BedAllocation" WHERE "id"=$1', [legacyStay]),
      );
      await client.query(
        `UPDATE "BedAllocation" SET "dischargedAt"=now()+interval '1 millisecond',"dischargedById"=$2 WHERE "id"=$1`,
        [legacyStay, nurseUser],
      );
      await expectRejected(
        client,
        'allocation discharge cannot be reversed',
        '23514',
        () =>
          client.query(
            'UPDATE "BedAllocation" SET "dischargedAt"=NULL WHERE "id"=$1',
            [legacyStay],
          ),
      );

      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      console.log('PASS same-tenant relations and valid identity');
      await expectRejected(
        client,
        'cross-tenant patient address',
        '23503',
        () =>
          client.query(patientInsert, [
            randomUUID(),
            h1,
            randomUUID(),
            address,
          ]),
      );
      await expectRejected(client, 'hospital scope mutation', '23514', () =>
        client.query('UPDATE "Patient" SET "hospitalId"=$1 WHERE "id"=$2', [
          h2,
          patient,
        ]),
      );
      const invalidUser = randomUUID();
      await expectRejected(
        client,
        'staff identity without hospital',
        '23514',
        () =>
          client.query(userInsert, [
            invalidUser,
            'Fictional Invalid',
            `${invalidUser}@example.invalid`,
            'NURSE',
          ]),
      );
      await expectRejected(client, 'cross-tenant notification', '23514', () =>
        client.query(
          `INSERT INTO "Notification" ("id", "hospitalId", "userId", "type", "title", "message") VALUES ($1,$2,$3,'TEST','Test','Test')`,
          [randomUUID(), h2, doctorUser],
        ),
      );
      await client.query(
        `INSERT INTO "AppointmentSlot" ("id", "hospitalId", "doctorId", "departmentId", "startsAt", "endsAt", "updatedAt") VALUES ($1,$2,$3,$4,'2040-01-01 10:00+00','2040-01-01 10:30+00',now())`,
        [slot, h1, doctor, department],
      );
      const appointmentInsert = `INSERT INTO "Appointment" ("id", "hospitalId", "doctorId", "departmentId", "patientId", "slotId", "startsAt", "endsAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,'2040-01-01 10:00+00','2040-01-01 10:30+00',now())`;
      await client.query(appointmentInsert, [
        appointment,
        h1,
        doctor,
        department,
        patient,
        slot,
      ]);
      const reminderRows = await client.query(
        'SELECT "leadMinutes", "scheduleVersion", "dueAt" FROM "AppointmentReminder" WHERE "hospitalId"=$1 AND "appointmentId"=$2 ORDER BY "leadMinutes"',
        [h1, appointment],
      );
      assert.deepEqual(
        reminderRows.rows.map((r) => [
          r.leadMinutes,
          r.scheduleVersion,
          r.dueAt.toISOString(),
        ]),
        [
          [60, 0, '2040-01-01T09:00:00.000Z'],
          [1440, 0, '2039-12-31T10:00:00.000Z'],
        ],
      );
      await expectRejected(
        client,
        'cross-tenant reminder intent',
        '23503',
        () =>
          client.query(
            'INSERT INTO "AppointmentReminder" ("hospitalId","appointmentId","leadMinutes","scheduleVersion","dueAt") VALUES ($1,$2,60,0,now())',
            [h2, appointment],
          ),
      );
      await expectRejected(client, 'invalid reminder lead', '23514', () =>
        client.query(
          'INSERT INTO "AppointmentReminder" ("hospitalId","appointmentId","leadMinutes","scheduleVersion","dueAt") VALUES ($1,$2,15,0,now())',
          [h1, appointment],
        ),
      );
      console.log('PASS atomic reminder scheduling and exact deadlines');
      await expectRejected(
        client,
        'overlapping doctor appointment',
        '23P01',
        () =>
          client.query(appointmentInsert, [
            randomUUID(),
            h1,
            doctor,
            department,
            patient2,
            slot,
          ]),
      );
      await expectRejected(client, 'negative consultation fee', '23514', () =>
        client.query(
          'UPDATE "Department" SET "consultationFee"=-1 WHERE "id"=$1',
          [department],
        ),
      );
      await client.query(
        'INSERT INTO "MedicalRecord" ("id", "hospitalId", "patientId", "doctorId", "appointmentId", "updatedAt") VALUES ($1,$2,$3,$4,$5,now())',
        [record, h1, patient, doctor, appointment],
      );
      await client.query(
        'INSERT INTO "ClinicalNote" ("id", "hospitalId", "medicalRecordId", "authorId") VALUES ($1,$2,$3,$4)',
        [note, h1, record, doctorUser],
      );
      await expectRejected(client, 'clinical note update', '23514', () =>
        client.query('UPDATE "ClinicalNote" SET "keyVersion"=2 WHERE "id"=$1', [
          note,
        ]),
      );
      await expectRejected(client, 'clinical note deletion', '23514', () =>
        client.query('DELETE FROM "ClinicalNote" WHERE "id"=$1', [note]),
      );
      await expectRejected(client, 'medical record deletion', '23514', () =>
        client.query('DELETE FROM "MedicalRecord" WHERE "id"=$1', [record]),
      );
      await expectRejected(
        client,
        'release of incomplete record',
        '23514',
        () =>
          client.query(
            'UPDATE "MedicalRecord" SET "releasedAt"=clock_timestamp() WHERE "id"=$1',
            [record],
          ),
      );
      const history = randomUUID();
      const insertHistory = `INSERT INTO "Allergy" ("id","hospitalId","patientId","medicalRecordId",substance,"reactionCiphertext","updatedAt") VALUES ($1,$2,$3,$4,'Fictional substance',pgp_sym_encrypt('Fictional reaction','fixture-only-key'),now())`;
      await expectRejected(client, 'history without open source', '23514', () =>
        client.query(insertHistory, [history, h1, patient, record]),
      );
      await client.query(
        `UPDATE "Appointment" SET status='IN_PROGRESS' WHERE "id"=$1`,
        [appointment],
      );
      const linkedStay = randomUUID();
      const linkedInsert = `INSERT INTO "BedAllocation" ("id","hospitalId","bedId","patientId","appointmentId","admittedById","admittedAt","chargePerDay","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,now()+interval '2 milliseconds',$7,now())`;
      await expectRejected(
        client,
        'allocation visit patient mismatch',
        '23514',
        () =>
          client.query(linkedInsert, [
            linkedStay,
            h1,
            bed,
            patient2,
            appointment,
            nurseUser,
            450.5,
          ]),
      );
      await expectRejected(client, 'allocation forged room rate', '23514', () =>
        client.query(linkedInsert, [
          linkedStay,
          h1,
          bed,
          patient,
          appointment,
          nurseUser,
          1,
        ]),
      );
      await client.query(linkedInsert, [
        linkedStay,
        h1,
        bed,
        patient,
        appointment,
        nurseUser,
        450.5,
      ]);
      await expectRejected(client, 'allocation visit immutable', '23514', () =>
        client.query(
          'UPDATE "BedAllocation" SET "appointmentId"=NULL WHERE "id"=$1',
          [linkedStay],
        ),
      );
      await expectRejected(
        client,
        'allocation discharge by wrong role',
        '23514',
        () =>
          client.query(
            `UPDATE "BedAllocation" SET "dischargedAt"=now()+interval '3 milliseconds',"dischargedById"=$2 WHERE "id"=$1`,
            [linkedStay, doctorUser],
          ),
      );
      await client.query(
        `UPDATE "BedAllocation" SET "dischargedAt"=now()+interval '3 milliseconds',"dischargedById"=$2 WHERE "id"=$1`,
        [linkedStay, nurseUser],
      );
      console.log(
        'PASS linked admission and immutable room charge/discharge history',
      );
      // Existing billing constraints: independent of the application service and rolled back with these fixtures.
      const draftInvoice = randomUUID(),
        consultLine = randomUUID(),
        roomLine = randomUUID();
      const invoiceInsert = `INSERT INTO "Invoice" ("id","hospitalId","patientId","appointmentId","invoiceNumber","updatedAt") VALUES ($1,$2,$3,$4,$5,now())`;
      await expectRejected(
        client,
        'invoice patient/visit mismatch',
        '23503',
        () =>
          client.query(invoiceInsert, [
            randomUUID(),
            h1,
            patient2,
            appointment,
            'INV-' + randomUUID(),
          ]),
      );
      await expectRejected(client, 'cross-tenant invoice', '23503', () =>
        client.query(invoiceInsert, [
          randomUUID(),
          h2,
          patient,
          appointment,
          'INV-' + randomUUID(),
        ]),
      );
      await client.query(invoiceInsert, [
        draftInvoice,
        h1,
        patient,
        appointment,
        'INV-' + draftInvoice,
      ]);
      await expectRejected(
        client,
        'duplicate invoice for appointment',
        '23505',
        () =>
          client.query(invoiceInsert, [
            randomUUID(),
            h1,
            patient,
            appointment,
            'INV-' + randomUUID(),
          ]),
      );
      const lineInsert = `INSERT INTO "InvoiceItem" ("id","hospitalId","invoiceId","source","sourceId","description","quantity","unitPrice","amount","updatedAt") VALUES ($1,$2,$3,$4::"InvoiceSource",$5,'Fictional charge',$6,$7,$8,now())`;
      await expectRejected(
        client,
        'invalid invoice line arithmetic',
        '23514',
        () =>
          client.query(lineInsert, [
            consultLine,
            h1,
            draftInvoice,
            'CONSULTATION',
            appointment,
            1,
            500,
            1,
          ]),
      );
      await expectRejected(client, 'cross-tenant invoice item', '23503', () =>
        client.query(lineInsert, [
          consultLine,
          h2,
          draftInvoice,
          'CONSULTATION',
          appointment,
          1,
          500,
          500,
        ]),
      );
      await client.query(lineInsert, [
        consultLine,
        h1,
        draftInvoice,
        'CONSULTATION',
        appointment,
        1,
        500,
        500,
      ]);
      await expectRejected(
        client,
        'duplicate invoice charge source',
        '23505',
        () =>
          client.query(lineInsert, [
            randomUUID(),
            h1,
            draftInvoice,
            'CONSULTATION',
            appointment,
            1,
            500,
            500,
          ]),
      );
      await client.query(lineInsert, [
        roomLine,
        h1,
        draftInvoice,
        'ROOM',
        linkedStay,
        1,
        450.5,
        450.5,
      ]);
      await expectRejected(client, 'negative invoice total', '23514', () =>
        client.query('UPDATE "Invoice" SET total=-1 WHERE id=$1', [
          draftInvoice,
        ]),
      );
      await client.query(
        'UPDATE "Invoice" i SET total=(SELECT sum(l.amount) FROM "InvoiceItem" l WHERE l."hospitalId"=i."hospitalId" AND l."invoiceId"=i.id) WHERE i.id=$1',
        [draftInvoice],
      );
      assert.deepEqual(
        (
          await client.query(
            'SELECT total::text AS total FROM "Invoice" WHERE id=$1',
            [draftInvoice],
          )
        ).rows[0],
        { total: '950.50' },
      );
      console.log(
        'PASS native invoice uniqueness, tenant relations and exact line arithmetic',
      );

      // Verify new-write guard independently of the application service. All rows roll back.
      await client.query(
        'UPDATE "User" SET "active"=true,"emailVerifiedAt"=clock_timestamp() WHERE "id"=$1',
        [nurseUser],
      );
      const care = randomUUID(),
        medication = randomUUID();
      const medicationInsert = `INSERT INTO "MedicationAdministration" ("id","hospitalId","medicalRecordId","administeredById","prescriptionItemId","medicineName","dose","administeredAt","createdAt","noteCiphertext") VALUES ($1,$2,$3,$4,$5,'Fictional medicine','Fictional dose',statement_timestamp(),clock_timestamp(),pgp_sym_encrypt('Fictional note','fixture-only-key'))`;
      await expectRejected(
        client,
        'medication without active nurse assignment',
        '23514',
        () =>
          client.query(medicationInsert, [
            medication,
            h1,
            record,
            nurseUser,
            null,
          ]),
      );
      await client.query(
        'INSERT INTO "PatientCareAssignment" ("id","hospitalId","patientId","staffId","startsAt","updatedAt") VALUES ($1,$2,$3,$4,clock_timestamp()-interval \'1 minute\',clock_timestamp())',
        [care, h1, patient, nurseUser],
      );
      await expectRejected(client, 'medication by doctor', '23514', () =>
        client.query(medicationInsert, [
          medication,
          h1,
          record,
          doctorUser,
          null,
        ]),
      );
      await expectRejected(
        client,
        'medication cross-tenant source',
        '23514',
        () =>
          client.query(medicationInsert, [
            medication,
            h2,
            record,
            nurseUser,
            null,
          ]),
      );
      await expectRejected(
        client,
        'medication wrong prescription reference',
        '23514',
        () =>
          client.query(medicationInsert, [
            medication,
            h1,
            record,
            nurseUser,
            randomUUID(),
          ]),
      );
      await client.query(medicationInsert, [
        medication,
        h1,
        record,
        nurseUser,
        null,
      ]);
      await expectRejected(client, 'medication note update', '23514', () =>
        client.query(
          'UPDATE "MedicationAdministration" SET dose=$2 WHERE id=$1',
          [medication, 'Changed'],
        ),
      );
      await expectRejected(client, 'medication note deletion', '23514', () =>
        client.query('DELETE FROM "MedicationAdministration" WHERE id=$1', [
          medication,
        ]),
      );
      console.log(
        'PASS assigned nurse medication administration is append-only',
      );

      await expectRejected(client, 'history without source link', '23514', () =>
        client.query(insertHistory, [history, h1, patient, null]),
      );
      await expectRejected(
        client,
        'history with wrong patient source',
        '23514',
        () => client.query(insertHistory, [history, h1, patient2, record]),
      );
      await client.query(insertHistory, [history, h1, patient, record]);
      await expectRejected(client, 'history update', '23514', () =>
        client.query('UPDATE "Allergy" SET active=false WHERE "id"=$1', [
          history,
        ]),
      );
      await expectRejected(client, 'history deletion', '23514', () =>
        client.query('DELETE FROM "Allergy" WHERE "id"=$1', [history]),
      );
      const rx = randomUUID(),
        medicine = randomUUID(),
        signature = randomUUID(),
        rxItem = randomUUID();
      await client.query(
        `INSERT INTO "Attachment" ("id","hospitalId","storageKey","fileName","mimeType","sizeBytes","sha256","status","uploadedById","updatedAt") VALUES ($1,$2,$3,'signature.png','image/png',100,$4,'AVAILABLE',$5,now())`,
        [signature, h1, `${h1}/${signature}.bin`, 'a'.repeat(64), doctorUser],
      );
      await client.query(
        `INSERT INTO "Medicine" ("id","hospitalId","name","form","category","updatedAt") VALUES ($1,$2,'Fictional prescription verification medicine','TABLET','Demo',now())`,
        [medicine, h1],
      );
      await client.query(
        'SET CONSTRAINTS medcore_prescription_issue_complete DEFERRED',
      );
      await expectRejected(
        client,
        'signed prescription without staged items',
        '23514',
        () =>
          client.query(
            `INSERT INTO "Prescription" ("id","hospitalId","medicalRecordId","signatureAttachmentId","signedAt","updatedAt") VALUES ($1,$2,$3,$4,now(),now())`,
            [rx, h1, record, signature],
          ),
      );
      await client.query(
        `INSERT INTO "Prescription" ("id","hospitalId","medicalRecordId","signatureAttachmentId","updatedAt") VALUES ($1,$2,$3,$4,now())`,
        [rx, h1, record, signature],
      );
      await expectRejected(
        client,
        'unfinished prescription at constraint check',
        '23514',
        () =>
          client.query(
            'SET CONSTRAINTS medcore_prescription_issue_complete IMMEDIATE',
          ),
      );
      await expectRejected(client, 'prescription without items', '23514', () =>
        client.query(
          `UPDATE "Prescription" SET "signedAt"="issuedAt","snapshotCiphertext"=pgp_sym_encrypt('Fictional snapshot','fixture-only-key') WHERE "id"=$1`,
          [rx],
        ),
      );
      const insertRxItem = `INSERT INTO "PrescriptionItem" ("id","hospitalId","prescriptionId","medicineId","form","dosage","frequency","durationDays") VALUES ($1,$2,$3,$4,'TABLET','Fictional dose','BD',5)`;
      await client.query(insertRxItem, [rxItem, h1, rx, medicine]);
      await expectRejected(
        client,
        'prescription without encrypted snapshot',
        '23514',
        () =>
          client.query(
            `UPDATE "Prescription" SET "signedAt"="issuedAt" WHERE "id"=$1`,
            [rx],
          ),
      );
      await client.query(
        `UPDATE "Prescription" SET "signedAt"="issuedAt","snapshotCiphertext"=pgp_sym_encrypt('Fictional snapshot','fixture-only-key') WHERE "id"=$1`,
        [rx],
      );
      await client.query(
        'SET CONSTRAINTS medcore_prescription_issue_complete IMMEDIATE',
      );
      await expectRejected(
        client,
        'signed prescription snapshot mutation',
        '23514',
        () =>
          client.query(
            `UPDATE "Prescription" SET "snapshotCiphertext"=NULL WHERE "id"=$1`,
            [rx],
          ),
      );
      await expectRejected(
        client,
        'signed prescription signature mutation',
        '23514',
        () =>
          client.query(
            `UPDATE "Prescription" SET "signatureAttachmentId"=NULL WHERE "id"=$1`,
            [rx],
          ),
      );
      await expectRejected(
        client,
        'signed prescription item addition',
        '23514',
        () => client.query(insertRxItem, [randomUUID(), h1, rx, medicine]),
      );
      await expectRejected(
        client,
        'signed prescription item mutation',
        '23514',
        () =>
          client.query(
            `UPDATE "PrescriptionItem" SET "durationDays"=6 WHERE "id"=$1`,
            [rxItem],
          ),
      );
      await expectRejected(
        client,
        'signed prescription item deletion',
        '23514',
        () =>
          client.query(`DELETE FROM "PrescriptionItem" WHERE "id"=$1`, [
            rxItem,
          ]),
      );
      await expectRejected(
        client,
        'signed prescription deletion',
        '23514',
        () => client.query(`DELETE FROM "Prescription" WHERE "id"=$1`, [rx]),
      );
      await client.query(
        `UPDATE "Prescription" SET "fulfillmentStatus"='VERIFIED',"updatedAt"=now() WHERE "id"=$1`,
        [rx],
      );
      console.log(
        'PASS signed document and item immutability with independent fulfillment status',
      );
      await client.query(
        `UPDATE "Appointment" SET status='COMPLETED' WHERE "id"=$1`,
        [appointment],
      );
      await client.query(
        'UPDATE "MedicalRecord" SET "releasedAt"=clock_timestamp() WHERE "id"=$1',
        [record],
      );
      await expectRejected(client, 'release cannot be reversed', '23514', () =>
        client.query(
          'UPDATE "MedicalRecord" SET "releasedAt"=NULL WHERE "id"=$1',
          [record],
        ),
      );
      await expectRejected(
        client,
        'history after encounter completion',
        '23514',
        () => client.query(insertHistory, [randomUUID(), h1, patient, record]),
      );
      await expectRejected(
        client,
        'medication after encounter completion',
        '23514',
        () =>
          client.query(medicationInsert, [
            randomUUID(),
            h1,
            record,
            nurseUser,
            null,
          ]),
      );
    } finally {
      await client.query('ROLLBACK');
    }
    console.log(
      'PASS all temporary clinical and identity test rows rolled back',
    );
  });
  const { app } = localConfig();
  const client = new Client({ connectionString: app.toString() });
  await client.connect();
  try {
    const {
      rows: [role],
    } = await client.query(`SELECT current_user AS username,
      rolsuper, rolcreatedb, rolcreaterole, rolbypassrls,
      has_schema_privilege(current_user, 'public', 'CREATE') AS create_schema_object,
      has_table_privilege(current_user, 'public."_prisma_migrations"', 'SELECT') AS migration_read,
      has_table_privilege(current_user, 'public."AuditLog"', 'DELETE') AS audit_delete,
      has_table_privilege(current_user, 'public."Patient"', 'TRUNCATE') AS patient_truncate
      FROM pg_roles WHERE rolname=current_user`);
    assert.equal(role.username, 'medcore_app');
    for (const [k, v] of Object.entries(role))
      if (k !== 'username') assert.equal(v, false, k);
    const {
      rows: [reminderPrivileges],
    } = await client.query(`SELECT
      has_table_privilege(current_user, 'public."AppointmentReminder"', 'SELECT') AS can_read,
      has_table_privilege(current_user, 'public."AppointmentReminder"', 'INSERT') AS can_insert,
      has_table_privilege(current_user, 'public."AppointmentReminder"', 'DELETE') AS can_delete,
      has_table_privilege(current_user, 'public."AppointmentReminder"', 'TRUNCATE') AS can_truncate`);
    assert.deepEqual(reminderPrivileges, {
      can_read: true,
      can_insert: true,
      can_delete: true,
      can_truncate: false,
    });
    for (const table of [
      'Allergy',
      'MedicationHistory',
      'Vaccination',
      'FamilyHistory',
      'PrescriptionItem',
      'MedicationAdministration',
    ]) {
      const {
        rows: [privileges],
      } = await client.query(
        `SELECT has_table_privilege(current_user,$1,'SELECT') AS can_read,has_table_privilege(current_user,$1,'INSERT') AS can_insert,has_table_privilege(current_user,$1,'UPDATE') AS can_update,has_table_privilege(current_user,$1,'DELETE') AS can_delete`,
        [`public."${table}"`],
      );
      assert.deepEqual(privileges, {
        can_read: true,
        can_insert: true,
        can_update: false,
        can_delete: false,
      });
    }
    const {
      rows: [allocationPrivileges],
    } = await client.query(
      `SELECT has_table_privilege(current_user,'public."BedAllocation"','SELECT') AS can_read,has_table_privilege(current_user,'public."BedAllocation"','INSERT') AS can_insert,has_table_privilege(current_user,'public."BedAllocation"','UPDATE') AS can_update,has_table_privilege(current_user,'public."BedAllocation"','DELETE') AS can_delete`,
    );
    assert.deepEqual(allocationPrivileges, {
      can_read: true,
      can_insert: true,
      can_update: true,
      can_delete: false,
    });
    console.log('PASS restricted application database privileges');
  } finally {
    await client.end();
  }
  const db = createDatabaseClient(app.toString());
  try {
    assert.equal(await db.role.count(), 9);
    const text = 'Fictional encrypted verification text';
    const key = randomBytes(32).toString('hex');
    const encrypted = await encryptClinicalText(db, text, key);
    assert.notEqual(Buffer.from(encrypted).toString('utf8'), text);
    assert.equal(await decryptClinicalText(db, encrypted, key), text);
    console.log(
      'PASS generated Prisma Client and pgcrypto encryption round trip',
    );
  } finally {
    await db.$disconnect();
  }
  console.log('All database foundation checks passed.');
}
main().catch(fail);
