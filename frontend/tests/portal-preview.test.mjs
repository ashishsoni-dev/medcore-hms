import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPortalState,
  resolvePortalRole,
  portalPatientId,
  portalTabs,
  portalRows,
  ownVisits,
  portalSlots,
  mayManageVisit,
  reviewPortalBooking,
  reviewPortalContact,
  portalSummary,
  portalPageSize,
} from '../constants/portal-preview.ts';
import { roles, previewNavigationHref } from '../constants/navigation.ts';
import {
  demoAppointments,
  demoPatients,
  demoDoctors,
  demoDates,
  demoDate,
  demoMinute,
  slotsFor,
  occupies,
  overlaps,
} from '../constants/clinical-preview.ts';
import { demoRecords, demoPrescriptions } from '../constants/care-preview.ts';
import { labOrders } from '../constants/service-preview.ts';
import {
  invoices,
  paymentsFor,
  totalFor,
  paidFor,
  outstandingFor,
  money,
  claims,
} from '../constants/billing-preview.ts';
import { dashboardPreviews } from '../constants/dashboard-preview.ts';
const state = (tab, query = {}) =>
  buildPortalState('PATIENT', { tab, ...query });
const ids = (rows) => rows.map((r) => r.id).sort();
const value = (row, label) => row.details.find((d) => d.label === label)?.value;

test('patient portal route and navigation fail closed for every other role and outside development', () => {
  for (const role of roles) {
    assert.equal(
      resolvePortalRole('development', role),
      role === 'PATIENT' ? 'PATIENT' : null,
    );
    assert.equal(
      previewNavigationHref(role, '/portal'),
      role === 'PATIENT' ? '/portal?preview=PATIENT' : null,
    );
    for (const env of ['production', 'test', undefined])
      assert.equal(resolvePortalRole(env, role), null);
    if (role !== 'PATIENT') assert.throws(() => buildPortalState(role, {}));
  }
  for (const role of ['', 'constructor', '__proto__', [], ['PATIENT'], null])
    assert.equal(resolvePortalRole('development', role), null);
  assert.equal(resolvePortalRole('development', undefined), 'PATIENT');
});
test('all nine portal views are present and identity, hospital and repeated query values cannot switch patient', () => {
  assert.deepEqual(
    portalTabs.map((t) => t.id),
    [
      'overview',
      'appointments',
      'records',
      'prescriptions',
      'reports',
      'billing',
      'insurance',
      'profile',
      'notifications',
    ],
  );
  for (const t of portalTabs) {
    const original = state(t.id),
      tampered = state(t.id, {
        patient: 'DEMO-P-002',
        hospital: 'H-02',
        user: 'DEMO-P-002',
      });
    assert.deepEqual(tampered, original);
    assert.equal(tampered.profile.id, portalPatientId);
    for (const p of demoPatients.filter((p) => p.id !== portalPatientId)) {
      assert.ok(!JSON.stringify(tampered).includes(p.id));
      assert.ok(!JSON.stringify(tampered).includes(p.email));
      assert.ok(!JSON.stringify(tampered).includes(p.name));
    }
  }
  assert.equal(state(['records']).tab, 'overview');
  assert.equal(state('constructor').tab, 'overview');
});
test('appointments, released encounters and prescriptions, approved reports and issued invoices are own-account only', () => {
  assert.deepEqual(
    ids(portalRows('appointments')),
    ids(demoAppointments.filter((v) => v.patient === portalPatientId)),
  );
  assert.deepEqual(
    ids(portalRows('records')),
    ids(demoRecords.filter((r) => r.patient === portalPatientId && r.released)),
  );
  assert.deepEqual(
    ids(portalRows('prescriptions')),
    ids(
      demoPrescriptions.filter(
        (r) => r.patient === portalPatientId && r.released,
      ),
    ),
  );
  assert.deepEqual(
    ids(portalRows('reports')),
    ids(
      labOrders.filter(
        (r) => r.patient === portalPatientId && r.status === 'Approved',
      ),
    ),
  );
  assert.deepEqual(
    ids(portalRows('billing')),
    ids(invoices.filter((i) => i.patient === portalPatientId && i.issued)),
  );
  const invoiceIds = portalRows('billing').map((r) => r.id);
  assert.deepEqual(
    ids(portalRows('insurance')),
    ids(claims.filter((c) => invoiceIds.includes(c.invoice))),
  );
  for (const [tab, source] of [
    ['appointments', demoAppointments],
    ['records', demoRecords],
    ['prescriptions', demoPrescriptions],
    ['reports', labOrders],
    ['billing', invoices],
  ])
    for (const r of source.filter(
      (r) => !portalRows(tab).some((p) => p.id === r.id),
    )) {
      const s = state(tab, { record: r.id });
      assert.equal(s.selected, undefined);
      assert.ok(s.unavailable);
    }
});
test('booking availability excludes elapsed, blocked and occupied slots, including own cross-doctor overlaps', () => {
  for (const d of demoDoctors)
    for (const day of demoDates) {
      const actual = portalSlots(d.id, day);
      const expected = slotsFor(d, day).filter(
        (s) =>
          s.status === 'Available' &&
          !ownVisits.some(
            (v) =>
              v.date === day &&
              occupies(v) &&
              overlaps(v.start, v.end, s.start, s.end),
          ),
      );
      assert.deepEqual(
        actual.map((s) => s.start),
        expected.map((s) => s.start),
      );
      for (const s of actual) {
        assert.ok(day > demoDate || s.start > demoMinute);
        assert.equal(reviewPortalBooking(d.id, day, s.id), null);
      }
    }
  assert.deepEqual(portalSlots('DOC-XX', demoDate), []);
  assert.deepEqual(portalSlots('DOC-01', '2026-02-31'), []);
  assert.ok(reviewPortalBooking('DOC-01', demoDate, 'invalid'));
});
test('only future pending or confirmed own bookings expose cancel and reschedule, and rescheduling cannot switch doctor', () => {
  for (const v of demoAppointments) {
    const allowed =
      v.patient === portalPatientId &&
      ['Pending', 'Confirmed'].includes(v.status) &&
      (v.date > demoDate || (v.date === demoDate && v.start > demoMinute));
    assert.equal(mayManageVisit(v), allowed);
    const row = portalRows('appointments').find((r) => r.id === v.id);
    if (row)
      assert.deepEqual(row.actions, allowed ? ['reschedule', 'cancel'] : []);
    const s = state('appointments', { reschedule: v.id, doctor: 'DOC-02' });
    assert.equal(s.reschedule, allowed ? v.id : '');
    assert.equal(s.bookingError, !allowed);
    if (allowed) {
      assert.equal(s.doctor, v.doctor);
      assert.deepEqual(
        portalSlots(
          demoDoctors.find((d) => d.id !== v.doctor).id,
          v.date,
          v.id,
        ),
        [],
      );
    } else assert.deepEqual(s.slots, []);
  }
});
test('own invoice totals, payment attempts, recorded receipts and claim status use the ledger without duplicate amounts', () => {
  for (const row of portalRows('billing')) {
    const i = invoices.find((i) => i.id === row.id);
    assert.equal(value(row, 'Total'), money(totalFor(i)));
    assert.equal(value(row, 'Recorded payments'), money(paidFor(i)));
    assert.equal(value(row, 'Outstanding'), money(outstandingFor(i)));
    assert.equal(row.actions.includes('pay'), outstandingFor(i) > 0);
    const receipts = row.sections.filter(
      (s) => s.title === 'Recorded receipt preview',
    );
    assert.equal(
      receipts.length,
      paymentsFor(i).filter((p) => p.status === 'Recorded' && p.reference)
        .length,
    );
    assert.equal(row.actions.includes('receipt'), receipts.length > 0);
    for (const p of paymentsFor(i).filter((p) => p.status !== 'Recorded'))
      assert.ok(!receipts.some((s) => s.fields.some((f) => f.value === p.id)));
  }
  for (const row of portalRows('insurance')) {
    const c = claims.find((c) => c.id === row.id);
    assert.equal(value(row, 'Requested'), money(c.requested));
    assert.equal(
      value(row, 'Approved amount'),
      c.approved === undefined ? 'Not confirmed' : money(c.approved),
    );
    assert.deepEqual(row.target, { tab: 'billing', record: c.invoice });
  }
});
test('tab search, pagination, details, state simulations and safe linked activity remain coherent', () => {
  for (const t of portalTabs) {
    const rows = portalRows(t.id);
    const collected = [];
    for (
      let page = 1;
      page <= Math.max(1, Math.ceil(rows.length / portalPageSize));
      page++
    ) {
      const s = state(t.id, { page: String(page) });
      assert.equal(s.count, rows.length);
      collected.push(...s.rows);
    }
    assert.deepEqual(ids(collected), ids(rows));
    for (const row of rows) {
      const s = state(t.id, { record: row.id, q: row.id });
      assert.equal(s.selected.id, row.id);
      assert.equal(s.count, 1);
      assert.equal(s.rows[0].id, row.id);
      if (row.target)
        assert.equal(
          state(row.target.tab, { record: row.target.record }).selected.id,
          row.target.record,
        );
    }
    for (const mode of ['empty', 'loading', 'error'])
      assert.equal(state(t.id, { state: mode }).mode, mode);
    assert.equal(state(t.id, { q: '___nonexistent___' }).count, 0);
  }
  assert.equal(state('appointments', { page: '-1' }).page, 1);
  assert.equal(
    state('appointments', { page: '999' }).page,
    state('appointments').pageCount,
  );
  for (const r of portalRows('notifications'))
    assert.equal(r.status, 'Activity preview');
});
test('portal summary matches patient dashboard and profile review is bounded and non-mutating', () => {
  const metrics = dashboardPreviews.PATIENT.metrics;
  assert.equal(
    metrics.find((m) => m.label === 'Upcoming appointments').value,
    String(portalSummary.upcoming),
  );
  assert.equal(
    metrics.find((m) => m.label === 'Prescriptions').value,
    String(portalSummary.prescriptions),
  );
  assert.equal(
    metrics.find((m) => m.label === 'Available lab reports').value,
    String(portalSummary.reports),
  );
  assert.equal(
    metrics.find((m) => m.label === 'Outstanding balance').value,
    money(portalSummary.outstanding),
  );
  assert.equal(portalSummary.records, portalRows('records').length);
  const before = state('profile').profile;
  assert.equal(
    reviewPortalContact(
      'patient@example.invalid',
      'New Delhi',
      '+910000000000',
    ),
    null,
  );
  for (const [email, city, phone] of [
    ['bad', 'Delhi', ''],
    ['x@example.invalid', '', ''],
    ['x@example.invalid', 'Delhi', 'bad'],
    ['x@example.invalid', 'x'.repeat(101), ''],
  ])
    assert.ok(reviewPortalContact(email, city, phone));
  assert.deepEqual(state('profile').profile, before);
});
