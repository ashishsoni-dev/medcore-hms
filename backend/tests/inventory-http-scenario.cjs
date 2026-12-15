const assert = require('node:assert/strict');
const { localDate, addDays } = require('../dist/availability/slot-policy.js');

// Runs only inside the existing disposable clinical HTTP database.
async function inventoryScenario({ db, clients, request, mutate, zone, setAuditFailure }) {
  const { pharmacist: p, foreignPharmacist: foreign, secondPharmacist: second, doctor1: doctor, patient1: patient } = clients;
  const today = localDate(zone, Date.now());
  const medicine = { name: 'Fictional Inventory Alpha', form: 'TABLET', category: 'Demo inventory', strength: 'Demo strength', reorderLevel: 3 };
  await request(patient, '/medicine-batches', { expected: 403 });
  await mutate(doctor, '/medicines', 'POST', medicine, 403);
  await mutate(p, '/medicines', 'POST', { ...medicine, hospitalId: foreign.tenant }, 400);
  const { id: medicineId } = (await mutate(p, '/medicines', 'POST', medicine, 201)).data;
  await mutate(p, '/medicines', 'POST', { ...medicine, name: medicine.name.toLowerCase() }, 409);
  await mutate(foreign, `/medicines/${medicineId}`, 'PATCH', { category: 'Foreign', reorderLevel: 3 }, 404);
  await mutate(p, `/medicines/${medicineId}`, 'PATCH', { category: 'Demo inventory updated', reorderLevel: 4 });
  const batch = { medicineId, batchNumber: 'Fictional-001', manufacturedOn: addDays(today, -30), expiresOn: addDays(today, 15), quantity: 6, unitCost: '1.25', mrp: '2.50' };
  await mutate(foreign, '/medicine-batches', 'POST', batch, 404);
  await mutate(p, '/medicine-batches', 'POST', { ...batch, expiresOn: addDays(today, -1) }, 409);
  setAuditFailure(true);
  try { await mutate(p, '/medicine-batches', 'POST', batch, 503); } finally { setAuditFailure(false); }
  assert.equal((await request(p, `/medicine-batches?medicineId=${medicineId}`)).meta.total, 0);
  const { id: batchId } = (await mutate(p, '/medicine-batches', 'POST', batch, 201)).data;
  await mutate(p, '/medicine-batches', 'POST', { ...batch, batchNumber: batch.batchNumber.toLowerCase() }, 409);
  const getBatches = () => request(p, `/medicine-batches?medicineId=${medicineId}`);
  const lowPath = `/medicines?search=${encodeURIComponent(medicine.name)}&lowStock=true`;
  await request(doctor, lowPath, { expected: 403 });
  await request(p, '/medicines?lowStock=false', { expected: 400 });
  assert.equal((await request(p, lowPath)).meta.total, 0); // Six units, threshold four.
  assert.equal((await request(foreign, lowPath)).meta.total, 0);
  const [saved] = (await getBatches()).data;
  assert.equal(saved.id, batchId);
  assert.equal(saved.hospitalId, p.tenant);
  assert.equal(saved.quantity, 6);
  assert.equal(saved.unitCost, '1.25');
  assert.equal(saved.mrp, '2.50');
  assert.equal(saved.expiringSoon, true);
  assert.equal(saved.eligible, true);
  assert.equal((await request(p, `/medicine-batches?medicineId=${medicineId}&status=EXPIRING`)).meta.total, 1);
  assert.equal((await request(foreign, `/medicine-batches?medicineId=${medicineId}`)).meta.total, 0);
  await mutate(foreign, `/medicine-batches/${batchId}/adjust`, 'POST', { quantityDelta: 1, reason: 'STOCK_COUNT' }, 404);
  await mutate(p, `/medicine-batches/${batchId}/adjust`, 'POST', { quantityDelta: -7, reason: 'STOCK_COUNT' }, 409);
  const adjusted = await Promise.all([p, second].map(c => mutate(c, `/medicine-batches/${batchId}/adjust`, 'POST', { quantityDelta: -4, reason: 'STOCK_COUNT' }, [201, 409])));
  assert.deepEqual(adjusted.map(r => r.status).sort(), [201, 409]);
  assert.equal((await getBatches()).data[0].quantity, 2);
  const catalog = () => request(doctor, `/medicines?search=${encodeURIComponent(medicine.name)}`);
  assert.equal((await catalog()).data[0].availableQuantity, 2);
  assert.equal((await catalog()).data[0].reorderLevel, 4);
  const low = await request(p, lowPath + '&limit=1');
  assert.equal(low.meta.total, 1);
  assert.equal(low.data[0].id, medicineId);
  assert.equal(low.data[0].availableQuantity, 2);
  const beyond = await request(p, lowPath + '&limit=1&page=2');
  assert.equal(beyond.meta.total, 1);
  assert.deepEqual(beyond.data, []);
  await mutate(p, `/medicine-batches/${batchId}/quarantine`, 'POST', { reason: 'EXPIRED' }, 409);
  await mutate(p, `/medicine-batches/${batchId}/quarantine`, 'POST', { reason: 'QUALITY_CONCERN' }, 201);
  await mutate(p, `/medicine-batches/${batchId}/quarantine`, 'POST', { reason: 'QUALITY_CONCERN' }, 201);
  await mutate(p, `/medicine-batches/${batchId}/adjust`, 'POST', { quantityDelta: 1, reason: 'STOCK_COUNT' }, 409);
  assert.equal((await catalog()).data[0].availableQuantity, 0);
  assert.equal((await getBatches()).data[0].quantity, 2);
  const history = (await request(p, `/stock-movements?batchId=${batchId}`)).data;
  assert.equal(history.length, 2);
  assert.ok(history.every((row) => row.hospitalId === p.tenant && row.batchId === batchId && row.medicineId === medicineId));
  assert.equal(history.reduce((n, row) => n + row.quantityDelta, 0), 2);
  assert.equal((await request(foreign, `/stock-movements?batchId=${batchId}`)).meta.total, 0);
  const [audits] = await db.$queryRaw`SELECT count(*)::int AS total FROM "AuditLog" WHERE "hospitalId"=${p.tenant}::uuid AND "entityId"=${batchId} AND "action"='MEDICINE_BATCH_QUARANTINED'`;
  assert.equal(audits.total, 1);
  // Simulate passing the expiry date with a separate fixture-only database update.
  const { id: expiredId } = (await mutate(p, '/medicine-batches', 'POST', { ...batch, batchNumber: 'Fictional-002' }, 201)).data;
  await db.$executeRaw`UPDATE "MedicineBatch" SET "expiresOn"=${addDays(today,-1)}::date WHERE "hospitalId"=${p.tenant}::uuid AND "id"=${expiredId}::uuid`;
  assert.equal((await request(p, `/medicine-batches?medicineId=${medicineId}&status=EXPIRED`)).meta.total, 1);
  await mutate(p, `/medicine-batches/${expiredId}/quarantine`, 'POST', { reason: 'EXPIRED' }, 201);
  assert.equal((await catalog()).data[0].availableQuantity, 0);
  assert.equal((await request(p, lowPath)).data[0].availableQuantity, 0);
  await mutate(p, `/medicines/${medicineId}`, 'PATCH', { category: 'Demo inventory updated', reorderLevel: 0 });
  assert.equal((await request(p, lowPath)).meta.total, 0);
  console.log('PASS medicine inventory, scoped writes, receipt audit rollback, concurrent stock protection, quarantine, expiry filters, movement ledger and paginated low-stock alerts');
}
module.exports = { inventoryScenario };
