import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyticsRoles,
  buildAnalyticsState,
  resolveAnalyticsRole,
  firstReportDate,
  reportTabs,
  analyticsDepartments,
} from '../constants/analytics-preview.ts';
import { reportValue } from '../lib/analytics-format.ts';
import { roles, previewNavigationHref } from '../constants/navigation.ts';
import {
  demoDate,
  demoDoctors,
  demoAppointments,
  demoPatients,
  doctorById,
  dayOffset,
  slotsFor,
} from '../constants/clinical-preview.ts';
import {
  demoBeds,
  bedCounts,
  occupancyByDepartment,
  demoRecords,
  demoPrescriptions,
} from '../constants/care-preview.ts';
import {
  invoices,
  payments,
  claims,
  recordedPayments,
  totalFor,
  outstandingTotal,
  collectedToday,
  invoiceStatus,
  money,
} from '../constants/billing-preview.ts';
import { labOrders } from '../constants/service-preview.ts';
import { dashboardPreviews } from '../constants/dashboard-preview.ts';

const state = (role, tab, report, extra = {}) =>
  buildAnalyticsState(role, { tab, report, ...extra });
const range = { from: firstReportDate, to: demoDate };
const report = (role, tab, id, extra = {}) =>
  state(role, tab, id, { ...range, ...extra }).report;
const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);
const value = (r, label) => r.metrics.find((m) => m.label === label).value;
const departmentOf = (i) =>
  doctorById(demoAppointments.find((v) => v.id === i.appointment).doctor)
    .department;

test('analytics routes, tabs and scope fail closed outside authorized development roles', () => {
  for (const role of roles) {
    for (const env of ['production', 'test', undefined])
      assert.equal(resolveAnalyticsRole(env, role), null);
    assert.equal(
      resolveAnalyticsRole('development', role),
      analyticsRoles.includes(role) ? role : null,
    );
    assert.equal(
      Boolean(previewNavigationHref(role, '/analytics')),
      analyticsRoles.includes(role),
    );
  }
  for (const role of [
    '',
    null,
    [],
    ['ACCOUNTANT'],
    'constructor',
    '__proto__',
    'ADMIN',
  ])
    assert.equal(resolveAnalyticsRole('development', role), null);
  assert.equal(resolveAnalyticsRole('development', undefined), 'ACCOUNTANT');
  assert.throws(() => buildAnalyticsState('PATIENT', {}));
  assert.deepEqual(
    reportTabs('ACCOUNTANT').map((t) => t.id),
    ['financial', 'custom'],
  );
  assert.deepEqual(
    reportTabs('HOSPITAL_ADMIN').map((t) => t.id),
    ['financial', 'service', 'patient', 'custom'],
  );
  for (const tab of reportTabs('ACCOUNTANT'))
    assert.deepEqual(tab.reports, ['revenue', 'invoices', 'services']);
  const tamper = state('ACCOUNTANT', 'patient', 'patients');
  assert.equal(tamper.reportId, 'revenue');
  for (const role of ['ACCOUNTANT', 'HOSPITAL_ADMIN'])
    for (const hospital of ['H-02', 'all', 'unknown']) {
      const s = state(role, 'financial', 'revenue', { hospital });
      assert.ok(s.error);
      assert.equal(s.report, null);
    }
  assert.deepEqual(
    state('SUPER_ADMIN').hospitalOptions.map((h) => h.id),
    ['all', 'H-01', 'H-02'],
  );
  assert.ok(
    state('SUPER_ADMIN', undefined, undefined, { hospital: 'H-02' }).noData,
  );
  assert.equal(
    state('SUPER_ADMIN', undefined, undefined, { hospital: 'H-02' }).report,
    null,
  );
  assert.match(state('SUPER_ADMIN').coverage, /pending onboarding/);
});

test('date ranges, department filters and state simulations are deterministic and bounded', () => {
  assert.equal(firstReportDate, '2026-11-10');
  for (const query of [
    { from: '2026-02-31' },
    { from: 'not-a-date' },
    { from: '2026-10-01' },
    { to: '2026-12-10' },
    { from: demoDate, to: firstReportDate },
    { department: 'invalid' },
  ]) {
    const s = state('HOSPITAL_ADMIN', 'financial', 'revenue', query);
    assert.ok(s.error);
    assert.equal(s.report, null);
  }
  for (const mode of ['loading', 'empty', 'error']) {
    const s = state('ACCOUNTANT', 'financial', 'revenue', { state: mode });
    assert.equal(s.mode, mode);
    assert.equal(s.report, null);
  }
  const patient = state('HOSPITAL_ADMIN', 'patient', 'patients', {
    department: 'Cardiology',
  });
  assert.equal(patient.department, '');
  const current = state('HOSPITAL_ADMIN', 'service', 'beds', {
    from: demoDate,
    to: demoDate,
  });
  const earlier = state('HOSPITAL_ADMIN', 'service', 'beds', {
    from: firstReportDate,
    to: firstReportDate,
  });
  assert.deepEqual(current.report, earlier.report);
  assert.equal(current.periodLabel, earlier.periodLabel);
  assert.ok(current.snapshot);
});

test('cash, issued value and as-of cohort balances reconcile independently of payment attempts', () => {
  const r = report('ACCOUNTANT', 'financial', 'revenue');
  assert.equal(
    value(r, 'Cash received'),
    sum(recordedPayments, (p) => p.amount),
  );
  assert.equal(value(r, 'Cash received'), collectedToday);
  assert.equal(
    sum(r.points, (p) => p.value),
    collectedToday,
  );
  assert.equal(
    value(r, 'Issued invoice value'),
    sum(
      invoices.filter((i) => i.issued),
      totalFor,
    ),
  );
  assert.equal(value(r, 'Outstanding'), outstandingTotal);
  assert.equal(
    value(r, 'Draft invoices'),
    invoices.filter((i) => !i.issued).length,
  );
  const before = report('ACCOUNTANT', 'financial', 'revenue', {
    to: dayOffset(demoDate, -1),
  });
  assert.equal(value(before, 'Cash received'), 0);
  assert.equal(
    value(before, 'Outstanding'),
    value(before, 'Issued invoice value'),
  );
  const sameDay = report('ACCOUNTANT', 'financial', 'revenue', {
    from: demoDate,
    to: demoDate,
  });
  assert.equal(value(sameDay, 'Cash received'), collectedToday);
  assert.equal(value(sameDay, 'Issued invoice value'), 0);
  assert.equal(value(sameDay, 'Outstanding'), 0);
  assert.notEqual(
    sum(payments, (p) => p.amount),
    value(r, 'Cash received'),
  );
  assert.equal(
    reportValue(value(r, 'Cash received'), 'currency'),
    money(collectedToday),
  );
  const metrics = dashboardPreviews.HOSPITAL_ADMIN.metrics;
  assert.equal(
    metrics.find((m) => m.label === 'Revenue today').value,
    money(collectedToday),
  );
  for (const department of analyticsDepartments) {
    const filtered = report('ACCOUNTANT', 'financial', 'revenue', {
      department,
    });
    const permitted = invoices.filter((i) => departmentOf(i) === department);
    assert.equal(
      value(filtered, 'Cash received'),
      sum(
        recordedPayments.filter((p) =>
          permitted.some((i) => i.id === p.invoice),
        ),
        (p) => p.amount,
      ),
    );
    assert.equal(
      value(filtered, 'Issued invoice value'),
      sum(
        permitted.filter((i) => i.issued),
        totalFor,
      ),
    );
  }
});

test('invoice statuses are reconstructed only from recorded cash as of the chosen date', () => {
  const r = report('ACCOUNTANT', 'financial', 'invoices');
  assert.equal(
    sum(r.points, (p) => p.value),
    invoices.length,
  );
  for (const p of r.points)
    assert.equal(
      p.value,
      invoices.filter((i) => invoiceStatus(i) === p.label).length,
    );
  const before = report('ACCOUNTANT', 'financial', 'invoices', {
    to: dayOffset(demoDate, -1),
  });
  assert.equal(value(before, 'Paid invoices'), 0);
  assert.equal(
    value(before, 'Total invoices'),
    invoices.filter((i) => i.date < demoDate).length,
  );
  assert.equal(
    value(r, 'Open issued invoices'),
    invoices.filter((i) =>
      ['Issued', 'Partially paid'].includes(invoiceStatus(i)),
    ).length,
  );
});

test('billed-service report matches issued invoice lines and does not allocate payments to services', () => {
  const r = report('ACCOUNTANT', 'financial', 'services');
  const lines = invoices.filter((i) => i.issued).flatMap((i) => i.lines);
  for (const p of r.points)
    assert.equal(
      p.value,
      sum(
        lines.filter((l) => l.source === p.label),
        (l) => l.quantity * l.unitPaise,
      ),
    );
  assert.equal(
    sum(r.points, (p) => p.value),
    value(r, 'Issued invoice value'),
  );
  assert.match(r.description, /not an allocation of cash/);
});

test('appointment and doctor activity totals match the scheduling dataset and department capacities', () => {
  const visits = demoAppointments.filter(
      (v) => v.date <= demoDate && v.date >= firstReportDate,
    ),
    r = report('HOSPITAL_ADMIN', 'service', 'appointments');
  assert.equal(value(r, 'All appointments'), visits.length);
  assert.equal(
    sum(r.points, (p) => p.value),
    visits.length,
  );
  assert.equal(
    sum(r.rows, (row) => Number(row.values[0])),
    visits.length,
  );
  const today = report('HOSPITAL_ADMIN', 'service', 'appointments', {
    from: demoDate,
  });
  assert.equal(
    String(value(today, 'All appointments')),
    dashboardPreviews.HOSPITAL_ADMIN.metrics.find(
      (m) => m.label === 'Appointments today',
    ).value,
  );
  for (const department of analyticsDepartments) {
    const x = report('HOSPITAL_ADMIN', 'service', 'doctors', {
      from: demoDate,
      department,
    });
    const docs = demoDoctors.filter((d) => d.department === department);
    const slots = docs.flatMap((d) => slotsFor(d, demoDate));
    assert.equal(value(x, 'Doctors in scope'), docs.length);
    assert.equal(
      value(x, 'Configured slots'),
      slots.filter((s) => s.status !== 'Unavailable').length,
    );
    assert.equal(
      value(x, 'Blocked slots'),
      slots.filter((s) => s.status === 'Unavailable').length,
    );
    assert.equal(
      sum(x.points, (p) => p.value),
      demoAppointments.filter(
        (v) => v.date === demoDate && docs.some((d) => d.id === v.doctor),
      ).length,
    );
  }
});

test('snapshot occupancy and bed groups reconcile with the wards and dashboard', () => {
  for (const id of ['occupancy', 'beds']) {
    const r = report('HOSPITAL_ADMIN', 'service', id);
    const counts = bedCounts(demoBeds);
    assert.equal(value(r, 'Total beds'), demoBeds.length);
    assert.equal(value(r, 'Occupied'), counts.occupied);
    assert.equal(value(r, 'Available'), counts.available);
    assert.equal(value(r, 'Unavailable'), counts.unavailable);
    assert.equal(
      sum(r.rows, (row) => Number(row.values[0])),
      demoBeds.length,
    );
    assert.equal(
      sum(r.rows, (row) => Number(row.values[1])),
      counts.occupied,
    );
    for (const dept of occupancyByDepartment) {
      const x = report('HOSPITAL_ADMIN', 'service', id, {
        department: dept.name,
      });
      assert.equal(value(x, 'Total beds'), dept.capacity);
      assert.equal(value(x, 'Occupied'), dept.occupied);
    }
  }
});

test('registration counts reconcile without department attribution or identifiable records', () => {
  const r = report('HOSPITAL_ADMIN', 'patient', 'patients');
  assert.equal(value(r, 'Registered at period end'), demoPatients.length);
  assert.equal(
    value(r, 'New registrations'),
    demoPatients.filter(
      (p) => p.registered >= firstReportDate && p.registered <= demoDate,
    ).length,
  );
  assert.equal(
    sum(r.points, (p) => p.value),
    value(r, 'New registrations'),
  );
  const today = report('HOSPITAL_ADMIN', 'patient', 'patients', {
    from: demoDate,
    department: 'Cardiology',
  });
  assert.equal(
    value(today, 'New registrations'),
    demoPatients.filter((p) => p.registered === demoDate).length,
  );
});

test('every allowed report and filter returns coherent aggregates, never raw identities or record references', () => {
  const forbidden = [
    ...demoPatients.flatMap((p) => [p.id, p.name, p.email]),
    ...demoDoctors.flatMap((d) => [d.id, d.name]),
    ...demoAppointments,
    ...demoRecords,
    ...demoPrescriptions,
    ...invoices,
    ...payments,
    ...claims,
    ...labOrders,
  ].map((x) => (typeof x === 'string' ? x : x.id));
  for (const role of analyticsRoles)
    for (const tab of reportTabs(role))
      for (const id of tab.reports)
        for (const hospital of role === 'SUPER_ADMIN'
          ? ['all', 'H-01', 'H-02']
          : ['H-01'])
          for (const department of ['', ...analyticsDepartments]) {
            const s = state(role, tab.id, id, {
              ...range,
              hospital,
              department,
            });
            if (hospital === 'H-02') {
              assert.equal(s.report, null);
              continue;
            }
            const r = s.report;
            assert.ok(r, `${role}/${id}`);
            assert.equal(r.id, id);
            assert.ok(
              r.description &&
                r.points.length &&
                r.rows.length &&
                r.metrics.length,
            );
            assert.ok(
              r.points.every(
                (p) => Number.isSafeInteger(p.value) && p.value >= 0,
              ),
            );
            assert.ok(
              r.metrics.every(
                (m) => Number.isSafeInteger(m.value) && m.value >= 0,
              ),
            );
            assert.ok(
              r.rows.every((row) => row.values.length === r.columns.length),
            );
            assert.equal(
              new Set(r.points.map((p) => p.label)).size,
              r.points.length,
            );
            const json = JSON.stringify(s);
            for (const secret of forbidden)
              assert.ok(
                !json.includes(secret),
                `${role}/${id} leaked ${secret}`,
              );
          }
});
