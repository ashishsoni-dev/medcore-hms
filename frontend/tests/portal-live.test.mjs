import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { portalTabs } from '../constants/portal-tabs.ts';
import { roles } from '../constants/navigation.ts';
import { roleGrants } from '../../backend/src/auth/role-grants.ts';
import { portalSelection, portalHref, canUsePortal, canUsePortalSection, canBookPortalAppointment, canReadPortalCare, portalCareFor } from '../lib/portal-live.ts';

const id = '11111111-1111-4111-8111-111111111111';
const hospitalId = '22222222-2222-4222-8222-222222222222';
const patientId = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const user = (role = 'PATIENT', extra = {}) => ({ id, hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId, name: 'Fictional patient', email: 'demo@example.invalid', role, active: true, emailVerified: true, phoneVerified: false, permissions: roleGrants(role, false), ...(role === 'PATIENT' ? { patientId } : {}), ...extra });
const without = (permission) => user('PATIENT', { permissions: roleGrants('PATIENT', false).filter(p => p !== permission) });

test('portal selection uses nine fixed view names and only one exact booking intent; repeated or arbitrary values never select a record', () => {
  for (const { id: tab } of portalTabs) {
    assert.deepEqual(portalSelection(tab, 'book'), { tab, booking: tab === 'appointments' });
    assert.equal(portalHref(tab), tab === 'overview' ? '/portal' : `/portal?tab=${tab}`);
  }
  for (const invalid of [undefined, null, '', 'constructor', '__proto__', ['appointments'], ['profile', 'appointments'], other, 'appointments&patientId=' + other]) {
    assert.deepEqual(portalSelection(invalid, 'book'), { tab: 'overview', booking: false });
    assert.equal(portalHref(invalid, true), '/portal');
  }
  for (const invalid of [undefined, null, 'booking', ['book'], ['book','book'], other]) assert.deepEqual(portalSelection('appointments', invalid), { tab: 'appointments', booking: false });
  assert.equal(portalHref('appointments', true), '/portal?tab=appointments&view=book');
});
test('only an active verified linked patient with the base portal grant may mount a live portal', () => {
  for (const role of roles) {
    assert.equal(canUsePortal(user(role)), role === 'PATIENT');
    for (const { id: tab } of portalTabs) assert.equal(canUsePortalSection(user(role), tab), role === 'PATIENT');
  }
  for (const bad of [user('PATIENT', { active: false }), user('PATIENT', { emailVerified: false }), user('PATIENT', { hospitalId: null }), user('PATIENT', { patientId: undefined }), user('PATIENT', { patientId: 'DEMO-P-001' }), user('PATIENT', { id: id + '\n' }), without('GET /patients/:id')]) {
    assert.equal(canUsePortal(bad), false);
    assert.equal(canUsePortalSection(bad, 'overview'), false);
    assert.equal(canBookPortalAppointment(bad), false);
  }
});
test('each data tab independently requires its existing live permission and booking needs the exact browse and write grants', () => {
  for (const [tab, grant] of [['appointments','GET /appointments'],['appointments','GET /appointments/:id'],['records','GET /medical-records/:patientId'],['prescriptions','GET /prescriptions'],['reports','GET /lab-orders'],['billing','GET /invoices'],['billing','GET /invoices/:id'],['insurance','GET /insurance-claims/me'],['notifications','GET /notifications/me']]) {
    const restricted = without(grant);
    assert.equal(canUsePortalSection(restricted, tab), false);
    assert.equal(canUsePortalSection(restricted, 'profile'), true);
  }
  assert.equal(canUsePortalSection(user(), '__proto__'), false);
  assert.equal(canBookPortalAppointment(user()), true);
  for (const grant of ['GET /appointments', 'GET /appointments/:id', 'GET /departments/bookable', 'GET /doctors', 'GET /doctors/:id/slots', 'POST /appointments']) assert.equal(canBookPortalAppointment(without(grant)), false);
  assert.equal(canUsePortalSection(without('POST /appointments'), 'appointments'), true);
});
test('overview accepts only the shared dashboard client result bound to the expected patient, tenant, account and current grants', () => {
  const expected = user();
  const core = { role: 'PATIENT', hospitalId, patientId, appointments: [], recentRecords: [], recentPrescriptions: [], upcomingAppointments: 0, releasedRecords: 0, releasedPrescriptions: 0, approvedLabReports: 0, issuedInvoices: 0, outstandingBalance: '0.00' };
  const response = (live = expected, data = core) => ({ user: live, summary: { role: live.role, widgets: [], core: data } });
  assert.equal(canReadPortalCare(expected), true);
  assert.equal(portalCareFor(expected, response()), core);
  assert.equal(portalCareFor(expected, response(user('PATIENT', { permissions: [...expected.permissions].reverse() }))), core);
  for (const bad of [response(user('PATIENT', { id: other })), response(user('PATIENT', { patientId: other })), response(user('PATIENT', { hospitalId: other })), response(user('PATIENT', { active: false })), response(without('POST /appointments')), response(user('DOCTOR')), response(expected, { ...core, patientId: other }), response(expected, { ...core, hospitalId: other }), response(expected, { ...core, role: 'NURSE' }), response(expected, null)]) assert.equal(portalCareFor(expected, bad), null);
  for (const permission of ['GET /dashboard','GET /medical-records/:patientId','GET /appointments','GET /prescriptions','GET /lab-orders','GET /invoices']) assert.equal(canReadPortalCare(without(permission)), false);
});
test('live portal reuses existing authorized panels and shared styles; notification record routing remains higher priority', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const source = read('../components/portal/live-patient-portal.tsx');
  for (const component of ['AppointmentPanel','MedicalRecordTimeline','PrescriptionPanel','LabOrdersPanel','InvoiceDirectory','PatientPortalProfile','LiveNotificationWorkspace','PatientInsuranceHistory']) assert.match(source, new RegExp(`<${component}\\b`));
  assert.match(source, /className="cl-tabs po-tabs"/);
  assert.match(source, /patientId=\{user\.patientId\}/);
  assert.match(source, /if \(!canUsePortalSection\(user, selection\.tab\)/);
  assert.match(source, /authClient\(\)\.invoices\(user, 1\)/);
  assert.match(source, /portalCareFor\(user, result\)/);
  assert.match(source, /return \(\) => \{ active = false; \}/);
  assert.doesNotMatch(source, /portal-preview|demoPatient|localStorage|sessionStorage|\/insurance-claims/);
  const route = read('../components/portal/portal-route.tsx');
  assert.match(route, /portalSelection\(query\.tab, query\.view\)/);
  const workspace = read('../components/auth/authenticated-workspace.tsx');
  assert.ok(workspace.indexOf('notification !== undefined ?') < workspace.indexOf('<LivePatientPortal'));
  const booking = read('../components/clinical/appointment-workspace.tsx');
  assert.match(booking, /initialBooking && canBook \? 'booking' : 'list'/);
  const dashboard = read('../components/dashboard/care-dashboard.tsx');
  assert.match(dashboard, /portalHref\('appointments', true\)/);
  assert.match(dashboard, /portalHref\('prescriptions'\)/);
  assert.match(dashboard, /data\.approvedLabReports/);
  assert.match(dashboard, /billingMoney\(data\.outstandingBalance\)/);
  assert.match(source, /snapshot\.approvedLabReports/);
  assert.match(source, /snapshot\.releasedPrescriptions/);
  assert.match(source, /billingMoney\(snapshot\.outstandingBalance\)/);
  assert.doesNotMatch(dashboard, /Pending integration|Phase 3/);
  const scheduling = read('../components/dashboard/scheduling-dashboard.tsx');
  assert.match(scheduling, /data\.labStatusCounts\.PENDING_APPROVAL/);
  assert.doesNotMatch(scheduling, /Pending integration|Phase 3/);
});
