const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { notificationQuery, notificationReadInput } = require('../dist/notifications/inbox-policy.js');
const { listNotifications, markNotification, markAllNotifications, readNotificationDetail } = require('../dist/notifications/inbox-service.js');
const hospitalId = randomUUID(), userId = randomUUID(), id = randomUUID(), entityId = randomUUID();
const actor = role => ({ id: userId, role, hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId, active: true, emailVerified: true, permissions: roleGrants(role, false) });
const doctor = actor('DOCTOR');
const createdAt = '2026-12-13T01:00:00.000Z', readAt = '2026-12-13T01:05:00.000Z';
const row = { id, userId, hospitalId, type: 'APPOINTMENT_CONFIRMED', title: 'Appointment confirmed', message: 'Review your appointment.', linkedEntityType: 'Appointment', linkedEntityId: entityId, createdAt, readAt: null, providerReference: 'private' };
const status = n => e => e.status === n;
function fake(answers = []) {
  const calls = [];
  return { calls, tx: { $queryRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params }); assert.ok(answers.length, 'Unexpected query'); const a = answers.shift(); if (a instanceof Error) throw a; return a; }, $executeRaw: async () => { throw new Error('Unexpected execute'); } } };
}
const page = (items, total = items.length, unreadCount = items.filter(n => !n.readAt).length) => [{ items, total, unreadCount }];
test('inbox filters require canonical bounded pagination, flags and event type; mark input is exactly a boolean', () => {
  assert.deepEqual(notificationQuery({}), { page: 1, limit: 20, read: null, type: null, search: '' });
  assert.deepEqual(notificationQuery(Object.assign(Object.create(null), { page: '2', limit: '5', unreadOnly: 'true', type: 'LOW_STOCK', search: '  %_  ' })), { page: 2, limit: 5, read: false, type: 'LOW_STOCK', search: '%_' });
  assert.equal(notificationQuery({ readOnly: 'true', unreadOnly: 'false' }).read, true);
  for (const bad of [null, [], { page: ['1','2'] }, { limit: '101' }, { page: '0' }, { page: '100001' }, { readOnly: 'true', unreadOnly: 'true' }, { unreadOnly: true }, { readOnly: '1' }, { type: 'x' }, { type: ['LOW_STOCK'] }, { userId }, { hospitalId }, { search: '\0' }, { search: '\ud800' }, { search: 'a'.repeat(121) }]) assert.equal(notificationQuery(bad), null);
  for (const read of [true, false]) assert.deepEqual(notificationReadInput({ read }), { read });
  for (const bad of [{}, null, [], { read: 'true' }, { read: true, userId }, { read: true, readAt }]) assert.equal(notificationReadInput(bad), null);
});
test('all nine roles use only their current own account and tenant; invalid grants and input stop before SQL', async () => {
  for (const role of ROLES) {
    const a = actor(role), f = fake([page([])]);
    assert.equal((await listNotifications(f.tx, a, {})).unreadCount, 0);
    assert.deepEqual(f.calls[0].params.slice(0, 2), [a.id, a.hospitalId]);
  }
  for (const a of [{ ...doctor, permissions: [] }, { ...doctor, active: false }, { ...doctor, emailVerified: false }, { ...doctor, hospitalId: null }, { ...actor('SUPER_ADMIN'), hospitalId }]) {
    const f = fake(); await assert.rejects(listNotifications(f.tx, a, {}), status(403)); await assert.rejects(markNotification(f.tx, a, id, { read: true }), status(403)); assert.equal(f.calls.length, 0);
  }
  const f = fake(); await assert.rejects(listNotifications(f.tx, doctor, { hospitalId }), status(400)); await assert.rejects(markNotification(f.tx, doctor, 'invalid', { read: true }), status(400)); await assert.rejects(markNotification(f.tx, doctor, id, { read: 'true' }), status(400)); assert.equal(f.calls.length, 0);
});
test('inbox list applies recipient, null-safe tenant and sent in-app filters before pagination, returning a separate unread total', async () => {
  const f = fake([page([row], 2, 7)]);
  const result = await listNotifications(f.tx, doctor, { page: '2', limit: '1', unreadOnly: 'true', search: 'appointment', type: row.type });
  assert.deepEqual(result.meta, { page: 2, limit: 1, total: 2, totalPages: 2 }); assert.equal(result.unreadCount, 7);
  assert.deepEqual(result.data[0], { id, type: row.type, title: row.title, message: row.message, createdAt, linkedEntity: { type: 'Appointment', id: entityId } });
  const sql = f.calls[0].sql;
  assert.match(sql, /n\."userId"=\?::uuid AND n\."hospitalId" IS NOT DISTINCT FROM \?::uuid/);
  assert.match(sql, /d\."channel"='IN_APP' AND d\."status"='SENT'/); assert.match(sql, /FROM owned WHERE "readAt" IS NULL/); assert.match(sql, /strpos\(lower\("title"\)/); assert.match(sql, /ORDER BY "createdAt" DESC,"id" DESC OFFSET/);
  assert.deepEqual(f.calls[0].params, [userId,hospitalId,false,false,row.type,row.type,'appointment','appointment','appointment',1,1]);
  const platform = actor('SUPER_ADMIN'); const general = { ...row, hospitalId: null, linkedEntityType: null, linkedEntityId: null, readAt };
  const read = await listNotifications(fake([page([general], 1, 0)]).tx, platform, { readOnly: 'true' });
  assert.equal(read.data[0].readAt, readAt); assert.ok(!('linkedEntity' in read.data[0]));
});
test('malformed, foreign, duplicate and inconsistent page projections fail closed', async () => {
  for (const bad of [{ ...row, userId: randomUUID() }, { ...row, hospitalId: randomUUID() }, { ...row, type: 'bad' }, { ...row, readAt: 'invalid' }, { ...row, readAt: '2025-01-01T00:00:00.000Z' }, { ...row, linkedEntityId: null }, { ...row, linkedEntityType: 'https://example.invalid' }, { ...row, message: '\0' }]) await assert.rejects(listNotifications(fake([page([bad])]).tx, doctor, {}), status(503));
  for (const result of [page([row,row]), page([row], 0, 0), page([row], 1, 0), page([row], 1, -1), []]) await assert.rejects(listNotifications(fake([result]).tx, doctor, {}), status(503));
  await assert.rejects(listNotifications(fake([page([row])]).tx, doctor, { readOnly: 'true' }), status(503));
  await assert.rejects(listNotifications(fake([page([row])]).tx, doctor, { type: 'LOW_STOCK' }), status(503));
});
test('mark read and unread locks owned in-app row and changes only readAt; repeated requests preserve original timestamp', async () => {
  const f = fake([[row], [{ ...row, readAt }]]); const marked = await markNotification(f.tx, doctor, id, { read: true });
  assert.equal(marked.readAt, readAt); assert.match(f.calls[0].sql, /FOR UPDATE OF n/); assert.match(f.calls[0].sql, /d\."channel"='IN_APP'/); assert.deepEqual(f.calls[0].params, [id,userId,hospitalId]);
  assert.match(f.calls[1].sql, /UPDATE "Notification" SET "readAt"=/); assert.deepEqual(f.calls[1].params, [true,id,userId,hospitalId]);
  const again = fake([[{ ...row, readAt }]]); assert.equal((await markNotification(again.tx, doctor, id, { read: true })).readAt, readAt); assert.equal(again.calls.length, 1);
  const clear = fake([[{ ...row, readAt }],[row]]); assert.ok(!('readAt' in await markNotification(clear.tx, doctor, id, { read: false }))); assert.deepEqual(clear.calls[1].params, [false,id,userId,hospitalId]);
  const unchanged = fake([[row]]); await markNotification(unchanged.tx, doctor, id, { read: false }); assert.equal(unchanged.calls.length, 1);
});
test('foreign or unavailable entries never mutate; invalid mutation receipts and database failures propagate', async () => {
  for (const rows of [[],[{ ...row, userId: randomUUID() }],[{ ...row, hospitalId: null }],[{ ...row, id: randomUUID() }]]) { const f = fake([rows]); await assert.rejects(markNotification(f.tx, doctor, id, { read: true }), status(404)); assert.equal(f.calls.length, 1); }
  for (const rows of [[],[{ ...row, readAt, title: 'tampered' }],[{ ...row, readAt: null }],[{ ...row, readAt, linkedEntityId: randomUUID() }]]) await assert.rejects(markNotification(fake([[row],rows]).tx, doctor, id, { read: true }), status(503));
  await assert.rejects(markNotification(fake([[row], new Error('database failure')]).tx, doctor, id, { read: true }), /database failure/);
});

test('mark all applies only to owned unread in-app rows and preserves all prior read timestamps', async () => {
  for (const role of ROLES) {
    const a = actor(role), calls = [];
    const tx = { $executeRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params }); return 3; } };
    assert.deepEqual(await markAllNotifications(tx, a, { confirmed: true }), { updated: 3 });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, [a.id, a.hospitalId]);
    assert.match(calls[0].sql, /n\."userId"=\?::uuid AND n\."hospitalId" IS NOT DISTINCT FROM \?::uuid AND n\."readAt" IS NULL/);
    assert.match(calls[0].sql, /d\."channel"='IN_APP' AND d\."status"='SENT'/);
  }
});
test('mark all rejects scope injection, unconfirmed or revoked actions; no-op and database errors are honest', async () => {
  const f = fake();
  for (const bad of [null, [], {}, { confirmed: false }, { confirmed: 'true' }, { confirmed: true, userId }, { confirmed: true, type: 'LOW_STOCK' }]) await assert.rejects(markAllNotifications(f.tx, doctor, bad), status(400));
  await assert.rejects(markAllNotifications(f.tx, { ...doctor, permissions: [] }, { confirmed: true }), status(403));
  assert.deepEqual(await markAllNotifications({ $executeRaw: async () => 0 }, doctor, { confirmed: true }), { updated: 0 });
  await assert.rejects(markAllNotifications({ $executeRaw: async () => -1 }, doctor, { confirmed: true }), status(503));
  await assert.rejects(markAllNotifications(f.tx, doctor, { confirmed: true }), /Unexpected execute/);
});

const delivery = (channel, status, attempts, sentAt = null, scope = hospitalId) => ({ notificationId: id, hospitalId: scope, channel, status, attempts, sentAt, providerReference: 'secret', address: 'private@example.invalid' });
const inApp = delivery('IN_APP', 'SENT', 1, readAt);
test('detail requires exact own inbox grant, canonical ID and empty query for every role', async () => {
  for (const role of ROLES) {
    const a = actor(role), f = fake([[{ ...row, hospitalId: a.hospitalId, deliveries: [{ ...inApp, hospitalId: a.hospitalId }] }]]);
    assert.equal((await readNotificationDetail(f.tx, a, id, Object.create(null))).notification.id, id);
    assert.deepEqual(f.calls[0].params, [id, a.id, a.hospitalId]);
    assert.match(f.calls[0].sql, /d\."hospitalId" IS NOT DISTINCT FROM n\."hospitalId"/);
    assert.match(f.calls[0].sql, /d\."channel"='IN_APP' AND d\."status"='SENT'/);
    assert.match(f.calls[0].sql, /'simulated',coalesce\(/);
    assert.doesNotMatch(f.calls[0].sql, /'providerReference'|"phone"|"email"/);
  }
  const f = fake();
  for (const bad of [null, [], { hospitalId }, { userId }, { include: 'private' }]) await assert.rejects(readNotificationDetail(f.tx, doctor, id, bad), status(400));
  await assert.rejects(readNotificationDetail(f.tx, doctor, 'invalid', {}), status(400));
  await assert.rejects(readNotificationDetail(f.tx, { ...doctor, permissions: doctor.permissions.filter(p => p !== 'GET /notifications/:id') }, id, {}), status(403));
  assert.equal(f.calls.length, 0);
});
test('detail returns only persisted channel state, attempts and acceptance timestamp, never private provider metadata', async () => {
  const f = fake([[{ ...row, deliveries: [inApp, delivery('EMAIL','UNAVAILABLE',0),delivery('SMS','PENDING',2)] }]]);
  assert.deepEqual(await readNotificationDetail(f.tx, doctor, id, {}), {
    notification: { id, type: row.type, title: row.title, message: row.message, createdAt, linkedEntity: { type: 'Appointment', id: entityId } },
    deliveries: [{ channel: 'IN_APP', status: 'SENT', attempts: 1, sentAt: readAt }, { channel: 'EMAIL', status: 'UNAVAILABLE', attempts: 0 }, { channel: 'SMS', status: 'PENDING', attempts: 2 }],
  });
  for (const d of [delivery('EMAIL','FAILED',0),delivery('EMAIL','FAILED',3),delivery('EMAIL','SENT',2,readAt)]) {
    const result = await readNotificationDetail(fake([[{ ...row, deliveries: [inApp,d] }]]).tx,doctor,id,{});
    assert.equal(result.deliveries[1].status,d.status); assert.equal(result.deliveries[1].attempts,d.attempts);
  }
});
test('detail fails closed on missing or foreign inbox rows and malformed, duplicate or inconsistent deliveries', async () => {
  for (const rows of [[],[{ ...row, userId: randomUUID(), deliveries: [inApp] }],[{ ...row, hospitalId: null, deliveries: [inApp] }],[{ ...row, id: randomUUID(), deliveries: [inApp] }]]) await assert.rejects(readNotificationDetail(fake([rows]).tx,doctor,id,{}),status(404));
  for (const deliveries of [[],[null],[inApp,inApp],[delivery('EMAIL','SENT',1,readAt)],[{...inApp, status: 'PENDING'}],[{...inApp, attempts: 0}],[{...inApp, sentAt: null}],[{...inApp, sentAt: '2026-12-12T23:00:00.000Z'}],[inApp,{...delivery('EMAIL','PENDING',0),hospitalId: randomUUID()}],[inApp,{...delivery('EMAIL','PENDING',0),notificationId: randomUUID()}],[inApp,delivery('EMAIL','PENDING',4)],[inApp,delivery('SMS','FAILED',1,readAt)],[inApp,delivery('SMS','UNKNOWN',0)]]) await assert.rejects(readNotificationDetail(fake([[{ ...row, deliveries }]]).tx,doctor,id,{}),status(503));
  await assert.rejects(readNotificationDetail(fake([new Error('database failure')]).tx,doctor,id,{}),/database failure/);
});

test('simulated external-only notices use the exact persisted marker and safe own-inbox projection', async()=>{
  const simulated={...delivery('EMAIL','SENT',1,readAt),simulated:true};
  const f=fake([[{...row,deliveries:[simulated]}]]);
  assert.deepEqual((await readNotificationDetail(f.tx,doctor,id,{})).deliveries,[{channel:'EMAIL',status:'SENT',attempts:1,sentAt:readAt,simulated:true}]);
  assert.match(f.calls[0].sql,/d\."providerReference"='medcore-demo-v1-'\|\|d\."id"::text/);
  const listed=fake([page([row])]);await listNotifications(listed.tx,doctor,{});assert.match(listed.calls[0].sql,/d\."providerReference"='medcore-demo-v1-'\|\|d\."id"::text/);
  const marked=fake([[row],[{...row,readAt}]]);await markNotification(marked.tx,doctor,id,{read:true});assert.match(marked.calls[0].sql,/d\."providerReference"='medcore-demo-v1-'\|\|d\."id"::text/);
  for(const d of [{...simulated,simulated:'true'},{...simulated,attempts:2},{...simulated,status:'PENDING',sentAt:null},{...inApp,simulated:true}]) await assert.rejects(readNotificationDetail(fake([[{...row,deliveries:[d]}]]).tx,doctor,id,{}),status(503));
});
