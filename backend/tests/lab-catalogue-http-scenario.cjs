const assert = require('node:assert/strict');

// This scenario executes exclusively against the existing disposable test database.
async function labCatalogueScenario({ db, clients, request, mutate, setAuditFailure }) {
  const { lab, seniorLab: senior, secondSeniorLab: second, foreignSeniorLab: foreign, doctor1: doctor, patient1: patient } = clients;
  const range = { unit: 'fictional unit', lower: '1.1', upper: '2.3', sex: 'female', minAgeYears: 18, maxAgeYears: null };
  const test = { name: 'Fictional Catalogue Lab A', category: 'Fictional demo', charge: '125.5', referenceRanges: [range, { ...range, sex: 'male' }] };
  const search = `/lab-tests?search=${encodeURIComponent(test.name)}`;
  const update = { category: 'Fictional edited', charge: '19.25', active: true };
  await request(patient, '/lab-tests', { expected: 403 });
  await mutate(lab, '/lab-tests', 'POST', test, 403);
  await mutate(doctor, '/lab-tests', 'POST', test, 403);
  await mutate(senior, '/lab-tests', 'POST', { ...test, hospitalId: foreign.tenant }, 400);
  await mutate(senior, '/lab-tests', 'POST', { ...test, referenceRanges: [range, { ...range, sex: null }] }, 400);
  setAuditFailure(true);
  try { await mutate(senior, '/lab-tests', 'POST', test, 503); } finally { setAuditFailure(false); }
  assert.equal((await request(senior, search)).meta.total, 0);
  const attempts = await Promise.all([senior, second].map(c => mutate(c, '/lab-tests', 'POST', test, [201, 409])));
  assert.deepEqual(attempts.map(r => r.status).sort(), [201, 409]);
  const { id } = attempts.find(r => r.status === 201).data;
  const created = (await request(doctor, search + '&limit=1')).data[0];
  assert.equal(created.id, id);
  assert.equal(created.hospitalId, senior.tenant);
  assert.equal(created.charge, '125.50');
  assert.equal(created.referenceRanges.length, 2);
  assert.deepEqual(created.referenceRanges.map(r => r.sex).sort(), ['female', 'male']);
  assert.ok(created.referenceRanges.every(r => r.lower === '1.1000' && r.upper === '2.3000' && r.unit === range.unit));
  assert.equal((await request(lab, search)).meta.total, 1);
  assert.equal((await request(foreign, search)).meta.total, 0);
  assert.equal((await request(senior, '/lab-tests?search=%25_')).meta.total, 0);
  await request(doctor, '/lab-tests?status=ALL', { expected: 403 });
  await mutate(foreign, `/lab-tests/${id}`, 'PATCH', update, 404);
  await mutate(lab, `/lab-tests/${id}`, 'PATCH', update, 403);
  setAuditFailure(true);
  try { await mutate(senior, `/lab-tests/${id}`, 'PATCH', { ...update, referenceRanges: [] }, 503); } finally { setAuditFailure(false); }
  const unchanged = (await request(senior, search)).data[0];
  assert.equal(unchanged.charge, '125.50');
  assert.deepEqual(unchanged.referenceRanges, created.referenceRanges);
  await mutate(senior, `/lab-tests/${id}`, 'PATCH', { ...update, referenceRanges: [{ ...range, lower: '1.2' }] });
  assert.equal((await request(doctor, search)).data[0].referenceRanges[0].lower, '1.2000');
  await mutate(senior, `/lab-tests/${id}`, 'PATCH', { ...update, active: false });
  assert.equal((await request(doctor, search)).meta.total, 0);
  assert.equal((await request(lab, search + '&status=INACTIVE')).meta.total, 1);
  await db.$executeRaw`UPDATE "HospitalMembership" SET "labApprovalAllowed"=false,"updatedAt"=clock_timestamp() WHERE "userId"=${senior.id}::uuid`;
  await mutate(senior, `/lab-tests/${id}`, 'PATCH', update, 403);
  await mutate(second, `/lab-tests/${id}`, 'PATCH', update);
  assert.equal((await request(doctor, search)).data[0].charge, '19.25');
  console.log('PASS laboratory catalogue, senior grant revocation, concurrent duplicate protection, exact demographic ranges, literal search, tenant scope and atomic audit rollback');
}
module.exports = { labCatalogueScenario };
