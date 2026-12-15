const assert = require('node:assert/strict');
const test = require('./unit-runner.cjs');
const { cloneFixture } = require('./fixture-clone.cjs');
const { createHmac, randomUUID } = require('node:crypto');
const { gatewayAdapters } = require('../dist/billing/gateway-adapters.js');
const { settleTestWebhook } = require('../dist/billing/gateway-settlement.js');

const h=randomUUID(), invoiceId=randomUUID(), paymentId=randomUUID(), userId=randomUUID(), patientId=randomUUID();
const reference='cs_test_FictionalSession12345', order='order_Fictional12345', capture='pi_FictionalCapture12345', razorCapture='pay_FictionalCapture12345';
const now=Date.UTC(2026,11,13,8), timestamp=Math.floor(now/1000), context={ip:'127.0.0.1',requestId:randomUUID()};
const env={AUTH_ALLOWED_ORIGIN:'https://medcore.example.test',PAYMENT_STRIPE_MODE:'test',PAYMENT_RAZORPAY_MODE:'test',PAYMENT_TEST_ACTIVATION:'approved-demo',STRIPE_TEST_SECRET_KEY:'sk_test_FictionalSecret0123456789',STRIPE_TEST_WEBHOOK_SECRET:'whsec_FictionalWebhook0123456789',RAZORPAY_TEST_KEY_ID:'rzp_test_Fictional12345',RAZORPAY_TEST_KEY_SECRET:'FictionalRazorSecret0123',RAZORPAY_TEST_WEBHOOK_SECRET:'FictionalRazorWebhook4567',RAZORPAY_TEST_ACCOUNT_ID:'acc_Fictional12345'};
const sResource={id:reference,object:'checkout.session',livemode:false,mode:'payment',currency:'inr',amount_total:7525,amount_subtotal:7525,client_reference_id:paymentId,metadata:{medcore_payment_id:paymentId},payment_method_types:['card'],status:'complete',payment_status:'paid',payment_intent:capture};
const orderResource={id:order,entity:'order',receipt:paymentId,currency:'INR',amount:7525,amount_paid:7525,amount_due:0,status:'paid'};
const rResource={id:razorCapture,entity:'payment',order_id:order,amount:7525,currency:'INR',method:'upi',status:'captured',captured:true,amount_refunded:0};
const sEvent={object:'event',id:'evt_FictionalPaid12345',livemode:false,created:timestamp,type:'checkout.session.completed',data:{object:sResource}};
const expired={...sResource,status:'expired',payment_status:'unpaid',payment_intent:null};
const eEvent={...sEvent,id:'evt_FictionalExpired12345',type:'checkout.session.expired',data:{object:expired}};
const rEvent={entity:'event',account_id:env.RAZORPAY_TEST_ACCOUNT_ID,event:'payment.captured',created_at:timestamp,payload:{payment:{entity:rResource}}};
const fEvent={...rEvent,event:'payment.failed',payload:{payment:{entity:{...rResource,id:'pay_FictionalFailed12345',status:'failed',captured:false}}}};
const body=x=>Buffer.from(JSON.stringify(x));
function sign(method,raw){const mac=createHmac('sha256',method==='STRIPE'?env.STRIPE_TEST_WEBHOOK_SECRET:env.RAZORPAY_TEST_WEBHOOK_SECRET);if(method==='STRIPE')mac.update(`${timestamp}.`);const hex=mac.update(raw).digest('hex');return method==='STRIPE'?`t=${timestamp},v1=${hex}`:hex;}
const status=n=>e=>e.status===n;
function fixture(opts={}) {
  const method=opts.method??'STRIPE';
  let state={payment:{id:paymentId,hospitalId:h,invoiceId,method,status:'PENDING',amount:'75.25',idempotencyKey:`online:v1:${h}:${randomUUID()}`,providerReference:method==='STRIPE'?reference:order,recordedById:userId,confirmedAt:null,...opts.payment},invoice:{id:invoiceId,hospitalId:h,total:'100.00',status:'PARTIALLY_PAID',currency:'INR',issuedAt:new Date(now-10000),...opts.invoice},events:cloneFixture(opts.events??{}),audits:[],notifications:[],deliveries:[]};
  const calls=[],remote=[];let inTx=false,resource=opts.resource??(method==='STRIPE'?sResource:rResource);
  const adapters=gatewayAdapters('production',env,async(url,init)=>{assert.equal(inTx,false);assert.equal(init.method,'GET');assert.equal(init.redirect,'error');remote.push(url);if(opts.networkFailure)throw Error('private diagnostic');const payload=url===`https://api.razorpay.com/v1/orders/${order}`?opts.orderResource??orderResource:resource;return new Response(JSON.stringify(payload),{headers:{'content-type':'application/json'}});});
  const db={$transaction:async work=>{
    assert.equal(inTx,false);inTx=true;const saved=cloneFixture(state);
    const tx={$queryRaw:async(parts,...args)=>{
      const sql=parts.join('?');calls.push({sql,args});
      if(sql.includes('FROM "Payment" WHERE ("providerReference"')){
        assert.equal(args[0],method==='STRIPE'?reference:order);assert.equal(args[1],method);
        const located=!opts.missing&&(state.payment.providerReference===args[0]||state.payment.id===args[2]);
        return located?[{id:state.payment.id,hospitalId:state.payment.hospitalId,invoiceId:state.payment.invoiceId,...opts.locator},...(opts.collision?[{id:randomUUID(),hospitalId:randomUUID(),invoiceId:randomUUID()}]:[])]:[];
      }
      if(sql.includes('FROM "Hospital"')&&sql.includes('FOR SHARE'))return [{id:h}];
      if(sql.includes('pg_advisory_xact_lock'))return [{locked:1}];
      if(sql.includes('FROM "Invoice"')&&sql.includes('FOR UPDATE'))return [state.invoice];
      if(sql.includes('FROM "Payment"')&&sql.includes('FOR UPDATE'))return [state.payment];
      if(sql.includes('FROM "PaymentEvent"')){assert.equal(args[0],method);const item=state.events[args[1]];return item?[item]:[];}
      if(sql.includes('AS "pendingCount"'))return [{paid:'24.75',pendingCount:1,invalid:false,...opts.ledger}];
      if(sql.includes('JOIN "Invoice" i')&&sql.includes('FROM "Payment" p')){assert.equal(state.payment.status,'SUCCEEDED');assert.equal(state.invoice.status,'PAID');return [{id:paymentId,hospitalId:h,patientId,doctorId:null}];}
      if(sql.includes('WITH patient AS'))return [{id:userId,hospitalId:h,role:'PATIENT'}];
      assert.fail('unexpected query '+sql);
    },$executeRaw:async(parts,...args)=>{
      const sql=parts.join('?');calls.push({sql,args});
      if(sql.includes('INSERT INTO "PaymentEvent"')){const [,hospitalId,id,provider,key]=args;assert.deepEqual([hospitalId,id,provider],[h,paymentId,method]);if(state.events[key]||opts.eventConflict)return 0;state.events[key]={hospitalId,paymentId:id,processedAt:new Date(now)};return 1;}
      if(sql.includes('UPDATE "Payment" SET "providerReference"')){assert.deepEqual(args,[method==='STRIPE'?reference:order,h,paymentId,invoiceId,method,state.payment.amount]);assert.equal(state.payment.status,'PENDING');assert.equal(state.payment.providerReference,null);if(opts.recoveryWrite===0)return 0;state.payment.providerReference=args[0];return 1;}
      if(sql.includes('UPDATE "Payment"')){const [terminal,confirmation,tenant,id,invoice,provider,ref,amount]=args;assert.deepEqual([confirmation,tenant,id,invoice,provider,ref,amount],[terminal,h,paymentId,invoiceId,method,state.payment.providerReference,state.payment.amount]);assert.equal(state.payment.status,'PENDING');state.payment.status=terminal;state.payment.confirmedAt=terminal==='SUCCEEDED'?new Date(now):null;return opts.paymentWrite??1;}
      if(sql.includes('UPDATE "Invoice"')){assert.deepEqual(args,[h,invoiceId,state.invoice.status,state.invoice.total]);state.invoice.status='PAID';return opts.invoiceWrite??1;}
      if(sql.includes('INSERT INTO "AuditLog"')){assert.equal(args[1],h);assert.equal(args[3],paymentId);if(opts.auditFailure||opts.failAudit===args[2])throw Error('audit failure');state.audits.push(args[2]);return 1;}
      if(sql.includes('INSERT INTO "Notification"')){assert.equal(args[2],userId);assert.equal(args[3],'PAYMENT_RECEIVED');assert.equal(args[7],paymentId);state.notifications.push(args);return 1;}
      if(sql.includes('INSERT INTO "NotificationDelivery"')){if(opts.notificationFailure)throw Error('delivery failure');state.deliveries.push(args[3]);return 1;}
      assert.fail('unexpected write '+sql);
    }};
    try{return await work(tx);}catch(e){state=saved;throw e;}finally{inTx=false;}
  }};
  return {calls,remote,state:()=>cloneFixture(state),setResource:v=>{resource=v;},run:(event=method==='STRIPE'?sEvent:rEvent,signature,providers=adapters)=>{const raw=Buffer.isBuffer(event)?event:body(event);return settleTestWebhook(db,providers,method,raw,signature??sign(method,raw),context,now);}};
}
test('webhook verifies original signed bytes before provider or database access; offline and unrelated events never write',async()=>{
  const f=fixture();const raw=body(sEvent);await assert.rejects(f.run(Buffer.concat([raw,Buffer.from(' ')]),sign('STRIPE',raw)),status(400));
  await assert.rejects(f.run(sEvent,'invalid'),status(400));await assert.rejects(f.run(sEvent,undefined,{}),status(503));
  await assert.rejects(f.run({...sEvent,livemode:true}),status(400));
  assert.deepEqual(await f.run({...sEvent,type:'charge.refunded'}),{status:'ignored'});
  assert.deepEqual(await f.run({...sEvent,data:{object:{...sResource,payment_status:'unpaid'}}}),{status:'ignored'});
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.remote,[]);
});
test('Stripe confirmation settles the exact reservation and outstanding balance with unique event and capture, audit and receipt channels',async()=>{
  const f=fixture(),before=f.state();assert.deepEqual(await f.run(),{status:'confirmed'});const after=f.state();
  assert.equal(after.payment.status,'SUCCEEDED');assert.ok(after.payment.confirmedAt instanceof Date);assert.equal(after.payment.amount,before.payment.amount);assert.equal(after.payment.providerReference,reference);assert.equal(after.invoice.status,'PAID');
  assert.deepEqual(Object.keys(after.events).sort(),[`capture:v1:${capture}`,sEvent.id].sort());assert.deepEqual(after.audits,['ONLINE_PAYMENT_CONFIRMED']);assert.equal(after.notifications.length,1);assert.deepEqual(after.deliveries,['EMAIL','SMS']);
  assert.ok(f.calls.find(c=>c.sql.includes('FROM "Payment" WHERE ("providerReference"')));assert.match(f.calls[2].sql,/pg_advisory_xact_lock/);assert.match(f.calls[3].sql,/FOR UPDATE/);assert.match(f.calls[4].sql,/FOR UPDATE/);
  assert.deepEqual(await f.run(),{status:'duplicate'});assert.deepEqual(f.state(),after);
  assert.deepEqual(await f.run({...sEvent,id:'evt_FictionalSecond12345'}),{status:'duplicate'});assert.equal(Object.keys(f.state().events).length,3);assert.equal(f.state().notifications.length,1);assert.deepEqual(f.state().audits,after.audits);
});
test('unconfirmed or mismatching provider capture or expired state cannot enter the transaction',async()=>{
  for(const opts of [{networkFailure:true},{resource:{...sResource,payment_status:'unpaid'}},{resource:{...sResource,amount_total:1}},{resource:{...sResource,payment_intent:'pi_OtherCapture12345'}},{resource:{...sResource,livemode:true}}]){const f=fixture(opts);await assert.rejects(f.run(),status(503));assert.deepEqual(f.calls,[]);}
  for(const resource of [sResource,{...expired,id:'cs_test_Other12345'},{...expired,livemode:true},{...expired,amount_total:7526},{...expired,currency:'usd'},{...expired,metadata:{medcore_payment_id:randomUUID()}},{...expired,payment_status:'paid'}]){const f=fixture({resource});await assert.rejects(f.run(eEvent),status(503));assert.deepEqual(f.calls,[]);}
});
test('settlement rejects unknown, conflicting reference, forged, wrong tenant, amount, invoice state and competing pending ledger without writes',async()=>{
  for(const opts of [{missing:true},{locator:{id:randomUUID()}},{payment:{providerReference:'cs_test_Different12345'}},{collision:true},{payment:{method:'RAZORPAY'}},{payment:{hospitalId:randomUUID()}},{payment:{invoiceId:randomUUID()}},{payment:{amount:'75.24'}},{payment:{idempotencyKey:'cash:v1:wrong'}},{payment:{recordedById:null}},{payment:{status:'FAILED'}},{payment:{confirmedAt:new Date(now)}},{invoice:{status:'VOID'}},{invoice:{status:'PAID'}},{invoice:{currency:'USD'}},{invoice:{issuedAt:null}},{ledger:{paid:'24.76'}},{ledger:{pendingCount:2}},{ledger:{invalid:true}}]){const f=fixture(opts),before=f.state();await assert.rejects(f.run(),status(409));assert.deepEqual(f.state(),before);assert.ok(!f.calls.some(c=>c.sql.includes('INSERT INTO')));}
});
test('global event and capture keys cannot be reused for another payment or tenant; different capture cannot settle again',async()=>{
  for(const key of [sEvent.id,`capture:v1:${capture}`]){const f=fixture({events:{[key]:{hospitalId:randomUUID(),paymentId:randomUUID(),processedAt:new Date(now)}}}),before=f.state();await assert.rejects(f.run(),status(409));assert.deepEqual(f.state(),before);}
  const f=fixture();await f.run();const before=f.state(),other={...sResource,payment_intent:'pi_OtherCapture12345'};f.setResource(other);await assert.rejects(f.run({...sEvent,id:'evt_OtherCapture12345',data:{object:other}}),status(409));assert.deepEqual(f.state(),before);
});
test('verified Stripe expiry releases only the exact pending reservation without paying invoice or generating receipt',async()=>{
  const f=fixture({resource:expired});assert.deepEqual(await f.run(eEvent),{status:'cancelled'});const after=f.state();assert.equal(after.payment.status,'CANCELLED');assert.equal(after.payment.confirmedAt,null);assert.equal(after.invoice.status,'PARTIALLY_PAID');assert.deepEqual(after.audits,['ONLINE_CHECKOUT_EXPIRED']);assert.deepEqual(after.notifications,[]);assert.deepEqual(Object.keys(after.events).sort(),[eEvent.id,`expired:v1:${reference}`].sort());assert.deepEqual(await f.run(eEvent),{status:'duplicate'});assert.deepEqual(f.state(),after);f.setResource(sResource);await assert.rejects(f.run(),status(409));assert.deepEqual(f.state(),after);
});
test('Razorpay failed attempt is nonterminal, then capture settles once even if event bytes differ',async()=>{
  const f=fixture({method:'RAZORPAY'});assert.deepEqual(await f.run(fEvent),{status:'failed-attempt'});const after=f.state();assert.equal(after.payment.status,'PENDING');assert.equal(after.invoice.status,'PARTIALLY_PAID');assert.equal(after.notifications.length,0);assert.equal(f.remote.length,0);assert.deepEqual(await f.run(fEvent),{status:'duplicate'});assert.deepEqual(f.state(),after);
  assert.deepEqual(await f.run(),{status:'confirmed'});const paid=f.state();assert.equal(paid.invoice.status,'PAID');assert.equal(paid.payment.status,'SUCCEEDED');assert.equal(paid.notifications.length,1);assert.equal(Object.keys(paid.events).length,3);assert.ok(paid.events[`capture:v1:${razorCapture}`]);
  assert.deepEqual(await f.run({...rEvent,contains:['payment']}),{status:'duplicate'});assert.deepEqual(await f.run(fEvent),{status:'duplicate'});assert.equal(f.state().notifications.length,1);assert.deepEqual(f.state().audits,['ONLINE_PAYMENT_CONFIRMED']);
});
test('event, payment, invoice, audit and receipt writes roll back as one on any failure',async()=>{
  for(const opts of [{eventConflict:true},{paymentWrite:0},{invoiceWrite:0},{auditFailure:true},{notificationFailure:true}]){const f=fixture(opts),before=f.state();await assert.rejects(f.run());assert.deepEqual(f.state(),before);}
});


test('signed and independently verified Stripe capture or expiry recovers an unbound reservation atomically',async()=>{
  for(const [event,resource,expected,terminal] of [[sEvent,sResource,'confirmed','SUCCEEDED'],[eEvent,expired,'cancelled','CANCELLED']]){
    const f=fixture({payment:{providerReference:null},resource});
    assert.deepEqual(await f.run(event),{status:expected});const after=f.state();
    assert.equal(after.payment.providerReference,reference);assert.equal(after.payment.status,terminal);
    assert.deepEqual(after.audits,['ONLINE_CHECKOUT_REFERENCE_RECOVERED',expected==='confirmed'?'ONLINE_PAYMENT_CONFIRMED':'ONLINE_CHECKOUT_EXPIRED']);
    assert.equal(after.notifications.length,expected==='confirmed'?1:0);
    assert.deepEqual(await f.run(event),{status:'duplicate'});assert.deepEqual(f.state(),after);
  }
});
test('Razorpay recovers a missing reference only from captured payment plus exact authenticated paid order receipt',async()=>{
  const f=fixture({method:'RAZORPAY',payment:{providerReference:null}}),before=f.state();
  await assert.rejects(f.run(fEvent),status(409));assert.deepEqual(f.state(),before);assert.deepEqual(f.remote,[]);
  assert.deepEqual(await f.run(),{status:'confirmed'});const paid=f.state();
  assert.deepEqual(f.remote,[`https://api.razorpay.com/v1/payments/${razorCapture}`,`https://api.razorpay.com/v1/orders/${order}`]);
  assert.equal(paid.payment.providerReference,order);assert.equal(paid.invoice.status,'PAID');assert.equal(paid.notifications.length,1);assert.deepEqual(paid.audits,['ONLINE_CHECKOUT_REFERENCE_RECOVERED','ONLINE_PAYMENT_CONFIRMED']);
  assert.deepEqual(await f.run(),{status:'duplicate'});assert.deepEqual(f.state(),paid);
});
test('Razorpay rejects unavailable or inconsistent order proof before SQL and unrelated receipt IDs before writes',async()=>{
  for(const patch of [{id:'order_Other12345'},{entity:'payment'},{currency:'USD'},{amount:7526},{amount_paid:0},{amount_due:1},{status:'attempted'},{receipt:paymentId+'\n'},{receipt:null}]){
    const f=fixture({method:'RAZORPAY',payment:{providerReference:null},orderResource:{...orderResource,...patch}});await assert.rejects(f.run(),status(503));assert.deepEqual(f.calls,[]);
  }
  const wrong=fixture({method:'RAZORPAY',orderResource:{...orderResource,receipt:randomUUID()}}),before=wrong.state();await assert.rejects(wrong.run(),status(409));assert.deepEqual(wrong.state(),before);
});
test('failed reference recovery, ledger conflict, audit or receipt publication roll back the original unbound row',async()=>{
  for(const opts of [{recoveryWrite:0},{collision:true},{ledger:{pendingCount:2}},{ledger:{paid:'24.76'}},{eventConflict:true},{paymentWrite:0},{invoiceWrite:0},{failAudit:'ONLINE_CHECKOUT_REFERENCE_RECOVERED'},{failAudit:'ONLINE_PAYMENT_CONFIRMED'},{notificationFailure:true}]){
    const f=fixture({payment:{providerReference:null},...opts}),before=f.state();await assert.rejects(f.run());assert.deepEqual(f.state(),before);
  }
});
