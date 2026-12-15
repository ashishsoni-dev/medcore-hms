const assert = require('node:assert/strict');
const { localDate, addDays } = require('../dist/availability/slot-policy.js');
const { assertPublished, assertInbox, assertLinkedRecord } = require('./notification-publisher-http.cjs');

async function stockAlertScenario({ db, clients, request, mutate, zone, setNotificationFailure }) {
  const { pharmacist: p, secondPharmacist: second, admin, foreignPharmacist: foreign, patient1: patient, doctor1: doctor } = clients;
  const recipients = [p, second, admin];
  const today = localDate(zone, Date.now());
  const { id: medicineId } = (await mutate(p, '/medicines', 'POST', { name: 'Fictional alert medicine', form: 'TABLET', category: 'Demo stock', reorderLevel: 0 }, 201)).data;
  const batch = { medicineId, batchNumber: 'DEMO-ALERT', manufacturedOn: addDays(today,-30), expiresOn: addDays(today,30), quantity: 5, unitCost: '1.00', mrp: '2.00' };
  const batches = () => request(p, `/medicine-batches?medicineId=${medicineId}`);
  // Expiry notification and batch receipt are one transaction, including movement and audit.
  setNotificationFailure(true);
  try { await mutate(p, '/medicine-batches', 'POST', batch, 503); } finally { setNotificationFailure(false); }
  assert.equal((await batches()).meta.total,0);
  const { id: batchId } = (await mutate(p, '/medicine-batches', 'POST', batch, 201)).data;
  const expiryIds = await assertPublished(db,'STOCK_EXPIRY_ALERT',p.tenant,batchId,recipients);
  await assertPublished(db,'LOW_STOCK',p.tenant,medicineId,[]);
  // Equality is not low stock. Then reduce to four units, below level five.
  await mutate(p, `/medicines/${medicineId}`, 'PATCH', { category:'Demo stock', reorderLevel:5 });
  await assertPublished(db,'LOW_STOCK',p.tenant,medicineId,[]);
  const adjustPath = `/medicine-batches/${batchId}/adjust`, adjustment = { quantityDelta:-1,reason:'STOCK_COUNT' };
  setNotificationFailure(true);
  try { await mutate(p,adjustPath,'POST',adjustment,503); } finally { setNotificationFailure(false); }
  assert.equal((await batches()).data[0].quantity,5);
  await assertPublished(db,'LOW_STOCK',p.tenant,medicineId,[]);
  await mutate(p,adjustPath,'POST',adjustment,201);
  const lowIds = await assertPublished(db,'LOW_STOCK',p.tenant,medicineId,recipients);
  for (const c of recipients) {
    const alert = await assertInbox(request,c,'LOW_STOCK',medicineId,lowIds.get(c.id));
    assert.match(alert.message,/4 eligible units at check time, below reorder level 5/);
    await assertInbox(request,c,'STOCK_EXPIRY_ALERT',batchId,expiryIds.get(c.id));
  }
  for (const c of [foreign,patient,doctor]) {
    await assertInbox(request,c,'LOW_STOCK',medicineId);
    await assertInbox(request,c,'STOCK_EXPIRY_ALERT',batchId);
  }
  const notice = lowIds.get(p.id);
  const read = (await mutate(p,`/notifications/${notice}`,'PATCH',{read:true})).data;
  await mutate(second,adjustPath,'POST',adjustment,201);
  assert.equal((await assertPublished(db,'LOW_STOCK',p.tenant,medicineId,recipients)).get(p.id),notice);
  assert.equal((await assertInbox(request,p,'LOW_STOCK',medicineId,notice)).readAt,read.readAt);
  await assertPublished(db,'STOCK_EXPIRY_ALERT',p.tenant,batchId,recipients);
  // Test-only date change simulates passage beyond expiry without changing any
  // production clock. An expired-but-unquarantined batch must issue a new alert.
  await db.$executeRaw`UPDATE "MedicineBatch" SET "expiresOn"=${addDays(today,-1)}::date WHERE "hospitalId"=${p.tenant}::uuid AND "id"=${batchId}::uuid`;
  await mutate(p,adjustPath,'POST',adjustment,201);
  const expired = await db.$queryRaw`SELECT n."userId",n."id",n."hospitalId",n."title",d."channel"::text AS channel,d."status"::text AS status FROM "Notification" n JOIN "NotificationDelivery" d ON d."notificationId"=n."id" AND d."hospitalId"=n."hospitalId" WHERE n."type"='STOCK_EXPIRY_ALERT' AND n."linkedEntityId"=${batchId}::uuid AND n."title"='Expired medicine batch' ORDER BY n."userId",d."channel"::text`;
  assert.equal(expired.length,6);
  for (const c of recipients) {
    const rows = expired.filter(r=>r.userId===c.id);
    assert.deepEqual(rows.map(r=>[r.channel,r.status]),[['EMAIL','PENDING'],['IN_APP','SENT']]);
    assert.ok(rows.every(r=>r.hospitalId===p.tenant && r.id!==expiryIds.get(c.id)));
  }
  await mutate(p,`/medicine-batches/${batchId}/quarantine`,'POST',{reason:'EXPIRED'},201);
  assert.equal((await batches()).data[0].quarantined,true);
  assert.equal((await batches()).data[0].quantity,2);
  await assertPublished(db,'LOW_STOCK',p.tenant,medicineId,recipients);
  console.log('PASS stock alert fan-out, local expiry boundary, recipient scope, exact reorder threshold, duplicate read state and atomic notification rollback');
  const stockRecord = await assertLinkedRecord(request,p,notice,'LOW_STOCK','Medicine',medicineId);
  assert.equal(stockRecord.availableQuantity,'0');
  const batchRecord = await assertLinkedRecord(request,second,expiryIds.get(second.id),'STOCK_EXPIRY_ALERT','MedicineBatch',batchId);
  assert.equal(batchRecord.expired,true); assert.equal(batchRecord.quarantined,true); assert.equal(batchRecord.quantity,2);
  await request(admin, `/notifications/${lowIds.get(admin.id)}/record`, {expected:403});
  await request(foreign, `/notifications/${notice}/record`, {expected:404});
  console.log('PASS current stock and batch record links, historical alerts, administrator and foreign tenant denial');
}
module.exports = { stockAlertScenario };
