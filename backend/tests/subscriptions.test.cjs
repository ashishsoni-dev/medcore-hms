const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { subscriptionCreate, subscriptionUpdate, subscriptionQuery, effectiveSubscriptionStatus, validSubscriptionStatus } = require('../dist/hospitals/subscription-policy.js');
const { listSubscriptions, createSubscription, updateSubscription } = require('../dist/hospitals/subscription-service.js');
const h = randomUUID(), other = randomUUID(), id = randomUUID(), userId = randomUUID();
const actor = role => ({ id: userId, role, hospitalId: role === 'SUPER_ADMIN' ? null : h, active: true, emailVerified: true, permissions: roleGrants(role, false) });
const admin = actor('SUPER_ADMIN'), context = { ip: '127.0.0.1', requestId: randomUUID() };
const date = '2026-12-13', stamp = '2026-12-13T01:00:00.000Z', later = '2026-12-13T01:00:00.001Z';
const input = { status: 'ACTIVE', periodStart: '2026-12-01', periodEnd: '2026-12-31', amount: '5000.01', confirmed: true };
const { confirmed: _confirmed, ...values } = input;
const row = { id, hospitalId: h, ...values, currency: 'INR', createdAt: stamp, updatedAt: stamp };
const decision = { hospitalId: h, expectedStatus: 'ACTIVE', expectedUpdatedAt: stamp, status: 'INACTIVE', confirmed: true };
const today = [{ today: date }], status = n => e => e.status === n;
const page = (items, total = items.length) => [{ items, total }];
function fake(answers = [], auditResult = 1) {
  const calls = [];
  return { calls, tx: {
    $queryRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params }); assert.ok(answers.length, 'Unexpected SQL'); const a = answers.shift(); return typeof a === 'function' ? a(params) : a; },
    $executeRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params }); if (auditResult instanceof Error) throw auditResult; return auditResult; }
  } };
}
const inserted = params => [{ ...row, id: params[0] }];
const mutations = f => f.calls.filter(c => /INSERT INTO|UPDATE "HospitalSubscription"/.test(c.sql));
test('subscription input requires confirmed exact calendar dates and canonical INR decimal strings; no identity or price overrides', () => {
  assert.deepEqual(subscriptionCreate(input), input);
  assert.deepEqual(subscriptionCreate({ ...input, amount: '0.00' }), { ...input, amount: '0.00' });
  assert.deepEqual(subscriptionUpdate(decision), decision);
  assert.deepEqual(subscriptionQuery(Object.assign(Object.create(null), { page: '2', limit: '5' })), { page: 2, limit: 5 });
  for (const bad of [null, [], {}, { ...input, status: 'PAID' }, { ...input, hospitalId: h }, { ...input, currency: 'USD' }, { ...input, confirmed: false }, { ...input, amount: 5000 }, { ...input, amount: '1e3' }, { ...input, amount: '1.001' }, { ...input, amount: '-1.00' }, { ...input, amount: '1000000000000.00' }, { ...input, periodStart: '2026-02-29' }, { ...input, periodStart: '2027-01-01' }]) assert.equal(subscriptionCreate(bad), null);
  for (const bad of [{ ...decision, amount: '1.00' }, { ...decision, hospitalId: 'invalid' }, { ...decision, expectedStatus: 'PAID' }, { ...decision, expectedUpdatedAt: '2026-02-29T00:00:00.000Z' }, { ...decision, confirmed: false }, { ...decision, expectedUpdatedAt: undefined }]) assert.equal(subscriptionUpdate(bad), null);
  for (const bad of [{ page: ['1','2'] }, { limit: '101' }, { hospitalId: h }, { status: 'ACTIVE' }]) assert.equal(subscriptionQuery(bad), null);
});
test('only live platform super administrators have subscription access and invalid requests stop before SQL', async () => {
  for (const a of [...ROLES.filter(r => r !== 'SUPER_ADMIN').map(actor), { ...admin, permissions: [] }, { ...admin, active: false }, { ...admin, emailVerified: false }, { ...admin, hospitalId: h }]) {
    const f = fake(); await assert.rejects(listSubscriptions(f.tx, a, h, {}), status(403)); await assert.rejects(createSubscription(f.tx, a, h, input, context), status(403)); await assert.rejects(updateSubscription(f.tx, a, id, decision, context), status(403)); assert.equal(f.calls.length, 0);
  }
  const f = fake(); await assert.rejects(listSubscriptions(f.tx, admin, 'x', {}), status(400)); await assert.rejects(createSubscription(f.tx, admin, h, { ...input, confirmed: false }, context), status(400)); await assert.rejects(updateSubscription(f.tx, admin, id, { ...decision, amount: '1.00' }, context), status(400)); assert.equal(f.calls.length, 0);
});
test('effective status uses inclusive hospital-local dates without mutating stored history or access', () => {
  assert.equal(effectiveSubscriptionStatus('ACTIVE', input.periodStart, input.periodEnd, input.periodEnd), 'ACTIVE');
  assert.equal(effectiveSubscriptionStatus('ACTIVE', input.periodStart, input.periodEnd, '2027-01-01'), 'EXPIRED');
  assert.equal(effectiveSubscriptionStatus('INACTIVE', input.periodStart, input.periodEnd, date), 'INACTIVE');
  assert.equal(effectiveSubscriptionStatus('ACTIVE', input.periodStart, input.periodEnd, '2026-11-30'), 'INACTIVE');
  assert.equal(validSubscriptionStatus('ACTIVE', input.periodStart, input.periodEnd, '2026-11-30'), false);
  assert.equal(validSubscriptionStatus('EXPIRED', input.periodStart, input.periodEnd, input.periodEnd), false);
  assert.equal(validSubscriptionStatus('EXPIRED', input.periodStart, input.periodEnd, '2027-01-01'), true);
});
test('subscription history reads selected hospital only, paginates before projection and keeps expired state distinct', async () => {
  const expired = { ...row, periodStart: '2026-10-01', periodEnd: '2026-10-31', secret: 'private' };
  const f = fake([today, page([expired], 2)]);
  const r = await listSubscriptions(f.tx, admin, h, { page: '2', limit: '1' });
  assert.deepEqual(r.meta, { page: 2, limit: 1, total: 2, totalPages: 2 }); assert.equal(r.data[0].status, 'ACTIVE'); assert.equal(r.data[0].effectiveStatus, 'EXPIRED'); assert.equal(r.data[0].asOfDate, date); assert.ok(!('secret' in r.data[0]));
  assert.match(f.calls[0].sql, /AT TIME ZONE "timeZone"/); assert.match(f.calls[0].sql, /FOR SHARE/); assert.deepEqual(f.calls[1].params, [h, 1, 1]); assert.match(f.calls[1].sql, /WHERE "hospitalId"=.*ORDER BY/s); assert.equal(mutations(f).length, 0);
  await assert.rejects(listSubscriptions(fake([[]]).tx, admin, h, {}), status(404));
  for (const bad of [{ ...row, hospitalId: other }, { ...row, currency: 'USD' }, { ...row, amount: '-1.00' }, { ...row, updatedAt: 'invalid' }]) await assert.rejects(listSubscriptions(fake([today, page([bad])]).tx, admin, h, {}), status(409));
  await assert.rejects(listSubscriptions(fake([today, page([row,row])]).tx, admin, h, {}), status(409));
});
test('creation locks selected hospital, rejects overlapping periods and writes exact record and audit only', async () => {
  const f = fake([today, [], inserted]); const r = await createSubscription(f.tx, admin, h, input, context);
  assert.equal(r.amount, input.amount); assert.equal(r.effectiveStatus, 'ACTIVE'); assert.equal(r.currency, 'INR');
  assert.match(f.calls[0].sql, /FOR UPDATE/); assert.deepEqual(f.calls[1].params, [h, input.periodEnd, input.periodStart]); assert.match(f.calls[1].sql, /"periodStart"<=.*"periodEnd">=/); assert.equal(mutations(f).length, 2); assert.match(f.calls[2].sql, /INSERT INTO "HospitalSubscription"/); assert.ok(f.calls[3].params.includes('SUBSCRIPTION_CREATED'));
  assert.ok(!f.calls.some(c => /UPDATE "Hospital"|INSERT INTO "Payment"|UPDATE "Invoice"|AuthSession/.test(c.sql)));
  for (const [answers, body, code] of [[[], input, 404], [today, { ...input, status: 'EXPIRED' }, 409], [today, { ...input, periodStart: '2027-01-01', periodEnd: '2027-01-31' }, 409], [[today, [{ id }]], input, 409]]) {
    const f = fake(answers.length === 0 ? [[]] : answers === today ? [today] : answers); await assert.rejects(createSubscription(f.tx, admin, h, body, context), status(code)); assert.equal(mutations(f).length, 0);
  }
});
test('status changes require matching hospital, status and timestamp and preserve immutable billing periods and amount', async () => {
  const f = fake([today, [row], [{ ...row, status: 'INACTIVE', updatedAt: later }]]); const r = await updateSubscription(f.tx, admin, id, decision, context);
  assert.equal(r.status, 'INACTIVE'); assert.equal(r.amount, row.amount); assert.equal(r.periodStart, row.periodStart); assert.equal(r.createdAt, stamp); assert.match(f.calls[0].sql, /FOR UPDATE/); assert.deepEqual(f.calls[1].params, [h, id]); assert.match(f.calls[2].sql, /AND "updatedAt"=/); assert.ok(f.calls[3].params.includes('SUBSCRIPTION_STATUS_CHANGED'));
  const unchanged = fake([today, [row]]); assert.equal((await updateSubscription(unchanged.tx, admin, id, { ...decision, status: 'ACTIVE' }, context)).updatedAt, stamp); assert.equal(mutations(unchanged).length, 0);
  for (const [stored, body, day, code] of [[[], decision, today, 404], [[{ ...row, hospitalId: other }], decision, today, 404], [[row], { ...decision, expectedStatus: 'INACTIVE' }, today, 409], [[row], { ...decision, expectedUpdatedAt: later }, today, 409], [[row], { ...decision, status: 'EXPIRED' }, today, 409], [[row], decision, [{ today: '2027-01-01' }], 409], [[{ ...row, status: 'EXPIRED' }], { ...decision, expectedStatus: 'EXPIRED', status: 'ACTIVE' }, today, 409]]) {
    const f = fake([day, stored]); await assert.rejects(updateSubscription(f.tx, admin, id, body, context), status(code)); assert.equal(mutations(f).length, 0);
  }
  const expired = fake([[{ today: '2027-01-01' }], [row], [{ ...row, status: 'EXPIRED', updatedAt: later }]]); assert.equal((await updateSubscription(expired.tx, admin, id, { ...decision, status: 'EXPIRED' }, context)).status, 'EXPIRED');
});
test('failed audit and invalid mutation receipts propagate to transaction owner rather than reporting success', async () => {
  await assert.rejects(createSubscription(fake([today, [], inserted], new Error('audit failed')).tx, admin, h, input, context), /audit failed/);
  await assert.rejects(updateSubscription(fake([today, [row], [{ ...row, status: 'INACTIVE', updatedAt: later }]], 0).tx, admin, id, decision, context), /audit was not recorded/);
  await assert.rejects(updateSubscription(fake([today, [row], [{ ...row, status: 'INACTIVE', amount: '0.00', updatedAt: later }]]).tx, admin, id, decision, context), status(409));
  await assert.rejects(updateSubscription(fake([today, [row], []]).tx, admin, id, decision, context), status(409));
});
