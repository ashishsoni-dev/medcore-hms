require('reflect-metadata');
const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { RequestMethod } = require('@nestjs/common');
const { Reflector, APP_GUARD } = require('@nestjs/core');
const { randomBytes } = require('node:crypto');
const { AppModule } = require('../dist/app.module.js');
const { AuthRuntime } = require('../dist/auth/auth-runtime.js');
const { RolesGuard, Roles } = require('../dist/auth/roles.guard.js');
const { AuthHttpError, CsrfPolicy } = require('../dist/auth/http-policy.js');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');

// Fixed fictional identifiers; no connections, actual accounts, browser or provider IO.
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const hospital = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const token = 'fictional.bearer.shape'; // Passport only checks shape here; crypto is tested separately.
const origin = 'http://127.0.0.1:3000';
const config = { mode: 'development', allowedOrigin: origin, jwtSecret: randomBytes(32), challengeSecret: randomBytes(32), csrfSecret: randomBytes(32) };
const forbiddenIO = () => { throw new Error('Unexpected resource or external IO'); };
function request(route, authenticated = true) {
  const [method, template] = route.split(' ');
  const path = template.replace(/:\w+/g, id);
  return { method, path, originalUrl: path, headers: authenticated ? { authorization: `Bearer ${token}` } : {}, socket: { remoteAddress: '127.0.0.1' }, authContext: { ip: '127.0.0.1', requestId: id } };
}
function response() {
  const headers = {};
  return { headers, setHeader(name, value) { headers[name.toLowerCase()] = value; }, redirect(status, url) { this.redirected = { status, url }; } };
}
function actor(role, senior = false) {
  return { id, name: 'Fictional Test Account', email: 'fixture@example.invalid', role, hospitalId: role === 'SUPER_ADMIN' ? null : hospital, active: true, emailVerified: true, phoneVerified: false, permissions: roleGrants(role, senior), ...(role === 'DOCTOR' ? { doctorId: id } : {}), ...(role === 'PATIENT' ? { patientId: id } : {}) };
}
function runtime(accounts = {}) {
  return { config, accounts: { me: forbiddenIO, authorized: forbiddenIO, ...accounts }, csrf: new CsrfPolicy(config), db: { $transaction: forbiddenIO }, redis: { eval: forbiddenIO }, gateways: {}, demoPayments: true, google: null, googlePassport: null, delivery: { ensureAvailable: forbiddenIO, send: forbiddenIO } };
}
const moduleDefinition = AppModule.withAuth(runtime());
const controllers = [...Reflect.getMetadata('controllers', AppModule), ...moduleDefinition.controllers];
const classes = new Map(controllers.map(C => [C.name, C]));
const routes = new Map();
const reflector = new Reflector();
for (const C of controllers) {
  for (const name of Object.getOwnPropertyNames(C.prototype)) {
    if (name === 'constructor') continue;
    const handler = C.prototype[name];
    const method = Reflect.getMetadata('method', handler);
    if (method === undefined) continue;
    const prefix = Reflect.getMetadata('path', C);
    const suffix = Reflect.getMetadata('path', handler);
    assert.equal(typeof prefix, 'string');
    assert.equal(typeof suffix, 'string');
    const path = '/' + [prefix, suffix].map(p => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
    const route = `${RequestMethod[method]} ${path}`;
    assert.ok(!routes.has(route), `Duplicate route ${route}`);
    routes.set(route, { C, name, handler, access: reflector.get('medcore:route-access', handler) });
  }
}
const flowRoutes = [
  'GET /health', 'GET /csrf', 'GET /hospitals/public', 'GET /auth/google', 'POST /auth/google',
  'GET /auth/google/callback', 'POST /auth/register', 'POST /auth/login', 'POST /auth/refresh',
  'POST /auth/forgot-password', 'POST /auth/reset-password', 'POST /auth/verify-email',
  'POST /auth/verify-phone', 'POST /auth/logout', 'POST /payments/webhook/stripe', 'POST /payments/webhook/razorpay',
];
const permissionSet = [...new Set(ROLES.flatMap(role => roleGrants(role, true)).filter(p => p !== 'lab:approve'))].sort();
const rejectsStatus = (work, status, route) => assert.rejects(async () => work(), e => e instanceof AuthHttpError && e.status === status, `${route}: expected ${status}`);
function context(handler, req) {
  return { getHandler: () => handler, switchToHttp: () => ({ getRequest: () => req, getResponse: () => response() }) };
}

test('registered Nest routes exactly match the approved RBAC inventory and reviewed public flows', () => {
  assert.ok(moduleDefinition.providers.some(p => p.provide === APP_GUARD && p.useClass === RolesGuard));
  const protectedRoutes = [], flows = [];
  for (const [route, { access }] of routes) {
    assert.ok(access, `${route} has no explicit access policy`);
    if (access.kind === 'flow') flows.push(route);
    else { assert.equal(access.kind, 'role'); assert.equal(access.permission, route); protectedRoutes.push(route); }
  }
  assert.deepEqual(protectedRoutes.sort(), permissionSet);
  assert.deepEqual(flows.sort(), [...flowRoutes].sort());
  assert.equal(protectedRoutes.length, 114);
  assert.throws(() => Roles('GET /unclassified-test'), /Unknown route permission/);
});

test('real Passport and global guard deny absent credentials, stale accounts and missing permissions for every registered resource route', async () => {
  let profile = null, calls = 0;
  const guard = new RolesGuard(runtime({ me: async value => { assert.equal(value, token); calls++; return profile; } }), reflector);
  const variants = [...ROLES.map(role => actor(role)), actor('LAB_TECHNICIAN', true)];
  for (const route of permissionSet) {
    const { handler } = routes.get(route);
    const before = calls;
    await rejectsStatus(() => guard.canActivate(context(handler, request(route, false))), 401, route);
    assert.equal(calls, before, `${route}: missing bearer must not look up account`);
    profile = null;
    await rejectsStatus(() => guard.canActivate(context(handler, request(route))), 401, route);
    for (const user of variants) {
      profile = user;
      if (user.permissions.includes(route)) {
        assert.equal(await guard.canActivate(context(handler, request(route))), true, route);
        profile = { ...user, permissions: user.permissions.filter(p => p !== route) };
        await rejectsStatus(() => guard.canActivate(context(handler, request(route))), 403, route);
      } else await rejectsStatus(() => guard.canActivate(context(handler, request(route))), 403, route);
    }
  }
  const before = calls;
  for (const route of flowRoutes) assert.equal(await guard.canActivate(context(routes.get(route).handler, request(route, false))), true, route);
  await rejectsStatus(() => guard.canActivate(context(() => {}, request('GET /unknown'))), 403, 'unclassified handler');
  assert.equal(calls, before, 'Flow and unclassified handlers do not invoke Passport');
});

// Each fixture specifies its controller argument order (P=path ID, Q=query,
// B=body, F=file, R=request) and its exact expected response. A null body is
// invalid; routes that defer body validation must deny the session first.
const boundaryCases = [
  ['GET /analytics/revenue', 'QR', 400],
  ['GET /analytics/operations', 'QR', 400],
  ['GET /appointments', 'QR', 401],
  ['GET /appointments/:id', 'PQR', 401],
  ['POST /appointments', 'BR', 400],
  ['POST /appointments/emergency', 'BR', 400],
  ['PATCH /appointments/:id/reschedule', 'PBR', 400],
  ['PATCH /appointments/:id/status', 'PBR', 400],
  ['POST /appointments/:id/cancel', 'PBR', 400],
  ['DELETE /appointments/:id', 'PBR', 400],
  ['GET /audit-logs', 'QR', 401],
  ['GET /dashboard', 'QR', 401],
  ['GET /auth/me', 'R', 401],
  ['GET /users/:id', 'PR', 401],
  ['GET /invoices/:id/pdf', 'PQR', 401],
  ['GET /payments/:id/receipt', 'PQR', 401],
  ['GET /insurance-claims', 'QR', 401],
  ['GET /insurance-claims/me', 'QR', 401],
  ['POST /insurance-claims', 'BR', 401],
  ['PATCH /insurance-claims/:id', 'PBR', 401],
  ['GET /payments/reconciliation', 'QR', 401],
  ['POST /insurance-claims/:id/attachments', 'PFBQR', 400],
  ['GET /insurance-claims/:id/attachments', 'PQR', 401],
  ['POST /payments/:id/reconcile', 'PBR', 401],
  ['GET /invoices', 'QR', 401],
  ['GET /invoices/:id', 'PR', 401],
  ['POST /invoices', 'BR', 400],
  ['POST /invoices/:id/items', 'PBR', 400],
  ['POST /invoices/:id/finalize', 'PBR', 400],
  ['DELETE /invoices/:id/items/:itemId', 'PPBR', 400],
  ['GET /invoices/:id/payments', 'PQR', 401],
  ['POST /invoices/:id/checkout', 'PBR', 400],
  ['POST /invoices/:id/cash-payments', 'PBR', 401],
  ['GET /departments/bookable', 'QR', 401],
  ['GET /hospitals/:id/departments', 'PQR', 401],
  ['POST /hospitals/:id/departments', 'PBR', 400],
  ['PATCH /departments/:id', 'PBR', 400],
  ['GET /doctors', 'QR', 401],
  ['GET /doctors/:id/slots', 'PQR', 400],
  ['GET /doctors/:id/availability', 'PQR', 401],
  ['PUT /doctors/:id/availability', 'PBR', 400],
  ['POST /doctors', 'BR', 400],
  ['PATCH /doctors/:id', 'PBR', 400],
  ['GET /hospitals', 'QR', 401],
  ['POST /hospitals', 'BR', 400],
  ['GET /hospitals/:id', 'PQR', 401],
  ['POST /hospitals/:id/admins', 'PBR', 400],
  ['PATCH /hospitals/:id/admins/:adminId', 'PPBR', 400],
  ['PATCH /hospitals/:id', 'PBR', 400],
  ['PATCH /hospitals/:id/status', 'PBR', 400],
  ['GET /hospitals/:id/subscriptions', 'PQR', 401],
  ['POST /hospitals/:id/subscriptions', 'PBR', 401],
  ['PATCH /subscriptions/:id', 'PBR', 401],
  ['GET /lab-tests', 'QR', 401],
  ['POST /lab-tests', 'BR', 401],
  ['PATCH /lab-tests/:id', 'PBR', 401],
  ['GET /lab-orders', 'QR', 401],
  ['POST /lab-orders', 'BR', 401],
  ['POST /lab-orders/:id/collect', 'PBR', 401],
  ['PATCH /lab-orders/:id/status', 'PBR', 401],
  ['PATCH /lab-orders/:id/result', 'PBR', 401],
  ['POST /lab-orders/:id/attachments', 'PFBQR', 400],
  ['GET /lab-orders/:id/report', 'PQR', 401],
  ['POST /lab-orders/:id/review', 'PBR', 401],
  ['GET /attachments/:id', 'PQR', 401],
  ['GET /medical-records/:patientId', 'PQR', 401],
  ['POST /medical-records', 'BR', 400],
  ['POST /medical-records/:id/notes', 'PBR', 400],
  ['POST /medical-records/:id/vitals', 'PBR', 400],
  ['POST /medical-records/:id/medication-notes', 'PBR', 400],
  ['POST /medical-records/:id/history', 'PBR', 400],
  ['POST /medical-records/:id/attachments', 'PFBR', 400],
  ['POST /medical-records/:id/release', 'PBR', 400],
  ['GET /notifications/me', 'QR', 401],
  ['GET /notifications/:id/record', 'PQR', 401],
  ['GET /notifications/:id', 'PQR', 401],
  ['POST /notifications/read-all', 'BR', 401],
  ['PATCH /notifications/:id', 'PBR', 401],
  ['GET /patients', 'QR', 401],
  ['GET /patients/:id', 'PR', 401],
  ['POST /patients', 'BR', 400],
  ['PATCH /patients/:id', 'PBR', 400],
  ['DELETE /patients/:id', 'PBR', 400],
  ['POST /medicines', 'BR', 401],
  ['PATCH /medicines/:id', 'PBR', 401],
  ['GET /medicine-batches', 'QR', 401],
  ['POST /medicine-batches', 'BR', 401],
  ['POST /medicine-batches/:id/adjust', 'PBR', 401],
  ['POST /medicine-batches/:id/quarantine', 'PBR', 401],
  ['GET /stock-movements', 'QR', 401],
  ['POST /prescriptions/:id/verify', 'PBR', 401],
  ['POST /prescriptions/:id/dispense', 'PBR', 401],
  ['GET /medicines', 'QR', 401],
  ['GET /prescriptions', 'QR', 401],
  ['GET /prescriptions/:id/pdf', 'PQR', 401],
  ['POST /prescriptions', 'BR', 400],
  ['POST /doctors/:id/signature', 'PFBR', 400],
  ['GET /search', 'QR', 400],
  ['GET /staff', 'QR', 401],
  ['POST /staff', 'BR', 400],
  ['PATCH /staff/:id', 'PBR', 400],
  ['GET /bed-allocations', 'QR', 401],
  ['GET /bed-allocations/admission-candidate', 'QR', 400],
  ['POST /bed-allocations', 'BR', 400],
  ['POST /bed-allocations/:id/discharge', 'PBR', 400],
  ['GET /wards', 'QR', 401],
  ['POST /wards', 'BR', 400],
  ['PATCH /wards/:id', 'PBR', 400],
  ['GET /rooms', 'QR', 401],
  ['POST /rooms', 'BR', 400],
  ['PATCH /rooms/:id', 'PBR', 400],
  ['GET /beds', 'QR', 401],
  ['POST /beds', 'BR', 400],
  ['PATCH /beds/:id', 'PBR', 400],
];
function invoke(route, pattern, rt, overrides = {}) {
  const { C, name } = routes.get(route);
  const values = { P: id, Q: {}, B: null, F: null, R: request(route), ...overrides };
  return new C(rt)[name](...[...pattern].map(key => values[key]));
}
function deniedRuntime(route, revoked) {
  let calls = 0;
  const role = ROLES.find(r => roleGrants(r, true).includes(route));
  assert.ok(role, route);
  const rt = runtime({ authorized: async (value, work) => {
    assert.equal(value, token, route); calls++;
    if (!revoked) return null;
    // A formerly allowed account has lost this exact grant in the live transaction.
    const profile = actor(role, true);
    profile.permissions = profile.permissions.filter(p => p !== route);
    return work({ $queryRaw: forbiddenIO, $executeRaw: forbiddenIO }, { profile });
  } });
  return { rt, calls: () => calls };
}

test('all protected controllers reject malformed input or an expired session without resource IO', async () => {
  assert.deepEqual(boundaryCases.map(row => row[0]).sort(), permissionSet);
  for (const [route, pattern, status] of boundaryCases) {
    const denied = deniedRuntime(route, false);
    await rejectsStatus(() => invoke(route, pattern, denied.rt), status, route);
    assert.equal(denied.calls(), status === 401 ? 1 : 0, route);
    if (status === 401) {
      const revoked = deniedRuntime(route, true);
      await rejectsStatus(() => invoke(route, pattern, revoked.rt), 403, route);
      assert.equal(revoked.calls(), 1, route);
    }
  }
});

const dated = { from: '2026-12-14', to: '2026-12-14' };
const validInputs = [
  ['GET /analytics/revenue', { Q: dated }], ['GET /analytics/operations', { Q: dated }],
  ['POST /appointments', { B: { doctorId: id, departmentId: id, slotId: id } }],
  ['POST /appointments/emergency', { B: { patientId: id, doctorId: id, departmentId: id, reason: 'Fictional visit' } }],
  ['PATCH /appointments/:id/reschedule', { B: { version: 0, slotId: id } }],
  ['PATCH /appointments/:id/status', { B: { version: 0, status: 'CONFIRMED' } }],
  ['POST /appointments/:id/cancel', { B: { version: 0 } }], ['DELETE /appointments/:id', { B: { version: 0 } }],
  ['POST /invoices', { B: { appointmentId: id } }],
  ['POST /invoices/:id/items', { B: { source: 'ROOM', sourceId: id, quantity: 1 } }],
  ['POST /invoices/:id/finalize', { B: { confirmed: true, expectedTotal: '500.00' } }],
  ['DELETE /invoices/:id/items/:itemId', { B: {} }],
  ['POST /invoices/:id/checkout', { B: { simulation: true, method: 'STRIPE', expectedOutstanding: '500.00', idempotencyKey: id, confirmed: true } }],
  ['GET /doctors/:id/slots', { Q: dated }],
  ['POST /medical-records', { B: { appointmentId: id } }],
  ['POST /medical-records/:id/notes', { B: { confirmedDiagnosis: 'Fictional note' } }],
  ['POST /medical-records/:id/vitals', { B: { systolic: 120, diastolic: 80 } }],
  ['POST /medical-records/:id/medication-notes', { B: { medicineName: 'Fictional medicine', dose: 'One unit', administeredAt: '2026-12-14T08:00:00.000Z' } }],
  ['POST /medical-records/:id/release', { B: { confirm: true } }],
  ['GET /search', { Q: { type: 'PATIENT', search: 'Fictional' } }],
  ['GET /bed-allocations/admission-candidate', { Q: { bedId: id, patientNumber: 'TEST-001' } }],
  ['POST /bed-allocations', { B: { bedId: id, patientId: id, appointmentId: id } }],
  ['POST /bed-allocations/:id/discharge', { B: { confirm: true } }],
  ['POST /lab-orders/:id/attachments', { F: { originalname: 'fixture.pdf' }, B: {} }],
  ['POST /insurance-claims/:id/attachments', { F: { originalname: 'fixture.pdf' }, B: {} }],
];
test('valid clinical, payment and upload request shapes still deny expired sessions and revoked grants', async () => {
  for (const [route, overrides] of validInputs) {
    const [, pattern] = boundaryCases.find(row => row[0] === route);
    for (const revoked of [false, true]) {
      const denied = deniedRuntime(route, revoked);
      await rejectsStatus(() => invoke(route, pattern, denied.rt, overrides), revoked ? 403 : 401, route);
      assert.equal(denied.calls(), 1, route);
    }
  }
});

test('public auth controller issues CSRF only to the exact origin or same-origin browser fetch and reports disabled Google without external requests', async () => {
  const auth = new (classes.get('AuthController'))(runtime());
  const req = request('GET /csrf', false), res = response();
  await rejectsStatus(() => auth.csrf(req, res), 403, 'missing origin');
  req.headers.origin = 'https://untrusted.example.invalid';
  await rejectsStatus(() => auth.csrf(req, res), 403, 'foreign origin');
  Object.assign(req.headers, { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' });
  await rejectsStatus(() => auth.csrf(req, res), 403, 'foreign origin with metadata');
  req.headers.origin = 'null';
  await rejectsStatus(() => auth.csrf(req, res), 403, 'null origin');
  delete req.headers.origin;
  for (const site of ['cross-site', 'same-site', 'none']) {
    req.headers['sec-fetch-site'] = site;
    await rejectsStatus(() => auth.csrf(req, res), 403, site);
  }
  req.headers['sec-fetch-site'] = 'same-origin';
  req.headers['sec-fetch-mode'] = 'navigate';
  await rejectsStatus(() => auth.csrf(req, res), 403, 'navigation');
  req.headers['sec-fetch-mode'] = 'cors';
  assert.equal(auth.csrf(req, res).success, true);
  req.headers.origin = origin;
  const result = auth.csrf(req, res);
  assert.equal(result.success, true);
  assert.match(result.data.csrfToken, /^c1\./);
  assert.match(res.headers['set-cookie'][0], /^medcore_csrf=/);
  assert.deepEqual(auth.googleStatus().data, { enabled: false });
  await rejectsStatus(() => auth.google({ action: 'start' }, req, res), 503, 'disabled OAuth');
  await auth.googleCallback(req, res);
  assert.deepEqual(res.redirected, { status: 303, url: `${origin}/login?reason=google-failed` });
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.deepEqual(new (classes.get('HealthController'))().check(), { status: 'ok', service: 'medcore-api' });
});

test('login, refresh and logout controller boundaries never return refresh credentials in response data', async () => {
  const user = actor('PATIENT');
  const refreshToken = 'fictional.refresh.cookie', accessToken = token;
  const grant = { refreshToken, accessToken, session: { expiresAtMs: Date.now() + 600000 } };
  let calls = 0;
  const rt = runtime({ login: async (email, password) => {
    calls++; assert.equal(email, user.email); assert.equal(password, 'Fictional!123');
    return { status: 'authenticated', user, grant };
  }, refresh: async value => { calls++; assert.equal(value, refreshToken); return { user, grant }; },
  logout: async (value, bearer) => { calls++; assert.equal(value, refreshToken); assert.equal(bearer, accessToken); } });
  const auth = new (classes.get('AuthController'))(rt);
  const req = request('POST /auth/login'), res = response();
  const body = { email: user.email, password: 'Fictional!123' };
  await rejectsStatus(() => auth.login({ ...body, role: 'SUPER_ADMIN' }, req, res), 400, 'role injection');
  const login = await auth.login(body, req, res);
  assert.equal(login.data.status, 'AUTHENTICATED');
  assert.equal(login.data.session.accessToken, accessToken);
  assert.ok(!JSON.stringify(login).includes(refreshToken));
  assert.match(res.headers['set-cookie'][0], /^medcore_refresh=fictional\.refresh\.cookie;/);
  assert.match(res.headers['set-cookie'][0], /HttpOnly/);
  req.headers.cookie = `medcore_refresh=${refreshToken}`;
  await rejectsStatus(() => auth.login(body, req, res), 409, 'existing cookie');
  const rotated = await auth.refresh({}, req, res);
  assert.equal(rotated.data.accessToken, accessToken);
  assert.ok(!JSON.stringify(rotated).includes(refreshToken));
  await auth.logout({}, req, res);
  assert.ok(res.headers['set-cookie'].every(cookie => cookie.includes('Max-Age=0')));
  assert.equal(calls, 3);
  rt.accounts.refresh = async () => null;
  await rejectsStatus(() => auth.refresh({}, req, res), 401, 'invalid refresh');
  assert.match(res.headers['set-cookie'][0], /Max-Age=0/);
});

test('runtime lifecycle closes its injected resources and public webhook handlers reject browser credentials', async () => {
  let closed = 0;
  const rt = new AuthRuntime(config, { $transaction: forbiddenIO }, { eval: forbiddenIO }, 'unused', async () => { closed++; });
  assert.equal(rt.google, null);
  assert.equal(rt.googlePassport, null);
  assert.equal(rt.demoPayments, false);
  await rt.onModuleDestroy();
  assert.equal(closed, 1);
  const webhooks = new (classes.get('GatewayWebhooksController'))(runtime());
  for (const name of ['stripe', 'razorpay']) {
    const req = request(`POST /payments/webhook/${name}`);
    req.rawHeaders = ['Authorization', `Bearer ${token}`];
    await rejectsStatus(() => webhooks[name](req, Buffer.from('{}')), 403, name);
  }
});
