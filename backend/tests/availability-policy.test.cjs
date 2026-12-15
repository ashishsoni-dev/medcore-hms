const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  scheduleInput,
  scheduleScope,
  minute,
  calendarDate,
} = require('../dist/availability/availability-policy.js');
const {
  getSchedule,
  saveSchedule,
} = require('../dist/availability/availability-service.js');
const { roleGrants, ROLES } = require('../dist/auth/role-grants.js');
const hospitalId = randomUUID(),
  id = randomUUID(),
  uid = randomUUID(),
  dep = randomUUID(),
  other = randomUUID();
const context = { ip: '127.0.0.1', requestId: randomUUID() };
const w = {
  weekday: 1,
  startTime: '09:00',
  endTime: '12:00',
  slotMinutes: 30,
  departmentId: dep,
};
const e = {
  date: '2028-02-29',
  unavailable: true,
  startTime: '09:00',
  endTime: '10:00',
};
const input = {
  timeZone: 'Asia/Kolkata',
  revision: '0'.repeat(64),
  windows: [w],
  exceptions: [e],
};
const actor = (role = 'HOSPITAL_ADMIN', extra = {}) => ({
  id: role === 'DOCTOR' ? uid : randomUUID(),
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  role,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
  ...(role === 'DOCTOR' ? { doctorId: id } : {}),
  ...extra,
});
function fake(answers = []) {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params, write: false });
        assert.ok(answers.length, 'Unexpected query');
        return answers.shift();
      },
      $executeRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params, write: true });
        return 1;
      },
    },
  };
}
const departments = [{ id: dep, name: 'Fictional Department', active: true }];
const scopeAnswers = () => [
  [{ userId: uid }],
  [{ timeZone: input.timeZone }],
  [{ locked: 1 }],
  [{ name: 'Fictional Doctor' }],
];
const emptyAnswers = () => [departments, [], []];
const populatedAnswers = () => [
  departments,
  [
    {
      weekday: 1,
      startMinute: 540,
      endMinute: 720,
      slotMinutes: 30,
      departmentId: dep,
    },
  ],
  [{ date: e.date, unavailable: true, startMinute: 540, endMinute: 600 }],
];

test('schedule validates exact local clock, calendar dates, duration, bounds and unknown fields', () => {
  assert.deepEqual(scheduleInput(input), input);
  assert.equal(minute('24:00'), null);
  assert.equal(minute('24:00', true), 1440);
  assert.equal(calendarDate('2027-02-29'), false);
  for (const bad of [
    { ...input, hospitalId },
    { ...input, timeZone: 'bad' },
    { ...input, revision: 'bad' },
    { ...input, windows: Array(49).fill(w) },
    { ...input, exceptions: Array(49).fill(e) },
    { ...input, windows: [{ ...w, weekday: '1' }] },
    { ...input, windows: [{ ...w, slotMinutes: 4 }] },
    { ...input, windows: [{ ...w, slotMinutes: 121 }] },
    { ...input, windows: [{ ...w, startTime: '9:00' }] },
    { ...input, windows: [{ ...w, endTime: '09:15' }] },
    { ...input, windows: [{ ...w, doctorId: id }] },
    { ...input, exceptions: [{ ...e, unavailable: false }] },
    { ...input, exceptions: [{ date: '2027-02-29', unavailable: true }] },
    {
      ...input,
      exceptions: [{ date: e.date, unavailable: true, startTime: '09:00' }],
    },
  ])
    assert.equal(scheduleInput(bad), null);
});
test('overlaps rejected across departments; adjacent windows and partial exceptions accepted, full day conflicts rejected', () => {
  assert.equal(
    scheduleInput({
      ...input,
      windows: [
        w,
        { ...w, departmentId: other, startTime: '10:00', endTime: '13:00' },
      ],
    }),
    null,
  );
  const next = {
    ...w,
    startTime: '12:00',
    endTime: '13:00',
    departmentId: other,
  };
  assert.deepEqual(scheduleInput({ ...input, windows: [next, w] }).windows, [
    w,
    next,
  ]);
  assert.equal(
    scheduleInput({
      ...input,
      exceptions: [e, { date: e.date, unavailable: true }],
    }),
    null,
  );
  assert.ok(
    scheduleInput({
      ...input,
      exceptions: [e, { ...e, startTime: '10:00', endTime: '11:00' }],
    }),
  );
  assert.ok(
    scheduleInput({
      ...input,
      exceptions: [{ date: e.date, unavailable: true }],
    }),
  );
});
test('only own doctor and hospital administrator with live grants access schedule', async () => {
  for (const role of ROLES)
    for (const verb of ['GET', 'PUT'])
      assert.equal(
        !!scheduleScope(actor(role), id, `${verb} /doctors/:id/availability`),
        ['HOSPITAL_ADMIN', 'DOCTOR'].includes(role),
      );
  const denied = fake();
  await assert.rejects(
    getSchedule(denied.tx, actor('DOCTOR', { doctorId: other }), id),
    (error) => error.status === 404,
  );
  await assert.rejects(
    getSchedule(denied.tx, actor('HOSPITAL_ADMIN', { permissions: [] }), id),
    (error) => error.status === 404,
  );
  assert.equal(denied.calls.length, 0);
  await assert.rejects(
    getSchedule(fake([[]]).tx, actor(), id),
    (error) => error.status === 404,
  );
});
test('reads derive tenant, lock account and namespace, and project canonical schedule with revision', async () => {
  const f = fake([...scopeAnswers(), ...populatedAnswers()]);
  const result = await getSchedule(f.tx, actor(), id);
  assert.deepEqual(result.windows, [w]);
  assert.deepEqual(result.exceptions, [e]);
  assert.equal(result.hospitalId, hospitalId);
  assert.equal(result.doctorId, id);
  assert.match(result.revision, /^[a-f0-9]{64}$/);
  assert.match(f.calls[0].sql, /FOR UPDATE OF u/);
  assert.match(f.calls[2].sql, /94672777/);
  assert.ok(f.calls[0].params.includes(hospitalId));
  assert.ok(f.calls[0].params.includes(id));
  assert.ok(f.calls.every((c) => !c.write));
  await assert.rejects(
    getSchedule(
      fake([...scopeAnswers(), [], ...populatedAnswers().slice(1)]).tx,
      actor(),
      id,
    ),
    (err) => err.code === 'SCHEDULE_UNAVAILABLE',
  );
});
test('writes reject stale revisions, forged department and active dependencies before any write; no-op does not audit', async () => {
  const initial = await getSchedule(
    fake([...scopeAnswers(), ...emptyAnswers()]).tx,
    actor(),
    id,
  );
  for (const [body, answers, code] of [
    [input, [], 'SCHEDULE_CHANGED'],
    [
      {
        ...input,
        revision: initial.revision,
        windows: [{ ...w, departmentId: other }],
      },
      [],
      'DOCTOR_DEPARTMENT_UNAVAILABLE',
    ],
    [
      { ...input, revision: initial.revision },
      [[{ used: true }]],
      'SCHEDULE_IN_USE',
    ],
  ]) {
    const f = fake([...scopeAnswers(), ...emptyAnswers(), ...answers]);
    await assert.rejects(
      saveSchedule(f.tx, actor(), id, body, context),
      (err) => err.code === code,
    );
    assert.ok(f.calls.every((c) => !c.write));
  }
  const f = fake([...scopeAnswers(), ...emptyAnswers()]);
  assert.deepEqual(
    await saveSchedule(f.tx, actor(), id, initial, context),
    initial,
  );
  assert.ok(f.calls.every((c) => !c.write));
});
test('schedule replacement retires future slots and audits atomically without changing appointments', async () => {
  const initial = await getSchedule(
    fake([...scopeAnswers(), ...emptyAnswers()]).tx,
    actor(),
    id,
  );
  const f = fake([
    ...scopeAnswers(),
    ...emptyAnswers(),
    [{ used: false }],
    ...populatedAnswers(),
  ]);
  const result = await saveSchedule(
    f.tx,
    actor(),
    id,
    { ...input, revision: initial.revision },
    context,
  );
  assert.notEqual(result.revision, initial.revision);
  assert.deepEqual(result.windows, [w]);
  assert.deepEqual(result.exceptions, [e]);
  const writes = f.calls.filter((c) => c.write);
  assert.equal(writes.length, 6);
  assert.ok(
    writes.every((c) => c.params.includes(hospitalId) && c.params.includes(id)),
  );
  assert.match(writes.at(-1).sql, /DOCTOR_SCHEDULE_UPDATED/);
  assert.ok(!writes.some((c) => c.sql.includes('"Appointment"')));
  assert.match(writes[0].sql, /UPDATE "AppointmentSlot" SET "active"=false/);
  assert.match(writes[0].sql, /"endsAt">clock_timestamp\(\)/);
  assert.match(
    f.calls.find((c) => c.sql.includes('AS used')).sql,
    /"Appointment"/,
  );
});
