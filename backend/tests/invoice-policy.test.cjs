const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  invoiceInput,
  invoiceLineInput,
  invoiceQuery,
  invoiceScope,
  paise,
  decimal,
  MAX_INVOICE_PAISE,
} = require('../dist/billing/invoice-policy.js');
const {
  listInvoices,
  invoiceDetail,
  createInvoice,
  addInvoiceItem,
} = require('../dist/billing/invoice-service.js');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const h = randomUUID(),
  uid = randomUUID(),
  patientId = randomUUID(),
  appointmentId = randomUUID(),
  id = randomUUID(),
  stayId = randomUUID();
const actor = (role) => ({
  id: uid,
  hospitalId: role === 'SUPER_ADMIN' ? null : h,
  role,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
  ...(role === 'PATIENT' ? { patientId } : {}),
});
const reception = actor('RECEPTIONIST'),
  accountant = actor('ACCOUNTANT'),
  ctx = { ip: '127.0.0.1', requestId: randomUUID() };
const summary = {
  id,
  hospitalId: h,
  status: 'DRAFT',
  currency: 'INR',
  total: '1401.00',
  outstanding: '0.00',
  createdAt: '2026-12-12T06:00:00.000Z',
  invoiceNumber: 'INV-' + id,
  patientId,
  patientName: 'Fictional Patient',
  patientNumber: 'DEMO-1',
  appointmentId,
};
const consult = {
  id: randomUUID(),
  source: 'CONSULTATION',
  sourceId: appointmentId,
  description: 'Consultation fee',
  quantity: 1,
  unitPrice: '500.00',
  amount: '500.00',
};
const room = {
  id: randomUUID(),
  source: 'ROOM',
  sourceId: stayId,
  description: 'Room charge',
  quantity: 2,
  unitPrice: '450.50',
  amount: '901.00',
};
const detail = { ...summary, items: [consult, room] },
  page = (items) => [{ total: items.length, items }],
  locked = [{ locked: 1 }],
  visit = [{ patientId, fee: '500.00' }],
  stays = [
    {
      id: stayId,
      admittedAt: new Date('2026-12-10T05:00:00.000Z'),
      dischargedAt: new Date('2026-12-11T05:00:00.001Z'),
      rate: '450.50',
    },
  ],
  total = [{ total: '1401.00' }];
const current = [{ appointmentId, patientId, status: 'DRAFT' }],
  input = { source: 'ROOM', sourceId: stayId, quantity: 2 };
function fake(answers = [], results = []) {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ kind: 'query', sql: parts.join('?'), params });
        assert.ok(answers.length, 'Unexpected query');
        return answers.shift();
      },
      $executeRaw: async (parts, ...params) => {
        calls.push({ kind: 'execute', sql: parts.join('?'), params });
        return results.length ? results.shift() : 1;
      },
    },
  };
}
const writes = (f) => f.calls.filter((c) => c.kind === 'execute');
test('draft and charge input whitelist exact visit and source IDs; amounts, foreign identity and unsupported lab/pharmacy are rejected', () => {
  assert.deepEqual(invoiceInput({ appointmentId }), { appointmentId });
  assert.deepEqual(invoiceLineInput(input), input);
  for (const x of [
    { appointmentId, total: '0.01' },
    { appointmentId, patientId },
    { appointmentId: 'bad' },
    null,
  ])
    assert.equal(invoiceInput(x), null);
  for (const x of [
    { ...input, amount: '0.01' },
    { ...input, quantity: '2' },
    { ...input, quantity: 0 },
    { ...input, quantity: 2.5 },
    { ...input, quantity: 2147483648 },
    { ...input, source: 'LAB' },
    { ...input, source: 'PHARMACY' },
    { ...input, sourceId: 'bad' },
  ])
    assert.equal(invoiceLineInput(x), null);
  assert.deepEqual(
    invoiceQuery(
      Object.assign(Object.create(null), { page: '2', status: 'DRAFT' }),
    ),
    { page: 2, limit: 20, status: 'DRAFT' },
  );
  for (const x of [
    { page: '0' },
    { limit: '101' },
    { status: ['DRAFT'] },
    { status: 'UNKNOWN' },
    { hospitalId: h },
    { patientId },
  ])
    assert.equal(invoiceQuery(x), null);
});
test('nine role invoice matrix requires own tenant, live grants and patient identity', async () => {
  for (const role of ROLES) {
    const a = actor(role);
    for (const p of ['GET /invoices', 'GET /invoices/:id'])
      assert.equal(
        invoiceScope(a, p),
        ['HOSPITAL_ADMIN', 'RECEPTIONIST', 'ACCOUNTANT', 'PATIENT'].includes(
          role,
        ),
      );
    for (const p of ['POST /invoices', 'POST /invoices/:id/items'])
      assert.equal(
        invoiceScope(a, p),
        ['RECEPTIONIST', 'ACCOUNTANT'].includes(role),
      );
  }
  assert.equal(
    invoiceScope(
      { ...actor('PATIENT'), patientId: undefined },
      'GET /invoices',
    ),
    false,
  );
  assert.equal(
    invoiceScope({ ...accountant, permissions: [] }, 'POST /invoices'),
    false,
  );
  assert.equal(
    invoiceScope({ ...accountant, active: false }, 'POST /invoices'),
    false,
  );
  const f = fake();
  await assert.rejects(
    createInvoice(f.tx, actor('HOSPITAL_ADMIN'), appointmentId, ctx),
    (e) => e.status === 403,
  );
  assert.equal(f.calls.length, 0);
});
test('money arithmetic is exact and bounded by the existing database precision', () => {
  assert.equal(decimal(paise('450.50') * 2n + paise('500.00')), '1401.00');
  assert.equal(decimal(MAX_INVOICE_PAISE), '999999999999.99');
  assert.throws(() => decimal(MAX_INVOICE_PAISE + 1n));
  assert.throws(() => paise('0.001'));
  assert.throws(() => paise('1e4'));
  assert.throws(() => paise('-1.00'));
});
test('reads scope before pagination, mask admin patient fields, exclude patient drafts and omit internal fields', async () => {
  const masked = {
    ...summary,
    patientId: null,
    patientName: null,
    patientNumber: null,
    appointmentId: null,
    invoiceNumber: null,
    items: null,
    secret: 'hidden',
  };
  const f = fake([page([masked])]);
  const result = await listInvoices(
    f.tx,
    actor('HOSPITAL_ADMIN'),
    invoiceQuery({ status: 'DRAFT' }),
  );
  assert.equal(result.data[0].patientId, null);
  assert.ok(!('items' in result.data[0]) && !('secret' in result.data[0]));
  assert.match(f.calls[0].sql, /i\."hospitalId"=\?::uuid/);
  assert.match(f.calls[0].sql, /CASE WHEN NOT \?::boolean THEN i\."patientId"/);
  assert.match(
    f.calls[0].sql,
    /i\."issuedAt" IS NOT NULL AND i\."status"<>'DRAFT'/,
  );
  assert.match(f.calls[0].sql, /pay\."status"='SUCCEEDED'/);
  const own = fake([page([])]);
  await assert.rejects(
    invoiceDetail(own.tx, actor('PATIENT'), id),
    (e) => e.status === 404,
  );
  assert.ok(
    own.calls[0].params.includes(patientId) && own.calls[0].params.includes(h),
  );
  const staff = fake([
    page([
      {
        ...detail,
        items: [{ ...consult, hidden: 'x' }, room],
        privateField: 'x',
      },
    ]),
  ]);
  assert.deepEqual(await invoiceDetail(staff.tx, accountant, id), detail);
});
test('draft creation locks eligible visit, derives fee and discharged linked stays, totals from inserted lines and audits atomically', async () => {
  const f = fake([locked, visit, stays, total, page([detail])]);
  assert.deepEqual(
    await createInvoice(f.tx, reception, appointmentId, ctx),
    detail,
  );
  assert.match(f.calls[0].sql, /94672778/);
  assert.match(f.calls[1].sql, /"status" IN \('IN_PROGRESS','COMPLETED'\)/);
  assert.match(f.calls[1].sql, /FOR UPDATE OF a/);
  assert.match(f.calls[2].sql, /"dischargedAt" IS NOT NULL/);
  assert.ok(
    f.calls[2].params.includes(appointmentId) &&
      f.calls[2].params.includes(patientId),
  );
  const w = writes(f);
  assert.equal(w.length, 5);
  assert.match(
    w[0].sql,
    /ON CONFLICT \("hospitalId","appointmentId"\) DO NOTHING/,
  );
  assert.ok(
    w[1].params.includes('500.00') && w[1].params.includes(appointmentId),
  );
  assert.ok(
    w[2].params.includes('450.50') &&
      w[2].params.includes('901.00') &&
      w[2].params.includes(2),
  );
  assert.ok(w[3].params.includes('1401.00'));
  assert.ok(w[4].params.includes('INVOICE_DRAFT_CREATED'));
  assert.match(
    f.calls.find((c) => c.sql.includes('sum("amount")')).sql,
    /"invoiceId"=\?::uuid/,
  );
  const duplicate = fake([locked, visit, stays], [0]);
  await assert.rejects(
    createInvoice(duplicate.tx, accountant, appointmentId, ctx),
    (e) => e.status === 409,
  );
  assert.equal(writes(duplicate).length, 1);
  const ineligible = fake([locked, []]);
  await assert.rejects(
    createInvoice(ineligible.tx, reception, appointmentId, ctx),
    (e) => e.status === 404,
  );
  assert.equal(writes(ineligible).length, 0);
});
test('item addition is draft-only, visit-bound, server-priced and rejects duplicate or forged sources and quantities', async () => {
  const f = fake([locked, current, visit, stays, total, page([detail])]);
  assert.deepEqual(
    await addInvoiceItem(f.tx, accountant, id, input, ctx),
    detail,
  );
  assert.match(f.calls[1].sql, /FOR UPDATE/);
  assert.ok(f.calls[3].params.includes(stayId));
  assert.match(
    writes(f)[0].sql,
    /ON CONFLICT \("hospitalId","invoiceId","source","sourceId"\) DO NOTHING/,
  );
  assert.ok(writes(f)[2].params.includes('INVOICE_DRAFT_ITEM_ADDED'));
  for (const [answers, body, status] of [
    [[locked, []], input, 404],
    [[locked, [{ ...current[0], status: 'ISSUED' }]], input, 409],
    [[locked, current, visit, []], input, 404],
    [[locked, current, visit, stays], { ...input, quantity: 1 }, 409],
    [
      [locked, current, visit],
      { source: 'CONSULTATION', sourceId: randomUUID(), quantity: 1 },
      404,
    ],
  ]) {
    const bad = fake(answers);
    await assert.rejects(
      addInvoiceItem(bad.tx, accountant, id, body, ctx),
      (e) => e.status === status,
    );
    assert.equal(writes(bad).length, 0);
  }
  const duplicate = fake([locked, current, visit, stays], [0]);
  await assert.rejects(
    addInvoiceItem(duplicate.tx, accountant, id, input, ctx),
    (e) => e.status === 409,
  );
  assert.equal(writes(duplicate).length, 1);
  const overflow = fake([
    locked,
    current,
    visit,
    stays,
    [{ total: '1000000000000.00' }],
  ]);
  await assert.rejects(
    addInvoiceItem(overflow.tx, accountant, id, input, ctx),
    (e) => e.status === 409,
  );
  assert.equal(writes(overflow).length, 1);
});

const { billingSelectionQuery } = require('../dist/billing/invoice-policy.js');
const { billingSelections } = require('../dist/billing/invoice-service.js');
const candidate = {
  id: appointmentId,
  hospitalId: h,
  patientId,
  patientName: summary.patientName,
  patientNumber: summary.patientNumber,
  doctorName: 'Fictional doctor',
  startsAt: '2026-12-12T05:00:00.000Z',
  status: 'IN_PROGRESS',
  consultationFee: '500.00',
};
test('billing selection query is explicit, bounded, literal, and rejects mixed or caller-selected tenant fields', () => {
  assert.deepEqual(
    billingSelectionQuery({
      view: 'eligible-visits',
      search: ' DEMO_% ',
      page: '2',
    }),
    { view: 'eligible-visits', search: 'DEMO_%', page: 2, limit: 20 },
  );
  assert.deepEqual(
    billingSelectionQuery({ view: 'available-room-charges', invoiceId: id }),
    { view: 'available-room-charges', invoiceId: id, page: 1, limit: 20 },
  );
  assert.equal(invoiceQuery({ search: ' DEMO_% ' }).search, 'DEMO_%');
  for (const bad of [
    { view: 'eligible-visits', invoiceId: id },
    { view: 'eligible-visits', status: 'DRAFT' },
    { view: 'eligible-visits', search: ['a'] },
    { view: 'eligible-visits', hospitalId: h },
    { view: 'eligible-visits', search: 'x\u0000' },
    { view: 'available-room-charges', invoiceId: id, search: '' },
    { view: 'available-room-charges', invoiceId: 'bad' },
    { view: 'eligible-visits', limit: '101' },
    { view: ['eligible-visits'] },
    { view: 'no' },
  ])
    assert.equal(billingSelectionQuery(bad), null);
});
test('eligible visit selection enforces both read and write permissions, unbilled visit scope, literal matching and safe projection', async () => {
  const q = billingSelectionQuery({
    view: 'eligible-visits',
    search: 'DEMO_%',
  });
  for (const role of ROLES.filter(
    (r) => !['RECEPTIONIST', 'ACCOUNTANT'].includes(r),
  )) {
    const f = fake();
    await assert.rejects(
      billingSelections(f.tx, actor(role), q),
      (e) => e.status === 403,
    );
    assert.equal(f.calls.length, 0);
  }
  const denied = fake();
  await assert.rejects(
    billingSelections(
      denied.tx,
      { ...accountant, permissions: ['GET /invoices'] },
      q,
    ),
    (e) => e.status === 403,
  );
  assert.equal(denied.calls.length, 0);
  const f = fake([page([{ ...candidate, diagnosis: 'discard' }])]);
  const result = await billingSelections(f.tx, accountant, q);
  assert.deepEqual(result.data, [candidate]);
  assert.equal(result.meta.total, 1);
  assert.equal(f.calls.length, 1);
  assert.ok(
    f.calls[0].params.includes(h) && f.calls[0].params.includes('DEMO_%'),
  );
  assert.match(f.calls[0].sql, /NOT EXISTS \(SELECT 1 FROM "Invoice"/);
  assert.match(f.calls[0].sql, /a\."status" IN \('IN_PROGRESS','COMPLETED'\)/);
  assert.match(f.calls[0].sql, /m\."appointmentId"=a\."id"/);
  assert.match(f.calls[0].sql, /strpos\(lower\(p\."patientNumber"\)/);
  assert.doesNotMatch(f.calls[0].sql, /Ciphertext|"email"|"phone"/);
});
test('room selection validates invoice and writer, filters already billed and open stays, and returns exact frozen amounts', async () => {
  const q = billingSelectionQuery({
    view: 'available-room-charges',
    invoiceId: id,
  });
  const onlyConsult = { ...detail, total: '500.00', items: [consult] };
  const f = fake([page([onlyConsult]), page(stays)]);
  const result = await billingSelections(f.tx, reception, q);
  assert.deepEqual(result.data, [
    {
      id: stayId,
      hospitalId: h,
      invoiceId: id,
      appointmentId,
      admittedAt: stays[0].admittedAt.toISOString(),
      dischargedAt: stays[0].dischargedAt.toISOString(),
      quantity: 2,
      unitPrice: '450.50',
      amount: '901.00',
    },
  ]);
  assert.equal(result.meta.total, 1);
  assert.match(f.calls[1].sql, /b\."dischargedAt" IS NOT NULL/);
  assert.match(f.calls[1].sql, /l\."source"='ROOM'/);
  assert.match(
    f.calls[1].sql,
    /i\."appointmentId"=b\."appointmentId" AND i\."patientId"=b\."patientId"/,
  );
  assert.ok(f.calls[1].params.includes(id) && f.calls[1].params.includes(h));
  for (const role of ['HOSPITAL_ADMIN', 'PATIENT', 'DOCTOR']) {
    const bad = fake();
    await assert.rejects(
      billingSelections(bad.tx, actor(role), q),
      (e) => e.status === 403,
    );
    assert.equal(bad.calls.length, 0);
  }
  const foreign = fake([page([])]);
  await assert.rejects(
    billingSelections(foreign.tx, accountant, q),
    (e) => e.status === 404,
  );
  assert.equal(foreign.calls.length, 1);
  const issued = fake([page([{ ...onlyConsult, status: 'ISSUED' }])]);
  await assert.rejects(
    billingSelections(issued.tx, accountant, q),
    (e) => e.status === 409,
  );
  assert.equal(issued.calls.length, 1);
});
