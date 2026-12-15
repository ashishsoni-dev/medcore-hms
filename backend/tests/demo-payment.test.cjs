const assert = require('node:assert/strict');
const test = require('./unit-runner.cjs');
const { cloneFixture } = require('./fixture-clone.cjs');
const { randomUUID } = require('node:crypto');
const { roleGrants } = require('../dist/auth/role-grants.js');
const { createDemoProof,verifyDemoProof,demoPaymentMode,demoReference } = require('../dist/billing/demo-payment-proof.js');
const { demoCheckoutInput,simulateCheckout } = require('../dist/billing/gateway-checkout.js');
const { settleDemoCapture,settleTestWebhook } = require('../dist/billing/gateway-settlement.js');
const { receiveTestCheckout } = require('../dist/billing/gateway-checkout-http.js');
const { billingDocumentHtml } = require('../dist/billing/billing-documents.js');
const h=randomUUID(),patientId=randomUUID(),userId=randomUUID(),id=randomUUID();
const user={id:userId,role:'PATIENT',hospitalId:h,patientId,active:true,emailVerified:true,permissions:roleGrants('PATIENT',false)};
const input={simulation:true,method:'STRIPE',expectedOutstanding:'75.25',idempotencyKey:randomUUID(),confirmed:true};
const context={ip:'127.0.0.1',requestId:randomUUID()},status=n=>e=>e.status===n;
function fixture(options={}) {
  let state={invoice:{id,hospitalId:h,patientId,status:'PARTIALLY_PAID',total:'100.00',currency:'INR',issuedAt:new Date('2026-01-01')},payment:options.payment??null,events:{},audits:[],notifications:[],deliveries:[]};
  const queries=[];
  let queue=Promise.resolve();
  async function transaction(work) {
    const before=cloneFixture(state);
    const tx={async $queryRaw(parts,...args) {
      const sql=parts.join('?');queries.push(sql);
      if(sql.includes('FROM "Invoice" i JOIN "Patient"'))return options.foreign?[]:[state.invoice];
      if(sql.includes('pg_advisory_xact_lock'))return [{}];
      if(sql.includes('FROM "Hospital"'))return [{id:h}];
      if(sql.includes('FROM "Payment" WHERE ("providerReference"'))return state.payment?[{id:state.payment.id,hospitalId:h,invoiceId:id}]:[];
      if(sql.includes('FROM "Payment" WHERE')&&sql.includes('"idempotencyKey"=?'))return state.payment?.idempotencyKey===args[1]?[state.payment]:[];
      if(sql.includes('FROM "Invoice" WHERE')&&sql.includes('FOR UPDATE'))return [state.invoice];
      if(sql.includes('FROM "Payment"')&&sql.includes('FOR UPDATE'))return state.payment?[state.payment]:[];
      if(sql.includes('FROM "PaymentEvent"'))return state.events[args[1]]?[state.events[args[1]]]:[];
      if(sql.includes('AS "pendingCount"'))return [{paid:'24.75',pendingCount:1,invalid:false}];
      if(sql.includes('bool_or'))return [{paid:'24.75',pending:state.payment?.status==='PENDING',invalid:false}];
      if(sql.includes('FROM "Payment" p')&&sql.includes('JOIN "Invoice" i'))return [{id:state.payment.id,hospitalId:h,patientId,doctorId:null,simulated:true}];
      if(sql.includes('WITH patient AS'))return [{id:userId,hospitalId:h,role:'PATIENT'}];
      assert.fail('Unexpected query: '+sql);
    },async $executeRaw(parts,...args) {
      const sql=parts.join('?');
      if(sql.includes('INSERT INTO "Payment"')) { const [id,hospitalId,invoiceId,method,amount,idempotencyKey,recordedById]=args; state.payment={id,hospitalId,invoiceId,method,amount,idempotencyKey,recordedById,status:'PENDING',providerReference:null,confirmedAt:null};return 1; }
      if(sql.includes('UPDATE "Payment" SET "providerReference"')){state.payment.providerReference=args[0];return 1;}
      if(sql.includes('INSERT INTO "PaymentEvent"')){const [,hospitalId,paymentId,,key]=args;if(state.events[key])return 0;state.events[key]={hospitalId,paymentId,processedAt:new Date()};return 1;}
      if(sql.includes('UPDATE "Payment"')){state.payment.status=args[0];state.payment.confirmedAt=new Date();return 1;}
      if(sql.includes('UPDATE "Invoice"')){state.invoice.status='PAID';return 1;}
      if(sql.includes('INSERT INTO "AuditLog"')){const action=args.find(v=>['ONLINE_CHECKOUT_RESERVED','ONLINE_CHECKOUT_REFERENCE_RECOVERED','DEMO_PAYMENT_CONFIRMED'].includes(v));assert.ok(action);if(options.failAudit===action)throw Error('audit failure');state.audits.push(action);return 1;}
      if(sql.includes('INSERT INTO "Notification"')){state.notifications.push(args);return 1;}
      if(sql.includes('INSERT INTO "NotificationDelivery"')){if(options.failDelivery)throw Error('delivery failure');state.deliveries.push(args[3]);return 1;}
      assert.fail('Unexpected write: '+sql);
    }};
    try {return await work(tx);} catch(e){state=before;throw e;}
  }
  const access=work=>{const task=queue.then(()=>transaction(tx=>work(tx,options.user??user)));queue=task.catch(()=>{});return task;};
  return {state:()=>cloneFixture(state),queries,access,transaction,run:(body=input)=>simulateCheckout(access,id,body,context)};
}
test('demo mode defaults to local development only, hosted demo explicitly opts in and real providers cannot coexist',()=>{
  assert.equal(demoPaymentMode('development',undefined,false),true);
  assert.equal(demoPaymentMode('production',undefined,false),false);
  assert.equal(demoPaymentMode('test',undefined,false),false);
  assert.equal(demoPaymentMode('production','true',false),true);
  assert.equal(demoPaymentMode('development','false',false),false);
  assert.throws(()=>demoPaymentMode('production','true',true));assert.throws(()=>demoPaymentMode('development','yes',false));
});
test('local signed proof binds exact method, reservation, INR paise and raw bytes',()=>{
  for(const method of ['STRIPE','RAZORPAY']){
    const p=randomUUID(),proof=createDemoProof(method,p,'75.25');
    const notice=verifyDemoProof(method,p,'75.25',proof.raw,proof.signature);
    assert.equal(notice.kind,'paid');assert.equal(notice.reference,demoReference(method,p));assert.equal(notice.amountPaise,7525);
    assert.equal(verifyDemoProof(method,p,'75.25',Buffer.concat([proof.raw,Buffer.from(' ')]),proof.signature),null);
    assert.equal(verifyDemoProof(method,p,'75.25',proof.raw,'0'.repeat(64)),null);
    assert.equal(verifyDemoProof(method,randomUUID(),'75.25',proof.raw,proof.signature),null);
    assert.equal(verifyDemoProof(method,p,'75.26',proof.raw,proof.signature),null);
    assert.equal(verifyDemoProof(method==='STRIPE'?'RAZORPAY':'STRIPE',p,'75.25',proof.raw,proof.signature),null);
  }
});
test('both demo methods atomically settle exact balance, retain two event markers and one labelled notification, and replay safely',async()=>{
  for(const method of ['STRIPE','RAZORPAY']){
    const f=fixture(),body={...input,method};const r=await f.run(body),saved=f.state();
    assert.deepEqual(r,{status:'simulated',paymentId:saved.payment.id,amount:'75.25',simulated:true});
    assert.equal(saved.invoice.status,'PAID');assert.equal(saved.payment.status,'SUCCEEDED');assert.equal(saved.payment.amount,'75.25');
    assert.equal(saved.payment.idempotencyKey,`online:demo:v1:${h}:${body.idempotencyKey}`);assert.equal(saved.payment.providerReference,demoReference(method,r.paymentId));
    assert.equal(Object.keys(saved.events).length,2);assert.deepEqual(saved.audits,['ONLINE_CHECKOUT_RESERVED','ONLINE_CHECKOUT_REFERENCE_RECOVERED','DEMO_PAYMENT_CONFIRMED']);
    assert.equal(saved.notifications.length,1);assert.match(saved.notifications[0].join(' '),/No real funds/);assert.deepEqual(saved.deliveries,['EMAIL','SMS']);
    assert.deepEqual(await f.run(body),r);assert.deepEqual(f.state(),saved);
    await assert.rejects(f.run({...body,idempotencyKey:randomUUID()}),status(409));
    await assert.rejects(f.run({...body,expectedOutstanding:'75.26'}),status(409));
    assert.deepEqual(f.state(),saved);
  }
});
test('invalid, foreign, unauthorized, wrong balance and pending real attempts cannot be simulated',async()=>{
  for(const body of [{...input,simulation:false},{...input,paymentId:randomUUID()},{...input,status:'SUCCEEDED'},{...input,signature:'fake'},{...input,confirmed:false}]){assert.equal(demoCheckoutInput(body),null);const f=fixture();await assert.rejects(f.run(body),status(400));assert.equal(f.queries.length,0);}
  for(const [opts,code] of [[{foreign:true},404],[{user:{...user,permissions:[]}},403],[{payment:{status:'PENDING',idempotencyKey:'online:v1:existing'}},409]]){const f=fixture(opts),before=f.state();await assert.rejects(f.run(),status(code));assert.deepEqual(f.state(),before);}
  const f=fixture();await assert.rejects(f.run({...input,expectedOutstanding:'75.24'}),status(409));assert.equal(f.state().payment,null);
});
test('failed audit, notification delivery or forged proof rolls back; concurrent requests have exactly one winner',async()=>{
  for(const opts of [{failAudit:'DEMO_PAYMENT_CONFIRMED'},{failDelivery:true}]){const f=fixture(opts),before=f.state();await assert.rejects(f.run());assert.deepEqual(f.state(),before);}
  const f=fixture();const results=await Promise.allSettled([f.run(),f.run({...input,idempotencyKey:randomUUID()})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected')[0].reason.status,409);assert.equal(f.state().notifications.length,1);
  await assert.rejects(f.transaction(tx=>settleDemoCapture(tx,'STRIPE',randomUUID(),'75.25',Buffer.from('{}'),'0'.repeat(64),context)),status(400));
});
test('external signed provider proof cannot settle demo reservation namespace',async()=>{
  const p=randomUUID(),proof=createDemoProof('STRIPE',p,'75.25');const notice=verifyDemoProof('STRIPE',p,'75.25',proof.raw,proof.signature);
  const f=fixture({payment:{id:p,hospitalId:h,invoiceId:id,recordedById:userId,method:'STRIPE',amount:'75.25',status:'PENDING',confirmedAt:null,providerReference:notice.reference,idempotencyKey:`online:demo:v1:${h}:${input.idempotencyKey}`}}),before=f.state();
  await assert.rejects(settleTestWebhook({$transaction:f.transaction},{STRIPE:{verify:()=>notice,confirmCapture:async()=>true}},'STRIPE',proof.raw,proof.signature,context),status(409));assert.deepEqual(f.state(),before);
});
test('HTTP simulation is disabled unless explicitly configured, and cannot accept browser settlement fields',async()=>{
  const f=fixture();const req={method:'POST',originalUrl:`/invoices/${id}/checkout`,headers:{authorization:'Bearer fictional.token.value'},authContext:context};
  const runtime={accounts:{authorized:async(_token,work)=>f.access((tx,actor)=>work(tx,{profile:actor}))},db:{},gateways:{},demoPayments:false};
  await assert.rejects(receiveTestCheckout(runtime,id,req,input),status(503));assert.equal(f.queries.length,0);
  await assert.rejects(receiveTestCheckout({...runtime,demoPayments:true},id,req,{...input,amount:'1.00'}),status(400));
  const result=await receiveTestCheckout({...runtime,demoPayments:true},id,req,input);assert.equal(result.data.simulated,true);assert.equal(f.state().invoice.status,'PAID');
});
test('simulated receipt explicitly identifies demo and no funds transferred',()=>{
  const html=billingDocumentHtml({kind:'receipt',hospitalName:'Demo',invoiceNumber:'INV-DEMO',patientName:'Fictional',patientNumber:'P-1',paymentId:randomUUID(),method:'STRIPE',confirmedAt:new Date().toISOString(),amount:'75.25',simulated:true});
  assert.match(html,/simulated demo; no real funds/);
});
