require('reflect-metadata');
const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { RequestMethod } = require('@nestjs/common');
const { ExpressAdapter } = require('@nestjs/platform-express');
const supertest = require('supertest');
const helmet = require('helmet');
const { AppModule } = require('../dist/app.module.js');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { apiDocumentation } = require('../dist/openapi/serve.js');
const spec = JSON.parse(fs.readFileSync(path.join(__dirname, '../dist/openapi/document.json'), 'utf8'));
const documented = new Map(Object.entries(spec.paths).flatMap(([p, methods]) => Object.entries(methods).map(([m, op]) => [`${m.toUpperCase()} ${p.replace(/\{(\w+)\}/g, ':$1')}`, op])));

test('OpenAPI covers every compiled registered REST operation, access policy and success status', () => {
  const controllers = [...Reflect.getMetadata('controllers', AppModule), ...AppModule.withAuth({}).controllers];
  const routes = new Set();
  for (const C of controllers) for (const name of Object.getOwnPropertyNames(C.prototype)) {
    const handler = C.prototype[name];
    const method = Reflect.getMetadata('method', handler);
    if (method === undefined) continue;
    const p = '/' + [Reflect.getMetadata('path', C), Reflect.getMetadata('path', handler)].map(s => s.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
    const verb = RequestMethod[method];
    const key = `${verb} ${p}`;
    assert.ok(!routes.has(key)); routes.add(key);
    const op = documented.get(key);
    assert.ok(op, `Missing ${key}`);
    const access = Reflect.getMetadata('medcore:route-access', handler);
    if (access.kind === 'role') {
      assert.equal(access.permission, key);
      assert.deepEqual(op.security, [{ bearerAuth: [] }]);
      assert.deepEqual(op['x-roles'], ROLES.filter(role => roleGrants(role, true).includes(key)));
    } else assert.equal(op['x-roles'], undefined);
    const status = key === 'GET /auth/google/callback' ? 303 : Reflect.getMetadata('__httpCode__', handler) ?? (verb === 'POST' ? 201 : 200);
    assert.ok(op.responses[status], `${key}: wrong success status`);
    if (verb !== 'GET' && !p.startsWith('/payments/webhook/')) assert.ok(op.parameters.some(p => p.name === 'X-CSRF-Token' && p.required));
    for (const [, param] of p.matchAll(/:(\w+)/g)) assert.ok(op.parameters.some(p => p.name === param && p.in === 'path' && p.required));
  }
  assert.equal(routes.size, 130);
  assert.equal(documented.size, routes.size);
  assert.equal([...documented.values()].filter(op => op['x-roles']).length, 114);
  assert.equal(new Set([...documented.values()].map(op => op.operationId)).size, routes.size);
  assert.equal(spec.openapi, '3.1.0');
  const inspect = o => { if (o && typeof o === 'object') { if (o.$ref) assert.ok(Object.hasOwn(spec.components.schemas, o.$ref.split('/').pop()), `Broken ref ${o.$ref}`); for (const v of Object.values(o)) inspect(v); } };
  inspect(spec);
  assert.ok(documented.get('GET /lab-orders/:id/report').parameters.some(p => p.name === 'attachmentId'));
  assert.ok(documented.get('POST /medical-records/:id/attachments').requestBody.content['multipart/form-data']);
  assert.ok(documented.get('GET /prescriptions/:id/pdf').responses[200].content['application/pdf']);
});

function server(mode, enabled) {
  const app = new ExpressAdapter().getInstance();
  app.use(helmet());
  const docs = apiDocumentation(mode, enabled);
  if (docs) app.use(docs);
  app.use((_req, res) => res.status(404).end());
  return supertest(app);
}
test('Swagger serves only local read-only docs assets and does not intercept resource routes', async () => {
  const api = server('development');
  const html = await api.get('/api/docs').expect(200).expect('Content-Type', /text\/html/).expect('Cache-Control', 'no-store');
  assert.match(html.text, /swagger-ui-bundle\.js/);
  assert.doesNotMatch(html.text, /https?:\/\//);
  assert.match(html.headers['content-security-policy'], /script-src 'self'/);
  await api.get('/api/docs/').expect(308).expect('Location', '/api/docs');
  const json = await api.get('/api/docs-json').expect(200).expect('Content-Type', /application\/json/);
  assert.equal(Object.keys(json.body.paths).length, Object.keys(spec.paths).length);
  assert.deepEqual(json.body.servers, [{url:'/'}]);
  const js = await api.get('/api/docs-assets/init.js').expect(200);
  assert.match(js.text, /supportedSubmitMethods: \[\]/);
  assert.match(js.text, /validatorUrl: null/);
  assert.match(js.text, /persistAuthorization: false/);
  await api.get('/api/docs-assets/swagger-ui.css').expect(200);
  await api.get('/api/docs-assets/swagger-ui-bundle.js').expect(200);
  await api.head('/api/docs-json').expect(200);
  await api.post('/api/docs').expect(404);
  await api.get('/api/docs-assets/package.json').expect(404);
  await api.get('/auth/me').expect(404);
  await api.get('/api/docs-assets/anything').expect(404);
});
test('Production docs are disabled unless explicitly enabled; disabled development also fails closed', async () => {
  assert.throws(() => apiDocumentation('production', 'yes'), /Invalid MEDCORE_API_DOCS/);
  for (const [mode, flag] of [['production', undefined], ['development', 'false'], ['test', undefined]]) {
    await server(mode, flag).get('/api/docs').expect(404);
    await server(mode, flag).get('/api/docs-json').expect(404);
  }
  const prod = server('production', 'true');
  await prod.get('/api/docs').expect(200);
  const res = await prod.get('/api/docs-json').expect(200);
  assert.deepEqual(res.body.servers, [{url:'/api'}]);
});
