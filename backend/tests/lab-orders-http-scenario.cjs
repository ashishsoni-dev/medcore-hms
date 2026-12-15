const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { fictionalPdf } = require('./attachment-fixture.cjs');
const { assertPublished, assertInbox, assertLinkedRecord } = require('./notification-publisher-http.cjs');

// Use only the disposable integration database. A historical confirmed visit is
// a fixture; encounter start/completion and all laboratory actions use HTTP.
async function labOrdersScenario({ db, clients, departmentId, request, mutate, clinicalKey, nextScenarioRateWindow, setAuditFailure, setInvoiceAuditFailure, setNotificationFailure }) {
  const { doctor1: otherDoctor, doctor2: doctor, patient2: patient, patient1: otherPatient, foreignPatient, reception, foreign: foreignReception, lab, secondSeniorLab: senior, foreignSeniorLab: foreignLab, accountant } = clients;
  const h = doctor.tenant, slot = randomUUID(), visit = randomUUID();
  await db.$executeRaw`INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt") VALUES (${slot}::uuid,${h}::uuid,${doctor.doctorId}::uuid,${departmentId}::uuid,clock_timestamp()-interval '7 days',clock_timestamp()-interval '7 days'+interval '30 minutes',clock_timestamp())`;
  await db.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status","updatedAt") SELECT ${visit}::uuid,"hospitalId",${patient.patientId}::uuid,"doctorId","departmentId","id","startsAt","endsAt",'CONFIRMED',clock_timestamp() FROM "AppointmentSlot" WHERE "id"=${slot}::uuid`;
  await mutate(doctor, `/appointments/${visit}/status`, 'PATCH', { version: 0, status: 'IN_PROGRESS' });
  const [record] = await db.$queryRaw`SELECT "id" FROM "MedicalRecord" WHERE "hospitalId"=${h}::uuid AND "appointmentId"=${visit}::uuid`;
  assert.ok(record);
  const test = (name, charge) => ({ name, category: 'Fictional order tests', charge, referenceRanges: [{ unit: 'fictional unit', lower: '1', upper: '2', sex: null, minAgeYears: null, maxAgeYears: null }] });
  const first = (await mutate(senior, '/lab-tests', 'POST', test('Fictional Order Test A', '120.50'), 201)).data.id;
  const second = (await mutate(senior, '/lab-tests', 'POST', test('Fictional Order Test B', '19.25'), 201)).data.id;
  const outsider = (await mutate(foreignLab, '/lab-tests', 'POST', test('Fictional Foreign Order Test', '10.00'), 201)).data.id;
  const body = { medicalRecordId: record.id, testIds: [first, second] };
  const list = `/lab-orders?medicalRecordId=${record.id}`;
  await mutate(reception, '/lab-orders', 'POST', body, 403);
  await mutate(lab, '/lab-orders', 'POST', body, 403);
  await mutate(otherDoctor, '/lab-orders', 'POST', body, 404);
  await mutate(doctor, '/lab-orders', 'POST', { ...body, hospitalId: foreignLab.tenant }, 400);
  await mutate(doctor, '/lab-orders', 'POST', { ...body, testIds: [first, first] }, 400);
  await mutate(doctor, '/lab-orders', 'POST', { ...body, testIds: [first, outsider] }, 404);
  setAuditFailure(true);
  try { await mutate(doctor, '/lab-orders', 'POST', body, 503); } finally { setAuditFailure(false); }
  assert.equal((await request(lab, list)).meta.total, 0);
  const created = (await mutate(doctor, '/lab-orders', 'POST', body, 201)).data;
  assert.deepEqual(created, { id: created.id, hospitalId: h, status: 'ORDERED', sampleCollectedAt: null });
  await mutate(doctor, '/lab-orders', 'POST', { ...body, testIds: [second] }, 409);
  const id = created.id, path = `/lab-orders/${id}`;
  const item = (await request(doctor, list + '&status=ORDERED&limit=1')).data[0];
  assert.equal(item.id, id);
  assert.equal(item.patientId, patient.patientId);
  assert.equal(item.doctorId, doctor.doctorId);
  assert.equal(item.hospitalId, h);
  assert.deepEqual(item.testIds.sort(), [first, second].sort());
  assert.equal(item.tests.find(t => t.testId === first).charge, '120.50');
  assert.equal(item.tests.find(t => t.testId === second).charge, '19.25');
  assert.ok(!('results' in item) && !('collectedById' in item));
  for (const c of [otherDoctor, patient, otherPatient, foreignPatient, foreignReception, foreignLab]) assert.equal((await request(c, list)).meta.total, 0);
  await request(patient, '/lab-orders?status=ORDERED', { expected: 403 });
  await request(accountant, '/lab-orders', { expected: 403 });
  assert.equal((await request(lab, list + '&search=%25_')).meta.total, 0);
  assert.equal((await request(lab, list + '&search=Fictional%20Order%20Test%20B')).meta.total, 1);
  assert.equal((await request(lab, list + '&page=2&limit=1')).data.length, 0);
  // Editing the catalogue cannot reprice an existing order or replace its ranges.
  await mutate(senior, `/lab-tests/${first}`, 'PATCH', { category: 'Fictional order tests', charge: '300.00', active: false });
  await mutate(senior, `/lab-tests/${first}`, 'PATCH', { category: 'Fictional order tests', charge: '300.00', active: false, referenceRanges: [] }, 409);
  assert.equal((await request(lab, list)).data[0].tests.find(t => t.testId === first).charge, '120.50');
  await mutate(doctor, '/lab-orders', 'POST', { ...body, testIds: [first] }, 404);
  await mutate(lab, path + '/status', 'PATCH', { status: 'PROCESSING' }, 409);
  await mutate(foreignReception, path + '/collect', 'POST', { confirmed: true }, 404);
  await mutate(doctor, path + '/collect', 'POST', { confirmed: true }, 403);
  await mutate(lab, path + '/collect', 'POST', { confirmed: true, sampleCollectedAt: '2000-01-01' }, 400);
  // A completed visit may still have an outstanding laboratory order.
  await mutate(doctor, `/appointments/${visit}/status`, 'PATCH', { version: 1, status: 'COMPLETED' });
  await mutate(doctor, '/lab-orders', 'POST', body, 409);
  setAuditFailure(true);
  try { await mutate(reception, path + '/collect', 'POST', { confirmed: true }, 503); } finally { setAuditFailure(false); }
  assert.equal((await request(reception, list)).data[0].sampleCollectedAt, null);
  const race = await Promise.all([reception, lab].map(c => mutate(c, path + '/collect', 'POST', { confirmed: true }, [201, 409])));
  assert.deepEqual(race.map(x => x.status).sort(), [201, 409]);
  const receipt = race.find(x => x.status === 201).data;
  assert.equal(receipt.status, 'SAMPLE_COLLECTED');
  assert.ok(Number.isFinite(Date.parse(receipt.sampleCollectedAt)));
  const [saved] = await db.$queryRaw`SELECT "collectedById","sampleCollectedAt" FROM "LabOrder" WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid`;
  assert.equal(saved.collectedById, race[0].status === 201 ? reception.id : lab.id);
  assert.equal(saved.sampleCollectedAt.toISOString(), receipt.sampleCollectedAt);
  await mutate(reception, path + '/status', 'PATCH', { status: 'PROCESSING' }, 403);
  await mutate(foreignLab, path + '/status', 'PATCH', { status: 'PROCESSING' }, 404);
  await mutate(lab, path + '/status', 'PATCH', { status: 'APPROVED' }, 400);
  setAuditFailure(true);
  try { await mutate(lab, path + '/status', 'PATCH', { status: 'PROCESSING' }, 503); } finally { setAuditFailure(false); }
  assert.equal((await request(lab, list)).data[0].status, 'SAMPLE_COLLECTED');
  const processing = (await mutate(lab, path + '/status', 'PATCH', { status: 'PROCESSING' })).data;
  assert.equal(processing.status, 'PROCESSING');
  assert.equal(processing.sampleCollectedAt, receipt.sampleCollectedAt);
  await mutate(lab, path + '/status', 'PATCH', { status: 'PROCESSING' }, 409);
  assert.equal((await request(patient, list)).meta.total, 0);
  assert.equal((await request(doctor, list + '&status=PROCESSING')).meta.total, 1);
  const [counts] = await db.$queryRaw`SELECT (SELECT count(*)::int FROM "AuditLog" WHERE "hospitalId"=${h}::uuid AND "entityId"=${id} AND "action" IN ('LAB_ORDER_CREATED','LAB_SAMPLE_COLLECTED','LAB_PROCESSING_STARTED')) AS audits,(SELECT count(*)::int FROM "Invoice" WHERE "hospitalId"=${h}::uuid AND "appointmentId"=${visit}::uuid) AS invoices`;
  assert.deepEqual(counts, { audits: 3, invoices: 0 });
  console.log('PASS laboratory orders, frozen multi-test charges, current doctor assignment, patient/tenant scope, sample collection race, processing transitions and audit rollback');

  await nextScenarioRateWindow('laboratory PDF staging and result submission');
  const pdf = fictionalPdf(), uploadPath = path + '/attachments', stagedPath = path + '/report?format=uploads';
  const form = (name, bytes = pdf) => { const data = new FormData(); data.append('file', new Blob([bytes], { type: 'application/pdf' }), name); return data; };
  const upload = (c, name, expected = 201, csrf = true, bytes = pdf) => request(c, uploadPath, { method: 'POST', body: form(name, bytes), expected, csrf });
  const download = (c, attachmentId, expected = 200) => request(c, path + '/report?attachmentId=' + attachmentId, { expected, binary: true });
  await upload(lab, 'Old report.pdf', 403, false);
  await upload(patient, 'Old report.pdf', 403);
  await upload(doctor, 'Old report.pdf', 403);
  await upload(foreignLab, 'Old report.pdf', 404);
  await upload(lab, 'Bad.pdf', 400, true, Buffer.from('not a PDF'));
  await upload(lab, 'Active.pdf', 400, true, fictionalPdf('/OpenAction (blocked)'));
  await request(lab, uploadPath, { method: 'POST', body: {}, expected: 415 });
  setAuditFailure(true);
  try { await upload(lab, 'Old report.pdf', 503); } finally { setAuditFailure(false); }
  assert.deepEqual((await request(lab, stagedPath)).data, []);
  const oldPdf = (await upload(lab, 'Old report.pdf')).data;
  assert.equal(oldPdf.hospitalId, h); assert.equal(oldPdf.orderId, id); assert.equal(oldPdf.sizeBytes, pdf.length);
  assert.equal((await upload(lab, 'Old report.pdf')).data.id, oldPdf.id);
  assert.deepEqual((await request(senior, stagedPath)).data, [oldPdf]);
  const encrypted = await readFile(join(process.env.MEDCORE_ATTACHMENT_DIR, h, oldPdf.id + '.bin'));
  assert.equal(encrypted.length, pdf.length + 29); assert.ok(!encrypted.includes(Buffer.from('%PDF-')));
  assert.deepEqual((await download(lab, oldPdf.id)).bytes, pdf);
  await download(patient, oldPdf.id, 404);
  await download(doctor, oldPdf.id, 404);
  await download(foreignLab, oldPdf.id, 404);
  const resultBody = { expectedRevision: 0, results: [
    { testId: first, value: '2.0001', unit: 'fictional unit', attachmentId: oldPdf.id },
    { testId: second, value: '1.0000', unit: 'fictional unit' },
  ] };
  const resultPath = path + '/result';
  for (const c of [doctor, reception, patient, accountant]) await mutate(c, resultPath, 'PATCH', resultBody, 403);
  await mutate(foreignLab, resultPath, 'PATCH', resultBody, 404);
  await mutate(lab, resultPath, 'PATCH', { ...resultBody, expectedRevision: 1 }, 409);
  await mutate(lab, resultPath, 'PATCH', { ...resultBody, results: [{ ...resultBody.results[0], attachmentId: randomUUID() }, resultBody.results[1]] }, 404);
  await mutate(lab, resultPath, 'PATCH', { ...resultBody, results: [resultBody.results[0]] }, 400);
  await mutate(lab, resultPath, 'PATCH', { ...resultBody, results: [{ ...resultBody.results[0], unit: 'wrong unit' }, resultBody.results[1]] }, 400);
  await mutate(lab, resultPath, 'PATCH', { ...resultBody, results: [{ ...resultBody.results[0], abnormal: false }, resultBody.results[1]] }, 400);
  setAuditFailure(true);
  try { await mutate(lab, resultPath, 'PATCH', resultBody, 503); } finally { setAuditFailure(false); }
  const storedResults = () => db.$queryRaw`SELECT v."revision",v."recordedById",v."abnormal",v."unit",v."keyVersion",pgp_sym_decrypt(v."valueCiphertext",${clinicalKey}::text) AS snapshot,t."testId" FROM "LabResult" v JOIN "LabOrderTest" t ON t."hospitalId"=v."hospitalId" AND t."id"=v."orderTestId" WHERE t."hospitalId"=${h}::uuid AND t."orderId"=${id}::uuid ORDER BY t."testId",v."revision"`;
  assert.equal((await storedResults()).length, 0);
  assert.equal((await request(lab, list)).data[0].status, 'PROCESSING');
  const concurrent = await Promise.all([lab, senior].map(c => mutate(c, resultPath, 'PATCH', resultBody, [200, 409])));
  assert.deepEqual(concurrent.map(x => x.status).sort(), [200, 409]);
  const submitted = concurrent.find(x => x.status === 200).data;
  assert.equal(submitted.status, 'PENDING_APPROVAL');
  assert.equal(submitted.revision, 1);
  assert.equal(submitted.hospitalId, h);
  assert.equal(submitted.sampleCollectedAt, receipt.sampleCollectedAt);
  assert.equal(submitted.results.find(r => r.testId === first).abnormal, true);
  assert.equal(submitted.results.find(r => r.testId === first).attachmentId, oldPdf.id);
  assert.deepEqual((await download(senior, oldPdf.id)).bytes, pdf);
  await upload(lab, 'Late.pdf', 409);
  await download(patient, oldPdf.id, 404);
  assert.equal(submitted.results.find(r => r.testId === second).abnormal, false);
  const rows = await storedResults();
  assert.equal(rows.length, 2);
  for (const row of rows) {
    const projected = submitted.results.find(r => r.testId === row.testId);
    const snapshot = JSON.parse(row.snapshot);
    assert.equal(snapshot.version, 1);
    assert.equal(snapshot.value, projected.value);
    assert.deepEqual(snapshot.referenceRange, projected.referenceRange);
    assert.equal(row.abnormal, projected.abnormal);
    assert.equal(row.unit, projected.unit);
    assert.equal(row.keyVersion, 1);
    assert.equal(row.revision, 1);
    assert.equal(row.recordedById, concurrent[0].status === 200 ? lab.id : senior.id);
  }
  await mutate(lab, resultPath, 'PATCH', resultBody, 409);
  const latestOrder = (await request(doctor, list)).data[0];
  assert.equal(latestOrder.status, 'PENDING_APPROVAL');
  assert.ok(!('results' in latestOrder));
  assert.equal((await request(patient, list)).meta.total, 0);
  const [final] = await db.$queryRaw`SELECT (SELECT count(*)::int FROM "AuditLog" WHERE "hospitalId"=${h}::uuid AND "entityId"=${id} AND "action"='LAB_RESULTS_SUBMITTED') AS audits,(SELECT count(*)::int FROM "Invoice" WHERE "hospitalId"=${h}::uuid AND "appointmentId"=${visit}::uuid) AS invoices`;
  assert.deepEqual(final, { audits: 1, invoices: 0 });
  console.log('PASS encrypted structured laboratory results, exact abnormal flags, concurrent revision protection, unapproved patient isolation and atomic audit rollback');

  // Separate auth and API rate windows for the senior review workflow, using only the
  // disposable test instance's randomized counters (as in the other scenarios).
  await nextScenarioRateWindow();
  const reportPath = path + '/report', detailPath = reportPath + '?format=detail';
  const pendingDetail = (await request(senior, detailPath)).data;
  assert.equal(pendingDetail.status, 'PENDING_APPROVAL');
  assert.equal(pendingDetail.revision, 1);
  assert.equal(pendingDetail.results.find(r => r.testId === first).value, '2.0001');
  for (const c of [doctor, patient, foreignLab]) await request(c, detailPath, { expected: 404 });
  await request(lab, reportPath, { expected: 404 });
  await request(accountant, detailPath, { expected: 403 });
  await request(lab, detailPath + '&hospitalId=' + h, { expected: 400 });
  const reviewPath = path + '/review', approve = { expectedRevision: 1, approved: true };
  const rejectedBody = { expectedRevision: 1, approved: false, reason: 'Fictional repeat requested' };
  const revoked = clients.seniorLab;
  for (const c of [lab, revoked, doctor, reception, patient, accountant]) await mutate(c, reviewPath, 'POST', approve, 403);
  await mutate(foreignLab, reviewPath, 'POST', approve, 404);
  await mutate(senior, reviewPath, 'POST', { approved: true }, 400);
  await mutate(senior, reviewPath, 'POST', { ...approve, expectedRevision: 2 }, 409);
  await mutate(senior, reviewPath, 'POST', { ...approve, approved: false }, 400);
  await mutate(senior, reviewPath, 'POST', { ...approve, hospitalId: foreignLab.tenant }, 400);
  const stateCounts = async () => (await db.$queryRaw`SELECT o."status"::text AS status,o."approvedAt",(SELECT count(*)::int FROM "LabApproval" x WHERE x."hospitalId"=o."hospitalId" AND x."orderId"=o."id") AS reviews,(SELECT count(*)::int FROM "Invoice" i WHERE i."hospitalId"=o."hospitalId" AND i."appointmentId"=${visit}::uuid) AS invoices FROM "LabOrder" o WHERE o."hospitalId"=${h}::uuid AND o."id"=${id}::uuid`)[0];
  const unchanged = { status: 'PENDING_APPROVAL', approvedAt: null, reviews: 0, invoices: 0 };
  setAuditFailure(true);
  try { await mutate(senior, reviewPath, 'POST', rejectedBody, 503); } finally { setAuditFailure(false); }
  assert.deepEqual(await stateCounts(), unchanged);
  const rejected = (await mutate(senior, reviewPath, 'POST', rejectedBody, 201)).data;
  assert.deepEqual(rejected, { id, hospitalId: h, status: 'REJECTED', sampleCollectedAt: receipt.sampleCollectedAt, approvedAt: null, revision: 1 });
  assert.deepEqual(await stateCounts(), { ...unchanged, status: 'REJECTED', reviews: 1 });
  await assertPublished(db, 'LAB_REPORT_APPROVED', h, id, []);
  const rejectedDetail = (await request(lab, detailPath)).data;
  assert.equal(rejectedDetail.revision, 1);
  assert.equal(rejectedDetail.rejectionReason, rejectedBody.reason);
  await request(patient, detailPath, { expected: 404 });
  assert.equal((await request(patient, list)).meta.total, 0);
  await mutate(senior, reviewPath, 'POST', approve, 409);
  await mutate(lab, resultPath, 'PATCH', resultBody, 409);
  await nextScenarioRateWindow('laboratory PDF replacement and approval');
  await mutate(lab, resultPath, 'PATCH', { ...resultBody, expectedRevision: 1 }, 404);
  const newPdf = (await upload(lab, 'Corrected report.pdf')).data;
  const unusedPdf = (await upload(lab, 'Unused report.pdf')).data;
  assert.notEqual(newPdf.id, oldPdf.id);
  const replacement = { expectedRevision: 1, results: [{ ...resultBody.results[0], attachmentId: newPdf.id }, { testId: second, value: null, unit: null, attachmentId: newPdf.id }] };
  const revised = (await mutate(lab, resultPath, 'PATCH', replacement)).data;
  assert.deepEqual(revised.results.find(r => r.testId === second), { testId: second, value: null, unit: null, attachmentId: newPdf.id, abnormal: null, referenceRange: null });
  assert.equal((await storedResults()).find(r => r.revision === 2 && r.testId === second).snapshot, null);
  await download(senior, oldPdf.id, 404);
  await download(patient, newPdf.id, 404);
  assert.deepEqual((await download(senior, newPdf.id)).bytes, pdf);
  assert.equal(revised.revision, 2);
  assert.equal((await storedResults()).length, 4);
  await mutate(senior, reviewPath, 'POST', approve, 409);
  const approval = { ...approve, expectedRevision: 2 };
  setInvoiceAuditFailure(true);
  try { await mutate(senior, reviewPath, 'POST', approval, 503); } finally { setInvoiceAuditFailure(false); }
  assert.deepEqual(await stateCounts(), { ...unchanged, reviews: 1 });
  setAuditFailure(true);
  try { await mutate(senior, reviewPath, 'POST', approval, 503); } finally { setAuditFailure(false); }
  assert.deepEqual(await stateCounts(), { ...unchanged, reviews: 1 });
  assert.equal((await request(patient, list)).meta.total, 0);
  setNotificationFailure(true);
  try { await mutate(senior, reviewPath, 'POST', approval, 503); } finally { setNotificationFailure(false); }
  assert.deepEqual(await stateCounts(), { ...unchanged, reviews: 1 });
  await assertPublished(db, 'LAB_REPORT_APPROVED', h, id, []);
  // Restore the previously revoked senior fixture for a real two-actor race.
  await db.$executeRaw`UPDATE "HospitalMembership" SET "labApprovalAllowed"=true,"updatedAt"=clock_timestamp() WHERE "userId"=${revoked.id}::uuid AND "hospitalId"=${h}::uuid`;
  const decisions = await Promise.all([senior, revoked].map(c => mutate(c, reviewPath, 'POST', approval, [201, 409])));
  assert.deepEqual(decisions.map(r => r.status).sort(), [201, 409]);
  const approved = decisions.find(r => r.status === 201).data;
  assert.deepEqual(approved, { id, hospitalId: h, status: 'APPROVED', sampleCollectedAt: receipt.sampleCollectedAt, approvedAt: approved.approvedAt, revision: 2 });
  const savedState = await stateCounts();
  assert.deepEqual(savedState, { status: 'APPROVED', approvedAt: new Date(approved.approvedAt), reviews: 2, invoices: 1 });
  assert.ok(savedState.approvedAt >= new Date(receipt.sampleCollectedAt));
  const reviews = await db.$queryRaw`SELECT "approved","reviewedById","keyVersion",pgp_sym_decrypt("reasonCiphertext",${clinicalKey}::text) AS snapshot FROM "LabApproval" WHERE "hospitalId"=${h}::uuid AND "orderId"=${id}::uuid ORDER BY "createdAt","id"`;
  assert.deepEqual(reviews.map(r => r.approved), [false, true]);
  assert.equal(reviews[0].reviewedById, senior.id);
  assert.equal(reviews[1].reviewedById, decisions[0].status === 201 ? senior.id : revoked.id);
  const revisionIds = await db.$queryRaw`SELECT v."id",v."revision" FROM "LabResult" v JOIN "LabOrderTest" t ON t."hospitalId"=v."hospitalId" AND t."id"=v."orderTestId" WHERE t."hospitalId"=${h}::uuid AND t."orderId"=${id}::uuid ORDER BY t."id"`;
  for (const [i, r] of reviews.entries()) {
    assert.equal(r.keyVersion, 1);
    assert.deepEqual(JSON.parse(r.snapshot), { version: 1, revision: i + 1, resultIds: revisionIds.filter(v => v.revision === i + 1).map(v => v.id), reason: i === 0 ? rejectedBody.reason : null });
  }
  const [invoice] = await db.$queryRaw`SELECT "id","total"::text AS total,"status"::text AS status FROM "Invoice" WHERE "hospitalId"=${h}::uuid AND "appointmentId"=${visit}::uuid`;
  assert.equal(invoice.status, 'DRAFT');
  assert.equal(invoice.total, '639.75');
  const charges = await db.$queryRaw`SELECT "sourceId","source"::text AS source,"quantity","amount"::text AS amount FROM "InvoiceItem" WHERE "hospitalId"=${h}::uuid AND "invoiceId"=${invoice.id}::uuid`;
  assert.equal(charges.length, 3);
  const labCharges = charges.filter(c => c.source === 'LAB');
  assert.equal(labCharges.length, 2);
  assert.deepEqual(labCharges.map(c => c.sourceId).sort(), item.tests.map(t => t.id).sort());
  assert.deepEqual(labCharges.map(c => c.amount).sort(), ['120.50','19.25']);
  assert.ok(labCharges.every(c => c.quantity === 1));
  assert.ok(charges.some(c => c.source === 'CONSULTATION' && c.amount === '500.00'));
  const ownApproved = (await request(patient, list)).data;
  assert.equal(ownApproved.length, 1);
  assert.equal(ownApproved[0].approvedAt, approved.approvedAt);
  assert.equal(ownApproved[0].status, 'APPROVED');
  assert.ok(!('results' in ownApproved[0]) && !('reason' in ownApproved[0]));
  for (const c of [otherDoctor, otherPatient, foreignPatient, foreignLab]) assert.equal((await request(c, list)).meta.total, 0);
  await request(patient, `/invoices/${invoice.id}`, { expected: 404 });
  await mutate(lab, resultPath, 'PATCH', { ...resultBody, expectedRevision: 2 }, 409);
  await mutate(senior, reviewPath, 'POST', approval, 409);
  const [auditCounts] = await db.$queryRaw`SELECT count(*) FILTER (WHERE "action"='LAB_REPORT_APPROVED')::int AS approved,count(*) FILTER (WHERE "action"='LAB_REPORT_REJECTED')::int AS rejected FROM "AuditLog" WHERE "hospitalId"=${h}::uuid AND "entityId"=${id}`;
  assert.deepEqual(auditCounts, { approved: 1, rejected: 1 });
  assert.equal((await storedResults()).length, 4);
  console.log('PASS senior laboratory review, encrypted revision binding, rejection and replacement, atomic billing/audit rollback, concurrent approval and own-approved patient visibility');
  await nextScenarioRateWindow('approved laboratory report event publication');
  const noticeIds = await assertPublished(db, 'LAB_REPORT_APPROVED', h, id, [patient, doctor]);
  for (const c of [patient, doctor]) await assertInbox(request, c, 'LAB_REPORT_APPROVED', id, noticeIds.get(c.id));
  for (const c of [otherPatient, otherDoctor, foreignPatient, lab]) await assertInbox(request, c, 'LAB_REPORT_APPROVED', id);
  await assertPublished(db, 'INVOICE_GENERATED', h, invoice.id, []);
  console.log('PASS approved laboratory report events for patient and treating doctor only, rejection exclusion, duplicate prevention and billing rollback');
  await nextScenarioRateWindow('authorized laboratory notification record links');
  for (const c of [patient, doctor]) assert.equal((await assertLinkedRecord(request,c,noticeIds.get(c.id),'LAB_REPORT_APPROVED','LabOrder',id)).status,'APPROVED');
  await request(otherPatient, `/notifications/${noticeIds.get(patient.id)}/record`, {expected:404});
  await request(otherDoctor, `/notifications/${noticeIds.get(doctor.id)}/record`, {expected:404});
  console.log('PASS exact approved laboratory record links and current patient/doctor scope');
  await nextScenarioRateWindow('laboratory report detail and PDF');
  for (const c of [doctor, patient, lab]) {
    const report = (await request(c, detailPath)).data;
    assert.equal(report.hospitalId, h);
    assert.equal(report.id, id);
    assert.equal(report.patientId, patient.patientId);
    assert.equal(report.status, 'APPROVED');
    assert.equal(report.revision, 2);
    assert.equal(report.approvedAt, approved.approvedAt);
    assert.equal(report.rejectionReason, null);
    assert.deepEqual(report.results.map(({ testName, ...result }) => { assert.ok(testName); return result; }), revised.results);
    assert.ok(!JSON.stringify(report).includes(rejectedBody.reason));
  }
  for (const c of [otherDoctor, otherPatient, foreignPatient, foreignLab]) {
    await request(c, detailPath, { expected: 404 });
    await request(c, reportPath, { expected: 404 });
  }
  await request(reception, detailPath, { expected: 403 });
  await request(patient, reportPath, { pdfResponse: true });
  await request(doctor, reportPath, { pdfResponse: true });
  console.log('PASS laboratory report revision binding, pre-approval isolation, scoped rejection feedback and approved PDF downloads');
  await nextScenarioRateWindow('private laboratory PDF downloads');
  for (const c of [doctor, patient, lab]) { assert.deepEqual((await download(c, newPdf.id)).bytes, pdf); await download(c, oldPdf.id, 404); await download(c, unusedPdf.id, 404); }
  for (const c of [otherDoctor, otherPatient, foreignPatient, foreignLab]) await download(c, newPdf.id, 404);
  await request(patient, stagedPath, { expected: 403 });
  await upload(lab, 'Late.pdf', 409);
  // The immutable result rows retain their original PDF links after replacement.
  const links = await db.$queryRaw`SELECT v."revision",v."attachmentId",t."testId" FROM "LabResult" v JOIN "LabOrderTest" t ON t."hospitalId"=v."hospitalId" AND t."id"=v."orderTestId" WHERE t."hospitalId"=${h}::uuid AND t."orderId"=${id}::uuid`;
  assert.equal(links.find(r => r.revision === 1 && r.testId === first).attachmentId, oldPdf.id);
  assert.ok(links.filter(r => r.revision === 2).every(r => r.attachmentId === newPdf.id));
  console.log('PASS private laboratory PDF uploads, encryption, audit rollback, attachment-only results, immutable revision links and approved download scope');
  await nextScenarioRateWindow('invoice finalization with frozen laboratory charges');
  const issued = (await mutate(accountant, `/invoices/${invoice.id}/finalize`, 'POST', { confirmed: true, expectedTotal: '639.75' }, 201)).data;
  assert.equal(issued.status, 'ISSUED');
  assert.equal(issued.total, '639.75');
  assert.equal(issued.outstanding, '639.75');
  assert.deepEqual((await request(patient, `/invoices/${invoice.id}`)).data, issued);
  await request(otherPatient, `/invoices/${invoice.id}`, { expected: 404 });
  await assertPublished(db, 'INVOICE_GENERATED', h, invoice.id, [patient]);
  console.log('PASS invoice finalization preserves approved laboratory charge snapshots and own-patient visibility');
}
module.exports = { labOrdersScenario };
