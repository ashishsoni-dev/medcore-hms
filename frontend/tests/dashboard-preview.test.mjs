import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dashboardPreviews,
  resolvePreviewRole,
  snapshotDate,
} from '../constants/dashboard-preview.ts';
import { demoBeds } from '../constants/care-preview.ts';
import { todayAppointments } from '../constants/clinical-preview.ts';
import { navigationFor, roles } from '../constants/navigation.ts';

const panelsFor = (role) =>
  dashboardPreviews[role].sections.flatMap((section) => section.panels);

test('one dashboard definition exists for every approved role', () => {
  assert.deepEqual(Object.keys(dashboardPreviews).sort(), [...roles].sort());
  assert.equal(
    new Set(roles.map((role) => dashboardPreviews[role].title)).size,
    9,
  );
  for (const role of roles) {
    const definition = dashboardPreviews[role];
    assert.ok(definition.metrics.length >= 4, role);
    assert.ok(definition.sections.length > 0, role);
    assert.ok(
      definition.userName && definition.context && definition.description,
      role,
    );
    assert.equal(
      new Set(definition.metrics.map((metric) => metric.label)).size,
      definition.metrics.length,
      role,
    );
  }
});

test('role preview is development-only and invalid values fail closed', () => {
  for (const environment of ['production', 'test', undefined]) {
    assert.equal(resolvePreviewRole(environment, undefined), null);
    for (const role of roles)
      assert.equal(resolvePreviewRole(environment, role), null);
  }
  assert.equal(resolvePreviewRole('development', undefined), 'HOSPITAL_ADMIN');
  for (const role of roles)
    assert.equal(resolvePreviewRole('development', role), role);
  for (const invalid of [
    '',
    'ADMIN',
    'constructor',
    '__proto__',
    ['DOCTOR', 'PATIENT'],
    null,
    1,
  ]) {
    assert.equal(resolvePreviewRole('development', invalid), null);
  }
});

test('dashboard tables have consistent columns, status cells and unique row IDs', () => {
  for (const role of roles) {
    const panels = panelsFor(role);
    assert.equal(
      new Set(panels.map((panel) => panel.title)).size,
      panels.length,
      role,
    );
    for (const panel of panels) {
      if (panel.kind !== 'table') continue;
      assert.equal(
        new Set(panel.rows.map((row) => row.id)).size,
        panel.rows.length,
        panel.title,
      );
      for (const row of panel.rows) {
        assert.equal(row.cells.length, panel.columns.length, panel.title);
        assert.equal(Boolean(row.status), panel.statusColumn, panel.title);
      }
    }
  }
});

test('quick actions refer only to the role’s planned workspace routes', () => {
  for (const role of roles) {
    const allowed = navigationFor(role).map((item) => item.href);
    const actions = panelsFor(role)
      .filter((panel) => panel.kind === 'actions')
      .flatMap((panel) => panel.actions);
    assert.ok(actions.length >= 3, role);
    for (const action of actions) {
      assert.ok(allowed.includes(action.route), `${role}: ${action.route}`);
      assert.ok([1, 2, 3].includes(action.phase));
      assert.ok(action.label && action.description);
    }
  }
});

test('hospital administrator widgets include reconciled occupancy and weekly appointments', () => {
  const panels = panelsFor('HOSPITAL_ADMIN');
  const occupancy = panels.find((panel) => panel.kind === 'occupancy');
  const departments = panels.find((panel) => panel.kind === 'heatmap');
  const trend = panels.find((panel) => panel.kind === 'trend');
  assert.equal(
    occupancy.occupied + occupancy.available + occupancy.unavailable,
    demoBeds.length,
  );
  assert.equal(
    departments.departments.reduce((sum, dept) => sum + dept.occupied, 0),
    occupancy.occupied,
  );
  assert.equal(
    departments.departments.reduce((sum, dept) => sum + dept.capacity, 0),
    demoBeds.length,
  );
  for (const dept of departments.departments)
    assert.ok(dept.occupied >= 0 && dept.occupied <= dept.capacity);
  assert.equal(trend.points.length, 7);
  assert.equal(trend.points.at(-1).value, todayAppointments.length);
  assert.ok(panels.some((panel) => panel.title === 'Low-stock alerts'));
  assert.ok(panels.some((panel) => panel.title === 'Recent activity'));
});

test('doctor layout includes all PRD-specific clinical widgets', () => {
  const panels = panelsFor('DOCTOR');
  assert.ok(panels.some((panel) => panel.kind === 'lookup'));
  const calendar = panels.find((panel) => panel.kind === 'calendar');
  assert.equal(calendar.events.length, 4);
  assert.deepEqual(
    calendar.days,
    calendar.events.map((event) => event.day),
  );
  for (const title of [
    'Today’s appointment timeline',
    'Laboratory status',
    'Recent prescriptions',
  ]) {
    assert.ok(
      panels.some((panel) => panel.title === title),
      title,
    );
  }
});

test('platform and patient previews omit unrelated clinical and finance data', () => {
  const platform = JSON.stringify(dashboardPreviews.SUPER_ADMIN);
  const patient = JSON.stringify(dashboardPreviews.PATIENT);
  for (const name of ['Rohan Verma', 'Nisha Shah', 'Arnav Rao', 'Kavya Sen'])
    assert.ok(!platform.includes(name));
  for (const name of ['Nisha Shah', 'Arnav Rao', 'Kavya Sen', 'Platform Admin'])
    assert.ok(!patient.includes(name));
  assert.ok(
    panelsFor('PATIENT').some((panel) => panel.title === 'My invoices'),
  );
  assert.ok(
    panelsFor('PATIENT').some((panel) => panel.title === 'Medical history'),
  );
  assert.equal(snapshotDate, '9 December 2026');
});

test('nursing dashboard includes assigned patients, observations and care history', () => {
  const panels = panelsFor('NURSE');
  for (const title of [
    'My assigned patients',
    'Vitals alerts',
    'Recent vitals',
    'Recent care notes',
    'Medication schedule',
    'Today’s care tasks',
  ]) {
    assert.ok(
      panels.some((panel) => panel.title === title),
      title,
    );
  }
  assert.ok(panels.some((panel) => panel.kind === 'occupancy'));
});
