const assert = require('node:assert/strict');
const test = require('./unit-runner.cjs');
const { cloneFixture } = require('./fixture-clone.cjs');
const {randomUUID} = require('node:crypto');
const {ROLES,roleGrants} = require('../dist/auth/role-grants.js');
const {checkoutInput,beginTestCheckout} = require('../dist/billing/gateway-checkout.js');
const {validGatewayCheckout} = require('../dist/billing/gateway-adapters.js');
const h=randomUUID(), patientId=randomUUID(), userId=randomUUID(), invoiceId=randomUUID();
const actor=role=>({id:userId,role,hospitalId:role==='SUPER_ADMIN'?null:h,patientId,active:true,emailVerified:true,permissions:roleGrants(role,false)});
const input={method:'STRIPE',confirmed:true,expectedOutstanding:'75.25',idempotencyKey:randomUUID()};
const context={ip:'127.0.0.1',requestId:randomUUID()};
const invoice={id:invoiceId,hospitalId:h,patientId,status:'PARTIALLY_PAID',issuedAt:new Date('2026-12-12T00:00:00Z'),currency:'INR',total:'100.00'};
const ledger={paid:'24.75',pending:false,invalid:false};
const stripe={method:'STRIPE',reference:'cs_test_FictionalCheckout12345',url:'https://checkout.stripe.com/c/pay/cs_test_FictionalCheckout12345#fictional'};
const razor={method:'RAZORPAY',reference:'order_FictionalCheckout12345',publicKey:'rzp_test_Fictional12345'};
const status=n=>e=>e.status===n;
function fixture(opts={}) {
  let payment=opts.payment?cloneFixture(opts.payment):undefined, audits=[],active=false,accessCalls=0;
  const calls=[], remote=[], transactions=[];
  async function run(work,kind) {
    assert.equal(active,false,'remote IO or nested transaction');active=true;
    const before=cloneFixture(payment), oldAudits=audits.slice();
    transactions.push('begin:'+kind);
    const tx={
      async $queryRaw(parts,...params){
        const sql=parts.join('?');calls.push({sql,params});
        if(sql.includes('pg_advisory_xact_lock')) {assert.equal(params[0],h);return [{}];}
        if(sql.includes('FROM "Invoice" i JOIN "Patient"')) {assert.deepEqual(params,[h,invoiceId,patientId,userId]);return opts.invoice===null?[]:[{...invoice,...opts.invoice,...(payment?.status==='SUCCEEDED'&&opts.race?{status:'PAID'}:{})}];}
        if(sql.includes('FROM "Payment" WHERE')&&sql.includes('"idempotencyKey"=?')){assert.equal(params[0],h);return payment&&payment.idempotencyKey===params[1]?[cloneFixture(payment)]:[];}
        if(sql.includes('bool_or'))return [{...ledger,...opts.ledger,pending:opts.ledger?.pending??(payment?.status==='PENDING')}];
        if(sql.includes('FROM "Hospital"'))return [{id:h}];
        if(sql.includes('FROM "Invoice" WHERE'))return [{id:invoiceId}];
        assert.fail('unexpected query '+sql);
      },
      async $executeRaw(parts,...params){
        const sql=parts.join('?');calls.push({sql,params});
        if(sql.includes('INSERT INTO "Payment"')) {
          assert.ok(!payment);const [id,hospitalId,invoiceId,method,amount,idempotencyKey,recordedById]=params;
          payment={id,hospitalId,invoiceId,method,amount,idempotencyKey,recordedById,status:'PENDING',confirmedAt:null,providerReference:null};return opts.insertCount??1;
        }
        if(sql.includes('UPDATE "Payment"')) {
          const [providerReference,hospitalId,id,invoiceId,recordedById,method,amount,key]=params;
          assert.deepEqual([hospitalId,id,invoiceId,recordedById,method,amount,key],[payment.hospitalId,payment.id,payment.invoiceId,payment.recordedById,payment.method,payment.amount,payment.idempotencyKey]);
          if(payment.providerReference!==null||payment.status!=='PENDING'||opts.bindCount===0)return 0;payment.providerReference=providerReference;return opts.bindCount??1;
        }
        if(sql.includes('INSERT INTO "AuditLog"')) {
          const action=params.find(v=>['ONLINE_CHECKOUT_RESERVED','ONLINE_CHECKOUT_REFERENCE_BOUND'].includes(v));assert.ok(action);
          if(opts.failAudit===action)throw new Error('audit failure');audits.push(action);return 1;
        }
        assert.fail('unexpected write '+sql);
      }
    };
    try {const value=await work(tx);transactions.push('commit:'+kind);return value;}
    catch(error){payment=before;audits=oldAudits;transactions.push('rollback:'+kind);throw error;}
    finally{active=false;}
  }
  const access=work=>{accessCalls++;if(opts.revoke&&accessCalls>1)throw Object.assign(new Error('revoked'),{status:401});return run(tx=>work(tx,opts.changedActor&&accessCalls>1?opts.changedActor:opts.actor??actor('PATIENT')),'access');};
  const db={$transaction:work=>run(work,'bind')};
  const adapter=method=>({async create(intent){assert.equal(active,false);assert.equal(payment.status,'PENDING');assert.equal(payment.providerReference,null);assert.deepEqual(intent,{method,paymentId:payment.id,amount:payment.amount});assert.equal(transactions.at(-1),'commit:access');assert.deepEqual(audits,['ONLINE_CHECKOUT_RESERVED']);remote.push(intent);if(opts.race){payment.providerReference=opts.race.reference??stripe.reference;payment.status=opts.race.status;payment.confirmedAt=payment.status==='SUCCEEDED'?new Date():null;}if(opts.remoteError)throw new Error('private provider detail');return opts.outcome??{status:'created',checkout:method==='STRIPE'?stripe:razor};}});
  const adapters=opts.offline?{}:{STRIPE:adapter('STRIPE'),RAZORPAY:adapter('RAZORPAY')};
  return {access,db,adapters,calls,remote,transactions,payment:()=>payment,audits:()=>audits,begin:(body=input,id=invoiceId)=>beginTestCheckout(access,db,adapters,id,body,context)};
}
test('checkout requires exact reviewed INR balance, confirmed gateway and canonical request ID; no caller identity or provider data',async()=>{
  assert.deepEqual(checkoutInput(input),input);
  for(const raw of [null,[],{}, {...input,confirmed:false},{...input,method:'CASH'},{...input,expectedOutstanding:75.25},{...input,expectedOutstanding:'075.25'},{...input,expectedOutstanding:'75.25\n'},{...input,expectedOutstanding:'0.00'},{...input,idempotencyKey:input.idempotencyKey+'\n'},{...input,expectedOutstanding:'10000000.00'},{...input,hospitalId:h},{...input,amount:'1.00'},{...input,providerReference:stripe.reference},{...input,returnUrl:stripe.url}]){
    assert.equal(checkoutInput(raw),null);const f=fixture();await assert.rejects(f.begin(raw),status(400));assert.equal(f.calls.length,0);
  }
  const f=fixture();await assert.rejects(f.begin(input,invoiceId+'\n'),status(400));assert.equal(f.calls.length,0);
});
test('both test checkout results must be exact, validated provider objects, never arbitrary redirects or live keys',()=>{
  assert.equal(validGatewayCheckout(stripe,'STRIPE'),true);assert.equal(validGatewayCheckout(razor,'RAZORPAY'),true);
  for(const x of [null,{},stripe,{...razor,publicKey:'rzp_live_Fictional12345'},{...razor,reference:'pay_Fictional12345'},{...razor,extra:1}])assert.equal(validGatewayCheckout(x,'RAZORPAY'),false);
  for(const x of [{...stripe,url:'https://evil.example/c/pay/'+stripe.reference},{...stripe,url:stripe.url+'\n'},{...stripe,reference:'cs_live_Fictional12345'},{...stripe,url:stripe.url.replace(stripe.reference,'cs_test_Different12345')}])assert.equal(validGatewayCheckout(x,'STRIPE'),false);
});
test('offline gateways, every non-patient role and revoked or incomplete grants cannot reserve a payment',async()=>{
  const f=fixture({offline:true});await assert.rejects(f.begin(),status(503));assert.equal(f.calls.length,0);
  for(const a of [...ROLES.filter(r=>r!=='PATIENT').map(actor),{...actor('PATIENT'),active:false},{...actor('PATIENT'),emailVerified:false},{...actor('PATIENT'),patientId:null},{...actor('PATIENT'),permissions:[]},{...actor('PATIENT'),permissions:roleGrants('PATIENT',false).filter(p=>p!=='GET /invoices/:id/payments')}]) {
    const g=fixture({actor:a});await assert.rejects(g.begin(),status(403));assert.equal(g.calls.length,0);assert.equal(g.remote.length,0);
  }
});
test('new checkout reserves exactly the confirmed ledger balance before remote IO and binds only an exact pending reference',async()=>{
  for(const checkout of [stripe,razor]){
    const f=fixture();const body={...input,method:checkout.method},result=await f.begin(body);
    assert.deepEqual(result,{status:'created',paymentId:f.payment().id,amount:'75.25',checkout});assert.deepEqual(f.transactions,['begin:access','commit:access','begin:bind','commit:bind','begin:access','commit:access']);
    assert.equal(f.payment().status,'PENDING');assert.equal(f.payment().confirmedAt,null);assert.equal(f.payment().providerReference,checkout.reference);assert.equal(f.payment().recordedById,userId);
    assert.deepEqual(f.audits(),['ONLINE_CHECKOUT_RESERVED','ONLINE_CHECKOUT_REFERENCE_BOUND']);
    assert.match(f.calls[0].sql,/pg_advisory_xact_lock/);assert.match(f.calls[1].sql,/JOIN "PatientAccount"/);assert.match(f.calls[1].sql,/FOR UPDATE OF i/);
    assert.match(f.calls.find(c=>c.sql.includes('UPDATE "Payment"')).sql,/"status"='PENDING' AND "confirmedAt" IS NULL AND "providerReference" IS NULL/);
    assert.ok(!f.calls.some(c=>/UPDATE "Invoice"|INSERT INTO "Notification"|INSERT INTO "PaymentEvent"/.test(c.sql)));assert.ok(!JSON.stringify(f.calls).includes(stripe.url));
    assert.deepEqual(await f.begin(body),{status:'existing',paymentId:result.paymentId,amount:result.amount,paymentStatus:'PENDING'});assert.equal(f.remote.length,1);
    await assert.rejects(f.begin({...body,idempotencyKey:randomUUID()}),status(409));assert.equal(f.remote.length,1);
  }
});
test('foreign invoices, draft/void/settled invoices, stale amount and inconsistent or competing ledger entries never contact the provider',async()=>{
  for(const opts of [{invoice:null},{invoice:{hospitalId:randomUUID()}},{invoice:{patientId:randomUUID()}},{invoice:{status:'DRAFT'}},{invoice:{status:'VOID'}},{invoice:{status:'PAID'}},{invoice:{issuedAt:null}},{invoice:{currency:'USD'}},{invoice:{total:'100.00\n'}},{invoice:{total:'100.01'}},{ledger:{pending:true}},{ledger:{invalid:true}},{ledger:{paid:'0'}},{ledger:{paid:'100.00'}},{ledger:{paid:'24.74'}},{ledger:{paid:'-1.00'}}]) {
    const f=fixture(opts);await assert.rejects(f.begin(),e=>[404,409].includes(e.status));assert.equal(f.remote.length,0);assert.equal(f.payment(),undefined);assert.deepEqual(f.audits(),[]);
  }
});
test('a reused request key cannot change invoice, actor, gateway or amount and does not replay a terminal payment',async()=>{
  const saved={id:randomUUID(),hospitalId:h,invoiceId,recordedById:userId,method:'STRIPE',amount:input.expectedOutstanding,idempotencyKey:`online:v1:${h}:${input.idempotencyKey}`,status:'SUCCEEDED',confirmedAt:new Date(),providerReference:stripe.reference};
  const f=fixture({payment:saved,invoice:{status:'PAID'}});assert.deepEqual(await f.begin(),{status:'existing',paymentId:saved.id,amount:saved.amount,paymentStatus:'SUCCEEDED'});assert.equal(f.remote.length,0);
  for(const patch of [{invoiceId:randomUUID()},{recordedById:randomUUID()},{method:'RAZORPAY'},{amount:'75.24'},{confirmedAt:null}]){
    const g=fixture({payment:{...saved,...patch}});await assert.rejects(g.begin(),status(409));assert.equal(g.remote.length,0);
  }
});
test('uncertain, invalid or thrown provider outcomes retain the committed pending reservation and never replay',async()=>{
  for(const opts of [{outcome:{status:'uncertain'}},{outcome:{status:'invalid-intent'}},{remoteError:true},{outcome:{status:'created',checkout:{...stripe,url:'https://evil.example/'}}},{outcome:{status:'created',checkout:razor}}]){
    const f=fixture(opts);const r=await f.begin();assert.deepEqual(r,{status:'pending',paymentId:f.payment().id,amount:input.expectedOutstanding});assert.equal(f.payment().providerReference,null);assert.equal(f.payment().status,'PENDING');assert.deepEqual(f.audits(),['ONLINE_CHECKOUT_RESERVED']);assert.deepEqual(await f.begin(),{status:'existing',paymentId:r.paymentId,amount:r.amount,paymentStatus:'PENDING'});await assert.rejects(f.begin({...input,idempotencyKey:randomUUID()}),status(409));assert.equal(f.remote.length,1);
  }
});
test('reservation audit failure rolls back before network; binding failures keep the first committed pending reservation',async()=>{
  for(const opts of [{failAudit:'ONLINE_CHECKOUT_RESERVED'},{insertCount:0}]){
    const f=fixture(opts);await assert.rejects(f.begin());assert.equal(f.payment(),undefined);assert.equal(f.remote.length,0);assert.deepEqual(f.audits(),[]);
  }
  for(const opts of [{failAudit:'ONLINE_CHECKOUT_REFERENCE_BOUND'},{bindCount:0}]){
    const f=fixture(opts);await assert.rejects(f.begin());assert.equal(f.payment().status,'PENDING');assert.equal(f.payment().providerReference,null);assert.deepEqual(f.audits(),['ONLINE_CHECKOUT_RESERVED']);assert.equal(f.remote.length,1);assert.equal((await f.begin()).status,'existing');assert.equal(f.remote.length,1);
  }
});
test('revoked or changed initiating session cannot receive checkout details; committed provider reference remains recoverable',async()=>{
  for(const opts of [{revoke:true},{changedActor:{...actor('PATIENT'),id:randomUUID()}}]){
    const f=fixture(opts);await assert.rejects(f.begin(),e=>[401,403].includes(e.status));assert.equal(f.payment().providerReference,stripe.reference);assert.equal(f.payment().status,'PENDING');assert.deepEqual(f.audits(),['ONLINE_CHECKOUT_RESERVED','ONLINE_CHECKOUT_REFERENCE_BOUND']);assert.equal(f.remote.length,1);
  }
});


test('an exact terminal webhook racing the original creation acknowledgement does not overwrite settlement or return a stale checkout',async()=>{
  for(const terminal of ['SUCCEEDED','CANCELLED']){
    const f=fixture({race:{status:terminal}}),result=await f.begin();assert.deepEqual(result,{status:'existing',paymentId:f.payment().id,amount:input.expectedOutstanding,paymentStatus:terminal});
    assert.equal(f.payment().providerReference,stripe.reference);assert.deepEqual(f.audits(),['ONLINE_CHECKOUT_RESERVED']);assert.equal(f.remote.length,1);
  }
  const wrong=fixture({race:{status:'PENDING',reference:'cs_test_Different12345'}});await assert.rejects(wrong.begin(),status(409));assert.equal(wrong.payment().providerReference,'cs_test_Different12345');
});

const {resumeInput,resumeTestCheckout}=require('../dist/billing/gateway-checkout.js');
const resumeId=randomUUID(), resumeKey=`online:v1:${h}:${randomUUID()}`, createdAt=new Date('2026-12-13T08:00:00Z');
const resumeBody={paymentId:resumeId,expectedOutstanding:'75.25',confirmed:true};
function resumeFixture(opts={}){
  let p={id:resumeId,hospitalId:h,invoiceId,recordedById:userId,method:'STRIPE',amount:'75.25',idempotencyKey:resumeKey,status:'PENDING',confirmedAt:null,providerReference:null,createdAt,...opts.payment};
  let active=false,accessCount=0,lookups=[],writes=[],commits=0;
  const access=async work=>{
    assert.equal(active,false);active=true;accessCount++;
    const previous=cloneFixture(p),size=writes.length;
    try{
      if(opts.revoke&&accessCount===2)throw Object.assign(new Error('revoked'),{status:401});
      const tx={
        async $queryRaw(parts,...params){const sql=parts.join('?');
          if(sql.includes('pg_advisory_xact_lock'))return [{}];
          if(sql.includes('FROM "Invoice" i JOIN "Patient"')){assert.deepEqual(params,[h,invoiceId,patientId,userId]);return opts.foreignInvoice?[]:[{...invoice,...opts.invoice,...(p.status==='SUCCEEDED'?{status:'PAID'}:{})}];}
          if(sql.includes('"createdAt" FROM "Payment"')){assert.deepEqual(params,[h,invoiceId,resumeId]);return opts.missingPayment?[]:[cloneFixture(p)];}
          if(sql.includes('count(*) FILTER'))return [{paid:'24.75',pending:1,invalid:false,...opts.ledger,...(accessCount===2?opts.finalLedger:{})}];
          assert.fail('unexpected query '+sql);
        },
        async $executeRaw(parts,...params){const sql=parts.join('?');writes.push({sql,params});
          if(sql.includes('UPDATE "Payment"')){assert.equal(p.providerReference,null);assert.deepEqual(params.slice(1),[h,resumeId,invoiceId,userId,p.method,p.amount,resumeKey]);p.providerReference=params[0];return 1;}
          if(sql.includes('INSERT INTO "AuditLog"')){assert.ok(params.includes('ONLINE_CHECKOUT_REFERENCE_BOUND'));if(opts.failAudit)throw Error('audit failure');return 1;}
          assert.fail('unexpected write '+sql);
        }
      };
      const result=await work(tx,accessCount===2&&opts.changedActor?opts.changedActor:opts.actor??actor('PATIENT'));commits++;return result;
    }catch(e){p=previous;writes.length=size;throw e;}finally{active=false;}
  };
  const adapter={create:()=>assert.fail('resume must not create'),async resume(intent){assert.equal(active,false);assert.equal(commits,1);lookups.push(intent);if(opts.race)p={...p,...opts.race};if(opts.remoteError)throw Error('private provider detail');return Object.hasOwn(opts,'result')?opts.result:intent.method==='STRIPE'?stripe:razor;}};
  const adapters=opts.offline?{}:{STRIPE:adapter,RAZORPAY:adapter};
  return {access,adapters,lookups,writes,payment:()=>p,resume:(body=resumeBody,id=invoiceId)=>resumeTestCheckout(access,adapters,id,body,context)};
}
test('resume requires exact reviewed amount and internal payment ID; grants and tenant ownership precede provider reads',async()=>{
  assert.deepEqual(resumeInput(resumeBody),resumeBody);
  for(const body of [null,{}, {...resumeBody,confirmed:false},{...resumeBody,paymentId:resumeId+'\n'},{...resumeBody,expectedOutstanding:'075.25'},{...resumeBody,method:'STRIPE'},{...resumeBody,providerReference:stripe.reference},{...resumeBody,hospitalId:h}]){const f=resumeFixture();assert.equal(resumeInput(body),null);await assert.rejects(f.resume(body),status(400));assert.equal(f.lookups.length,0);}
  for(const opts of [{actor:actor('ACCOUNTANT')},{actor:{...actor('PATIENT'),permissions:[]}},{foreignInvoice:true},{missingPayment:true},{payment:{recordedById:randomUUID()}},{payment:{hospitalId:randomUUID()}},{payment:{invoiceId:randomUUID()}},{payment:{method:'CASH'}},{payment:{idempotencyKey:'cash:other'}},{payment:{amount:'75.24'}},{payment:{createdAt:null}},{payment:{confirmedAt:new Date()}},{ledger:{pending:2}},{ledger:{invalid:true}},{ledger:{paid:'24.74'}},{invoice:{status:'PAID'}}]){const f=resumeFixture(opts);await assert.rejects(f.resume(),e=>[403,404,409].includes(e.status));assert.equal(f.lookups.length,0);assert.equal(f.writes.length,0);}
  const f=resumeFixture({offline:true});await assert.rejects(f.resume(),status(503));assert.equal(f.lookups.length,0);
});
test('resume binds only an exact unbound reservation after live reauthorization; existing binding is read-only',async()=>{
  for(const checkout of [stripe,razor])for(const bound of [false,true]){
    const f=resumeFixture({payment:{method:checkout.method,providerReference:bound?checkout.reference:null}});
    const result=await f.resume();assert.deepEqual(result,{status:'resumed',paymentId:resumeId,amount:'75.25',checkout});
    assert.deepEqual(f.lookups,[{method:checkout.method,paymentId:resumeId,amount:'75.25',reference:bound?checkout.reference:null,createdAt:createdAt.getTime()/1000}]);
    assert.equal(f.payment().providerReference,checkout.reference);assert.equal(f.payment().status,'PENDING');assert.equal(f.writes.length,bound?0:2);assert.ok(!JSON.stringify(f.writes).includes(stripe.url));assert.ok(!JSON.stringify(f.writes).includes(razor.publicKey));
  }
});
test('unavailable, malformed or conflicting resume proof never creates, releases or changes a payment',async()=>{
  for(const opts of [{result:null},{remoteError:true},{result:{...stripe,url:'https://evil.example'}},{result:razor},{payment:{providerReference:'cs_test_Different12345'}}]){const f=resumeFixture(opts);assert.deepEqual(await f.resume(),{status:'pending',paymentId:resumeId,amount:'75.25'});assert.equal(f.writes.length,0);assert.equal(f.payment().status,'PENDING');}
  const f=resumeFixture({race:{providerReference:'cs_test_Different12345'}});await assert.rejects(f.resume(),status(409));assert.equal(f.writes.length,0);
  const g=resumeFixture({race:{providerReference:stripe.reference}});assert.equal((await g.resume()).status,'resumed');assert.equal(g.writes.length,0);
});
test('resume denies changed grants, changed ledger and audit rollback and never returns stale details after settlement',async()=>{
  for(const opts of [{revoke:true},{changedActor:{...actor('PATIENT'),patientId:randomUUID()}},{finalLedger:{pending:2}},{failAudit:true}]){const f=resumeFixture(opts);await assert.rejects(f.resume());assert.equal(f.writes.length,0);assert.equal(f.payment().providerReference,null);}
  const terminal={status:'SUCCEEDED',confirmedAt:new Date(),providerReference:stripe.reference};
  for(const opts of [{payment:terminal},{race:terminal}]){const f=resumeFixture(opts);assert.deepEqual(await f.resume(),{status:'existing',paymentId:resumeId,amount:'75.25',paymentStatus:'SUCCEEDED'});assert.equal(f.writes.length,0);assert.equal(f.lookups.length,opts.payment?0:1);}
});


const {receiveTestCheckout}=require('../dist/billing/gateway-checkout-http.js');
const checkoutPath='/invoices/'+invoiceId+'/checkout';
const httpRequest={method:'POST',path:checkoutPath,originalUrl:checkoutPath,headers:{authorization:'Bearer fictional.token.signature'},socket:{remoteAddress:'127.0.0.1'},authContext:context};
function httpRuntime(f){
  const tokens=[];
  return {tokens,db:f.db??{$transaction:()=>assert.fail('resume must use authorized transaction')},gateways:f.adapters,accounts:{authorized(token,work){tokens.push(token);assert.equal(token,'fictional.token.signature');return f.access((tx,profile)=>work(tx,{profile}));}}};
}
test('checkout HTTP dispatch rejects aliases, queries, mixed bodies, invalid credentials and missing context before resource or provider access',async()=>{
  const f=fixture(),runtime=httpRuntime(f);
  for(const req of [{...httpRequest,method:'GET'},{...httpRequest,originalUrl:checkoutPath+'/'},{...httpRequest,originalUrl:checkoutPath+'?'},{...httpRequest,originalUrl:checkoutPath+'?hospitalId='+h},{...httpRequest,originalUrl:checkoutPath.toUpperCase()}])await assert.rejects(receiveTestCheckout(runtime,invoiceId,req,input),status(400));
  for(const body of [null,[],{}, {...input,paymentId:resumeId},{...resumeBody,idempotencyKey:input.idempotencyKey},{...resumeBody,tenant:h},{...input,returnUrl:stripe.url}])await assert.rejects(receiveTestCheckout(runtime,invoiceId,httpRequest,body),status(400));
  for(const authorization of [undefined,'Bearer invalid','Basic fictional',['Bearer fictional.token.signature']])await assert.rejects(receiveTestCheckout(runtime,invoiceId,{...httpRequest,headers:{authorization}},input),status(401));
  await assert.rejects(receiveTestCheckout(runtime,invoiceId,{...httpRequest,authContext:undefined},input),status(503));
  assert.deepEqual(runtime.tokens,[]);assert.equal(f.calls.length,0);assert.equal(f.remote.length,0);
});
test('checkout HTTP initiation and replay bind the original bearer on each authorization and return only the validated checkout result',async()=>{
  for(const method of ['STRIPE','RAZORPAY']){
    const f=fixture(),runtime=httpRuntime(f),body={...input,method};
    const result=await receiveTestCheckout(runtime,invoiceId,httpRequest,body);
    assert.deepEqual(result,{success:true,data:{status:'created',paymentId:f.payment().id,amount:body.expectedOutstanding,checkout:method==='STRIPE'?stripe:razor},message:'OK'});
    assert.equal(runtime.tokens.length,2);assert.equal(f.remote.length,1);
    assert.deepEqual(await receiveTestCheckout(runtime,invoiceId,httpRequest,body),{success:true,data:{status:'existing',paymentId:f.payment().id,amount:body.expectedOutstanding,paymentStatus:'PENDING'},message:'OK'});
    assert.equal(runtime.tokens.length,3);assert.equal(f.remote.length,1);
  }
});
test('checkout HTTP resume selects only the read-only path and preserves pending and terminal outcomes',async()=>{
  for(const opts of [{},{result:null},{payment:{status:'SUCCEEDED',confirmedAt:new Date(),providerReference:stripe.reference}}]){
    const f=resumeFixture(opts),runtime=httpRuntime(f),response=await receiveTestCheckout(runtime,invoiceId,httpRequest,resumeBody);
    const data=opts.payment?{status:'existing',paymentId:resumeId,amount:'75.25',paymentStatus:'SUCCEEDED'}:opts.result===null?{status:'pending',paymentId:resumeId,amount:'75.25'}:{status:'resumed',paymentId:resumeId,amount:'75.25',checkout:stripe};
    assert.deepEqual(response,{success:true,data,message:'OK'});assert.equal(runtime.tokens.length,opts.payment?1:2);assert.equal(f.lookups.length,opts.payment?0:1);
  }
});
test('checkout HTTP session and patient grants are rechecked before returning data; disabled gateways stay offline',async()=>{
  for(const role of ROLES.filter(r=>r!=='PATIENT')){
    const f=fixture({actor:actor(role)});await assert.rejects(receiveTestCheckout(httpRuntime(f),invoiceId,httpRequest,input),status(403));assert.equal(f.remote.length,0);assert.equal(f.calls.length,0);
    const g=resumeFixture({actor:actor(role)});await assert.rejects(receiveTestCheckout(httpRuntime(g),invoiceId,httpRequest,resumeBody),status(403));assert.equal(g.lookups.length,0);
  }
  const offline=fixture({offline:true});await assert.rejects(receiveTestCheckout(httpRuntime(offline),invoiceId,httpRequest,input),status(503));assert.equal(offline.calls.length,0);
  const offlineResume=resumeFixture({offline:true});await assert.rejects(receiveTestCheckout(httpRuntime(offlineResume),invoiceId,httpRequest,resumeBody),status(503));assert.equal(offlineResume.lookups.length,0);
  const revoked=fixture({revoke:true});await assert.rejects(receiveTestCheckout(httpRuntime(revoked),invoiceId,httpRequest,input),status(401));assert.equal(revoked.payment().status,'PENDING');assert.equal(revoked.remote.length,1);
  const missing=fixture();await assert.rejects(receiveTestCheckout({...httpRuntime(missing),accounts:{authorized:async()=>null}},invoiceId,httpRequest,input),status(401));assert.equal(missing.remote.length,0);
});
