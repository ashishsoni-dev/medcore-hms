const assert = require('node:assert/strict');
const { notificationEvent } = require('../dist/notifications/notification-events.js');

// All callers use a disposable database. Search globally by event source so a
// mistakenly inserted foreign-tenant or unrelated-recipient row cannot hide.
async function assertPublished(db, type, hospitalId, entityId, recipients) {
  const event = notificationEvent(type, hospitalId, entityId);
  const rows = await db.$queryRaw`
    SELECT n."id",n."hospitalId",n."userId",n."linkedEntityType",n."readAt",n."createdAt",
      d."hospitalId" AS "deliveryHospitalId",d."channel"::text AS channel,d."status"::text AS status,d."attempts",d."sentAt",d."providerReference"
    FROM "Notification" n LEFT JOIN "NotificationDelivery" d ON d."notificationId"=n."id"
    WHERE n."type"=${type} AND n."linkedEntityId"=${entityId}::uuid ORDER BY n."userId",d."channel"`;
  assert.equal(rows.length, recipients.length * event.channels.length);
  const ids = new Map();
  for (const recipient of recipients) {
    const actual = rows.filter(row => row.userId === recipient.id);
    assert.deepEqual(actual.map(row => row.channel).sort(), [...event.channels].sort());
    assert.equal(new Set(actual.map(row => row.id)).size, 1);
    ids.set(recipient.id, actual[0].id);
    for (const row of actual) {
      assert.equal(row.hospitalId, hospitalId);
      assert.equal(row.deliveryHospitalId, hospitalId);
      assert.equal(row.linkedEntityType, event.entityType);
      assert.equal(row.providerReference, null);
      assert.ok(row.createdAt instanceof Date);
      const inApp = row.channel === 'IN_APP';
      assert.equal(row.status, inApp ? 'SENT' : 'PENDING');
      assert.equal(row.attempts, inApp ? 1 : 0);
      if (inApp) assert.ok(row.sentAt instanceof Date && row.sentAt >= row.createdAt);
      else assert.equal(row.sentAt, null);
    }
  }
  assert.equal(new Set(ids.values()).size, recipients.length);
  return ids;
}
async function assertInbox(request, client, type, entityId, expectedId) {
  const response = await request(client, '/notifications/me?type=' + type + '&limit=100');
  const items = response.data.filter(row => row.linkedEntity?.id === entityId);
  assert.equal(items.length, expectedId ? 1 : 0);
  if (expectedId) {
    assert.equal(items[0].id, expectedId);
    assert.equal(items[0].type, type);
    assert.ok(!('userId' in items[0]) && !('hospitalId' in items[0]) && !('providerReference' in items[0]));
    return items[0];
  }
}
async function assertLinkedRecord(request, client, noticeId, type, entityType, entityId) {
  const data = (await request(client, `/notifications/${noticeId}/record`)).data;
  assert.equal(data.notification.id, noticeId);
  assert.equal(data.notification.type, type);
  assert.deepEqual(data.notification.linkedEntity, {type:entityType,id:entityId});
  assert.equal(data.hospitalId,client.tenant);
  assert.equal(data.record.id,entityId);
  assert.equal(data.record.kind,entityType);
  assert.ok(!('providerReference' in data.record) && !('storageKey' in data.record) && !('email' in data.record));
  return data.record;
}
module.exports = { assertPublished, assertInbox, assertLinkedRecord };
