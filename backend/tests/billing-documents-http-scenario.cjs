const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
async function billingDocumentsScenario({ clients, request, invoice, draft, paymentId, failedId }) {
  const { accountant, reception, patient1, patient2, foreign, foreignPatient, admin, doctor1, platform } = clients;
  const invoicePdf = `/invoices/${invoice.id}/pdf`, receipt = `/payments/${paymentId}/receipt`;
  for (const c of [admin, doctor1, platform, clients.nurse, clients.lab, clients.pharmacist]) {
    await request(c, invoicePdf, { expected:403, pdfResponse:true });
    await request(c, receipt, { expected:403, pdfResponse:true });
  }
  for (const c of [patient2, foreign, foreignPatient]) {
    await request(c, invoicePdf, { expected:404, pdfResponse:true });
    await request(c, receipt, { expected:404, pdfResponse:true });
  }
  for (const c of [accountant, patient1]) {
    await request(c, `/invoices/${draft.id}/pdf`, { expected:404, pdfResponse:true });
    await request(c, `/payments/${failedId}/receipt`, { expected:404, pdfResponse:true });
  }
  await request(accountant, '/invoices/not-an-id/pdf', { expected:400, pdfResponse:true });
  await request(accountant, '/payments/not-an-id/receipt', { expected:400, pdfResponse:true });
  await request(accountant, `/payments/${randomUUID()}/receipt`, { expected:404, pdfResponse:true });
  await request(patient1, invoicePdf+'?patientId='+patient2.patientId, { expected:400, pdfResponse:true });
  await request(accountant, receipt+'?format=html', { expected:400, pdfResponse:true });
  const before = (await request(patient1, `/invoices/${invoice.id}`)).data;
  assert.equal(before.status,'PAID'); assert.equal(before.outstanding,'0.00');
  for (const [c,path] of [[accountant,invoicePdf],[patient1,invoicePdf],[reception,receipt],[patient1,receipt]]) {
    const result = await request(c,path,{pdfResponse:true});
    assert.equal(result.status,200); assert.ok(result.bytes.length>100);
  }
  assert.deepEqual((await request(patient1, `/invoices/${invoice.id}`)).data,before);
  console.log('PASS printable invoice and confirmed-payment receipt, exact binary headers, scoped patient and tenant authorization, draft and failed-payment exclusion, and read-only downloads');
}
module.exports={billingDocumentsScenario};
