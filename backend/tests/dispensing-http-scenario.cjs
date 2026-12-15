const assert = require('node:assert/strict');
const { assertPublished } = require('./notification-publisher-http.cjs');
const { localDate, addDays } = require('../dist/availability/slot-policy.js');

// Disposable PostgreSQL fixture only: uses the previously issued signed prescription.
async function dispensingScenario({ db, clients, request, mutate, zone, issued, rxMedicine, rxSecond, invoiceId, setAuditFailure, setInvoiceAuditFailure, setNotificationFailure, runDispensingRace }) {
  const { pharmacist: p, secondPharmacist: second, foreignPharmacist: foreign, doctor1: doctor, patient1: patient, accountant } = clients;
  const path = `/prescriptions/${issued.id}`, invoicePath = `/invoices/${invoiceId}`, confirm = { confirm: true };
  const today = localDate(zone, Date.now());
  const batchPath = id => `/medicine-batches?medicineId=${id}`;
  const status = async () => (await request(p, `/prescriptions?medicalRecordId=${issued.medicalRecordId}`)).data.find(r => r.id === issued.id).fulfillmentStatus;
  const batches = async () => [...(await request(p, batchPath(rxMedicine))).data, ...(await request(p, batchPath(rxSecond))).data];
  const stock = async () => Object.fromEntries((await batches()).map(b => [b.id, b.quantity]));
  const movements = async () => (await db.$queryRaw`SELECT count(*)::int AS n FROM "StockMovement" WHERE "hospitalId"=${p.tenant}::uuid AND "reason"='DISPENSE'`)[0].n;
  const queuePath = `/prescriptions?medicalRecordId=${issued.medicalRecordId}&pharmacyView=queue`;
  const historyPath = `/prescriptions?medicalRecordId=${issued.medicalRecordId}&pharmacyView=history`;
  await request(doctor, historyPath, { expected: 403 });
  await request(patient, historyPath, { expected: 403 });
  await request(p, '/prescriptions?pharmacyView=all', { expected: 400 });
  assert.ok((await request(p, queuePath)).data.some(rx => rx.id === issued.id && rx.fulfillmentStatus === 'PENDING'));
  assert.equal((await request(p, historyPath)).meta.total, 0);
  const original = (await request(accountant, invoicePath)).data;
  assert.equal(original.total, '950.50');
  assert.equal(original.items.length, 2);
  await mutate(doctor, path + '/verify', 'POST', confirm, 403);
  await mutate(patient, path + '/dispense', 'POST', confirm, 403);
  await mutate(foreign, path + '/verify', 'POST', confirm, 404);
  await mutate(p, path + '/verify', 'POST', { confirm: true, quantity: 1 }, 400);
  await request(p, path + '/verify', { method: 'POST', body: confirm, csrf: false, expected: 403 });
  await mutate(p, path + '/dispense', 'POST', confirm, 409);
  setAuditFailure(true);
  try { await mutate(p, path + '/verify', 'POST', confirm, 503); } finally { setAuditFailure(false); }
  assert.equal(await status(), 'PENDING');
  assert.equal((await db.$queryRaw`SELECT count(*)::int AS n FROM "Dispense" WHERE "hospitalId"=${p.tenant}::uuid AND "prescriptionId"=${issued.id}::uuid`)[0].n, 0);
  const verification = await mutate(p, path + '/verify', 'POST', confirm, 201);
  assert.equal(verification.data.fulfillmentStatus, 'VERIFIED');
  const dispenseId = verification.data.dispenseId;
  await mutate(second, path + '/verify', 'POST', confirm, 409);
  // Supply beta first: only alpha is short of eligible stock. Its expired,
  // non-quarantined stock would fully cover the shortage if expiry were ignored.
  const batch = { manufacturedOn: addDays(today, -15), expiresOn: addDays(today, 15), quantity: 5, unitCost: '1.00', mrp: '3.50' };
  const b = (await mutate(p, '/medicine-batches', 'POST', { ...batch, medicineId: rxSecond, batchNumber: 'FIFO-beta', quantity: 2, mrp: '4.00' }, 201)).data.id;
  const initialBatches = await batches();
  const initial = Object.fromEntries(initialBatches.map(row => [row.id, row.quantity]));
  const eligibleAlpha = initialBatches.find(row => row.batchNumber === 'Valid');
  const expiredAlpha = initialBatches.find(row => row.batchNumber === 'Expired');
  const eligibleBeta = initialBatches.find(row => row.id === b);
  assert.equal(eligibleAlpha.quantity, 7);
  assert.equal(eligibleAlpha.expired, false);
  assert.equal(eligibleAlpha.quarantined, false);
  assert.equal(expiredAlpha.expired, true);
  assert.equal(expiredAlpha.quarantined, false);
  assert.equal(expiredAlpha.quantity, 20);
  assert.equal(eligibleBeta.expired, false);
  assert.equal(eligibleBeta.quarantined, false);
  assert.ok(eligibleAlpha.quantity < issued.items.find(item => item.medicineId === rxMedicine).authorizedQuantity);
  assert.ok(eligibleAlpha.quantity + expiredAlpha.quantity >= issued.items.find(item => item.medicineId === rxMedicine).authorizedQuantity);
  assert.ok(eligibleBeta.quantity >= issued.items.find(item => item.medicineId === rxSecond).authorizedQuantity);
  await mutate(p, path + '/dispense', 'POST', confirm, 409);
  assert.equal(await status(), 'VERIFIED');
  assert.deepEqual(await stock(), initial);
  assert.equal(await movements(), 0);
  assert.deepEqual((await request(accountant, invoicePath)).data, original);
  assert.equal((await db.$queryRaw`SELECT count(*)::int AS n FROM "DispenseItem" WHERE "hospitalId"=${p.tenant}::uuid AND "dispenseId"=${dispenseId}::uuid`)[0].n, 0);
  await assertPublished(db, 'PRESCRIPTION_READY', p.tenant, issued.id, []);
  console.log('PASS mandatory PRD: expired stock cannot satisfy dispensing shortage; no stock, billing or fulfillment changes');
  const a = (await mutate(p, '/medicine-batches', 'POST', { ...batch, medicineId: rxMedicine, batchNumber: 'FIFO-newer' }, 201)).data.id;
  // Configure an alert threshold while stock is still sufficient. FIFO fulfillment
  // must publish low stock from the final persisted quantities, not signed intent.
  await mutate(p, `/medicines/${rxMedicine}`, 'PATCH', { category:'Fictional catalogue', reorderLevel:3 });
  await assertPublished(db,'LOW_STOCK',p.tenant,rxMedicine,[]);
  const before = await stock();
  const old = (await batches()).find(row => row.batchNumber === 'Valid');
  const expired = (await batches()).find(row => row.batchNumber === 'Expired');
  const quarantined = (await batches()).find(row => row.batchNumber === 'Quarantine');
  assert.equal(before[old.id], 7);
  assert.equal(before[expired.id], 20);
  assert.equal(before[quarantined.id], 40);
  await mutate(foreign, path + '/dispense', 'POST', confirm, 404);
  await mutate(p, path + '/dispense', 'POST', { confirm: true, batchId: a }, 400);
  setInvoiceAuditFailure(true);
  try { await mutate(p, path + '/dispense', 'POST', confirm, 503); } finally { setInvoiceAuditFailure(false); }
  assert.equal(await status(), 'VERIFIED');
  assert.deepEqual(await stock(), before);
  assert.equal(await movements(), 0);
  assert.deepEqual((await request(accountant, invoicePath)).data, original);
  assert.equal((await db.$queryRaw`SELECT count(*)::int AS n FROM "DispenseItem" WHERE "hospitalId"=${p.tenant}::uuid AND "dispenseId"=${dispenseId}::uuid`)[0].n, 0);
  await assertPublished(db, 'PRESCRIPTION_READY', p.tenant, issued.id, []);
  setNotificationFailure(true);
  try { await mutate(p, path + '/dispense', 'POST', confirm, 503); } finally { setNotificationFailure(false); }
  assert.equal(await status(), 'VERIFIED');
  assert.deepEqual(await stock(), before);
  assert.equal(await movements(), 0);
  assert.deepEqual((await request(accountant, invoicePath)).data, original);
  await assertPublished(db, 'PRESCRIPTION_READY', p.tenant, issued.id, []);
  await assertPublished(db,'LOW_STOCK',p.tenant,rxMedicine,[]);
  const race = await runDispensingRace(p, second, path + '/dispense', confirm);
  assert.deepEqual(race.map(r => r.status).sort(), [201, 409]);
  assert.deepEqual(race.find(r => r.status === 201).data, { id: issued.id, dispenseId, fulfillmentStatus: 'FULFILLED', invoiceId });
  assert.equal(await status(), 'FULFILLED');
  assert.deepEqual(await stock(), { ...before, [old.id]: 0, [a]: 2, [b]: 1 });
  const [d] = await db.$queryRaw`SELECT "pharmacistId","verifiedAt","fulfilledAt" FROM "Dispense" WHERE "hospitalId"=${p.tenant}::uuid AND "id"=${dispenseId}::uuid`;
  assert.equal(d.pharmacistId, p.id);
  assert.ok(d.verifiedAt && d.fulfilledAt && d.fulfilledAt >= d.verifiedAt);
  assert.ok(!(await request(p, queuePath)).data.some(rx => rx.id === issued.id));
  const history = await request(p, historyPath + '&limit=1');
  assert.equal(history.meta.total, 1);
  assert.equal(history.data[0].id, issued.id);
  assert.equal(history.data[0].hospitalId, p.tenant);
  assert.equal(history.data[0].fulfillmentStatus, 'FULFILLED');
  assert.equal(history.data[0].fulfilledAt, new Date(d.fulfilledAt).toISOString());
  assert.deepEqual(history.data[0].items.map(i => i.authorizedQuantity), issued.items.map(i => i.authorizedQuantity));
  assert.equal((await request(foreign, historyPath)).meta.total, 0);
  assert.deepEqual((await request(p, historyPath + '&limit=1&page=2')).data, []);
  const lines = await db.$queryRaw`SELECT di."id",di."batchId",di."quantity",di."unitPrice"::text AS price,s."quantityDelta",s."reason"::text AS reason,s."actorId" FROM "DispenseItem" di JOIN "StockMovement" s ON s."hospitalId"=di."hospitalId" AND s."dispenseItemId"=di."id" AND s."batchId"=di."batchId" WHERE di."hospitalId"=${p.tenant}::uuid AND di."dispenseId"=${dispenseId}::uuid`;
  assert.equal(lines.length, 3);
  const expected = { [old.id]: [7, '2.00'], [a]: [3, '3.50'], [b]: [1, '4.00'] };
  for (const l of lines) {
    assert.deepEqual([l.quantity, l.price], expected[l.batchId]);
    assert.equal(l.quantityDelta, -l.quantity);
    assert.equal(l.reason, 'DISPENSE');
    assert.ok([p.id, second.id].includes(l.actorId));
  }
  const billed = (await request(accountant, invoicePath)).data;
  assert.equal(billed.total, '979.00');
  assert.equal(billed.items.length, 5);
  for (const l of lines) {
    const line = billed.items.find(x => x.sourceId === l.id);
    assert.equal(line.source, 'PHARMACY');
    assert.equal(line.quantity, l.quantity);
    assert.equal(line.unitPrice, l.price);
  }
  await mutate(p, path + '/dispense', 'POST', confirm, 409);
  assert.equal(await movements(), 3);
  assert.deepEqual((await request(accountant, invoicePath)).data, billed);
  const [audits] = await db.$queryRaw`SELECT count(*)::int AS n FROM "AuditLog" WHERE "hospitalId"=${p.tenant}::uuid AND "entityId"=${issued.id} AND "action" IN ('PRESCRIPTION_VERIFIED','PRESCRIPTION_FULFILLED')`;
  assert.equal(audits.n, 2);
  await assertPublished(db, 'PRESCRIPTION_READY', p.tenant, issued.id, [patient]);
  await assertPublished(db,'LOW_STOCK',p.tenant,rxMedicine,[p,second,clients.admin]);
  console.log('PASS released prescription-ready notifications, patient-only channels and atomic fulfillment rollback');
  console.log('PASS pharmacist-only verification, signed quantities, FIFO and expired/quarantined exclusion, atomic invoice and stock rollback, simultaneous fulfillment, movement linkage and scoped fulfillment history');
}
module.exports = { dispensingScenario };
