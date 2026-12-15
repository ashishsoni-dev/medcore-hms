const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const {
  slotQuery,
  expandSlots,
  localDate,
  withinHorizon,
  addDays,
} = require('../dist/availability/slot-policy.js');
const {
  cachedWindows,
  slotCacheKey,
} = require('../dist/availability/slot-cache.js');
const {
  getBookableSlots,
  bookableDepartmentQuery,
  bookableDepartments,
} = require('../dist/availability/slot-service.js');
const {
  getBookableSchedule,
} = require('../dist/availability/availability-service.js');
const { roleGrants, ROLES } = require('../dist/auth/role-grants.js');
const hospitalId = randomUUID(),
  doctorId = randomUUID(),
  userId = randomUUID(),
  dept = randomUUID(),
  second = randomUUID(),
  patientId = randomUUID(),
  slotId = randomUUID();
const schedule = {
  hospitalId,
  doctorId,
  doctorName: 'Fictional Doctor',
  timeZone: 'Asia/Kolkata',
  revision: 'a'.repeat(64),
  departments: [
    { id: dept, name: 'Fictional Department', active: true },
    { id: second, name: 'Other Department', active: false },
  ],
  windows: [
    {
      weekday: 1,
      startTime: '09:00',
      endTime: '11:10',
      slotMinutes: 30,
      departmentId: dept,
    },
    {
      weekday: 1,
      startTime: '11:10',
      endTime: '12:10',
      slotMinutes: 30,
      departmentId: second,
    },
  ],
  exceptions: [
    {
      date: '2027-01-04',
      unavailable: true,
      startTime: '09:30',
      endTime: '10:00',
    },
  ],
};
const query = { from: '2027-01-04', to: '2027-01-04', departmentId: dept };
const now = new Date('2027-01-04T03:45:00.000Z');
const secret = randomBytes(32),
  context = { ip: '127.0.0.1', requestId: randomUUID() };
const actor = (role = 'RECEPTIONIST', extra = {}) => ({
  id: randomUUID(),
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  role,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
  ...(role === 'PATIENT' ? { patientId } : {}),
  ...extra,
});
function memoryCache() {
  const values = new Map(),
    calls = [];
  return {
    values,
    calls,
    get: async (key) => {
      calls.push(['get', key]);
      return values.get(key) ?? null;
    },
    setEx: async (key, ttl, value) => {
      calls.push(['setEx', key, ttl]);
      values.set(key, value);
    },
  };
}
function fake(answers = [], changed = 1) {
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
        return changed;
      },
    },
  };
}
const scopeAnswers = () => [
  [{ userId }],
  [{ timeZone: schedule.timeZone }],
  [{ locked: 1 }],
  [{ name: schedule.doctorName }],
  schedule.departments,
  [
    {
      weekday: 1,
      startMinute: 540,
      endMinute: 670,
      slotMinutes: 30,
      departmentId: dept,
    },
    {
      weekday: 1,
      startMinute: 670,
      endMinute: 730,
      slotMinutes: 30,
      departmentId: second,
    },
  ],
  [{ date: query.from, unavailable: true, startMinute: 570, endMinute: 600 }],
];

test('slot query requires canonical dates, at most seven days, one department and a bounded local horizon', () => {
  assert.deepEqual(slotQuery(query), query);
  assert.deepEqual(
    slotQuery(
      Object.assign(Object.create(null), { from: query.from, to: query.to }),
    ),
    { ...query, departmentId: null },
  );
  for (const bad of [
    { ...query, from: '2027-02-29' },
    { ...query, to: '2027-01-11' },
    { ...query, to: '2027-01-03' },
    { ...query, departmentId: [dept, second] },
    { ...query, hospitalId },
    { ...query, from: [query.from] },
    { from: query.from },
    [],
  ])
    assert.equal(slotQuery(bad), null);
  assert.equal(
    localDate('Asia/Kolkata', Date.parse('2027-01-03T19:00:00Z')),
    '2027-01-04',
  );
  assert.equal(withinHorizon(query, '2027-01-04'), true);
  assert.equal(withinHorizon(query, '2027-01-05'), false);
  assert.equal(
    withinHorizon({ ...query, to: addDays(query.from, 91) }, query.from),
    false,
  );
});
test('slot expansion respects partial and full-day exceptions, half-open boundaries, active departments and leftover minutes', () => {
  const slots = expandSlots(schedule, query);
  assert.deepEqual(
    slots.map((s) => [s.startsAt, s.endsAt]),
    [
      ['2027-01-04T03:30:00.000Z', '2027-01-04T04:00:00.000Z'],
      ['2027-01-04T04:30:00.000Z', '2027-01-04T05:00:00.000Z'],
      ['2027-01-04T05:00:00.000Z', '2027-01-04T05:30:00.000Z'],
    ],
  );
  assert.ok(slots.every((s) => s.departmentId === dept));
  assert.deepEqual(
    expandSlots(
      { ...schedule, exceptions: [{ date: query.from, unavailable: true }] },
      query,
    ),
    [],
  );
  assert.deepEqual(
    expandSlots(schedule, { ...query, from: '2027-01-05', to: '2027-01-05' }),
    [],
  );
});
test('daylight-saving gaps and repeated minutes are not offered as ambiguous slots; midnight and offsets remain exact', () => {
  const s = {
    ...schedule,
    timeZone: 'America/New_York',
    exceptions: [],
    windows: [
      {
        weekday: 0,
        startTime: '00:00',
        endTime: '04:00',
        slotMinutes: 30,
        departmentId: dept,
      },
    ],
  };
  const spring = expandSlots(s, {
    from: '2027-03-14',
    to: '2027-03-14',
    departmentId: null,
  });
  assert.ok(spring.some((w) => w.startsAt === '2027-03-14T05:00:00.000Z'));
  assert.ok(spring.some((w) => w.startsAt === '2027-03-14T07:00:00.000Z'));
  assert.ok(!spring.some((w) => w.startsAt === '2027-03-14T06:30:00.000Z'));
  const fall = expandSlots(s, {
    from: '2027-11-07',
    to: '2027-11-07',
    departmentId: null,
  });
  assert.ok(fall.some((w) => w.startsAt === '2027-11-07T04:00:00.000Z'));
  assert.ok(
    !fall.some(
      (w) =>
        w.startsAt >= '2027-11-07T05:00:00.000Z' &&
        w.startsAt < '2027-11-07T07:00:00.000Z',
    ),
  );
  const midnight = expandSlots(
    {
      ...schedule,
      exceptions: [],
      windows: [
        {
          weekday: 1,
          startTime: '23:30',
          endTime: '24:00',
          slotMinutes: 30,
          departmentId: dept,
        },
      ],
    },
    query,
  );
  assert.deepEqual(
    midnight.map((w) => w.endsAt),
    ['2027-01-04T18:30:00.000Z'],
  );
});
test('cache uses a signed tenant/doctor/revision/date key and exact 60-second TTL; corrupt entries and outage recompute safely', async () => {
  const cache = memoryCache(),
    key = slotCacheKey(schedule, query);
  const first = await cachedWindows(cache, secret, schedule, query);
  assert.equal(cache.calls.at(-1)[2], 60);
  assert.deepEqual(
    await cachedWindows(cache, secret, schedule, {
      ...query,
      departmentId: second,
    }),
    first,
  );
  assert.equal(cache.calls.filter((c) => c[0] === 'setEx').length, 1);
  assert.notEqual(
    slotCacheKey({ ...schedule, hospitalId: second }, query),
    key,
  );
  assert.notEqual(
    slotCacheKey({ ...schedule, revision: 'b'.repeat(64) }, query),
    key,
  );
  cache.values.set(key, cache.values.get(key).replace(/\]$/, ' , {}]'));
  assert.deepEqual(await cachedWindows(cache, secret, schedule, query), first);
  assert.equal(cache.calls.filter((c) => c[0] === 'setEx').length, 2);
  assert.deepEqual(
    await cachedWindows(
      {
        get: async () => {
          throw Error('outage');
        },
        setEx: async () => {
          throw Error('outage');
        },
      },
      secret,
      schedule,
      query,
    ),
    first,
  );
  const revised = {
    ...schedule,
    revision: 'b'.repeat(64),
    exceptions: [{ date: query.from, unavailable: true }],
  };
  assert.deepEqual(await cachedWindows(cache, secret, revised, query), []);
});
test('bookable schedule checks every role and patient account; unrelated grants and missing/cross-hospital targets fail before generation', async () => {
  for (const role of ROLES) {
    const f = fake(scopeAnswers());
    if (
      ['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST', 'PATIENT'].includes(
        role,
      )
    ) {
      assert.equal(
        (await getBookableSchedule(f.tx, actor(role), doctorId)).doctorId,
        doctorId,
      );
      assert.ok(f.calls[0].params.includes(hospitalId));
      assert.match(f.calls[0].sql, /FOR UPDATE OF u/);
    } else {
      await assert.rejects(
        getBookableSchedule(f.tx, actor(role), doctorId),
        (e) => e.status === 404,
      );
      assert.equal(f.calls.length, 0);
    }
  }
  const invalid = fake();
  await assert.rejects(
    getBookableSchedule(
      invalid.tx,
      actor('PATIENT', { patientId: undefined }),
      doctorId,
    ),
    (e) => e.status === 404,
  );
  assert.equal(invalid.calls.length, 0);
  await assert.rejects(
    getBookableSchedule(fake([[]]).tx, actor(), doctorId),
    (e) => e.status === 404,
  );
});
test('bookable departments project only active scoped departments and enforce approved roles and pagination', async () => {
  assert.equal(bookableDepartmentQuery({ hospitalId }), null);
  assert.equal(bookableDepartmentQuery({ page: ['1'] }), null);
  assert.equal(bookableDepartmentQuery({ search: 'other' }), null);
  assert.deepEqual(bookableDepartmentQuery({ page: '2', limit: '10' }), {
    page: 2,
    limit: 10,
    search: '',
    active: null,
  });
  const f = fake([
    [
      {
        total: 1,
        items: [
          { id: dept, name: 'Fictional', hospitalId, private: 'discard' },
        ],
      },
    ],
  ]);
  assert.deepEqual(
    await bookableDepartments(f.tx, actor(), { page: 1, limit: 20 }),
    {
      success: true,
      data: [{ id: dept, name: 'Fictional' }],
      meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
    },
  );
  assert.match(f.calls[0].sql, /"StaffDepartment"/);
  assert.ok(f.calls[0].params.includes(hospitalId));
  const denied = fake();
  await assert.rejects(
    bookableDepartments(denied.tx, actor('NURSE'), { page: 1, limit: 20 }),
    (e) => e.status === 403,
  );
  assert.equal(denied.calls.length, 0);
});
test('slot materialization uses parameterized candidate windows and live doctor/patient overlap checks even on cache hits; returns safe projection', async () => {
  const cache = memoryCache(),
    row = {
      id: slotId,
      doctorId,
      departmentId: dept,
      startsAt: new Date('2027-01-04T04:30:00Z'),
      endsAt: new Date('2027-01-04T05:00:00Z'),
      private: 'discard',
    };
  for (let i = 0; i < 2; i++) {
    const f = fake([...scopeAnswers(), [{ now }], [row]], i === 0 ? 1 : 0);
    const result = await getBookableSlots(
      f.tx,
      actor('PATIENT'),
      doctorId,
      query,
      cache,
      secret,
      context,
    );
    assert.deepEqual(result.slots, [
      {
        id: slotId,
        doctorId,
        departmentId: dept,
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt.toISOString(),
      },
    ]);
    assert.deepEqual(result.occupied, []);
    const write = f.calls.find((c) =>
        c.sql.includes('INSERT INTO "AppointmentSlot"'),
      ),
      read = f.calls.find((c) => c.sql.includes('SELECT s."id"'));
    for (const call of [write, read]) {
      assert.ok(call.params.includes(patientId));
      assert.match(call.sql, /"status" NOT IN \('CANCELLED','NO_SHOW'\)/);
      assert.match(call.sql, /"startsAt"<.+"endsAt"/);
      assert.match(call.sql, /"endsAt">.+"startsAt"/);
    }
    assert.ok(
      !JSON.parse(write.params[0]).some(
        (w) => w.startsAt === '2027-01-04T03:30:00.000Z',
      ),
    );
    assert.equal(
      f.calls.filter((c) => c.sql.includes('DOCTOR_SLOTS_MATERIALIZED')).length,
      i === 0 ? 1 : 0,
    );
  }
  assert.equal(cache.calls.filter((c) => c[0] === 'setEx').length, 1);
});
test('administrative occupied windows contain no patient identities; invalid dates and inactive departments cause no writes', async () => {
  const row = {
    departmentId: dept,
    startsAt: new Date('2027-01-04T04:30:00Z'),
    endsAt: new Date('2027-01-04T05:00:00Z'),
    patientId,
  };
  const f = fake([...scopeAnswers(), [{ now }], [], [row]], 0);
  const data = await getBookableSlots(
    f.tx,
    actor('HOSPITAL_ADMIN'),
    doctorId,
    query,
    memoryCache(),
    secret,
    context,
  );
  assert.deepEqual(data.occupied, [
    {
      departmentId: dept,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
    },
  ]);
  const bad = fake([...scopeAnswers()]);
  await assert.rejects(
    getBookableSlots(
      bad.tx,
      actor(),
      doctorId,
      { ...query, departmentId: second },
      memoryCache(),
      secret,
      context,
    ),
    (e) => e.status === 404,
  );
  assert.ok(bad.calls.every((c) => !c.write));
  const past = fake([
    ...scopeAnswers(),
    [{ now: new Date('2027-01-05T03:45:00Z') }],
  ]);
  await assert.rejects(
    getBookableSlots(
      past.tx,
      actor(),
      doctorId,
      query,
      memoryCache(),
      secret,
      context,
    ),
    (e) => e.status === 400,
  );
  assert.ok(past.calls.every((c) => !c.write));
});
