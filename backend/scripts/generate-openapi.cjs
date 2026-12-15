// Generate a local OpenAPI reference from the registered route source and shared wire types.
// No database, environment secrets, network or application bootstrap is needed.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const src = path.join(root, 'backend/src');
const contracts = path.join(root, 'packages/types/src/contracts.ts');
const program = ts.createProgram([contracts], { target: ts.ScriptTarget.ES2022, strict: true, noEmit: true, skipLibCheck: true, types: [] });
const errors = ts.getPreEmitDiagnostics(program);
assert.equal(errors.length, 0, ts.formatDiagnosticsWithColorAndContext(errors, { getCurrentDirectory: () => root, getCanonicalFileName: f => f, getNewLine: () => '\n' }));
const checker = program.getTypeChecker();
const declaration = program.getSourceFile(contracts).statements.find(n => ts.isInterfaceDeclaration(n) && n.name.text === 'ApiContracts');
const contractType = checker.getTypeAtLocation(declaration);
const schemas = {};
const references = new Map();
const flags = ts.TypeFlags;
const of = (symbol, location = declaration) => checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration || symbol.declarations?.[0] || location);
const prop = (type, name) => { const s = type.getProperty(name); return s && of(s); };
const optional = s => !!(s.flags & ts.SymbolFlags.Optional);
const defined = t => (t.isUnion() ? t.types : [t]).filter(p => !(p.flags & flags.Undefined));
const typeName = t => t.aliasSymbol?.name || t.getSymbol()?.name;
function schema(t) {
  if (!t) throw new Error('Missing schema type');
  if (t.isUnion()) {
    const parts = defined(t);
    if (!parts.length) return { not: {} };
    if (parts.length === 1) return schema(parts[0]);
    if (parts.every(p => p.flags & flags.StringLiteral)) return { type: 'string', enum: parts.map(p => p.value) };
    if (parts.every(p => p.flags & flags.BooleanLiteral)) return { type: 'boolean' };
    return { anyOf: parts.map(schema) };
  }
  if (t.flags & flags.StringLiteral) return { type: 'string', const: t.value };
  if (t.flags & flags.NumberLiteral) return { type: 'number', const: t.value };
  if (t.flags & flags.BooleanLiteral) return { type: 'boolean', const: t.intrinsicName === 'true' };
  if (t.flags & flags.String) return { type: 'string' };
  if (t.flags & flags.Number) return { type: 'number' };
  if (t.flags & flags.Boolean) return { type: 'boolean' };
  if (t.flags & flags.Null) return { type: 'null' };
  if (t.flags & (flags.Never | flags.Undefined)) return { not: {} };
  if (t.flags & (flags.Any | flags.Unknown)) throw new Error(`Unresolved schema: ${checker.typeToString(t)}`);
  if (checker.isArrayType(t) || checker.isTupleType(t)) {
    const args = checker.getTypeArguments(t);
    return checker.isTupleType(t) ? { type: 'array', prefixItems: args.map(schema), minItems: args.length, maxItems: args.length } : { type: 'array', items: schema(args[0]) };
  }
  if (t.flags & (flags.Object | flags.Intersection)) {
    if (references.has(t)) return { $ref: `#/components/schemas/${references.get(t)}` };
    const label = (typeName(t) || 'Object').replace(/[^A-Za-z0-9_]/g, '').replace(/^__type$/, 'Object');
    const key = `${label}_${references.size + 1}`;
    references.set(t, key);
    const properties = {}, required = [];
    const result = { type: 'object', properties };
    schemas[key] = result;
    for (const s of t.getProperties()) {
      properties[s.name] = schema(of(s));
      if (s.name === 'password' && properties[s.name].type === 'string') properties[s.name].format = 'password';
      if (!optional(s)) required.push(s.name);
    }
    if (required.length) result.required = required;
    const index = checker.getIndexTypeOfType(t, ts.IndexKind.String);
    if (index) result.additionalProperties = index.flags & flags.Never ? false : schema(index);
    return { $ref: `#/components/schemas/${key}` };
  }
  throw new Error(`Unsupported schema type: ${checker.typeToString(t)}`);
}
const parse = f => ts.createSourceFile(f, fs.readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true);
const decorators = n => (ts.getDecorators(n) || []).map(d => d.expression).filter(ts.isCallExpression);
const named = (n, name) => decorators(n).find(d => d.expression.getText() === name);
const literal = (d, fallback = '') => d?.arguments.length ? d.arguments[0].text : fallback;
const methods = ['Get', 'Post', 'Patch', 'Put', 'Delete'];
const files = [];
function walk(dir) { for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const f = path.join(dir, e.name); if (e.isDirectory() && e.name !== 'generated') walk(f); else if (e.isFile() && e.name.endsWith('.controller.ts')) files.push(f); } }
walk(src);
const routes = new Map();
const moduleSource = fs.readFileSync(path.join(src, 'app.module.ts'), 'utf8');
for (const f of files) for (const c of parse(f).statements) {
  if (!ts.isClassDeclaration(c) || !named(c, 'Controller')) continue;
  assert.ok(new RegExp(`\\b${c.name.text}\\b`).test(moduleSource), `Controller not in AppModule: ${c.name.text}`);
  const prefix = literal(named(c, 'Controller'));
  for (const m of c.members) {
    const d = decorators(m).find(x => methods.includes(x.expression.getText()));
    if (!d) continue;
    const method = d.expression.getText().toUpperCase();
    const pathname = '/' + [prefix, literal(d)].map(s => s.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
    const route = `${method} ${pathname}`;
    const role = named(m, 'Roles'), flow = named(m, 'AuthFlow');
    assert.ok(Boolean(role) !== Boolean(flow), `Unclassified route: ${route}`);
    if (role) {
      const arg = role.arguments[0];
      if (ts.isStringLiteral(arg)) assert.equal(arg.text, route);
      else {
        // The compiled controller inventory test checks imported grant constants.
        assert.ok(ts.isIdentifier(arg), `Unsupported role expression: ${route}`);
      }
    }
    assert.ok(!routes.has(route), `Duplicate ${route}`);
    routes.set(route, { method, pathname, role: !!role, status: Number(literal(named(m, 'HttpCode'), method === 'POST' ? '201' : '200')), operationId: `${c.name.text}_${m.name.getText()}` });
  }
}
// Use the exact compiled grants rather than reproducing the permission table.
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const errorSchema = { type: 'object', required: ['success', 'error'], properties: { success: { const: false }, error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' } } } } };
const json = schema => ({ 'application/json': { schema } });
const envelope = data => ({ type: 'object', required: ['success', 'data', 'message'], properties: { success: { const: true }, data, message: { type: 'string' } } });
const string = { type: 'string' };
const google = {
  'GET /auth/google': { content: json(envelope({ type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'] })) },
  'POST /auth/google': { requestBody: { required: true, content: json({ anyOf: ['start','complete','link'].map(action => ({ type: 'object', properties: { action: { const: action }, ...(action === 'link' ? { email: string, password: { type: 'string', format: 'password' } } : {}) }, required: action === 'link' ? ['action','email','password'] : ['action'] })) }) }, content: json(envelope({ type: 'object', description: 'Authorization URL for start/link, or authenticated session for completion.' })) },
  'GET /auth/google/callback': { status: 303, parameters: ['code','state','error'].map(name => ({ name, in: 'query', required: false, schema: string })), redirect: true },
};
const descriptions = {
  'GET /health': 'Public liveness endpoint; not a database readiness assertion.',
  'GET /csrf': 'Requires the configured frontend Origin. Sets an HttpOnly CSRF flow cookie. Obtain a fresh token after signing in.',
  'GET /hospitals/public': 'Public directory of verified hospitals for registration.',
  'POST /auth/register': 'Registers a patient only. Returns an email verification challenge.',
  'POST /auth/login': 'Returns a short-lived bearer session or an email verification challenge. Refresh credential is an HttpOnly cookie.',
  'POST /auth/refresh': 'Requires the refresh cookie and session-bound CSRF proof; rotates the refresh credential.',
  'POST /auth/logout': 'Revokes the authenticated session using a valid refresh cookie or bearer proof.',
  'POST /auth/verify-email': 'Verify or resend a valid email challenge.',
  'POST /auth/verify-phone': 'Request, verify or resend a phone challenge; request requires an authenticated account.',
  'POST /auth/forgot-password': 'Generic recovery acknowledgement; does not disclose account existence.',
  'POST /auth/reset-password': 'Requires a valid single-use recovery or invitation token.',
  'GET /lab-orders/:id/report': 'No query generates the PDF. Set format=detail for JSON details, format=uploads for uploaded document list, or attachmentId for a single download; do not combine these options.',
};
const paths = {};
const contractsSeen = new Set();
for (const [route, r] of [...routes].sort(([a], [b]) => a.localeCompare(b))) {
  const contract = contractType.getProperty(route);
  const special = google[route];
  assert.ok(contract || special, `Missing contract: ${route}`);
  if (contract) contractsSeen.add(route);
  const request = contract && prop(of(contract), 'request');
  const response = contract && prop(of(contract), 'response');
  const parameters = [...r.pathname.matchAll(/:(\w+)/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }));
  const query = request && prop(request, 'query');
  if (query) {
    const branches = defined(query);
    const names = new Set(branches.flatMap(t => t.getProperties().map(s => s.name)));
    const queryOptional = optional(request.getProperty('query'));
    for (const name of names) {
      const present = branches.map(t => t.getProperty(name)).filter(s => s && defined(of(s)).some(t => !(t.flags & flags.Never)));
      if (!present.length) continue;
      const models = [...new Map(present.map(s => { const model = schema(of(s)); return [JSON.stringify(model), model]; })).values()];
      parameters.push({ name, in: 'query', required: !queryOptional && present.length === branches.length && present.every(s => !optional(s)), schema: models.length === 1 ? models[0] : { anyOf: models } });
    }
  }
  const webhook = r.pathname.startsWith('/payments/webhook/');
  const mutation = r.method !== 'GET';
  if (webhook) parameters.push({ name: r.pathname.endsWith('/stripe') ? 'stripe-signature' : 'x-razorpay-signature', in: 'header', required: true, schema: string });
  else if (mutation) parameters.push({ name: 'X-CSRF-Token', in: 'header', required: true, schema: string, description: 'Requires matching CSRF flow cookie and configured frontend Origin.' });
  if (special?.parameters) parameters.push(...special.parameters);
  const roles = ROLES.filter(role => roleGrants(role, true).includes(route));
  if (r.role) assert.ok(roles.length, `Missing role grants: ${route}`);
  const senior = ROLES.some(role => roleGrants(role, true).includes(route) && !roleGrants(role, false).includes(route));
  const description = descriptions[route] || (special ? 'Optional Google OAuth provider flow; unavailable when unconfigured.' : webhook ? 'Provider-signed original JSON bytes. Browser credentials are forbidden. Real provider verification requires configuration.' : 'See the request and response models. Server validation and tenant/resource checks apply.');
  const op = { operationId: r.operationId, tags: [r.pathname.split('/')[1]], summary: route, description: description + (r.role ? ` Allowed roles: ${roles.join(', ')}.${senior ? ' Senior laboratory permission required.' : ''}` : '') + (mutation && !webhook ? ' Browser mutations require CSRF and exact configured Origin.' : ''), security: r.role ? [{ bearerAuth: [] }] : route === 'POST /auth/refresh' ? [{ refreshCookie: [] }] : route === 'POST /auth/logout' ? [{ refreshCookie: [] }, { bearerAuth: [] }] : [], ...(parameters.length ? { parameters } : {}), ...(r.role ? { 'x-roles': roles } : {}), ...(senior ? { 'x-lab-approval-required': true } : {}), responses: {} };
  const body = request && prop(request, 'body');
  if (special?.requestBody) op.requestBody = special.requestBody;
  else if (webhook) op.requestBody = { required: true, content: json({ type: 'object', description: 'Original provider event JSON, signed as received.' }) };
  else if (body && typeName(body) === 'MultipartFile') op.requestBody = { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } } } };
  else if (body) op.requestBody = { required: true, content: json(schema(body)) };
  else if (mutation) op.requestBody = { required: false, content: json({ type: 'object', additionalProperties: false }) };
  const success = { description: special?.redirect ? 'Redirect to configured frontend login.' : 'Successful response.' };
  if (special?.redirect) success.headers = { Location: { schema: string } };
  else if (special) success.content = special.content;
  else {
    const parts = defined(response);
    const binary = parts.some(p => typeName(p) === 'BinaryResponse');
    const nonBinary = parts.filter(p => !['BinaryResponse', 'ApiFailure'].includes(typeName(p)));
    if (nonBinary.length) success.content = json(nonBinary.length === 1 ? schema(nonBinary[0]) : { anyOf: nonBinary.map(schema) });
    if (binary) {
      success.content ||= {};
      const media = /\/(pdf|receipt)$/.test(r.pathname) ? 'application/pdf' : 'application/octet-stream';
      success.content[media] = { schema: { type: 'string', format: 'binary' } };
      if (r.pathname.startsWith('/lab-orders/')) success.content['application/pdf'] = { schema: { type: 'string', format: 'binary' } };
    }
    assert.ok(success.content, `Missing success content: ${route}`);
  }
  op.responses[special?.status || r.status] = success;
  op.responses.default = { description: 'Safe error envelope. Depending on the operation: validation, authentication, authorization, missing resources, conflict, rate limit or unavailable service.', content: json(errorSchema) };
  const p = r.pathname.replace(/:(\w+)/g, '{$1}');
  (paths[p] ||= {})[r.method.toLowerCase()] = op;
}
assert.equal(contractsSeen.size, contractType.getProperties().length, 'Shared contracts without registered routes');
assert.equal(routes.size, 130, 'Review changed route inventory before regenerating docs');
const document = { openapi: '3.1.0', info: { title: 'MedCore HMS REST API', version: '0.1.0', description: 'Read-only API reference generated from registered route source and shared wire types. Models describe the shared contracts, not every server-side validation or role-specific projection. All protected operations enforce authentication, role, tenant and resource rules. External delivery, payments and Google OAuth depend on environment configuration. Socket.IO notification transport is documented separately in docs/notification-realtime.md. No real patient data or credentials are included.' }, servers: [{ url: '/' }], paths, components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, refreshCookie: { type: 'apiKey', in: 'cookie', name: 'medcore_refresh', description: 'Production cookie name: __Host-medcore_refresh. HttpOnly; never expose or manually enter real refresh credentials.' } }, schemas } };
const output = path.join(root, 'backend/dist/openapi/document.json');
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(document, null, 2) + '\n');
console.log(`PASS OpenAPI generated: ${routes.size} operations; ${Object.keys(schemas).length} schema models.`);
