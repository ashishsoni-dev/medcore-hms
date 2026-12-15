const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { labReportFormat, readReviewSnapshot, readResultSnapshot, labReportHtml } = require('../dist/laboratory/report-policy.js');
const { authorizeLabReport, readLabReport } = require('../dist/laboratory/report-service.js');
const id = randomUUID(), hospitalId = randomUUID(), doctorId = randomUUID(), patientId = randomUUID(), testId = randomUUID(), resultId = randomUUID(), rangeId = randomUUID();
const key = '0123456789abcdef'.repeat(4), collected = new Date('2026-12-12T09:00:00Z'), approvedAt = new Date('2026-12-12T10:00:00Z');
const actor = (role = 'LAB_TECHNICIAN') => ({ role, id: randomUUID(), hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId, active: true, emailVerified: true, permissions: roleGrants(role, false), ...(role === 'DOCTOR' ? { doctorId } : {}), ...(role === 'PATIENT' ? { patientId } : {}) });
const header = { id, hospitalId, hospitalName: 'Fictional <Hospital>', patientId, patientName: 'Fictional <Patient>', patientNumber: 'MC-01', doctorId, doctorName: 'Fictional Doctor', medicalRecordId: randomUUID(), status: 'APPROVED', createdAt: collected, sampleCollectedAt: collected, approvedAt };
const range = { id: rangeId, lower: '1.0000', upper: '2.0000' };
const value = JSON.stringify({ version: 1, value: '2.0001', referenceRange: range });
const row = { id: randomUUID(), testId, name: 'Fictional <Test>', resultId, revision: 2, snapshot: value, unit: 'fictional unit', abnormal: true };
const decision = { approved: true, snapshot: JSON.stringify({ version: 1, revision: 2, resultIds: [resultId], reason: 'Private review note' }) };
const state = (status, date = null) => ({ ...header, status, approvedAt: date });
function fake(answers = []) {
  const calls = [];
  return { calls, tx: { $queryRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params }); assert.ok(answers.length, 'Unexpected query'); return answers.shift(); }, $executeRaw: async () => { assert.fail('Read must not write'); } } };
}
const code = n => e => e.status === n;
const read = (f, user = actor(), pdf = false, secret = key) => readLabReport(f.tx, user, id, secret, pdf);
const ready = (h = header, r = [row], d = [decision]) => [[{}], [h], r, d];
test('report query accepts only default PDF or explicit detail; snapshot parsers reject malformed and inconsistent stored content', () => {
  assert.equal(labReportFormat({}), 'pdf'); assert.equal(labReportFormat({ format: 'detail' }), 'detail');
  for (const x of [null, [], { format: ['detail'] }, { format: 'pdf' }, { format: 'detail', hospitalId }]) assert.equal(labReportFormat(x), null);
  assert.equal(readResultSnapshot(testId, value, row.unit, true).abnormal, true);
  assert.equal(readResultSnapshot(testId, value, row.unit, false), null);
  assert.equal(readResultSnapshot(testId, '{', row.unit, true), null);
  assert.equal(readResultSnapshot(testId, JSON.stringify({ version: 1, value: 'Text', referenceRange: null }), null, null).abnormal, null);
  assert.equal(readResultSnapshot(testId, JSON.stringify({ version: 1, value: 'Text', referenceRange: null }), null, false), null);
  assert.equal(readReviewSnapshot(decision.snapshot, true).revision, 2);
  for (const d of [{ version: 1, revision: 0, resultIds: [resultId], reason: null }, { version: 1, revision: 2, resultIds: [resultId, resultId], reason: null }, { version: 1, revision: 2, resultIds: [resultId], reason: null, hospitalId }]) assert.equal(readReviewSnapshot(JSON.stringify(d), true), null);
  assert.equal(readReviewSnapshot(JSON.stringify({ version: 1, revision: 2, resultIds: [resultId], reason: null }), false), null);
});
test('only scoped doctor, patient and technician may read; forbidden or missing identities fail before decrypting', async () => {
  for (const user of [...ROLES.filter(r => !['DOCTOR','PATIENT','LAB_TECHNICIAN'].includes(r)).map(actor), { ...actor('PATIENT'), patientId: undefined }, { ...actor('DOCTOR'), doctorId: undefined }, { ...actor(), active: false }, { ...actor(), permissions: [] }]) {
    const f = fake(); await assert.rejects(read(f, user), code(403)); assert.equal(f.calls.length, 0);
  }
  for (const user of [actor('DOCTOR'), actor('PATIENT'), actor()]) {
    const f = fake([[{}], []]); await assert.rejects(read(f, user), code(404)); assert.equal(f.calls.length, 2); assert.ok(!f.calls.some(c => c.sql.includes('pgp_sym_decrypt'))); assert.match(f.calls[1].sql, /o\."hospitalId"=.*o\."id"=/); assert.ok(f.calls[1].params.includes(user.hospitalId));
  }
  for (const user of [{ ...actor('PATIENT'), patientId: randomUUID() }, { ...actor('DOCTOR'), doctorId: randomUUID() }]) await assert.rejects(read(fake(ready()), user), code(404));
  await assert.rejects(read(fake(ready({ ...header, hospitalId: randomUUID() }))), code(404));
});
test('non-approved reports are technician detail only, including rejected feedback and revision zero', async () => {
  const pending = state('PENDING_APPROVAL');
  for (const user of [actor('PATIENT'), actor('DOCTOR')]) await assert.rejects(read(fake(ready(pending)), user), code(404));
  await assert.rejects(read(fake(ready(pending)), actor(), true), code(404));
  const f = fake(ready(pending, [row], [])); const detail = await read(f); assert.equal(detail.revision, 2); assert.equal(detail.rejectionReason, null); assert.equal(f.calls.length, 3);
  const reject = { approved: false, snapshot: JSON.stringify({ version: 1, revision: 2, resultIds: [resultId], reason: 'Fictional repeat' }) };
  const rejected = await read(fake(ready(state('REJECTED'), [row], [reject]))); assert.equal(rejected.rejectionReason, 'Fictional repeat');
  const empty = await read(fake(ready(state('PROCESSING'), [{ ...row, resultId: null, revision: null, snapshot: null, unit: null, abnormal: null }], [])));
  assert.equal(empty.revision, 0); assert.deepEqual(empty.results, []); assert.equal(empty.tests[0].testId, testId);
});
test('approved detail is exact-revision bound, safe and readable for authorized roles only', async () => {
  for (const role of ['PATIENT','DOCTOR','LAB_TECHNICIAN']) {
    const f = fake(ready()); const result = await read(f, actor(role), true);
    assert.equal(result.status, 'APPROVED'); assert.equal(result.revision, 2); assert.deepEqual(result.results, [{ testId, testName: row.name, value: '2.0001', unit: row.unit, abnormal: true, referenceRange: range }]); assert.equal(result.rejectionReason, null);
    const body = JSON.stringify(result); assert.ok(!body.includes(resultId) && !body.includes('Private review note') && !body.includes('snapshot'));
    assert.match(f.calls[2].sql, /t\."hospitalId"=.*t\."orderId"=/); assert.match(f.calls[3].sql, /"hospitalId"=.*"orderId"=/);
  }
  for (const answers of [ready(header, []), ready(header, [{ ...row, revision: 3 }]), ready(header, [{ ...row, snapshot: null }]), ready(header, [{ ...row, resultId: randomUUID() }]), ready(header, [row], []), ready(header, [row], [{ ...decision, approved: false }])]) await assert.rejects(read(fake(answers)), code(503));
  const f = fake([[{}], [header]]); await assert.rejects(read(f, actor(), false, null), code(503)); assert.equal(f.calls.length, 2);
});
test('PDF markup escapes data, renders approved-only values and authorization can be repeated after rendering', async () => {
  const detail = await read(fake(ready()), actor('PATIENT'), true); const html = labReportHtml(detail);
  for (const v of ['&lt;Hospital&gt;','&lt;Patient&gt;','&lt;Test&gt;', 'Outside range', '2.0001', 'Revision 2']) assert.ok(html.includes(v));
  assert.ok(!html.includes('<Patient>') && !html.includes('Private review note') && !html.includes('<script'));
  assert.throws(() => labReportHtml({ ...detail, status: 'PENDING_APPROVAL' }), /Approved report unavailable/);
  const f = fake([[{}], [header]]); assert.equal((await authorizeLabReport(f.tx, actor('PATIENT'), id, true)).id, id); assert.equal(f.calls.length, 2);
});

test('approved report supports attachment-only rows and rejects unavailable or wrong-revision files', async()=>{
  const attachmentId=randomUUID(), pdfRow={...row,snapshot:null,unit:null,abnormal:null,attachmentId,attachmentUsable:true,keyVersion:1};
  const detail=await read(fake(ready(header,[pdfRow])),actor('PATIENT'),true);
  assert.deepEqual(detail.results,[{testId,testName:row.name,value:null,unit:null,abnormal:null,referenceRange:null,attachmentId}]);
  assert.match(labReportHtml(detail),/See attached PDF/);
  for(const altered of [{...pdfRow,attachmentUsable:false},{...pdfRow,keyVersion:2},{...pdfRow,abnormal:true},{...pdfRow,revision:3}]) await assert.rejects(read(fake(ready(header,[altered])),actor('PATIENT'),true),code(503));
});
