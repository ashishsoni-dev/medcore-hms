const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  departmentFee,
  departmentInput,
  departmentQuery,
  departmentScope,
} = require('../dist/departments/department-policy.js');
const {
  listDepartments,
  createDepartment,
  updateDepartment,
} = require('../dist/departments/department-service.js');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const hospitalId = randomUUID(),
  foreign = randomUUID(),
  id = randomUUID(),
  actorId = randomUUID();
const actor = (role) => ({
  id: actorId,
  role,
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
});
const dept = {
  id,
  hospitalId,
  name: 'Fictional Cardiology',
  consultationFee: '500.50',
  active: true,
};
const ctx = { ip: '127.0.0.1', requestId: randomUUID() };
const verified = [{ status: 'VERIFIED' }],
  locked = [{ locked: 1 }];
const fake = (answers = []) => {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params, kind: 'query' });
        assert.ok(answers.length, 'Unexpected query');
        const next = answers.shift();
        return typeof next === 'function' ? next(params) : next;
      },
      $executeRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params, kind: 'execute' });
        return 1;
      },
    },
  };
};
test('currency strings normalize to exact two-place decimals; numeric, rounding, exponent and out-of-range inputs rejected', () => {
  for (const [input, expected] of [
    ['0', '0.00'],
    ['12.3', '12.30'],
    ['500.50', '500.50'],
    ['999999999999.99', '999999999999.99'],
  ])
    assert.equal(departmentFee(input), expected);
  for (const input of [
    0,
    500.5,
    null,
    undefined,
    '',
    '-1',
    '+1',
    '1e3',
    '1.234',
    '01',
    '1.',
    ' 1',
    '1,000',
    '1000000000000',
    'NaN',
    'Infinity',
    '1\n',
  ])
    assert.equal(departmentFee(input), null);
});
test('department bodies whitelist fields, reject tenant, role and coercion, and require meaningful changes', () => {
  assert.deepEqual(
    departmentInput(
      { name: ' Fictional Cardiology ', consultationFee: '500.5' },
      false,
    ),
    { name: dept.name, consultationFee: dept.consultationFee },
  );
  assert.deepEqual(departmentInput({ name: 'Demo' }, false), { name: 'Demo' });
  assert.deepEqual(departmentInput({ active: false }, true), { active: false });
  for (const input of [
    null,
    [],
    {},
    { active: true },
    { name: ' ' },
    { name: 'bad\nname' },
    { name: 'x'.repeat(121) },
    { name: 'Demo', active: 'false' },
    { name: 'Demo', consultationFee: 2 },
    { name: 'Demo', hospitalId },
    { name: 'Demo', role: 'SUPER_ADMIN' },
    JSON.parse('{"__proto__":{},"name":"Demo"}'),
  ])
    assert.equal(departmentInput(input, false), null);
  for (const input of [
    {},
    { name: null },
    { name: undefined },
    { active: undefined },
    { consultationFee: null },
    { id },
  ])
    assert.equal(departmentInput(input, true), null);
});
test('department query is bounded, handles Express null prototype, rejects duplicate/unknown params', () => {
  assert.deepEqual(departmentQuery({}), {
    page: 1,
    limit: 20,
    search: '',
    active: null,
  });
  assert.deepEqual(
    departmentQuery(
      Object.assign(Object.create(null), {
        page: '2',
        limit: '5',
        search: ' Demo ',
        active: 'false',
      }),
    ),
    { page: 2, limit: 5, search: 'Demo', active: false },
  );
  for (const input of [
    { page: '0' },
    { limit: '101' },
    { page: '100001' },
    { page: ['1', '2'] },
    { active: '0' },
    { active: true },
    { search: '\0' },
    { hospitalId },
    { search: ['a', 'b'] },
    JSON.parse('{"__proto__":"x"}'),
  ])
    assert.equal(departmentQuery(input), null);
});
test('role scope matches the approved matrix and denies foreign tenant, disabled account, forged permission, and unauthorized query before SQL', async () => {
  const { tx, calls } = fake();
  for (const role of ROLES) {
    const a = actor(role);
    assert.equal(departmentScope(a, hospitalId, 'read'), role !== 'PATIENT');
    assert.equal(
      departmentScope(a, hospitalId, 'create'),
      ['SUPER_ADMIN', 'HOSPITAL_ADMIN'].includes(role),
    );
    assert.equal(
      departmentScope(a, hospitalId, 'edit'),
      role === 'HOSPITAL_ADMIN',
    );
    assert.equal(departmentScope(a, foreign, 'read'), role === 'SUPER_ADMIN');
    if (role !== 'SUPER_ADMIN') {
      await assert.rejects(
        listDepartments(tx, a, foreign, departmentQuery({})),
        (e) => e.status === 404,
      );
      await assert.rejects(
        createDepartment(tx, a, foreign, { name: 'Demo' }, ctx),
        (e) => e.status === 404,
      );
    }
    if (role !== 'HOSPITAL_ADMIN')
      await assert.rejects(
        updateDepartment(tx, a, id, { active: false }, ctx),
        (e) => e.status === 404,
      );
  }
  assert.equal(
    departmentScope(
      { ...actor('HOSPITAL_ADMIN'), active: false },
      hospitalId,
      'read',
    ),
    false,
  );
  assert.equal(
    departmentScope(
      { ...actor('HOSPITAL_ADMIN'), permissions: [] },
      hospitalId,
      'edit',
    ),
    false,
  );
  assert.equal(calls.length, 0);
});
test('list has explicit hospital filter, stable order and exact projected fee; missing hospital fails closed', async () => {
  const { tx, calls } = fake([verified, [{ total: 21, items: [dept] }]]);
  const result = await listDepartments(
    tx,
    actor('NURSE'),
    hospitalId,
    departmentQuery({ page: '2', search: "';--", active: 'true' }),
  );
  assert.deepEqual(result, {
    success: true,
    data: [dept],
    meta: { page: 2, limit: 20, total: 21, totalPages: 2 },
  });
  assert.ok(calls[1].sql.includes('"hospitalId"='));
  assert.ok(calls[1].sql.includes('ORDER BY lower(name),id'));
  assert.ok(calls[1].params.includes(hospitalId));
  assert.ok(calls[1].params.includes("';--"));
  assert.ok(!calls[1].sql.includes("';--"));
  const empty = fake([[]]);
  await assert.rejects(
    listDepartments(
      empty.tx,
      actor('SUPER_ADMIN'),
      foreign,
      departmentQuery({}),
    ),
    (e) => e.status === 404,
  );
});
test('creation locks verified hospital and namespace, rejects case-variant names and writes audit in same transaction', async () => {
  const { tx, calls } = fake([
    verified,
    locked,
    [],
    (params) => [{ ...dept, id: params[0] }],
  ]);
  const result = await createDepartment(
    tx,
    actor('SUPER_ADMIN'),
    hospitalId,
    { name: dept.name, consultationFee: dept.consultationFee },
    ctx,
  );
  assert.equal(result.hospitalId, hospitalId);
  assert.ok(calls[0].sql.includes('FOR SHARE'));
  assert.ok(calls[1].sql.includes('pg_advisory_xact_lock'));
  assert.ok(calls[2].sql.includes('lower("name")'));
  assert.ok(calls[3].sql.includes('ON CONFLICT'));
  assert.ok(calls[4].params.includes(result.id));
  assert.ok(calls[4].params.includes(actorId));
  assert.ok(calls[4].params.includes('DEPARTMENT_CREATED'));
  const duplicate = fake([verified, locked, [{ id }]]);
  await assert.rejects(
    createDepartment(
      duplicate.tx,
      actor('HOSPITAL_ADMIN'),
      hospitalId,
      { name: 'fictional cardiology' },
      ctx,
    ),
    (e) => e.code === 'DEPARTMENT_NAME_EXISTS',
  );
  assert.equal(duplicate.calls.length, 3);
  const pending = fake([[{ status: 'PENDING' }]]);
  await assert.rejects(
    createDepartment(
      pending.tx,
      actor('SUPER_ADMIN'),
      hospitalId,
      { name: 'Demo' },
      ctx,
    ),
    (e) => e.code === 'HOSPITAL_NOT_VERIFIED',
  );
  assert.equal(pending.calls.length, 1);
});
test('edit derives hospital from authenticated account, locks row, rejects foreign ids, and audits only actual changes', async () => {
  const next = { ...dept, name: 'Changed', consultationFee: '625.75' };
  const { tx, calls } = fake([verified, locked, [dept], [], [next]]);
  assert.deepEqual(
    await updateDepartment(
      tx,
      actor('HOSPITAL_ADMIN'),
      id,
      { name: next.name, consultationFee: next.consultationFee },
      ctx,
    ),
    next,
  );
  assert.ok(calls[2].sql.includes('FOR UPDATE'));
  assert.deepEqual(calls[2].params, [hospitalId, id]);
  assert.ok(calls[5].params.includes('DEPARTMENT_UPDATED'));
  const same = fake([verified, locked, [dept]]);
  assert.deepEqual(
    await updateDepartment(
      same.tx,
      actor('HOSPITAL_ADMIN'),
      id,
      { active: true },
      ctx,
    ),
    dept,
  );
  assert.equal(same.calls.length, 3);
  const missing = fake([verified, locked, []]);
  await assert.rejects(
    updateDepartment(
      missing.tx,
      actor('HOSPITAL_ADMIN'),
      foreign,
      { name: 'No' },
      ctx,
    ),
    (e) => e.status === 404,
  );
  assert.equal(missing.calls.length, 3);
});
test('deactivation checks staff, doctors, and open appointments; historical records retained and reactivation audited', async () => {
  const used = fake([verified, locked, [dept], [{ used: true }]]);
  await assert.rejects(
    updateDepartment(
      used.tx,
      actor('HOSPITAL_ADMIN'),
      id,
      { active: false },
      ctx,
    ),
    (e) => e.code === 'DEPARTMENT_IN_USE',
  );
  assert.equal(used.calls.length, 4);
  for (const table of ['StaffDepartment', 'DoctorDepartment', 'Appointment'])
    assert.ok(used.calls[3].sql.includes(`"${table}"`));
  const inactive = { ...dept, active: false };
  const free = fake([verified, locked, [dept], [{ used: false }], [inactive]]);
  assert.deepEqual(
    await updateDepartment(
      free.tx,
      actor('HOSPITAL_ADMIN'),
      id,
      { active: false },
      ctx,
    ),
    inactive,
  );
  assert.ok(free.calls[5].params.includes('DEPARTMENT_DEACTIVATED'));
  assert.ok(free.calls.every((c) => !c.sql.includes('DELETE FROM')));
  const restore = fake([verified, locked, [inactive], [dept]]);
  assert.deepEqual(
    await updateDepartment(
      restore.tx,
      actor('HOSPITAL_ADMIN'),
      id,
      { active: true },
      ctx,
    ),
    dept,
  );
  assert.ok(restore.calls[4].params.includes('DEPARTMENT_REACTIVATED'));
});
