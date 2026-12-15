const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { labResultSubmission, evaluateLabResult } = require('../dist/laboratory/result-policy.js');
const { submitLabResults } = require('../dist/laboratory/result-service.js');
const hospitalId = randomUUID(), order = randomUUID(), testId = randomUUID(), second = randomUUID(), orderTestId = randomUUID(), secondOrderTestId = randomUUID(), rangeId = randomUUID();
const key = '0123456789abcdef'.repeat(4), ctx = { ip:'127.0.0.1', requestId:randomUUID() };
const actor = role => ({ id:randomUUID(), role, hospitalId:role==='SUPER_ADMIN'?null:hospitalId, active:true, emailVerified:true, permissions:roleGrants(role,false) });
const result = { testId, value:'1.5000', unit:'fictional unit' };
const qualitative = { testId:second,value:'Fictional finding',unit:null };
const body = { expectedRevision:0,results:[result,qualitative] };
const range = { id:rangeId,unit:result.unit,lower:'1.0000',upper:'2.0000',sex:'female',minAgeYears:18,maxAgeYears:65 };
const at = new Date('2026-12-12T12:00:00Z');
const state = { id:order,status:'PROCESSING',sampleCollectedAt:at };
const tests = [{id:orderTestId,testId,revision:0,ranges:[range]}, {id:secondOrderTestId,testId:second,revision:0,ranges:[]}];
const status = code => e => e.status === code;
function fake(answers = [], affected=1) {
  const calls=[];
  const tx={ $queryRaw:async(parts,...params)=>{calls.push({sql:parts.join('?'),params,write:false});assert.ok(answers.length,'Unexpected query');return answers.shift();},$executeRaw:async(parts,...params)=>{calls.push({sql:parts.join('?'),params,write:true});return affected;} };
  return {tx,calls,writes:()=>calls.filter(c=>c.write)};
}
const ready = (current=state,rows=tests)=>[[{}],[current],[{ageYears:35,sex:'female'}],rows];
test('result input is bounded, requires explicit revision and every item has an exact whitelist',()=>{
  assert.deepEqual(labResultSubmission(body),body);
  for(const invalid of [{...body,expectedRevision:-1},{...body,expectedRevision:1.1},{...body,expectedRevision:2147483647},{results:body.results},{...body,hospitalId},{...body,results:[]},{...body,results:[result,result]},{...body,results:[{...result,abnormal:false}]},{...body,results:[{...result,value:1.5}]},{...body,results:[{...result,value:'x\n'}]},{...body,results:[{...result,value:'\ud800'}]},{...body,results:[{...result,unit:undefined}]},{...body,results:[{...result,attachmentId:"invalid"}]}]) assert.equal(labResultSubmission(invalid),null);
});
test('reference evaluation uses exact decimal boundaries, correct age/sex and nullable abnormal status',()=>{
  const evaluate=(value,age=35,sex='female',ranges=[range],unit=result.unit)=>evaluateLabResult({...result,value,unit},ranges,age,sex);
  for(const value of ['1','1.0000','1.5','2.0000']) assert.equal(evaluate(value).abnormal,false);
  for(const value of ['0.9999','2.0001','-1']) assert.equal(evaluate(value).abnormal,true);
  for(const age of [18,65]) assert.equal(evaluate('2',age).abnormal,false);
  for(const age of [17,66]) assert.equal(evaluate('2.0001',age).abnormal,null);
  assert.equal(evaluate('2.0001',35,'male').abnormal,null);
  assert.equal(evaluate('-0.0001',35,'female',[{...range,lower:'-0.0001',upper:null}]).abnormal,false);
  assert.equal(evaluate('-0.0002',35,'female',[{...range,lower:'-0.0001',upper:null}]).abnormal,true);
  assert.equal(evaluate('5',35,'female',[{...range,lower:null,upper:'4'}]).abnormal,true);
  assert.equal(evaluate('5',35,'female',[{...range,lower:null,upper:null}]).abnormal,null);
  for(const value of ['1e1','0.00001','NaN','100000000','positive']) assert.equal(evaluate(value),null);
  assert.equal(evaluate('2',35,'female',[range],'wrong unit'),null);
  assert.equal(evaluate('Fictional finding',35,'female',[],null).abnormal,null);
  assert.throws(()=>evaluate('1',35,'female',[range,{...range,id:randomUUID()}]),/Ambiguous/);
  assert.deepEqual(evaluate('1').referenceRange,{id:rangeId,lower:'1.0000',upper:'2.0000'});
});
test('only live laboratory technicians with valid key can submit; unauthorized and malformed calls never query',async()=>{
  for(const role of ROLES.filter(r=>r!=='LAB_TECHNICIAN')){const f=fake();await assert.rejects(submitLabResults(f.tx,actor(role),order,body,key,ctx),status(403));assert.equal(f.calls.length,0);}
  const lab=actor('LAB_TECHNICIAN');
  for(const [a,id,b,k,code] of [[{...lab,permissions:[]},order,body,key,403],[lab,'bad',body,key,400],[lab,order,{...body,expectedRevision:-1},key,400],[lab,order,body,undefined,503]]){const f=fake();await assert.rejects(submitLabResults(f.tx,a,id,b,k,ctx),status(code));assert.equal(f.calls.length,0);}
});
test('submission locks the order, uses collection-local demographics, encrypts every revision and audits without result plaintext',async()=>{
  const f=fake(ready()),lab=actor('LAB_TECHNICIAN');
  const response=await submitLabResults(f.tx,lab,order,body,key,ctx);
  assert.equal(response.revision,1);assert.equal(response.status,'PENDING_APPROVAL');assert.equal(response.sampleCollectedAt,at.toISOString());assert.equal(response.results[0].abnormal,false);assert.equal(response.results[1].abnormal,null);
  assert.match(f.calls[0].sql,/pg_advisory_xact_lock/);assert.match(f.calls[1].sql,/FOR UPDATE OF p,a,r,o/);assert.match(f.calls[2].sql,/sampleCollectedAt.*AT TIME ZONE.*dateOfBirth/);
  assert.ok(f.calls[3].params.includes(hospitalId)&&f.calls[3].params.includes(order));
  assert.equal(f.writes().length,4);
  for(const [i,w] of f.writes().slice(0,2).entries()){assert.match(w.sql,/INSERT INTO "LabResult"/);assert.match(w.sql,/pgp_sym_encrypt.*aes256/);assert.ok(w.params.includes(hospitalId)&&w.params.includes(lab.id)&&w.params.includes(1)&&w.params.includes(key));const snapshot=JSON.parse(w.params[4]);assert.equal(snapshot.value,body.results[i].value);assert.equal(snapshot.version,1);}
  assert.match(f.writes()[2].sql,/PENDING_APPROVAL/);assert.ok(f.writes()[3].params.includes('LAB_RESULTS_SUBMITTED'));assert.ok(!JSON.stringify(f.writes()[3]).includes(result.value));assert.ok(!JSON.stringify(response).includes(key));
});
test('foreign order, premature or terminal state, incomplete tests, stale revision and invalid values fail without writes',async()=>{
  for(const [answers,b,code] of [[[[{}],[]],body,404],[[[{}],[{...state,status:'ORDERED',sampleCollectedAt:null}]],body,409],[[[{}],[{...state,status:'PENDING_APPROVAL'}]],body,409],[[[{}],[{...state,status:'APPROVED'}]],body,409],[ready(),{...body,results:[result]},400],[ready(),{...body,results:[result,{...qualitative,testId:randomUUID()}]},400],[ready(),{...body,expectedRevision:1},409],[ready(),{...body,results:[{...result,value:'NaN'},qualitative]},400],[ready(state,tests.map(t=>({...t,revision:1}))),body,409]]){const f=fake(answers);await assert.rejects(submitLabResults(f.tx,actor('LAB_TECHNICIAN'),order,b,key,ctx),status(code));assert.equal(f.writes().length,0);}
});
test('rejected results require a fresh expected revision and append replacements, never overwriting old results',async()=>{
  const rows=tests.map(t=>({...t,revision:1})), rejected={...state,status:'REJECTED'},f=fake(ready(rejected,rows));
  const r=await submitLabResults(f.tx,actor('LAB_TECHNICIAN'),order,{...body,expectedRevision:1},key,ctx);
  assert.equal(r.revision,2);assert.ok(f.writes().slice(0,2).every(w=>w.sql.startsWith('INSERT INTO "LabResult"')&&w.params.includes(2)));
  const stale=fake(ready(rejected,rows));await assert.rejects(submitLabResults(stale.tx,actor('LAB_TECHNICIAN'),order,body,key,ctx),status(409));assert.equal(stale.writes().length,0);
  const failed=fake(ready(),0);await assert.rejects(submitLabResults(failed.tx,actor('LAB_TECHNICIAN'),order,body,key,ctx),status(409));assert.equal(failed.writes().length,3);
});

test('attachment-only and hybrid submissions bind unused files to the immutable revision without inferred values', async()=>{
  const attachmentId=randomUUID(), entry={testId:second,value:null,unit:null,attachmentId}, hybrid={...result,attachmentId};
  const input={expectedRevision:0,results:[hybrid,entry]};
  assert.deepEqual(labResultSubmission(input),input);
  for(const invalid of [{...entry,attachmentId:undefined},{...entry,unit:'unit'},{...entry,abnormal:false}]) assert.equal(labResultSubmission({...input,results:[invalid]}),null);
  const stored={id:attachmentId,hospitalId,orderId:order,fileName:'Report.pdf',mimeType:'application/pdf',sizeBytes:200,createdAt:at,storageKey:`local-v1/${hospitalId}/${attachmentId}`,sha256:'a'.repeat(64)};
  const f=fake([...ready(),[stored]]); const r=await submitLabResults(f.tx,actor('LAB_TECHNICIAN'),order,input,key,ctx);
  assert.deepEqual(r.results[1],{...entry,abnormal:null,referenceRange:null}); assert.equal(r.results[0].attachmentId,attachmentId); assert.equal(r.results[0].abnormal,false);
  assert.equal(f.writes()[0].params.at(-1),attachmentId); assert.equal(f.writes()[1].params[4],null); assert.equal(f.writes()[1].params.at(-1),attachmentId);
  const unavailable=fake([...ready(),[]]);await assert.rejects(submitLabResults(unavailable.tx,actor('LAB_TECHNICIAN'),order,input,key,ctx),status(404));assert.equal(unavailable.writes().length,0);
});
