const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Readable } = require('node:stream');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { fictionalPdf } = require('./attachment-fixture.cjs');
const {
  S3AttachmentStorage, LocalAttachmentStorage, createAttachmentStorage,
  attachmentHash, cloudObjectKey, MAX_ATTACHMENT_BYTES,
} = require('../dist/medical-records/attachment-storage.js');
const { s3AttachmentConfig, s3AttachmentTransport } = require('../dist/medical-records/s3-attachment-transport.js');
const env = Object.freeze({
  MEDCORE_ATTACHMENT_PROVIDER: 's3',
  MEDCORE_S3_ENDPOINT: 'https://abcdefghijklmnopqrst.storage.supabase.co/storage/v1/s3',
  MEDCORE_S3_REGION: 'eu-west-2', MEDCORE_S3_BUCKET: 'medcore-private',
  MEDCORE_S3_ACCESS_KEY_ID: 'a'.repeat(32), MEDCORE_S3_SECRET_ACCESS_KEY: 'b'.repeat(64),
});
const pdf = fictionalPdf();
const metadata = { id: randomUUID(), hospitalId: randomUUID(), fileName: 'Fictional.pdf', mimeType: 'application/pdf', sizeBytes: pdf.length };
const key = randomBytes(32).toString('hex'), hash = attachmentHash(pdf);
const objectKey = cloudObjectKey(metadata.hospitalId, metadata.id);
const unavailable = e => e.status === 503 && e.message === 'Attachment storage unavailable.';
function memory() {
  const objects = new Map();
  return { objects, async put(name, bytes) {
    if (objects.has(name)) throw new Error('duplicate');
    objects.set(name, Buffer.from(bytes));
  }, async get(name, length) {
    const bytes = objects.get(name);
    if (!bytes || bytes.length !== length) throw new Error('missing or invalid');
    return Buffer.from(bytes);
  } };
}
test('storage defaults to local and fails closed for unknown or incomplete cloud settings', () => {
  assert.ok(createAttachmentStorage({}) instanceof LocalAttachmentStorage);
  assert.ok(createAttachmentStorage({ MEDCORE_ATTACHMENT_PROVIDER: 'local' }) instanceof LocalAttachmentStorage);
  assert.ok(createAttachmentStorage(env) instanceof S3AttachmentStorage);
  for (const invalid of [
    { MEDCORE_ATTACHMENT_PROVIDER: 'unknown' }, { MEDCORE_ATTACHMENT_PROVIDER: 's3' },
    { ...env, MEDCORE_S3_ENDPOINT: 'http://abcdefghijklmnopqrst.storage.supabase.co/storage/v1/s3' },
    { ...env, MEDCORE_S3_ENDPOINT: 'https://evil.example/storage/v1/s3' },
    { ...env, MEDCORE_S3_ENDPOINT: env.MEDCORE_S3_ENDPOINT + '?key=unsafe' },
    { ...env, MEDCORE_S3_REGION: 'wrong' }, { ...env, MEDCORE_S3_BUCKET: '../private' },
    { ...env, MEDCORE_S3_ACCESS_KEY_ID: 'invalid' }, { ...env, MEDCORE_S3_SECRET_ACCESS_KEY: '' },
  ]) assert.throws(() => createAttachmentStorage(invalid), unavailable);
  const config = s3AttachmentConfig(env);
  assert.equal(config.client.forcePathStyle, true);
  assert.equal(config.client.maxAttempts, 1);
  assert.equal(config.bucket, env.MEDCORE_S3_BUCKET);
});
test('cloud storage encrypts before upload and authenticates identity, hash and file content', async () => {
  const transport = memory(), storage = new S3AttachmentStorage(transport);
  await storage.write(metadata.hospitalId, metadata.id, pdf, key);
  const original = Buffer.from(transport.objects.get(objectKey));
  assert.equal(original.length, pdf.length + 29);
  assert.equal(original.includes(pdf), false);
  assert.deepEqual(await new S3AttachmentStorage(transport).read(metadata, key, hash), pdf);
  await assert.rejects(storage.write(metadata.hospitalId, metadata.id, pdf, key), unavailable);
  assert.deepEqual(transport.objects.get(objectKey), original);
  await assert.rejects(storage.read(metadata, randomBytes(32).toString('hex'), hash), unavailable);
  await assert.rejects(storage.read(metadata, key, '0'.repeat(64)), unavailable);
  const other = { ...metadata, hospitalId: randomUUID() };
  transport.objects.set(cloudObjectKey(other.hospitalId, other.id), original);
  await assert.rejects(storage.read(other, key, hash), unavailable);
  const otherId = { ...metadata, id: randomUUID() };
  transport.objects.set(cloudObjectKey(otherId.hospitalId, otherId.id), original);
  await assert.rejects(storage.read(otherId, key, hash), unavailable);
  const tampered = Buffer.from(original); tampered[tampered.length - 1] ^= 1;
  transport.objects.set(objectKey, tampered);
  await assert.rejects(storage.read(metadata, key, hash), unavailable);
  transport.objects.set(objectKey, original.subarray(0, -1));
  await assert.rejects(storage.read(metadata, key, hash), unavailable);
  transport.objects.set(objectKey, Buffer.concat([Buffer.from([2]), original.subarray(1)]));
  await assert.rejects(storage.read(metadata, key, hash), unavailable);
  await assert.rejects(storage.read({ ...metadata, sizeBytes: MAX_ATTACHMENT_BYTES + 1 }, key, hash), unavailable);
  await assert.rejects(storage.write('../outside', metadata.id, pdf, key), unavailable);
  await assert.rejects(storage.write(metadata.hospitalId, randomUUID(), Buffer.alloc(0), key), unavailable);
  await assert.rejects(storage.write(metadata.hospitalId, randomUUID(), pdf, 'invalid'), unavailable);
  const invalid = Buffer.from('not a PDF');
  const invalidId = randomUUID();
  await storage.write(metadata.hospitalId, invalidId, invalid, key);
  await assert.rejects(storage.read({ ...metadata, id: invalidId, sizeBytes: invalid.length }, key, attachmentHash(invalid)), unavailable);
});
test('existing local encrypted envelopes remain compatible with cloud reads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'medcore-storage-'));
  try {
    const local = new LocalAttachmentStorage(root), remote = memory();
    await local.write(metadata.hospitalId, metadata.id, pdf, key);
    remote.objects.set(objectKey, await readFile(join(root, metadata.hospitalId, metadata.id + '.bin')));
    assert.deepEqual(await new S3AttachmentStorage(remote).read(metadata, key, hash), pdf);
    assert.deepEqual(await local.read(metadata, key, hash), pdf);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('S3 transport uses conditional writes, bounded reads, private bucket and destroys connections', async () => {
  const calls = [];
  let destroyed = 0, answer = {};
  class PutObjectCommand { constructor(input) { this.input = input; } }
  class GetObjectCommand { constructor(input) { this.input = input; } }
  class S3Client {
    constructor(config) { assert.equal(config.endpoint, env.MEDCORE_S3_ENDPOINT); }
    async send(command, options) { calls.push(command); assert.ok(options.abortSignal instanceof AbortSignal); if (answer instanceof Error) throw answer; return answer; }
    destroy() { destroyed++; }
  }
  const transport = s3AttachmentTransport(env, async () => ({ S3Client, PutObjectCommand, GetObjectCommand }));
  const bytes = Buffer.from('encrypted bytes');
  await transport.put(objectKey, bytes);
  assert.deepEqual(calls[0].input, { Bucket: 'medcore-private', Key: objectKey, Body: bytes, ContentType: 'application/octet-stream', IfNoneMatch: '*' });
  answer = { ContentLength: bytes.length, Body: Readable.from([bytes.subarray(0, 4), bytes.subarray(4)]) };
  assert.deepEqual(await transport.get(objectKey, bytes.length), bytes);
  assert.deepEqual(calls[1].input, { Bucket: 'medcore-private', Key: objectKey });
  for (const bad of [
    { ContentLength: bytes.length, Body: undefined },
    { ContentLength: bytes.length + 1, Body: Readable.from([bytes]) },
    { ContentLength: bytes.length, Body: Readable.from([Buffer.concat([bytes, bytes])]) },
    { ContentLength: bytes.length, Body: Readable.from([bytes.subarray(0, -1)]) },
    { ContentLength: bytes.length, Body: Readable.from(['string instead of bytes']) },
    new Error('provider unavailable'),
  ]) { answer = bad; await assert.rejects(transport.get(objectKey, bytes.length)); }
  answer = new Error('conditional write failed');
  await assert.rejects(transport.put(objectKey, bytes));
  assert.equal(destroyed, calls.length);
});
