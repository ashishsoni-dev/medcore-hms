const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const {
  clinicalNoteInput,
  vitalsInput,
  calculateBmi,
  recordQuery,
  openRecordInput,
  recordActor,
} = require('../dist/medical-records/record-policy.js');
const {
  readRecords,
  openRecord,
  appendClinicalNote,
  appendVitals,
} = require('../dist/medical-records/record-service.js');
const { roleGrants, ROLES } = require('../dist/auth/role-grants.js');
const hospitalId = randomUUID(),
  patientId = randomUUID(),
  doctorId = randomUUID(),
  id = randomUUID(),
  appointmentId = randomUUID(),
  userId = randomUUID(),
  other = randomUUID(),
  key = randomBytes(32).toString('hex'),
  now = new Date('2026-12-12T04:00:00.000Z'),
  context = { ip: '127.0.0.1', requestId: randomUUID() };
const actor = (role = 'DOCTOR', extra = {}) => ({
  id: userId,
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  role,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
  ...(role === 'DOCTOR'
    ? { doctorId }
    : role === 'PATIENT'
      ? { patientId }
      : {}),
  ...extra,
});
const row = {
  id,
  hospitalId,
  patientId,
  patientName: 'Fictional Patient',
  patientNumber: 'DEMO-1',
  doctorId,
  doctorName: 'Fictional Doctor',
  appointmentId,
  status: 'IN_PROGRESS',
  createdAt: now,
  releasedAt: null,
  assigned: true,
  activePatient: true,
};
const locked = [{ locked: 1 }];
function fake(answers = []) {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params });
        assert.ok(answers.length, 'Unexpected query');
        return answers.shift();
      },
      $executeRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params });
        return 1;
      },
    },
  };
}
const note = {
  chiefComplaint: 'Fictional encounter',
  confirmedDiagnosis: 'Fictional only',
  icd10Code: 'Z00.0',
  instructions: 'Illustrative text',
};
const vitals = {
  systolic: 118,
  diastolic: 76,
  pulse: 76,
  temperatureC: 36.8,
  spo2: 99,
  heightCm: 162,
  weightKg: 60,
};
const page = { page: 1, limit: 20, notesPage: 1, vitalsPage: 1 };
function summary(r = row, notes = true, vitals = true) {
  const { assigned, activePatient, ...rest } = r;
  return {
    ...rest,
    createdAt: r.createdAt.toISOString(),
    releasedAt: r.releasedAt?.toISOString() ?? null,
    canAddNotes: notes,
    canAddVitals: vitals,
    canAddHistory: notes,
    canRelease: r.status === 'COMPLETED' && !r.releasedAt && r.activePatient,
  };
}

test('clinical note validation accepts bounded multiline text and optional ICD-10, rejects empty, coercion and forged identity', () => {
  assert.deepEqual(
    clinicalNoteInput({ ...note, chiefComplaint: '  Fictional encounter\n  ' }),
    note,
  );
  for (const invalid of [
    {},
    { note: '' },
    { note: 'x'.repeat(2001) },
    { note: 'x\0y' },
    { note: null },
    { note: 1 },
    { icd10Code: 'not a code' },
    { ...note, authorId: userId },
    Object.assign(Object.create(null), note),
    {
      ...Object.fromEntries(
        [
          'chiefComplaint',
          'symptoms',
          'note',
          'instructions',
          'treatmentPlan',
          'confirmedDiagnosis',
          'differentialDiagnosis',
        ].map((k) => [k, '\u0905'.repeat(2000)]),
      ),
    },
  ])
    assert.equal(clinicalNoteInput(invalid), null);
  assert.deepEqual(openRecordInput({ appointmentId, initialNote: note }), {
    appointmentId,
    initialNote: note,
  });
  assert.equal(openRecordInput({ appointmentId, patientId }), null);
});
test('vitals validate precision, paired pressure, bounded measurements and server BMI without coercion', () => {
  assert.deepEqual(vitalsInput(vitals), vitals);
  assert.equal(calculateBmi(vitals), 22.86);
  assert.deepEqual(vitalsInput({ spo2: 0 }), { spo2: 0 });
  assert.equal(calculateBmi({ heightCm: 162 }), undefined);
  for (const invalid of [
    {},
    { bmi: 22.86 },
    { ...vitals, recordedAt: now.toISOString() },
    { systolic: 118 },
    { systolic: 50, diastolic: 70 },
    { pulse: 12.5 },
    { spo2: 100.01 },
    { heightCm: 0 },
    { weightKg: '60' },
    { temperatureC: 36.801 },
    { heightCm: 1, weightKg: 100 },
    { pulse: Infinity },
  ])
    assert.equal(vitalsInput(invalid), null);
});
test('record queries and live permission checks enforce exact detail/list parameters and approved roles', () => {
  assert.deepEqual(recordQuery({}), page);
  assert.deepEqual(
    recordQuery(
      Object.assign(Object.create(null), { recordId: id, notesPage: '2' }),
    ),
    { ...page, recordId: id, notesPage: 2 },
  );
  for (const invalid of [
    { recordId: 'bad' },
    { recordId: id, page: '1' },
    { notesPage: '1' },
    { page: '0' },
    { limit: '101' },
    { page: ['1'] },
    { hospitalId },
    { patientId },
    { search: 'secret' },
  ])
    assert.equal(recordQuery(invalid), null);
  for (const role of ROLES) {
    assert.equal(
      recordActor(actor(role), 'GET /medical-records/:patientId'),
      ['DOCTOR', 'NURSE', 'PATIENT'].includes(role),
    );
    assert.equal(
      recordActor(actor(role), 'POST /medical-records/:id/notes'),
      role === 'DOCTOR',
    );
    assert.equal(
      recordActor(actor(role), 'POST /medical-records/:id/vitals'),
      ['DOCTOR', 'NURSE'].includes(role),
    );
  }
  assert.equal(
    recordActor(
      actor('DOCTOR', { doctorId: undefined }),
      'GET /medical-records/:patientId',
    ),
    false,
  );
  assert.equal(
    recordActor(
      actor('DOCTOR', { permissions: [] }),
      'GET /medical-records/:patientId',
    ),
    false,
  );
});
test('timeline authorizes patient identity before SQL, filters tenant, historical doctor and current care before pagination', async () => {
  const f = fake([
    locked,
    [{ assigned: true }],
    [
      {
        total: 1,
        items: [{ ...row, createdAt: now.toISOString(), private: 'discard' }],
      },
    ],
  ]);
  const result = await readRecords(f.tx, actor(), patientId, page, key);
  assert.deepEqual(result.data, [summary()]);
  assert.equal(result.meta.total, 1);
  assert.match(f.calls[0].sql, /pg_advisory_xact_lock/);
  assert.match(f.calls[1].sql, /PatientCareAssignment/);
  assert.match(
    f.calls[2].sql,
    /"releasedAt" IS NOT NULL AND status='COMPLETED'/,
  );
  assert.match(f.calls[2].sql, /ORDER BY "createdAt" DESC,id/);
  assert.ok(f.calls[2].params.includes(hospitalId));
  assert.ok(f.calls[2].params.includes(doctorId));
  assert.ok(!f.calls.some((c) => c.sql.includes('pgp_sym_decrypt')));
  for (const [who, target, code] of [
    [actor('PATIENT'), other, 404],
    [actor('HOSPITAL_ADMIN'), patientId, 403],
    [actor('DOCTOR', { permissions: [] }), patientId, 403],
  ]) {
    const denied = fake();
    await assert.rejects(
      readRecords(denied.tx, who, target, page, key),
      (e) => e.status === code,
    );
    assert.equal(denied.calls.length, 0);
  }
  const absent = fake([locked, []]);
  await assert.rejects(
    readRecords(absent.tx, actor('NURSE'), patientId, page, key),
    (e) => e.status === 404,
  );
  assert.equal(absent.calls.length, 2);
});
test('detail decrypts only a visible scoped record, projects entries and independently paginates notes and vitals', async () => {
  const noteRow = {
    id: other,
    authorId: userId,
    createdAt: now,
    keyVersion: 1,
    chiefComplaint: note.chiefComplaint,
    confirmedDiagnosis: note.confirmedDiagnosis,
    icd10Code: note.icd10Code,
    instructions: note.instructions,
    symptoms: null,
    differentialDiagnosis: null,
    treatmentPlan: null,
    note: null,
  };
  const vitalRow = { id: other, recordedAt: now, bmi: 22.86, ...vitals };
  const f = fake([
    locked,
    [{ assigned: true }],
    [{ total: 1, items: [{ ...row, createdAt: now.toISOString() }] }],
    [{ notes: 1, vitals: 1 }],
    [noteRow],
    [vitalRow],
  ]);
  const result = await readRecords(
    f.tx,
    actor(),
    patientId,
    { ...page, recordId: id },
    key,
  );
  assert.deepEqual(result.data.notes.data, [
    {
      ...note,
      id: other,
      authorId: userId,
      createdAt: now.toISOString(),
      hospitalId,
      medicalRecordId: id,
    },
  ]);
  assert.deepEqual(result.data.vitals.data, [
    {
      ...vitals,
      bmi: 22.86,
      id: other,
      recordedAt: now.toISOString(),
      hospitalId,
      medicalRecordId: id,
    },
  ]);
  assert.match(f.calls[4].sql, /pgp_sym_decrypt/);
  assert.ok(f.calls[4].params.includes(key));
  assert.ok(f.calls[4].params.includes(id));
  assert.ok(!JSON.stringify(result).includes(key));
  const invisible = fake([
    locked,
    [{ assigned: false }],
    [{ total: 0, items: [] }],
  ]);
  await assert.rejects(
    readRecords(
      invisible.tx,
      actor('PATIENT'),
      patientId,
      { ...page, recordId: id },
      key,
    ),
    (e) => e.status === 404,
  );
  assert.equal(invisible.calls.length, 3);
  const invalid = fake([
    locked,
    [{ assigned: true }],
    [{ total: 1, items: [{ ...row, createdAt: now.toISOString() }] }],
  ]);
  await assert.rejects(
    readRecords(
      invalid.tx,
      actor(),
      patientId,
      { ...page, recordId: id },
      undefined,
    ),
    (e) => e.status === 503,
  );
  assert.equal(invalid.calls.length, 3);
});
test('record open is idempotent and optional initial note only writes once under patient and appointment locks', async () => {
  const f = fake([locked, [row]]);
  assert.deepEqual(
    await openRecord(f.tx, actor(), { appointmentId }, key, context),
    summary(),
  );
  assert.equal(f.calls.length, 2);
  assert.match(f.calls[1].sql, /FOR UPDATE OF p,a,r/);
  assert.ok(f.calls[1].params.includes(appointmentId));
  const prior = fake([locked, [row], [{ used: true }]]);
  await assert.rejects(
    openRecord(
      prior.tx,
      actor(),
      { appointmentId, initialNote: note },
      key,
      context,
    ),
    (e) => e.status === 409,
  );
  assert.ok(!prior.calls.some((c) => c.sql.includes('INSERT INTO')));
});
test('doctor notes encrypt every clinical field, bind the author and record and audit without plaintext or key', async () => {
  const f = fake([locked, [row], [{ createdAt: now }]]);
  const saved = await appendClinicalNote(f.tx, actor(), id, note, key, context);
  assert.equal(saved.medicalRecordId, id);
  assert.equal(saved.authorId, userId);
  assert.equal(saved.chiefComplaint, note.chiefComplaint);
  assert.match(f.calls[1].sql, /FOR UPDATE OF p,a,r/);
  assert.match(f.calls[1].sql, /PatientCareAssignment/);
  assert.match(f.calls[2].sql, /INSERT INTO "ClinicalNote"/);
  assert.equal((f.calls[2].sql.match(/pgp_sym_encrypt/g) || []).length, 8);
  assert.ok(f.calls[2].params.includes(key));
  assert.ok(f.calls[3].params.includes('CLINICAL_NOTE_ADDED'));
  assert.ok(!JSON.stringify(f.calls[3]).includes(note.chiefComplaint));
  assert.ok(!JSON.stringify(f.calls[3]).includes(key));
  for (const [who, answers, status] of [
    [actor('NURSE'), [], 403],
    [actor(), [locked, []], 404],
    [actor(), [locked, [{ ...row, status: 'COMPLETED' }]], 409],
    [actor(), [locked, [{ ...row, releasedAt: now }]], 409],
  ]) {
    const denied = fake(answers);
    await assert.rejects(
      appendClinicalNote(denied.tx, who, id, note, key, context),
      (e) => e.status === status,
    );
    assert.ok(!denied.calls.some((c) => c.sql.includes('INSERT INTO')));
  }
});
test('vital insertion uses authorized nurse/doctor, calculated BMI and server timestamp, never edits older observations', async () => {
  const f = fake([locked, [row], [{ recordedAt: now }]]);
  const saved = await appendVitals(f.tx, actor('NURSE'), id, vitals, context);
  assert.equal(saved.bmi, 22.86);
  assert.equal(saved.recordedAt, now.toISOString());
  assert.equal(saved.medicalRecordId, id);
  assert.match(f.calls[1].sql, /PatientCareAssignment/);
  assert.match(f.calls[2].sql, /INSERT INTO "Vitals"/);
  assert.ok(f.calls[2].params.includes(22.86));
  assert.ok(f.calls[3].params.includes('VITALS_RECORDED'));
  assert.ok(
    !f.calls.some((c) => /UPDATE "Vitals"|DELETE FROM "Vitals"/.test(c.sql)),
  );
  const denied = fake();
  await assert.rejects(
    appendVitals(denied.tx, actor('PATIENT'), id, vitals, context),
    (e) => e.status === 403,
  );
  assert.equal(denied.calls.length, 0);
});

const { historyInput } = require('../dist/medical-records/history-policy.js');
const {
  appendHistory,
  releaseRecord,
} = require('../dist/medical-records/record-service.js');
const allergy = {
  kind: 'ALLERGY',
  substance: 'Fictional substance',
  reaction: 'Fictional reaction',
};
const medication = {
  kind: 'MEDICATION',
  name: 'Fictional medicine',
  details: 'Fictional medication',
  startedOn: '2020-01-01',
  endedOn: '2021-01-01',
};
const vaccination = {
  kind: 'VACCINATION',
  vaccine: 'Fictional vaccine',
  date: '2021-01-01',
  batchNumber: 'DEMO',
  nextDueDate: '2030-01-01',
};
const family = {
  kind: 'FAMILY',
  condition: 'Hypertension',
  relative: 'Parent',
};
test('structured history validates all four categories, calendar order, bounds, and rejects forged identity', () => {
  for (const input of [allergy, medication, vaccination, family])
    assert.deepEqual(historyInput(input), input);
  for (const bad of [
    {},
    { ...allergy, patientId },
    { ...allergy, reaction: '\0' },
    { ...allergy, substance: 'x'.repeat(161) },
    { ...medication, endedOn: '2019-01-01' },
    { ...medication, startedOn: '2021-02-29' },
    { ...vaccination, date: '2021-2-01' },
    { ...vaccination, nextDueDate: '2020-01-01' },
    { ...family, relative: null },
    { kind: 'OTHER' },
    Object.assign(Object.create(null), allergy),
  ])
    assert.equal(historyInput(bad), null);
  assert.deepEqual(recordQuery({ recordId: id, historyPage: '2' }), {
    ...page,
    recordId: id,
    historyPage: 2,
  });
  assert.equal(recordQuery({ historyPage: '1' }), null);
  assert.equal(recordQuery({ recordId: id, historyPage: '0' }), null);
  for (const role of ROLES) {
    assert.equal(
      recordActor(actor(role), 'POST /medical-records/:id/history'),
      role === 'DOCTOR',
    );
    assert.equal(
      recordActor(actor(role), 'POST /medical-records/:id/release'),
      role === 'DOCTOR',
    );
  }
});
test('history append uses source record and patient from locked encounter, encrypts private fields and audits without plaintext', async () => {
  for (const [input, table, privateValue] of [
    [allergy, 'Allergy', allergy.reaction],
    [medication, 'MedicationHistory', medication.details],
    [vaccination, 'Vaccination', null],
    [family, 'FamilyHistory', family.condition],
  ]) {
    const dated = input.kind === 'MEDICATION' || input.kind === 'VACCINATION';
    const f = fake([
      locked,
      [row],
      ...(dated ? [[{ today: '2026-12-12' }]] : []),
      [{ createdAt: now }],
    ]);
    const saved = await appendHistory(f.tx, actor(), id, input, key, context);
    assert.equal(saved.patientId, patientId);
    assert.equal(saved.medicalRecordId, id);
    assert.equal(saved.kind, input.kind);
    assert.match(f.calls[1].sql, /FOR UPDATE OF p,a,r/);
    const insert = f.calls.find((c) =>
      c.sql.includes(`INSERT INTO "${table}"`),
    );
    assert.ok(insert);
    assert.ok(
      insert.params.includes(id) &&
        insert.params.includes(patientId) &&
        insert.params.includes(hospitalId),
    );
    if (privateValue) {
      assert.match(insert.sql, /pgp_sym_encrypt/);
      assert.ok(
        insert.params.includes(key) && insert.params.includes(privateValue),
      );
    }
    const audit = f.calls.at(-1);
    assert.ok(audit.params.includes('MEDICAL_HISTORY_ADDED'));
    assert.ok(!JSON.stringify(audit).includes(key));
    if (privateValue) assert.ok(!JSON.stringify(audit).includes(privateValue));
  }
  for (const [who, answers, status] of [
    [actor('NURSE'), [], 403],
    [actor('PATIENT'), [], 403],
    [actor(), [locked, []], 404],
    [actor(), [locked, [{ ...row, status: 'COMPLETED' }]], 409],
  ]) {
    const f = fake(answers);
    await assert.rejects(
      appendHistory(f.tx, who, id, allergy, key, context),
      (e) => e.status === status,
    );
    assert.ok(!f.calls.some((c) => c.sql.includes('INSERT INTO')));
  }
  const future = fake([locked, [row], [{ today: '2026-12-12' }]]);
  await assert.rejects(
    appendHistory(
      future.tx,
      actor(),
      id,
      { ...vaccination, date: '2027-01-01' },
      key,
      context,
    ),
    (e) => e.status === 400,
  );
  assert.ok(!future.calls.some((c) => c.sql.includes('INSERT INTO')));
});
test('history detail checks visible record before decryption and restricts released and historical reads to selected encounter', async () => {
  const releasedAt = new Date('2026-12-12T05:00:00.000Z');
  for (const [who, assigned, visible, wide] of [
    [actor(), true, row, true],
    [actor(), false, { ...row, status: 'COMPLETED', assigned: false }, false],
    [
      actor('PATIENT'),
      false,
      { ...row, status: 'COMPLETED', releasedAt, assigned: false },
      false,
    ],
  ]) {
    const f = fake([
      locked,
      [{ assigned }],
      [
        {
          total: 1,
          items: [
            {
              ...visible,
              createdAt: now.toISOString(),
              releasedAt: visible.releasedAt?.toISOString() ?? null,
            },
          ],
        },
      ],
      [{ notes: 0, vitals: 0 }],
      [],
      [],
      [
        {
          total: 1,
          items: [
            {
              id: other,
              medicalRecordId: id,
              createdAt: now.toISOString(),
              kind: 'ALLERGY',
              label: allergy.substance,
              detail: allergy.reaction,
              keyVersion: 1,
            },
          ],
        },
      ],
    ]);
    const result = await readRecords(
      f.tx,
      who,
      patientId,
      { ...page, recordId: id, historyPage: 1 },
      key,
    );
    assert.deepEqual(result.data.history.data, [
      {
        ...allergy,
        id: other,
        hospitalId,
        patientId,
        medicalRecordId: id,
        createdAt: now.toISOString(),
      },
    ]);
    const query = f.calls.at(-1);
    assert.match(query.sql, /selected AS MATERIALIZED/);
    assert.match(query.sql, /"medicalRecordId"=\?::uuid/);
    assert.ok(query.params.includes(wide));
    assert.ok(query.params.includes(id));
    assert.ok(query.params.includes(key));
  }
  const denied = fake([
    locked,
    [{ assigned: false }],
    [{ total: 0, items: [] }],
  ]);
  await assert.rejects(
    readRecords(
      denied.tx,
      actor('PATIENT'),
      patientId,
      { ...page, recordId: id, historyPage: 1 },
      key,
    ),
    (e) => e.status === 404,
  );
  assert.equal(denied.calls.length, 3);
});
test('release is completed treating-doctor-only, locks source, preserves existing release and audits once', async () => {
  const completed = { ...row, status: 'COMPLETED', assigned: false },
    releasedAt = new Date('2026-12-12T05:00:00.000Z');
  const f = fake([locked, [completed], [{ releasedAt }], []]);
  const result = await releaseRecord(f.tx, actor(), id, context);
  assert.equal(result.releasedAt, releasedAt.toISOString());
  assert.equal(result.canRelease, false);
  assert.equal(result.canAddHistory, false);
  assert.match(f.calls[1].sql, /FOR UPDATE OF p,a,r/);
  assert.ok(f.calls[1].params.includes(doctorId));
  assert.match(f.calls[2].sql, /"releasedAt" IS NULL/);
  assert.ok(f.calls[3].params.includes('MEDICAL_RECORD_RELEASED'));
  const already = fake([locked, [{ ...completed, releasedAt }]]);
  assert.deepEqual(
    await releaseRecord(already.tx, actor(), id, context),
    result,
  );
  assert.equal(already.calls.length, 2);
  for (const [who, answers, status] of [
    [actor('NURSE'), [], 403],
    [actor('PATIENT'), [], 403],
    [actor(), [locked, []], 404],
    [actor(), [locked, [row]], 409],
  ]) {
    const denied = fake(answers);
    await assert.rejects(
      releaseRecord(denied.tx, who, id, context),
      (e) => e.status === status,
    );
    assert.ok(
      !denied.calls.some(
        (c) =>
          c.sql.includes('UPDATE "MedicalRecord"') ||
          c.sql.includes('INSERT INTO'),
      ),
    );
  }
});

const {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  readdir,
} = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { fictionalPdf } = require('./attachment-fixture.cjs');
const {
  validatedAttachment,
  MAX_ATTACHMENT_BYTES,
  multipartType,
  uploadPath,
  attachmentHash,
  storageKey,
  LocalAttachmentStorage,
} = require('../dist/medical-records/attachment-storage.js');
const {
  appendMedicalAttachment,
  readMedicalAttachment,
} = require('../dist/medical-records/record-service.js');
const pdf = fictionalPdf(),
  file = {
    originalname: 'Fictional scan.pdf',
    mimetype: 'application/pdf',
    buffer: pdf,
    size: pdf.length,
  };
const metadata = {
  id: other,
  hospitalId,
  medicalRecordId: id,
  fileName: file.originalname,
  mimeType: file.mimetype,
  sizeBytes: file.size,
  createdAt: now.toISOString(),
};
const storedAttachment = {
  ...metadata,
  sha256: attachmentHash(pdf),
  storageKey: storageKey(hospitalId, other),
};
test('multipart exception is exact-route only and validates boundary, file name, type, content, and 20 MiB limit', () => {
  assert.ok(uploadPath.test(`/medical-records/${id}/attachments`));
  for (const path of [
    '/auth/login',
    `/medical-records/${id}/notes`,
    `/medical-records/${id}/attachments/`,
  ])
    assert.ok(!uploadPath.test(path));
  for (const type of [
    'multipart/form-data; boundary=----Example_123',
    'multipart/form-data; boundary="abc"',
  ])
    assert.equal(multipartType(type), true);
  for (const type of [
    'application/json',
    'multipart/form-data',
    'multipart/form-data; boundary=abc; charset=utf-8',
    'multipart/form-data; boundary=' + 'a'.repeat(71),
  ])
    assert.equal(multipartType(type), false);
  assert.deepEqual(validatedAttachment(file), file);
  const oversized = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 32),
    exact = Buffer.concat([
      pdf,
      Buffer.alloc(MAX_ATTACHMENT_BYTES - pdf.length, 32),
    ]);
  assert.ok(
    validatedAttachment({ ...file, buffer: exact, size: exact.length }),
  );
  for (const invalid of [
    { ...file, buffer: oversized, size: oversized.length },
    { ...file, size: 0 },
    { ...file, size: 1 },
    { ...file, originalname: '../scan.pdf' },
    { ...file, originalname: 'scan.exe.pdf' },
    { ...file, originalname: 'CON.pdf' },
    { ...file, originalname: 'scan.png' },
    { ...file, mimetype: 'text/html' },
    { ...file, originalname: 'scan.pdf\r\n' },
    { ...file, buffer: Buffer.from('MZ'), size: 2 },
    { ...file, buffer: Buffer.from('%PDF-1.4\nstartxref\n0\n%%EOF'), size: 27 },
    ...[
      '/OpenAction 5 0 R',
      '/Java#53cript (bad)',
      '/EmbeddedFiles 5 0 R',
      '/ObjStm 5 0 R',
    ].map((extra) => {
      const bytes = fictionalPdf(extra);
      return { ...file, buffer: bytes, size: bytes.length };
    }),
  ])
    assert.equal(validatedAttachment(invalid), null);
  const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkaGhgYGBgYmBgYGBgAAALqgEE5z0TngAAAABJRU5ErkJggg==',
      'base64',
    ),
    jpeg = Buffer.from(
      '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDmaKKK9Q+GP//Z',
      'base64',
    );
  for (const [bytes, name, mime] of [
    [png, 'scan.png', 'image/png'],
    [jpeg, 'scan.jpg', 'image/jpeg'],
  ]) {
    assert.ok(
      validatedAttachment({
        originalname: name,
        mimetype: mime,
        size: bytes.length,
        buffer: bytes,
      }),
    );
    const extra = Buffer.concat([bytes, Buffer.from('MZ')]);
    assert.equal(
      validatedAttachment({
        originalname: name,
        mimetype: mime,
        size: extra.length,
        buffer: extra,
      }),
      null,
    );
    assert.equal(
      validatedAttachment({
        originalname: name,
        mimetype: mime,
        size: bytes.length - 1,
        buffer: bytes.subarray(0, -1),
      }),
      null,
    );
  }
});
test('private storage persists encrypted tenant-bound files, refuses overwrite, detects wrong key and tampered bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'medcore-attachment-unit-'));
  try {
    const storage = new LocalAttachmentStorage(root);
    await storage.write(hospitalId, other, pdf, key);
    const name = join(root, hospitalId, `${other}.bin`),
      encrypted = await readFile(name);
    assert.equal(encrypted.length, pdf.length + 29);
    assert.equal(encrypted.includes(pdf), false);
    assert.deepEqual(
      await new LocalAttachmentStorage(root).read(
        metadata,
        key,
        storedAttachment.sha256,
      ),
      pdf,
    );
    await assert.rejects(storage.write(hospitalId, other, pdf, key));
    await assert.rejects(
      storage.read(
        metadata,
        randomBytes(32).toString('hex'),
        storedAttachment.sha256,
      ),
      (e) => e.status === 503,
    );
    await assert.rejects(
      storage.read(metadata, key, '0'.repeat(64)),
      (e) => e.status === 503,
    );
    const foreignTenant = randomUUID();
    await storage.write(foreignTenant, other, pdf, key);
    await writeFile(join(root, foreignTenant, `${other}.bin`), encrypted);
    await assert.rejects(
      storage.read(
        { ...metadata, hospitalId: foreignTenant },
        key,
        storedAttachment.sha256,
      ),
      (e) => e.status === 503,
    );
    encrypted[encrypted.length - 1] ^= 1;
    await writeFile(name, encrypted);
    await assert.rejects(
      storage.read(metadata, key, storedAttachment.sha256),
      (e) => e.status === 503,
    );
    assert.deepEqual(Array.from(await readdir(join(root, hospitalId))), [`${other}.bin`]);
    await assert.rejects(storage.write('../outside', other, pdf, key));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('attachment upload locks open encounter, writes server-owned metadata and audit before encrypted storage, denies all unrelated roles', async () => {
  let written = [];
  const storage = { write: async (...args) => written.push(args) };
  const f = fake([locked, [row], [{ createdAt: now }]]);
  const saved = await appendMedicalAttachment(
    f.tx,
    actor(),
    id,
    file,
    key,
    context,
    storage,
  );
  assert.equal(saved.medicalRecordId, id);
  assert.equal(saved.hospitalId, hospitalId);
  assert.equal(saved.fileName, file.originalname);
  assert.equal(written.length, 1);
  assert.deepEqual(written[0], [hospitalId, saved.id, pdf, key]);
  assert.match(f.calls[1].sql, /FOR UPDATE OF p,a,r/);
  assert.match(f.calls[2].sql, /INSERT INTO "Attachment"/);
  assert.ok(f.calls[2].params.includes(attachmentHash(pdf)));
  assert.match(f.calls[3].sql, /INSERT INTO "MedicalRecordAttachment"/);
  assert.ok(f.calls[4].params.includes('MEDICAL_ATTACHMENT_ADDED'));
  assert.ok(!JSON.stringify(f.calls[4]).includes(file.originalname));
  for (const role of ROLES.filter((r) => r !== 'DOCTOR')) {
    const denied = fake();
    await assert.rejects(
      appendMedicalAttachment(
        denied.tx,
        actor(role),
        id,
        file,
        key,
        context,
        storage,
      ),
      (e) => e.status === 403,
    );
    assert.equal(denied.calls.length, 0);
  }
  for (const [answers, status] of [
    [[locked, []], 404],
    [[locked, [{ ...row, status: 'COMPLETED' }]], 409],
  ]) {
    const denied = fake(answers);
    await assert.rejects(
      appendMedicalAttachment(
        denied.tx,
        actor(),
        id,
        file,
        key,
        context,
        storage,
      ),
      (e) => e.status === status,
    );
    assert.ok(!denied.calls.some((c) => c.sql.includes('INSERT INTO')));
  }
  const broken = fake([locked, [row], [{ createdAt: now }]]);
  broken.tx.$executeRaw = async () => {
    throw new Error('audit or link failure');
  };
  await assert.rejects(
    appendMedicalAttachment(
      broken.tx,
      actor(),
      id,
      file,
      key,
      context,
      storage,
    ),
  );
  assert.equal(written.length, 1);
});
test('attachment downloads resolve exactly one authorized parent before storage access and reject unrelated or unreleased records', async () => {
  const storage = {
    read: async (...args) => {
      assert.deepEqual(args, [metadata, key, storedAttachment.sha256]);
      return pdf;
    },
  };
  const source = { medicalRecordId: id, patientId },
    visible = { total: 1, items: [{ ...row, createdAt: now.toISOString() }] };
  const f = fake([
    locked,
    [source],
    locked,
    [{ assigned: true }],
    [visible],
    [storedAttachment],
  ]);
  const result = await readMedicalAttachment(
    f.tx,
    actor(),
    other,
    key,
    storage,
  );
  assert.deepEqual(result, { attachment: metadata, bytes: pdf });
  assert.match(f.calls[1].sql, /"hospitalId"=\?/);
  assert.match(f.calls[4].sql, /"releasedAt" IS NOT NULL/);
  for (const role of [
    'SUPER_ADMIN',
    'HOSPITAL_ADMIN',
    'RECEPTIONIST',
    'LAB_TECHNICIAN',
    'PHARMACIST',
    'ACCOUNTANT',
  ]) {
    const denied = fake();
    await assert.rejects(
      readMedicalAttachment(denied.tx, actor(role), other, key, storage),
      (e) => e.status === 403,
    );
    assert.equal(denied.calls.length, 0);
  }
  const otherPatient = fake([locked, [{ ...source, patientId: randomUUID() }]]);
  await assert.rejects(
    readMedicalAttachment(
      otherPatient.tx,
      actor('PATIENT'),
      other,
      key,
      storage,
    ),
    (e) => e.status === 404,
  );
  assert.equal(otherPatient.calls.length, 2);
  const unreleased = fake([
    locked,
    [source],
    locked,
    [{ assigned: false }],
    [{ total: 0, items: [] }],
  ]);
  await assert.rejects(
    readMedicalAttachment(unreleased.tx, actor('PATIENT'), other, key, storage),
    (e) => e.status === 404,
  );
  assert.equal(unreleased.calls.length, 5);
  const ambiguous = fake([locked, [source, source]]);
  await assert.rejects(
    readMedicalAttachment(ambiguous.tx, actor(), other, key, storage),
    (e) => e.status === 404,
  );
  assert.equal(ambiguous.calls.length, 2);
});
test('attachment pagination is opt-in and metadata projection never exposes storage keys, digests or unrelated encounter IDs', async () => {
  assert.deepEqual(recordQuery({ recordId: id, attachmentsPage: '2' }), {
    ...page,
    recordId: id,
    attachmentsPage: 2,
  });
  for (const bad of [
    { attachmentsPage: '1' },
    { recordId: id, attachmentsPage: '0' },
    { recordId: id, attachmentsPage: ['1'] },
    { recordId: id, attachmentsPage: '100001' },
  ])
    assert.equal(recordQuery(bad), null);
  const visible = {
    total: 1,
    items: [{ ...row, createdAt: now.toISOString() }],
  };
  const f = fake([
    locked,
    [{ assigned: true }],
    [visible],
    [{ notes: 0, vitals: 0 }],
    [],
    [],
    [{ total: 1, items: [storedAttachment] }],
  ]);
  const result = await readRecords(
    f.tx,
    actor(),
    patientId,
    { ...page, recordId: id, attachmentsPage: 1 },
    key,
  );
  assert.deepEqual(result.data.attachments.data, [metadata]);
  assert.equal(result.data.attachments.meta.total, 1);
  assert.ok(
    !JSON.stringify(result.data.attachments).includes(storedAttachment.sha256),
  );
});

const { medicationInput } = require('../dist/medical-records/record-policy.js');
const {
  appendMedicationNote,
} = require('../dist/medical-records/record-service.js');
const medNote = {
  medicineName: 'Fictional medicine',
  dose: 'Fictional dose',
  administeredAt: now.toISOString(),
  note: 'Fictional care documentation\nObservation only',
};
const nurseActor = actor('NURSE', { name: 'Fictional Nurse' });
const medEntry = {
  ...medNote,
  id: other,
  hospitalId,
  medicalRecordId: id,
  administeredById: nurseActor.id,
  administeredByName: nurseActor.name,
  createdAt: now.toISOString(),
};
test('medication documentation validates canonical actual time, bounded text, optional reference and rejects forged identities', () => {
  assert.deepEqual(
    medicationInput({
      ...medNote,
      medicineName: ' Fictional medicine ',
      dose: ' Fictional dose ',
    }),
    medNote,
  );
  assert.deepEqual(medicationInput({ ...medNote, prescriptionItemId: other }), {
    ...medNote,
    prescriptionItemId: other,
  });
  for (const bad of [
    { ...medNote, medicineName: '' },
    { ...medNote, dose: 'x'.repeat(121) },
    { ...medNote, medicineName: 'a\nb' },
    { ...medNote, note: 'a\0b' },
    { ...medNote, note: null },
    { ...medNote, administeredAt: '2026-02-30T04:00:00.000Z' },
    { ...medNote, administeredAt: '2026-12-12T04:00:00Z' },
    { ...medNote, administeredAt: 0 },
    { ...medNote, prescriptionItemId: null },
    { ...medNote, prescriptionItemId: 'bad' },
    { ...medNote, administeredById: other },
    { ...medNote, createdAt: now.toISOString() },
    { ...medNote, hospitalId },
  ])
    assert.equal(medicationInput(bad), null);
  for (const role of ROLES)
    assert.equal(
      recordActor(actor(role), 'POST /medical-records/:id/medication-notes'),
      role === 'NURSE',
    );
  assert.equal(
    recordActor(
      actor('NURSE', { permissions: [] }),
      'POST /medical-records/:id/medication-notes',
    ),
    false,
  );
  assert.deepEqual(recordQuery({ recordId: id, medicationPage: '2' }), {
    ...page,
    recordId: id,
    medicationPage: 2,
  });
  for (const q of [
    { medicationPage: '1' },
    { recordId: id, medicationPage: ['1'] },
    { recordId: id, medicationPage: '100001' },
  ])
    assert.equal(recordQuery(q), null);
});
test('assigned nurse logs actual administration with encrypted note, server author and time, optional signed source and safe audit', async () => {
  const f = fake([locked, [row], [{ valid: true }], [{ createdAt: now }]]);
  const saved = await appendMedicationNote(
    f.tx,
    nurseActor,
    id,
    { ...medNote, prescriptionItemId: other },
    key,
    context,
  );
  assert.deepEqual(saved, {
    ...medEntry,
    id: saved.id,
    prescriptionItemId: other,
  });
  assert.match(f.calls[1].sql, /medcore_has_ward_care/);
  assert.match(f.calls[1].sql, /FOR UPDATE OF p,a,r/);
  assert.match(f.calls[2].sql, /s\."medicalRecordId"=\?::uuid/);
  assert.match(f.calls[2].sql, /s\."signedAt"<=\?::timestamptz/);
  assert.ok(f.calls[2].params.includes(id));
  assert.match(f.calls[3].sql, /INSERT INTO "MedicationAdministration"/);
  assert.match(f.calls[3].sql, /pgp_sym_encrypt/);
  assert.match(f.calls[3].sql, /clock_timestamp\(\)/);
  assert.ok(f.calls[3].params.includes(key));
  assert.ok(f.calls[4].params.includes('MEDICATION_ADMINISTRATION_RECORDED'));
  assert.ok(!JSON.stringify(f.calls[4]).includes(medNote.note));
  assert.ok(!JSON.stringify(f.calls[4]).includes(medNote.medicineName));
  assert.ok(!JSON.stringify(f.calls[4]).includes(key));
  assert.ok(
    !f.calls.some((c) =>
      /UPDATE "MedicineBatch"|INSERT INTO "Prescription"|INSERT INTO "StockMovement"/.test(
        c.sql,
      ),
    ),
  );
  const plain = fake([locked, [row], [{ createdAt: now }]]);
  const unlinked = await appendMedicationNote(
    plain.tx,
    nurseActor,
    id,
    medNote,
    key,
    context,
  );
  assert.equal(unlinked.prescriptionItemId, undefined);
  assert.equal(plain.calls.length, 4);
});
test('medication writes reject unrelated roles, revoked care, closed encounter, invalid chronology and unrelated prescription references', async () => {
  for (const role of ROLES.filter((r) => r !== 'NURSE')) {
    const f = fake();
    await assert.rejects(
      appendMedicationNote(f.tx, actor(role), id, medNote, key, context),
      (e) => e.status === 403,
    );
    assert.equal(f.calls.length, 0);
  }
  for (const [answers, body, status] of [
    [[locked, []], medNote, 404],
    [[locked, [{ ...row, status: 'COMPLETED' }]], medNote, 409],
    [
      [locked, [row]],
      { ...medNote, administeredAt: new Date(now.getTime() - 1).toISOString() },
      400,
    ],
    [[locked, [row], []], medNote, 400],
    [
      [locked, [row], [{ valid: false }]],
      { ...medNote, prescriptionItemId: other },
      404,
    ],
  ]) {
    const f = fake(answers);
    await assert.rejects(
      appendMedicationNote(f.tx, nurseActor, id, body, key, context),
      (e) => e.status === status,
    );
    assert.ok(
      !f.calls.some((c) =>
        c.params.includes('MEDICATION_ADMINISTRATION_RECORDED'),
      ),
    );
  }
  const badKey = fake();
  await assert.rejects(
    appendMedicationNote(
      badKey.tx,
      nurseActor,
      id,
      medNote,
      undefined,
      context,
    ),
    (e) => e.status === 503,
  );
  assert.equal(badKey.calls.length, 0);
});
test('medication history decrypts only selected authorized encounter, applies release cutoff, paginates and strips internals', async () => {
  const releasedAt = new Date(now.getTime() + 1000).toISOString(),
    visible = {
      total: 1,
      items: [
        {
          ...row,
          status: 'COMPLETED',
          createdAt: now.toISOString(),
          releasedAt,
        },
      ],
    };
  const stored = {
    ...medEntry,
    prescriptionItemId: null,
    keyVersion: 1,
    noteCiphertext: 'not returned',
  };
  const f = fake([
    locked,
    [{ assigned: false }],
    [visible],
    [{ notes: 0, vitals: 0 }],
    [],
    [],
    [{ total: 1, items: [stored] }],
  ]);
  const result = await readRecords(
    f.tx,
    actor('PATIENT'),
    patientId,
    { ...page, recordId: id, medicationPage: 1 },
    key,
  );
  assert.deepEqual(result.data.medicationNotes.data, [medEntry]);
  assert.equal(result.data.medicationNotes.meta.total, 1);
  assert.match(f.calls[6].sql, /"medicalRecordId"=\?::uuid/);
  assert.match(f.calls[6].sql, /"createdAt"<=\?::timestamptz/);
  assert.ok(f.calls[6].params.includes(releasedAt));
  assert.ok(!JSON.stringify(result).includes('noteCiphertext'));
  const invisible = fake([
    locked,
    [{ assigned: false }],
    [{ total: 0, items: [] }],
  ]);
  await assert.rejects(
    readRecords(
      invisible.tx,
      actor('PATIENT'),
      patientId,
      { ...page, recordId: id, medicationPage: 1 },
      key,
    ),
    (e) => e.status === 404,
  );
  assert.equal(invisible.calls.length, 3);
  const broken = fake([
    locked,
    [{ assigned: false }],
    [visible],
    [{ notes: 0, vitals: 0 }],
    [],
    [],
    [{ total: 1, items: [{ ...stored, keyVersion: 2 }] }],
  ]);
  await assert.rejects(
    readRecords(
      broken.tx,
      actor('PATIENT'),
      patientId,
      { ...page, recordId: id, medicationPage: 1 },
      key,
    ),
  );
});
