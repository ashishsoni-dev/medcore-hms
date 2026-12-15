const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const {
  prescriptionInput,
  prescriptionQuery,
  medicineQuery,
  prescriptionActor,
  signatureFile,
} = require('../dist/prescriptions/prescription-policy.js');
const {
  searchMedicines,
  saveSignature,
  issuePrescription,
  listPrescriptions,
  readPrescriptionDocument,
  authorizePrescriptionPdf,
} = require('../dist/prescriptions/prescription-service.js');
const {
  parseDocument,
  prescriptionHtml,
} = require('../dist/prescriptions/prescription-document.js');
const { roleGrants, ROLES } = require('../dist/auth/role-grants.js');
const {
  storageKey,
  attachmentHash,
} = require('../dist/medical-records/attachment-storage.js');
const hospitalId = randomUUID(),
  patientId = randomUUID(),
  doctorId = randomUUID(),
  medicalRecordId = randomUUID(),
  userId = randomUUID(),
  medicineId = randomUUID(),
  other = randomUUID(),
  signatureId = randomUUID(),
  key = randomBytes(32).toString('hex'),
  now = new Date('2026-12-12T04:00:00.000Z'),
  context = { ip: '127.0.0.1', requestId: randomUUID() };
const actor = (role = 'DOCTOR', extra = {}) => ({
  id: userId,
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  role,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
  ...(role === 'DOCTOR'
    ? { doctorId }
    : role === 'PATIENT'
      ? { patientId }
      : {}),
  ...extra,
});
const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkaGhgYGBgYmBgYGBgAAALqgEE5z0TngAAAABJRU5ErkJggg==',
    'base64',
  ),
  file = {
    originalname: 'Fictional.png',
    mimetype: 'image/png',
    size: png.length,
    buffer: png,
  };
const item = {
    medicineId,
    form: 'TABLET',
    dosage: 'Fictional dosage',
    frequency: 'BD',
    durationDays: 5,
    authorizedQuantity: 10,
    instructions: 'Fictional instructions',
  },
  body = { medicalRecordId, items: [item] },
  q = { page: 1, limit: 20 },
  med = {
    id: medicineId,
    hospitalId,
    name: 'Fictional medicine',
    form: 'TABLET',
    category: 'Demo',
    strength: 'Demo strength',
    reorderLevel: 0,
    availableQuantity: 7,
  },
  r = {
    id: medicalRecordId,
    patientId,
    patientName: 'Fictional patient',
    patientNumber: 'DEMO-1',
    doctorId,
    doctorName: 'Fictional doctor',
    status: 'IN_PROGRESS',
    releasedAt: null,
    signatureId,
    hospitalName: 'Fictional Hospital',
    hospitalAddress: 'Fictional Address',
    timeZone: 'Asia/Kolkata',
    specialisation: 'General Medicine',
    licenseNumber: 'DEMO-REG',
    documentAt: now,
  };
const signature = {
  id: signatureId,
  hospitalId,
  storageKey: storageKey(hospitalId, signatureId),
  fileName: 'signature.png',
  mimeType: 'image/png',
  sizeBytes: png.length,
  sha256: attachmentHash(png),
};
function fake(answers = []) {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params });
        assert.ok(answers.length, 'Unexpected query');
        return answers.shift();
      },
      $executeRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params });
        return 1;
      },
    },
  };
}
const storage = {
  read: async (meta, k, digest) => {
    assert.equal(meta.id, signatureId);
    assert.equal(k, key);
    assert.equal(digest, signature.sha256);
    return png;
  },
};
test('prescription validation requires unique catalogue items, exact forms, frequencies and durations without caller identities', () => {
  assert.deepEqual(prescriptionInput(body), body);
  for (const frequency of ['OD', 'BD', 'TDS', 'QID', 'SOS'])
    assert.equal(
      prescriptionInput({ ...body, items: [{ ...item, frequency }] }).items[0]
        .frequency,
      frequency,
    );
  for (const invalid of [
    { ...body, hospitalId },
    { ...body, items: [] },
    { ...body, items: [item, item] },
    { ...body, items: [{ ...item, durationDays: '5' }] },
    { ...body, items: [{ ...item, durationDays: 366 }] },
    ...[undefined, null, 0, -1, 1.5, 100001, '10'].map(authorizedQuantity => ({ ...body, items: [{ ...item, authorizedQuantity }] })),
    { ...body, items: [{ ...item, frequency: 'daily' }] },
    { ...body, items: [{ ...item, dosage: '\0' }] },
    { ...body, items: [{ ...item, doctorId }] },
    { ...body, items: [{ ...item, instructions: 'x'.repeat(301) }] },
  ])
    assert.equal(prescriptionInput(invalid), null);
  assert.deepEqual(
    prescriptionQuery(Object.assign(Object.create(null), { medicalRecordId })),
    { ...q, medicalRecordId },
  );
  assert.equal(prescriptionQuery({ hospitalId }), null);
  assert.equal(prescriptionQuery({ page: ['1'] }), null);
  assert.deepEqual(medicineQuery({ search: ' Fictional ' }), {
    ...q,
    search: 'Fictional',
  });
  assert.equal(medicineQuery({ hospitalId }), null);
});
test('all nine roles have the approved prescription and inventory projections', async () => {
  for (const role of ROLES) {
    assert.equal(
      prescriptionActor(actor(role), 'GET /prescriptions'),
      ['DOCTOR', 'PHARMACIST', 'PATIENT'].includes(role),
    );
    assert.equal(
      prescriptionActor(actor(role), 'GET /medicines'),
      ['DOCTOR', 'PHARMACIST'].includes(role),
    );
    assert.equal(
      prescriptionActor(actor(role), 'POST /prescriptions'),
      role === 'DOCTOR',
    );
    assert.equal(
      prescriptionActor(actor(role), 'POST /doctors/:id/signature'),
      role === 'DOCTOR',
    );
    assert.equal(
      prescriptionActor(actor(role), 'GET /prescriptions/:id/pdf'),
      ['DOCTOR', 'PATIENT'].includes(role),
    );
  }
  const denied = fake();
  await assert.rejects(
    searchMedicines(denied.tx, actor('PATIENT'), { ...q, search: '' }),
    (e) => e.status === 403,
  );
  await assert.rejects(
    listPrescriptions(
      denied.tx,
      actor('PATIENT'),
      { ...q, patientId: other },
      key,
    ),
    (e) => e.status === 404,
  );
  assert.equal(denied.calls.length, 0);
});
test('catalogue search limits active tenant medicines and non-quarantined unexpired stock', async () => {
  const f = fake([[{ total: 1, items: [{ ...med, unitCost: 'discard' }] }]]);
  const result = await searchMedicines(f.tx, actor(), { ...q, search: '%_' });
  assert.deepEqual(result.data, [med]);
  assert.match(f.calls[0].sql, /NOT b\."quarantined"/);
  assert.match(f.calls[0].sql, /"expiresOn">=/);
  assert.match(f.calls[0].sql, /m\."active"/);
  assert.ok(f.calls[0].params.includes(hospitalId));
  assert.ok(f.calls[0].params.includes('%_'));
});
test('own PNG signature validation, encrypted storage reference and audit do not expose bytes', async () => {
  assert.deepEqual(signatureFile(file), file);
  for (const invalid of [
    { ...file, originalname: 'signature.svg', mimetype: 'image/svg+xml' },
    { ...file, size: 1 },
    { ...file, originalname: '../sig.png' },
    { ...file, buffer: Buffer.alloc(png.length) },
  ])
    assert.equal(signatureFile(invalid), null);
  const f = fake([[{ id: doctorId }]]),
    writes = [];
  const saved = await saveSignature(
    f.tx,
    actor(),
    doctorId,
    file,
    key,
    context,
    { write: async (...args) => writes.push(args) },
  );
  assert.deepEqual(saved, {
    id: saved.id,
    fileName: 'signature.png',
    mimeType: 'image/png',
    sizeBytes: png.length,
  });
  assert.deepEqual(writes, [[hospitalId, saved.id, png, key]]);
  assert.match(f.calls[0].sql, /FOR UPDATE/);
  assert.match(f.calls[2].sql, /"signatureAttachmentId"/);
  assert.ok(f.calls[3].params.includes('DOCTOR_SIGNATURE_UPDATED'));
  assert.ok(!JSON.stringify(f.calls).includes(key));
  const denied = fake();
  await assert.rejects(
    saveSignature(denied.tx, actor(), other, file, key, context),
    (e) => e.status === 404,
  );
  assert.equal(denied.calls.length, 0);
});
test('issuance locks encounter, checks signature and catalogue, stores original signature and encrypts instructions', async () => {
  const f = fake([
    [{ locked: 1 }],
    [r],
    [{ used: false }],
    [signature],
    [med],
    [{ issuedAt: now, signedAt: now }],
  ]);
  const saved = await issuePrescription(
    f.tx,
    actor(),
    body,
    key,
    context,
    storage,
  );
  assert.equal(saved.medicalRecordId, medicalRecordId);
  assert.equal(saved.patientId, patientId);
  assert.equal(saved.signedAt, now.toISOString());
  assert.deepEqual(saved.items, [
    { ...item, medicineName: med.name, strength: med.strength },
  ]);
  assert.match(f.calls[1].sql, /FOR UPDATE OF p,a,r/);
  assert.match(f.calls[1].sql, /PatientCareAssignment/);
  assert.ok(f.calls[5].params.includes(signatureId));
  assert.match(f.calls[7].sql, /snapshotCiphertext/);
  assert.match(f.calls[7].sql, /pgp_sym_encrypt/);
  assert.equal(saved.pdfAvailable, true);
  const snapshot = JSON.parse(
    f.calls[7].params.find((p) => typeof p === 'string' && p.startsWith('{')),
  );
  assert.equal(snapshot.hospitalName, r.hospitalName);
  assert.equal(snapshot.signatureDigest, signature.sha256);
  assert.deepEqual(snapshot.items, saved.items);
  assert.match(f.calls[6].sql, /pgp_sym_encrypt/);
  assert.ok(f.calls[6].params.includes(key));
  assert.ok(f.calls[8].params.includes('PRESCRIPTION_ISSUED'));
  assert.ok(!JSON.stringify(f.calls[8]).includes(item.instructions));
});
test('wrong encounter, missing signature, duplicate or inactive/wrong-form medicine cannot write a prescription', async () => {
  for (const [answers, status] of [
    [[[{ locked: 1 }], []], 404],
    [[[{ locked: 1 }], [{ ...r, status: 'COMPLETED' }]], 409],
    [[[{ locked: 1 }], [r], [{ used: true }]], 409],
    [[[{ locked: 1 }], [{ ...r, signatureId: null }], [{ used: false }]], 409],
    [[[{ locked: 1 }], [r], [{ used: false }], [signature], []], 400],
    [
      [
        [{ locked: 1 }],
        [r],
        [{ used: false }],
        [signature],
        [{ ...med, form: 'SYRUP' }],
      ],
      400,
    ],
  ]) {
    const f = fake(answers);
    await assert.rejects(
      issuePrescription(f.tx, actor(), body, key, context, storage),
      (e) => e.status === status,
    );
    assert.ok(!f.calls.some((c) => /INSERT INTO "Prescription"/.test(c.sql)));
  }
  const denied = fake();
  await assert.rejects(
    issuePrescription(denied.tx, actor('PHARMACIST'), body, key, context),
    (e) => e.status === 403,
  );
  assert.equal(denied.calls.length, 0);
});
test('list scopes released own records or treating doctor or pharmacist before decrypting fulfillment instructions', async () => {
  const row = {
    id: other,
    hospitalId,
    medicalRecordId,
    patientId,
    patientName: r.patientName,
    patientNumber: r.patientNumber,
    doctorId,
    doctorName: r.doctorName,
    issuedAt: now,
    signedAt: now,
    fulfillmentStatus: 'PENDING',
    pdfAvailable: false,
  };
  const f = fake([
    [{ total: 1, items: [row] }],
    [
      {
        ...item,
        medicineName: med.name,
        strength: med.strength,
        storageKey: 'private',
      },
    ],
  ]);
  const { authorizedQuantity: _legacyQuantity, ...legacyItem } = item;
  const list = await listPrescriptions(
    f.tx,
    actor('PATIENT'),
    { ...q, medicalRecordId },
    key,
  );
  assert.deepEqual(list.data, [
    {
      ...row,
      issuedAt: now.toISOString(),
      signedAt: now.toISOString(),
      items: [{ ...legacyItem, medicineName: med.name, strength: med.strength }],
    },
  ]);
  assert.match(f.calls[0].sql, /s\."signedAt"<=r\."releasedAt"/);
  assert.match(f.calls[1].sql, /pgp_sym_decrypt/);
  assert.ok(f.calls[1].params.includes(other));
  assert.ok(!JSON.stringify(list).includes('storageKey'));
  const none = fake([[{ total: 0, items: [] }]]);
  assert.deepEqual(
    (await listPrescriptions(none.tx, actor('DOCTOR'), q, key)).data,
    [],
  );
  assert.equal(none.calls.length, 1);
});

const identity = {
  id: other,
  hospitalId,
  medicalRecordId,
  patientId,
  doctorId,
  signatureId,
  issuedAt: now.toISOString(),
  signedAt: now.toISOString(),
};
const document = {
  ...identity,
  version: 1,
  hospitalName: r.hospitalName,
  hospitalAddress: r.hospitalAddress,
  timeZone: r.timeZone,
  patientName: r.patientName,
  patientNumber: r.patientNumber,
  doctorName: r.doctorName,
  specialisation: r.specialisation,
  licenseNumber: r.licenseNumber,
  signatureDigest: signature.sha256,
  items: [{ ...item, medicineName: med.name, strength: med.strength }],
};
const documentRow = { ...identity, pdfAvailable: true };
test('snapshot validator binds every identity and signature, rejects malformed dates and items, and escapes document markup', () => {
  assert.deepEqual(parseDocument(JSON.stringify(document), identity), document);
  for (const invalid of [
    { ...document, hospitalId: randomUUID() },
    { ...document, signatureId: randomUUID() },
    { ...document, issuedAt: 'bad' },
    { ...document, signatureDigest: 'bad' },
    { ...document, timeZone: 'not-a-zone' },
    { ...document, items: [] },
    { ...document, items: [{ ...document.items[0], durationDays: 0 }] },
  ])
    assert.equal(parseDocument(JSON.stringify(invalid), identity), null);
  const html = prescriptionHtml(
    {
      ...document,
      patientName: '<script>alert(1)</script>',
      hospitalName: 'Fictional & Sons',
      items: [
        {
          ...document.items[0],
          instructions: '<img src="https://example.invalid">',
        },
      ],
    },
    png,
  );
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('Fictional &amp; Sons'));
  assert.ok(html.includes('&lt;img'));
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img src="https:'));
  assert.ok(html.includes('data:image/png;base64,' + png.toString('base64')));
  assert.ok(html.includes('certified cryptographic signature'));
  assert.ok(html.includes('default-src'));
});
test('new prescription lists use the frozen clinical snapshot instead of mutable catalogue and profile data', async () => {
  const row = {
    ...documentRow,
    patientName: 'Changed',
    patientNumber: 'Changed',
    doctorName: 'Changed',
    fulfillmentStatus: 'VERIFIED',
  };
  const f = fake([
    [{ total: 1, items: [row] }],
    [{ snapshot: JSON.stringify(document) }],
  ]);
  const result = (await listPrescriptions(f.tx, actor('PHARMACIST'), q, key))
    .data[0];
  assert.equal(result.patientName, document.patientName);
  assert.equal(result.patientNumber, document.patientNumber);
  assert.equal(result.doctorName, document.doctorName);
  assert.deepEqual(result.items, document.items);
  assert.equal(result.fulfillmentStatus, 'VERIFIED');
  assert.ok(result.pdfAvailable);
  assert.ok(!JSON.stringify(result).includes('signatureDigest'));
  assert.ok(!JSON.stringify(result).includes('hospitalAddress'));
  assert.match(f.calls[1].sql, /pgp_sym_decrypt/);
});
test('PDF authorization precedes decryption and storage and denies pharmacists, foreign, unreleased and legacy documents', async () => {
  const f = fake([
    [documentRow],
    [{ snapshot: JSON.stringify(document) }],
    [signature],
  ]);
  const source = await readPrescriptionDocument(
    f.tx,
    actor(),
    other,
    key,
    storage,
  );
  assert.deepEqual(source, { document, signature: png });
  assert.match(f.calls[0].sql, /r\."releasedAt" IS NOT NULL/);
  assert.match(f.calls[0].sql, /s\."signedAt"<=r\."releasedAt"/);
  assert.ok(f.calls[0].params.includes(hospitalId));
  assert.ok(f.calls[0].params.includes(doctorId));
  assert.ok(f.calls[2].params.includes(signatureId));
  for (const [role, answers, status] of [
    ['PHARMACIST', [], 403],
    ['PATIENT', [[]], 404],
    ['DOCTOR', [[{ ...documentRow, pdfAvailable: false }]], 409],
  ]) {
    const denied = fake(answers);
    await assert.rejects(
      readPrescriptionDocument(denied.tx, actor(role), other, key, {
        read: () => assert.fail('must not read'),
      }),
      (e) => e.status === status,
    );
    assert.ok(denied.calls.length <= 1);
  }
  const corrupt = fake([
    [documentRow],
    [{ snapshot: JSON.stringify({ ...document, signatureId: randomUUID() }) }],
  ]);
  await assert.rejects(
    readPrescriptionDocument(corrupt.tx, actor(), other, key, storage),
    (e) => e.status === 503,
  );
  assert.equal(corrupt.calls.length, 2);
  const replaced = fake([
    [documentRow],
    [{ snapshot: JSON.stringify(document) }],
    [{ ...signature, sha256: '0'.repeat(64) }],
  ]);
  await assert.rejects(
    readPrescriptionDocument(replaced.tx, actor(), other, key, {
      read: () => assert.fail('must not read'),
    }),
    (e) => e.status === 503,
  );
  const recheck = fake([[documentRow]]);
  assert.deepEqual(
    await authorizePrescriptionPdf(recheck.tx, actor(), other),
    documentRow,
  );
  assert.equal(recheck.calls.length, 1);
});

test('signed quantity is immutable in the snapshot; historical records remain readable without an inferred quantity', () => {
  const legacy = JSON.parse(JSON.stringify(document));
  delete legacy.items[0].authorizedQuantity;
  assert.deepEqual(parseDocument(JSON.stringify(legacy), identity), legacy);
  assert.equal(prescriptionInput({ medicalRecordId, items: [{ ...item, authorizedQuantity: undefined }] }), null);
  assert.equal(parseDocument(JSON.stringify({ ...document, items: [{ ...document.items[0], authorizedQuantity: -1 }] }), identity), null);
  assert.match(prescriptionHtml(document, png), /Authorized units: 10/);
  assert.doesNotMatch(prescriptionHtml(legacy, png), /Authorized units:/);
});

test('pharmacy view filters are strict, authorized, and applied before pagination', async () => {
  assert.deepEqual(medicineQuery({ lowStock: 'true' }), { ...q, search: '', lowStock: true });
  for (const lowStock of [true, 'false', '1', '', ['true']]) assert.equal(medicineQuery({ lowStock }), null);
  for (const pharmacyView of ['queue', 'history']) assert.deepEqual(prescriptionQuery({ pharmacyView }), { ...q, pharmacyView });
  for (const pharmacyView of ['all', 'FULFILLED', '', ['history']]) assert.equal(prescriptionQuery({ pharmacyView }), null);
  const denied = fake();
  await assert.rejects(searchMedicines(denied.tx, actor(), { ...q, search: '', lowStock: true }), e => e.status === 403);
  for (const role of ['DOCTOR', 'PATIENT']) {
    await assert.rejects(listPrescriptions(denied.tx, actor(role), { ...q, pharmacyView: 'history' }, key), e => e.status === 403);
  }
  assert.equal(denied.calls.length, 0);
  const low = { ...med, availableQuantity: 1, reorderLevel: 2 };
  const f = fake([[{ total: 21, items: [low] }]]);
  const result = await searchMedicines(f.tx, actor('PHARMACIST'), { ...q, search: '', page: 2, lowStock: true });
  assert.deepEqual(result.data, [low]);
  assert.deepEqual(result.meta, { page: 2, limit: 20, total: 21, totalPages: 2 });
  assert.match(f.calls[0].sql, /filtered AS \(SELECT \* FROM visible WHERE NOT \?::boolean OR "availableQuantity"<"reorderLevel"\), selected AS \(SELECT \* FROM filtered/);
  assert.match(f.calls[0].sql, /count\(\*\)::int FROM filtered/);
  assert.match(f.calls[0].sql, /"manufacturedOn"<=/);
  assert.ok(f.calls[0].params.includes(hospitalId));
  assert.ok(f.calls[0].params.includes(true));
  const queue = fake([[{ total: 0, items: [] }]]);
  await listPrescriptions(queue.tx, actor('PHARMACIST'), { ...q, pharmacyView: 'queue' }, key);
  assert.match(queue.calls[0].sql, /s\."fulfillmentStatus" IN \('PENDING','VERIFIED'\)/);
  assert.match(queue.calls[0].sql, /s\."hospitalId"=\?::uuid/);
});

test('fulfilled history preserves the signed snapshot and actual committed fulfillment time, not issue time', async () => {
  const fulfilledAt = new Date(now.getTime() + 3600000).toISOString();
  const row = { ...documentRow, fulfillmentStatus: 'FULFILLED', fulfilledAt };
  const f = fake([[{ total: 1, items: [row] }], [{ snapshot: JSON.stringify(document) }]]);
  const result = (await listPrescriptions(f.tx, actor('PHARMACIST'), { ...q, pharmacyView: 'history' }, key)).data[0];
  assert.equal(result.fulfilledAt, fulfilledAt);
  assert.equal(result.fulfillmentStatus, 'FULFILLED');
  assert.deepEqual(result.items, document.items);
  assert.match(f.calls[0].sql, /disp\."hospitalId"=s\."hospitalId" AND disp\."prescriptionId"=s\."id"/);
  assert.match(f.calls[0].sql, /s\."fulfillmentStatus"='FULFILLED' AND f\."fulfilledAt">=s\."signedAt"/);
  assert.match(f.calls[0].sql, /ORDER BY coalesce\("fulfilledAt","issuedAt"\) DESC,id OFFSET/);
  const normal = fake([[{ total: 1, items: [row] }], [{ snapshot: JSON.stringify(document) }]]);
  assert.equal((await listPrescriptions(normal.tx, actor(), q, key)).data[0].fulfilledAt, undefined);
});
