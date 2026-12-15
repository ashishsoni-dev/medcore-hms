const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  doctorInput,
  doctorUpdate,
  doctorQuery,
  doctorScope,
} = require('../dist/doctors/doctor-policy.js');
const {
  listDoctors,
  createDoctor,
  updateDoctor,
} = require('../dist/doctors/doctor-service.js');
const { updateStaff } = require('../dist/staff/staff-service.js');
const { roleGrants, ROLES } = require('../dist/auth/role-grants.js');
const hospitalId = randomUUID(),
  foreign = randomUUID(),
  id = randomUUID(),
  userId = randomUUID(),
  dept = randomUUID(),
  nextDept = randomUUID();
const context = { ip: '127.0.0.1', requestId: randomUUID() };
const departments = [
  { id: dept, name: 'Fictional Cardiology', active: true },
  { id: nextDept, name: 'Fictional Medicine', active: true },
];
const input = {
  userId,
  specialisation: 'Cardiology',
  consultationFee: '625.75',
  departmentIds: [dept],
};
const row = {
  id,
  hospitalId,
  ...input,
  name: 'Fictional Doctor',
  active: true,
  accountActive: true,
  staffDepartments: departments,
};
const actor = (role = 'HOSPITAL_ADMIN') => ({
  id: randomUUID(),
  role,
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
});
function fake(answers = []) {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params });
        assert.ok(answers.length, 'Unexpected query');
        const answer = answers.shift();
        return typeof answer === 'function' ? answer(calls.at(-1)) : answer;
      },
      $executeRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params });
        return 1;
      },
    },
  };
}
const lock = [[{ id: userId }], [{ status: 'VERIFIED' }], [{ locked: 1 }]];
const updateLock = [[{ userId }], ...lock, [row]];
test('doctor inputs whitelist immutable identity, active departments, exact fees and separate status actions', () => {
  assert.deepEqual(
    doctorInput({
      ...input,
      specialisation: ' Cardiology ',
      consultationFee: '625.7',
    }),
    { ...input, consultationFee: '625.70' },
  );
  for (const bad of [
    { hospitalId },
    { active: true },
    { role: 'DOCTOR' },
    { userId: 'bad' },
    { specialisation: '\u0000' },
    { departmentIds: [] },
    { departmentIds: [dept, dept] },
    { consultationFee: 20 },
    { consultationFee: '20.555' },
    { consultationFee: '-1' },
    { consultationFee: '1e3' },
  ])
    assert.equal(doctorInput({ ...input, ...bad }), null);
  for (const bad of [
    {},
    { userId },
    { active: false, consultationFee: '1' },
    { active: 'true' },
    { departmentIds: [] },
    { specialisation: ' ' },
    { passwordHash: 'not accepted' },
  ])
    assert.equal(doctorUpdate(bad), null);
  assert.deepEqual(doctorUpdate({ active: false }), { active: false });
  assert.deepEqual(doctorUpdate({ consultationFee: '0' }), {
    consultationFee: '0.00',
  });
});
test('doctor directory scope enforces every approved role and strict query filters', async () => {
  const query = doctorQuery(
    Object.assign(Object.create(null), {
      page: '2',
      limit: '10',
      departmentId: dept,
      specialisation: ' Cardiology ',
      search: ' Demo ',
      hospitalId,
    }),
  );
  assert.deepEqual(query, {
    page: 2,
    limit: 10,
    departmentId: dept,
    specialisation: 'Cardiology',
    search: 'Demo',
    hospitalId,
  });
  for (const bad of [
    { page: ['1', '2'] },
    { page: '0' },
    { limit: '101' },
    { hospitalId: 'bad' },
    { departmentId: 'bad' },
    { active: 'true' },
    { search: '\0' },
  ])
    assert.equal(doctorQuery(bad), null);
  for (const role of ROLES) {
    const a = actor(role);
    assert.equal(!!doctorScope(a, 'GET /doctors', hospitalId), true);
    assert.equal(
      !!doctorScope(a, 'GET /doctors', foreign),
      role === 'SUPER_ADMIN',
    );
    assert.equal(
      !!doctorScope(a, 'POST /doctors', null),
      role === 'HOSPITAL_ADMIN',
    );
    assert.equal(
      !!doctorScope(a, 'PATCH /doctors/:id', null),
      role === 'HOSPITAL_ADMIN',
    );
  }
  const denied = fake();
  await assert.rejects(
    listDoctors(
      denied.tx,
      actor('PATIENT'),
      doctorQuery({ hospitalId: foreign }),
    ),
    (e) => e.status === 404,
  );
  await assert.rejects(
    createDoctor(denied.tx, actor('SUPER_ADMIN'), input, context),
    (e) => e.status === 404,
  );
  await assert.rejects(
    updateDoctor(denied.tx, actor('NURSE'), id, { active: false }, context),
    (e) => e.status === 404,
  );
  assert.equal(denied.calls.length, 0);
});
test('directory is parameterized and only administrators receive linked account details', async () => {
  const q = doctorQuery({
    search: "';--",
    departmentId: dept,
    specialisation: 'Cardio',
  });
  const a = fake([
    [{ total: 1, items: [{ ...row, passwordHash: 'must not leak' }] }],
  ]);
  const result = await listDoctors(a.tx, actor('HOSPITAL_ADMIN'), q);
  assert.deepEqual(result.data, [row]);
  assert.equal(result.meta.total, 1);
  assert.ok(a.calls[0].params.includes(hospitalId));
  assert.ok(a.calls[0].params.includes("';--"));
  assert.ok(a.calls[0].params.includes(true));
  assert.ok(!a.calls[0].sql.includes("';--"));
  const p = fake([[{ total: 1, items: [row] }]]);
  const result2 = await listDoctors(p.tx, actor('PATIENT'), q);
  assert.deepEqual(result2.data, [
    {
      id,
      name: row.name,
      specialisation: input.specialisation,
      consultationFee: input.consultationFee,
      departmentIds: [dept],
      active: true,
    },
  ]);
  assert.ok(p.calls[0].params.includes(false));
  assert.match(p.calls[0].sql, /d\."active" AND u\."active"/);
  assert.match(p.calls[0].sql, /h\."status"='VERIFIED'/);
});
test('create locks a scoped doctor account and department namespace, inserts one profile and revokes sessions atomically', async () => {
  let createdId;
  const f = fake([
    ...lock,
    [{ id: dept }],
    (call) => {
      createdId = call.params[0];
      return [{ id: createdId }];
    },
    () => [{ ...row, id: createdId }],
  ]);
  const result = await createDoctor(f.tx, actor(), input, context);
  assert.deepEqual(result, { ...row, id: createdId });
  assert.ok(f.calls[0].sql.includes('FOR UPDATE OF u'));
  assert.ok(f.calls[0].params.includes(hospitalId));
  assert.ok(f.calls[2].sql.includes('pg_advisory_xact_lock'));
  assert.ok(f.calls[3].sql.includes('FOR SHARE OF p'));
  assert.ok(
    f.calls.some((c) => c.sql.includes('INSERT INTO "DoctorDepartment"')),
  );
  assert.ok(
    f.calls.some(
      (c) =>
        c.sql.includes('UPDATE "AuthSession"') && c.params.includes(userId),
    ),
  );
  assert.ok(f.calls.some((c) => c.params.includes('DOCTOR_PROFILE_CREATED')));
  const missing = fake([[]]);
  await assert.rejects(
    createDoctor(missing.tx, actor(), input, context),
    (e) => e.status === 404,
  );
  const wrong = fake([...lock, []]);
  await assert.rejects(
    createDoctor(wrong.tx, actor(), input, context),
    (e) => e.code === 'DOCTOR_DEPARTMENT_UNAVAILABLE',
  );
  const duplicate = fake([...lock, [{ id: dept }], []]);
  await assert.rejects(
    createDoctor(duplicate.tx, actor(), input, context),
    (e) => e.code === 'DOCTOR_PROFILE_EXISTS',
  );
  assert.ok(
    !duplicate.calls.some((c) =>
      c.sql.includes('INSERT INTO "DoctorDepartment"'),
    ),
  );
});
test('deactivation blocks open appointments, preserves profile history, revokes old sessions and reactivation revalidates departments', async () => {
  const denied = fake([...updateLock, [{ used: true }]]);
  await assert.rejects(
    updateDoctor(denied.tx, actor(), id, { active: false }, context),
    (e) => e.code === 'DOCTOR_PROFILE_IN_USE',
  );
  assert.ok(!denied.calls.some((c) => c.sql.includes('UPDATE "Doctor"')));
  const disabled = { ...row, active: false };
  const f = fake([...updateLock, [{ used: false }], [disabled]]);
  assert.deepEqual(
    await updateDoctor(f.tx, actor(), id, { active: false }, context),
    disabled,
  );
  assert.ok(f.calls.some((c) => c.sql.includes('UPDATE "AuthSession"')));
  assert.ok(f.calls.some((c) => c.params.includes('DOCTOR_PROFILE_DISABLED')));
  assert.ok(!f.calls.some((c) => c.sql.includes('DELETE FROM')));
  const invalid = fake([[{ userId }], ...lock, [disabled], []]);
  await assert.rejects(
    updateDoctor(invalid.tx, actor(), id, { active: true }, context),
    (e) => e.code === 'DOCTOR_DEPARTMENT_UNAVAILABLE',
  );
  const enabled = fake([
    [{ userId }],
    ...lock,
    [disabled],
    [{ id: dept }],
    [row],
  ]);
  assert.equal(
    (await updateDoctor(enabled.tx, actor(), id, { active: true }, context))
      .active,
    true,
  );
  assert.ok(
    enabled.calls.some((c) => c.params.includes('DOCTOR_PROFILE_ENABLED')),
  );
});
test('department edits preserve referenced history and remove only unreferenced assignments', async () => {
  const changed = { ...row, departmentIds: [nextDept] };
  const blocked = fake([...updateLock, [{ id: nextDept }], [{ used: true }]]);
  await assert.rejects(
    updateDoctor(
      blocked.tx,
      actor(),
      id,
      { departmentIds: [nextDept] },
      context,
    ),
    (e) => e.code === 'DOCTOR_DEPARTMENT_IN_USE',
  );
  assert.ok(!blocked.calls.some((c) => c.sql.includes('DELETE FROM')));
  const f = fake([
    ...updateLock,
    [{ id: nextDept }],
    [{ used: false }],
    [changed],
  ]);
  assert.deepEqual(
    await updateDoctor(
      f.tx,
      actor(),
      id,
      { departmentIds: [nextDept] },
      context,
    ),
    changed,
  );
  const deletion = f.calls.find((c) =>
    c.sql.includes('DELETE FROM "DoctorDepartment"'),
  );
  assert.deepEqual(deletion.params, [hospitalId, id, dept]);
  assert.ok(f.calls.some((c) => c.sql.includes('UPDATE "AuthSession"')));
  const fee = fake([...updateLock, [{ ...row, consultationFee: '750.00' }]]);
  assert.equal(
    (
      await updateDoctor(
        fee.tx,
        actor(),
        id,
        { consultationFee: '750.00' },
        context,
      )
    ).consultationFee,
    '750.00',
  );
  assert.ok(!fee.calls.some((c) => c.sql.includes('UPDATE "AuthSession"')));
  const same = fake([...updateLock]);
  assert.deepEqual(
    await updateDoctor(same.tx, actor(), id, { active: true }, context),
    row,
  );
  assert.ok(!same.calls.some((c) => c.sql.includes('INSERT INTO "AuditLog"')));
});
test('staff department removal cannot orphan an existing doctor profile', async () => {
  const doctorStaff = {
    id: userId,
    hospitalId,
    role: 'DOCTOR',
    active: true,
    name: row.name,
    email: 'doctor@example.invalid',
    phone: null,
    emailVerifiedAt: new Date(),
    passwordChangedAt: new Date(),
    labApprovalAllowed: false,
    departmentIds: [dept],
    departments: [departments[0]],
  };
  const f = fake([...lock, [doctorStaff], [{ departmentId: dept }]]);
  await assert.rejects(
    updateStaff(f.tx, actor(), userId, { departmentIds: [] }, context, {}),
    (e) => e.code === 'STAFF_DOCTOR_DEPARTMENT_IN_USE',
  );
  assert.ok(
    !f.calls.some((c) => c.sql.includes('DELETE FROM "StaffDepartment"')),
  );
});
