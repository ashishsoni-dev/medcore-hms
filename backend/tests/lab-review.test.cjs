const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { labReviewInput } = require('../dist/laboratory/review-policy.js');
const { reviewLabOrder } = require('../dist/laboratory/review-service.js');
const hospitalId = randomUUID(), id = randomUUID(), resultIds = [randomUUID(), randomUUID()], appointmentId = randomUUID(), patientId = randomUUID(), invoiceId = randomUUID();
const actor = (role = 'LAB_TECHNICIAN', senior = true) => ({ id: randomUUID(), role, hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId, active: true, emailVerified: true, permissions: roleGrants(role, senior) });
const key = '0123456789abcdef'.repeat(4), context = { ip: '127.0.0.1', requestId: randomUUID() };
const approve = { expectedRevision: 2, approved: true }, reject = { expectedRevision: 2, approved: false, reason: 'Fictional repeat required' };
const sampleCollectedAt = new Date('2026-12-12T09:00:00Z'), approvedAt = new Date('2026-12-12T11:00:00Z');
const pending = { id, status: 'PENDING_APPROVAL', sampleCollectedAt };
const rows = resultIds.map(resultId => ({ resultId, revision: 2, usable: true }));
const initial = (state = pending, results = rows) => [[{}], [state], results];
const billRows = [{ appointmentId, patientId, sourceId: randomUUID(), quantity: 1, unitPrice: '120.50' }, { appointmentId, patientId, sourceId: randomUUID(), quantity: 1, unitPrice: '19.25' }];
const billing = (status = 'DRAFT') => [[{}], billRows, [{ patientId, fee: '500.00' }], [{ id: invoiceId, patientId, status }], [{ total: '639.75' }]];
const publicationSource = [{ id, hospitalId, patientId, doctorId: randomUUID() }];
const status = n => e => e.status === n;
function fake(answers = [], failAction = null) {
  const calls = [];
  const tx = { $queryRaw: async (parts, ...params) => { const sql = parts.join('?'); calls.push({ sql, params, write: sql.startsWith('UPDATE') }); assert.ok(answers.length, 'Unexpected query'); return answers.shift(); }, $executeRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params, write: true }); if (failAction && params.includes(failAction)) throw new Error('Simulated audit failure'); return 1; } };
  return { tx, calls, writes: () => calls.filter(c => c.write) };
}
const run = (f, body = approve, user = actor(), order = id, secret = key) => reviewLabOrder(f.tx, user, order, body, secret, context);
test('review input requires exact positive revision, boolean decision and a bounded nonempty rejection reason', () => {
  assert.deepEqual(labReviewInput(approve), approve); assert.deepEqual(labReviewInput({ ...reject, reason: '  Fictional repeat required  ' }), reject);
  for (const b of [null, [], { approved: true }, { ...approve, expectedRevision: 0 }, { ...approve, expectedRevision: 2.1 }, { ...approve, expectedRevision: 2147483648 }, { ...approve, approved: 'true' }, { ...approve, hospitalId }, { ...approve, resultIds }, { ...approve, reason: null }, { ...reject, reason: undefined }, { ...reject, reason: ' ' }, { ...reject, reason: 'x\n' }, { ...reject, reason: 'x'.repeat(1001) }]) assert.equal(labReviewInput(b), null);
});
test('review requires live senior grant and fails before database access for unauthorized or malformed requests', async () => {
  for (const user of [...ROLES.filter(r => r !== 'LAB_TECHNICIAN').map(r => actor(r)), actor('LAB_TECHNICIAN', false), { ...actor(), permissions: ['POST /lab-orders/:id/review'] }, { ...actor(), active: false }]) { const f = fake(); await assert.rejects(run(f, approve, user), status(403)); assert.equal(f.calls.length, 0); }
  const f = fake(); await assert.rejects(run(f, approve, actor(), 'bad'), status(400)); await assert.rejects(run(f, { approved: true }), status(400)); await assert.rejects(run(f, approve, actor(), id, null), status(503)); assert.equal(f.calls.length, 0);
});
test('review rejects foreign, premature, terminal, stale, incomplete or mixed-revision orders without writes', async () => {
  for (const [answers, code] of [[[[{}], []], 404], ...['ORDERED','PROCESSING','REJECTED','APPROVED'].map(s => [initial({ ...pending, status: s }), 409]), [initial({ ...pending, sampleCollectedAt: null }), 409], [initial(pending, []), 409], [initial(pending, [{ ...rows[0], revision: 1 }, rows[1]]), 409], [initial(pending, [{ ...rows[0], resultId: null }]), 409], [initial(pending, [{ ...rows[0], usable: false }]), 409], [initial(pending, [rows[0], rows[0]]), 409]]) { const f = fake(answers); await assert.rejects(run(f), status(code)); assert.equal(f.writes().length, 0); }
  const stale = fake([...initial(), []]); await assert.rejects(run(stale), status(409)); assert.equal(stale.writes().length, 1);
});
test('rejection preserves the reviewed revision and result IDs in encrypted append-only history without charging or exposing the reason', async () => {
  const f = fake([...initial(), [{ approvedAt: null }]]), user = actor(); const receipt = await run(f, reject, user);
  assert.deepEqual(receipt, { id, hospitalId, status: 'REJECTED', sampleCollectedAt: sampleCollectedAt.toISOString(), approvedAt: null, revision: 2 });
  assert.match(f.calls[0].sql, /pg_advisory_xact_lock/); assert.match(f.calls[1].sql, /FOR UPDATE OF p,a,r,o/); assert.match(f.calls[2].sql, /LEFT JOIN LATERAL.*ORDER BY r\."revision" DESC/); assert.deepEqual(f.calls[2].params, [hospitalId, id]);
  assert.equal(f.writes().length, 3); const [change, history, audit] = f.writes(); assert.ok(change.params.includes('REJECTED')); assert.match(history.sql, /INSERT INTO "LabApproval".*pgp_sym_encrypt.*aes256/); assert.ok(history.params.includes(user.id)); assert.deepEqual(JSON.parse(history.params[4]), { version: 1, revision: 2, resultIds, reason: reject.reason }); assert.ok(audit.params.includes('LAB_REPORT_REJECTED')); assert.ok(!JSON.stringify(audit).includes(reject.reason));
});
test('approval atomically records exact revision and charges every persisted order-test once in the same draft', async () => {
  const f = fake([...initial(), [{ approvedAt }], ...billing(), publicationSource, []]); const receipt = await run(f);
  assert.deepEqual(receipt, { id, hospitalId, status: 'APPROVED', sampleCollectedAt: sampleCollectedAt.toISOString(), approvedAt: approvedAt.toISOString(), revision: 2 });
  const history = f.writes()[1]; assert.deepEqual(JSON.parse(history.params[4]), { version: 1, revision: 2, resultIds, reason: null }); assert.ok(f.writes()[0].params.includes('APPROVED'));
  const charges = f.writes().filter(c => c.sql.startsWith('INSERT INTO "InvoiceItem"')); assert.equal(charges.length, 2); for (const [i, charge] of charges.entries()) { assert.ok(charge.params.includes(invoiceId) && charge.params.includes(billRows[i].sourceId) && charge.params.includes(billRows[i].unitPrice)); }
  assert.ok(f.writes().some(c => c.params.includes('639.75'))); assert.ok(f.writes().at(-1).params.includes('LAB_REPORT_APPROVED')); assert.ok(!JSON.stringify(receipt).includes(invoiceId));
});
test('approval creates a missing draft, and any billing or review audit failure propagates to the transaction owner', async () => {
  const f = fake([...initial(), [{ approvedAt }], [{}], billRows, [{ patientId, fee: '500.00' }], [], [], [{ total: '639.75' }], publicationSource, []]); await run(f);
  assert.equal(f.writes().filter(c => c.sql.startsWith('INSERT INTO "Invoice"')).length, 1); assert.equal(f.writes().filter(c => c.sql.startsWith('INSERT INTO "InvoiceItem"')).length, 3);
  const issued = fake([...initial(), [{ approvedAt }], ...billing('ISSUED')]); await assert.rejects(run(issued), status(409)); assert.ok(!issued.writes().some(c => c.params.includes('LAB_REPORT_APPROVED')));
  for (const action of ['INVOICE_DEPARTMENT_ITEMS_ADDED','LAB_REPORT_APPROVED']) { const failed = fake([...initial(), [{ approvedAt }], ...billing()], action); await assert.rejects(run(failed), /Simulated audit failure/); }
});
