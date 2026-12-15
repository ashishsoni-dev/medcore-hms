import { test as base, expect } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import { Buffer } from 'node:buffer';
import { installAuthResponseObserver } from './auth-response-observer.mjs';

const frontend = 'http://127.0.0.1:3000';
const api = 'http://127.0.0.1:3001';
const fixture = JSON.parse(process.env.MEDCORE_BROWSER_FIXTURE || 'null');
// Independent expectations, rather than deriving the expected permissions from the application.
const roleViews = {
  PATIENT: { title: 'Patient dashboard', marker: 'No upcoming appointments', paths: ['/dashboard', '/portal', '/notifications'], forbidden: '/hospitals' },
  DOCTOR: { title: null, marker: 'No appointments today', paths: ['/dashboard', '/availability', '/patients', '/appointments', '/medical-records', '/wards', '/notifications'], forbidden: '/portal' },
  NURSE: { title: 'Nurse dashboard', marker: 'No current patient assignments', paths: ['/dashboard', '/patients', '/medical-records', '/wards', '/notifications'], forbidden: '/billing' },
  RECEPTIONIST: { title: 'Receptionist dashboard', marker: 'No appointments today', paths: ['/dashboard', '/patients', '/appointments', '/billing', '/notifications'], forbidden: '/medical-records' },
  SUPER_ADMIN: { title: 'Platform overview', marker: 'Registered hospitals', paths: ['/dashboard', '/hospitals', '/analytics', '/notifications'], forbidden: '/medical-records' },
  HOSPITAL_ADMIN: { title: 'Hospital overview', marker: 'Active doctors', paths: ['/dashboard', '/hospital-admin', '/availability', '/patients', '/appointments', '/wards', '/billing', '/analytics', '/notifications'], forbidden: '/hospitals' },
  LAB_TECHNICIAN: { title: 'Laboratory dashboard', marker: 'Open lab orders', paths: ['/dashboard', '/laboratory', '/notifications'], forbidden: '/pharmacy' },
  PHARMACIST: { title: 'Pharmacy dashboard', marker: 'Pending prescriptions', paths: ['/dashboard', '/pharmacy', '/notifications'], forbidden: '/laboratory' },
  ACCOUNTANT: { title: 'Finance dashboard', marker: 'Outstanding balance', paths: ['/dashboard', '/billing', '/analytics', '/notifications'], forbidden: '/medical-records' },
};
const expectedRoles = fixture?.group === 'care' ? ['PATIENT', 'DOCTOR', 'NURSE', 'RECEPTIONIST'] :
  fixture?.group === 'operations' ? ['SUPER_ADMIN', 'HOSPITAL_ADMIN', 'LAB_TECHNICIAN', 'PHARMACIST', 'ACCOUNTANT'] :
  fixture?.group === 'booking' ? ['PATIENT', 'DOCTOR'] :
  fixture?.group === 'encounter' ? ['RECEPTIONIST', 'DOCTOR', 'PATIENT'] :
  fixture?.group === 'release' ? ['RECEPTIONIST', 'DOCTOR', 'PATIENT', 'PATIENT'] :
  fixture?.group === 'laboratory' ? ['DOCTOR', 'LAB_TECHNICIAN', 'PATIENT', 'LAB_TECHNICIAN'] :
  fixture?.group === 'payment' ? ['PATIENT', 'ACCOUNTANT', 'DOCTOR', 'PATIENT'] :
  fixture?.group === 'pharmacy' ? ['DOCTOR', 'PHARMACIST', 'PATIENT'] :
  fixture?.group === 'ward' ? ['DOCTOR', 'NURSE', 'ACCOUNTANT', 'PATIENT'] : null;
if (!expectedRoles || !Array.isArray(fixture.accounts) || fixture.accounts.length !== expectedRoles.length ||
    fixture.accounts.map(a => a.role).join(',') !== expectedRoles.join(',') ||
    fixture.hospitals?.length !== 2 || new Set(fixture.hospitals.map(h => h.id)).size !== 2 ||
    fixture.accounts.some(a => a.role === 'SUPER_ADMIN' ? a.hospitalId !== null : !fixture.hospitals.some(h => h.id === a.hospitalId && h.name === a.hospitalName)) ||
    typeof fixture.password !== 'string') {
  throw new Error('Run authenticated-browser-check.cjs to provision an isolated fixture database.');
}
const authWrites = new Set(['/auth/login', '/auth/refresh', '/auth/logout']);
const bookingPatient = fixture.group === 'booking' ? fixture.accounts[0] : null;
const bookingDoctor = fixture.group === 'booking' ? fixture.accounts[1] : null;
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
if (bookingPatient && (!uuid(bookingPatient.patientId) || !uuid(bookingDoctor.doctorId) || !uuid(bookingDoctor.departmentId) ||
    bookingPatient.hospitalId !== bookingDoctor.hospitalId || !/^\d{4}-\d{2}-\d{2}$/.test(fixture.bookingDay))) {
  throw new Error('Invalid isolated booking fixture');
}

const release = fixture.group === 'release';
const encounter = fixture.group === 'encounter' || release;
const encounterPatient = encounter ? fixture.accounts[2] : null;
const encounterDoctor = encounter ? fixture.accounts[1] : null;
const encounterReceptionist = encounter ? fixture.accounts[0] : null;
const foreignPatient = release ? fixture.accounts[3] : null;
const emergencyTitle = 'RECEPTIONIST: book and confirm an emergency appointment';
const encounterTitle = 'DOCTOR: start encounter, save note and complete';
const patientEncounterTitle = 'PATIENT: see completed visit but not unreleased record';
const releaseTitle = 'DOCTOR: confirm release of the completed medical record';
const releasedPatientTitle = 'PATIENT: view the released record and clinical note';
const foreignPatientTitle = 'FOREIGN PATIENT: released encounter remains outside tenant scope';
if (encounter && (!uuid(encounterPatient.patientId) || !uuid(encounterDoctor.doctorId) || !uuid(encounterDoctor.departmentId) ||
    fixture.accounts.slice(0, 3).some(a => a.hospitalId !== encounterPatient.hospitalId) ||
    (release && (!uuid(foreignPatient.patientId) || foreignPatient.hospitalId === encounterPatient.hospitalId || foreignPatient.patientId === encounterPatient.patientId || foreignPatient.id === encounterPatient.id)) ||
    fixture.encounterReason !== 'Fictional emergency workflow test' || fixture.encounterNote !== 'Fictional browser encounter note.')) {
  throw new Error('Invalid isolated encounter fixture');
}
// Domain writes have a per-journey exact order, method, resource and body.
// IDs created by the API are bound only after scoped real reads in that journey.
function encounterWritePlan(title, appointmentId, recordId) {
  if (!encounter) return [];
  const status = (version, value) => ({ method: 'PATCH', path: `/appointments/${appointmentId}/status`, body: { version, status: value }, bound: uuid(appointmentId) });
  if (title === emergencyTitle) return [
    { method: 'POST', path: '/appointments/emergency', body: { patientId: encounterPatient.patientId, doctorId: encounterDoctor.doctorId, departmentId: encounterDoctor.departmentId, reason: fixture.encounterReason }, bound: true },
    status(0, 'CONFIRMED'),
  ];
  if (title === encounterTitle) return [
    status(1, 'IN_PROGRESS'),
    { method: 'POST', path: `/medical-records/${recordId}/notes`, body: { note: fixture.encounterNote }, bound: uuid(recordId) },
    status(2, 'COMPLETED'),
  ];
  if (release && title === releaseTitle) return [
    { method: 'POST', path: `/medical-records/${recordId}/release`, body: { confirm: true }, bound: uuid(recordId) },
  ];
  return [];
}
function matchesEncounterWrite(next, method, path, body) {
  return !!next?.bound && method === next.method && path === next.path && !!body &&
    Object.keys(body).sort().join(',') === Object.keys(next.body).sort().join(',') &&
    Object.entries(next.body).every(([key, value]) => body[key] === value);
}

const laboratory = fixture.group === 'laboratory';
const lab = laboratory ? fixture.lab : null;
const [labDoctor, labTechnician, labPatient, labSenior] = laboratory ? fixture.accounts : [];
const labDoctorTitle = 'DOCTOR: start encounter and order a laboratory test';
const labTechnicianTitle = 'LAB_TECHNICIAN: collect sample, process and submit results';
const labBeforeTitle = 'PATIENT: pending laboratory report remains private';
const labSeniorTitle = 'SENIOR LAB_TECHNICIAN: review and approve the exact revision';
const labAfterTitle = 'PATIENT: read the approved laboratory report';
if (laboratory && (!lab || !uuid(lab.appointmentId) || !uuid(lab.testId) || !uuid(lab.rangeId) || !uuid(labPatient.patientId) || !uuid(labDoctor.doctorId) ||
    !uuid(labDoctor.departmentId) || new Set(fixture.accounts.map(a => a.id)).size !== 4 || fixture.accounts.some(a => a.hospitalId !== labPatient.hospitalId) ||
    lab.name !== 'Fictional Browser Lab Test' || lab.unit !== 'fictional unit' || lab.value !== '2.5000' || lab.charge !== '120.50')) {
  throw new Error('Invalid isolated laboratory fixture');
}
function labWritePlan(title, recordId, orderId) {
  if (!laboratory) return [];
  const status = (version, value) => ({ method: 'PATCH', path: `/appointments/${lab.appointmentId}/status`, body: { version, status: value }, bound: true });
  const action = (method, suffix, body) => ({ method, path: `/lab-orders/${orderId}/${suffix}`, body, bound: uuid(orderId) });
  if (title === labDoctorTitle) return [status(0, 'IN_PROGRESS'), { method: 'POST', path: '/lab-orders', body: { medicalRecordId: recordId, testIds: [lab.testId] }, bound: uuid(recordId) }, status(1, 'COMPLETED')];
  if (title === labTechnicianTitle) return [action('POST', 'collect', { confirmed: true }), action('PATCH', 'status', { status: 'PROCESSING' }), action('PATCH', 'result', { expectedRevision: 0, results: [{ testId: lab.testId, value: lab.value, unit: lab.unit }] })];
  if (title === labSeniorTitle) return [action('POST', 'review', { expectedRevision: 1, approved: true })];
  return [];
}
function matchesLabWrite(next, method, path, body) {
  return !!next?.bound && next.method === method && next.path === path && isDeepStrictEqual(body, next.body);
}

const payment = fixture.group === 'payment';
const bill = payment ? fixture.bill : null;
const [billPatient, billAccountant, billDoctor, billForeign] = payment ? fixture.accounts : [];
const billBeforeTitle = 'PATIENT: draft invoice stays private';
const billIssueTitle = 'ACCOUNTANT: review and issue the exact draft invoice';
const billPayTitle = 'PATIENT: explicitly simulate payment and download the receipt';
const billLedgerTitle = 'ACCOUNTANT: verify the settled invoice and ledger';
const billForeignTitle = 'FOREIGN PATIENT: issued invoice remains outside tenant scope';
if (payment && (!bill || ![bill.appointmentId, bill.recordId, bill.invoiceId, bill.lineId, billPatient.patientId, billDoctor.doctorId, billDoctor.departmentId, billForeign.patientId].every(uuid) ||
    new Set(fixture.accounts.map(a => a.id)).size !== 4 || fixture.accounts.slice(0,3).some(a => a.hospitalId !== billPatient.hospitalId) ||
    billForeign.hospitalId === billPatient.hospitalId || billForeign.patientId === billPatient.patientId ||
    !bill.number.startsWith('INV-BROWSER-') || !uuid(bill.number.slice('INV-BROWSER-'.length)) || bill.total !== '500.00' || bill.description !== 'Fictional browser consultation')) {
  throw new Error('Invalid isolated payment fixture');
}
function matchesBillWrite(title, index, method, path, body) {
  if (!payment || index !== 0 || method !== 'POST' || !body) return false;
  if (title === billIssueTitle) return path === `/invoices/${bill.invoiceId}/finalize` && isDeepStrictEqual(body, { confirmed: true, expectedTotal: bill.total });
  if (title === billPayTitle) return path === `/invoices/${bill.invoiceId}/checkout` && uuid(body.idempotencyKey) &&
    isDeepStrictEqual(body, { method: 'STRIPE', confirmed: true, expectedOutstanding: bill.total, idempotencyKey: body.idempotencyKey, simulation: true });
  return false;
}

const pharmacy = fixture.group === 'pharmacy';
const rx = pharmacy ? fixture.rx : null;
const [rxDoctor, rxPharmacist, rxPatient] = pharmacy ? fixture.accounts : [];
const rxDoctorTitle = 'DOCTOR: upload fictional signature, issue prescription and release encounter';
const rxPharmacistTitle = 'PHARMACIST: verify and dispense exact signed quantities';
const rxPatientTitle = 'PATIENT: view fulfilled prescription and download signed PDF';
const rxPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkaGhgYGBgYmBgYGBgAAALqgEE5z0TngAAAABJRU5ErkJggg==', 'base64');
if (pharmacy && (!rx || ![rx.appointmentId, rx.medicineId, rxDoctor.doctorId, rxDoctor.departmentId, rxPatient.patientId].every(uuid) ||
    new Set(fixture.accounts.map(a => a.id)).size !== 3 || fixture.accounts.some(a => a.hospitalId !== rxDoctor.hospitalId) ||
    rx.name !== 'Fictional Browser Medicine' || rx.dosage !== 'Fictional dosage' || rx.frequency !== 'BD' || rx.durationDays !== 3 || rx.authorizedQuantity !== 6 || rx.instructions !== 'Fictional directions only')) throw new Error('Invalid isolated pharmacy fixture');
function rxItem() {
  return { medicineId: rx.medicineId, form: 'TABLET', dosage: rx.dosage, frequency: rx.frequency, durationDays: rx.durationDays, authorizedQuantity: rx.authorizedQuantity, instructions: rx.instructions };
}
function rxWritePlan(title, recordId, prescriptionId) {
  if (!pharmacy) return [];
  const status = (version, value) => ({ method: 'PATCH', path: `/appointments/${rx.appointmentId}/status`, body: { version, status: value }, bound: true });
  if (title === rxDoctorTitle) return [status(0, 'IN_PROGRESS'),
    { method: 'POST', path: `/doctors/${rxDoctor.doctorId}/signature`, multipart: true, bound: true },
    { method: 'POST', path: '/prescriptions', body: { medicalRecordId: recordId, items: [rxItem()] }, bound: uuid(recordId) },
    status(1, 'COMPLETED'), { method: 'POST', path: `/medical-records/${recordId}/release`, body: { confirm: true }, bound: uuid(recordId) }];
  if (title === rxPharmacistTitle) return ['verify','dispense'].map(action => ({ method: 'POST', path: `/prescriptions/${prescriptionId}/${action}`, body: { confirm: true }, bound: uuid(prescriptionId) }));
  return [];
}
function matchesRxWrite(next, method, path, body, contentType) {
  if (!next?.bound || next.method !== method || next.path !== path) return false;
  // Chromium may omit binary parts from intercepted request data. Limit the single
  // upload to the bound doctor's multipart endpoint; verify actual bytes via the
  // saved digest, size, ownership and encrypted file in the backend runner.
  if (next.multipart) return /^multipart\/form-data;\s*boundary=[A-Za-z0-9_-]{1,100}$/i.test(contentType ?? '');
  return isDeepStrictEqual(body, next.body);
}

const ward = fixture.group === 'ward';
const stayFixture = ward ? fixture.stayFixture : null;
const [wardDoctor, wardNurse, wardAccountant, wardPatient] = ward ? fixture.accounts : [];
const wardStartTitle = 'DOCTOR: start the visit for ward admission';
const wardDraftTitle = 'ACCOUNTANT: create consultation draft before room admission';
const wardNurseTitle = 'NURSE: admit, access care and discharge from assigned bed';
const wardCompleteTitle = 'DOCTOR: complete visit after discharge';
const wardBillTitle = 'ACCOUNTANT: add the saved room charge and issue invoice';
const wardPatientTitle = 'PATIENT: read the issued consultation and room charges';
if (ward && (!stayFixture || ![stayFixture.appointmentId, stayFixture.wardId, stayFixture.roomId, stayFixture.bedId, wardDoctor.doctorId, wardDoctor.departmentId, wardPatient.patientId].every(uuid) ||
    new Set(fixture.accounts.map(a => a.id)).size !== 4 || fixture.accounts.some(a => a.hospitalId !== wardDoctor.hospitalId) ||
    stayFixture.wardName !== 'Fictional Browser Ward' || stayFixture.roomName !== 'Fictional Browser Room' || stayFixture.bedName !== 'Fictional Browser Bed' || stayFixture.rate !== '450.50' || stayFixture.total !== '950.50')) throw new Error('Invalid isolated ward fixture');
function wardWritePlan(title, stayId, invoiceId) {
  if (!ward) return [];
  const status = (version, value) => ({ method: 'PATCH', path: `/appointments/${stayFixture.appointmentId}/status`, body: { version, status: value }, bound: true });
  if (title === wardStartTitle) return [status(0, 'IN_PROGRESS')];
  if (title === wardDraftTitle) return [{ method: 'POST', path: '/invoices', body: { appointmentId: stayFixture.appointmentId }, bound: true }];
  if (title === wardCompleteTitle) return [status(1, 'COMPLETED')];
  if (title === wardNurseTitle) return [{ method: 'POST', path: '/bed-allocations', body: { bedId: stayFixture.bedId, patientId: wardPatient.patientId, appointmentId: stayFixture.appointmentId }, bound: true }, { method: 'POST', path: `/bed-allocations/${stayId}/discharge`, body: { confirm: true }, bound: uuid(stayId) }];
  if (title === wardBillTitle) return [{ method: 'POST', path: `/invoices/${invoiceId}/items`, body: { source: 'ROOM', sourceId: stayId, quantity: 1 }, bound: uuid(stayId) && uuid(invoiceId) }, { method: 'POST', path: `/invoices/${invoiceId}/finalize`, body: { confirmed: true, expectedTotal: stayFixture.total }, bound: uuid(stayId) && uuid(invoiceId) }];
  return [];
}
function matchesWardWrite(next, method, path, body) {
  return !!next?.bound && next.method === method && next.path === path && isDeepStrictEqual(body, next.body);
}

const test = base.extend({
  boundary: [async ({ context, page }, use, testInfo) => {
    // Verify the exact two disposable tenant IDs before sending any login request.
    const response = await fetch(`${api}/hospitals/public`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    expect(response.status).toBe(200);
    const directory = await response.json();
    expect(directory.success).toBe(true);
    expect(directory.data.map(h => h.id).sort()).toEqual(fixture.hospitals.map(h => h.id).sort());
    let blocked = 0, errors = 0, bookingWrites = 0, encounterWrites = 0, labWrites = 0, billWrites = 0, rxWrites = 0, wardWrites = 0;
    let appointmentId, recordId, orderId, prescriptionId, stayId, invoiceId;
    const allowBooking = fixture.group === 'booking' && testInfo.title === 'PATIENT: book a real appointment and verify persistence';
    const watchErrors = tab => tab.on('pageerror', () => { errors++; });
    watchErrors(page);
    context.on('page', watchErrors);
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      let bookingAllowed = false;
      if (allowBooking && bookingWrites === 0 && url.origin === api && url.pathname === '/appointments' && !url.search && method === 'POST') {
        let body;
        try { body = request.postDataJSON(); } catch { /* invalid payload remains blocked */ }
        bookingAllowed = !!body && Object.keys(body).sort().join(',') === 'departmentId,doctorId,slotId' &&
          body.doctorId === bookingDoctor.doctorId && body.departmentId === bookingDoctor.departmentId && uuid(body.slotId);
        if (bookingAllowed) bookingWrites++;
      }
      let encounterAllowed = false;
      if (encounter && url.origin === api && !url.search && ['POST', 'PATCH'].includes(method)) {
        let body;
        try { body = request.postDataJSON(); } catch { /* invalid payload remains blocked */ }
        encounterAllowed = matchesEncounterWrite(encounterWritePlan(testInfo.title, appointmentId, recordId)[encounterWrites], method, url.pathname, body);
        if (encounterAllowed) encounterWrites++;
      }
      let labAllowed = false;
      if (laboratory && url.origin === api && !url.search && ['POST', 'PATCH'].includes(method)) {
        let body;
        try { body = request.postDataJSON(); } catch { /* invalid payload remains blocked */ }
        labAllowed = matchesLabWrite(labWritePlan(testInfo.title, recordId, orderId)[labWrites], method, url.pathname, body);
        if (labAllowed) labWrites++;
      }
      let billAllowed = false;
      if (payment && url.origin === api && !url.search && method === 'POST') {
        let body;
        try { body = request.postDataJSON(); } catch { /* invalid payload remains blocked */ }
        billAllowed = matchesBillWrite(testInfo.title, billWrites, method, url.pathname, body);
        if (billAllowed) billWrites++;
      }
      let rxAllowed = false;
      if (pharmacy && url.origin === api && !url.search && ['POST','PATCH'].includes(method)) {
        let body;
        try { body = request.postDataJSON(); } catch { /* multipart or malformed JSON */ }
        rxAllowed = matchesRxWrite(rxWritePlan(testInfo.title, recordId, prescriptionId)[rxWrites], method, url.pathname, body, request.headers()['content-type']);
        if (rxAllowed) rxWrites++;
      }
      let wardAllowed = false;
      if (ward && url.origin === api && !url.search && ['POST','PATCH'].includes(method)) {
        let body;
        try { body = request.postDataJSON(); } catch { /* malformed payload remains blocked */ }
        wardAllowed = matchesWardWrite(wardWritePlan(testInfo.title, stayId, invoiceId)[wardWrites], method, url.pathname, body);
        if (wardAllowed) wardWrites++;
      }
      const allowed = bookingAllowed || encounterAllowed || labAllowed || billAllowed || rxAllowed || wardAllowed || (url.origin === frontend && ['GET', 'HEAD'].includes(method)) ||
        (url.origin === api && (['GET', 'HEAD', 'OPTIONS'].includes(method) || (method === 'POST' && authWrites.has(url.pathname) && !url.search))) ||
        ['data:', 'blob:'].includes(url.protocol);
      if (allowed) await route.continue();
      else { blocked++; await route.abort(); }
    });
    await context.routeWebSocket('**/*', async socket => {
      const url = new URL(socket.url());
      if (url.origin === 'ws://127.0.0.1:3001' && ['/socket.io', '/socket.io/'].includes(url.pathname)) socket.connectToServer();
      else { blocked++; await socket.close(); }
    });
    const receipts = [];
    receipts.bindAppointment = id => {
      if (!encounter || !uuid(id) || (appointmentId && appointmentId !== id)) throw new Error('Invalid encounter appointment binding');
      appointmentId = id;
    };
    receipts.bindRecord = id => {
      if ((!encounter && !laboratory && !pharmacy) || !uuid(id) || (recordId && recordId !== id)) throw new Error('Invalid encounter record binding');
      recordId = id;
    };
    receipts.bindLabOrder = id => {
      if (!laboratory || !uuid(id) || (orderId && orderId !== id)) throw new Error('Invalid lab order binding');
      orderId = id;
    };
    receipts.bindPrescription = id => {
      if (!pharmacy || !uuid(id) || (prescriptionId && prescriptionId !== id)) throw new Error('Invalid prescription binding');
      prescriptionId = id;
    };
    receipts.bindStay = id => {
      if (!ward || !uuid(id) || (stayId && stayId !== id)) throw new Error('Invalid ward stay binding');
      stayId = id;
    };
    receipts.bindWardInvoice = id => {
      if (!ward || !uuid(id) || (invoiceId && invoiceId !== id)) throw new Error('Invalid ward invoice binding');
      invoiceId = id;
    };
    await context.exposeBinding('__medcoreTestAuthReceipt', (source, receipt) => {
      if (source.page === page && source.frame === page.mainFrame() && source.frame.url().startsWith(`${frontend}/`)) receipts.push(receipt);
    });
    await context.addInitScript(installAuthResponseObserver, {
      frontend, api, accounts: fixture.accounts.map(({ id, role, hospitalId }) => ({ id, role, hospitalId })),
    });
    await use(receipts);
    expect(blocked, 'No external traffic or unexpected mutations').toBe(0);
    expect(errors, 'No uncaught JavaScript errors').toBe(0);
    if (testInfo.status === 'passed') {
      expect(bookingWrites).toBe(allowBooking ? 1 : 0);
      expect(encounterWrites).toBe(encounterWritePlan(testInfo.title, appointmentId, recordId).length);
      expect(labWrites).toBe(labWritePlan(testInfo.title, recordId, orderId).length);
      expect(billWrites).toBe(payment && [billIssueTitle, billPayTitle].includes(testInfo.title) ? 1 : 0);
      expect(rxWrites).toBe(rxWritePlan(testInfo.title, recordId, prescriptionId).length);
      expect(wardWrites).toBe(wardWritePlan(testInfo.title, stayId, invoiceId).length);
    }
    // A failed journey may stop before logout; the runner still destroys its isolated sessions.
    if (testInfo.status === 'passed') expect((await context.cookies()).some(c => c.name === 'medcore_refresh')).toBe(false);
  }, { auto: true }],
});

function apiResponse(page, path, method = 'GET') {
  const pending = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === api && url.pathname === path && response.request().method() === method &&
      (path !== '/dashboard' || url.searchParams.get('core') === 'true');
  });
  // If an earlier assertion fails, closing the page rejects this waiter.
  // Handle that rejection immediately; the awaited original still fails normally.
  void pending.catch(() => {});
  return pending;
}
async function refreshCookie(context) {
  const cookie = (await context.cookies()).find(c => c.name === 'medcore_refresh');
  expect(!!cookie).toBe(true);
  expect(cookie.httpOnly).toBe(true);
  expect(cookie.sameSite).toBe('Strict');
  expect(cookie.secure).toBe(false); // This run is restricted to HTTP loopback development.
  return cookie.value;
}
async function dashboard(page, account) {
  const view = roleViews[account.role];
  const title = view.title ?? `Welcome, ${account.name}`;
  await expect(page.locator('main#main-content').getByRole('heading', { name: title, exact: true })).toBeVisible();
  await expect(page.locator('header').getByText(account.name, { exact: true })).toBeVisible();
  await expect(page.locator('.dash-preview-toolbar, #dashboard-role')).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const paths = view.paths;
  await expect(nav.getByRole('link')).toHaveCount(paths.length);
  expect(await nav.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual(paths);
  await expect(nav.getByRole('link', { name: 'Dashboard', exact: true })).toHaveAttribute('aria-current', 'page');
  const main = page.locator('main#main-content');
  if ((encounter || laboratory) && account.role === 'DOCTOR') {
    // This doctor has a confirmed immediate appointment, not an empty schedule.
    // The list below verifies its exact identity/status without relying on midnight.
    await expect(main.getByRole('heading', { name: /^Today’s appointments \(\d+\)$/ })).toBeVisible();
  } else await expect(main.getByText(view.marker, { exact: true })).toBeVisible();
  if (account.role === 'SUPER_ADMIN') {
    for (const hospital of fixture.hospitals) await expect(main.getByText(hospital.name, { exact: true })).toBeVisible();
  } else {
    for (const hospital of fixture.hospitals.filter(h => h.id !== account.hospitalId)) {
      await expect(main.getByText(hospital.name, { exact: false })).toHaveCount(0);
    }
  }
}
async function assertDashboardResponse(pending, account) {
  const response = await pending;
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.success).toBe(true);
  expect(body.data.role).toBe(account.role);
  expect(body.data.core.role).toBe(account.role);
  expect(body.data.core.hospitalId).toBe(account.hospitalId);
  expect(body.data.core.hospitalName).toBe(account.hospitalName);
  if (account.role === 'PATIENT') expect(body.data.core.patientId).toBe(account.patientId);
  if (account.role === 'SUPER_ADMIN') {
    expect(body.data.core.counts.registeredHospitals).toBe(2);
    expect(body.data.core.counts.verifiedHospitals).toBe(2);
    expect(body.data.core.groups.hospitals.rows.map(h => h.hospitalId).sort()).toEqual(fixture.hospitals.map(h => h.id).sort());
  } else if (body.data.core.groups) {
    for (const group of Object.values(body.data.core.groups)) {
      expect(group.rows.every(row => row.hospitalId === account.hospitalId)).toBe(true);
    }
  }
}
async function login(page, account, receipts) {
  const googlePending = apiResponse(page, '/auth/google');
  await page.goto('/login');
  const google = await googlePending;
  expect(google.status()).toBe(200);
  expect((await google.json()).data.enabled).toBe(false);
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeDisabled();
  await page.locator('#login-email').fill(account.email);
  await page.locator('#login-password').fill(fixture.password);
  const dashboardPending = apiResponse(page, '/dashboard');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect.poll(() => receipts.filter(r => r.path === '/auth/login')).toEqual([{
    path: '/auth/login', status: 200, success: true, authenticated: true,
    accountMatches: [account.role], noRefreshToken: true,
  }]);
  await assertDashboardResponse(dashboardPending, account);
  await expect(page).toHaveURL(`${frontend}/dashboard`);
  await dashboard(page, account);
}
async function reloadDashboard(page, context, account) {
  const before = await refreshCookie(context);
  const refreshPending = apiResponse(page, '/auth/refresh', 'POST');
  const dashboardPending = apiResponse(page, '/dashboard');
  await page.reload();
  expect((await refreshPending).status()).toBe(200);
  await assertDashboardResponse(dashboardPending, account);
  await dashboard(page, account);
  const after = await refreshCookie(context);
  expect(before !== after, 'Refresh credential rotated (values are not logged)').toBe(true);
  expect(await page.evaluate(() => !document.cookie.includes('medcore_refresh='))).toBe(true);
  expect(await page.evaluate(() => [localStorage, sessionStorage].every(storage => Object.keys(storage).every(key => !/(access.?token|refresh.?token|medcore_refresh)/i.test(key))))).toBe(true);
}
async function forbidden(page, account, path) {
  await page.goto(path);
  await expect(page.locator('main#main-content').getByRole('heading', { name: 'Access denied' })).toBeVisible();
  await expect(page.locator('main#main-content').getByText('This workspace is not available to your assigned role.')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).locator(`a[href="${path}"]`)).toHaveCount(0);
  await page.getByRole('link', { name: 'Return to dashboard', exact: true }).click();
  await expect(page).toHaveURL(`${frontend}/dashboard`);
  await dashboard(page, account);
}
// One authorized representative for every non-dashboard workspace. The patient
// portal already has its own live acceptance assertions in the journey below.
// Expectations are explicit, not generated from the application's route table.
const workspaceChecks = {
  PATIENT: [
    ['/notifications', 'Notifications', 'Notifications', '/notifications/me', 'No notifications found'],
  ],
  DOCTOR: [
    ['/availability', 'Doctor availability', 'Doctor Availability Calendar', account => `/doctors/${account.doctorId}/availability`, 'No weekly availability'],
    ['/medical-records', 'EMR & prescriptions', 'EMR & Prescriptions', '/patients', 'No patients found'],
  ],
  NURSE: [
    ['/wards', 'Nursing, wards & beds', 'Nursing, Wards & Beds', '/wards', 'No accessible wards.'],
  ],
  RECEPTIONIST: [
    ['/patients', 'Patient management', 'Patient Management', '/patients', 'No patients found'],
    ['/appointments', 'Appointment management', 'Appointment Management', '/appointments', 'No appointments found'],
  ],
  SUPER_ADMIN: [
    ['/hospitals', 'Hospitals & subscriptions', 'Hospitals & subscriptions', '/hospitals', '2 matching hospitals'],
  ],
  HOSPITAL_ADMIN: [
    ['/hospital-admin', 'Hospital administration', 'Hospital Administration', account => `/hospitals/${account.hospitalId}`, 'Hospital name'],
  ],
  LAB_TECHNICIAN: [
    ['/laboratory', 'Laboratory Management', 'Laboratory', '/lab-orders', 'No results found'],
  ],
  PHARMACIST: [
    ['/pharmacy', 'Pharmacy Management', 'Pharmacy', '/prescriptions', 'No prescriptions awaiting verification or dispensing.'],
  ],
  ACCOUNTANT: [
    ['/billing', 'Billing, Payments & Insurance', 'Billing, Payments & Insurance', '/invoices', 'No matching invoices'],
    ['/analytics', 'Analytics & Reports', 'Analytics & Reports', '/analytics/revenue', 'No recorded activity'],
  ],
};

async function responsiveInbox(page, account) {
  const main = page.locator('main#main-content');
  const heading = main.getByRole('heading', { name: 'Notifications', exact: true });
  const original = page.viewportSize();
  try {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 820, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await expect(heading).toBeVisible();
      await expect(main.getByText('No notifications found', { exact: true })).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), { message: `Document fits ${viewport.width}px viewport` }).toBe(true);
      if (viewport.width < 1024) {
        const open = page.getByRole('button', { name: 'Open navigation', exact: true });
        await open.click();
        const drawer = page.getByRole('dialog', { name: 'Main navigation', exact: true });
        await expect(drawer).toBeVisible();
        const links = drawer.getByRole('navigation', { name: 'Main navigation' }).getByRole('link');
        await expect(links).toHaveCount(roleViews[account.role].paths.length);
        expect(await links.evaluateAll(elements => elements.map(link => link.getAttribute('href')))).toEqual(roleViews[account.role].paths);
        await page.keyboard.press('Escape');
        await expect(drawer).toHaveCount(0);
        await expect(open).toBeFocused();
        await expect(heading).toBeVisible();
      }
    }
  } finally {
    if (original) await page.setViewportSize(original);
  }
}

// All reads below use the real API and the existing isolated fixture. Do not
// permit domain writes just to test form interactions or empty-state controls.
async function checkedPage(pending, account, expectedQuery = {}) {
  const response = await pending;
  expect(response.status()).toBe(200);
  const query = new URL(response.url()).searchParams;
  for (const [key, value] of Object.entries(expectedQuery)) expect(query.get(key)).toBe(value);
  const body = await response.json();
  expect(body.success).toBe(true);
  expect(Array.isArray(body.data)).toBe(true);
  expect(body.meta.page).toBe(1);
  expect(body.meta.total).toBe(body.data.length); // This fixture fits on one page.
  expect(body.data.every(row => row.hospitalId === account.hospitalId)).toBe(true);
  return body.data;
}

async function selectSection(section, label) {
  const button = section.getByRole('button', { name: label, exact: true });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(section.locator('button[aria-pressed="true"]')).toHaveCount(1);
}

async function checkEmptyTab(page, account, section, { label, endpoint, heading, query = {}, marker = 'No results found', tablePager = true }) {
  const main = page.locator('main#main-content');
  const pending = apiResponse(page, endpoint);
  await selectSection(section, label);
  expect(await checkedPage(pending, account, query)).toEqual([]);
  await expect(main.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  await expect(main.getByText(marker, { exact: true })).toBeVisible();
  await expect(main.getByRole('alert')).toHaveCount(0);
  if (tablePager) {
    const pagination = main.getByRole('navigation', { name: 'Table pagination', exact: true });
    await expect(pagination.getByRole('button', { name: 'Previous page', exact: true })).toBeDisabled();
    await expect(pagination.getByRole('button', { name: 'Next page', exact: true })).toBeDisabled();
  }
  console.log(`PASS ${account.role} ${label}: live filtered read and empty state`);
}

async function administrationSections(page, account) {
  const main = page.locator('main#main-content');
  const sections = main.getByRole('navigation', { name: 'Administration sections', exact: true });
  const staffPending = apiResponse(page, '/staff');
  await selectSection(sections, 'Staff & Doctors');
  const views = main.getByRole('navigation', { name: 'Staff and doctor views', exact: true });
  await expect(views.getByRole('button', { name: 'Staff directory', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const staff = await checkedPage(staffPending, account, { hospitalId: account.hospitalId });
  const expectedStaff = fixture.accounts.filter(a => a.hospitalId === account.hospitalId && ['DOCTOR', 'NURSE', 'RECEPTIONIST', 'LAB_TECHNICIAN', 'PHARMACIST', 'ACCOUNTANT'].includes(a.role));
  expect(expectedStaff.length).toBeGreaterThan(0);
  expect(staff.map(row => row.id).sort()).toEqual(expectedStaff.map(a => a.id).sort());
  const table = main.getByRole('region', { name: 'Staff directory', exact: true });
  await expect(table).toBeVisible();
  for (const a of expectedStaff) await expect(table.getByText(a.name, { exact: true })).toBeVisible();
  for (const a of fixture.accounts.filter(a => a.hospitalId && a.hospitalId !== account.hospitalId)) {
    await expect(main.getByText(a.name, { exact: true })).toHaveCount(0);
  }
  const staffFilter = main.getByLabel('Staff role filter', { exact: true });
  await staffFilter.selectOption('DOCTOR');
  const filteredPending = apiResponse(page, '/staff');
  await main.getByRole('button', { name: 'Apply filters', exact: true }).click();
  expect(await checkedPage(filteredPending, account, { role: 'DOCTOR', hospitalId: account.hospitalId })).toEqual([]);
  await expect(main.locator('.adm-table').getByText('No results found', { exact: true })).toBeVisible();
  await checkEmptyTab(page, account, views, { label: 'Doctor profiles', endpoint: '/doctors', heading: 'Doctor profiles', query: { hospitalId: account.hospitalId } });
  const billingPending = apiResponse(page, '/doctors');
  await selectSection(sections, 'Billing Configuration');
  expect(await checkedPage(billingPending, account, { hospitalId: account.hospitalId })).toEqual([]);
  await expect(main.getByRole('heading', { name: 'Doctor consultation fees', exact: true })).toBeVisible();
  await expect(main.getByText('No results found', { exact: true })).toBeVisible();
  const billingViews = main.getByRole('navigation', { name: 'Billing configuration views', exact: true });
  const departments = apiResponse(page, `/hospitals/${account.hospitalId}/departments`);
  await selectSection(billingViews, 'Department fees');
  expect(await checkedPage(departments, account)).toEqual([]);
  await expect(main.getByRole('heading', { name: 'Department consultation fees', exact: true })).toBeVisible();
  await expect(main.locator('.adm-table').getByText('No results found', { exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Add department', exact: true })).toHaveCount(0);
  await checkEmptyTab(page, account, sections, { label: 'Activity', endpoint: '/audit-logs', heading: 'Administrative activity', marker: 'No activity found', query: { hospitalId: account.hospitalId }, tablePager: false });
  await selectSection(sections, 'Hospital Profile');
  await expect(main.locator('dd').filter({ hasText: account.hospitalName })).toBeVisible();
  await expect(main.getByRole('alert')).toHaveCount(0);
  console.log('PASS HOSPITAL_ADMIN staff isolation, role filtering, fee views and activity');
}

async function laboratorySections(page, account) {
  const main = page.locator('main#main-content');
  const sections = main.locator('[aria-label="Laboratory sections"]');
  const views = [
    { label: 'Test catalogue', endpoint: '/lab-tests', heading: 'Tests & reference ranges', query: { status: 'ALL' } },
    { label: 'Sample collection', endpoint: '/lab-orders', heading: 'Sample collection', query: { status: 'ORDERED' } },
    { label: 'Results & reports', endpoint: '/lab-orders', heading: 'Results & reports', query: { status: 'PROCESSING' } },
    { label: 'Approval queue', endpoint: '/lab-orders', heading: 'Approval queue', query: { status: 'PENDING_APPROVAL' } },
    { label: 'Report history', endpoint: '/lab-orders', heading: 'Report history', query: { status: 'APPROVED' } },
  ];
  await expect(sections.getByRole('button')).toHaveCount(6);
  for (const view of views) await checkEmptyTab(page, account, sections, view);
  const rejectedPending = apiResponse(page, '/lab-orders');
  await main.getByLabel('Order status', { exact: true }).selectOption('REJECTED');
  expect(await checkedPage(rejectedPending, account, { status: 'REJECTED' })).toEqual([]);
  await expect(main.getByText('No results found', { exact: true })).toBeVisible();
  console.log('PASS LAB_TECHNICIAN report history filter');
}

async function pharmacySections(page, account) {
  const main = page.locator('main#main-content');
  const sections = main.locator('[aria-label="Pharmacy sections"]');
  await expect(sections.getByRole('button')).toHaveCount(7);
  await checkEmptyTab(page, account, sections, { label: 'Medicine catalogue', endpoint: '/medicines', heading: 'Catalogue & reorder levels' });
  const add = main.getByRole('button', { name: 'Add medicine', exact: true });
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'Add medicine', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('input[name="confirm"]')).not.toBeChecked();
  await dialog.locator('input[name="name"]').fill('Fictional unsaved medicine');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await add.click();
  await expect(dialog.locator('input[name="name"]')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(main.getByText('No results found', { exact: true })).toBeVisible();
  const views = [
    { label: 'Inventory', endpoint: '/medicine-batches', heading: 'Medicine inventory' },
    { label: 'Stock movements', endpoint: '/stock-movements', heading: 'Stock movement history' },
    { label: 'Expiry alerts', endpoint: '/medicine-batches', heading: 'Expiry & quarantine', query: { status: 'EXPIRING' } },
    { label: 'Low stock', endpoint: '/medicines', heading: 'Reorder alerts', query: { lowStock: 'true' } },
    { label: 'Fulfillment history', endpoint: '/prescriptions', heading: 'Fulfillment history', query: { pharmacyView: 'history' }, marker: 'No fulfilled prescriptions.', tablePager: false },
  ];
  for (const view of views) await checkEmptyTab(page, account, sections, view);
  console.log('PASS PHARMACIST catalogue form cancellation and draft reset');
}

async function billingSections(page, account) {
  const main = page.locator('main#main-content');
  // Billing tabs do not have a named navigation wrapper. Identify their exact
  // common parent using the pressed Invoices button, not the page action buttons.
  const sections = main.getByRole('button', { name: 'Invoices', exact: true }).locator('..');
  await expect(sections.locator('button[aria-pressed]')).toHaveCount(4);
  const views = [
    { label: 'Payments', endpoint: '/invoices', heading: 'Payments by invoice', query: { status: 'ISSUED' }, marker: 'No matching invoices', tablePager: false },
    { label: 'Insurance Claims', endpoint: '/insurance-claims', heading: 'Insurance Claims', tablePager: false },
    { label: 'Reconciliation', endpoint: '/payments/reconciliation', heading: 'Payment Reconciliation', query: { status: 'SUCCEEDED' }, tablePager: false },
  ];
  for (const view of views) {
    await checkEmptyTab(page, account, sections, view);
    await expect(main.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
    await expect(main.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  }
  const failedPending = apiResponse(page, '/payments/reconciliation');
  await main.getByLabel('Payment status', { exact: true }).selectOption('FAILED');
  expect(await checkedPage(failedPending, account, { status: 'FAILED' })).toEqual([]);
  await expect(main.getByLabel('Reconciliation status', { exact: true })).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Review', exact: true })).toHaveCount(0);
  await expect(main.getByText('No results found', { exact: true })).toBeVisible();
  console.log('PASS ACCOUNTANT failed-attempt filter excludes reconciliation actions');
}

// Care workspace acceptance stays read-only. Drafts are never committed;
// the boundary fixture still rejects every unexpected domain mutation.
async function readSchedule(pending, account) {
  const response = await pending;
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.success).toBe(true);
  expect(body.data.hospitalId).toBe(account.hospitalId);
  expect(body.data.doctorId).toBe(account.doctorId);
  expect(body.data.doctorName).toBe(account.name);
  expect(body.data.windows).toEqual([]);
  expect(body.data.exceptions).toEqual([]);
  expect(body.data.departments).toHaveLength(1);
  expect(body.data.departments[0].name).toBe('Fictional Department');
  expect(body.data.departments[0].active).toBe(true);
  return body.data;
}

async function availabilityInteractions(page, account) {
  const main = page.locator('main#main-content');
  const views = main.locator('[aria-label="Availability views"]');
  const endpoint = `/doctors/${account.doctorId}/availability`;
  const savedRead = apiResponse(page, endpoint);
  await main.getByRole('button', { name: 'Reload schedule', exact: true }).click();
  const saved = await readSchedule(savedRead, account);
  const add = main.getByRole('button', { name: 'Add availability', exact: true });
  const save = main.getByRole('button', { name: 'Save schedule', exact: true });
  const discard = main.getByRole('button', { name: 'Discard changes', exact: true });
  await expect(views.getByRole('button', { name: 'Weekly schedule', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByText('No weekly availability', { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(discard).toBeDisabled();
  await add.click();
  await expect(main.locator('#department-0')).toHaveValue(saved.departments[0].id);
  await expect(main.locator('#start-0')).toHaveValue('09:00');
  await main.locator('#end-0').fill('08:00');
  await expect(save).toBeEnabled();
  await save.click(); // Reversed time interval must be rejected before any write.
  await expect(main.getByRole('alert')).toContainText('Check time ranges');
  await discard.click();
  await expect(main.getByRole('alert')).toHaveCount(0);
  await expect(main.getByText('No weekly availability', { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  await add.click(); // A valid but unsaved weekly draft must not produce live slots.
  await expect(main.getByText('Unsaved changes', { exact: true })).toBeVisible();
  const slotsRead = apiResponse(page, `/doctors/${account.doctorId}/slots`);
  await selectSection(views, 'Calendar');
  const slotsResponse = await slotsRead;
  expect(slotsResponse.status()).toBe(200);
  const slots = await slotsResponse.json();
  expect(slots.success).toBe(true);
  expect(slots.data.hospitalId).toBe(account.hospitalId);
  expect(slots.data.doctorId).toBe(account.doctorId);
  expect(slots.data.departmentId).toBe(saved.departments[0].id);
  expect(slots.data.slots).toEqual([]);
  expect(slots.data.occupied).toEqual([]);
  await expect(main.getByText('Calendar reflects the saved schedule, not unsaved changes.', { exact: true })).toBeVisible();
  await expect(main.getByText('No available slots', { exact: true })).toHaveCount(7);
  await selectSection(views, 'Weekly schedule');
  await expect(main.locator('#start-0')).toHaveValue('09:00');
  await discard.click();
  await expect(main.getByText('No weekly availability', { exact: true })).toBeVisible();
  await selectSection(views, 'Date exceptions');
  await expect(main.getByText('No date exceptions', { exact: true })).toBeVisible();
  await main.getByRole('button', { name: 'Add date exception', exact: true }).click();
  await main.locator('#period-0').selectOption('partial');
  await expect(main.locator('#ex-start-0')).toHaveValue('09:00');
  await expect(main.locator('#ex-end-0')).toHaveValue('12:00');
  await discard.click();
  await expect(main.getByText('No date exceptions', { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  const unchangedRead = apiResponse(page, endpoint);
  await main.getByRole('button', { name: 'Reload schedule', exact: true }).click();
  const unchanged = await readSchedule(unchangedRead, account);
  expect(unchanged.revision).toBe(saved.revision);
  await expect(main.getByRole('alert')).toHaveCount(0);
  console.log('PASS DOCTOR schedule validation, saved-only calendar, exceptions and unchanged revision');
}

async function encounterHistoryInteractions(page, account) {
  const main = page.locator('main#main-content');
  const patient = fixture.accounts.find(a => a.role === 'PATIENT');
  expect(patient.hospitalId).not.toBe(account.hospitalId);
  const searchRead = apiResponse(page, '/patients');
  await main.locator('#emr-patient-search').fill(patient.name);
  await main.getByRole('button', { name: 'Search', exact: true }).click();
  expect(await checkedPage(searchRead, account, { search: patient.name })).toEqual([]);
  await expect(main.getByText('No patients found', { exact: true })).toBeVisible();
  const completedRead = apiResponse(page, '/appointments');
  await main.getByRole('button', { name: 'My completed encounters', exact: true }).click();
  expect(await checkedPage(completedRead, account, { status: 'COMPLETED', search: patient.name })).toEqual([]);
  await expect(main.getByText('Patient choices are grouped from your completed appointments on the current page.', { exact: true })).toBeVisible();
  await expect(main.getByText('No patients found', { exact: true })).toBeVisible();
  const assignedRead = apiResponse(page, '/patients');
  await main.getByRole('button', { name: 'Assigned patients', exact: true }).click();
  expect(await checkedPage(assignedRead, account, { search: patient.name })).toEqual([]);
  await expect(main.getByText('No patients found', { exact: true })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Encounter timeline', exact: true })).toHaveCount(0);
  await expect(main.getByRole('alert')).toHaveCount(0);
  console.log('PASS DOCTOR assigned patients and completed-encounter search exclude foreign patient');
}

async function wardInteractions(page, account) {
  const main = page.locator('main#main-content');
  const search = main.getByLabel('Search wards', { exact: true });
  const pending = apiResponse(page, '/wards');
  await search.fill('Fictional unassigned ward');
  await main.getByRole('button', { name: 'Search', exact: true }).click();
  expect(await checkedPage(pending, account, { search: 'Fictional unassigned ward' })).toEqual([]);
  await expect(main.getByText('No accessible wards.', { exact: true })).toBeVisible();
  const refreshed = apiResponse(page, '/wards');
  await main.getByRole('button', { name: 'Refresh', exact: true }).click();
  expect(await checkedPage(refreshed, account, { search: '' })).toEqual([]);
  await expect(search).toHaveValue('');
  await expect(main.getByText('No accessible wards.', { exact: true })).toBeVisible();
  await expect(main.getByRole('heading', { name: /^Rooms/ })).toHaveCount(0);
  await expect(main.getByRole('heading', { name: /^Beds/ })).toHaveCount(0);
  await expect(main.getByRole('alert')).toHaveCount(0);
  console.log('PASS NURSE ward search and refresh retain assigned-ward scope');
}

async function patientDirectoryInteractions(page, account) {
  const main = page.locator('main#main-content');
  const patient = fixture.accounts.find(a => a.role === 'PATIENT');
  expect(patient.hospitalId).not.toBe(account.hospitalId);
  const pending = apiResponse(page, '/patients');
  await main.getByRole('searchbox', { name: 'Search patients by name or UHID', exact: true }).fill(patient.name);
  await main.getByRole('button', { name: 'Search', exact: true }).click();
  expect(await checkedPage(pending, account, { search: patient.name })).toEqual([]);
  await expect(main.getByText('No patients found', { exact: true })).toBeVisible();
  const filtered = apiResponse(page, '/patients');
  await main.getByLabel('Filter gender', { exact: true }).selectOption('unknown');
  expect(await checkedPage(filtered, account, { search: patient.name, sex: 'unknown' })).toEqual([]);
  await expect(main.getByText('No patients found', { exact: true })).toBeVisible();
  const register = main.getByRole('button', { name: 'Register Patient', exact: true });
  await register.click();
  const dialog = page.getByRole('dialog', { name: 'Register Patient', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.locator('#patient-name').fill('Fictional Unsaved Patient');
  await dialog.locator('#patient-dob').fill('2000-01-01');
  await dialog.locator('#patient-sex').selectOption('unknown');
  await dialog.locator('#patient-emergency-name').fill('Fictional Contact');
  await dialog.getByRole('button', { name: 'Register Patient', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Complete all emergency contact fields or leave them blank.');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await register.click();
  await expect(dialog.locator('#patient-name')).toHaveValue('');
  await expect(dialog.locator('#patient-emergency-name')).toHaveValue('');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(main.getByText('No patients found', { exact: true })).toBeVisible();
  console.log('PASS RECEPTIONIST patient directory isolation, demographic filter and unsaved registration validation');
}

function shiftedDate(day, amount) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

async function appointmentInteractions(page, account) {
  const main = page.locator('main#main-content');
  const views = main.locator('[aria-label="Appointment views"]');
  const status = main.locator('#appointment-status');
  const day = await main.locator('#appointment-day').inputValue();
  const statusRead = apiResponse(page, '/appointments');
  await status.selectOption('COMPLETED');
  expect(await checkedPage(statusRead, account, { status: 'COMPLETED', from: day, to: day })).toEqual([]);
  await expect(main.getByText('No appointments found', { exact: true })).toBeVisible();
  const calendarRead = apiResponse(page, '/appointments');
  await views.getByRole('button', { name: 'Calendar', exact: true }).click();
  expect(await checkedPage(calendarRead, account, { status: 'COMPLETED', from: day, to: shiftedDate(day, 6) })).toEqual([]);
  await expect(main.locator('#appointment-week')).toHaveValue(day);
  await expect(main.getByText('No entries on this page', { exact: true })).toHaveCount(7);
  const nextRead = apiResponse(page, '/appointments');
  await main.getByRole('button', { name: 'Next week', exact: true }).click();
  const next = shiftedDate(day, 7);
  expect(await checkedPage(nextRead, account, { status: 'COMPLETED', from: next, to: shiftedDate(next, 6) })).toEqual([]);
  await expect(main.locator('#appointment-week')).toHaveValue(next);
  await expect(main.getByText('No entries on this page', { exact: true })).toHaveCount(7);
  const listRead = apiResponse(page, '/appointments');
  await views.getByRole('button', { name: 'List', exact: true }).click();
  expect(await checkedPage(listRead, account, { status: 'COMPLETED', from: day, to: day })).toEqual([]);
  await expect(main.getByText('No appointments found', { exact: true })).toBeVisible();
  const cleared = apiResponse(page, '/appointments');
  await main.getByRole('button', { name: 'Clear filters', exact: true }).click();
  const clearResponse = await cleared;
  expect(clearResponse.status()).toBe(200);
  const params = new URL(clearResponse.url()).searchParams;
  for (const key of ['status', 'from', 'to', 'search', 'doctorId', 'departmentId']) expect(params.has(key)).toBe(false);
  const clearBody = await clearResponse.json();
  expect(clearBody.success).toBe(true);
  expect(clearBody.data).toEqual([]);
  await expect(status).toHaveValue('');
  await expect(main.getByText('No appointments found', { exact: true })).toBeVisible();
  for (const [label, heading] of [['Book appointment', 'Book appointment'], ['Emergency booking', 'Emergency booking']]) {
    const pickerRead = apiResponse(page, '/patients');
    await main.getByRole('button', { name: label, exact: true }).click();
    expect(await checkedPage(pickerRead, account)).toEqual([]);
    await expect(main.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expect(main.getByRole('heading', { name: 'Choose patient', exact: true })).toBeVisible();
    await expect(main.getByText('No patients found', { exact: true })).toBeVisible();
    await main.getByRole('button', { name: 'Return to list', exact: true }).click();
    await expect(main.getByText('No appointments found', { exact: true })).toBeVisible();
  }
  await expect(main.getByRole('alert')).toHaveCount(0);
  console.log('PASS RECEPTIONIST appointment filters, seven-day calendar and both booking-entry cancellations');
}

async function visitAuthorizedWorkspaces(page, account) {
  const main = page.locator('main#main-content');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  for (const [path, title, heading, endpoint, marker] of workspaceChecks[account.role]) {
    expect(roleViews[account.role].paths).toContain(path);
    const read = apiResponse(page, typeof endpoint === 'function' ? endpoint(account) : endpoint);
    const link = nav.locator(`a[href="${path}"]`);
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(`${frontend}${path}`);
    await expect(page).toHaveTitle(`${title} | MedCore HMS`);
    await expect(main.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    expect((await read).status()).toBe(200);
    if (path === '/hospital-admin') {
      // The live administration workspace opens on Departments, not Profile.
      const sections = main.getByRole('navigation', { name: 'Administration sections', exact: true });
      const departments = sections.getByRole('button', { name: 'Departments', exact: true });
      const profile = sections.getByRole('button', { name: 'Hospital Profile', exact: true });
      await expect(departments).toHaveAttribute('aria-pressed', 'true');
      await expect(main.getByRole('heading', { name: 'Department directory', exact: true })).toBeVisible();
      await profile.click();
      await expect(profile).toHaveAttribute('aria-pressed', 'true');
      await expect(departments).toHaveAttribute('aria-pressed', 'false');
      await expect(main.getByRole('heading', { name: 'Hospital profile', exact: true })).toBeVisible();
    }
    await expect(main.getByText(marker, { exact: true })).toBeVisible();
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(main.getByRole('heading', { name: 'Access denied', exact: true })).toHaveCount(0);
    await expect(main.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('.dash-preview-toolbar, #dashboard-role')).toHaveCount(0);
    if (path === '/hospital-admin') {
      await expect(main.locator('dd').filter({ hasText: account.hospitalName })).toBeVisible();
      await expect(main.getByRole('button', { name: 'Edit hospital profile', exact: true })).toBeEnabled();
    }
    if (path === '/hospitals') {
      for (const hospital of fixture.hospitals) await expect(main.getByRole('region', { name: 'Hospitals', exact: true }).getByText(hospital.name, { exact: true })).toBeVisible();
    } else if (account.hospitalId) {
      for (const hospital of fixture.hospitals.filter(h => h.id !== account.hospitalId)) await expect(main.getByText(hospital.name, { exact: false })).toHaveCount(0);
    }
    if (path === '/availability') await availabilityInteractions(page, account);
    if (path === '/medical-records') await encounterHistoryInteractions(page, account);
    if (path === '/wards') await wardInteractions(page, account);
    if (path === '/patients') await patientDirectoryInteractions(page, account);
    if (path === '/appointments') await appointmentInteractions(page, account);
    if (path === '/hospital-admin') await administrationSections(page, account);
    if (path === '/laboratory') await laboratorySections(page, account);
    if (path === '/pharmacy') await pharmacySections(page, account);
    if (path === '/billing' && account.role === 'ACCOUNTANT') await billingSections(page, account);
    if (path === '/analytics') await expect(main.getByRole('button', { name: 'Export report', exact: true })).toBeEnabled();
    if (path === '/notifications') await responsiveInbox(page, account);
    console.log(`PASS authorized ${account.role} ${path}: title, live data and navigation`);
  }
  await nav.locator('a[href="/dashboard"]').click();
  await expect(page).toHaveURL(`${frontend}/dashboard`);
  await dashboard(page, account);
}

// Exercise the shared portal components with real scoped HTTP reads. The
// fixture has no visits, invoices, reports or messages; empty states are real.
async function visitPortalSections(page, account) {
  const main = page.locator('main#main-content');
  const nav = main.getByRole('navigation', { name: 'Patient portal sections' });
  const sections = [
    ['appointments', 'Appointments', '/appointments', 'No appointments found'],
    ['records', 'Medical records', `/medical-records/${account.patientId}`, 'No accessible records'],
    ['prescriptions', 'Prescriptions', '/prescriptions', 'No accessible prescriptions.'],
    ['reports', 'Lab reports', '/lab-orders', 'No results found'],
    ['billing', 'Invoices & payments', '/invoices', 'No issued invoices'],
    ['insurance', 'Insurance', '/insurance-claims/me', 'No matching insurance claims'],
    ['profile', 'My profile', `/patients/${account.patientId}`, account.name],
    ['notifications', 'Notifications', null, 'No notifications found'],
  ];
  expect(await nav.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual([
    '/portal', ...sections.map(([tab]) => `/portal?tab=${tab}`),
  ]);
  for (const [tab, label, endpoint, marker] of sections) {
    const read = endpoint ? apiResponse(page, endpoint) : null;
    const link = nav.getByRole('link', { name: label, exact: true });
    await link.click();
    await expect(page).toHaveURL(`${frontend}/portal?tab=${tab}`);
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    const response = read ? await read : null;
    if (response) {
      expect(response.status()).toBe(200);
      if (tab === 'reports') {
        expect(new URL(response.url()).searchParams.get('status')).toBe('APPROVED');
      }
    }
    await expect(main.getByText(marker, { exact: true })).toBeVisible();
    await expect(main.getByRole('alert')).toHaveCount(0);
    if (tab === 'prescriptions') {
      // Browser history must select the actual prior view, not retain the
      // prescription panel or swap the patient's identity.
      await page.goBack();
      await expect(page).toHaveURL(`${frontend}/portal?tab=records`);
      await expect(main.getByText('No accessible records', { exact: true })).toBeVisible();
      await expect(main.getByText(marker, { exact: true })).toHaveCount(0);
      await page.goForward();
      await expect(page).toHaveURL(`${frontend}/portal?tab=prescriptions`);
      await expect(main.getByText(marker, { exact: true })).toBeVisible();
    }
    if (tab === 'insurance') {
      const pagination = main.getByRole('navigation', { name: 'Table pagination', exact: true });
      await expect(pagination.getByRole('button', { name: 'Previous page' })).toBeDisabled();
      await expect(pagination.getByRole('button', { name: 'Next page' })).toBeDisabled();
      const filtered = apiResponse(page, '/insurance-claims/me');
      // The implicit label wraps the select and its option text. Match the
      // label prefix, then scope to its single native select control.
      const claimStatus = main.locator('label').filter({ hasText: /^Claim status/ }).locator('select');
      await expect(claimStatus).toHaveCount(1);
      await claimStatus.selectOption('APPROVED');
      await expect(claimStatus).toHaveValue('APPROVED');
      const filteredResponse = await filtered;
      expect(filteredResponse.status()).toBe(200);
      expect(new URL(filteredResponse.url()).searchParams.get('status')).toBe('APPROVED');
      await expect(main.getByText(marker, { exact: true })).toBeVisible();
    }
    if (tab === 'profile') {
      // Verify exact own profile, immutable identity fields and a real invalid
      // submission. The boundary fixture rejects any unexpected domain write.
      await expect(main.locator('dd').filter({ hasText: account.name })).toBeVisible();
      await expect(main.locator('dd').filter({ hasText: `DEMO-${account.patientId}` })).toBeVisible();
      const edit = main.getByRole('button', { name: 'Edit contact details', exact: true });
      await edit.click();
      await expect(main.locator('#patient-name')).toHaveValue(account.name);
      await expect(main.locator('#patient-name')).toHaveAttribute('readonly', '');
      await expect(main.locator('#patient-dob')).toHaveAttribute('readonly', '');
      await expect(main.locator('#patient-sex')).toBeDisabled();
      await main.locator('#patient-line1').fill('Fictional unsaved address');
      await main.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(main.getByRole('alert')).toHaveText('Complete all address fields except address line 2, or leave the whole address blank.');
      await main.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(edit).toBeVisible();
      await expect(main.getByRole('alert')).toHaveCount(0);
      await edit.click();
      await expect(main.locator('#patient-line1')).toHaveValue('');
      await main.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(edit).toBeVisible();
    }
    if (tab === 'notifications') {
      const filters = main.getByRole('navigation', { name: 'Notification filters' });
      const unread = filters.getByRole('button', { name: /^Unread/ });
      await unread.click();
      await expect(unread).toHaveAttribute('aria-pressed', 'true');
      await expect(main.getByText('No matching unread notifications', { exact: true })).toBeVisible();
      await main.getByRole('button', { name: 'Reset', exact: true }).click();
      await expect(main.getByText(marker, { exact: true })).toBeVisible();
    }
    console.log(`PASS patient portal ${tab}: scoped read and authorized view`);
  }
  await nav.getByRole('link', { name: 'My health', exact: true }).click();
  await expect(page).toHaveURL(`${frontend}/portal`);
  await expect(main.getByText('No released medical records', { exact: true })).toBeVisible();
}

async function patientGlobalSearch(page, account) {
  const trigger = page.getByRole('button', { name: 'Global search', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Global search', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Enter at least 2 characters to search.', { exact: true })).toBeVisible();
  const categories = dialog.getByRole('group', { name: 'Search category', exact: true });
  expect(await categories.getByRole('button').allTextContents()).toEqual(['Patients', 'Doctors']);
  const input = dialog.getByRole('searchbox', { name: 'Search records' });
  const ownRead = apiResponse(page, '/search');
  await input.fill(account.name);
  const own = await ownRead;
  expect(own.status()).toBe(200);
  const ownData = (await own.json()).data;
  expect(ownData.type).toBe('PATIENT');
  expect(ownData.hospitalId).toBe(account.hospitalId);
  expect(ownData.total).toBe(1);
  expect(ownData.rows.map(row => row.id)).toEqual([account.patientId]);
  await expect(dialog.getByText(account.name, { exact: true })).toBeVisible();
  const pager = dialog.getByRole('navigation', { name: 'Search pagination' });
  await expect(pager.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
  await expect(pager.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('link', { name: 'Open related workspace' })).toHaveAttribute('href', '/portal');
  await input.fill('');
  await categories.getByRole('button', { name: 'Doctors', exact: true }).click();
  const foreignDoctor = fixture.accounts.find(a => a.role === 'DOCTOR');
  expect(foreignDoctor.hospitalId).not.toBe(account.hospitalId);
  // Simulate one network failure for this exact local read. No mocked response,
  // no auth interruption, no request to any other origin or write endpoint.
  const match = url => url.origin === api && url.pathname === '/search' &&
    url.searchParams.get('type') === 'DOCTOR' && url.searchParams.get('search') === foreignDoctor.name;
  let aborted = 0;
  const failRead = async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    aborted++;
    await route.abort('failed');
  };
  await page.route(match, failRead);
  try {
    await input.fill(foreignDoctor.name);
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(dialog.getByText(account.name, { exact: true })).toHaveCount(0);
    expect(aborted).toBe(1);
  } finally {
    await page.unroute(match, failRead);
  }
  const retry = apiResponse(page, '/search');
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click();
  const recovered = await retry;
  expect(recovered.status()).toBe(200);
  const recoveredData = (await recovered.json()).data;
  expect(recoveredData.type).toBe('DOCTOR');
  expect(recoveredData.hospitalId).toBe(account.hospitalId);
  expect(recoveredData.total).toBe(0);
  expect(recoveredData.rows).toEqual([]);
  await expect(dialog.getByText('No matching doctors found.', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByText(foreignDoctor.name, { exact: true })).toHaveCount(0);
  await page.keyboard.press('Tab');
  expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(dialog.getByRole('searchbox', { name: 'Search records' })).toHaveValue('');
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  console.log('PASS patient global search: own identity, scoped foreign-doctor exclusion, retry and keyboard dismissal');
}

async function logout(page, context, receipts) {
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect.poll(() => receipts.filter(r => r.path === '/auth/logout')).toEqual([{
    path: '/auth/logout', status: 200, success: true, accepted: true,
  }]);
  await expect(page).toHaveURL(`${frontend}/login`);
  await expect(page.locator('#login-email')).toBeVisible();
  expect((await context.cookies()).some(c => c.name === 'medcore_refresh')).toBe(false);
  await page.goto('/dashboard');
  await expect(page).toHaveURL(`${frontend}/login`);
  await expect(page.locator('#login-password')).toBeVisible();
  await expect(page.locator('nav[aria-label="Main navigation"], #main-content')).toHaveCount(0);
}

// The same real session is shared by two tabs (not two logins). A second
// tab must rotate the cookie, then lose its authorized view when the first
// tab revokes the session. No token or cookie values are written to logs.
async function patientCrossTabLogout(page, context, account, receipts) {
  const secondary = await context.newPage();
  try {
    await secondary.bringToFront();
    const before = await refreshCookie(context);
    const refresh = apiResponse(secondary, '/auth/refresh', 'POST');
    const dashboardRead = apiResponse(secondary, '/dashboard');
    await secondary.goto('/dashboard');
    expect((await refresh).status()).toBe(200);
    await assertDashboardResponse(dashboardRead, account);
    await dashboard(secondary, account);
    expect(before !== await refreshCookie(context), 'Second tab rotated the same refresh credential').toBe(true);

    // Make a real separate history entry and load the own-patient profile.
    // Keep an unsaved contact draft open to detect stale private UI restoration.
    const profileRead = apiResponse(secondary, `/patients/${account.patientId}`);
    await secondary.goto('/portal?tab=profile');
    expect((await profileRead).status()).toBe(200);
    const main = secondary.locator('main#main-content');
    await expect(main.locator('dd').filter({ hasText: account.name })).toBeVisible();
    await expect(main.locator('dd').filter({ hasText: `DEMO-${account.patientId}` })).toBeVisible();
    await main.getByRole('button', { name: 'Edit contact details', exact: true }).click();
    await main.locator('#patient-line1').fill('Fictional unsaved cross-tab draft');
    await expect(main.locator('#patient-line1')).toHaveValue('Fictional unsaved cross-tab draft');
    expect(await secondary.evaluate(() => window.history.length)).toBeGreaterThanOrEqual(2);

    // The original logout helper still checks the real receipt, cookie removal,
    // guest redirect and disappearance of the authorized shell in the first tab.
    await page.bringToFront();
    await dashboard(page, account);
    const rejectedRefresh = apiResponse(secondary, '/auth/refresh', 'POST');
    await logout(page, context, receipts);
    await secondary.bringToFront();
    expect((await rejectedRefresh).status()).toBe(401);
    await expect(secondary).toHaveURL(`${frontend}/login?reason=session-expired`);
    await expect(secondary.getByText('Your session expired or is no longer valid. Please sign in again.', { exact: true })).toBeVisible();
    await expect(secondary.locator('#login-email')).toBeVisible();
    await expect(secondary.locator('#main-content, #patient-line1, nav[aria-label="Main navigation"]')).toHaveCount(0);
    await expect(secondary.getByText(account.name, { exact: true })).toHaveCount(0);

    // Browser back may use a fresh navigation or a cached document. Both
    // must end at sign-in with no private content after revocation.
    await secondary.goBack({ waitUntil: 'commit' });
    await expect(secondary).toHaveURL(/^http:\/\/127\.0\.0\.1:3000\/login(?:\?reason=session-expired)?$/);
    await expect(secondary.locator('#login-password')).toBeVisible();
    await expect(secondary.locator('#main-content, #patient-line1, nav[aria-label="Main navigation"]')).toHaveCount(0);
    await secondary.goto('/portal?tab=profile');
    await expect(secondary).toHaveURL(`${frontend}/login`);
    await expect(secondary.locator('#login-password')).toBeVisible();
    await expect(secondary.locator('#main-content, #patient-line1, nav[aria-label="Main navigation"]')).toHaveCount(0);
    expect((await context.cookies()).some(c => c.name === 'medcore_refresh')).toBe(false);
    console.log('PASS PATIENT cross-tab refresh, real logout revocation, denied refresh and browser history protection');
  } finally {
    await secondary.close();
  }
}

// Separate populated fixture: one patient booking, then the owning doctor's real list.
// The care/operations groups retain their original read-only assertions.
function bookingRead(page, path, query = {}) {
  const pending = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === api && url.pathname === path && response.request().method() === 'GET' &&
      Object.entries(query).every(([key, value]) => url.searchParams.get(key) === value);
  });
  void pending.catch(() => {});
  return pending;
}
async function bookingData(pending) {
  const response = await pending;
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.success).toBe(true);
  return body.data;
}
function assertBookedAppointment(appointment) {
  expect(appointment).toMatchObject({
    hospitalId: bookingPatient.hospitalId, patientId: bookingPatient.patientId, patientName: bookingPatient.name,
    doctorId: bookingDoctor.doctorId, doctorName: bookingDoctor.name, departmentId: bookingDoctor.departmentId,
    status: 'PENDING', emergency: false, version: 0,
    startsAt: new Date(`${fixture.bookingDay}T09:00:00+05:30`).toISOString(),
    endsAt: new Date(`${fixture.bookingDay}T09:30:00+05:30`).toISOString(),
  });
  expect(uuid(appointment.id)).toBe(true);
}
async function chooseBookingDay(page) {
  const main = page.locator('main#main-content');
  const departments = bookingRead(page, '/departments/bookable');
  await page.goto('/portal?tab=appointments&view=book');
  await expect(main.getByRole('heading', { name: 'Book appointment', exact: true })).toBeVisible();
  const departmentRows = await bookingData(departments);
  expect(departmentRows.map(row => row.id)).toEqual([bookingDoctor.departmentId]);
  const doctors = bookingRead(page, '/doctors', { departmentId: bookingDoctor.departmentId });
  await main.locator('#bookable-department').selectOption(bookingDoctor.departmentId);
  const doctorRows = await bookingData(doctors);
  expect(doctorRows.map(row => row.id)).toEqual([bookingDoctor.doctorId]);
  const path = `/doctors/${bookingDoctor.doctorId}/slots`;
  await main.locator('#bookable-doctor').selectOption(bookingDoctor.doctorId);
  const date = main.locator('#slot-date');
  await expect(date).toBeVisible();
  const slots = bookingRead(page, path, { from: fixture.bookingDay, to: fixture.bookingDay, departmentId: bookingDoctor.departmentId });
  await date.fill(fixture.bookingDay);
  const data = await bookingData(slots);
  expect(data).toMatchObject({ hospitalId: bookingPatient.hospitalId, doctorId: bookingDoctor.doctorId, departmentId: bookingDoctor.departmentId, from: fixture.bookingDay, to: fixture.bookingDay, timeZone: 'Asia/Kolkata', occupied: [] });
  await expect(main.getByText(`Time zone: Asia/Kolkata · ${data.slots.length} available slots`, { exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Select', exact: true })).toHaveCount(data.slots.length);
  return data.slots;
}
async function bookedDetails(page, appointment) {
  const main = page.locator('main#main-content');
  const row = main.getByRole('row').filter({ has: page.getByText(appointment.id.slice(0, 8), { exact: true }) });
  await expect(row).toHaveCount(1);
  await expect(row.getByText(bookingPatient.name, { exact: true })).toBeVisible();
  await expect(row.getByText(bookingDoctor.name, { exact: true })).toBeVisible();
  await expect(row.getByText('Pending', { exact: true })).toBeVisible();
  const pending = bookingRead(page, `/appointments/${appointment.id}`);
  await row.getByRole('button', { name: 'Details', exact: true }).click();
  const detail = await bookingData(pending);
  assertBookedAppointment(detail);
  expect(detail.id).toBe(appointment.id);
  expect(detail.history).toHaveLength(1);
  expect(detail.history[0]).toMatchObject({ action: 'APPOINTMENT_BOOKED', status: 'PENDING' });
  await expect(main.getByText(`Appointment ID: ${appointment.id}`, { exact: true })).toBeVisible();
  await expect(main.getByText('Booked · Pending', { exact: true })).toBeVisible();
  await main.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(main.getByText(`Appointment ID: ${appointment.id}`, { exact: true })).toHaveCount(0);
}
if (fixture.group === 'booking') {
  test('PATIENT: book a real appointment and verify persistence', async ({ page, context, boundary }) => {
    await login(page, bookingPatient, boundary);
    await reloadDashboard(page, context, bookingPatient);
    const slots = await chooseBookingDay(page);
    expect(slots).toHaveLength(6);
    const first = slots.find(s => s.startsAt === new Date(`${fixture.bookingDay}T09:00:00+05:30`).toISOString());
    expect(!!first).toBe(true);
    const main = page.locator('main#main-content');
    await main.getByText('09:00 – 09:30', { exact: true }).locator('..').getByRole('button', { name: 'Select', exact: true }).click();
    await expect(main.getByRole('heading', { name: 'Review selected appointment', exact: true })).toBeVisible();
    const pending = apiResponse(page, '/appointments', 'POST');
    await main.getByRole('button', { name: 'Book appointment', exact: true }).click();
    const response = await pending;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toEqual({ doctorId: bookingDoctor.doctorId, departmentId: bookingDoctor.departmentId, slotId: first.id });
    const body = await response.json();
    expect(body.success).toBe(true);
    const appointment = body.data;
    assertBookedAppointment(appointment);
    await expect(main.getByText(`Appointment booked. Reference: ${appointment.id}. Status: Pending.`, { exact: true })).toBeVisible();
    // A new navigation reloads the data from the API, not just the local success state.
    const list = bookingRead(page, '/appointments', { includeFilters: 'true' });
    await page.goto('/portal?tab=appointments');
    const rows = await bookingData(list);
    expect(rows.map(r => r.id)).toEqual([appointment.id]);
    await bookedDetails(page, appointment);
    const remaining = await chooseBookingDay(page);
    expect(remaining).toHaveLength(5);
    expect(remaining.some(slot => slot.id === first.id || slot.startsAt === first.startsAt)).toBe(false);
    await expect(main.getByText('09:00 – 09:30', { exact: true })).toHaveCount(0);
    await main.getByRole('button', { name: 'Return to list', exact: true }).click();
    await expect(main.getByText(appointment.id.slice(0, 8), { exact: true })).toBeVisible();
    console.log('PASS patient real booking, durable list/details and unavailable booked slot');
    await logout(page, context, boundary);
  });
  test('DOCTOR: read the real patient booking and its audit history', async ({ page, context, boundary }) => {
    await login(page, bookingDoctor, boundary);
    await reloadDashboard(page, context, bookingDoctor);
    await page.getByRole('navigation', { name: 'Main navigation' }).locator('a[href="/appointments"]').click();
    const main = page.locator('main#main-content');
    await expect(main.getByText('No appointments found', { exact: true })).toBeVisible();
    const pending = bookingRead(page, '/appointments', { from: fixture.bookingDay, to: fixture.bookingDay });
    await main.locator('#appointment-day').fill(fixture.bookingDay);
    const rows = await bookingData(pending);
    expect(rows).toHaveLength(1);
    assertBookedAppointment(rows[0]);
    await bookedDetails(page, rows[0]);
    console.log('PASS owning doctor sees persisted appointment and booking history');
    await logout(page, context, boundary);
  });
}

function assertEncounterAppointment(a, status, version) {
  expect(a).toMatchObject({ hospitalId: encounterPatient.hospitalId, patientId: encounterPatient.patientId, patientName: encounterPatient.name,
    doctorId: encounterDoctor.doctorId, doctorName: encounterDoctor.name, departmentId: encounterDoctor.departmentId,
    status, version, emergency: true });
  expect(uuid(a.id)).toBe(true);
  expect(Date.parse(a.endsAt) - Date.parse(a.startsAt)).toBe(30 * 60000);
  expect(a).not.toHaveProperty('reason');
  expect(a).not.toHaveProperty('emergencyReasonCiphertext');
}
const encounterStates = ['PENDING','CONFIRMED','IN_PROGRESS','COMPLETED'];
const encounterActions = ['APPOINTMENT_EMERGENCY_BOOKED','APPOINTMENT_CONFIRMED','APPOINTMENT_STARTED','APPOINTMENT_COMPLETED'];
const encounterLabels = ['Pending','Confirmed','In progress','Completed'];
async function openEncounterDetail(page, appointment, version) {
  const main = page.locator('main#main-content');
  const row = main.getByRole('row').filter({ has: page.getByText(appointment.id.slice(0, 8), { exact: true }) });
  await expect(row.getByText(encounterLabels[version], { exact: true })).toBeVisible();
  await expect(row.getByText('Emergency', { exact: true })).toBeVisible();
  await expect(row.getByText(encounterPatient.name, { exact: true })).toBeVisible();
  await expect(row.getByText(encounterDoctor.name, { exact: true })).toBeVisible();
  const read = bookingRead(page, `/appointments/${appointment.id}`);
  await row.getByRole('button', { name: 'Details', exact: true }).click();
  const detail = await bookingData(read);
  assertEncounterAppointment(detail, encounterStates[version], version);
  expect(detail.id).toBe(appointment.id);
  expect(detail.history.map(({ action, status }) => ({ action, status }))).toEqual(encounterActions.slice(0, version + 1).map((action, i) => ({ action, status: encounterStates[i] })).reverse());
  await expect(main.getByText(`Appointment ID: ${appointment.id}`, { exact: true })).toBeVisible();
  await expect(main.getByText('Emergency booked · Pending', { exact: true })).toBeVisible();
  return detail;
}
async function changeEncounterStatus(page, appointment, version, button) {
  const main = page.locator('main#main-content');
  await main.getByRole('button', { name: button, exact: true }).click();
  const pending = apiResponse(page, `/appointments/${appointment.id}/status`, 'PATCH');
  await main.getByRole('button', { name: 'Confirm change', exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({ version: version - 1, status: encounterStates[version] });
  const body = await response.json();
  expect(body.success).toBe(true);
  assertEncounterAppointment(body.data, encounterStates[version], version);
  expect(body.data.id).toBe(appointment.id);
  expect(body.data.startsAt).toBe(appointment.startsAt);
  expect(body.data.endsAt).toBe(appointment.endsAt);
  await expect(main.getByText('Appointment updated.', { exact: true })).toBeVisible();
  return body.data;
}
async function loadEncounterAppointments(page, path, version) {
  const read = bookingRead(page, '/appointments', { includeFilters: 'true' });
  await page.goto(path);
  const rows = await bookingData(read);
  expect(rows).toHaveLength(1);
  assertEncounterAppointment(rows[0], encounterStates[version], version);
  if (path === '/appointments') {
    // Include all dates even if the run crosses hospital-local midnight.
    await page.locator('main#main-content').getByRole('button', { name: 'Clear filters', exact: true }).click();
  }
  return rows[0];
}
async function openEncounterRecord(page, appointment, completed) {
  const main = page.locator('main#main-content');
  await page.goto('/medical-records');
  if (completed) {
    await expect(main.getByText('No patients found', { exact: true })).toBeVisible();
    await main.getByRole('button', { name: 'My completed encounters', exact: true }).click();
  }
  const patientChoice = main.getByRole('button').filter({ has: page.getByText(encounterPatient.name, { exact: true }) });
  await expect(patientChoice).toHaveCount(1);
  const path = `/medical-records/${encounterPatient.patientId}`;
  const list = bookingRead(page, path, { page: '1' });
  await patientChoice.click();
  const records = await bookingData(list);
  expect(records).toHaveLength(1);
  const record = records[0];
  expect(record).toMatchObject({ hospitalId: encounterPatient.hospitalId, patientId: encounterPatient.patientId,
    doctorId: encounterDoctor.doctorId, appointmentId: appointment.id, releasedAt: null,
    status: completed ? 'COMPLETED' : 'IN_PROGRESS', canAddNotes: !completed, canRelease: completed });
  expect(uuid(record.id)).toBe(true);
  await expect(main.getByText(`Encounter ${appointment.id.slice(0, 8)}`, { exact: false })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Saved clinical notes', exact: true })).toBeVisible();
  return record;
}
if (encounter) {
  test(emergencyTitle, async ({ page, context, boundary }) => {
    await login(page, encounterReceptionist, boundary);
    await reloadDashboard(page, context, encounterReceptionist);
    await page.goto('/appointments');
    const main = page.locator('main#main-content');
    await expect(main.getByText('No appointments found', { exact: true })).toBeVisible();
    const patients = bookingRead(page, '/patients');
    await main.getByRole('button', { name: 'Emergency booking', exact: true }).click();
    expect((await bookingData(patients)).map(p => p.id)).toEqual([encounterPatient.patientId]);
    const departments = bookingRead(page, '/departments/bookable');
    await main.getByText(encounterPatient.name, { exact: true }).locator('..').locator('..').getByRole('button', { name: 'Choose', exact: true }).click();
    expect((await bookingData(departments)).map(d => d.id)).toEqual([encounterDoctor.departmentId]);
    const doctors = bookingRead(page, '/doctors', { departmentId: encounterDoctor.departmentId });
    await main.locator('#bookable-department').selectOption(encounterDoctor.departmentId);
    expect((await bookingData(doctors)).map(d => d.id)).toEqual([encounterDoctor.doctorId]);
    await main.locator('#bookable-doctor').selectOption(encounterDoctor.doctorId);
    await main.getByRole('button', { name: 'Choose doctor', exact: true }).click();
    const submit = main.getByRole('button', { name: 'Book emergency appointment', exact: true });
    await expect(submit).toBeDisabled();
    await main.locator('#emergency-reason').fill(fixture.encounterReason);
    const pending = apiResponse(page, '/appointments/emergency', 'POST');
    await submit.click();
    const response = await pending;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toEqual({ patientId: encounterPatient.patientId, doctorId: encounterDoctor.doctorId, departmentId: encounterDoctor.departmentId, reason: fixture.encounterReason });
    const body = await response.json();
    expect(body.success).toBe(true);
    const appointment = body.data;
    assertEncounterAppointment(appointment, 'PENDING', 0);
    boundary.bindAppointment(appointment.id);
    await expect(main.getByText(`Emergency appointment booked. Reference: ${appointment.id}. Status: Pending.`, { exact: true })).toBeVisible();
    await openEncounterDetail(page, appointment, 0);
    const confirmed = await changeEncounterStatus(page, appointment, 1, 'Confirm appointment');
    await openEncounterDetail(page, confirmed, 1);
    await expect(main.getByText('Confirmed · Confirmed', { exact: true })).toBeVisible();
    console.log('PASS receptionist real emergency booking and confirmation');
    await logout(page, context, boundary);
  });
  test(encounterTitle, async ({ page, context, boundary }) => {
    await login(page, encounterDoctor, boundary);
    await reloadDashboard(page, context, encounterDoctor);
    const appointment = await loadEncounterAppointments(page, '/appointments', 1);
    await openEncounterDetail(page, appointment, 1);
    boundary.bindAppointment(appointment.id);
    const started = await changeEncounterStatus(page, appointment, 2, 'Start encounter');
    await openEncounterDetail(page, started, 2);
    const record = await openEncounterRecord(page, started, false);
    boundary.bindRecord(record.id);
    const main = page.locator('main#main-content');
    const save = main.getByRole('button', { name: 'Add clinical note', exact: true });
    await main.locator('#emr-note-note').fill(fixture.encounterNote);
    const pending = apiResponse(page, `/medical-records/${record.id}/notes`, 'POST');
    await save.click();
    const response = await pending;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toEqual({ note: fixture.encounterNote });
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({ hospitalId: encounterPatient.hospitalId, medicalRecordId: record.id, authorId: encounterDoctor.id, note: fixture.encounterNote });
    expect(uuid(body.data.id)).toBe(true);
    await expect(main.getByText(fixture.encounterNote, { exact: true })).toBeVisible();
    const active = await loadEncounterAppointments(page, '/appointments', 2);
    expect(active.id).toBe(started.id);
    await openEncounterDetail(page, active, 2);
    const completed = await changeEncounterStatus(page, active, 3, 'Complete encounter');
    await openEncounterDetail(page, completed, 3);
    await expect(main.getByText('Encounter completed · Completed', { exact: true })).toBeVisible();
    const retained = await openEncounterRecord(page, completed, true);
    expect(retained.id).toBe(record.id);
    await expect(main.getByText(fixture.encounterNote, { exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Add clinical note', exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Release to patient', exact: true })).toBeVisible();
    console.log('PASS doctor start, saved clinical note, completed encounter and retained read-only clinical history');
    await logout(page, context, boundary);
  });
  test(patientEncounterTitle, async ({ page, context, boundary }) => {
    await login(page, encounterPatient, boundary);
    await reloadDashboard(page, context, encounterPatient);
    const appointment = await loadEncounterAppointments(page, '/portal?tab=appointments', 3);
    await openEncounterDetail(page, appointment, 3);
    const pending = bookingRead(page, `/medical-records/${encounterPatient.patientId}`, { page: '1' });
    await page.getByRole('navigation', { name: 'Patient portal sections' }).getByRole('link', { name: 'Medical records', exact: true }).click();
    expect(await bookingData(pending)).toEqual([]);
    const main = page.locator('main#main-content');
    await expect(main.getByText('No accessible records', { exact: true })).toBeVisible();
    await expect(main.getByText(fixture.encounterNote, { exact: true })).toHaveCount(0);
    console.log('PASS patient completed appointment visible; unreleased clinical record and note hidden');
    await logout(page, context, boundary);
  });
}

if (release) {
  test(releaseTitle, async ({ page, context, boundary }) => {
    await login(page, encounterDoctor, boundary);
    await reloadDashboard(page, context, encounterDoctor);
    const appointment = await loadEncounterAppointments(page, '/appointments', 3);
    const record = await openEncounterRecord(page, appointment, true);
    boundary.bindRecord(record.id);
    const main = page.locator('main#main-content');
    const releaseButton = main.getByRole('button', { name: 'Release to patient', exact: true });
    const confirmation = main.getByRole('heading', { name: 'Release completed encounter?', exact: true });
    await expect(main.getByText(fixture.encounterNote, { exact: true })).toBeVisible();
    await releaseButton.click();
    await expect(confirmation).toBeVisible();
    await main.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(releaseButton).toBeVisible();
    await releaseButton.click();
    await expect(confirmation).toBeVisible();
    const pending = apiResponse(page, `/medical-records/${record.id}/release`, 'POST');
    const refreshed = bookingRead(page, `/medical-records/${encounterPatient.patientId}`, { recordId: record.id, notesPage: '1', vitalsPage: '1' });
    await main.getByRole('button', { name: 'Confirm release', exact: true }).click();
    const response = await pending;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toEqual({ confirm: true });
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({ id: record.id, hospitalId: record.hospitalId, patientId: record.patientId, doctorId: record.doctorId,
      appointmentId: record.appointmentId, status: 'COMPLETED', createdAt: record.createdAt, canAddNotes: false, canAddVitals: false, canAddHistory: false, canRelease: false });
    expect(Number.isFinite(Date.parse(body.data.releasedAt))).toBe(true);
    const persisted = await bookingData(refreshed);
    expect(persisted).toMatchObject({ id: record.id, releasedAt: body.data.releasedAt, canRelease: false });
    expect(persisted.notes.data).toHaveLength(1);
    expect(persisted.notes.data[0].note).toBe(fixture.encounterNote);
    await expect(main.getByText('Record released to the patient.', { exact: true })).toBeVisible();
    await expect(main.getByText('Released', { exact: true })).toBeVisible();
    await expect(main.getByText(fixture.encounterNote, { exact: true })).toBeVisible();
    await expect(releaseButton).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Add clinical note', exact: true })).toHaveCount(0);
    console.log('PASS owning doctor cancelled then confirmed one real release; persisted read-only record');
    await logout(page, context, boundary);
  });
  test(releasedPatientTitle, async ({ page, context, boundary }) => {
    await login(page, encounterPatient, boundary);
    await reloadDashboard(page, context, encounterPatient);
    const appointment = await loadEncounterAppointments(page, '/portal?tab=appointments', 3);
    const path = `/medical-records/${encounterPatient.patientId}`;
    const list = bookingRead(page, path, { page: '1' });
    const detail = bookingRead(page, path, { notesPage: '1', vitalsPage: '1' });
    await page.getByRole('navigation', { name: 'Patient portal sections' }).getByRole('link', { name: 'Medical records', exact: true }).click();
    const records = await bookingData(list);
    expect(records).toHaveLength(1);
    const record = records[0];
    expect(uuid(record.id)).toBe(true);
    expect(record).toMatchObject({ hospitalId: encounterPatient.hospitalId, patientId: encounterPatient.patientId, doctorId: encounterDoctor.doctorId,
      appointmentId: appointment.id, status: 'COMPLETED', canAddNotes: false, canAddVitals: false, canAddHistory: false, canRelease: false });
    expect(Number.isFinite(Date.parse(record.releasedAt))).toBe(true);
    const saved = await bookingData(detail);
    expect(saved).toMatchObject(record);
    expect(saved.notes.data).toHaveLength(1);
    expect(saved.notes.data[0]).toMatchObject({ hospitalId: encounterPatient.hospitalId, medicalRecordId: record.id, authorId: encounterDoctor.id, note: fixture.encounterNote });
    const main = page.locator('main#main-content');
    await expect(main.getByRole('heading', { name: 'My released medical records', exact: true })).toBeVisible();
    await expect(main.getByText('Released', { exact: true })).toBeVisible();
    await expect(main.getByText(fixture.encounterNote, { exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Release to patient', exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Add clinical note', exact: true })).toHaveCount(0);
    const reloaded = bookingRead(page, path, { recordId: record.id, notesPage: '1' });
    await main.getByRole('button', { name: 'Reload record', exact: true }).click();
    const again = await bookingData(reloaded);
    expect(again).toMatchObject({ id: record.id, releasedAt: record.releasedAt, canRelease: false });
    expect(again.notes.data).toEqual(saved.notes.data);
    await expect(main.getByText(fixture.encounterNote, { exact: true })).toBeVisible();
    console.log('PASS owning patient sees exactly the released encounter and saved note, including reload');
    await logout(page, context, boundary);
  });
  test(foreignPatientTitle, async ({ page, context, boundary }) => {
    await login(page, foreignPatient, boundary);
    await reloadDashboard(page, context, foreignPatient);
    const ownPath = `/medical-records/${foreignPatient.patientId}`;
    const recordReads = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.origin === api && url.pathname.startsWith('/medical-records/')) recordReads.push(url.pathname);
    });
    const read = bookingRead(page, ownPath, { page: '1' });
    // Even a forged patientId in the portal URL must not change the patient scope.
    await page.goto(`/portal?tab=records&patientId=${encounterPatient.patientId}`);
    expect(await bookingData(read)).toEqual([]);
    const main = page.locator('main#main-content');
    await expect(main.getByRole('heading', { name: 'My released medical records', exact: true })).toBeVisible();
    await expect(main.getByText('No accessible records', { exact: true })).toBeVisible();
    await expect(main.getByText(fixture.encounterNote, { exact: true })).toHaveCount(0);
    await expect(main.getByText(encounterDoctor.name, { exact: false })).toHaveCount(0);
    expect([...new Set(recordReads)]).toEqual([ownPath]);
    console.log('PASS second-hospital patient portal reads only own empty record timeline despite forged patientId');
    await logout(page, context, boundary);
  });
}

// A separate serial laboratory batch: only its exact seven domain writes are
// permitted. The historical confirmed visit and active test are fixtures.
async function labMutation(pending, status) {
  const response = await pending;
  expect(response.status()).toBe(status);
  const body = await response.json();
  expect(body.success).toBe(true);
  return body.data;
}
async function openLabVisit(page, status, version, visitFixture = lab, patient = labPatient, doctor = labDoctor) {
  const list = bookingRead(page, '/appointments', { includeFilters: 'true' });
  await page.goto('/appointments');
  const rows = await bookingData(list);
  expect(rows).toHaveLength(1);
  const visit = rows[0];
  expect(visit).toMatchObject({ id: visitFixture.appointmentId, hospitalId: patient.hospitalId, patientId: patient.patientId, doctorId: doctor.doctorId,
    departmentId: doctor.departmentId, status, version, emergency: false });
  const main = page.locator('main#main-content');
  await main.getByRole('button', { name: 'Clear filters', exact: true }).click();
  const row = main.getByRole('row').filter({ has: page.getByText(visit.id.slice(0, 8), { exact: true }) });
  await expect(row.getByText(patient.name, { exact: true })).toBeVisible();
  const detail = bookingRead(page, `/appointments/${visit.id}`);
  await row.getByRole('button', { name: 'Details', exact: true }).click();
  expect(await bookingData(detail)).toMatchObject(visit);
  await expect(main.getByText(`Appointment ID: ${visit.id}`, { exact: true })).toBeVisible();
  return visit;
}
async function advanceLabVisit(page, button, status, version, visitFixture = lab, patient = labPatient, doctor = labDoctor) {
  const main = page.locator('main#main-content');
  await main.getByRole('button', { name: button, exact: true }).click();
  const pending = apiResponse(page, `/appointments/${visitFixture.appointmentId}/status`, 'PATCH');
  await main.getByRole('button', { name: 'Confirm change', exact: true }).click();
  expect(await labMutation(pending, 200)).toMatchObject({ id: visitFixture.appointmentId, hospitalId: patient.hospitalId, patientId: patient.patientId, doctorId: doctor.doctorId, status, version });
  await expect(main.getByText('Appointment updated.', { exact: true })).toBeVisible();
}
function assertLabOrder(order, status) {
  expect(uuid(order.id)).toBe(true);
  expect(uuid(order.medicalRecordId)).toBe(true);
  expect(order).toMatchObject({ hospitalId: labPatient.hospitalId, patientId: labPatient.patientId, patientName: labPatient.name,
    doctorId: labDoctor.doctorId, doctorName: labDoctor.name, status, testIds: [lab.testId] });
  expect(order.tests).toHaveLength(1);
  expect(order.tests[0]).toMatchObject({ testId: lab.testId, name: lab.name, charge: lab.charge });
  expect(order).not.toHaveProperty('results');
}
function labRow(page, id) {
  return page.locator('main#main-content').getByRole('region', { name: 'Laboratory orders', exact: true }).getByRole('row').filter({ has: page.getByText(id, { exact: true }) });
}
async function openLabReport(page, order, button, revision) {
  const pending = bookingRead(page, `/lab-orders/${order.id}/report`, { format: 'detail' });
  await labRow(page, order.id).getByRole('button', { name: button, exact: true }).click();
  const report = await bookingData(pending);
  expect(report).toMatchObject({ id: order.id, hospitalId: order.hospitalId, patientId: order.patientId, doctorId: order.doctorId, status: order.status, revision });
  const dialog = page.getByRole('dialog', { name: 'Laboratory results & report', exact: true });
  await expect(dialog.getByText(`Order: ${order.id}`, { exact: true })).toBeVisible();
  if (revision) {
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({ testId: lab.testId, testName: lab.name, value: lab.value, unit: lab.unit, abnormal: true, referenceRange: { id: lab.rangeId, lower: '1.0000', upper: '2.0000' } });
    await expect(dialog.getByText(`Revision: ${revision}`, { exact: true })).toBeVisible();
    await expect(dialog.getByText(`${lab.value} ${lab.unit}`, { exact: true })).toBeVisible();
    await expect(dialog.getByText('Outside range', { exact: true })).toBeVisible();
  } else expect(report.results).toEqual([]);
  return dialog;
}
async function readLabQueue(page, path, status) {
  const pending = status ? bookingRead(page, '/lab-orders', { status }) : bookingRead(page, '/lab-orders');
  await page.goto(path);
  return bookingData(pending);
}
if (laboratory) {
  test(labDoctorTitle, async ({ page, context, boundary }) => {
    await login(page, labDoctor, boundary);
    await reloadDashboard(page, context, labDoctor);
    await openLabVisit(page, 'CONFIRMED', 0);
    await advanceLabVisit(page, 'Start encounter', 'IN_PROGRESS', 1);
    await page.goto('/medical-records');
    const main = page.locator('main#main-content');
    const choice = main.getByRole('button').filter({ has: page.getByText(labPatient.name, { exact: true }) });
    await expect(choice).toHaveCount(1);
    const recordRead = bookingRead(page, `/medical-records/${labPatient.patientId}`, { page: '1' });
    await choice.click();
    const records = await bookingData(recordRead);
    expect(records).toHaveLength(1);
    const record = records[0];
    expect(record).toMatchObject({ hospitalId: labPatient.hospitalId, patientId: labPatient.patientId, doctorId: labDoctor.doctorId,
      appointmentId: lab.appointmentId, status: 'IN_PROGRESS', canAddNotes: true, releasedAt: null });
    boundary.bindRecord(record.id);
    const orderButton = main.getByRole('button', { name: 'Order tests', exact: true });
    const catalogue = bookingRead(page, '/lab-tests', { status: 'ACTIVE' });
    await orderButton.click();
    const tests = await bookingData(catalogue);
    expect(tests).toHaveLength(1);
    expect(tests[0]).toMatchObject({ id: lab.testId, hospitalId: labPatient.hospitalId, name: lab.name, charge: lab.charge, active: true });
    const dialog = page.getByRole('dialog', { name: 'Create laboratory order', exact: true });
    const submit = dialog.getByRole('button', { name: 'Create laboratory order', exact: true });
    await expect(submit).toBeDisabled();
    await dialog.locator('label').filter({ hasText: lab.name }).locator('input[type="checkbox"]').check();
    await dialog.locator('input[name="confirm"]').check();
    const pending = apiResponse(page, '/lab-orders', 'POST');
    const refreshed = bookingRead(page, '/lab-orders', { medicalRecordId: record.id });
    await submit.click();
    const receipt = await labMutation(pending, 201);
    expect(receipt).toMatchObject({ hospitalId: labPatient.hospitalId, status: 'ORDERED', sampleCollectedAt: null });
    expect(uuid(receipt.id)).toBe(true);
    const orders = await bookingData(refreshed);
    expect(orders).toHaveLength(1);
    assertLabOrder(orders[0], 'ORDERED');
    expect(orders[0]).toMatchObject({ id: receipt.id, medicalRecordId: record.id });
    await expect(main.getByText('Laboratory order created.', { exact: true })).toBeVisible();
    await expect(labRow(page, receipt.id).getByText('Ordered', { exact: true })).toBeVisible();
    await openLabVisit(page, 'IN_PROGRESS', 1);
    await advanceLabVisit(page, 'Complete encounter', 'COMPLETED', 2);
    console.log('PASS treating doctor ordered one real catalogue test and completed the encounter');
    await logout(page, context, boundary);
  });
  test(labTechnicianTitle, async ({ page, context, boundary }) => {
    await login(page, labTechnician, boundary);
    await reloadDashboard(page, context, labTechnician);
    const orders = await readLabQueue(page, '/laboratory');
    expect(orders).toHaveLength(1);
    const order = orders[0];
    assertLabOrder(order, 'ORDERED');
    boundary.bindLabOrder(order.id);
    const main = page.locator('main#main-content');
    const row = labRow(page, order.id);
    await row.getByRole('button', { name: 'Collect sample', exact: true }).click();
    const collect = apiResponse(page, `/lab-orders/${order.id}/collect`, 'POST');
    await page.getByRole('dialog', { name: 'Confirm sample collection', exact: true }).getByRole('button', { name: 'Confirm', exact: true }).click();
    const collected = await labMutation(collect, 201);
    expect(collected).toMatchObject({ id: order.id, hospitalId: order.hospitalId, status: 'SAMPLE_COLLECTED' });
    expect(Number.isFinite(Date.parse(collected.sampleCollectedAt))).toBe(true);
    await expect(main.getByText('Sample collection recorded.', { exact: true })).toBeVisible();
    await expect(row.getByText('Sample collected', { exact: true })).toBeVisible();
    await row.getByRole('button', { name: 'Start processing', exact: true }).click();
    const processing = apiResponse(page, `/lab-orders/${order.id}/status`, 'PATCH');
    await page.getByRole('dialog', { name: 'Confirm processing', exact: true }).getByRole('button', { name: 'Confirm', exact: true }).click();
    expect(await labMutation(processing, 200)).toMatchObject({ ...collected, status: 'PROCESSING' });
    await expect(main.getByText('Processing started.', { exact: true })).toBeVisible();
    await expect(row.getByText('Processing', { exact: true })).toBeVisible();
    const dialog = await openLabReport(page, { ...order, status: 'PROCESSING' }, 'Results', 0);
    await dialog.locator(`input[name="value-${lab.testId}"]`).fill(lab.value);
    await dialog.locator(`input[name="unit-${lab.testId}"]`).fill(lab.unit);
    await dialog.getByRole('checkbox', { name: /Confirm every test is correct/ }).check();
    const submitted = apiResponse(page, `/lab-orders/${order.id}/result`, 'PATCH');
    await dialog.getByRole('button', { name: 'Submit results for approval', exact: true }).click();
    const saved = await labMutation(submitted, 200);
    expect(saved).toMatchObject({ id: order.id, hospitalId: order.hospitalId, status: 'PENDING_APPROVAL', revision: 1, sampleCollectedAt: collected.sampleCollectedAt });
    expect(saved.results).toHaveLength(1);
    expect(saved.results[0]).toMatchObject({ testId: lab.testId, value: lab.value, unit: lab.unit, abnormal: true, referenceRange: { id: lab.rangeId, lower: '1.0000', upper: '2.0000' } });
    await expect(main.getByText('Results submitted for senior approval.', { exact: true })).toBeVisible();
    await expect(row.getByText('Awaiting approval', { exact: true })).toBeVisible();
    const pendingReview = await openLabReport(page, { ...order, status: 'PENDING_APPROVAL' }, 'Review results', 1);
    await expect(pendingReview.getByRole('button', { name: 'Confirm approval', exact: true })).toHaveCount(0);
    await expect(pendingReview.getByRole('button', { name: 'Download approved report PDF', exact: true })).toHaveCount(0);
    await pendingReview.getByRole('button', { name: 'Close', exact: true }).click();
    console.log('PASS technician collected and processed the sample, submitted encrypted revision and cannot approve it');
    await logout(page, context, boundary);
  });
  test(labBeforeTitle, async ({ page, context, boundary }) => {
    await login(page, labPatient, boundary);
    await reloadDashboard(page, context, labPatient);
    expect(await readLabQueue(page, '/portal?tab=reports', 'APPROVED')).toEqual([]);
    const main = page.locator('main#main-content');
    await expect(main.getByRole('heading', { name: 'My approved laboratory reports', exact: true })).toBeVisible();
    await expect(main.getByText('No results found', { exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: 'View report', exact: true })).toHaveCount(0);
    await expect(main.getByText(lab.name, { exact: true })).toHaveCount(0);
    console.log('PASS patient portal does not expose the pending laboratory revision');
    await logout(page, context, boundary);
  });
  test(labSeniorTitle, async ({ page, context, boundary }) => {
    await login(page, labSenior, boundary);
    await reloadDashboard(page, context, labSenior);
    const orders = await readLabQueue(page, '/laboratory');
    expect(orders).toHaveLength(1);
    const order = orders[0];
    assertLabOrder(order, 'PENDING_APPROVAL');
    boundary.bindLabOrder(order.id);
    const main = page.locator('main#main-content');
    const queue = bookingRead(page, '/lab-orders', { status: 'PENDING_APPROVAL' });
    await main.getByRole('button', { name: 'Approval queue', exact: true }).click();
    expect(await bookingData(queue)).toEqual(orders);
    const dialog = await openLabReport(page, order, 'Review results', 1);
    await dialog.getByRole('checkbox', { name: /I have reviewed every result/ }).check();
    const review = apiResponse(page, `/lab-orders/${order.id}/review`, 'POST');
    await dialog.getByRole('button', { name: 'Confirm approval', exact: true }).click();
    const approved = await labMutation(review, 201);
    expect(approved).toMatchObject({ id: order.id, hospitalId: order.hospitalId, status: 'APPROVED', revision: 1, sampleCollectedAt: order.sampleCollectedAt });
    expect(Number.isFinite(Date.parse(approved.approvedAt))).toBe(true);
    await expect(main.getByText('Report approved; laboratory charges recorded in the draft invoice.', { exact: true })).toBeVisible();
    await expect(main.getByText('No results found', { exact: true })).toBeVisible();
    const history = bookingRead(page, '/lab-orders', { status: 'APPROVED' });
    await main.getByRole('button', { name: 'Report history', exact: true }).click();
    const reports = await bookingData(history);
    expect(reports).toHaveLength(1);
    assertLabOrder(reports[0], 'APPROVED');
    expect(reports[0]).toMatchObject({ id: order.id, approvedAt: approved.approvedAt });
    await expect(labRow(page, order.id).getByText('Approved', { exact: true })).toBeVisible();
    console.log('PASS senior approver released exactly revision one and the order moved to approved history');
    await logout(page, context, boundary);
  });
  test(labAfterTitle, async ({ page, context, boundary }) => {
    await login(page, labPatient, boundary);
    await reloadDashboard(page, context, labPatient);
    const reports = await readLabQueue(page, '/portal?tab=reports', 'APPROVED');
    expect(reports).toHaveLength(1);
    const order = reports[0];
    assertLabOrder(order, 'APPROVED');
    expect(Number.isFinite(Date.parse(order.approvedAt))).toBe(true);
    const dialog = await openLabReport(page, order, 'View report', 1);
    await expect(dialog.getByRole('button', { name: 'Download approved report PDF', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Submit results for approval', exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Confirm approval', exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    const repeated = await readLabQueue(page, '/portal?tab=reports', 'APPROVED');
    expect(repeated).toEqual(reports);
    await expect(labRow(page, order.id).getByText('Approved', { exact: true })).toBeVisible();
    console.log('PASS patient sees only the persisted approved report and exact read-only result');
    await logout(page, context, boundary);
  });
}

function assertBrowserInvoice(invoice, status) {
  expect(invoice).toMatchObject({ id: bill.invoiceId, hospitalId: billPatient.hospitalId, invoiceNumber: bill.number,
    appointmentId: bill.appointmentId, patientId: billPatient.patientId, patientName: billPatient.name, currency: 'INR',
    total: bill.total, outstanding: status === 'ISSUED' ? bill.total : '0.00', status });
}
function assertBrowserInvoiceDetail(invoice, status) {
  assertBrowserInvoice(invoice, status);
  expect(invoice.items).toEqual([{ id: bill.lineId, source: 'CONSULTATION', sourceId: bill.appointmentId, description: bill.description,
    quantity: 1, unitPrice: bill.total, amount: bill.total }]);
}
async function readBillList(page, path) {
  const pending = bookingRead(page, '/invoices', { page: '1', limit: '20' });
  await page.goto(path);
  return bookingData(pending);
}
async function openBrowserInvoice(page, status) {
  const main = page.locator('main#main-content');
  const row = main.getByRole('region', { name: 'Invoice directory', exact: true }).getByRole('row').filter({ hasText: bill.number });
  await expect(row).toHaveCount(1);
  await expect(row.getByText({ DRAFT: 'Draft', ISSUED: 'Unpaid', PAID: 'Paid' }[status], { exact: true })).toBeVisible();
  const detail = bookingRead(page, `/invoices/${bill.invoiceId}`);
  const history = status === 'DRAFT' ? null : bookingRead(page, `/invoices/${bill.invoiceId}/payments`);
  await row.getByRole('button', { name: 'View invoice', exact: true }).click();
  assertBrowserInvoiceDetail(await bookingData(detail), status);
  await expect(main.getByRole('heading', { name: 'Invoice details', exact: true })).toBeVisible();
  const line = main.getByRole('region', { name: 'Invoice line items', exact: true }).getByRole('row').filter({ hasText: bill.description });
  await expect(line).toHaveCount(1);
  await expect(line.getByRole('cell', { name: '1', exact: true })).toBeVisible();
  await expect(line.getByRole('cell', { name: '₹500.00', exact: true })).toHaveCount(2);
  return history ? bookingData(history) : [];
}
function assertBrowserPayment(rows) {
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ hospitalId: billPatient.hospitalId, invoiceId: bill.invoiceId, method: 'STRIPE', status: 'SUCCEEDED', amount: bill.total, simulated: true });
  expect(uuid(rows[0].id)).toBe(true);
  expect(Number.isFinite(Date.parse(rows[0].confirmedAt))).toBe(true);
  return rows[0];
}
async function assertPaidControls(page) {
  const main = page.locator('main#main-content');
  const ledger = main.getByRole('region', { name: 'Recorded payments and attempts', exact: true });
  await expect(ledger.getByRole('row')).toHaveCount(2);
  await expect(ledger.getByText('STRIPE (simulated)', { exact: true })).toBeVisible();
  await expect(ledger.getByText('Confirmed', { exact: true })).toBeVisible();
  await expect(ledger.getByText('₹500.00', { exact: true })).toBeVisible();
  await expect(main.getByText('₹0.00', { exact: true })).toBeVisible();
  await expect(main.getByText('Paid', { exact: true })).toBeVisible();
  await expect(main.getByRole('region', { name: 'Simulated payment', exact: true })).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Download receipt', exact: true })).toBeVisible();
}
async function downloadBrowserReceipt(page, paymentId) {
  const pending = apiResponse(page, `/payments/${paymentId}/receipt`);
  const downloaded = page.waitForEvent('download', { timeout: 30000 });
  void downloaded.catch(() => {});
  await page.locator('main#main-content').getByRole('button', { name: 'Download receipt', exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('application/pdf');
  const download = await downloaded;
  try {
    expect(download.suggestedFilename()).toBe(`receipt-${paymentId}.pdf`);
    expect(await download.failure()).toBeNull();
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    expect(bytes.length).toBeGreaterThanOrEqual(100);
    expect(bytes.length).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(bytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  } finally { await download.delete(); }
}

if (payment) {
  test.describe.configure({ mode: 'serial' });
  test(billBeforeTitle, async ({ page, context, boundary }) => {
    await login(page, billPatient, boundary);
    await reloadDashboard(page, context, billPatient);
    expect(await readBillList(page, '/portal?tab=billing')).toEqual([]);
    const main = page.locator('main#main-content');
    await expect(main.getByText('No issued invoices', { exact: true })).toBeVisible();
    await expect(main.getByText(bill.number, { exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'View invoice', exact: true })).toHaveCount(0);
    console.log('PASS patient cannot view or pay the unissued draft');
    await logout(page, context, boundary);
  });
  test(billIssueTitle, async ({ page, context, boundary }) => {
    await login(page, billAccountant, boundary);
    await reloadDashboard(page, context, billAccountant);
    const rows = await readBillList(page, '/billing');
    expect(rows).toHaveLength(1);
    assertBrowserInvoice(rows[0], 'DRAFT');
    await openBrowserInvoice(page, 'DRAFT');
    const main = page.locator('main#main-content');
    const action = main.getByLabel('Draft action', { exact: true });
    await action.selectOption('finalize');
    await expect(main.getByText('Issuing freezes the line items. No payment is collected by this action.', { exact: true })).toBeVisible();
    await action.selectOption('');
    await expect(main.getByRole('button', { name: 'Confirm issue ₹500.00', exact: true })).toHaveCount(0);
    await action.selectOption('finalize');
    const issued = apiResponse(page, `/invoices/${bill.invoiceId}/finalize`, 'POST');
    const persisted = bookingRead(page, `/invoices/${bill.invoiceId}`);
    const history = bookingRead(page, `/invoices/${bill.invoiceId}/payments`);
    await main.getByRole('button', { name: 'Confirm issue ₹500.00', exact: true }).click();
    assertBrowserInvoiceDetail(await labMutation(issued, 201), 'ISSUED');
    assertBrowserInvoiceDetail(await bookingData(persisted), 'ISSUED');
    expect(await bookingData(history)).toEqual([]);
    await expect(main.getByText('Unpaid', { exact: true })).toBeVisible();
    await expect(main.getByText('No recorded payments', { exact: true })).toBeVisible();
    await expect(action).toHaveCount(0);
    console.log('PASS accountant issues the reviewed invoice once; no payment is collected by issuance');
    await logout(page, context, boundary);
  });
  test(billPayTitle, async ({ page, context, boundary }) => {
    await login(page, billPatient, boundary);
    await reloadDashboard(page, context, billPatient);
    const rows = await readBillList(page, '/portal?tab=billing');
    expect(rows).toHaveLength(1);
    assertBrowserInvoice(rows[0], 'ISSUED');
    expect(await openBrowserInvoice(page, 'ISSUED')).toEqual([]);
    const main = page.locator('main#main-content');
    const simulation = main.getByRole('region', { name: 'Simulated payment', exact: true });
    await expect(simulation.getByRole('heading', { name: 'Online payment (simulated demo)', exact: true })).toBeVisible();
    await expect(simulation.getByText(/No real money, card details, UPI ID or external account is needed/)).toBeVisible();
    const submit = simulation.getByRole('button', { name: 'Simulate payment · ₹500.00', exact: true });
    const confirmed = simulation.getByRole('checkbox', { name: /I confirm this is a simulated payment/ });
    await expect(submit).toBeDisabled();
    await confirmed.check();
    await expect(submit).toBeEnabled();
    await simulation.getByRole('radio', { name: 'UPI (Razorpay)', exact: true }).check();
    await expect(confirmed).not.toBeChecked();
    await expect(submit).toBeDisabled();
    await simulation.getByRole('radio', { name: 'Card (Stripe)', exact: true }).check();
    await confirmed.check();
    const checkout = apiResponse(page, `/invoices/${bill.invoiceId}/checkout`, 'POST');
    const paid = bookingRead(page, `/invoices/${bill.invoiceId}`);
    const history = bookingRead(page, `/invoices/${bill.invoiceId}/payments`);
    await submit.click();
    const settled = await labMutation(checkout, 200);
    expect(settled).toEqual({ status: 'simulated', paymentId: settled.paymentId, amount: bill.total, simulated: true });
    expect(uuid(settled.paymentId)).toBe(true);
    assertBrowserInvoiceDetail(await bookingData(paid), 'PAID');
    const recorded = assertBrowserPayment(await bookingData(history));
    expect(recorded.id).toBe(settled.paymentId);
    await assertPaidControls(page);
    await downloadBrowserReceipt(page, recorded.id);
    const repeated = await readBillList(page, '/portal?tab=billing');
    expect(repeated).toHaveLength(1);
    assertBrowserInvoice(repeated[0], 'PAID');
    expect(assertBrowserPayment(await openBrowserInvoice(page, 'PAID'))).toEqual(recorded);
    await assertPaidControls(page);
    console.log('PASS explicit simulated checkout, confirmed ledger, receipt PDF download and durable zero balance');
    await logout(page, context, boundary);
  });
  test(billLedgerTitle, async ({ page, context, boundary }) => {
    await login(page, billAccountant, boundary);
    await reloadDashboard(page, context, billAccountant);
    const rows = await readBillList(page, '/billing');
    expect(rows).toHaveLength(1);
    assertBrowserInvoice(rows[0], 'PAID');
    assertBrowserPayment(await openBrowserInvoice(page, 'PAID'));
    await assertPaidControls(page);
    await expect(page.locator('main#main-content').getByRole('button', { name: 'Confirm cash payment', exact: true })).toHaveCount(0);
    console.log('PASS accountant independently sees the settled ledger and cannot collect a second payment');
    await logout(page, context, boundary);
  });
  test(billForeignTitle, async ({ page, context, boundary }) => {
    await login(page, billForeign, boundary);
    await reloadDashboard(page, context, billForeign);
    expect(await readBillList(page, `/portal?tab=billing&patientId=${billPatient.patientId}`)).toEqual([]);
    const main = page.locator('main#main-content');
    await expect(main.getByText('No issued invoices', { exact: true })).toBeVisible();
    await expect(main.getByText(bill.number, { exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Download receipt', exact: true })).toHaveCount(0);
    console.log('PASS second-hospital patient cannot see the paid invoice or receipt');
    await logout(page, context, boundary);
  });
}

// Separate populated prescription journey. The only stock-changing action is
// one confirmed full dispensing; the database runner verifies all deductions.
function assertRx(prescription, status) {
  expect(uuid(prescription.id)).toBe(true);
  expect(uuid(prescription.medicalRecordId)).toBe(true);
  expect(prescription).toMatchObject({ hospitalId: rxPatient.hospitalId, patientId: rxPatient.patientId, patientName: rxPatient.name,
    doctorId: rxDoctor.doctorId, doctorName: rxDoctor.name, fulfillmentStatus: status, pdfAvailable: true });
  expect(prescription.signedAt).toBe(prescription.issuedAt);
  expect(Number.isFinite(Date.parse(prescription.signedAt))).toBe(true);
  expect(prescription.items).toEqual([{ ...rxItem(), medicineName: rx.name }]);
}
async function openRxRecord(page, completed) {
  const main = page.locator('main#main-content');
  await page.goto('/medical-records');
  if (completed) {
    await expect(main.getByText('No patients found', { exact: true })).toBeVisible();
    await main.getByRole('button', { name: 'My completed encounters', exact: true }).click();
  }
  const choice = main.getByRole('button').filter({ has: page.getByText(rxPatient.name, { exact: true }) });
  await expect(choice).toHaveCount(1);
  const list = bookingRead(page, `/medical-records/${rxPatient.patientId}`, { page: '1' });
  await choice.click();
  const records = await bookingData(list);
  expect(records).toHaveLength(1);
  const record = records[0];
  expect(record).toMatchObject({ hospitalId: rxPatient.hospitalId, patientId: rxPatient.patientId, doctorId: rxDoctor.doctorId,
    appointmentId: rx.appointmentId, status: completed ? 'COMPLETED' : 'IN_PROGRESS', canAddNotes: !completed, canRelease: completed, releasedAt: null });
  expect(uuid(record.id)).toBe(true);
  await expect(main.getByText(`Encounter ${rx.appointmentId.slice(0, 8)}`, { exact: false })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Saved clinical notes', exact: true })).toBeVisible();
  return record;
}
async function readRxCatalogue(page, quantity) {
  const main = page.locator('main#main-content');
  const read = bookingRead(page, '/medicines', { page: '1', limit: '20' });
  await main.getByRole('button', { name: 'Medicine catalogue', exact: true }).click();
  const medicines = await bookingData(read);
  expect(medicines).toHaveLength(1);
  expect(medicines[0]).toMatchObject({ id: rx.medicineId, hospitalId: rxPatient.hospitalId, name: rx.name, form: 'TABLET', availableQuantity: quantity });
  const row = main.getByRole('row').filter({ has: page.getByText(rx.name, { exact: true }) });
  await expect(row.getByRole('cell', { name: String(quantity), exact: true })).toBeVisible();
}
async function readRxQueue(page, navigate) {
  const pending = bookingRead(page, '/prescriptions', { page: '1', limit: '20', pharmacyView: 'queue' });
  if (navigate) await page.goto('/pharmacy');
  else await page.locator('main#main-content').getByRole('button', { name: 'Prescription queue', exact: true }).click();
  return bookingData(pending);
}
if (pharmacy) {
  test.describe.configure({ mode: 'serial' });
  test(rxDoctorTitle, async ({ page, context, boundary }) => {
    await login(page, rxDoctor, boundary);
    await reloadDashboard(page, context, rxDoctor);
    await openLabVisit(page, 'CONFIRMED', 0, rx, rxPatient, rxDoctor);
    await advanceLabVisit(page, 'Start encounter', 'IN_PROGRESS', 1, rx, rxPatient, rxDoctor);
    const record = await openRxRecord(page, false);
    boundary.bindRecord(record.id);
    const main = page.locator('main#main-content');
    const author = main.getByRole('heading', { name: 'Issue prescription', exact: true }).locator('..');
    await expect(author).toBeVisible();
    await author.locator('#doctor-signature').setInputFiles({ name: 'Fictional.png', mimeType: 'image/png', buffer: rxPng });
    const upload = apiResponse(page, `/doctors/${rxDoctor.doctorId}/signature`, 'POST');
    await author.getByRole('button', { name: 'Save signature', exact: true }).click();
    const attachment = await labMutation(upload, 201);
    expect(attachment).toMatchObject({ fileName: 'signature.png', mimeType: 'image/png', sizeBytes: rxPng.length });
    expect(uuid(attachment.id)).toBe(true);
    expect(attachment).not.toHaveProperty('storageKey');
    await expect(author.getByText('Private signature saved. It will be retained on issued prescriptions.', { exact: true })).toBeVisible();
    await expect(author.getByText(rx.name, { exact: true })).toBeVisible();
    await expect(author.getByText('TABLET · 10 available', { exact: true })).toBeVisible();
    await author.getByRole('button', { name: 'Add', exact: true }).click();
    await author.getByLabel('Dosage', { exact: true }).fill(rx.dosage);
    // The wrapping frequency label includes its option texts. Scope to the
    // single native select rather than relying on that accessible-name detail.
    await author.locator('select').selectOption(rx.frequency);
    await author.getByLabel('Duration (days)', { exact: true }).fill(String(rx.durationDays));
    await author.getByLabel('Authorized quantity (stock units)', { exact: true }).fill(String(rx.authorizedQuantity));
    await author.getByLabel('Special instructions', { exact: true }).fill(rx.instructions);
    const issue = author.getByRole('button', { name: 'Issue signed prescription', exact: true });
    await expect(issue).toBeDisabled();
    await author.getByRole('checkbox', { name: /I confirm these prescription items/ }).check();
    const issued = apiResponse(page, '/prescriptions', 'POST');
    const list = bookingRead(page, '/prescriptions', { medicalRecordId: record.id });
    await issue.click();
    const prescription = await labMutation(issued, 201);
    assertRx(prescription, 'PENDING');
    expect(prescription.medicalRecordId).toBe(record.id);
    const saved = await bookingData(list);
    expect(saved).toHaveLength(1);
    assertRx(saved[0], 'PENDING');
    expect(saved[0].id).toBe(prescription.id);
    await expect(main.getByText('Visual signature recorded', { exact: true })).toBeVisible();
    await expect(main.getByText('Pending verification', { exact: true })).toBeVisible();
    await expect(author).toHaveCount(0);
    await openLabVisit(page, 'IN_PROGRESS', 1, rx, rxPatient, rxDoctor);
    await advanceLabVisit(page, 'Complete encounter', 'COMPLETED', 2, rx, rxPatient, rxDoctor);
    const completed = await openRxRecord(page, true);
    expect(completed.id).toBe(record.id);
    await main.getByRole('button', { name: 'Release to patient', exact: true }).click();
    const release = apiResponse(page, `/medical-records/${record.id}/release`, 'POST');
    await main.getByRole('button', { name: 'Confirm release', exact: true }).click();
    const released = await labMutation(release, 201);
    expect(released).toMatchObject({ id: record.id, status: 'COMPLETED', canRelease: false });
    expect(Number.isFinite(Date.parse(released.releasedAt))).toBe(true);
    await expect(main.getByText('Record released to the patient.', { exact: true })).toBeVisible();
    console.log('PASS doctor uploaded the fictional signature, issued exact signed quantities and released the completed encounter');
    await logout(page, context, boundary);
  });
  test(rxPharmacistTitle, async ({ page, context, boundary }) => {
    await login(page, rxPharmacist, boundary);
    await reloadDashboard(page, context, rxPharmacist);
    const queue = await readRxQueue(page, true);
    expect(queue).toHaveLength(1);
    const prescription = queue[0];
    assertRx(prescription, 'PENDING');
    boundary.bindPrescription(prescription.id);
    const main = page.locator('main#main-content');
    await expect(main.getByText('Pending verification', { exact: true })).toBeVisible();
    await main.getByRole('button', { name: 'Verify prescription', exact: true }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Verify signed prescription?', exact: true });
    await expect(confirm).toBeVisible();
    const verify = apiResponse(page, `/prescriptions/${prescription.id}/verify`, 'POST');
    const verifiedList = bookingRead(page, '/prescriptions', { pharmacyView: 'queue' });
    await confirm.getByRole('button', { name: 'Verify prescription', exact: true }).click();
    const verified = await labMutation(verify, 201);
    expect(verified).toMatchObject({ id: prescription.id, fulfillmentStatus: 'VERIFIED' });
    expect(uuid(verified.dispenseId)).toBe(true);
    const afterVerify = await bookingData(verifiedList);
    expect(afterVerify).toHaveLength(1);
    assertRx(afterVerify[0], 'VERIFIED');
    expect(afterVerify[0].id).toBe(prescription.id);
    await expect(main.getByText('Prescription verified. No stock has been reserved.', { exact: true })).toBeVisible();
    await expect(main.getByText('Verified', { exact: true })).toBeVisible();
    await readRxCatalogue(page, 10);
    const reloaded = await readRxQueue(page, false);
    expect(reloaded).toEqual(afterVerify);
    await main.getByRole('button', { name: 'Dispense prescription', exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Dispense full prescription?', exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await main.getByRole('button', { name: 'Dispense prescription', exact: true }).click();
    const dispense = apiResponse(page, `/prescriptions/${prescription.id}/dispense`, 'POST');
    const refreshed = bookingRead(page, '/prescriptions', { pharmacyView: 'queue' });
    await dialog.getByRole('button', { name: 'Confirm dispensing', exact: true }).click();
    const fulfilled = await labMutation(dispense, 201);
    expect(fulfilled).toMatchObject({ id: prescription.id, dispenseId: verified.dispenseId, fulfillmentStatus: 'FULFILLED' });
    expect(uuid(fulfilled.invoiceId)).toBe(true);
    expect(await bookingData(refreshed)).toEqual([]);
    await expect(main.getByText('Prescription fulfilled. Stock and invoice charges recorded.', { exact: true })).toBeVisible();
    await expect(main.getByText('No prescriptions awaiting verification or dispensing.', { exact: true })).toBeVisible();
    const history = bookingRead(page, '/prescriptions', { pharmacyView: 'history' });
    await main.getByRole('button', { name: 'Fulfillment history', exact: true }).click();
    const fulfilledList = await bookingData(history);
    expect(fulfilledList).toHaveLength(1);
    assertRx(fulfilledList[0], 'FULFILLED');
    expect(fulfilledList[0].id).toBe(prescription.id);
    expect(Number.isFinite(Date.parse(fulfilledList[0].fulfilledAt))).toBe(true);
    await expect(main.getByText('Fulfilled', { exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Dispense prescription', exact: true })).toHaveCount(0);
    await readRxCatalogue(page, 4);
    console.log('PASS pharmacist verification leaves stock unchanged, one dispensing fulfills all signed units and history prevents repeat');
    await logout(page, context, boundary);
  });
  test(rxPatientTitle, async ({ page, context, boundary }) => {
    await login(page, rxPatient, boundary);
    await reloadDashboard(page, context, rxPatient);
    const read = bookingRead(page, '/prescriptions', { page: '1', limit: '20' });
    await page.goto('/portal?tab=prescriptions');
    const prescriptions = await bookingData(read);
    expect(prescriptions).toHaveLength(1);
    const prescription = prescriptions[0];
    assertRx(prescription, 'FULFILLED');
    const main = page.locator('main#main-content');
    await expect(main.getByText('Fulfilled', { exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Dispense prescription', exact: true })).toHaveCount(0);
    const pdf = apiResponse(page, `/prescriptions/${prescription.id}/pdf`);
    await main.getByRole('button', { name: 'Prepare signed PDF', exact: true }).click();
    const response = await pdf;
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('application/pdf');
    const link = main.getByRole('link', { name: 'Download PDF', exact: true });
    await expect(link).toBeVisible();
    const downloaded = page.waitForEvent('download', { timeout: 30000 });
    void downloaded.catch(() => {});
    await link.click();
    const download = await downloaded;
    try {
      expect(download.suggestedFilename()).toBe(`prescription-${prescription.id}.pdf`);
      expect(await download.failure()).toBeNull();
      const stream = await download.createReadStream();
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      expect(bytes.length).toBeGreaterThanOrEqual(100);
      expect(bytes.length).toBeLessThanOrEqual(8 * 1024 * 1024);
      expect(bytes.subarray(0,5).toString('ascii')).toBe('%PDF-');
    } finally { await download.delete(); }
    await main.getByRole('button', { name: 'Close PDF', exact: true }).click();
    await expect(link).toHaveCount(0);
    console.log('PASS owning patient sees fulfilled signed prescription and downloads a valid private PDF');
    await logout(page, context, boundary);
  });
}

for (const role of ['booking', 'encounter', 'release', 'laboratory', 'payment', 'pharmacy', 'ward'].includes(fixture.group) ? [] : expectedRoles) {
  const account = fixture.accounts.find(a => a.role === role);
  if (!account) throw new Error('Missing isolated role fixture');
  test(`${role}: real login, dashboard, authorized pages, session rotation, role restrictions and logout`, async ({ page, context, boundary }) => {
    await login(page, account, boundary);
    await reloadDashboard(page, context, account);
    if (role === 'PATIENT') {
      const portal = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Patient Portal', exact: true });
      await portal.click();
      await expect(page).toHaveURL(`${frontend}/portal`);
      const main = page.locator('main#main-content');
      await expect(main.getByRole('heading', { name: 'Patient Portal (My Health)' })).toBeVisible();
      await expect(main.getByText('No upcoming appointments', { exact: true })).toBeVisible();
      await expect(main.getByText('No issued invoices', { exact: true })).toBeVisible();
      await expect(main.getByText('No released medical records', { exact: true })).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Patient portal sections' }).getByRole('link')).toHaveCount(9);
      await visitPortalSections(page, account);
      await patientGlobalSearch(page, account);
      // A signed-in patient cannot switch roles using a development preview query.
      await page.goto('/dashboard?preview=DOCTOR');
      await dashboard(page, account);
    }
    await visitAuthorizedWorkspaces(page, account);
    await forbidden(page, account, roleViews[role].forbidden);
    if (role === 'PATIENT') await patientCrossTabLogout(page, context, account, boundary);
    else await logout(page, context, boundary);
  });
}

function assertWardStay(stay, closed) {
  expect(uuid(stay.id)).toBe(true);
  expect(stay).toMatchObject({ hospitalId: wardPatient.hospitalId, patientId: wardPatient.patientId, patientName: wardPatient.name, patientNumber: 'DEMO-' + wardPatient.patientId,
    appointmentId: stayFixture.appointmentId, wardId: stayFixture.wardId, roomId: stayFixture.roomId, bedId: stayFixture.bedId, chargePerDay: stayFixture.rate,
    canDischarge: !closed, billableDays: closed ? 1 : null, roomChargeTotal: closed ? stayFixture.rate : null });
  expect(Number.isFinite(Date.parse(stay.admittedAt))).toBe(true);
  if (closed) expect(Date.parse(stay.dischargedAt)).toBeGreaterThan(Date.parse(stay.admittedAt));
  else expect(stay.dischargedAt).toBeNull();
}
function assertWardInvoice(invoice, status, total) {
  expect(uuid(invoice.id)).toBe(true);
  expect(invoice).toMatchObject({ hospitalId: wardPatient.hospitalId, patientId: wardPatient.patientId, patientName: wardPatient.name, appointmentId: stayFixture.appointmentId,
    currency: 'INR', status, total, outstanding: status === 'ISSUED' ? total : '0.00' });
}
function assertWardInvoiceLines(invoice, stayId) {
  const { items } = invoice;
  expect(items).toHaveLength(stayId ? 2 : 1);
  expect(items.find(i => i.source === 'CONSULTATION')).toMatchObject({ sourceId: stayFixture.appointmentId, quantity: 1, unitPrice: '500.00', amount: '500.00' });
  if (stayId) expect(items.find(i => i.source === 'ROOM')).toMatchObject({ sourceId: stayId, quantity: 1, unitPrice: stayFixture.rate, amount: stayFixture.rate });
}
async function openWardInvoice(page, invoice) {
  const main = page.locator('main#main-content');
  const row = main.getByRole('region', { name: 'Invoice directory', exact: true }).getByRole('row').filter({ hasText: invoice.invoiceNumber });
  await expect(row).toHaveCount(1);
  await expect(row.getByText(invoice.status === 'DRAFT' ? 'Draft' : 'Unpaid', { exact: true })).toBeVisible();
  const detail = bookingRead(page, `/invoices/${invoice.id}`);
  await row.getByRole('button', { name: 'View invoice', exact: true }).click();
  const data = await bookingData(detail);
  expect(data.id).toBe(invoice.id);
  await expect(main.getByRole('heading', { name: 'Invoice details', exact: true })).toBeVisible();
  return data;
}
if (ward) {
  test.describe.configure({ mode: 'serial' });
  test(wardStartTitle, async ({ page, context, boundary }) => {
    await login(page, wardDoctor, boundary);
    await reloadDashboard(page, context, wardDoctor);
    await openLabVisit(page, 'CONFIRMED', 0, stayFixture, wardPatient, wardDoctor);
    await advanceLabVisit(page, 'Start encounter', 'IN_PROGRESS', 1, stayFixture, wardPatient, wardDoctor);
    console.log('PASS treating doctor started the confirmed encounter for admission');
    await logout(page, context, boundary);
  });
  test(wardDraftTitle, async ({ page, context, boundary }) => {
    await login(page, wardAccountant, boundary);
    await reloadDashboard(page, context, wardAccountant);
    expect(await readBillList(page, '/billing')).toEqual([]);
    const main = page.locator('main#main-content');
    const eligible = bookingRead(page, '/invoices', { view: 'eligible-visits' });
    await main.getByRole('button', { name: 'Create Invoice', exact: true }).click();
    const visits = await bookingData(eligible);
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatchObject({ id: stayFixture.appointmentId, hospitalId: wardPatient.hospitalId, patientId: wardPatient.patientId, patientName: wardPatient.name, doctorName: wardDoctor.name, status: 'IN_PROGRESS', consultationFee: '500.00' });
    await expect(main.getByRole('heading', { name: 'Create draft invoice', exact: true })).toBeVisible();
    await main.getByRole('region', { name: 'Eligible consultations', exact: true }).getByRole('button', { name: 'Select visit', exact: true }).click();
    const created = apiResponse(page, '/invoices', 'POST');
    await main.getByRole('button', { name: 'Confirm draft creation', exact: true }).click();
    const invoice = await labMutation(created, 201);
    assertWardInvoice(invoice, 'DRAFT', '500.00');
    assertWardInvoiceLines(invoice, null);
    await expect(main.getByRole('heading', { name: 'Invoice details', exact: true })).toBeVisible();
    await expect(main.getByText('No unbilled room charges', { exact: true })).toBeVisible();
    console.log('PASS accountant created exact consultation-only draft through real UI');
    await logout(page, context, boundary);
  });
  test(wardNurseTitle, async ({ page, context, boundary }) => {
    await login(page, wardNurse, boundary);
    await reloadDashboard(page, context, wardNurse);
    const main = page.locator('main#main-content');
    const wards = bookingRead(page, '/wards');
    const rooms = bookingRead(page, '/rooms', { wardId: stayFixture.wardId });
    const beds = bookingRead(page, '/beds', { roomId: stayFixture.roomId });
    const empty = bookingRead(page, '/bed-allocations', { bedId: stayFixture.bedId });
    await page.goto('/wards');
    expect(await bookingData(wards)).toMatchObject([{ id: stayFixture.wardId, hospitalId: wardNurse.hospitalId, name: stayFixture.wardName }]);
    expect(await bookingData(rooms)).toMatchObject([{ id: stayFixture.roomId, hospitalId: wardNurse.hospitalId, name: stayFixture.roomName }]);
    expect(await bookingData(beds)).toMatchObject([{ id: stayFixture.bedId, hospitalId: wardNurse.hospitalId, name: stayFixture.bedName, occupiedBeds: 0, chargePerDay: stayFixture.rate }]);
    expect(await bookingData(empty)).toEqual([]);
    const bed = main.getByRole('button', { name: /Fictional Browser Bed/ });
    await expect(bed.getByText('Available', { exact: true })).toBeVisible();
    await expect(main.getByRole('heading', { name: 'Admit patient', exact: true })).toBeVisible();
    const number = main.getByLabel('Patient number', { exact: true });
    const wrong = bookingRead(page, '/bed-allocations/admission-candidate', { bedId: stayFixture.bedId, patientNumber: 'DEMO-NOT-FOUND' });
    await number.fill('DEMO-NOT-FOUND');
    await main.getByRole('button', { name: 'Find patient', exact: true }).click();
    expect((await wrong).status()).toBe(404);
    await expect(main.getByText('No eligible open encounter found for this patient number and bed.', { exact: true })).toBeVisible();
    const patientNumber = 'DEMO-' + wardPatient.patientId;
    await number.fill(patientNumber);
    const candidate = bookingRead(page, '/bed-allocations/admission-candidate', { bedId: stayFixture.bedId, patientNumber });
    await main.getByRole('button', { name: 'Find patient', exact: true }).click();
    expect(await bookingData(candidate)).toEqual({ hospitalId: wardPatient.hospitalId, patientId: wardPatient.patientId, patientName: wardPatient.name, patientNumber, appointmentId: stayFixture.appointmentId, bedId: stayFixture.bedId });
    await expect(main.getByText(`${patientNumber} · Active encounter`, { exact: true })).toBeVisible();
    const admit = apiResponse(page, '/bed-allocations', 'POST');
    const active = bookingRead(page, '/bed-allocations', { bedId: stayFixture.bedId });
    await main.getByRole('button', { name: 'Confirm admission', exact: true }).click();
    const stay = await labMutation(admit, 201);
    assertWardStay(stay, false);
    boundary.bindStay(stay.id);
    expect(await bookingData(active)).toEqual([stay]);
    await expect(bed.getByText('Occupied', { exact: true })).toBeVisible();
    await expect(main.getByText('Saved daily rate: ₹450.50', { exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Confirm admission', exact: true })).toHaveCount(0);
    const care = bookingRead(page, `/medical-records/${wardPatient.patientId}`, { page: '1', limit: '20' });
    await main.getByRole('button', { name: 'Open patient care record', exact: true }).click();
    const timeline = await bookingData(care);
    expect(timeline).toHaveLength(1);
    expect(timeline[0]).toMatchObject({ appointmentId: stayFixture.appointmentId, hospitalId: wardPatient.hospitalId, patientId: wardPatient.patientId, doctorId: wardDoctor.doctorId });
    await expect(main.getByRole('heading', { name: 'Encounter timeline', exact: true })).toBeVisible();
    await main.getByRole('button', { name: 'Close care record', exact: true }).click();
    await expect(main.getByRole('heading', { name: 'Encounter timeline', exact: true })).toHaveCount(0);
    await main.getByRole('button', { name: 'Discharge', exact: true }).click();
    await main.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(main.getByRole('button', { name: 'Confirm discharge', exact: true })).toHaveCount(0);
    await main.getByRole('button', { name: 'Discharge', exact: true }).click();
    const discharge = apiResponse(page, `/bed-allocations/${stay.id}/discharge`, 'POST');
    const history = bookingRead(page, '/bed-allocations', { bedId: stayFixture.bedId });
    await main.getByRole('button', { name: 'Confirm discharge', exact: true }).click();
    const closed = await labMutation(discharge, 201);
    assertWardStay(closed, true);
    expect(closed.id).toBe(stay.id);
    expect(closed.admittedAt).toBe(stay.admittedAt);
    expect(await bookingData(history)).toEqual([closed]);
    await expect(bed.getByText('Available', { exact: true })).toBeVisible();
    await expect(main.getByText('Room charges: ₹450.50 (1 day)', { exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Open patient care record', exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Discharge', exact: true })).toHaveCount(0);
    const past = bookingRead(page, '/bed-allocations', { bedId: stayFixture.bedId, active: 'false' });
    await main.getByLabel('Allocation history filter', { exact: true }).selectOption('past');
    expect(await bookingData(past)).toEqual([closed]);
    await expect(main.getByText('Room charges: ₹450.50 (1 day)', { exact: true })).toBeVisible();
    console.log('PASS assigned nurse admitted exact patient, read live ward care, discharged once and retained saved room charge');
    await logout(page, context, boundary);
  });
  test(wardCompleteTitle, async ({ page, context, boundary }) => {
    await login(page, wardDoctor, boundary);
    await reloadDashboard(page, context, wardDoctor);
    await openLabVisit(page, 'IN_PROGRESS', 1, stayFixture, wardPatient, wardDoctor);
    await advanceLabVisit(page, 'Complete encounter', 'COMPLETED', 2, stayFixture, wardPatient, wardDoctor);
    console.log('PASS doctor completed encounter after discharge');
    await logout(page, context, boundary);
  });
  test(wardBillTitle, async ({ page, context, boundary }) => {
    await login(page, wardAccountant, boundary);
    await reloadDashboard(page, context, wardAccountant);
    const invoices = await readBillList(page, '/billing');
    expect(invoices).toHaveLength(1);
    const invoice = invoices[0];
    assertWardInvoice(invoice, 'DRAFT', '500.00');
    boundary.bindWardInvoice(invoice.id);
    const main = page.locator('main#main-content');
    const available = bookingRead(page, '/invoices', { view: 'available-room-charges', invoiceId: invoice.id });
    const detail = await openWardInvoice(page, invoice);
    assertWardInvoice(detail, 'DRAFT', '500.00');
    assertWardInvoiceLines(detail, null);
    const candidates = await bookingData(available);
    expect(candidates).toHaveLength(1);
    const stay = candidates[0];
    expect(uuid(stay.id)).toBe(true);
    expect(stay).toMatchObject({ hospitalId: wardPatient.hospitalId, invoiceId: invoice.id, appointmentId: stayFixture.appointmentId, quantity: 1, unitPrice: stayFixture.rate, amount: stayFixture.rate });
    expect(Date.parse(stay.dischargedAt)).toBeGreaterThan(Date.parse(stay.admittedAt));
    boundary.bindStay(stay.id);
    const charges = main.getByRole('region', { name: 'Eligible room charges', exact: true });
    await expect(charges.getByRole('cell', { name: '₹450.50', exact: true })).toHaveCount(2);
    await charges.getByRole('button', { name: 'Select charge', exact: true }).click();
    await main.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(main.getByRole('button', { name: 'Confirm charge', exact: true })).toHaveCount(0);
    await charges.getByRole('button', { name: 'Select charge', exact: true }).click();
    const add = apiResponse(page, `/invoices/${invoice.id}/items`, 'POST');
    await main.getByRole('button', { name: 'Confirm charge', exact: true }).click();
    const updated = await labMutation(add, 201);
    expect(updated.id).toBe(invoice.id);
    assertWardInvoice(updated, 'DRAFT', stayFixture.total);
    assertWardInvoiceLines(updated, stay.id);
    await expect(main.getByText('No unbilled room charges', { exact: true })).toBeVisible();
    const line = main.getByRole('region', { name: 'Invoice line items', exact: true }).getByRole('row').filter({ hasText: 'Room charge' });
    await expect(line.getByRole('cell', { name: '₹450.50', exact: true })).toHaveCount(2);
    await main.getByLabel('Draft action', { exact: true }).selectOption('finalize');
    const issue = apiResponse(page, `/invoices/${invoice.id}/finalize`, 'POST');
    const persisted = bookingRead(page, `/invoices/${invoice.id}`);
    await main.getByRole('button', { name: 'Confirm issue ₹950.50', exact: true }).click();
    const issued = await labMutation(issue, 201);
    expect(issued.id).toBe(invoice.id);
    assertWardInvoice(issued, 'ISSUED', stayFixture.total);
    assertWardInvoiceLines(issued, stay.id);
    const saved = await bookingData(persisted);
    assertWardInvoice(saved, 'ISSUED', stayFixture.total);
    assertWardInvoiceLines(saved, stay.id);
    await expect(main.getByText('No recorded payments', { exact: true })).toBeVisible();
    console.log('PASS accountant added one frozen room charge and issued the exact 950.50 invoice');
    await logout(page, context, boundary);
  });
  test(wardPatientTitle, async ({ page, context, boundary }) => {
    await login(page, wardPatient, boundary);
    await reloadDashboard(page, context, wardPatient);
    const rows = await readBillList(page, '/portal?tab=billing');
    expect(rows).toHaveLength(1);
    assertWardInvoice(rows[0], 'ISSUED', stayFixture.total);
    const main = page.locator('main#main-content');
    const ledger = bookingRead(page, `/invoices/${rows[0].id}/payments`);
    const detail = await openWardInvoice(page, rows[0]);
    assertWardInvoice(detail, 'ISSUED', stayFixture.total);
    const room = detail.items.find(i => i.source === 'ROOM');
    expect(uuid(room?.sourceId)).toBe(true);
    assertWardInvoiceLines(detail, room.sourceId);
    expect(await bookingData(ledger)).toEqual([]);
    await expect(main.getByRole('region', { name: 'Invoice line items', exact: true }).getByRole('row').filter({ hasText: 'Room charge' }).getByRole('cell', { name: '₹450.50', exact: true })).toHaveCount(2);
    await expect(main.getByLabel('Draft action', { exact: true })).toHaveCount(0);
    await expect(main.getByText('No recorded payments', { exact: true })).toBeVisible();
    console.log('PASS patient reads exact issued consultation and room charges with no payment recorded');
    await logout(page, context, boundary);
  });
}
