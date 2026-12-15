const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { fictionalPdf } = require('./attachment-fixture.cjs');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { attachmentHash, storageKey, uploadPath, LocalAttachmentStorage } = require('../dist/medical-records/attachment-storage.js');
const { uploadLabPdf, listLabPdfs, readLabPdf, assertUnusedLabPdfs } = require('../dist/laboratory/attachment-service.js');
const { labReportFormat } = require('../dist/laboratory/report-policy.js');
const hospitalId = randomUUID(), orderId = randomUUID(), id = randomUUID(), doctorId = randomUUID(), patientId = randomUUID();
const key = '0123456789abcdef'.repeat(4), context = { ip: '127.0.0.1', requestId: randomUUID() }, at = new Date('2026-12-12T12:00:00Z');
const actor = (role = 'LAB_TECHNICIAN') => ({ id: randomUUID(), role, hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId, active: true, emailVerified: true, permissions: roleGrants(role, false), ...(role === 'DOCTOR' ? { doctorId } : {}), ...(role === 'PATIENT' ? { patientId } : {}) });
const bytes = fictionalPdf(), file = { originalname: 'Fictional report.pdf', mimetype: 'application/pdf', size: bytes.length, buffer: bytes };
const stored = { id, hospitalId, orderId, fileName: file.originalname, mimeType: file.mimetype, sizeBytes: file.size, createdAt: at, sha256: attachmentHash(bytes), storageKey: storageKey(hospitalId, id) };
const receipt = { id, hospitalId, orderId, fileName: file.originalname, mimeType: file.mimetype, sizeBytes: file.size, createdAt: at.toISOString() };
const processing = { id: orderId, hospitalId, doctorId, patientId, status: 'PROCESSING', sampleCollectedAt: at.toISOString(), results: [] };
const approved = { ...processing, status: 'APPROVED', results: [{ attachmentId: id }] };
const state = { id: orderId, status: 'PROCESSING', sampleCollectedAt: at };
const status = code => e => e.status === code;
function fake(answers = [], failure = false) {
  const calls = [], writes = [], storageCalls = [];
  return { calls, writes, storageCalls, tx: {
    $queryRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params }); assert.ok(answers.length); return answers.shift(); },
    $executeRaw: async (parts, ...params) => { writes.push({ sql: parts.join('?'), params }); if (failure && params.includes('LAB_PDF_UPLOADED')) throw new Error('audit failure'); return 1; },
  }, storage: { write: async (...args) => { storageCalls.push(['write', ...args]); }, read: async (...args) => { storageCalls.push(['read', ...args]); return bytes; } } };
}
const upload = (f, user = actor(), raw = file, secret = key) => uploadLabPdf(f.tx, user, orderId, raw, secret, context, f.storage);
test('lab upload exception and report query are exact-route only', () => {
  assert.ok(uploadPath.test(`/lab-orders/${orderId}/attachments`));
  for (const path of [`/lab-orders/${orderId}/attachments/`, '/lab-orders/not-id/attachments', `/lab-orders/${orderId}/report`]) assert.ok(!uploadPath.test(path));
  assert.equal(labReportFormat({ format: 'uploads' }), 'uploads');
  assert.equal(labReportFormat({ attachmentId: id }), 'attachment');
  for (const query of [{ attachmentId: [id] }, { attachmentId: '../a' }, { attachmentId: id, format: 'detail' }]) assert.equal(labReportFormat(query), null);
});
test('upload denies non-technicians, revoked grants, invalid PDFs and wrong states before file writes', async () => {
  for (const user of [...ROLES.filter(r => r !== 'LAB_TECHNICIAN').map(actor), { ...actor(), permissions: [] }]) { const f = fake(); await assert.rejects(upload(f, user), status(403)); assert.equal(f.calls.length, 0); }
  for (const raw of [{ ...file, originalname: '../x.pdf' }, { ...file, mimetype: 'image/png' }, { ...file, buffer: fictionalPdf('/JavaScript (blocked)'), size: fictionalPdf('/JavaScript (blocked)').length }, { ...file, size: 1 }]) { const f = fake(); await assert.rejects(upload(f, actor(), raw), status(400)); assert.equal(f.calls.length, 0); }
  await assert.rejects(upload(fake(), actor(), file, null), status(503));
  for (const s of ['ORDERED','SAMPLE_COLLECTED','PENDING_APPROVAL','APPROVED']) { const f = fake([[{}],[{ ...state, status: s }]]); await assert.rejects(upload(f), status(409)); assert.equal(f.writes.length + f.storageCalls.length, 0); }
  await assert.rejects(upload(fake([[{}],[]])), status(404));
});
test('upload stages exact scoped metadata, writes audit before storage, deduplicates unchanged uploads and fails closed', async () => {
  const f = fake([[{}],[state],[],[{ createdAt: at }]]); const saved = await upload(f);
  assert.deepEqual(saved, { ...receipt, id: saved.id });
  assert.match(f.calls[1].sql, /FOR UPDATE OF p,a,r,o/);
  assert.match(f.calls[2].sql, /NOT EXISTS.*"LabResult"/); assert.deepEqual(f.calls[2].params, [hospitalId, orderId]);
  assert.match(f.calls[3].sql, /INSERT INTO "Attachment"/); assert.ok(f.calls[3].params.includes(attachmentHash(bytes)));
  assert.equal(f.writes.length, 2); assert.match(f.writes[0].sql, /INSERT INTO "LabOrderAttachment"/); assert.ok(f.writes[1].params.includes('LAB_PDF_UPLOADED'));
  assert.deepEqual(f.storageCalls, [['write', hospitalId, saved.id, bytes, key]]);
  assert.ok(!JSON.stringify(saved).includes('storageKey') && !JSON.stringify(saved).includes('sha256'));
  const duplicate = fake([[{}],[state],[stored]]); assert.deepEqual(await upload(duplicate), receipt); assert.equal(duplicate.writes.length, 0); assert.equal(duplicate.storageCalls[0][0], 'read');
  const failed = fake([[{}],[state],[],[{ createdAt: at }]], true); await assert.rejects(upload(failed), /audit failure/); assert.equal(failed.storageCalls.length, 0);
  const full = fake([[{}],[state],Array.from({length:30}, () => ({ ...stored, fileName: 'Other.pdf' }))]); await assert.rejects(upload(full), status(409));
});
test('selection validates order and tenant, excludes any previously submitted PDF and returns safe staged projections', async () => {
  const f = fake([[stored]]); await assertUnusedLabPdfs(f.tx, hospitalId, orderId, [id]); assert.match(f.calls[0].sql, /NOT EXISTS.*v\."attachmentId"=a\."id"/);
  await assert.rejects(assertUnusedLabPdfs(fake([[]]).tx, hospitalId, orderId, [id]), status(404));
  await assert.rejects(assertUnusedLabPdfs(fake([[{ ...stored, orderId: randomUUID() }]]).tx, hospitalId, orderId, [id]), status(503));
  const list = fake([[stored]]); assert.deepEqual(await listLabPdfs(list.tx, actor(), processing), [receipt]);
  await assert.rejects(listLabPdfs(fake().tx, actor('PATIENT'), approved), status(403));
  assert.deepEqual(await listLabPdfs(fake().tx, actor(), approved), []);
});
test('download only exposes current revision to approved patient/doctor and scoped staff; staging is technician-only', async () => {
  for (const role of ['LAB_TECHNICIAN','DOCTOR','PATIENT']) { const f = fake([[stored]]); const result = await readLabPdf(f.tx, actor(role), approved, id, key, f.storage); assert.deepEqual(result, { attachment: receipt, bytes }); assert.deepEqual(f.storageCalls[0], ['read', receipt, key, stored.sha256]); }
  for (const [user, report, attachmentId] of [[actor('PATIENT'), processing, id], [actor('DOCTOR'), { ...approved, status: 'PENDING_APPROVAL' }, id], [{ ...actor('PATIENT'), patientId: randomUUID() }, approved, id], [{ ...actor(), hospitalId: randomUUID() }, approved, id], [actor('PATIENT'), approved, randomUUID()], [actor(), approved, randomUUID()]]) { const f = fake(); await assert.rejects(readLabPdf(f.tx, user, report, attachmentId, key, f.storage), status(404)); assert.equal(f.storageCalls.length + f.calls.length, 0); }
  const f = fake([[stored]]); assert.deepEqual((await readLabPdf(f.tx, actor(), processing, id, key, f.storage)).bytes, bytes);
  await assert.rejects(readLabPdf(fake([[]]).tx, actor(), processing, id, key), status(404));
});
test('private storage encrypts fictional PDF bytes and rejects tampered digest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'medcore-lab-unit-'));
  try { const storage = new LocalAttachmentStorage(root); await storage.write(hospitalId, id, bytes, key); const encrypted = await readFile(join(root, hospitalId, id + '.bin')); assert.equal(encrypted.length, bytes.length + 29); assert.ok(!encrypted.includes(Buffer.from('%PDF-'))); assert.deepEqual(await storage.read(receipt, key, stored.sha256), bytes); await assert.rejects(storage.read(receipt, key, '0'.repeat(64)), status(503)); } finally { await rm(root, { recursive: true, force: true }); }
});
