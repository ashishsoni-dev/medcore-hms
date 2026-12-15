import assert from 'node:assert/strict';
import test from 'node:test';
import { adminPreviews } from '../constants/admin-preview.ts';
import {
  demoAppointments,
  demoDate,
  demoMinute,
  patientById,
  doctorById,
  scopedPatients,
} from '../constants/clinical-preview.ts';
import {
  activeAllocations,
  bedCounts,
  bedsFor,
  bedStatus,
  bmi,
  buildCareState,
  careAllocations,
  careRoles,
  demoBeds,
  demoCareTasks,
  demoMedicationNotes,
  demoMedicines,
  demoNotes,
  demoPrescriptions,
  demoRecords,
  demoRooms,
  demoVitals,
  demoWards,
  ownPrescriptions,
  ownReleasedRecords,
  recordsFor,
  resolveCareRole,
  vitalValues,
  wardVitals,
} from '../constants/care-preview.ts';
import { dashboardPreviews } from '../constants/dashboard-preview.ts';
import { previewNavigationHref, roles } from '../constants/navigation.ts';
import { reviewCareAction } from '../lib/care-validation.ts';

const metric = (role, label) =>
  dashboardPreviews[role].metrics.find((m) => m.label === label)?.value;
const panels = (role) =>
  dashboardPreviews[role].sections.flatMap((s) => s.panels);
const record = (id) => demoRecords.find((r) => r.id === id);
const scope = (role) => new Set(scopedPatients(role).map((p) => p.id));
const actions = (state) => [
  ...state.tab.actions,
  ...state.rows.flatMap((r) => r.actions),
];
const stateFor = (route, role, tab, query = {}) =>
  buildCareState(route, role, { tab, ...query });

test('care routes and sidebar fail closed outside the preview permissions', () => {
  for (const [route, allowed] of Object.entries(careRoles)) {
    for (const role of roles) {
      assert.equal(
        resolveCareRole('development', route, role),
        allowed.includes(role) ? role : null,
      );
      assert.equal(resolveCareRole('production', route, role), null);
      assert.equal(
        previewNavigationHref(role, route),
        allowed.includes(role) ? `${route}?preview=${role}` : null,
      );
      if (!allowed.includes(role))
        assert.throws(() => buildCareState(route, role, {}));
    }
    for (const bad of ['constructor', '', [], ['DOCTOR'], null])
      assert.equal(resolveCareRole('development', route, bad), null);
  }
});
test('records and append-only notes correspond only to started and completed encounters', () => {
  assert.equal(
    demoRecords.length,
    demoAppointments.filter((v) =>
      ['Completed', 'In progress'].includes(v.status),
    ).length,
  );
  assert.equal(
    new Set(demoRecords.map((r) => r.appointment)).size,
    demoRecords.length,
  );
  for (const r of demoRecords) {
    const v = demoAppointments.find((v) => v.id === r.appointment);
    assert.ok(v);
    assert.equal(r.patient, v.patient);
    assert.equal(r.doctor, v.doctor);
    assert.equal(r.status, v.status);
    assert.equal(r.released, v.status === 'Completed');
  }
  for (const n of demoNotes) {
    const r = record(n.record);
    assert.ok(r);
    assert.equal(n.author, doctorById(r.doctor).name);
    assert.ok(n.date >= r.date && n.date <= demoDate);
    if (n.date === r.date) assert.ok(n.minute >= r.start);
  }
  assert.ok(
    ownReleasedRecords.every((r) => r.patient === 'DEMO-P-001' && r.released),
  );
});
test('observations refer to valid records, chronology and computed BMI', () => {
  for (const v of demoVitals) {
    const r = record(v.record);
    assert.ok(r);
    assert.ok(v.date >= r.date && v.date <= demoDate);
    if (v.date === r.date) assert.ok(v.minute >= r.start);
    if (v.date === demoDate) assert.ok(v.minute <= demoMinute);
    assert.ok(v.systolic > v.diastolic && v.spo2 >= 0 && v.spo2 <= 100);
    assert.equal(
      vitalValues(v).find((x) => x.label === 'BMI').value,
      bmi(v.height, v.weight),
    );
  }
  assert.equal(bmi(162, 60), '22.9');
  for (const r of demoRecords) {
    const state = stateFor('/medical-records', 'DOCTOR', 'vitals', {
      record: r.id,
    });
    assert.equal(
      state.total,
      demoVitals.filter((v) => v.record === r.id).length,
    );
    assert.ok(state.context.vitals.length === 7);
  }
});
test('prescriptions use the same record, patient, doctor, date and catalogue across roles', () => {
  for (const p of demoPrescriptions) {
    const r = record(p.record);
    assert.ok(r && r.released);
    assert.equal(p.patient, r.patient);
    assert.equal(p.doctor, r.doctor);
    assert.equal(p.date, r.date);
    assert.ok(
      p.items.length > 0 &&
        p.items.every(
          (i) =>
            demoMedicines.includes(i.medicine) &&
            i.form &&
            i.dosage &&
            i.frequency &&
            i.duration > 0,
        ),
    );
  }
  assert.equal(
    metric('PATIENT', 'Prescriptions'),
    String(ownPrescriptions.length),
  );
  assert.ok(
    ownPrescriptions.every((p) => p.patient === 'DEMO-P-001' && p.released),
  );
  const queue = panels('PHARMACIST').find(
    (p) => p.title === 'Prescription queue',
  );
  assert.deepEqual(
    queue.rows.map((r) => r.id),
    demoPrescriptions.map((p) => p.id),
  );
  assert.equal(
    metric('PHARMACIST', 'Pending prescriptions'),
    String(demoPrescriptions.filter((p) => p.status === 'Pending').length),
  );
  const patientRx = panels('PATIENT').find(
    (p) => p.title === 'Recent prescriptions',
  );
  assert.deepEqual(
    patientRx.items.map((p) => p.title),
    ownPrescriptions.map((p) => p.id),
  );
  const doctorRx = panels('DOCTOR').find(
    (p) => p.title === 'Recent prescriptions',
  );
  assert.deepEqual(
    doctorRx.items.map((p) => p.title),
    demoPrescriptions.filter((p) => p.doctor === 'DOC-01').map((p) => p.id),
  );
});
test('bed hierarchy, active allocations, room charges and care timestamps reconcile', () => {
  const departments = adminPreviews['/hospital-admin'].tabs
    .find((t) => t.id === 'departments')
    .rows.map((r) => r.values[0]);
  for (const w of demoWards) assert.ok(departments.includes(w.department));
  for (const r of demoRooms) {
    assert.ok(demoWards.some((w) => w.id === r.ward));
    assert.ok(r.fee >= 0);
  }
  for (const b of demoBeds) assert.ok(demoRooms.some((r) => r.id === b.room));
  assert.equal(
    new Set(activeAllocations.map((a) => a.patient)).size,
    activeAllocations.length,
  );
  assert.equal(
    new Set(activeAllocations.map((a) => a.bed)).size,
    activeAllocations.length,
  );
  for (const a of activeAllocations) {
    const b = demoBeds.find((b) => b.id === a.bed),
      r = record(a.record);
    assert.ok(b.active);
    assert.equal(bedStatus(b), 'Occupied');
    assert.equal(r.patient, a.patient);
    assert.equal(a.fee, demoRooms.find((x) => x.id === b.room).fee);
    assert.ok(a.admitted >= r.date && a.admitted <= demoDate);
  }
  for (const note of demoMedicationNotes) {
    const a = activeAllocations.find((a) => a.record === note.record);
    assert.ok(a);
    assert.equal(a.patient, note.patient);
    assert.equal(a.bed, note.bed);
    assert.ok(note.date >= a.admitted);
    assert.ok(demoMedicines.includes(note.medicine));
  }
  for (const task of demoCareTasks) {
    assert.ok(
      activeAllocations.some(
        (a) =>
          a.record === task.record &&
          a.patient === task.patient &&
          a.bed === task.bed,
      ),
    );
    assert.ok(task.minute > demoMinute);
  }
});
test('every role, tab, scoped record, detail, action and preview state is coherent', () => {
  for (const [route, allowed] of Object.entries(careRoles))
    for (const role of allowed) {
      const initial = buildCareState(route, role, {});
      for (const rec of route === '/medical-records'
        ? [...recordsFor(role).map((r) => r.id), 'invalid-record']
        : [undefined])
        for (const tab of initial.tabs) {
          const s = stateFor(route, role, tab.id, { record: rec });
          assert.equal(s.tab.id, tab.id);
          const allRows = Array.from(
            { length: s.pageCount },
            (_, i) =>
              stateFor(route, role, tab.id, {
                record: rec,
                page: String(i + 1),
              }).rows,
          ).flat();
          assert.equal(new Set(allRows.map((r) => r.id)).size, allRows.length);
          assert.ok(
            allRows.every(
              (r) =>
                r.values.length === s.tab.columns.length &&
                r.details.every((d) => typeof d.value === 'string'),
            ),
          );
          assert.equal(s.total, allRows.length);
          assert.ok(s.rows.length <= s.size);
          for (const row of allRows) {
            assert.equal(
              stateFor(route, role, tab.id, { record: rec, item: row.id })
                .selected?.id,
              row.id,
            );
            for (const action of row.actions) {
              assert.ok(action.label && action.description);
              assert.equal(
                new Set(action.fields.map((f) => f.key)).size,
                action.fields.length,
              );
            }
          }
          assert.equal(
            stateFor(route, role, tab.id, { record: rec, item: 'unrelated-id' })
              .selected,
            null,
          );
          if (rec === 'invalid-record') assert.equal(s.context, null);
          for (const mode of ['ready', 'loading', 'empty', 'error'])
            assert.equal(
              stateFor(route, role, tab.id, { record: rec, state: mode }).mode,
              mode,
            );
        }
    }
});
test('EMR and nursing read/write projections restrict actions and patient scope', () => {
  for (const role of ['DOCTOR', 'NURSE'])
    for (const r of recordsFor(role)) {
      assert.ok(scope(role).has(r.patient));
      const initial = buildCareState('/medical-records', role, {
        record: r.id,
      });
      const all = initial.tabs.flatMap((t) =>
        actions(stateFor('/medical-records', role, t.id, { record: r.id })),
      );
      if (role === 'NURSE') {
        assert.ok(
          !initial.tabs.some((t) => ['notes', 'prescriptions'].includes(t.id)),
        );
        assert.ok(all.every((a) => a.id === 'vitals'));
      } else {
        assert.ok(all.some((a) => a.id === 'note'));
        assert.equal(
          all.some((a) => a.id === 'prescription'),
          r.status === 'In progress',
        );
      }
      assert.ok(all.every((a) => !/edit clinical|delete/i.test(a.label)));
    }
  for (const tab of buildCareState('/wards', 'HOSPITAL_ADMIN', {}).tabs) {
    const s = stateFor('/wards', 'HOSPITAL_ADMIN', tab.id);
    const data = JSON.stringify(s);
    for (const a of activeAllocations) {
      assert.ok(!data.includes(patientById(a.patient).name));
      assert.ok(!data.includes(a.patient));
    }
    assert.ok(actions(s).every((a) => a.kind === 'facility'));
    assert.ok(!s.rows.some((r) => r.recordHref));
  }
  for (const tab of buildCareState('/wards', 'DOCTOR', {}).tabs) {
    const s = stateFor('/wards', 'DOCTOR', tab.id);
    assert.equal(actions(s).length, 0);
    for (const row of s.rows)
      if (row.recordHref)
        assert.ok(
          recordsFor('DOCTOR').some((r) => row.recordHref.endsWith(r.id)),
        );
  }
  const nurse = buildCareState('/wards', 'NURSE', {});
  assert.ok(actions(nurse).every((a) => a.kind !== 'facility'));
  assert.equal(nurse.rows.find((b) => b.id === 'C-303').actions.length, 0);
  assert.equal(
    buildCareState('/medical-records', 'DOCTOR', { patient: 'DEMO-P-024' })
      .context,
    null,
  );
  assert.equal(
    buildCareState('/medical-records', 'NURSE', {
      record: ['MR-DEMO-001', 'MR-DEMO-002'],
    }).context,
    null,
  );
});
test('filters, occupancy and related dashboards use shared counts', () => {
  for (const role of ['HOSPITAL_ADMIN', 'NURSE', 'DOCTOR']) {
    const s = buildCareState('/wards', role, {}),
      counts = bedCounts(bedsFor(role));
    assert.equal(s.total, bedsFor(role).length);
    assert.equal(
      s.metrics.find((m) => m.label === 'Occupied').value,
      String(counts.occupied),
    );
    assert.equal(
      stateFor('/wards', role, 'beds', { status: 'Occupied' }).total,
      counts.occupied,
    );
    assert.equal(
      stateFor('/wards', role, 'beds', { q: 'unknown-bed' }).total,
      0,
    );
    for (const group of s.groups)
      assert.ok(
        stateFor('/wards', role, 'beds', { group }).rows.every(
          (r) => r.group === group,
        ),
      );
  }
  assert.equal(
    metric('HOSPITAL_ADMIN', 'Occupied beds'),
    `${activeAllocations.length}/${demoBeds.length}`,
  );
  assert.equal(
    metric('DOCTOR', 'Admitted patients'),
    String(careAllocations('DOCTOR').length),
  );
  assert.equal(
    metric('NURSE', 'Pending care tasks'),
    String(demoCareTasks.length),
  );
  assert.equal(
    metric('NURSE', 'Medications due'),
    String(
      demoCareTasks.filter((t) => t.title === 'Medication documentation')
        .length,
    ),
  );
  assert.equal(
    panels('NURSE').find((p) => p.title === 'Recent vitals').items.length,
    wardVitals.length,
  );
  const nurseRows = panels('NURSE').find(
    (p) => p.title === 'My assigned patients',
  ).rows;
  for (const row of nurseRows) {
    const a = careAllocations('NURSE').find((a) => a.patient === row.id);
    assert.equal(row.cells[1], a?.bed ?? 'Outpatient');
  }
});
test('preview input review catches invalid vitals, incomplete prescriptions, files and allocation conflicts', () => {
  const vital = stateFor('/medical-records', 'NURSE', 'vitals').tab.actions[0];
  const valid = {
    systolic: '118',
    diastolic: '76',
    pulse: '78',
    temperature: '36.8',
    spo2: '98',
    height: '170',
    weight: '70',
  };
  assert.equal(reviewCareAction(vital, valid), null);
  assert.ok(reviewCareAction(vital, { ...valid, spo2: '101' }));
  assert.ok(reviewCareAction(vital, { ...valid, systolic: '50' }));
  assert.ok(reviewCareAction(vital, { ...valid, weight: '' }));
  const rx = stateFor('/medical-records', 'DOCTOR', 'prescriptions').tab
    .actions[0];
  const item = {
    medicine: demoMedicines[0],
    form: 'Tablet',
    dose: '1 demo unit',
    frequency: 'OD',
    duration: '3',
  };
  assert.equal(reviewCareAction(rx, item), null);
  assert.ok(reviewCareAction(rx, { ...item, medicine2: demoMedicines[1] }));
  assert.ok(reviewCareAction(rx, { ...item, duration: '0' }));
  assert.equal(
    reviewCareAction(rx, {
      ...item,
      medicine2: demoMedicines[1],
      form2: 'Tablet',
      dose2: '1 demo unit',
      frequency2: 'OD',
      duration2: '1',
    }),
    null,
  );
  const upload = stateFor(
    '/medical-records',
    'DOCTOR',
    'attachments',
  ).tab.actions.find((a) => a.kind === 'attachment');
  assert.equal(
    reviewCareAction(
      upload,
      {},
      { name: 'demo.pdf', size: 100, type: 'application/pdf' },
    ),
    null,
  );
  assert.ok(
    reviewCareAction(
      upload,
      {},
      { name: 'demo.exe', size: 100, type: 'application/pdf' },
    ),
  );
  assert.ok(
    reviewCareAction(
      upload,
      {},
      { name: 'demo.pdf', size: 21 * 1024 * 1024, type: 'application/pdf' },
    ),
  );
  const allocate = stateFor('/wards', 'NURSE', 'beds').tab.actions[0];
  const patient = allocate.fields.find((f) => f.key === 'patient').options[0]
      .value,
    bed = allocate.fields.find((f) => f.key === 'bed').options[0].value;
  assert.equal(reviewCareAction(allocate, { patient, bed }), null);
  assert.ok(
    reviewCareAction(allocate, { patient: activeAllocations[0].patient, bed }),
  );
  assert.ok(
    reviewCareAction(allocate, { patient, bed: activeAllocations[0].bed }),
  );
  assert.ok(reviewCareAction(allocate, { patient, bed: 'C-303' }));
  const create = stateFor('/wards', 'HOSPITAL_ADMIN', 'wards').tab.actions[0];
  assert.ok(
    reviewCareAction(create, { name: 'Ward B', department: 'Cardiology' }),
  );
  assert.equal(
    reviewCareAction(create, { name: 'Ward D', department: 'Cardiology' }),
    null,
  );
  const medication = stateFor('/wards', 'NURSE', 'beds', {
    item: 'B-204',
  }).selected.actions.find((a) => a.kind === 'medication');
  const note = {
    medicine: demoMedicines[0],
    dose: '1 demo unit',
    date: demoDate,
    time: '09:00',
    note: 'Fictional entry',
  };
  assert.equal(reviewCareAction(medication, note), null);
  assert.ok(reviewCareAction(medication, { ...note, time: '11:00' }));
  assert.ok(reviewCareAction(medication, { ...note, date: '2026-02-30' }));
  assert.ok(reviewCareAction(medication, { ...note, date: '2026-12-06' }));
});
