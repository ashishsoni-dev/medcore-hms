const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { readInvoiceDocument, readReceiptDocument, emptyDocumentQuery, billingDocumentHtml, verifiedBillingPdf } = require('../dist/billing/billing-documents.js');
const h = randomUUID(), invoiceId = randomUUID(), patientId = randomUUID(), paymentId = randomUUID(), uid = randomUUID();
const actor = role => ({ id:uid, role, active:true, emailVerified:true, hospitalId:role==='SUPER_ADMIN'?null:h, permissions:roleGrants(role,false), ...(role==='PATIENT'?{patientId}:{}) });
const staff = actor('ACCOUNTANT');
const base = { hospitalId:h, hospitalName:'Fictional <Hospital>', patientId, patientName:'Fictional & Patient', patientNumber:'DEMO-1', invoiceId, invoiceNumber:`INV-${invoiceId}`, currency:'INR', status:'PARTIALLY_PAID', issuedAt:new Date('2026-12-12T06:00:00Z') };
const line = { id:randomUUID(), source:'CONSULTATION', sourceId:randomUUID(), description:'Consultation <script>alert(1)</script>', quantity:1, unitPrice:'100.01', amount:'100.01' };
const invoice = { ...base, total:'100.01', paid:'10.01', invalidPayment:false, items:[line] };
const receipt = { ...base, paymentId, method:'CASH', paymentStatus:'SUCCEEDED', amount:'10.01', createdAt:new Date('2026-12-12T07:00:00Z'), confirmedAt:new Date('2026-12-12T07:00:00Z') };
const fake = rows => { const calls=[]; return {calls,tx:{$queryRaw:async(parts,...params)=>{calls.push({sql:parts.join('?'),params});return rows;},$executeRaw:async()=>{throw Error('Read unexpectedly attempted write');}}}; };
const status = code => error => error.status === code;

test('document requests accept an exact empty query and canonical resource IDs only', async()=>{
  assert.equal(emptyDocumentQuery({}),true); assert.equal(emptyDocumentQuery(Object.create(null)),true);
  for(const x of [null,undefined,[],1,'',new Date(),{hospitalId:h},{format:'html'},{paymentId}]) assert.equal(emptyDocumentQuery(x),false);
  const f=fake([]); await assert.rejects(readInvoiceDocument(f.tx,staff,'bad-id'),status(400)); await assert.rejects(readReceiptDocument(f.tx,staff,'bad-id'),status(400)); assert.equal(f.calls.length,0);
});
test('only live receptionist, accountant and own patient grants authorize PDF reads',async()=>{
  for(const a of [...ROLES.filter(r=>!['RECEPTIONIST','ACCOUNTANT','PATIENT'].includes(r)).map(actor),{...staff,permissions:[]},{...staff,active:false},{...staff,emailVerified:false},{...staff,hospitalId:null},{...actor('PATIENT'),patientId:null}]){
    const f=fake([]); await assert.rejects(readInvoiceDocument(f.tx,a,invoiceId),status(403)); await assert.rejects(readReceiptDocument(f.tx,a,paymentId),status(403)); assert.equal(f.calls.length,0);
  }
  for(const role of ['ACCOUNTANT','RECEPTIONIST','PATIENT']){
    const a=actor(role), f=fake([{...invoice,providerReference:'SECRET',items:[{...line,private:'secret'}]}]);
    const result=await readInvoiceDocument(f.tx,a,invoiceId); assert.equal(result.outstanding,'90.00'); assert.deepEqual(result.items,[line]); assert.ok(!('providerReference' in result));
    assert.deepEqual(f.calls[0].params,[h,invoiceId,role==='PATIENT'?patientId:null,role==='PATIENT'?patientId:null]);
    assert.match(f.calls[0].sql,/pay\."hospitalId"=i\."hospitalId"/); assert.match(f.calls[0].sql,/i\."issuedAt" IS NOT NULL/); assert.match(f.calls[0].sql,/pay\."status"='SUCCEEDED' AND pay\."confirmedAt" IS NOT NULL/);
    const r=fake([receipt]); assert.equal((await readReceiptDocument(r.tx,a,paymentId)).amount,'10.01'); assert.deepEqual(r.calls[0].params,[h,paymentId,role==='PATIENT'?patientId:null,role==='PATIENT'?patientId:null]); assert.match(r.calls[0].sql,/i\."hospitalId"=pay\."hospitalId"/);
  }
});
test('invoice document fails closed for foreign, missing, draft, void and inconsistent ledger or lines',async()=>{
  for(const rows of [[],[{...invoice,hospitalId:randomUUID()}],[{...invoice,patientId:randomUUID()}],[{...invoice,invoiceId:randomUUID()}]]) await assert.rejects(readInvoiceDocument(fake(rows).tx,actor('PATIENT'),invoiceId),status(404));
  for(const row of [{...invoice,status:'DRAFT'},{...invoice,status:'VOID'},{...invoice,issuedAt:null},{...invoice,currency:'USD'},{...invoice,invalidPayment:true},{...invoice,paid:'100.02'},{...invoice,status:'ISSUED'},{...invoice,status:'PAID'},{...invoice,paid:'0.00'},{...invoice,items:[]},{...invoice,items:[line,line]},{...invoice,items:[{...line,quantity:2}]},{...invoice,items:[{...line,source:'OTHER'}]},{...invoice,items:[{...line,amount:'1.00'}]},{...invoice,total:'101.01'}]) await assert.rejects(readInvoiceDocument(fake([row]).tx,staff,invoiceId),status(409));
  for(const [s,p,o] of [['ISSUED','0.00','100.01'],['PARTIALLY_PAID','10.01','90.00'],['PAID','100.01','0.00']]) assert.equal((await readInvoiceDocument(fake([{...invoice,status:s,paid:p}]).tx,staff,invoiceId)).outstanding,o);
});
test('receipts represent only the particular confirmed payment and deny unsuccessful or unissued records',async()=>{
  for(const row of [null,{...receipt,paymentId:randomUUID()},{...receipt,hospitalId:randomUUID()},{...receipt,patientId:randomUUID()},{...receipt,paymentStatus:'PENDING'},{...receipt,paymentStatus:'FAILED'},{...receipt,paymentStatus:'CANCELLED'},{...receipt,confirmedAt:null},{...receipt,status:'ISSUED'}]) await assert.rejects(readReceiptDocument(fake(row?[row]:[]).tx,actor('PATIENT'),paymentId),status(404));
  for(const row of [{...receipt,amount:'0.00'},{...receipt,method:'CARD'},{...receipt,confirmedAt:new Date('2026-12-12T06:00:00Z')},{...receipt,status:'VOID'}]) await assert.rejects(readReceiptDocument(fake([row]).tx,staff,paymentId),status(409));
  const r=fake([{...receipt,idempotencyKey:'SECRET',providerReference:'SECRET',recordedById:uid}]); const doc=await readReceiptDocument(r.tx,staff,paymentId);
  assert.equal(doc.kind,'receipt'); assert.equal(doc.amount,'10.01'); assert.equal(doc.confirmedAt,receipt.confirmedAt.toISOString()); assert.ok(!('outstanding' in doc)&&!('idempotencyKey' in doc)&&!('providerReference' in doc)&&!('recordedById' in doc));
  assert.match(r.calls[0].sql,/LIKE 'online:demo:v1:%'\) AS simulated/); assert.doesNotMatch(r.calls[0].sql.replace(`(pay."idempotencyKey" LIKE 'online:demo:v1:%') AS simulated`,''),/idempotencyKey|providerReference|recordedById/);
  assert.deepEqual(await readReceiptDocument(fake([{...receipt,status:'PAID'}]).tx,staff,paymentId),doc);
});
test('printable HTML escapes stored text and shows precise invoice and receipt totals without external resources',async()=>{
  const i=await readInvoiceDocument(fake([invoice]).tx,staff,invoiceId), r=await readReceiptDocument(fake([receipt]).tx,staff,paymentId);
  const html=billingDocumentHtml(i), cash=billingDocumentHtml(r);
  assert.match(html,/Fictional &lt;Hospital&gt;/); assert.match(html,/Fictional &amp; Patient/); assert.match(html,/&lt;script&gt;/); assert.doesNotMatch(html,/<script|https?:\/\//);
  assert.match(html,/Total: INR 100\.01/); assert.match(html,/Confirmed payments: INR 10\.01/); assert.match(html,/Outstanding: INR 90\.00/); assert.match(html,/Issued \(UTC\)/);
  assert.match(cash,/Amount received: INR 10\.01/); assert.match(cash,/not proof of full invoice settlement/); assert.doesNotMatch(cash,/Outstanding:|100\.01/);
  assert.match(billingDocumentHtml({...r,method:'STRIPE'}),/test transaction; no real funds/);
});
test('PDF rendering never starts for denied reads and exact document recheck rejects stale balances or revoked access',async()=>{
  const doc=await readInvoiceDocument(fake([invoice]).tx,staff,invoiceId); const bytes=Buffer.from('%PDF-test'); let n=0, renders=0;
  const render=async html=>{renders++;assert.match(html,/Invoice/);return bytes;};
  assert.equal(await verifiedBillingPdf(async()=>{n++;return doc;},render),bytes); assert.equal(n,2); assert.equal(renders,1);
  await assert.rejects(verifiedBillingPdf(async()=>{throw Error('denied');},render),/denied/); assert.equal(renders,1);
  n=0; await assert.rejects(verifiedBillingPdf(async()=>++n===1?doc:{...doc,status:'PAID',paid:'100.01',outstanding:'0.00'},render),status(409));
  n=0; await assert.rejects(verifiedBillingPdf(async()=>{if(++n===2)throw Error('revoked');return doc;},render),/revoked/);
  await assert.rejects(verifiedBillingPdf(async()=>doc,async()=>{throw Error('browser unavailable');}),/browser unavailable/);
});
