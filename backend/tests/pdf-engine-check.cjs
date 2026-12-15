// Explicit local smoke gate: real installed Chrome/Edge, no DB or real patient data.
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { loadPuppeteer } = require('../dist/documents/puppeteer-loader.cjs');
const { renderLocalPdf } = require('../dist/documents/local-pdf.js');
const { renderPrescriptionPdf, chromePath } = require('../dist/prescriptions/prescription-pdf.js');

function assertPdf(bytes) {
  assert.ok(Buffer.isBuffer(bytes));
  assert.ok(bytes.length >= 100 && bytes.length <= 8 * 1024 * 1024);
  assert.equal(bytes.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.match(bytes.subarray(-1024).toString('ascii'), /%%EOF\s*$/);
}

async function main() {
  const packagePath = join(__dirname, '..', 'node_modules', 'puppeteer-core', 'package.json');
  assert.equal(JSON.parse(readFileSync(packagePath, 'utf8')).version, '26.1.0');
  assert.equal(typeof (await loadPuppeteer()).launch, 'function');
  console.log('Puppeteer 26.1.0 native import passed; browser:', chromePath());
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.end('Blocked resource'); });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const target = `http://127.0.0.1:${server.address().port}/must-not-load`;
    assertPdf(await renderLocalPdf(`<!doctype html><html><body><h1>Fictional invoice PDF smoke</h1><img src="${target}"><script>fetch('${target}')</script></body></html>`));
    assert.equal(requests, 0, 'PDF must not fetch external page resources');
    const signature = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkaGhgYGBgYmBgYGBgAAALqgEE5z0TngAAAABJRU5ErkJggg==', 'base64');
    const date = '2026-12-12T04:00:00.000Z';
    const document = {
      version: 1, id: randomUUID(), hospitalId: randomUUID(), medicalRecordId: randomUUID(),
      patientId: randomUUID(), doctorId: randomUUID(), signatureId: randomUUID(),
      signatureDigest: createHash('sha256').update(signature).digest('hex'),
      hospitalName: 'Fictional Hospital', hospitalAddress: 'Demo address', timeZone: 'Asia/Kolkata',
      patientName: 'Fictional patient', patientNumber: 'DEMO-001', doctorName: 'Fictional doctor',
      specialisation: 'Demo specialty', licenseNumber: null, issuedAt: date, signedAt: date,
      items: [{ medicineId: randomUUID(), medicineName: 'Fictional medicine', form: 'TABLET',
        dosage: 'Demo dosage', frequency: 'BD', durationDays: 5, authorizedQuantity: 10 }],
    };
    assertPdf(await renderPrescriptionPdf(document, signature));
    assert.equal(requests, 0);
    console.log('STEP 4.1i REAL PDF ENGINE SMOKE PASSED');
  } finally {
    if (server.listening) await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
