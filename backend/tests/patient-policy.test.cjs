const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  patientInput,
  patientQuery,
  patientScope,
  patientUpdate,
  patientDeleteBody,
} = require('../dist/patients/patient-policy.js');
const {
  listPatients,
  createPatient,
  readPatient,
  updatePatient,
  archivePatient,
} = require('../dist/patients/patient-service.js');
const {
  patientIdentityAvailable,
} = require('../dist/patients/patient-identity.js');
const { roleGrants, ROLES } = require('../dist/auth/role-grants.js');
const hospitalId = randomUUID(),
  id = randomUUID(),
  foreign = randomUUID();
const now = new Date('2026-12-11T12:00:00Z');
const context = { ip: '127.0.0.1', requestId: randomUUID() };
const input = {
  name: 'Fictional Intake',
  dateOfBirth: '2000-02-29',
  sex: 'female',
  email: 'fictional@example.invalid',
  phone: '+919876543210',
  address: {
    line1: 'Demo Street',
    city: 'Demo City',
    state: 'Demo State',
    postalCode: '000000',
    country: 'India',
  },
  emergencyContact: {
    name: 'Fictional Contact',
    phone: '+919876543211',
    relationship: 'Sibling',
  },
};
const summary = {
  id,
  patientNumber: `P-${id}`,
  name: input.name,
  registeredAt: now.toISOString(),
};
const directory = {
  ...summary,
  dateOfBirth: input.dateOfBirth,
  sex: input.sex,
  phoneMasked: '••••• 3210',
};
const row = {
  ...directory,
  email: input.email,
  phone: input.phone,
  ...input.address,
  line2: null,
  emergencyContactName: input.emergencyContact.name,
  emergencyContactPhone: input.emergencyContact.phone,
  emergencyContactRelationship: input.emergencyContact.relationship,
  diagnosis: 'must not leak',
};
function actor(role, extra = {}) {
  return {
    id: randomUUID(),
    role,
    hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
    active: true,
    emailVerified: true,
    permissions: roleGrants(role, false),
    ...(role === 'PATIENT' ? { patientId: id } : {}),
    ...(role === 'DOCTOR' ? { doctorId: randomUUID() } : {}),
    ...extra,
  };
}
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
test('intake validates dates, normalized contact, strict nested fields and immutable identity', () => {
  assert.deepEqual(
    patientInput(
      {
        ...input,
        name: ' Fictional Intake ',
        email: ' Fictional@Example.Invalid ',
        phone: '98765 43210',
      },
      now,
    ),
    input,
  );
  assert.deepEqual(
    patientInput(
      { name: input.name, dateOfBirth: input.dateOfBirth, sex: 'unknown' },
      now,
    ),
    { name: input.name, dateOfBirth: input.dateOfBirth, sex: 'unknown' },
  );
  for (const bad of [
    { hospitalId },
    { id },
    { patientNumber: 'FORGED' },
    { role: 'PATIENT' },
    { deletedAt: null },
    { name: ' ' },
    { name: 'bad\u0000' },
    { dateOfBirth: '2001-02-29' },
    { dateOfBirth: '2027-01-01' },
    { sex: 'administrator' },
    { email: 'bad' },
    { phone: '123' },
    { address: { ...input.address, hospitalId } },
    { address: { city: 'Demo' } },
    { emergencyContact: { ...input.emergencyContact, patientId: id } },
    { emergencyContact: { name: 'Demo' } },
  ])
    assert.equal(patientInput({ ...input, ...bad }, now), null);
});
test('query accepts bounded deterministic pagination, literal search and documented filters', () => {
  assert.deepEqual(
    patientQuery({
      page: '2',
      limit: '10',
      search: ' %_ ',
      sex: 'female',
      registered: 'last7',
    }),
    { page: 2, limit: 10, search: '%_', sex: 'female', registered: 'last7' },
  );
  assert.deepEqual(patientQuery(Object.create(null)), {
    page: 1,
    limit: 20,
    search: '',
    sex: null,
    registered: null,
  });
  for (const bad of [
    { page: '0' },
    { limit: '101' },
    { page: ['1', '2'] },
    { page: '100001' },
    { hospitalId },
    { search: 'x'.repeat(121) },
    { sex: 'other-role' },
    { registered: 'all' },
  ])
    assert.equal(patientQuery(bad), null);
});
test('only authorized roles can list or register; patient reads own and doctor requires active profile', () => {
  for (const role of ROLES) {
    assert.equal(
      !!patientScope(actor(role), 'GET /patients'),
      ['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST'].includes(role),
    );
    assert.equal(
      !!patientScope(actor(role), 'POST /patients'),
      role === 'RECEPTIONIST',
    );
    assert.equal(
      !!patientScope(actor(role), 'GET /patients/:id', id),
      ['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST', 'PATIENT'].includes(
        role,
      ),
    );
  }
  assert.equal(
    patientScope(actor('PATIENT'), 'GET /patients/:id', foreign),
    null,
  );
  assert.equal(
    patientScope(actor('DOCTOR', { doctorId: undefined }), 'GET /patients'),
    null,
  );
  assert.equal(
    patientScope(actor('RECEPTIONIST', { active: false }), 'POST /patients'),
    null,
  );
  assert.equal(
    patientScope(actor('RECEPTIONIST', { permissions: [] }), 'GET /patients'),
    null,
  );
});
test('list scopes tenant and active assignment before pagination; no private fields in projections', async () => {
  for (const role of ['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST']) {
    const a = actor(role),
      f = fake([[{ total: 1, items: [row] }]]);
    const response = await listPatients(
      f.tx,
      a,
      patientQuery({ search: '%_' }),
    );
    const expected =
      role === 'HOSPITAL_ADMIN'
        ? summary
        : role === 'RECEPTIONIST'
          ? directory
          : { ...summary, dateOfBirth: input.dateOfBirth, sex: input.sex };
    assert.deepEqual(response, {
      success: true,
      data: [expected],
      meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    assert.match(
      f.calls[0].sql,
      /"hospitalId"=\?::uuid AND p\."deletedAt" IS NULL/,
    );
    assert.match(f.calls[0].sql, /"PatientCareAssignment"/);
    assert.match(f.calls[0].sql, /"endsAt">CURRENT_TIMESTAMP/);
    assert.match(f.calls[0].sql, /ORDER BY "registeredAt" DESC, id OFFSET/);
    assert.ok(f.calls[0].params.includes(hospitalId));
    assert.ok(f.calls[0].params.includes(a.id));
    assert.ok(f.calls[0].params.includes('%_'));
  }
  const denied = fake();
  await assert.rejects(
    listPatients(
      denied.tx,
      actor('HOSPITAL_ADMIN'),
      patientQuery({ sex: 'female' }),
    ),
    (e) => e.status === 403,
  );
  await assert.rejects(
    listPatients(denied.tx, actor('PATIENT'), patientQuery({})),
    (e) => e.status === 403,
  );
  assert.equal(denied.calls.length, 0);
});
test('profile detail returns only role-permitted fields, masks existence and rejects foreign ownership without querying', async () => {
  for (const role of [
    'HOSPITAL_ADMIN',
    'DOCTOR',
    'NURSE',
    'RECEPTIONIST',
    'PATIENT',
  ]) {
    const f = fake([[row]]),
      a = actor(role);
    const result = await readPatient(f.tx, a, id);
    const expected =
      role === 'HOSPITAL_ADMIN'
        ? summary
        : role === 'RECEPTIONIST' || role === 'PATIENT'
          ? { ...summary, ...input }
          : { ...summary, dateOfBirth: input.dateOfBirth, sex: input.sex };
    assert.deepEqual(result, expected);
    assert.ok(f.calls[0].params.includes(hospitalId));
    assert.ok(f.calls[0].params.includes(id));
    assert.match(f.calls[0].sql, /a\."hospitalId"=p\."hospitalId"/);
  }
  const denied = fake();
  await assert.rejects(
    readPatient(denied.tx, actor('PATIENT'), foreign),
    (e) => e.status === 404,
  );
  assert.equal(denied.calls.length, 0);
  await assert.rejects(
    readPatient(fake([[]]).tx, actor('RECEPTIONIST'), foreign),
    (e) => e.status === 404,
  );
});
test('both registration paths use a tenant lock and possible-duplicate check; create writes safe audit, not an account', async () => {
  const f = fake([[{ locked: 1 }], [], [{ registeredAt: now.toISOString() }]]),
    a = actor('RECEPTIONIST');
  const result = await createPatient(f.tx, a, input, context);
  assert.equal(result.patientNumber, `P-${result.id}`);
  assert.deepEqual(result, {
    ...input,
    id: result.id,
    patientNumber: result.patientNumber,
    registeredAt: now.toISOString(),
  });
  assert.match(f.calls[0].sql, /pg_advisory_xact_lock/);
  assert.match(f.calls[1].sql, /FROM "Patient" WHERE "hospitalId"/);
  assert.doesNotMatch(f.calls[1].sql, /deletedAt/);
  assert.match(f.calls[2].sql, /INSERT INTO "Address"/);
  assert.match(f.calls[3].sql, /INSERT INTO "Patient"/);
  assert.match(f.calls[4].sql, /PATIENT_REGISTERED/);
  assert.ok(f.calls[4].params.includes(a.id));
  assert.ok(f.calls[4].params.includes(context.requestId));
  assert.ok(!f.calls[4].params.includes(input.email));
  assert.ok(f.calls.every((call) => !call.sql.includes('INSERT INTO "User"')));
  const duplicate = fake([[{ locked: 1 }], [{ id }]]);
  await assert.rejects(
    createPatient(duplicate.tx, a, input, context),
    (e) => e.code === 'PATIENT_POSSIBLE_DUPLICATE',
  );
  assert.equal(duplicate.calls.length, 2);
  const self = fake([[{ locked: 1 }], [{ id }]]);
  assert.equal(
    await patientIdentityAvailable(self.tx, hospitalId, input),
    false,
  );
  const denied = fake();
  await assert.rejects(
    createPatient(denied.tx, actor('HOSPITAL_ADMIN'), input, context),
    (e) => e.status === 403,
  );
  assert.equal(denied.calls.length, 0);
});

test('patient patches distinguish omission and explicit removal and reject forged identity, empty and malformed bodies', () => {
  assert.deepEqual(
    patientUpdate(
      { phone: '98765 43210', address: null, emergencyContact: null },
      now,
    ),
    { phone: input.phone, address: null, emergencyContact: null },
  );
  assert.deepEqual(
    patientUpdate({ name: ' Corrected Name ', email: null }, now),
    { name: 'Corrected Name', email: null },
  );
  for (const bad of [
    {},
    { hospitalId },
    { id },
    { deletedAt: null },
    { patientNumber: 'forged' },
    { name: null },
    { dateOfBirth: null },
    { sex: null },
    { phone: '' },
    { email: undefined },
    { address: { ...input.address, id } },
    { emergencyContact: { ...input.emergencyContact, userId: id } },
    [],
    null,
  ])
    assert.equal(patientUpdate(bad, now), null);
  assert.equal(patientInput({ ...input, email: null }, now), null);
  assert.equal(patientDeleteBody({}), true);
  for (const bad of [{ hospitalId }, { id }, { reason: 'anything' }, [], null])
    assert.equal(patientDeleteBody(bad), false);
});
test('patient edit/archive permissions enforce own identity and deny all unrelated roles before database access', async () => {
  for (const role of ROLES) {
    assert.equal(
      !!patientScope(actor(role), 'PATCH /patients/:id', id),
      ['PATIENT', 'RECEPTIONIST'].includes(role),
    );
    assert.equal(
      !!patientScope(actor(role), 'DELETE /patients/:id', id),
      role === 'RECEPTIONIST',
    );
  }
  const f = fake();
  await assert.rejects(
    updatePatient(f.tx, actor('PATIENT'), foreign, { phone: null }, context),
    (e) => e.status === 404,
  );
  await assert.rejects(
    updatePatient(
      f.tx,
      actor('PATIENT'),
      id,
      { name: 'Not permitted' },
      context,
    ),
    (e) => e.status === 403,
  );
  await assert.rejects(
    updatePatient(f.tx, actor('HOSPITAL_ADMIN'), id, { phone: null }, context),
    (e) => e.status === 404,
  );
  await assert.rejects(
    archivePatient(f.tx, actor('PATIENT'), id, context),
    (e) => e.status === 403,
  );
  assert.equal(f.calls.length, 0);
});
test('patient updates lock tenant and active record, recheck identity excluding self, preserve immutable identity and audit without PII', async () => {
  const addressId = randomUUID(),
    a = actor('RECEPTIONIST');
  const f = fake([
    [{ locked: 1 }],
    [{ id, addressId }],
    [row],
    [{ locked: 1 }],
    [],
  ]);
  const patch = {
    name: 'Corrected Name',
    phone: null,
    address: { ...input.address, city: 'New City' },
    emergencyContact: null,
  };
  const result = await updatePatient(f.tx, a, id, patch, context);
  assert.deepEqual(result, {
    ...summary,
    name: patch.name,
    dateOfBirth: input.dateOfBirth,
    sex: input.sex,
    email: input.email,
    address: patch.address,
  });
  assert.match(f.calls[0].sql, /pg_advisory_xact_lock/);
  assert.match(f.calls[1].sql, /"deletedAt" IS NULL FOR UPDATE/);
  assert.ok(f.calls[1].params.includes(hospitalId));
  assert.match(f.calls[4].sql, /"id"<>\?::uuid/);
  assert.ok(f.calls[4].params.includes(id));
  assert.match(f.calls[5].sql, /INSERT INTO "Address"/);
  assert.match(f.calls[6].sql, /UPDATE "Patient"/);
  assert.doesNotMatch(f.calls[6].sql, /"patientNumber"=|"hospitalId"=.*SET/);
  assert.ok(f.calls[7].params.includes('PATIENT_UPDATED'));
  assert.ok(!f.calls[7].params.includes(patch.name));
  assert.ok(!f.calls[7].params.includes(input.email));
  assert.ok(
    f.calls.every(
      (c) => !c.sql.includes('UPDATE "User"') && !c.sql.includes('DELETE FROM'),
    ),
  );
});
test('self contact edits and no-op changes do not rewrite credentials; duplicates fail before any write', async () => {
  const addressId = randomUUID(),
    a = actor('PATIENT');
  const unchanged = fake([[{ locked: 1 }], [{ id, addressId }], [row]]);
  assert.deepEqual(
    await updatePatient(
      unchanged.tx,
      a,
      id,
      { address: input.address },
      context,
    ),
    { ...summary, ...input },
  );
  assert.equal(unchanged.calls.length, 3);
  const duplicate = fake([
    [{ locked: 1 }],
    [{ id, addressId }],
    [row],
    [{ locked: 1 }],
    [{ id: foreign }],
  ]);
  await assert.rejects(
    updatePatient(
      duplicate.tx,
      a,
      id,
      { email: 'new@example.invalid' },
      context,
    ),
    (e) => e.code === 'PATIENT_POSSIBLE_DUPLICATE',
  );
  assert.equal(duplicate.calls.length, 5);
  const contact = fake([[{ locked: 1 }], [{ id, addressId }], [row]]);
  const updated = await updatePatient(
    contact.tx,
    a,
    id,
    { emergencyContact: null },
    context,
  );
  assert.equal(updated.emergencyContact, undefined);
  assert.equal(updated.name, input.name);
  assert.ok(
    contact.calls.every(
      (c) =>
        !c.sql.includes('UPDATE "User"') &&
        !c.sql.includes('UPDATE "PatientAccount"'),
    ),
  );
  const missing = fake([[{ locked: 1 }], []]);
  await assert.rejects(
    updatePatient(
      missing.tx,
      actor('RECEPTIONIST'),
      foreign,
      { phone: null },
      context,
    ),
    (e) => e.status === 404,
  );
  assert.equal(missing.calls.length, 2);
});
test('archiving is tenant-locked soft deletion with account, current or future care, open appointments, bed and billing dependency checks', async () => {
  const a = actor('RECEPTIONIST'),
    blocked = fake([
      [{ locked: 1 }],
      [{ id, addressId: null }],
      [{ blocked: true }],
    ]);
  await assert.rejects(
    archivePatient(blocked.tx, a, id, context),
    (e) => e.code === 'PATIENT_ARCHIVE_BLOCKED',
  );
  assert.equal(blocked.calls.length, 3);
  for (const table of [
    'PatientAccount',
    'PatientCareAssignment',
    'Appointment',
    'BedAllocation',
    'Invoice',
  ])
    assert.ok(blocked.calls[2].sql.includes(`FROM "${table}"`));
  const allowed = fake([
    [{ locked: 1 }],
    [{ id, addressId: null }],
    [{ blocked: false }],
  ]);
  assert.deepEqual(await archivePatient(allowed.tx, a, id, context), {
    accepted: true,
  });
  assert.match(allowed.calls[3].sql, /UPDATE "Patient" SET "deletedAt"/);
  assert.match(
    allowed.calls[3].sql,
    /"hospitalId"=\?::uuid AND "id"=\?::uuid AND "deletedAt" IS NULL/,
  );
  assert.ok(allowed.calls[4].params.includes('PATIENT_ARCHIVED'));
  assert.ok(allowed.calls.every((c) => !c.sql.includes('DELETE FROM')));
  const missing = fake([[{ locked: 1 }], []]);
  await assert.rejects(
    archivePatient(missing.tx, a, foreign, context),
    (e) => e.status === 404,
  );
  assert.equal(missing.calls.length, 2);
});
