const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { buildDemoPlan, ROLES, demoSignatureBytes } = require('../prisma/demo-foundation.cjs');
const { isFictionalDemoEmail, cloudSeedConfig, requireEmptyCloud, createCloudSeedJournal } = require('../prisma/demo-hosted.cjs');

test('hosted seed reuses the offline fixture and refuses unapproved configuration', () => {
  const plan = buildDemoPlan(new Date('2026-12-15T12:00:00Z'));
  assert.equal(plan.accounts.length, 25);
  assert.equal(new Set(plan.accounts.map(a => a.role)).size, ROLES.length);
  assert.equal(plan.tables.Hospital.length, 2);
  assert.equal(plan.tables.Doctor.length, 8);
  assert.equal(plan.tables.Patient.length, 30);
  assert.ok(plan.accounts.every(a => a.email.endsWith('@example.invalid')));
  assert.throws(() => cloudSeedConfig({}));
  assert.throws(() => cloudSeedConfig({ MC_SEED_PROJECT: 'a'.repeat(20), MC_SEED_HOST: 'localhost', MC_SEED_FICTIONAL_ONLY: 'true' }));
});

test('hosted seed binds TLS, project and distinct owner and runtime credentials', () => {
  const ref = 'a'.repeat(20);
  const env = {
    MC_SEED_PROJECT: ref, MC_SEED_HOST: 'aws-1-eu-west-2.pooler.supabase.com',
    MC_SEED_FICTIONAL_ONLY: 'true', MEDCORE_ATTACHMENT_PROVIDER: 's3',
    MEDCORE_S3_ENDPOINT: `https://${ref}.storage.supabase.co/storage/v1/s3`, MEDCORE_S3_BUCKET: 'medcore-private',
    MEDCORE_CLINICAL_KEY: randomBytes(32).toString('hex'), MC_SEED_CA: __filename,
    MC_SEED_ADMIN: 'test-admin', MC_SEED_APP: 'test-runtime', MC_SEED_DEMO: 'test-demo',
  };
  const config = cloudSeedConfig(env);
  assert.equal(config.admin.user, `postgres.${ref}`);
  assert.equal(config.app.user, `medcore_app.${ref}`);
  assert.equal(config.admin.ssl.rejectUnauthorized, true);
  assert.equal(config.app.ssl.rejectUnauthorized, true);
  assert.throws(() => cloudSeedConfig({ ...env, MEDCORE_S3_ENDPOINT: 'https://different.storage.supabase.co/storage/v1/s3' }));
  assert.throws(() => cloudSeedConfig({ ...env, MC_SEED_APP: env.MC_SEED_ADMIN }));
});

test('hosted seed refuses populated tables including those not in fixture', async () => {
  const client = { async query(sql) {
    if (sql.includes('pg_tables')) return { rows: ['Role','_prisma_migrations','Hospital','AuthSession'].map(tablename => ({ tablename })) };
    if (sql.includes('"AuthSession"')) return { rows: [{ n: 1 }] };
    return { rows: [{ n: 0 }] };
  } };
  await assert.rejects(requireEmptyCloud(client, ROLES, ['Hospital']), e => e.code === 'DEMO_CLOUD_NOT_EMPTY');
});

test('cloud seed journal validates the same signature and removes only acknowledged writes on rollback', async () => {
  const plan = buildDemoPlan(new Date('2026-12-15T12:00:00Z'));
  const key = randomBytes(32).toString('hex'), bytes = demoSignatureBytes();
  const objects = new Map(), removed = [];
  const storage = { async write(h, id, data, k) { assert.equal(k,key); objects.set(id, data); }, async read(row) { return objects.get(row.id); } };
  const remove = async row => { removed.push(row.id); objects.delete(row.id); };
  const journal = createCloudSeedJournal({ plan, storage, key, bytes, remove });
  const rows = plan.tables.Attachment;
  await journal.write(rows[0].hospitalId, rows[0].id, bytes, key);
  await assert.rejects(journal.write(rows[0].hospitalId, rows[0].id, bytes, key));
  await assert.rejects(journal.prepareCommit());
  await journal.rollback();
  assert.deepEqual(removed, [rows[0].id]);
  const all = createCloudSeedJournal({ plan, storage, key, bytes, remove });
  for (const row of rows) await all.write(row.hospitalId, row.id, bytes, key);
  await all.prepareCommit();
});


test('hosted seed accepts every exact fictional fixture email including both senior lab technicians', () => {
  const plan = buildDemoPlan(new Date('2026-12-15T12:00:00Z'));
  assert.equal(plan.accounts.length, 25);
  assert.ok(plan.accounts.every(account => isFictionalDemoEmail(account.email)));
  for (const tenant of ['a', 'b']) {
    const email = `demo.${tenant}.senior-lab@example.invalid`;
    assert.ok(plan.accounts.some(account => account.email === email && account.role === 'LAB_TECHNICIAN'));
    assert.ok(isFictionalDemoEmail(email));
  }
  for (const invalid of ['demo.a.admin@gmail.com', 'demo.a.admin@example.invalid.com', 'admin@example.invalid', 'demo.a..admin@example.invalid', 'demo.a.-lab@example.invalid', 'demo.a.admin@example.invalid\n', null, undefined]) {
    assert.equal(isFictionalDemoEmail(invalid), false);
  }
});
