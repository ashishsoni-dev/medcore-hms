const {test}=require('./unit-runner.cjs');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {ROLES,roleGrants}=require('../dist/auth/role-grants.js');
const {claimInput,claimDecision,claimQuery,reconciliationQuery,patientClaimQuery}=require('../dist/billing/insurance-policy.js');
const {createClaim,updateClaim,listClaims,listReconciliation,listPatientClaims}=require('../dist/billing/insurance-service.js');
const h=randomUUID(),id=randomUUID(),invoiceId=randomUUID(),patientId=randomUUID(),uid=randomUUID(),paymentId=randomUUID(),key=randomBytes(32).toString('hex');
const actor=role=>({id:uid,role,active:true,emailVerified:true,hospitalId:role==='SUPER_ADMIN'?null:h,permissions:roleGrants(role,false)});
const acct=actor('ACCOUNTANT'),ctx={ip:'127.0.0.1',requestId:randomUUID()};
const input={invoiceId,provider:'Fictional insurer',policyNumber:'DEMO-POLICY-1234',requestedAmount:'60.01'};
const stamp='2026-12-12T08:00:00.000Z', invoiceState={status:'ISSUED',issuedAt:'2026-12-12T07:00:00.000Z',currency:'INR',total:'100.00',paid:'0.00',invalidPayment:false};
const base={hospitalId:h,invoiceId,invoiceNumber:'INV-DEMO',patientId,patientName:'Fictional Patient',patientNumber:'DEMO-1'};
const row={...base,...input,id,status:'DRAFT',approvedAmount:null,tpaReference:null,createdAt:stamp,updatedAt:stamp,attachmentIds:[],invoiceState};
const payment={...base,id:paymentId,method:'CASH',status:'SUCCEEDED',amount:'10.00',createdAt:stamp,confirmedAt:stamp,reconciledAt:null,invoiceState:{...invoiceState,status:'PARTIALLY_PAID',paid:'10.00'}};
function fake(answers=[],results=[]) {
  const calls=[];return {calls,writes:()=>calls.filter(x=>x.kind==='write'),tx:{
    $queryRaw:async(parts,...params)=>{calls.push({kind:'query',sql:parts.join('?'),params});assert.ok(answers.length,'Unexpected query');const a=answers.shift();return typeof a==='function'?a(params,calls):a;},
    $executeRaw:async(parts,...params)=>{calls.push({kind:'write',sql:parts.join('?'),params});const r=results.length?results.shift():1;if(r instanceof Error)throw r;return r;}
  }};
}
const status=n=>e=>e.status===n;
const page=(r,total=1)=>[{total,items:r?[r]:[]}];
const receipt=(r=row)=>(_params,calls)=>page({...r,id:calls.find(c=>c.sql.includes('INSERT INTO "InsuranceClaim"'))?.params[0]??r.id});
test('claim and reconciliation inputs whitelist exact scope, positive amounts, status-specific decisions and calendar dates',()=>{
  assert.deepEqual(claimInput({...input,attachmentIds:[]}),input);
  for(const bad of [null,[],{}, {...input,invoiceId:'x'},{...input,requestedAmount:'0.00'},{...input,requestedAmount:'1.1'},{...input,requestedAmount:2},{...input,provider:' '},{...input,policyNumber:'a\u0000b'},{...input,attachmentIds:[id]},{...input,status:'APPROVED'},{...input,hospitalId:h}])assert.equal(claimInput(bad),null);
  assert.deepEqual(claimDecision({status:'SUBMITTED',tpaReference:' TPA-DEMO '}),{status:'SUBMITTED',tpaReference:'TPA-DEMO'});
  assert.deepEqual(claimDecision({status:'APPROVED',approvedAmount:'50.00'}),{status:'APPROVED',approvedAmount:'50.00'});
  assert.deepEqual(claimDecision({status:'REJECTED'}),{status:'REJECTED'});
  for(const bad of [{status:'DRAFT'},{status:'APPROVED'},{status:'APPROVED',approvedAmount:'0.00'},{status:'SUBMITTED',approvedAmount:'1.00'},{status:'REJECTED',approvedAmount:'0.00'},{status:'SUBMITTED',tpaReference:'\n'},{status:'REJECTED',invoiceId}])assert.equal(claimDecision(bad),null);
  assert.deepEqual(claimQuery({invoiceId,status:'APPROVED',search:' % ',page:'2',limit:'5'}),{page:2,limit:5,search:'%',id:null,invoiceId,status:'APPROVED'});
  for(const bad of [{status:'PAID'},{id:'x'},{hospitalId:h},{limit:'101'},{search:['a']}])assert.equal(claimQuery(bad),null);
  assert.equal(reconciliationQuery({}).status,'SUCCEEDED');assert.equal(reconciliationQuery({reconciled:'false'}).reconciled,false);assert.equal(reconciliationQuery({status:'FAILED'}).status,'FAILED');
  for(const bad of [{from:'2025-02-29'},{from:'2026-12-13',to:'2026-12-12'},{status:'DRAFT'},{reconciled:'1'},{status:'FAILED',reconciled:'true'},{hospitalId:h}])assert.equal(reconciliationQuery(bad),null);
});
test('only live same-tenant accountants can access claims and reconciliation; invalid inputs and keys fail before SQL',async()=>{
  for(const a of [...ROLES.filter(r=>r!=='ACCOUNTANT').map(actor),{...acct,permissions:[]},{...acct,active:false},{...acct,hospitalId:null},{...acct,emailVerified:false}]){
    const f=fake();await assert.rejects(listClaims(f.tx,a,{},key),status(403));await assert.rejects(createClaim(f.tx,a,input,key,ctx),status(403));await assert.rejects(updateClaim(f.tx,a,id,{status:'SUBMITTED'},key,ctx),status(403));await assert.rejects(listReconciliation(f.tx,a,{}),status(403));assert.equal(f.calls.length,0);
  }
  const f=fake();await assert.rejects(createClaim(f.tx,acct,{...input,attachmentIds:[id]},key,ctx),status(400));await assert.rejects(listClaims(f.tx,acct,{},'wrong'),status(503));await assert.rejects(updateClaim(f.tx,acct,id,{status:'SUBMITTED'},'wrong',ctx),status(503));assert.equal(f.calls.length,0);
});
test('claim directory filters before pagination and decrypts only selected scoped policy numbers; no internal fields are projected',async()=>{
  const f=fake([page({...row,keyVersion:1,policyNumberCiphertext:'private',secret:'private'},7)]);
  const r=await listClaims(f.tx,acct,{invoiceId,status:'DRAFT',search:'%_',page:'2',limit:'2'},key);
  assert.deepEqual(r.meta,{page:2,limit:2,total:7,totalPages:4});assert.equal(r.data[0].policyNumber,input.policyNumber);assert.equal(r.data[0].outstanding,'100.00');assert.equal(r.data[0].hospitalId,h);
  assert.ok(!('invoiceState'in r.data[0])&&!('policyNumberCiphertext'in r.data[0])&&!('keyVersion'in r.data[0]));
  const q=f.calls[0];assert.equal(q.params[0],h);assert.match(q.sql,/selected AS MATERIALIZED/);assert.ok(q.sql.indexOf('OFFSET')<q.sql.indexOf('pgp_sym_decrypt'));assert.match(q.sql,/strpos/);assert.doesNotMatch(q.sql,/ILIKE/);assert.equal(f.writes().length,0);
  for(const bad of [{...row,hospitalId:randomUUID()},{...row,policyNumber:null},{...row,approvedAmount:'1.00'},{...row,status:'APPROVED',approvedAmount:'100.00'},{...row,invoiceState:{...invoiceState,invalidPayment:true}}])await assert.rejects(listClaims(fake([page(bad)]).tx,acct,{},key),status(409));
});
test('claim creation locks shared tenant and invoice, encrypts policy and audits without sensitive text; no payment mutation',async()=>{
  const f=fake([[{}],[invoiceState],[],receipt()]);const r=await createClaim(f.tx,acct,input,key,ctx);
  assert.equal(r.status,'DRAFT');assert.equal(r.outstanding,'100.00');assert.equal(r.policyNumber,input.policyNumber);
  assert.match(f.calls[0].sql,/pg_advisory_xact_lock/);assert.match(f.calls[1].sql,/FOR UPDATE OF i/);assert.match(f.calls[2].sql,/"status"<>'REJECTED'/);
  assert.equal(f.writes().length,2);assert.match(f.writes()[0].sql,/pgp_sym_encrypt/);assert.ok(f.writes()[0].params.includes(input.policyNumber));assert.ok(f.writes()[0].params.includes(key));assert.ok(f.writes()[1].params.includes('INSURANCE_CLAIM_CREATED'));assert.ok(!JSON.stringify(f.writes()[1]).includes(input.policyNumber));assert.ok(!JSON.stringify(f.writes()[1]).includes(key));
  assert.ok(f.writes().every(w=>!/UPDATE "Invoice"|INSERT INTO "Payment"/.test(w.sql)));
});
test('claim creation denies foreign, draft, settled, excessive, inconsistent or duplicate claims and propagates failed audit',async()=>{
  for(const [answers,code] of [[[[{}],[]],404],[[[{}],[{...invoiceState,status:'DRAFT',issuedAt:null}]],409],[[[{}],[{...invoiceState,status:'PAID',paid:'100.00'}]],409],[[[{}],[{...invoiceState,status:'PARTIALLY_PAID',paid:'40.00'}]],409],[[[{}],[{...invoiceState,invalidPayment:true}]],409],[[[{}],[invoiceState],[{id}]],409]]){
    const f=fake(answers);await assert.rejects(createClaim(f.tx,acct,input,key,ctx),status(code));assert.equal(f.writes().length,0);
  }
  const f=fake([[{}],[invoiceState],[]],[1,new Error('audit failed')]);await assert.rejects(createClaim(f.tx,acct,input,key,ctx),/audit failed/);
});
test('claim transitions are locked, terminal decisions immutable, approval bounded and never changes payments or invoice status',async()=>{
  for(const [prior,decision,expected] of [['DRAFT',{status:'SUBMITTED',tpaReference:'DEMO-TPA'},'SUBMITTED'],['SUBMITTED',{status:'APPROVED',approvedAmount:'50.00'},'APPROVED'],['SUBMITTED',{status:'REJECTED'},'REJECTED']]){
    const saved={...row,status:expected,approvedAmount:decision.approvedAmount??null,tpaReference:decision.tpaReference??null};
    const f=fake([[{}],[{invoiceId,status:prior,requestedAmount:input.requestedAmount}],[invoiceState],page(saved)]);
    const r=await updateClaim(f.tx,acct,id,decision,key,ctx);assert.equal(r.status,expected);assert.equal(r.outstanding,'100.00');assert.equal(f.writes().length,2);assert.match(f.calls[1].sql,/FOR UPDATE/);assert.match(f.writes()[0].sql,/UPDATE "InsuranceClaim"/);assert.ok(f.writes()[1].params.includes('INSURANCE_CLAIM_STATUS_CHANGED'));assert.ok(!JSON.stringify(f.writes()).includes(input.policyNumber));assert.ok(f.writes().every(w=>!/UPDATE "Invoice"|INSERT INTO "Payment"/.test(w.sql)));
  }
  for(const [answers,decision,code] of [[[[{}],[]],{status:'SUBMITTED'},404],[[[{}],[{invoiceId,status:'DRAFT',requestedAmount:'60.01'}]],{status:'APPROVED',approvedAmount:'50.00'},409],[[[{}],[{invoiceId,status:'APPROVED',requestedAmount:'60.01'}]],{status:'REJECTED'},409],[[[{}],[{invoiceId,status:'SUBMITTED',requestedAmount:'60.01'}],[invoiceState]],{status:'APPROVED',approvedAmount:'60.02'},409]]){
    const f=fake(answers);await assert.rejects(updateClaim(f.tx,acct,id,decision,key,ctx),status(code));assert.equal(f.writes().length,0);
  }
  const f=fake([[{}],[{invoiceId,status:'SUBMITTED',requestedAmount:'60.01'}],[invoiceState]],[1,new Error('audit failed')]);await assert.rejects(updateClaim(f.tx,acct,id,{status:'REJECTED'},key,ctx),/audit failed/);
});
test('reconciliation projects confirmed ledger and separate failed attempts, applies local date filters and hides keys and private data',async()=>{
  const f=fake([page({...payment,providerReference:'private',idempotencyKey:'private',recordedById:uid},2)]);
  const r=await listReconciliation(f.tx,acct,{from:'2026-12-12',to:'2026-12-13',reconciled:'false',limit:'1'});
  assert.equal(r.data[0].outstanding,'90.00');assert.equal(r.data[0].reconciledAt,null);assert.equal(r.meta.totalPages,2);assert.ok(!('idempotencyKey'in r.data[0])&&!('providerReference'in r.data[0])&&!('recordedById'in r.data[0]));
  assert.equal(f.calls[0].params[0],h);assert.ok(f.calls[0].params.includes('SUCCEEDED'));assert.match(f.calls[0].sql,/AT TIME ZONE h\."timeZone"/);assert.match(f.calls[0].sql,/selected AS MATERIALIZED/);assert.equal(f.writes().length,0);
  const failed={...payment,status:'FAILED',method:'STRIPE',confirmedAt:null,invoiceState};const p=await listReconciliation(fake([page(failed)]).tx,acct,{status:'FAILED'});assert.equal(p.data[0].outstanding,'100.00');assert.equal(p.data[0].confirmedAt,null);
  for(const bad of [{...payment,hospitalId:randomUUID()},{...payment,confirmedAt:null},{...failed,reconciledAt:stamp},{...payment,invoiceState:{...payment.invoiceState,paid:'110.00'}}])await assert.rejects(listReconciliation(fake([page(bad)]).tx,acct,{}),status(409));
});

const patient={...actor('PATIENT'),patientId};
const patientClaim={...row,status:'APPROVED',approvedAmount:'50.00',invoiceState:{...invoiceState,status:'PARTIALLY_PAID',paid:'10.00'}};
test('patient claim query and grant are separate from accountant routes and reject scope injection or draft status before SQL',async()=>{
  assert.deepEqual(patientClaimQuery({page:'2',limit:'5',status:'APPROVED',search:' %_ '}),{page:2,limit:5,status:'APPROVED',search:'%_'});
  const f=fake();
  for(const a of [...ROLES.filter(r=>r!=='PATIENT').map(r=>({...actor(r),patientId,permissions:['GET /insurance-claims/me']})),{...patient,patientId:null},{...patient,active:false},{...patient,permissions:[]},{...patient,emailVerified:false}])await assert.rejects(listPatientClaims(f.tx,a,{}),status(403));
  for(const bad of [{id},{invoiceId},{hospitalId:h},{patientId},{status:'DRAFT'},{status:['APPROVED']},{page:'01'},{page:'1\n'},{limit:'101'},{search:['a']}]){
    assert.equal(patientClaimQuery(bad),null);await assert.rejects(listPatientClaims(f.tx,patient,bad),status(400));
  }
  assert.equal(f.calls.length,0);
});
test('patient history applies exact own tenant and current account link before pagination, preserves real ledger balance, and never reads or returns staff secrets',async()=>{
  const f=fake([page({...patientClaim,policyNumberCiphertext:'secret',providerReference:'secret'})]);
  const result=await listPatientClaims(f.tx,patient,{status:'APPROVED',search:'%_',limit:'1'});
  assert.deepEqual(result,{success:true,data:[{id,hospitalId:h,patientId,invoiceId,invoiceNumber:base.invoiceNumber,provider:input.provider,status:'APPROVED',requestedAmount:input.requestedAmount,approvedAmount:'50.00',outstanding:'90.00',createdAt:stamp,updatedAt:stamp}],meta:{page:1,limit:1,total:1,totalPages:1}});
  const q=f.calls[0];assert.deepEqual(q.params.slice(0,3),[h,patientId,uid]);assert.match(q.sql,/JOIN "PatientAccount"/);assert.match(q.sql,/a\."userId"=\?/);assert.match(q.sql,/p\."deletedAt" IS NULL/);assert.match(q.sql,/c\."status" IN \('SUBMITTED','APPROVED','REJECTED'\)/);assert.ok(q.sql.indexOf('c."hospitalId"=?')<q.sql.indexOf('OFFSET'));assert.match(q.sql,/strpos/);assert.doesNotMatch(q.sql,/pgp_sym_decrypt|policyNumber|tpaReference|Attachment|ILIKE/);assert.equal(f.writes().length,0);
  for(const row of [{...patientClaim,status:'SUBMITTED',approvedAmount:null},{...patientClaim,status:'REJECTED',approvedAmount:null}])assert.equal((await listPatientClaims(fake([page(row)]).tx,patient,{})).data[0].approvedAmount,null);
  assert.equal((await listPatientClaims(fake([page({...patientClaim,invoiceState:{...invoiceState,status:'PAID',paid:'100.00'}})]).tx,patient,{})).data[0].outstanding,'0.00');
});
test('patient claim projection fails closed for malformed scope, state, money, dates, counts and duplicate rows',async()=>{
  for(const bad of [{...patientClaim,patientId:randomUUID()},{...patientClaim,hospitalId:randomUUID()},{...patientClaim,status:'DRAFT'},{...patientClaim,approvedAmount:null},{...patientClaim,approvedAmount:'61.00'},{...patientClaim,status:'REJECTED'},{...patientClaim,requestedAmount:'101.00'},{...patientClaim,createdAt:'invalid'},{...patientClaim,updatedAt:'2026-12-11T00:00:00Z'},{...patientClaim,invoiceState:{...invoiceState,invalidPayment:true}},{...patientClaim,invoiceState:{...invoiceState,status:'VOID'}}]) await assert.rejects(listPatientClaims(fake([page(bad)]).tx,patient,{}),status(409));
  for(const bad of [[{total:1,items:[]}],[{total:2,items:[patientClaim,patientClaim]}],[{total:-1,items:[]}],[{total:1,items:[patientClaim]}]]){
    const q=bad[0].total===1&&bad[0].items.length===1?{status:'REJECTED'}:{};
    await assert.rejects(listPatientClaims(fake([bad]).tx,patient,q),status(409));
  }
  assert.deepEqual((await listPatientClaims(fake([page(null,0)]).tx,patient,{})).data,[]);
});
