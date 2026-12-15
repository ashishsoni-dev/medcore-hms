import assert from 'node:assert/strict';
import test from 'node:test';
import {
  demoDate,
  demoMinute,
  demoDoctors,
  demoPatients,
  demoAppointments,
  demoDates,
  todayAppointments,
  doctorToday,
  patientUpcoming,
  doctorFollowups,
  registeredToday,
  patientById,
  doctorById,
  slotsFor,
  occupies,
  overlaps,
  weekday,
  ageAt,
  clinicalRoles,
  resolveClinicalRole,
  scopedVisits,
  scopedPatients,
  buildClinicalState,
  visitActions,
} from '../constants/clinical-preview.ts';
import { roles, previewNavigationHref } from '../constants/navigation.ts';
import { adminPreviews } from '../constants/admin-preview.ts';
import { dashboardPreviews } from '../constants/dashboard-preview.ts';

test('all three clinical routes are development-only and role-scoped', () => {
  for (const [route, allowed] of Object.entries(clinicalRoles)) {
    for (const role of roles) {
      assert.equal(
        resolveClinicalRole('development', route, role),
        allowed.includes(role) ? role : null,
      );
      assert.equal(resolveClinicalRole('production', route, role), null);
      assert.equal(
        previewNavigationHref(role, route),
        allowed.includes(role) ? `${route}?preview=${role}` : null,
      );
    }
    assert.equal(resolveClinicalRole('development', route, ['DOCTOR']), null);
    assert.equal(resolveClinicalRole('test', route, undefined), null);
  }
});

test('shared identities and administrative directory are consistent', () => {
  for (const list of [demoDoctors, demoPatients, demoAppointments])
    assert.equal(new Set(list.map((r) => r.id)).size, list.length);
  const tabs = adminPreviews['/hospital-admin'].tabs;
  const staff = tabs.find((t) => t.id === 'staff').rows,
    departments = tabs.find((t) => t.id === 'departments').rows,
    doctors = tabs.find((t) => t.id === 'doctors').rows;
  for (const d of demoDoctors) {
    const row = doctors.find((r) => r.id === d.id);
    assert.ok(row);
    assert.equal(row.values[0], d.name);
    assert.equal(row.values[2], d.department);
    assert.equal(row.values[3], `₹${d.fee}`);
    assert.ok(departments.some((r) => r.values[0] === d.department));
    assert.ok(
      staff.some((r) => r.values[0] === d.name && r.status === 'Active'),
    );
  }
  for (const r of staff)
    assert.ok(departments.some((d) => d.values[0] === r.values[2]));
  for (const role of [
    'DOCTOR',
    'NURSE',
    'RECEPTIONIST',
    'LAB_TECHNICIAN',
    'PHARMACIST',
    'ACCOUNTANT',
  ])
    assert.ok(
      staff.some(
        (r) =>
          r.values[0] === dashboardPreviews[role].userName &&
          r.status === 'Active',
      ),
      role,
    );
  const metrics = adminPreviews['/hospital-admin'].metrics;
  assert.equal(Number(metrics[0].value), staff.length);
  assert.equal(Number(metrics[1].value), departments.length);
  assert.equal(Number(metrics[2].value), doctors.length);
  for (const p of demoPatients) {
    assert.ok(p.dob < p.registered && p.registered <= demoDate);
    assert.ok(ageAt(p.dob) > 0);
    assert.ok(p.email.endsWith('@example.invalid'));
    for (const d of p.doctors) assert.ok(doctorById(d));
  }
});

test('appointment lifecycle, references, and time windows are valid', () => {
  const transitions = {
    Pending: ['Confirmed'],
    Confirmed: ['In progress', 'Cancelled', 'No show'],
    'In progress': ['Completed'],
    Completed: [],
    Cancelled: [],
    'No show': [],
  };
  for (const visit of demoAppointments) {
    const p = patientById(visit.patient),
      d = doctorById(visit.doctor);
    assert.ok(p && d);
    assert.ok(p.doctors.includes(d.id));
    assert.ok(visit.date >= p.registered);
    assert.ok(visit.start < visit.end && visit.start >= 0 && visit.end <= 1440);
    assert.equal(visit.history[0], 'Pending');
    assert.equal(visit.history.at(-1), visit.status);
    for (let i = 1; i < visit.history.length; i++)
      assert.ok(transitions[visit.history[i - 1]].includes(visit.history[i]));
    if (!visit.emergency) {
      assert.ok(
        d.windows.some(
          (w) =>
            w.weekday === weekday(visit.date) &&
            visit.start >= w.start &&
            visit.end <= w.end &&
            (visit.start - w.start) % w.duration === 0 &&
            visit.end - visit.start === w.duration,
        ),
      );
      assert.ok(
        !d.exceptions.some(
          (e) =>
            e.date === visit.date &&
            overlaps(e.start, e.end, visit.start, visit.end),
        ),
      );
    }
    if (['Completed', 'No show', 'In progress'].includes(visit.status))
      assert.ok(
        visit.date < demoDate ||
          (visit.date === demoDate && visit.start <= demoMinute),
      );
  }
  const booked = demoAppointments.filter(occupies);
  for (let i = 0; i < booked.length; i++)
    for (let j = i + 1; j < booked.length; j++) {
      const a = booked[i],
        b = booked[j];
      assert.ok(
        !(
          a.date === b.date &&
          (a.doctor === b.doctor || a.patient === b.patient) &&
          overlaps(a.start, a.end, b.start, b.end)
        ),
        `${a.id} / ${b.id}`,
      );
    }
});

test('generated slots distinguish occupied, blocked, elapsed and bookable windows', () => {
  for (const doctor of demoDoctors)
    for (const date of demoDates) {
      const slots = slotsFor(doctor, date);
      assert.equal(new Set(slots.map((s) => s.start)).size, slots.length);
      for (const slot of slots) {
        const blocked = doctor.exceptions.some(
          (e) =>
            e.date === date && overlaps(e.start, e.end, slot.start, slot.end),
        );
        const booked = demoAppointments.some(
          (a) =>
            a.doctor === doctor.id &&
            a.date === date &&
            occupies(a) &&
            overlaps(a.start, a.end, slot.start, slot.end),
        );
        assert.equal(
          slot.status,
          blocked
            ? 'Unavailable'
            : booked
              ? 'Booked'
              : date < demoDate ||
                  (date === demoDate && slot.start <= demoMinute)
                ? 'Elapsed'
                : 'Available',
        );
      }
    }
  assert.equal(slotsFor(demoDoctors[0], '2026-12-13').length, 0);
  assert.equal(
    slotsFor(demoDoctors[0], '2026-12-10').filter(
      (s) => s.status === 'Unavailable',
    ).length,
    4,
  );
});

test('every tab, role, record, and selected profile has coherent scoped data', () => {
  for (const [route, allowed] of Object.entries(clinicalRoles))
    for (const role of allowed) {
      const initial = buildClinicalState(route, role, {});
      for (const tab of initial.tabs) {
        const s = buildClinicalState(route, role, { tab: tab.id });
        assert.equal(s.tab.id, tab.id);
        assert.equal(s.total, s.tab.rows.length);
        assert.equal(
          new Set(s.tab.rows.map((r) => r.id)).size,
          s.tab.rows.length,
        );
        assert.ok(
          s.tab.rows.every((r) => r.values.length === s.tab.columns.length),
        );
        assert.ok(s.rows.length <= s.size);
        for (const row of s.rows) {
          const selected = buildClinicalState(route, role, {
            tab: tab.id,
            record: row.id,
          });
          assert.equal(selected.selected?.id, row.id);
          for (const profile of row.profileTabs ?? [])
            assert.equal(
              buildClinicalState(route, role, {
                tab: tab.id,
                record: row.id,
                profile,
              }).profileTab,
              profile,
            );
        }
        assert.equal(
          buildClinicalState(route, role, {
            tab: tab.id,
            record: 'foreign-record',
          }).selected,
          null,
        );
        if (route === '/patients')
          assert.ok(
            s.rows.every((r) =>
              scopedPatients(role).some((p) => p.id === r.id),
            ),
          );
        if (route === '/appointments')
          assert.ok(
            s.rows.every((r) => scopedVisits(role).some((v) => v.id === r.id)),
          );
      }
    }
});

test('clinical and administrative projections do not expose unassigned or sensitive data', () => {
  const doc = buildClinicalState('/patients', 'DOCTOR', {}),
    nurse = buildClinicalState('/patients', 'NURSE', {}),
    admin = buildClinicalState('/patients', 'HOSPITAL_ADMIN', {
      record: 'DEMO-P-001',
    }),
    reception = buildClinicalState('/patients', 'RECEPTIONIST', {
      record: 'DEMO-P-001',
    });
  assert.equal(doc.total, 5);
  assert.equal(nurse.total, 4);
  assert.equal(admin.total, demoPatients.length);
  assert.ok(!JSON.stringify(doc).includes('Mira Nair'));
  assert.ok(!JSON.stringify(nurse).includes('Dev Joshi'));
  for (const s of [doc, nurse, admin])
    assert.ok(!JSON.stringify(s).includes('@example.invalid'));
  assert.deepEqual(admin.selected.profileTabs, ['Profile']);
  assert.equal(admin.selected.history, undefined);
  assert.deepEqual(reception.selected.profileTabs, ['Profile']);
  assert.equal(
    buildClinicalState('/patients', 'DOCTOR', { record: 'DEMO-P-024' })
      .selected,
    null,
  );
  assert.equal(
    buildClinicalState('/availability', 'DOCTOR', { doctor: 'DOC-02' })
      .selectedDoctor.id,
    'DOC-01',
  );
  assert.equal(
    buildClinicalState('/appointments', 'HOSPITAL_ADMIN', {}).primary.length,
    0,
  );
  for (const v of demoAppointments) {
    assert.deepEqual(visitActions('HOSPITAL_ADMIN', v), []);
    if (v.doctor !== 'DOC-01') assert.deepEqual(visitActions('DOCTOR', v), []);
    if (v.status === 'Completed')
      assert.deepEqual(visitActions('RECEPTIONIST', v), []);
    if (v.status === 'In progress' && v.doctor === 'DOC-01')
      assert.deepEqual(visitActions('DOCTOR', v), ['Complete encounter']);
  }
});

test('filters, calendar counts, pagination and statuses reconcile', () => {
  const r = 'RECEPTIONIST';
  const base = buildClinicalState('/appointments', r, {});
  assert.equal(base.total, todayAppointments.length);
  assert.equal(
    buildClinicalState('/appointments', r, {
      group: 'Cardiology',
      doctor: 'DOC-01',
      status: 'Confirmed',
    }).total,
    todayAppointments.filter(
      (v) => v.doctor === 'DOC-01' && v.status === 'Confirmed',
    ).length,
  );
  const filtered = buildClinicalState('/appointments', r, {
    tab: 'calendar',
    q: 'rohan',
    date: '2026-12-10',
  });
  assert.equal(
    filtered.total,
    filtered.appointmentsByDate.find((d) => d.date === filtered.selectedDate)
      .count,
  );
  assert.equal(
    buildClinicalState('/patients', r, { registered: 'today' }).total,
    registeredToday.length,
  );
  assert.equal(
    buildClinicalState('/patients', r, { group: 'Female' }).total,
    demoPatients.filter((p) => p.sex === 'Female').length,
  );
  assert.equal(
    buildClinicalState('/patients', r, { q: 'unknown-name' }).total,
    0,
  );
  const last = buildClinicalState('/patients', r, { page: '999' });
  assert.equal(last.page, last.pageCount);
  assert.equal(last.rows.length, demoPatients.length - last.size);
  assert.equal(
    buildClinicalState('/appointments', r, {
      date: 'invalid',
      tab: ['calendar'],
      page: '-1',
      state: 'invalid',
    }).selectedDate,
    demoDate,
  );
  for (const mode of ['ready', 'loading', 'empty', 'error'])
    assert.equal(
      buildClinicalState('/patients', r, { state: mode }).mode,
      mode,
    );
});

test('booking options contain only future free slots and correct patient conflicts', () => {
  const state = buildClinicalState('/appointments', 'RECEPTIONIST', {});
  assert.ok(state.bookingOptions.length > 0);
  for (const option of state.bookingOptions) {
    assert.ok(
      slotsFor(doctorById(option.doctor), option.date).some(
        (s) =>
          s.status === 'Available' &&
          s.start === option.start &&
          s.end === option.end,
      ),
    );
    const expected = demoAppointments
      .filter(
        (v) =>
          v.date === option.date &&
          occupies(v) &&
          overlaps(option.start, option.end, v.start, v.end),
      )
      .map((v) => v.patient);
    assert.deepEqual(option.blockedPatients, expected);
  }
  assert.equal(
    buildClinicalState('/appointments', 'DOCTOR', {}).bookingOptions.length,
    0,
  );
});

test('related dashboard totals, tables and schedules match shared clinical fixtures', () => {
  const metric = (role, label) =>
    dashboardPreviews[role].metrics.find((m) => m.label === label)?.value;
  const panels = (role) =>
    dashboardPreviews[role].sections.flatMap((s) => s.panels);
  assert.equal(
    metric('HOSPITAL_ADMIN', 'Appointments today'),
    String(todayAppointments.length),
  );
  assert.equal(
    metric('HOSPITAL_ADMIN', 'Active doctors'),
    String(demoDoctors.length),
  );
  assert.equal(
    metric('HOSPITAL_ADMIN', 'Patient directory'),
    String(demoPatients.length),
  );
  assert.equal(
    metric('RECEPTIONIST', 'Appointments today'),
    String(todayAppointments.length),
  );
  assert.equal(
    metric('RECEPTIONIST', 'New patients today'),
    String(registeredToday.length),
  );
  assert.equal(
    metric('DOCTOR', 'Appointments today'),
    String(doctorToday.length),
  );
  assert.equal(metric('DOCTOR', 'Follow-ups'), String(doctorFollowups.length));
  assert.equal(
    metric('PATIENT', 'Upcoming appointments'),
    String(patientUpcoming.length),
  );
  assert.equal(
    metric('NURSE', 'Assigned patients'),
    String(scopedPatients('NURSE').length),
  );
  for (const [role, title] of [
    ['HOSPITAL_ADMIN', 'Today’s appointments'],
    ['RECEPTIONIST', 'Today’s appointments'],
    ['DOCTOR', 'Today’s appointment timeline'],
    ['PATIENT', 'Upcoming appointments'],
  ]) {
    const panel = panels(role).find((p) => p.title === title);
    for (const row of panel.rows) {
      const visit = demoAppointments.find((v) => v.id === row.id);
      assert.ok(visit);
      assert.equal(row.status.text, visit.status);
    }
  }
});
