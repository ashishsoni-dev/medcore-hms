const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const {
  emergencyBookingInput,
  canSetAppointmentStatus,
  bookingInput,
  bookingPatient,
  appointmentQuery,
  appointmentScope,
  appointmentMutation,
  canMutateAppointment,
  validAppointmentChange,
} = require('../dist/appointments/appointment-policy.js');
const {
  bookEmergency,
  bookAppointment,
  listAppointments,
  readAppointment,
  appointmentFilterOptions,
} = require('../dist/appointments/appointment-service.js');
const {
  manageAppointment,
  readAppointmentDetail,
} = require('../dist/appointments/appointment-management.js');
const { roleGrants, ROLES } = require('../dist/auth/role-grants.js');
const hospitalId = randomUUID(),
  patientId = randomUUID(),
  doctorId = randomUUID(),
  userId = randomUUID(),
  departmentId = randomUUID(),
  slotId = randomUUID(),
  other = randomUUID(),
  context = { ip: '127.0.0.1', requestId: randomUUID() };
const body = { doctorId, departmentId, slotId };
const actor = (role = 'RECEPTIONIST', extra = {}) => ({
  id: randomUUID(),
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  role,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
  ...(role === 'PATIENT'
    ? { patientId }
    : role === 'DOCTOR'
      ? { doctorId }
      : {}),
  ...extra,
});
const from = '2027-01-04',
  slot = {
    startsAt: new Date(from + 'T03:30:00.000Z'),
    endsAt: new Date(from + 'T04:00:00.000Z'),
  };
const now = new Date(from + 'T02:30:00.000Z');
const summary = {
  id: other,
  hospitalId,
  patientId,
  doctorId,
  departmentId,
  startsAt: slot.startsAt.toISOString(),
  endsAt: slot.endsAt.toISOString(),
  status: 'PENDING',
  emergency: false,
  version: 0,
  hospitalName: 'Fictional Hospital',
  doctorName: 'Fictional Doctor',
  patientName: 'Fictional Patient',
  patientNumber: 'DEMO-1',
  departmentName: 'Fictional Department',
  timeZone: 'Asia/Kolkata',
};
function scopeAnswers(exceptions = []) {
  return [
    [{ userId }],
    [{ timeZone: 'Asia/Kolkata' }],
    [{ locked: 1 }],
    [{ name: 'Fictional Doctor' }],
    [{ id: departmentId, name: 'Fictional Department', active: true }],
    [
      {
        weekday: 1,
        startMinute: 540,
        endMinute: 600,
        slotMinutes: 30,
        departmentId,
      },
    ],
    exceptions,
  ];
}
function fake(answers = []) {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params, write: false });
        assert.ok(answers.length, 'Unexpected query');
        const answer = answers.shift();
        return typeof answer === 'function' ? answer(params) : answer;
      },
      $executeRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params, write: true });
        return 1;
      },
    },
  };
}

test('booking input accepts identifiers only, never caller time, status, tenant, reason or price', () => {
  assert.deepEqual(bookingInput(body), body);
  assert.deepEqual(bookingInput({ ...body, patientId }), {
    ...body,
    patientId,
  });
  for (const bad of [
    { ...body, hospitalId },
    { ...body, patientId: null },
    { ...body, patientId: undefined },
    { ...body, slotId: [slotId] },
    { ...body, startsAt: summary.startsAt },
    { ...body, status: 'CONFIRMED' },
    { ...body, emergency: true },
    { ...body, fee: 1 },
    [],
    null,
    Object.assign(Object.create(null), body),
  ])
    assert.equal(bookingInput(bad), null);
  assert.equal(bookingInput({ doctorId, departmentId }), null);
});
test('booking identity derives own patient from actor and rejects every unrelated role or forged patient selection', async () => {
  for (const role of ROLES) {
    const a = actor(role);
    assert.equal(
      bookingPatient(
        a,
        role === 'RECEPTIONIST' ? { ...body, patientId } : body,
      ),
      ['PATIENT', 'RECEPTIONIST'].includes(role) ? patientId : null,
    );
  }
  const p = actor('PATIENT');
  assert.equal(bookingPatient(p, { ...body, patientId }), null);
  assert.equal(bookingPatient(p, { ...body, patientId: other }), null);
  assert.equal(
    bookingPatient(actor('PATIENT', { patientId: undefined }), body),
    null,
  );
  assert.equal(bookingPatient(actor('RECEPTIONIST'), body), null);
  assert.equal(
    bookingPatient(actor('RECEPTIONIST', { active: false }), {
      ...body,
      patientId,
    }),
    null,
  );
  const f = fake();
  await assert.rejects(
    bookAppointment(f.tx, p, { ...body, patientId }, context),
    (e) => e.status === 403,
  );
  assert.equal(f.calls.length, 0);
});
test('list filters are bounded, canonical, literal, and cannot select a different patient or hospital', () => {
  const q = appointmentQuery(
    Object.assign(Object.create(null), {
      from,
      to: from,
      status: 'PENDING',
      doctorId,
      departmentId,
      search: '  % _  ',
      page: '2',
      limit: '10',
    }),
  );
  assert.deepEqual(q, {
    from,
    to: from,
    status: 'PENDING',
    doctorId,
    departmentId,
    search: '% _',
    page: 2,
    limit: 10,
  });
  for (const bad of [
    { page: '01' },
    { limit: '101' },
    { search: 'x'.repeat(121) },
    { from: '2027-02-29' },
    { from, to: '2027-01-03' },
    { status: ['PENDING'] },
    { doctorId: [doctorId] },
    { departmentId: 'bad' },
    { patientId },
    { hospitalId },
  ])
    assert.equal(appointmentQuery(bad), null);
});
test('list and detail restrict all nine roles and apply tenant, assigned doctor or own patient before counting', async () => {
  for (const role of ROLES) {
    const a = actor(role),
      scope = appointmentScope(a, 'GET /appointments');
    assert.equal(
      !!scope,
      ['PATIENT', 'DOCTOR', 'HOSPITAL_ADMIN', 'RECEPTIONIST'].includes(role),
    );
  }
  assert.equal(
    appointmentScope(
      actor('DOCTOR', { doctorId: undefined }),
      'GET /appointments',
    ),
    null,
  );
  const q = appointmentQuery({ status: 'PENDING', search: '%', departmentId });
  for (const role of ['PATIENT', 'DOCTOR', 'RECEPTIONIST', 'HOSPITAL_ADMIN']) {
    const f = fake([
      [{ total: 1, items: [{ ...summary, private: 'discard' }] }],
    ]);
    const result = await listAppointments(f.tx, actor(role), q);
    assert.deepEqual(result.data, [summary]);
    const call = f.calls[0];
    assert.ok(call.params.includes(hospitalId));
    if (role === 'PATIENT') assert.ok(call.params.includes(patientId));
    if (role === 'DOCTOR') assert.ok(call.params.includes(doctorId));
    assert.match(call.sql, /ORDER BY "startsAt" DESC,id/);
    assert.match(call.sql, /a\."deletedAt" IS NULL/);
    assert.match(call.sql, /AT TIME ZONE h\."timeZone"/);
  }
  const missing = fake([[{ total: 0, items: [] }]]);
  await assert.rejects(
    readAppointment(missing.tx, actor('PATIENT'), other),
    (e) => e.status === 404,
  );
  const denied = fake();
  await assert.rejects(
    listAppointments(denied.tx, actor('SUPER_ADMIN'), q),
    (e) => e.status === 403,
  );
  assert.equal(denied.calls.length, 0);
});
test('booking locks doctor namespace, active patient and slot, revalidates schedule without Redis, inserts exact server times and audits once', async () => {
  const f = fake([
    ...scopeAnswers(),
    [{ locked: 1 }],
    [{ id: patientId }],
    [slot],
    [{ now }],
    [{ id: other }],
    [{ total: 1, items: [summary] }],
  ]);
  const result = await bookAppointment(f.tx, actor('PATIENT'), body, context);
  assert.deepEqual(result, summary);
  const doctorLock = f.calls.findIndex((c) =>
      c.sql.includes('FOR UPDATE OF u'),
    ),
    deptLock = f.calls.findIndex((c) => c.sql.includes('94672777')),
    patientLock = f.calls.findIndex((c) => c.sql.includes('94672778')),
    patientRow = f.calls.findIndex(
      (c) => c.sql.includes('FROM "Patient"') && c.sql.includes('FOR UPDATE'),
    ),
    slotRow = f.calls.findIndex(
      (c) =>
        c.sql.includes('FROM "AppointmentSlot"') &&
        c.sql.includes('FOR UPDATE'),
    );
  const insert = f.calls.findIndex((c) =>
    c.sql.includes('INSERT INTO "Appointment"'),
  );
  assert.ok(
    doctorLock < deptLock &&
      deptLock < patientLock &&
      patientLock < patientRow &&
      patientRow < slotRow &&
      slotRow < insert,
  );
  const write = f.calls[insert];
  assert.ok(
    write.params.includes(slot.startsAt) &&
      write.params.includes(slot.endsAt) &&
      write.params.includes(patientId),
  );
  assert.match(write.sql, /ON CONFLICT DO NOTHING/);
  assert.match(write.sql, /"doctorId"=.+ OR a\."patientId"=/);
  assert.match(write.sql, /"status" NOT IN \('CANCELLED','NO_SHOW'\)/);
  assert.equal(
    f.calls.filter((c) => c.sql.includes('APPOINTMENT_BOOKED')).length,
    1,
  );
});
test('archived patient, inactive department, stale or forged slot, elapsed and newly blocked times cannot insert or audit', async () => {
  const testCases = [
    {
      answers: [...scopeAnswers(), [{ locked: 1 }], []],
      input: body,
      status: 404,
    },
    {
      answers: scopeAnswers(),
      input: { ...body, departmentId: other },
      status: 404,
    },
    {
      answers: [...scopeAnswers(), [{ locked: 1 }], [{ id: patientId }], []],
      input: body,
      status: 409,
    },
    {
      answers: [
        ...scopeAnswers([
          { date: from, unavailable: true, startMinute: null, endMinute: null },
        ]),
        [{ locked: 1 }],
        [{ id: patientId }],
        [slot],
        [{ now }],
      ],
      input: body,
      status: 409,
    },
    {
      answers: [
        ...scopeAnswers(),
        [{ locked: 1 }],
        [{ id: patientId }],
        [slot],
        [{ now: new Date(slot.startsAt) }],
      ],
      input: body,
      status: 409,
    },
    {
      answers: [
        ...scopeAnswers(),
        [{ locked: 1 }],
        [{ id: patientId }],
        [{ ...slot, endsAt: new Date(from + 'T03:45:00.000Z') }],
        [{ now }],
      ],
      input: body,
      status: 409,
    },
  ];
  for (const c of testCases) {
    const f = fake(c.answers);
    await assert.rejects(
      bookAppointment(f.tx, actor('PATIENT'), c.input, context),
      (e) => e.status === c.status,
    );
    assert.ok(!f.calls.some((call) => call.sql.includes('INSERT INTO')));
  }
});
test('database overlap conflict is a known no-op and never audits a nonexistent booking', async () => {
  const f = fake([
    ...scopeAnswers(),
    [{ locked: 1 }],
    [{ id: patientId }],
    [slot],
    [{ now }],
    [],
  ]);
  await assert.rejects(
    bookAppointment(
      f.tx,
      actor('RECEPTIONIST'),
      { ...body, patientId },
      context,
    ),
    (e) => e.status === 409 && e.code === 'SLOT_UNAVAILABLE',
  );
  assert.ok(f.calls.some((c) => c.sql.includes('INSERT INTO "Appointment"')));
  assert.ok(!f.calls.some((c) => c.sql.includes('APPOINTMENT_BOOKED')));
});

const pageOf = (item = summary) => [{ total: 1, items: [item] }];
const locked = (extra = {}) => ({
  id: other,
  patientId,
  doctorId,
  departmentId,
  slotId,
  ...slot,
  status: 'PENDING',
  emergency: false,
  version: 0,
  ...extra,
});
const queryAnswers = (
  current = locked(),
  withPatient = false,
  dependency = false,
) => [
  pageOf({ ...summary, status: current.status, version: current.version }),
  [{ locked: 1 }],
  ...(withPatient ? [[{ id: patientId }]] : []),
  [current],
  [{ now }],
  [{ used: dependency }],
];
test('management inputs require exact integer version and action-specific fields', () => {
  assert.deepEqual(appointmentMutation('reschedule', { version: 0, slotId }), {
    kind: 'reschedule',
    version: 0,
    slotId,
  });
  assert.deepEqual(
    appointmentMutation('status', { version: 1, status: 'CONFIRMED' }),
    { kind: 'status', version: 1, status: 'CONFIRMED' },
  );
  for (const kind of ['cancel', 'archive'])
    assert.deepEqual(appointmentMutation(kind, { version: 0 }), {
      kind,
      version: 0,
    });
  for (const version of [undefined, null, -1, 1.2, '1', 2147483647, NaN])
    assert.equal(appointmentMutation('cancel', { version }), null);
  for (const bad of [
    { version: 0, patientId },
    { version: 0, doctorId },
    { version: 0, status: 'PENDING' },
    [],
    null,
  ])
    assert.equal(appointmentMutation('cancel', bad), null);
  for (const status of ['PENDING', 'CANCELLED', 'bad'])
    assert.equal(appointmentMutation('status', { version: 0, status }), null);
  assert.equal(
    appointmentMutation('reschedule', { version: 0, slotId, doctorId }),
    null,
  );
});
test('scheduling transitions restrict roles, timing, original appointment type and terminal states', async () => {
  for (const role of ROLES)
    for (const kind of ['cancel', 'archive', 'reschedule', 'status'])
      assert.equal(
        canMutateAppointment(actor(role), kind),
        role === 'RECEPTIONIST' ||
          (role === 'PATIENT' && ['cancel', 'reschedule'].includes(kind)) ||
          (role === 'DOCTOR' && kind === 'status'),
      );
  const cancel = { kind: 'cancel', version: 0 },
    reschedule = { kind: 'reschedule', slotId, version: 0 },
    archive = { kind: 'archive', version: 0 },
    confirm = { kind: 'status', status: 'CONFIRMED', version: 0 },
    noShow = { kind: 'status', status: 'NO_SHOW', version: 0 };
  for (const action of [cancel, reschedule, confirm])
    assert.equal(validAppointmentChange(locked(), action, now), true);
  assert.equal(validAppointmentChange(locked(), cancel, slot.startsAt), false);
  assert.equal(
    validAppointmentChange(locked({ emergency: true }), reschedule, now),
    false,
  );
  assert.equal(
    validAppointmentChange(locked({ status: 'CONFIRMED' }), noShow, now),
    false,
  );
  assert.equal(
    validAppointmentChange(
      locked({ status: 'CONFIRMED' }),
      noShow,
      slot.startsAt,
    ),
    true,
  );
  for (const status of ['PENDING', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED'])
    assert.equal(
      validAppointmentChange(locked({ status }), archive, now),
      false,
    );
  for (const status of ['CANCELLED', 'NO_SHOW'])
    assert.equal(
      validAppointmentChange(locked({ status }), archive, now),
      true,
    );
  const denied = fake();
  await assert.rejects(
    manageAppointment(denied.tx, actor('DOCTOR'), other, confirm, context),
    (e) => e.status === 403,
  );
  assert.equal(denied.calls.length, 0);
});
test('cancellation rechecks revision under tenant lock, preserves the slot reference and writes one safe audit', async () => {
  const updated = { ...summary, status: 'CANCELLED', version: 1 },
    input = { kind: 'cancel', version: 0 };
  const f = fake([...queryAnswers(), pageOf(updated)]);
  assert.deepEqual(
    await manageAppointment(f.tx, actor('PATIENT'), other, input, context),
    updated,
  );
  const update = f.calls.find((c) =>
    c.sql.includes('UPDATE "Appointment" SET'),
  );
  assert.ok(
    update.params.includes(hospitalId) && update.params.includes(other),
  );
  assert.match(update.sql, /"version"="version"\+1/);
  assert.match(update.sql, /"startsAt">clock_timestamp\(\)/);
  assert.doesNotMatch(update.sql, /"slotId"=/);
  const audit = f.calls.filter((c) => c.sql.includes('INSERT INTO "AuditLog"'));
  assert.equal(audit.length, 1);
  assert.ok(audit[0].params.includes('APPOINTMENT_CANCELLED'));
  assert.ok(
    audit[0].params.includes(
      JSON.stringify({ version: 1, status: 'CANCELLED' }),
    ),
  );
  const stale = fake([pageOf(), [{ locked: 1 }], [locked({ version: 1 })]]);
  await assert.rejects(
    manageAppointment(stale.tx, actor('PATIENT'), other, input, context),
    (e) => e.code === 'APPOINTMENT_CHANGED',
  );
  assert.ok(!stale.calls.some((c) => c.write));
  const absent = fake([[{ total: 0, items: [] }]]);
  await assert.rejects(
    manageAppointment(absent.tx, actor('PATIENT'), other, input, context),
    (e) => e.status === 404,
  );
  assert.equal(absent.calls.length, 1);
});
test('rescheduling uses original doctor and department, current schedule, patient lock and exclusion-safe overlap query', async () => {
  const newSlot = {
      startsAt: new Date(from + 'T04:00:00.000Z'),
      endsAt: new Date(from + 'T04:30:00.000Z'),
    },
    newId = randomUUID(),
    input = { kind: 'reschedule', version: 0, slotId: newId };
  const updated = {
    ...summary,
    version: 1,
    startsAt: newSlot.startsAt.toISOString(),
    endsAt: newSlot.endsAt.toISOString(),
  };
  const answers = [
    pageOf(),
    ...scopeAnswers(),
    [{ locked: 1 }],
    [{ id: patientId }],
    [locked()],
    [{ now }],
    [{ used: false }],
    [newSlot],
  ];
  const f = fake([...answers, pageOf(updated)]);
  assert.deepEqual(
    await manageAppointment(f.tx, actor('PATIENT'), other, input, context),
    updated,
  );
  const slotRead = f.calls.find((c) =>
    c.sql.includes('FROM "AppointmentSlot"'),
  );
  assert.ok(
    slotRead.params.includes(doctorId) &&
      slotRead.params.includes(departmentId) &&
      slotRead.params.includes(newId),
  );
  const update = f.calls.find((c) =>
    c.sql.includes('UPDATE "Appointment" SET'),
  );
  assert.match(update.sql, /a\."id"<>/);
  assert.match(update.sql, /a\."doctorId"=.+ OR a\."patientId"=/);
  assert.ok(update.params.includes(newSlot.startsAt));
  assert.doesNotMatch(update.sql, /SET "doctorId"/);
  const conflict = fake([...answers]);
  conflict.tx.$executeRaw = async () => 0;
  await assert.rejects(
    manageAppointment(conflict.tx, actor('PATIENT'), other, input, context),
    (e) => e.code === 'SLOT_UNAVAILABLE',
  );
  const missingSlot = fake([...answers.slice(0, -1), []]);
  await assert.rejects(
    manageAppointment(missingSlot.tx, actor('PATIENT'), other, input, context),
    (e) => e.code === 'SLOT_UNAVAILABLE',
  );
  assert.ok(!missingSlot.calls.some((c) => c.write));
});
test('archive blocks clinical and billing references and soft-deletes only cancelled or no-show appointments', async () => {
  const input = { kind: 'archive', version: 0 },
    current = locked({ status: 'CANCELLED' });
  const dependency = fake(queryAnswers(current, false, true));
  await assert.rejects(
    manageAppointment(
      dependency.tx,
      actor('RECEPTIONIST'),
      other,
      input,
      context,
    ),
    (e) => e.code === 'APPOINTMENT_IN_USE',
  );
  assert.ok(!dependency.calls.some((c) => c.write));
  const f = fake(queryAnswers(current));
  assert.deepEqual(
    await manageAppointment(f.tx, actor('RECEPTIONIST'), other, input, context),
    { accepted: true },
  );
  const dependencyRead = f.calls.find((c) =>
    c.sql.includes('FROM "MedicalRecord"'),
  );
  assert.match(dependencyRead.sql, /FROM "Invoice"/);
  assert.ok(
    f.calls.some((c) => c.sql.includes('SET "deletedAt"=clock_timestamp()')),
  );
  assert.ok(!f.calls.some((c) => c.sql.includes('DELETE FROM')));
  assert.ok(f.calls.some((c) => c.params.includes('APPOINTMENT_ARCHIVED')));
});
test('detail history is tenant scoped, allowlisted, bounded and strips audit internals', async () => {
  const at = now.toISOString(),
    event = { action: 'APPOINTMENT_BOOKED', status: 'PENDING', at };
  const f = fake([
    [{ locked: 1 }],
    pageOf(),
    [{ ...event, actorId: userId, metadata: { secret: 'discard' } }],
  ]);
  assert.deepEqual(await readAppointmentDetail(f.tx, actor('PATIENT'), other), {
    ...summary,
    history: [event],
    historyTruncated: false,
  });
  assert.match(f.calls.at(-1).sql, /LIMIT 101/);
  assert.ok(
    f.calls.at(-1).params.includes(hospitalId) &&
      f.calls.at(-1).params.includes(other),
  );
});

test('confirmation and no-show update only the status and version, retain interval and audit atomically', async () => {
  for (const status of ['CONFIRMED', 'NO_SHOW']) {
    const current = locked({
        status: status === 'CONFIRMED' ? 'PENDING' : 'CONFIRMED',
      }),
      input = { kind: 'status', status, version: 0 };
    const result = { ...summary, status, version: 1 };
    const answers = queryAnswers(current, status === 'CONFIRMED');
    if (status === 'NO_SHOW')
      answers[answers.length - 2] = [{ now: slot.startsAt }];
    const f = fake([...answers, ...(status === 'CONFIRMED' ? [[{ id: other, hospitalId, patientId, doctorId: null }], []] : []), pageOf(result)]);
    assert.deepEqual(
      await manageAppointment(
        f.tx,
        actor('RECEPTIONIST'),
        other,
        input,
        context,
      ),
      result,
    );
    const update = f.calls.find((c) =>
      c.sql.includes('UPDATE "Appointment" SET'),
    );
    assert.ok(update.params.includes(status));
    assert.doesNotMatch(update.sql, /SET "slotId"/);
    assert.ok(
      f.calls.some((c) =>
        c.params.includes(
          status === 'CONFIRMED'
            ? 'APPOINTMENT_CONFIRMED'
            : 'APPOINTMENT_NO_SHOW',
        ),
      ),
    );
  }
});

const emergencyBody = {
  patientId,
  doctorId,
  departmentId,
  reason: 'Fictional urgent encounter',
};
const clinicalKey = randomBytes(32).toString('hex');
function emergencyAnswers() {
  return [
    ...scopeAnswers().slice(0, 4),
    [{ id: departmentId }],
    [{ locked: 1 }],
    [{ id: patientId }],
  ];
}
test('emergency input requires a bounded reason and identifiers; server controls time, slot, tenant and status', () => {
  assert.deepEqual(
    emergencyBookingInput({
      ...emergencyBody,
      reason: '  Fictional urgent encounter  ',
    }),
    emergencyBody,
  );
  for (const bad of [
    { ...emergencyBody, reason: '' },
    { ...emergencyBody, reason: 'x'.repeat(501) },
    { ...emergencyBody, reason: 'abc\nxyz' },
    { ...emergencyBody, reason: 'a\u0000b' },
    { ...emergencyBody, slotId },
    { ...emergencyBody, hospitalId },
    { ...emergencyBody, startsAt: summary.startsAt },
    { ...emergencyBody, status: 'CONFIRMED' },
    { ...emergencyBody, patientId: null },
    [],
    null,
  ])
    assert.equal(emergencyBookingInput(bad), null);
  for (const status of ['IN_PROGRESS', 'COMPLETED'])
    assert.deepEqual(appointmentMutation('status', { status, version: 0 }), {
      kind: 'status',
      status,
      version: 0,
    });
});
test('emergency is receptionist-only with a valid encryption key; checks active doctor and patient, not weekly availability', async () => {
  for (const role of ROLES.filter((r) => r !== 'RECEPTIONIST')) {
    const f = fake();
    await assert.rejects(
      bookEmergency(f.tx, actor(role), emergencyBody, context, clinicalKey),
      (e) => e.status === 403,
    );
    assert.equal(f.calls.length, 0);
  }
  const unavailable = fake();
  await assert.rejects(
    bookEmergency(unavailable.tx, actor(), emergencyBody, context, undefined),
    (e) => e.status === 503,
  );
  assert.equal(unavailable.calls.length, 0);
  const result = { ...summary, emergency: true };
  const f = fake([...emergencyAnswers(), [{ id: other }], params => [{ id: params[1], hospitalId, patientId, doctorId }], [], pageOf(result)]);
  assert.deepEqual(
    await bookEmergency(f.tx, actor(), emergencyBody, context, clinicalKey),
    result,
  );
  assert.ok(
    !f.calls.some(
      (c) =>
        c.sql.includes('FROM "DoctorAvailability"') ||
        c.sql.includes('FROM "AppointmentSlot"'),
    ),
  );
  const write = f.calls.find((c) =>
    c.sql.includes('INSERT INTO "Appointment"'),
  );
  assert.match(write.sql, /pgp_sym_encrypt/);
  assert.ok(
    write.params.includes(clinicalKey) &&
      write.params.includes(emergencyBody.reason),
  );
  assert.match(write.sql, /interval '30 minutes'/);
  assert.match(write.sql, /ON CONFLICT DO NOTHING/);
  assert.match(write.sql, /a\."status"='IN_PROGRESS'/);
  assert.match(write.sql, /a\."doctorId"=.+ OR a\."patientId"=/);
  const audit = f.calls.find((c) =>
    c.sql.includes('APPOINTMENT_EMERGENCY_BOOKED'),
  );
  assert.ok(audit);
  assert.ok(
    !audit.params.includes(emergencyBody.reason) &&
      !audit.params.includes(clinicalKey),
  );
});
test('emergency conflict, archived patient and inactive department fail without a booking audit', async () => {
  for (const [answers, code] of [
    [emergencyAnswers().slice(0, 4).concat([[]]), 'NOT_FOUND'],
    [emergencyAnswers().slice(0, -1).concat([[]]), 'NOT_FOUND'],
    [emergencyAnswers().concat([[]]), 'SLOT_UNAVAILABLE'],
  ]) {
    const f = fake(answers);
    await assert.rejects(
      bookEmergency(f.tx, actor(), emergencyBody, context, clinicalKey),
      (e) => e.code === code,
    );
    assert.ok(
      !f.calls.some((c) => c.sql.includes('APPOINTMENT_EMERGENCY_BOOKED')),
    );
  }
});
test('doctor start and complete are distinct from receptionist scheduling; emergency cancellation never changes an open encounter', async () => {
  for (const role of ROLES)
    for (const status of [
      'CONFIRMED',
      'NO_SHOW',
      'IN_PROGRESS',
      'COMPLETED',
      'PENDING',
      'CANCELLED',
    ])
      assert.equal(
        canSetAppointmentStatus(actor(role), status),
        (role === 'DOCTOR' && ['IN_PROGRESS', 'COMPLETED'].includes(status)) ||
          (role === 'RECEPTIONIST' &&
            ['CONFIRMED', 'NO_SHOW'].includes(status)),
      );
  const start = { kind: 'status', status: 'IN_PROGRESS', version: 0 },
    complete = { kind: 'status', status: 'COMPLETED', version: 0 },
    cancel = { kind: 'cancel', version: 0 };
  assert.equal(
    validAppointmentChange(locked({ status: 'CONFIRMED' }), start, now),
    false,
  );
  assert.equal(
    validAppointmentChange(
      locked({ status: 'CONFIRMED' }),
      start,
      slot.startsAt,
    ),
    true,
  );
  assert.equal(
    validAppointmentChange(locked({ status: 'IN_PROGRESS' }), complete, now),
    true,
  );
  assert.equal(
    validAppointmentChange(
      locked({ status: 'PENDING', emergency: true }),
      cancel,
      slot.startsAt,
      true,
    ),
    true,
  );
  assert.equal(
    validAppointmentChange(
      locked({ status: 'PENDING', emergency: true }),
      cancel,
      slot.startsAt,
    ),
    false,
  );
  assert.equal(
    validAppointmentChange(
      locked({ status: 'IN_PROGRESS', emergency: true }),
      cancel,
      slot.startsAt,
      true,
    ),
    false,
  );
  const denied = fake();
  await assert.rejects(
    manageAppointment(denied.tx, actor('RECEPTIONIST'), other, start, context),
    (e) => e.status === 403,
  );
  assert.equal(denied.calls.length, 0);
  const forged = fake();
  await assert.rejects(
    manageAppointment(
      forged.tx,
      actor('DOCTOR', { permissions: ['PATCH /appointments/:id/status'] }),
      other,
      start,
      context,
    ),
    (e) => e.status === 403,
  );
  assert.equal(forged.calls.length, 0);
});
function encounterAnswers(current, record = [], busy = false) {
  return [
    pageOf({ ...summary, status: current.status, version: current.version }),
    [{ locked: 1 }],
    [{ id: patientId }],
    [current],
    [{ now: slot.startsAt }],
    record,
    ...(current.status === 'CONFIRMED' ? [[{ busy }]] : []),
  ];
}
test('start creates one medical record and its assignment under scoped locks before status and audit commit', async () => {
  const current = locked({ status: 'CONFIRMED' }),
    result = { ...summary, status: 'IN_PROGRESS', version: 1 },
    doctor = actor('DOCTOR');
  const f = fake([...encounterAnswers(current), pageOf(result)]);
  assert.deepEqual(
    await manageAppointment(
      f.tx,
      doctor,
      other,
      { kind: 'status', version: 0, status: 'IN_PROGRESS' },
      context,
    ),
    result,
  );
  const record = f.calls.find((c) =>
      c.sql.includes('INSERT INTO "MedicalRecord"'),
    ),
    assignment = f.calls.find((c) =>
      c.sql.includes('INSERT INTO "PatientCareAssignment"'),
    );
  assert.ok(record && assignment);
  assert.ok(
    record.params.includes(hospitalId) &&
      record.params.includes(patientId) &&
      record.params.includes(doctorId) &&
      record.params.includes(other),
  );
  assert.equal(record.params[0], assignment.params[0]);
  assert.ok(assignment.params.includes(doctor.id));
  assert.ok(f.calls.find((c) => c.sql.includes('MEDICAL_RECORD_CREATED')));
  assert.ok(f.calls.find((c) => c.params.includes('APPOINTMENT_STARTED')));
  assert.match(
    f.calls.find((c) => c.sql.includes('AS busy')).sql,
    /"status"='IN_PROGRESS'/,
  );
});
test('start rejects early, stale, existing record, another doctor and simultaneous active encounter before clinical writes', async () => {
  const current = locked({ status: 'CONFIRMED' }),
    input = { kind: 'status', version: 0, status: 'IN_PROGRESS' };
  const early = encounterAnswers(current);
  early[4] = [{ now }];
  const wrong = encounterAnswers(current);
  wrong[3] = [locked({ doctorId: userId, status: 'CONFIRMED' })];
  for (const [answers, code] of [
    [early, 'APPOINTMENT_STATE'],
    [wrong, 'NOT_FOUND'],
    [encounterAnswers(current, [{ id: userId }]), 'APPOINTMENT_STATE'],
    [encounterAnswers(current, [], true), 'ENCOUNTER_IN_PROGRESS'],
  ]) {
    const f = fake(answers);
    await assert.rejects(
      manageAppointment(f.tx, actor('DOCTOR'), other, input, context),
      (e) => e.code === code,
    );
    assert.ok(!f.calls.some((c) => c.write));
  }
});
test('completion requires its existing record and closes only the matching encounter assignment without releasing or rewriting clinical history', async () => {
  const current = locked({ status: 'IN_PROGRESS', version: 1 }),
    result = { ...summary, status: 'COMPLETED', version: 2 },
    recordId = randomUUID(),
    doctor = actor('DOCTOR'),
    input = { kind: 'status', version: 1, status: 'COMPLETED' };
  const f = fake([
    ...encounterAnswers(current, [{ id: recordId }]),
    [{ busy: false }],
    pageOf(result),
  ]);
  assert.deepEqual(
    await manageAppointment(f.tx, doctor, other, input, context),
    result,
  );
  const end = f.calls.find((c) =>
    c.sql.includes('UPDATE "PatientCareAssignment"'),
  );
  assert.ok(
    end.params.includes(recordId) &&
      end.params.includes(patientId) &&
      end.params.includes(doctor.id),
  );
  assert.match(end.sql, /"endsAt" IS NULL/);
  assert.ok(
    !f.calls.some(
      (c) =>
        c.sql.includes('INSERT INTO "MedicalRecord"') ||
        c.sql.includes('UPDATE "MedicalRecord"') ||
        c.sql.includes('DELETE FROM'),
    ),
  );
  assert.ok(f.calls.some((c) => c.params.includes('APPOINTMENT_COMPLETED')));
  const admitted = fake([
    ...encounterAnswers(current, [{ id: recordId }]),
    [{ busy: true }],
  ]);
  await assert.rejects(
    manageAppointment(admitted.tx, doctor, other, input, context),
    (e) => e.code === 'ENCOUNTER_ADMITTED',
  );
  assert.ok(!admitted.calls.some((c) => c.write));
  const absent = fake(encounterAnswers(current));
  await assert.rejects(
    manageAppointment(absent.tx, doctor, other, input, context),
    (e) => e.code === 'APPOINTMENT_STATE',
  );
  assert.ok(!absent.calls.some((c) => c.write));
});
test('clinical key validation rejects missing, placeholder and noncanonical values', () => {
  const {
    validClinicalKey,
    loadClinicalKey,
  } = require('../dist/database/clinical-key.js');
  assert.equal(validClinicalKey(clinicalKey), true);
  for (const value of [
    undefined,
    null,
    'a'.repeat(64),
    'short',
    clinicalKey.toUpperCase(),
    clinicalKey + ' ',
  ])
    assert.equal(validClinicalKey(value), false);
  const old = process.env.MEDCORE_CLINICAL_KEY,
    config = {
      mode: 'test',
      jwtSecret: randomBytes(32),
      challengeSecret: randomBytes(32),
      csrfSecret: randomBytes(32),
    };
  try {
    process.env.MEDCORE_CLINICAL_KEY = clinicalKey;
    assert.equal(loadClinicalKey(config), clinicalKey);
    process.env.MEDCORE_CLINICAL_KEY = config.jwtSecret.toString('hex');
    assert.throws(() => loadClinicalKey(config), /Independent clinical key/);
  } finally {
    if (old === undefined) delete process.env.MEDCORE_CLINICAL_KEY;
    else process.env.MEDCORE_CLINICAL_KEY = old;
  }
});

test('appointment filter metadata is opt-in, strict, and does not expand existing read scope', async () => {
  assert.equal(
    appointmentQuery({ includeFilters: 'true' }).includeFilters,
    true,
  );
  assert.equal(Object.hasOwn(appointmentQuery({}), 'includeFilters'), false);
  for (const includeFilters of ['false', '1', true, ['true'], null, 'TRUE'])
    assert.equal(appointmentQuery({ includeFilters }), null);
  const row = {
    hospitalId,
    timeZone: 'Asia/Kolkata',
    today: from,
    doctors: [{ id: doctorId, name: 'Fictional Doctor', private: 'discard' }],
    departments: [
      { id: departmentId, name: 'Fictional Department', private: 'discard' },
    ],
  };
  const q = appointmentQuery({
    includeFilters: 'true',
    departmentId,
    status: 'CANCELLED',
  });
  for (const role of ['PATIENT', 'DOCTOR', 'RECEPTIONIST', 'HOSPITAL_ADMIN']) {
    const f = fake([[{ total: 0, items: [] }], [row]]);
    const result = await listAppointments(f.tx, actor(role), q);
    assert.deepEqual(result.data, []);
    assert.deepEqual(result.meta.filters, {
      hospitalId,
      timeZone: row.timeZone,
      today: from,
      doctors: [{ id: doctorId, name: 'Fictional Doctor' }],
      departments: [{ id: departmentId, name: 'Fictional Department' }],
      truncated: false,
    });
    const call = f.calls[1];
    assert.ok(call.params.includes(hospitalId));
    if (role === 'PATIENT') assert.ok(call.params.includes(patientId));
    if (role === 'DOCTOR') assert.ok(call.params.includes(doctorId));
    assert.match(call.sql, /a\."deletedAt" IS NULL/);
    assert.match(call.sql, /LIMIT 201/);
    assert.match(call.sql, /h\."status"='VERIFIED'/);
    assert.doesNotMatch(call.sql, /"email"|"phone"|Ciphertext/);
    assert.equal(
      f.calls.some((c) => c.write),
      false,
    );
  }
  for (const role of ['NURSE', 'SUPER_ADMIN', 'ACCOUNTANT']) {
    const f = fake();
    await assert.rejects(
      appointmentFilterOptions(f.tx, actor(role)),
      (e) => e.status === 403,
    );
    assert.equal(f.calls.length, 0);
  }
});
test('historical appointment filter choices are bounded without claiming all options fit', async () => {
  const doctors = Array.from({ length: 201 }, (_, i) => ({
    id: randomUUID(),
    name: `Doctor ${i}`,
  }));
  const f = fake([
    [
      {
        hospitalId,
        timeZone: 'Asia/Kolkata',
        today: from,
        doctors,
        departments: [],
      },
    ],
  ]);
  const result = await appointmentFilterOptions(f.tx, actor());
  assert.equal(result.doctors.length, 200);
  assert.equal(result.truncated, true);
  const missing = fake([[]]);
  await assert.rejects(
    appointmentFilterOptions(missing.tx, actor()),
    (e) => e.status === 404,
  );
});
