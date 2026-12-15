import assert from 'node:assert/strict';
import test from 'node:test';
import { roles, previewNavigationHref } from '../constants/navigation.ts';
import {
  demoAppointments,
  demoDate,
  demoPatients,
  doctorById,
} from '../constants/clinical-preview.ts';
import {
  demoRecords,
  demoAllocations,
  demoPrescriptions,
} from '../constants/care-preview.ts';
import { labOrders, labTests } from '../constants/service-preview.ts';
import { dashboardPreviews } from '../constants/dashboard-preview.ts';
import {
  billingRoles,
  resolveBillingRole,
  buildBillingState,
  invoices,
  payments,
  claims,
  eligibleLines,
  invoiceById,
  invoiceStatus,
  totalFor,
  paidFor,
  outstandingFor,
  ownInvoices,
  ownOutstanding,
  pendingInvoices,
  pendingClaims,
  draftInvoices,
  draftTotal,
  outstandingTotal,
  collectedToday,
  recordedPayments,
  reconciliationQueue,
  unbilledVisits,
  openSources,
  money,
} from '../constants/billing-preview.ts';
import { parsePaise, reviewBillingAction } from '../lib/billing-validation.ts';
const state = (role, tab = 'invoices', q = {}) =>
  buildBillingState(role, { tab, ...q });
const allRows = (role, tab) => {
  const s = state(role, tab);
  return Array.from(
    { length: s.pageCount },
    (_, i) => state(role, tab, { page: String(i + 1) }).rows,
  ).flat();
};
const selected = (role, tab, item) => state(role, tab, { item }).selected;
const actions = (role, tab, item) =>
  item ? selected(role, tab, item).actions : state(role, tab).tab.actions;
const action = (role, tab, id, item) =>
  actions(role, tab, item).find((a) => a.id === id);
const metric = (role, label) =>
  dashboardPreviews[role].metrics.find((m) => m.label === label)?.value;
const panel = (role, title) =>
  dashboardPreviews[role].sections
    .flatMap((s) => s.panels)
    .find((p) => p.title === title);

test('billing preview routes and role projections enforce the planned permissions', () => {
  for (const role of roles) {
    const allowed = billingRoles.includes(role);
    assert.equal(
      resolveBillingRole('development', role),
      allowed ? role : null,
    );
    assert.equal(resolveBillingRole('production', role), null);
    assert.equal(
      previewNavigationHref(role, '/billing'),
      allowed ? `/billing?preview=${role}` : null,
    );
    if (!allowed) assert.throws(() => buildBillingState(role, {}));
  }
  for (const invalid of ['', null, ['ACCOUNTANT'], 'constructor'])
    assert.equal(resolveBillingRole('development', invalid), null);
  assert.equal(resolveBillingRole('development', undefined), 'ACCOUNTANT');
  assert.deepEqual(
    state('ACCOUNTANT').tabs.map((t) => t.id),
    ['invoices', 'payments', 'claims', 'reconciliation'],
  );
  assert.deepEqual(
    state('RECEPTIONIST').tabs.map((t) => t.id),
    ['invoices', 'payments'],
  );
  const receptionist = state('RECEPTIONIST', 'claims', { item: claims[0].id });
  assert.equal(receptionist.tab.id, 'invoices');
  assert.equal(receptionist.selected, undefined);
  const admin = state('HOSPITAL_ADMIN', 'payments', { item: payments[0].id });
  assert.equal(admin.tab.id, 'summary');
  assert.equal(admin.selected, undefined);
  assert.equal(admin.tab.actions.length, 0);
  assert.ok(admin.rows.every((r) => !r.actions.length && !r.details.length));
  const serialized = JSON.stringify(admin);
  for (const p of demoPatients) {
    assert.ok(!serialized.includes(p.name));
    assert.ok(!serialized.includes(p.id));
  }
  for (const record of [...invoices, ...payments, ...claims])
    assert.ok(!serialized.includes(record.id));
  for (const row of allRows('RECEPTIONIST', 'payments'))
    assert.ok(!row.actions.some((a) => a.id === 'reconcile'));
});
test('invoice sources are unique, belong to shared encounters and use integer paise', () => {
  assert.equal(new Set(invoices.map((i) => i.id)).size, invoices.length);
  assert.equal(
    new Set(invoices.map((i) => i.appointment)).size,
    invoices.length,
  );
  for (const i of invoices) {
    const v = demoAppointments.find((v) => v.id === i.appointment),
      r = demoRecords.find((r) => r.appointment === v.id);
    assert.ok(r);
    assert.equal(v.patient, i.patient);
    assert.equal(v.date, i.date);
    assert.deepEqual(i.lines, eligibleLines(v.id));
    assert.equal(new Set(i.lines.map((l) => l.sourceId)).size, i.lines.length);
    assert.equal(i.lines[0].unitPaise, doctorById(v.doctor).fee * 100);
    assert.ok(
      i.lines.every(
        (l) =>
          Number.isSafeInteger(l.unitPaise) &&
          l.unitPaise >= 0 &&
          Number.isSafeInteger(l.quantity) &&
          l.quantity > 0,
      ),
    );
    const expected = labOrders
      .filter((o) => o.record === r.id && o.status === 'Approved')
      .flatMap((o) =>
        o.tests.map((t) => labTests.find((x) => x.id === t).fee * 100),
      );
    assert.deepEqual(
      i.lines.filter((l) => l.source === 'Laboratory').map((l) => l.unitPaise),
      expected,
    );
    assert.equal(
      totalFor(i),
      i.lines.reduce((n, l) => n + l.quantity * l.unitPaise, 0),
    );
    if (i.issued) {
      assert.equal(v.status, 'Completed');
      assert.ok(i.issued >= v.date && i.issued <= demoDate);
      assert.deepEqual(openSources(i), []);
    } else {
      assert.ok(openSources(i).length);
      assert.equal(outstandingFor(i), 0);
    }
  }
  assert.ok(demoAllocations.every((a) => !a.discharged));
  assert.ok(demoPrescriptions.every((p) => p.status === 'Pending'));
  assert.ok(
    invoices.every((i) =>
      i.lines.every((l) => ['Consultation', 'Laboratory'].includes(l.source)),
    ),
  );
  assert.ok(
    unbilledVisits.every((v) => !invoices.some((i) => i.appointment === v.id)),
  );
  assert.equal(eligibleLines('invalid').length, 0);
  assert.deepEqual(
    new Set(invoices.map(invoiceStatus)),
    new Set(['Draft', 'Paid', 'Partially paid', 'Issued']),
  );
});
test('failed and cancelled attempts never affect balances, receipts, or reconciliation', () => {
  assert.equal(new Set(payments.map((p) => p.id)).size, payments.length);
  for (const p of payments) {
    const i = invoiceById(p.invoice);
    assert.ok(i?.issued && p.date >= i.issued && p.date <= demoDate);
    assert.ok(
      Number.isSafeInteger(p.amount) && p.amount > 0 && p.amount <= totalFor(i),
    );
    const row = selected('ACCOUNTANT', 'payments', p.id);
    assert.equal(Boolean(row.receipt), p.status === 'Recorded');
    if (p.status === 'Recorded') {
      assert.equal(p.method, 'Cash');
      assert.ok(p.reference);
      assert.ok(row.actions.some((a) => a.id === 'receipt'));
    } else {
      assert.equal(p.reference, undefined);
      assert.equal(p.reconciled, false);
      assert.equal(row.actions.length, 0);
    }
  }
  for (const i of invoices) {
    const cash = payments
      .filter((p) => p.invoice === i.id && p.status === 'Recorded')
      .reduce((n, p) => n + p.amount, 0);
    assert.equal(paidFor(i), cash);
    assert.ok(cash <= totalFor(i));
    assert.equal(outstandingFor(i), i.issued ? totalFor(i) - cash : 0);
  }
  assert.equal(
    collectedToday,
    recordedPayments.reduce((n, p) => n + p.amount, 0),
  );
  assert.deepEqual(
    allRows('ACCOUNTANT', 'reconciliation').map((r) => r.id),
    recordedPayments.map((p) => p.id),
  );
  assert.deepEqual(
    allRows('ACCOUNTANT', 'reconciliation')
      .filter((r) => r.status === 'Awaiting reconciliation')
      .map((r) => r.id),
    reconciliationQueue.map((p) => p.id),
  );
});
test('all billing tabs, details, filters, totals and pagination reconcile', () => {
  for (const role of billingRoles)
    for (const t of state(role).tabs) {
      const s = state(role, t.id),
        rows = allRows(role, t.id);
      assert.equal(rows.length, t.count);
      assert.equal(s.total, t.count);
      assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
      assert.ok(rows.every((r) => r.values.length === s.tab.columns.length));
      for (const r of rows) {
        if (role !== 'HOSPITAL_ADMIN')
          assert.equal(selected(role, t.id, r.id).id, r.id);
        assert.ok(r.details.every((d) => d.label && d.value));
        assert.ok(r.actions.every((a) => a.id && a.label && a.description));
      }
      for (const status of s.statuses)
        assert.equal(
          state(role, t.id, { status }).total,
          rows.filter((r) => r.status === status).length,
        );
      for (const category of s.categories)
        assert.equal(
          state(role, t.id, { category }).total,
          rows.filter((r) => r.category === category).length,
        );
      assert.equal(state(role, t.id, { q: 'not-a-real-record' }).total, 0);
      assert.equal(state(role, t.id, { page: '999' }).page, s.pageCount);
      assert.equal(
        state(role, t.id, { item: 'invalid-record' }).selected,
        undefined,
      );
      for (const mode of ['empty', 'loading', 'error'])
        assert.equal(state(role, t.id, { state: mode }).state, mode);
    }
  const summary = state('HOSPITAL_ADMIN', 'summary');
  assert.equal(
    summary.rows.reduce((n, r) => n + Number(r.values[0]), 0),
    invoices.length,
  );
  assert.equal(
    summary.metrics.find((m) => m.label === 'Draft invoices').detail,
    `${money(draftTotal)} not yet issued`,
  );
  for (const i of invoices) {
    const r = selected('ACCOUNTANT', 'invoices', i.id);
    assert.equal(r.values[1], money(totalFor(i)));
    assert.equal(
      r.values[2],
      i.issued ? money(outstandingFor(i)) : 'Not issued',
    );
    assert.deepEqual(r.lines, i.lines);
    assert.equal(
      r.actions.some((a) => a.id === 'cash'),
      !!i.issued && outstandingFor(i) > 0,
    );
    assert.equal(
      r.actions.some((a) => a.id === 'remove'),
      !i.issued && i.lines.some((l) => l.source !== 'Consultation'),
    );
  }
});
test('cash and currency validation rejects overspending, draft and paid invoices, fractional paise and exponent inputs', () => {
  assert.equal(parsePaise('1.23'), 123);
  assert.equal(parsePaise('1.2'), 120);
  assert.equal(parsePaise('001'), 100);
  for (const v of [
    '',
    '0',
    '-1',
    '2.005',
    '1e2',
    '1,000',
    'Infinity',
    '1000000000',
  ])
    assert.equal(parsePaise(v), null);
  const i = invoices.find((i) => invoiceStatus(i) === 'Partially paid'),
    a = action('ACCOUNTANT', 'invoices', 'cash', i.id),
    before = JSON.stringify({ invoices, payments, claims });
  for (const amount of ['', '0', '-1', '500.01', '1e2', '0.001'])
    assert.ok(reviewBillingAction(a, { amount }).error);
  assert.equal(reviewBillingAction(a, { amount: '500' }).error, null);
  assert.match(reviewBillingAction(a, { amount: '100.50' }).message, /399.5/);
  assert.ok(
    reviewBillingAction({ ...a, target: draftInvoices[0].id }, { amount: '1' })
      .error,
  );
  assert.ok(
    reviewBillingAction(
      { ...a, target: invoices.find((i) => invoiceStatus(i) === 'Paid').id },
      { amount: '1' },
    ).error,
  );
  const cash = action('RECEPTIONIST', 'invoices', 'cash-select');
  assert.ok(
    reviewBillingAction(cash, { invoice: draftInvoices[0].id, amount: '1' })
      .error,
  );
  assert.equal(
    reviewBillingAction(cash, { invoice: i.id, amount: '1.01' }).error,
    null,
  );
  assert.equal(JSON.stringify({ invoices, payments, claims }), before);
});
test('draft and authorized line reviews reject duplicates, invalid sources and premature finalization', () => {
  const a = action('RECEPTIONIST', 'invoices', 'create');
  assert.ok(a);
  assert.equal(
    reviewBillingAction(a, { appointment: unbilledVisits[0].id }).error,
    null,
  );
  assert.ok(
    reviewBillingAction(a, { appointment: invoices[0].appointment }).error,
  );
  const i = draftInvoices.find((i) =>
      i.lines.some((l) => l.source === 'Laboratory'),
    ),
    l = i.lines.find((l) => l.source === 'Laboratory');
  const remove = action('ACCOUNTANT', 'invoices', 'remove', i.id);
  assert.ok(reviewBillingAction(remove, { line: l.id, reason: '' }).error);
  assert.ok(
    reviewBillingAction(remove, { line: i.lines[0].id, reason: 'Example' })
      .error,
  );
  assert.equal(
    reviewBillingAction(remove, { line: l.id, reason: 'Example review' }).error,
    null,
  );
  for (const draft of draftInvoices) {
    const finalize = action('ACCOUNTANT', 'invoices', 'finalize', draft.id);
    assert.equal(finalize.deferred, true);
    assert.ok(reviewBillingAction(finalize, { confirm: 'yes' }).error);
  }
});
test('insurance and reconciliation previews enforce limits and never mutate or mark invoices paid', () => {
  const before = JSON.stringify({ invoices, payments, claims });
  const c = claims[0],
    create = action('ACCOUNTANT', 'claims', 'claim-create'),
    i = invoices.find((i) => invoiceStatus(i) === 'Issued');
  assert.ok(create);
  const values = {
    invoice: i.id,
    provider: 'Example Insurance',
    policy: 'DEMO-02',
    amount: '800',
  };
  assert.equal(reviewBillingAction(create, values).error, null);
  assert.ok(
    reviewBillingAction(create, { ...values, invoice: c.invoice }).error,
  );
  assert.ok(reviewBillingAction(create, { ...values, amount: '800.01' }).error);
  const review = action('ACCOUNTANT', 'claims', 'claim-review', c.id);
  assert.ok(
    reviewBillingAction(review, {
      decision: 'Approve',
      approved: '501',
      reason: 'Example',
    }).error,
  );
  assert.ok(
    reviewBillingAction(review, {
      decision: 'Reject',
      approved: '100',
      reason: 'Example',
    }).error,
  );
  assert.equal(
    reviewBillingAction(review, {
      decision: 'Approve',
      approved: '500',
      reason: 'Example',
    }).error,
    null,
  );
  assert.equal(
    reviewBillingAction(review, { decision: 'Reject', reason: 'Example' })
      .error,
    null,
  );
  const file = action('ACCOUNTANT', 'claims', 'claim-file', c.id);
  assert.ok(
    reviewBillingAction(
      file,
      {},
      { name: 'demo.exe', type: 'application/pdf', size: 10 },
    ).error,
  );
  assert.equal(
    reviewBillingAction(
      file,
      {},
      { name: 'demo.pdf', type: 'application/pdf', size: 10 },
    ).error,
    null,
  );
  const p = reconciliationQueue[0],
    rec = action('ACCOUNTANT', 'reconciliation', 'reconcile', p.id);
  assert.ok(reviewBillingAction(rec, { reference: '' }).error);
  assert.equal(
    reviewBillingAction(rec, { reference: 'DEMO-LEDGER' }).error,
    null,
  );
  assert.ok(
    reviewBillingAction(
      { ...rec, target: payments.find((p) => p.status === 'Failed').id },
      { reference: 'DEMO' },
    ).error,
  );
  assert.equal(JSON.stringify({ invoices, payments, claims }), before);
});
test('all finance dashboard projections and patient invoice scope use the shared billing ledger', () => {
  assert.equal(
    metric('HOSPITAL_ADMIN', 'Revenue today'),
    money(collectedToday),
  );
  assert.equal(metric('ACCOUNTANT', 'Collected today'), money(collectedToday));
  assert.equal(
    metric('ACCOUNTANT', 'Outstanding balance'),
    money(outstandingTotal),
  );
  assert.equal(
    metric('ACCOUNTANT', 'Pending claims'),
    String(pendingClaims.length),
  );
  for (const role of ['ACCOUNTANT', 'RECEPTIONIST'])
    assert.equal(
      metric(role, 'Pending invoices'),
      String(pendingInvoices.length),
    );
  assert.deepEqual(
    panel('ACCOUNTANT', 'Recent invoices').rows.map((r) => r.id),
    invoices.map((i) => i.id),
  );
  assert.deepEqual(
    panel('RECEPTIONIST', 'Pending invoices').items.map((i) => i.title),
    pendingInvoices.map((i) => i.id),
  );
  assert.deepEqual(
    ownInvoices,
    invoices.filter((i) => i.patient === 'DEMO-P-001' && i.issued),
  );
  assert.equal(metric('PATIENT', 'Outstanding balance'), money(ownOutstanding));
  assert.deepEqual(
    panel('PATIENT', 'My invoices').items.map((i) => i.title),
    ownInvoices.map((i) => i.id),
  );
  assert.ok(
    panel('ACCOUNTANT', 'Recent payments').items.every((i) =>
      payments.some(
        (p) =>
          p.invoice === i.title &&
          p.method === i.description &&
          money(p.amount) === i.value,
      ),
    ),
  );
});
