import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeLabOrders,
  approvedLabOrders,
  availableBatch,
  batchStatus,
  batches,
  buildServiceState,
  doctorLabOrders,
  expiryAlerts,
  labOrders,
  labTests,
  labTestsToday,
  lowStock,
  medicineCatalogue,
  ownLabReports,
  pendingLabReview,
  pendingPrescriptions,
  planFifo,
  referenceRange,
  resolveServiceRole,
  resultFlag,
  serviceRoles,
  soon,
  stockFor,
  stockMovements,
} from '../constants/service-preview.ts';
import {
  demoMedicines,
  demoPrescriptions,
  demoRecords,
} from '../constants/care-preview.ts';
import {
  demoDate,
  demoMinute,
  clock,
  patientById,
} from '../constants/clinical-preview.ts';
import { dashboardPreviews } from '../constants/dashboard-preview.ts';
import { previewNavigationHref, roles } from '../constants/navigation.ts';
import { reviewServiceAction } from '../lib/service-validation.ts';
const state = (route, tab, query = {}) =>
  buildServiceState(route, serviceRoles[route], { tab, ...query });
const metric = (role, label) =>
  dashboardPreviews[role].metrics.find((m) => m.label === label).value;
const panel = (role, title) =>
  dashboardPreviews[role].sections
    .flatMap((s) => s.panels)
    .find((p) => p.title === title);
const row = (route, tab, id, query = {}) =>
  state(route, tab, { ...query, item: id }).selected;
const action = (route, tab, id, actionId, query = {}) =>
  row(route, tab, id, query).actions.find((a) => a.id === actionId);
const check = (a, v, f) => reviewServiceAction(a, v, f).error;

test('laboratory and pharmacy preview routes fail closed for unrelated roles and production', () => {
  for (const route of Object.keys(serviceRoles))
    for (const role of roles) {
      const allowed = role === serviceRoles[route];
      assert.equal(
        resolveServiceRole('development', route, role),
        allowed ? role : null,
      );
      assert.equal(resolveServiceRole('production', route, role), null);
      assert.equal(
        previewNavigationHref(role, route),
        allowed ? `${route}?preview=${role}` : null,
      );
      if (!allowed) assert.throws(() => buildServiceState(route, role, {}));
    }
  for (const route of Object.keys(serviceRoles)) {
    assert.equal(
      resolveServiceRole('development', route, [serviceRoles[route]]),
      null,
    );
    assert.equal(resolveServiceRole('test', route, undefined), null);
  }
});
test('laboratory order and result chronology matches shared encounters, test catalogue and patient identities', () => {
  assert.equal(new Set(labOrders.map((o) => o.id)).size, labOrders.length);
  for (const o of labOrders) {
    const r = demoRecords.find((r) => r.id === o.record);
    assert.ok(r);
    assert.equal(o.patient, r.patient);
    assert.equal(o.doctor, r.doctor);
    assert.equal(o.date, r.date);
    assert.ok(o.minute >= r.start);
    assert.ok(o.date < demoDate || o.minute <= demoMinute);
    assert.ok(o.tests.length > 0 && new Set(o.tests).size === o.tests.length);
    const ordered = `${o.date} ${clock(o.minute)}`;
    for (const [i, t] of [o.collected, o.processed, o.reviewed].entries()) {
      if (t) {
        assert.ok(t >= ordered && t <= `${demoDate} ${clock(demoMinute)}`);
        if (i > 0)
          assert.ok(
            [o.collected, o.processed][i - 1] &&
              t >= [o.collected, o.processed][i - 1],
          );
      }
    }
    for (const id of o.tests) {
      const t = labTests.find((t) => t.id === id);
      assert.ok(t);
      if (o.processed) {
        assert.equal(o.values[id].length, t.parameters.length);
        assert.ok(o.values[id].every(Number.isFinite));
      }
    }
    assert.equal(
      Boolean(o.reviewed),
      ['Approved', 'Rejected'].includes(o.status),
    );
    assert.equal(
      Boolean(o.processed),
      ['Awaiting approval', 'Approved', 'Rejected'].includes(o.status),
    );
    assert.equal(Boolean(o.collected), o.status !== 'Ordered');
  }
  assert.ok(labOrders.some((o) => o.tests.length > 1));
  assert.equal(resultFlag(145, labTests[0].parameters[2], 'Male'), 'Low');
  assert.deepEqual(referenceRange(labTests[0].parameters[0], 'Female'), {
    lower: 12,
    upper: 15.5,
  });
});
test('only a fictional senior review scenario offers review; patients receive approved own reports only', () => {
  const reviewId = pendingLabReview[0].id;
  const regular = row('/laboratory', 'approval', reviewId);
  assert.ok(!regular.actions.some((a) => a.id === 'review'));
  assert.equal(
    action('/laboratory', 'approval', reviewId, 'review', { review: 'senior' })
      .id,
    'review',
  );
  assert.equal(
    state('/laboratory', 'approval', { review: ['senior'] }).senior,
    false,
  );
  for (const o of labOrders) {
    const r = row('/laboratory', 'orders', o.id, { review: 'senior' });
    assert.equal(
      r.actions.some((a) => a.id === 'review'),
      o.status === 'Awaiting approval',
    );
    assert.equal(
      r.actions.some((a) => a.id === 'report'),
      o.status === 'Approved',
    );
    assert.equal(
      r.details.find((d) => d.label === 'Patient visibility').value,
      o.status === 'Approved' ? 'Approved / released' : 'Not released',
    );
  }
  assert.deepEqual(
    ownLabReports,
    approvedLabOrders.filter((o) => o.patient === 'DEMO-P-001'),
  );
  assert.equal(
    metric('PATIENT', 'Available lab reports'),
    String(ownLabReports.length),
  );
  assert.ok(
    panel('PATIENT', 'Available lab reports').items.every((i) =>
      ownLabReports.some((o) => i.description.startsWith(o.id)),
    ),
  );
});
test('all laboratory and pharmacy tabs, filters, details, metrics and record pages reconcile', () => {
  for (const route of Object.keys(serviceRoles)) {
    for (const variant of route === '/laboratory' ? ['', 'senior'] : ['']) {
      const init = state(route, '', { review: variant });
      for (const t of init.tabs) {
        const s = state(route, t.id, { review: variant });
        assert.equal(s.total, t.count);
        assert.equal(new Set(s.tab.rows.map((r) => r.id)).size, s.total);
        assert.ok(s.rows.length <= s.pageSize);
        assert.equal(state(route, t.id, { q: 'unmatched-zz' }).total, 0);
        assert.equal(state(route, t.id, { page: '999' }).page, s.pageCount);
        for (const r of s.tab.rows) {
          assert.equal(r.values.length, s.tab.columns.length);
          assert.ok(r.details.every((d) => d.label && d.value));
          assert.ok(r.actions.every((a) => a.label && a.id));
          assert.equal(row(route, t.id, r.id, { review: variant }).id, r.id);
        }
        for (const status of s.statuses)
          assert.equal(
            state(route, t.id, { status, review: variant }).total,
            s.tab.rows.filter((r) => r.status === status).length,
          );
        for (const category of s.categories)
          assert.equal(
            state(route, t.id, { category, review: variant }).total,
            s.tab.rows.filter((r) =>
              (r.categories ?? [r.category]).includes(category),
            ).length,
          );
        assert.equal(
          state(route, t.id, { item: 'unknown-record' }).selected,
          undefined,
        );
      }
    }
  }
});
test('pharmacy catalogue, physical stock, quarantined stock, batch receipts and reorder counts reconcile', () => {
  assert.deepEqual(
    medicineCatalogue.map((m) => m.name),
    demoMedicines,
  );
  assert.equal(new Set(batches.map((b) => b.id)).size, batches.length);
  for (const b of batches) {
    assert.ok(
      b.manufactured <= b.received &&
        b.received <= demoDate &&
        b.manufactured < b.expires,
    );
    assert.ok(b.quantity >= 0 && b.unitCost >= 0 && b.mrp >= b.unitCost);
    assert.ok(medicineCatalogue.some((m) => m.name === b.medicine));
    assert.equal(
      stockMovements
        .filter((m) => m.batch === b.id)
        .reduce((sum, m) => sum + m.quantity, 0),
      b.quantity,
    );
    assert.equal(
      availableBatch(b),
      !b.quarantined && b.expires >= demoDate && b.quantity > 0,
    );
    assert.equal(
      row('/pharmacy', 'inventory', b.id).values[2],
      String(availableBatch(b) ? b.quantity : 0),
    );
  }
  for (const m of medicineCatalogue) {
    assert.equal(
      stockFor(m.name),
      batches
        .filter((b) => b.medicine === m.name && availableBatch(b))
        .reduce((n, b) => n + b.quantity, 0),
    );
    assert.equal(lowStock.includes(m), stockFor(m.name) < m.reorder);
  }
  assert.deepEqual(
    state('/pharmacy', 'expiry').tab.rows.map((r) => r.id),
    expiryAlerts.map((b) => b.id),
  );
  assert.equal(batchStatus(batches.find((b) => b.quarantined)), 'Quarantined');
  assert.equal(state('/pharmacy', 'fulfillment').total, 0);
});
test('FIFO preview consumes oldest eligible batches only and rejects invalid or insufficient quantities without mutation', () => {
  const before = JSON.stringify(batches);
  assert.deepEqual(
    planFifo(demoMedicines[0], 6).map((a) => [a.batch, a.quantity]),
    [
      ['DEMO-011', 5],
      ['DEMO-012', 1],
    ],
  );
  assert.deepEqual(
    planFifo(demoMedicines[2], 6).map((a) => a.batch),
    ['DEMO-015'],
  );
  assert.equal(planFifo(demoMedicines[2], 7), null);
  for (const n of [0, -1, 1.1, NaN, Infinity])
    assert.equal(planFifo(demoMedicines[0], n), null);
  assert.equal(JSON.stringify(batches), before);
  const a = action('/pharmacy', 'prescriptions', 'RX-DEMO-312', 'dispense');
  const valid = reviewServiceAction(a, { 'qty-0': '6', 'qty-1': '1' });
  assert.equal(valid.error, null);
  assert.match(valid.message, /DEMO-011.*DEMO-012/);
  assert.ok(check(a, { 'qty-0': '9', 'qty-1': '1' }));
  assert.ok(check(a, { 'qty-0': '1', 'qty-1': '0' }));
  assert.equal(JSON.stringify(batches), before);
});
test('preview prescription queue uses shared prescription identifiers and only fulfillment details', () => {
  const s = state('/pharmacy', 'prescriptions');
  assert.deepEqual(
    s.tab.rows.map((r) => r.id),
    pendingPrescriptions.map((p) => p.id),
  );
  for (const r of s.tab.rows) {
    const p = demoPrescriptions.find((p) => p.id === r.id);
    assert.equal(r.subtitle, patientById(p.patient).name);
    assert.equal(r.values[2], String(p.items.length));
    assert.ok(
      !r.details.some((d) => /diagnosis|symptoms|clinical note/i.test(d.label)),
    );
    assert.deepEqual(
      r.actions.find((a) => a.kind === 'fifo').medicines,
      p.items.map((i) => i.medicine),
    );
  }
});
test('lab inputs, approval notes, stock adjustment, batch dates and catalogue entries are validated', () => {
  const r = action('/laboratory', 'results', 'LAB-DEMO-242', 'results');
  assert.ok(check(r, { intent: 'Submit for review' }));
  assert.equal(
    check(r, { intent: 'Submit for review', 'TEST-02-0': '105' }),
    null,
  );
  assert.match(
    reviewServiceAction(r, { intent: 'Submit for review', 'TEST-02-0': '105' })
      .message,
    /High/,
  );
  assert.ok(
    check(
      r,
      { intent: 'Submit for review' },
      { name: 'bad.exe', size: 10, type: 'application/pdf' },
    ),
  );
  assert.equal(
    check(
      r,
      { intent: 'Submit for review' },
      { name: 'demo.pdf', size: 10, type: 'application/pdf' },
    ),
    null,
  );
  assert.ok(check(r, { intent: 'Submit for review', 'TEST-02-0': '-1' }));
  const approve = action('/laboratory', 'approval', 'LAB-DEMO-243', 'review', {
    review: 'senior',
  });
  assert.ok(check(approve, { decision: 'Reject' }));
  assert.equal(
    check(approve, { decision: 'Reject', reason: 'Fictional note' }),
    null,
  );
  const batch = state('/pharmacy', 'inventory').tab.actions.find(
    (a) => a.id === 'add-batch',
  );
  const valid = {
    medicine: demoMedicines[0],
    batch: 'NEW-DEMO',
    manufactured: '2026-01-01',
    received: demoDate,
    expires: '2027-01-01',
    quantity: '6',
    cost: '4',
    mrp: '5',
  };
  assert.equal(check(batch, valid), null);
  assert.ok(check(batch, { ...valid, batch: 'DEMO-011' }));
  assert.ok(check(batch, { ...valid, manufactured: '2026-02-30' }));
  assert.ok(check(batch, { ...valid, quantity: '-1' }));
  assert.ok(check(batch, { ...valid, mrp: '3' }));
  const adj = action('/pharmacy', 'inventory', 'DEMO-011', 'adjust');
  assert.ok(check(adj, { delta: '-6', reason: 'Test' }));
  assert.ok(check(adj, { delta: '0', reason: 'Test' }));
  assert.equal(check(adj, { delta: '-5', reason: 'Test' }), null);
  const add = state('/pharmacy', 'catalogue').tab.actions[0];
  assert.ok(
    check(add, {
      name: demoMedicines[0],
      form: 'Tablet',
      category: 'Demo',
      reorder: '10',
    }),
  );
});
test('laboratory and pharmacy dashboard counts, lists and patient reports derive from matching fixtures', () => {
  assert.equal(
    metric('LAB_TECHNICIAN', 'Pending orders'),
    String(activeLabOrders.length),
  );
  assert.equal(
    metric('LAB_TECHNICIAN', 'Awaiting approval'),
    String(pendingLabReview.length),
  );
  assert.deepEqual(
    panel('LAB_TECHNICIAN', 'Laboratory orders').rows.map((r) => r.id),
    labOrders.map((o) => o.id),
  );
  assert.equal(
    metric('HOSPITAL_ADMIN', 'Lab tests today'),
    String(labTestsToday),
  );
  assert.deepEqual(
    panel('DOCTOR', 'Laboratory status').items.map((i) => i.title),
    doctorLabOrders.map((o) => o.id),
  );
  assert.equal(
    metric('PHARMACIST', 'Pending prescriptions'),
    String(pendingPrescriptions.length),
  );
  assert.equal(
    metric('PHARMACIST', 'Low-stock medicines'),
    String(lowStock.length),
  );
  assert.equal(
    metric('PHARMACIST', 'Expiring in 30 days'),
    String(batches.filter(soon).length),
  );
  assert.deepEqual(
    panel('HOSPITAL_ADMIN', 'Low-stock alerts').items.map((i) => i.title),
    lowStock.map((m) => m.name),
  );
  assert.deepEqual(
    panel('PHARMACIST', 'Expiry alerts').items.map((i) => i.title),
    expiryAlerts.map((b) => b.medicine),
  );
});
