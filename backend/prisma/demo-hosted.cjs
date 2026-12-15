// Explicit maintenance CLI for a new, isolated Supabase fictional-demo database.
// The normal application never uses the migration-owner credentials or this script.
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { resolve } = require('node:path');
const coded = code => Object.assign(new Error(code), { code });
function cloudSeedConfig(env) {
  const ref = env.MC_SEED_PROJECT;
  const host = env.MC_SEED_HOST;
  const key = env.MEDCORE_CLINICAL_KEY;
  assert.match(ref || '', /^[a-z0-9]{20}$/);
  assert.match(host || '', /^aws-[0-9]+-[a-z]{2}(?:-[a-z0-9]+)+-\d+\.pooler\.supabase\.com$/);
  assert.equal(env.MC_SEED_FICTIONAL_ONLY, 'true');
  assert.equal(env.MEDCORE_ATTACHMENT_PROVIDER, 's3');
  assert.equal(env.MEDCORE_S3_ENDPOINT, `https://${ref}.storage.supabase.co/storage/v1/s3`);
  assert.equal(env.MEDCORE_S3_BUCKET, 'medcore-private');
  assert.ok(/^[0-9a-f]{64}$/.test(key || '') && new Set(key.match(/../g)).size >= 8);
  assert.ok(env.MC_SEED_CA && env.MC_SEED_ADMIN && env.MC_SEED_APP && env.MC_SEED_DEMO);
  assert.notEqual(env.MC_SEED_ADMIN, env.MC_SEED_APP);
  assert.notEqual(env.MC_SEED_APP, env.MC_SEED_DEMO);
  assert.notEqual(env.MC_SEED_ADMIN, env.MC_SEED_DEMO);
  assert.ok(!env.DEBUG && !env.NODE_DEBUG && !env.NODE_OPTIONS);
  const common = { host, port: 5432, database: 'postgres', connectionTimeoutMillis: 15000,
    ssl: { ca: readFileSync(env.MC_SEED_CA, 'utf8'), rejectUnauthorized: true } };
  return { key, demo: env.MC_SEED_DEMO,
    admin: { ...common, user: `postgres.${ref}`, password: env.MC_SEED_ADMIN },
    app: { ...common, user: `medcore_app.${ref}`, password: env.MC_SEED_APP } };
}
function isFictionalDemoEmail(email) {
  return typeof email === 'string' && /^demo\.[a-z0-9]+(?:[.-][a-z0-9]+)*@example\.invalid$/.test(email);
}
function identifier(name) { assert.match(name, /^[A-Za-z][A-Za-z0-9]*$/); return `"${name}"`; }
async function requireEmptyCloud(client, roles, tables) {
  // Check all public application tables, not just tables populated by the fixture.
  const { rows } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
  const names = rows.map(r => r.tablename);
  assert.ok(['Role','_prisma_migrations', ...tables].every(name => names.includes(name)));
  for (const name of names.filter(n => n !== '_prisma_migrations' && n !== 'Role')) {
    const { rows: [count] } = await client.query(`SELECT count(*)::int AS n FROM public.${identifier(name)}`);
    if (count.n !== 0) throw coded('DEMO_CLOUD_NOT_EMPTY');
  }
  const { rows: existing } = await client.query('SELECT code::text AS code FROM public."Role"');
  assert.ok(existing.every(r => roles.includes(r.code)));
}
function createCloudSeedJournal({ plan, storage, key, bytes, remove }) {
  const written = [];
  const byId = new Map(plan.tables.Attachment.map(a => [a.id, a]));
  return {
    async write(hospitalId, id, data, suppliedKey) {
      const row = byId.get(id);
      assert.ok(row && row.hospitalId === hospitalId && suppliedKey === key && !written.includes(row));
      assert.deepEqual(data, bytes);
      // Only record writes acknowledged by the conditional S3 upload.
      await storage.write(hospitalId, id, data, key);
      written.push(row);
    },
    async prepareCommit() {
      assert.equal(written.length, byId.size);
      for (const row of written) assert.deepEqual(await storage.read(row, key, row.sha256), bytes);
    },
    async rollback() {
      // The existing seed engine calls this only after a confirmed rollback before COMMIT.
      let failed = false;
      for (const row of written) { try { await remove(row); } catch { failed = true; } }
      if (failed) throw coded('DEMO_FILE_CLEANUP_FAILED');
    },
  };
}
async function verifyRows(client, plan, credentials, key, roles, tables, verifyPassword) {
  for (const table of ['Role', ...tables]) {
    const { rows: [count] } = await client.query(`SELECT count(*)::int AS n FROM public.${identifier(table)}`);
    assert.equal(count.n, table === 'Role' ? roles.length : plan.tables[table].length);
  }
  const { rows: accounts } = await client.query('SELECT u.id,u.email,u."roleCode"::text AS role,u."passwordHash",u.active,u."emailVerifiedAt",m."hospitalId" FROM public."User" u LEFT JOIN public."HospitalMembership" m ON m."userId"=u.id');
  assert.equal(accounts.length, 25);
  assert.equal(new Set(accounts.map(a => a.role)).size, roles.length);
  assert.equal(new Set(accounts.map(a => a.passwordHash)).size, accounts.length);
  for (const c of credentials) {
    const row = accounts.find(a => a.id === c.id);
    assert.ok(row && row.email === c.email && row.role === c.role && row.hospitalId === c.hospitalId && row.active && row.emailVerifiedAt && row.passwordHash === c.hash);
    if (verifyPassword) assert.ok(await verifyPassword(c.password, row.passwordHash));
  }
  const { rows: notes } = await client.query('SELECT id,pgp_sym_decrypt("noteCiphertext",$1::text) AS note FROM public."ClinicalNote"', [key]);
  assert.equal(notes.length, plan.tables.ClinicalNote.length);
  assert.ok(notes.every(n => n.note === plan.tables.ClinicalNote.find(r => r.id === n.id)?.noteCiphertext));
}
async function runHostedDemo({ ROLES, TABLES, buildDemoPlan, demoSignatureBytes, insertDemoRows }) {
  assert.deepEqual(process.argv.slice(2), ['--apply-hosted-fictional-demo']);
  const config = cloudSeedConfig(process.env);
  const { Client } = require('pg');
  const { S3Client, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  const { hashPassword, verifyPassword } = require('../dist/auth/password.js');
  const { createAttachmentStorage, S3AttachmentStorage, cloudObjectKey } = require('../dist/medical-records/attachment-storage.js');
  const { s3AttachmentConfig } = require('../dist/medical-records/s3-attachment-transport.js');
  const storage = createAttachmentStorage();
  assert.ok(storage instanceof S3AttachmentStorage);
  const { bucket, client: storageConfig } = s3AttachmentConfig(process.env);
  const s3 = new S3Client(storageConfig);
  const admin = new Client(config.admin);
  const app = new Client(config.app);
  try {
    await admin.connect();
    await app.connect();
    for (const [client, username] of [[admin, 'postgres'], [app, 'medcore_app']]) {
      const { rows: [scope] } = await client.query('SELECT current_database() AS db,current_user AS username');
      assert.deepEqual(scope, { db: 'postgres', username });
      await client.query('SET search_path TO public, extensions');
    }
    const expected = readdirSync(resolve(__dirname, 'migrations'), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
    assert.equal(expected.length, 9);
    const { rows: history } = await admin.query('SELECT migration_name, finished_at, rolled_back_at FROM public."_prisma_migrations"');
    assert.ok(history.every(r => r.finished_at && !r.rolled_back_at));
    assert.deepEqual(history.map(r => r.migration_name).sort(), expected);
    await requireEmptyCloud(admin, ROLES, TABLES);
    const now = (await admin.query('SELECT clock_timestamp() AS now')).rows[0].now;
    const plan = buildDemoPlan(now);
    assert.equal(plan.accounts.length, 25);
    assert.equal(plan.tables.Hospital.length, 2);
    assert.equal(plan.tables.Doctor.length, 8);
    assert.equal(plan.tables.Patient.length, 30);
    assert.ok(plan.accounts.every(a => isFictionalDemoEmail(a.email)), 'Invalid fictional demo email fixture');
    const credentials = [];
    for (const account of plan.accounts) credentials.push({ ...account, password: config.demo, hash: await hashPassword(config.demo) });
    console.log('PASS: Empty hosted demo database and migration history verified');
    const journal = createCloudSeedJournal({ plan, storage, key: config.key, bytes: demoSignatureBytes(),
      remove: row => s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: cloudObjectKey(row.hospitalId, row.id) }), { abortSignal: AbortSignal.timeout(25000) }) });
    await insertDemoRows(admin, 'postgres', plan, credentials, config.key, journal, {
      beforeInsert: () => requireEmptyCloud(admin, ROLES, TABLES),
      prepareCommit: async () => {
        await verifyRows(admin, plan, credentials, config.key, ROLES, TABLES);
        await journal.prepareCommit();
      },
      rollback: journal.rollback,
    }, 'postgres');
    console.log('PASS: Fictional demo transaction committed');
    // After COMMIT, never clean up files or reset records automatically if verification fails.
    try {
      await verifyRows(app, plan, credentials, config.key, ROLES, TABLES, verifyPassword);
      for (const row of plan.tables.Attachment) assert.deepEqual(await storage.read(row, config.key, row.sha256), demoSignatureBytes());
    } catch { throw coded('DEMO_CLOUD_VERIFY_FAILED'); }
    console.log('PASS: 25 accounts, 9 roles, 2 hospitals, 8 doctors, 30 patients and clinical records verified with restricted runtime access');
    console.log('PASS: Encrypted fictional signatures downloaded and verified');
    console.log('PASS: Hosted fictional demo initialization complete (not yet publicly deployed)');
  } finally {
    await Promise.allSettled([admin.end(), app.end()]);
    s3.destroy();
  }
}
module.exports = { isFictionalDemoEmail, cloudSeedConfig, requireEmptyCloud, createCloudSeedJournal, runHostedDemo };
