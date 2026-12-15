// Explicit, temporary fictional fixture only; no database access and no credential output.
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { S3Client, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { fictionalPdf } = require('../tests/attachment-fixture.cjs');
const { createAttachmentStorage, S3AttachmentStorage, attachmentHash, cloudObjectKey } = require('../dist/medical-records/attachment-storage.js');
const { s3AttachmentConfig, s3AttachmentTransport } = require('../dist/medical-records/s3-attachment-transport.js');
async function main() {
  assert.deepEqual(process.argv.slice(2), ['--approved-self-test']);
  const storage = createAttachmentStorage();
  assert.ok(storage instanceof S3AttachmentStorage);
  const { bucket, client: config } = s3AttachmentConfig(process.env);
  assert.equal(bucket, 'medcore-private');
  const client = new S3Client(config);
  const bytes = fictionalPdf();
  const metadata = { id: randomUUID(), hospitalId: randomUUID(), fileName: 'Fictional storage test.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length };
  const objectKey = cloudObjectKey(metadata.hospitalId, metadata.id);
  const key = randomBytes(32).toString('hex'), hash = attachmentHash(bytes);
  let created = false;
  try {
    await storage.write(metadata.hospitalId, metadata.id, bytes, key);
    created = true;
    const encrypted = await s3AttachmentTransport(process.env).get(objectKey, bytes.length + 29);
    assert.equal(encrypted.includes(bytes), false);
    console.log('PASS: Encrypted cloud attachment upload');
    assert.deepEqual(await createAttachmentStorage().read(metadata, key, hash), bytes);
    console.log('PASS: Verified attachment download');
    await assert.rejects(storage.write(metadata.hospitalId, metadata.id, bytes, key), e => e.status === 503);
    assert.deepEqual(await s3AttachmentTransport(process.env).get(objectKey, bytes.length + 29), encrypted);
    await assert.rejects(storage.read(metadata, randomBytes(32).toString('hex'), hash), e => e.status === 503);
    await assert.rejects(storage.read(metadata, key, '0'.repeat(64)), e => e.status === 503);
    console.log('PASS: Overwrite, wrong-key and integrity checks');
  } finally {
    try {
      if (created) {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }), { abortSignal: AbortSignal.timeout(25000) });
        console.log('PASS: Temporary object removed');
      } else {
        console.error('Upload not confirmed; inspect this temporary object if needed:', objectKey);
      }
    } finally { client.destroy(); }
  }
}
main().catch(error => { console.error('FAIL: Cloud attachment self-test', error.code || error.name); process.exitCode = 1; });
