const {test}=require('./unit-runner.cjs');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {fictionalPdf}=require('./attachment-fixture.cjs');
const {ROLES,roleGrants}=require('../dist/auth/role-grants.js');
const {attachmentHash,storageKey,uploadPath}=require('../dist/medical-records/attachment-storage.js');
const {claimAttachmentQuery,reconciliationInput}=require('../dist/billing/insurance-policy.js');
const {uploadClaimDocument,listClaimDocuments,readClaimDocument,MAX_CLAIM_DOCUMENTS}=require('../dist/billing/insurance-attachments.js');
const {confirmReconciliation}=require('../dist/billing/insurance-service.js');
const h=randomUUID(),claimId=randomUUID(),id=randomUUID(),invoiceId=randomUUID(),paymentId=randomUUID(),uid=randomUUID();
const key='0123456789abcdef'.repeat(4),context={ip:'127.0.0.1',requestId:randomUUID()};
const actor=(role='ACCOUNTANT')=>({id:uid,role,hospitalId:role==='SUPER_ADMIN'?null:h,active:true,emailVerified:true,permissions:roleGrants(role,false)}),acct=actor();
const at=new Date('2026-12-12T08:00:00Z'),later=new Date('2026-12-12T08:01:00Z'),bytes=fictionalPdf(),file={originalname:'Fictional claim.pdf',mimetype:'application/pdf',size:bytes.length,buffer:bytes};
const stored={id,hospitalId:h,claimId,fileName:file.originalname,mimeType:file.mimetype,sizeBytes:file.size,createdAt:at,storageKey:storageKey(h,id),sha256:attachmentHash(bytes),status:'AVAILABLE'};
const receipt={id,hospitalId:h,claimId,fileName:file.originalname,mimeType:file.mimetype,sizeBytes:file.size,createdAt:at.toISOString()};
const payment={id:paymentId,hospitalId:h,invoiceId,method:'CASH',status:'SUCCEEDED',amount:'10.00',createdAt:at,confirmedAt:at,reconciledAt:null,reconciledById:null};
const invoice={status:'PARTIALLY_PAID',issuedAt:at,currency:'INR',total:'100.00',paid:'10.00',invalidPayment:false};
const confirmation={confirmed:true,expectedAmount:'10.00'};
function fake(answers=[],fail=false) {
  const calls=[],writes=[],storageCalls=[];
  return {calls,writes,storageCalls,tx:{
    $queryRaw:async(parts,...params)=>{calls.push({sql:parts.join('?'),params});assert.ok(answers.length,'Unexpected query');return answers.shift();},
    $executeRaw:async(parts,...params)=>{writes.push({sql:parts.join('?'),params});if(fail&&params.some(a=>['INSURANCE_DOCUMENT_UPLOADED','PAYMENT_RECONCILED'].includes(a)))throw new Error('audit failure');return 1;}
  },storage:{read:async(...args)=>{storageCalls.push(['read',...args]);return bytes;},write:async(...args)=>{storageCalls.push(['write',...args]);}}};
}
const status=n=>e=>e.status===n;
const upload=(f,a=acct,raw=file,k=key)=>uploadClaimDocument(f.tx,a,claimId,raw,k,context,f.storage);
const confirm=(f,a=acct,raw=confirmation)=>confirmReconciliation(f.tx,a,paymentId,raw,context);
test('supporting document route and exact reconciliation confirmation reject scope injection and malformed input',()=>{
  assert.ok(uploadPath.test(`/insurance-claims/${claimId}/attachments`));
  for(const p of [`/insurance-claims/${claimId}/attachments/`,`/insurance-claims/no-id/attachments`,`/insurance-claims/${claimId}/other`])assert.ok(!uploadPath.test(p));
  assert.deepEqual(claimAttachmentQuery({}),{attachmentId:null});assert.deepEqual(claimAttachmentQuery({attachmentId:id}),{attachmentId:id});
  for(const q of [{attachmentId:[id]},{attachmentId:'../x'},{hospitalId:h},{attachmentId:id,page:'1'}])assert.equal(claimAttachmentQuery(q),null);
  assert.deepEqual(reconciliationInput(confirmation),confirmation);
  for(const b of [null,{}, {confirmed:false,expectedAmount:'10.00'},{confirmed:true,expectedAmount:'0.00'},{confirmed:true,expectedAmount:10},{confirmed:true,expectedAmount:'1.1'},{...confirmation,hospitalId:h},{...confirmation,status:'SUCCEEDED'}])assert.equal(reconciliationInput(b),null);
});
test('document and reconciliation routes require current accountant permissions before SQL or storage',async()=>{
  for(const a of [...ROLES.filter(r=>r!=='ACCOUNTANT').map(actor),{...acct,permissions:[]},{...acct,active:false},{...acct,hospitalId:null}]){
    const f=fake();await assert.rejects(upload(f,a),status(403));await assert.rejects(listClaimDocuments(f.tx,a,claimId),status(403));await assert.rejects(readClaimDocument(f.tx,a,claimId,id,key,f.storage),status(403));await assert.rejects(confirm(f,a),status(403));assert.equal(f.calls.length+f.writes.length+f.storageCalls.length,0);
  }
  const f=fake();await assert.rejects(upload(f,acct,{...file,originalname:'../claim.pdf'}),status(400));await assert.rejects(upload(f,acct,file,'wrong'),status(503));await assert.rejects(confirm(f,acct,{confirmed:false,expectedAmount:'10.00'}),status(400));assert.equal(f.calls.length,0);
});
test('draft supporting upload binds new metadata and audit before encrypted storage, deduplicates and freezes at submission',async()=>{
  const f=fake([[{}],[{status:'DRAFT'}],[],[{createdAt:at}]]);const result=await upload(f);
  assert.deepEqual(result,{...receipt,id:result.id});assert.match(f.calls[0].sql,/pg_advisory_xact_lock/);assert.match(f.calls[1].sql,/FOR UPDATE OF c/);assert.match(f.calls[3].sql,/INSERT INTO "Attachment"/);assert.ok(f.calls[3].params.includes(attachmentHash(bytes)));
  assert.equal(f.writes.length,3);assert.match(f.writes[0].sql,/INSERT INTO "InsuranceClaimAttachment"/);assert.ok(f.writes[1].params.includes('INSURANCE_DOCUMENT_UPLOADED'));assert.match(f.writes[2].sql,/"status"='DRAFT'/);assert.deepEqual(f.storageCalls,[['write',h,result.id,bytes,key]]);
  const duplicate=fake([[{}],[{status:'DRAFT'}],[stored]]);assert.deepEqual(await upload(duplicate),receipt);assert.equal(duplicate.writes.length,0);assert.equal(duplicate.storageCalls[0][0],'read');
  for(const s of ['SUBMITTED','APPROVED','REJECTED']){const f=fake([[{}],[{status:s}]]);await assert.rejects(upload(f),status(409));assert.equal(f.writes.length+f.storageCalls.length,0);}
  const full=fake([[{}],[{status:'DRAFT'}],Array.from({length:MAX_CLAIM_DOCUMENTS},(_,i)=>{const id=randomUUID();return {...stored,id,fileName:`Other ${i}.pdf`,storageKey:storageKey(h,id)};})]);await assert.rejects(upload(full),status(409));assert.equal(full.writes.length,0);
  const failed=fake([[{}],[{status:'DRAFT'}],[],[{createdAt:at}]],true);await assert.rejects(upload(failed),/audit failure/);assert.equal(failed.storageCalls.length,0);
});
test('list and binary read require the exact tenant and claim link and never expose storage internals',async()=>{
  const f=fake([[{}],[{status:'APPROVED'}],[stored]]);assert.deepEqual(await listClaimDocuments(f.tx,acct,claimId),[receipt]);assert.equal(f.storageCalls.length,0);assert.match(f.calls[2].sql,/l\."hospitalId"=.*l\."claimId"=/);assert.deepEqual(f.calls[2].params,[h,claimId,MAX_CLAIM_DOCUMENTS+1]);
  const d=fake([[{}],[{status:'REJECTED'}],[stored]]);const r=await readClaimDocument(d.tx,acct,claimId,id,key,d.storage);assert.deepEqual(r,{attachment:receipt,bytes});assert.equal(d.storageCalls[0][0],'read');
  for(const answers of [[[{}],[]],[[{}],[{status:'APPROVED'}],[]]]){const f=fake(answers);await assert.rejects(readClaimDocument(f.tx,acct,claimId,id,key,f.storage),status(404));assert.equal(f.storageCalls.length,0);}
  for(const bad of [{...stored,claimId:randomUUID()},{...stored,hospitalId:randomUUID()},{...stored,status:'PENDING'},{...stored,storageKey:'bad'},{...stored,sha256:'bad'}]){const f=fake([[{}],[{status:'DRAFT'}],[bad]]);await assert.rejects(readClaimDocument(f.tx,acct,claimId,id,key,f.storage),status(503));assert.equal(f.storageCalls.length,0);}
});
test('reconciliation records only metadata and audit against exact confirmed ledger; duplicate review preserves timestamp',async()=>{
  const f=fake([[{}],[payment],[invoice],[{reconciledAt:later}]]);const r=await confirm(f);assert.deepEqual(r,{id:paymentId,hospitalId:h,invoiceId,amount:'10.00',reconciledAt:later.toISOString()});assert.match(f.calls[0].sql,/pg_advisory_xact_lock/);assert.match(f.calls[1].sql,/FOR UPDATE/);assert.match(f.calls[2].sql,/FOR UPDATE OF i/);assert.match(f.calls[3].sql,/UPDATE "Payment" SET "reconciledAt"=/);assert.doesNotMatch(f.calls[3].sql.split(" WHERE ")[0],/"amount"=|"status"=/);assert.equal(f.writes.length,1);assert.ok(f.writes[0].params.includes('PAYMENT_RECONCILED'));
  const replay=fake([[{}],[{...payment,reconciledAt:later,reconciledById:randomUUID()}],[invoice]]);assert.deepEqual(await confirm(replay),r);assert.equal(replay.writes.length,0);assert.equal(replay.calls.length,3);
  const rollback=fake([[{}],[payment],[invoice],[{reconciledAt:later}]],true);await assert.rejects(confirm(rollback),/audit failure/);
});
test('reconciliation rejects foreign, pending, failed, stale, inconsistent and unissued records without mutation',async()=>{
  await assert.rejects(confirm(fake([[{}],[]])),status(404));
  for(const bad of [{...payment,status:'FAILED',confirmedAt:null},{...payment,status:'PENDING'},{...payment,amount:'10.01'},{...payment,confirmedAt:null},{...payment,hospitalId:randomUUID()},{...payment,reconciledAt:later},{...payment,reconciledAt:later,reconciledById:'bad'}]){
    const f=fake([[{}],[bad],[invoice]]);await assert.rejects(confirm(f),status(409));assert.equal(f.writes.length,0);assert.ok(f.calls.every(c=>!c.sql.startsWith('UPDATE')));
  }
  for(const bad of [{...invoice,status:'DRAFT',issuedAt:null},{...invoice,invalidPayment:true},{...invoice,status:'ISSUED',paid:'0.00'},{...invoice,issuedAt:later}]){const f=fake([[{}],[payment],[bad]]);await assert.rejects(confirm(f),status(409));assert.equal(f.writes.length,0);}
  await assert.rejects(confirm(fake([[{}],[payment],[invoice],[]])),status(409));
});
