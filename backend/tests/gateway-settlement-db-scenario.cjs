const assert = require('node:assert/strict');
const { randomUUID, createHmac } = require('node:crypto');
const { gatewayAdapters, MAX_GATEWAY_BODY_BYTES } = require('../dist/billing/gateway-adapters.js');
const { AuthRuntime } = require('../dist/auth/auth-runtime.js');
const { createAuthApplication } = require('../dist/auth/http-application.js');
const { request: httpRequest } = require('node:http');
const { processExternalDelivery } = require('../dist/notifications/external-delivery.js');

/** Only disposable booking-test database, with signed fictional provider events
 * and HTTP stubs. No network to either actual gateway. */
async function gatewaySettlementScenario({db,database,runtime,clients,request,mutate,issued,saved,reference,env,context,dummyHash,offlineBase,setAuditFailure,setNotificationFailure,setStage}) {
  const {patient1,patient2,foreignPatient,accountant}=clients;
  const h=saved.hospitalId,id=saved.invoiceId,path='/invoices/'+id,amount=saved.amount,paise=Number(amount.replace('.',''));
  const suffix=()=>randomUUID().replace(/-/g,'');
  const order='order_'+suffix(),capture='pay_'+suffix(),failedCapture='pay_'+suffix(),timestamp=Math.floor(Date.now()/1000);
  const stripeExpired={id:reference,object:'checkout.session',livemode:false,mode:'payment',currency:'inr',amount_total:paise,amount_subtotal:paise,client_reference_id:saved.id,metadata:{medcore_payment_id:saved.id},payment_method_types:['card'],status:'expired',payment_status:'unpaid',payment_intent:null};
  const expiration={object:'event',id:'evt_'+suffix(),livemode:false,created:timestamp,type:'checkout.session.expired',data:{object:stripeExpired}};
  const captured={id:capture,entity:'payment',order_id:order,amount:paise,currency:'INR',method:'upi',status:'captured',captured:true,amount_refunded:0};
  const paidEvent={entity:'event',account_id:env.RAZORPAY_TEST_ACCOUNT_ID,event:'payment.captured',created_at:timestamp,payload:{payment:{entity:captured}}};
  const failedEvent={...paidEvent,event:'payment.failed',payload:{payment:{entity:{...captured,id:failedCapture,status:'failed',captured:false}}}};
  let stripeResource={...stripeExpired,status:'open'},razorResource=captured,razorReceipt=null,creates=0,proofReads=0;
  const response=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
  const adapters=gatewayAdapters('production',env,async(endpoint,options)=>{
    if(endpoint===`https://api.stripe.com/v1/checkout/sessions/${reference}`&&options.method==='GET'){proofReads++;return response(stripeResource);}
    if(endpoint===`https://api.razorpay.com/v1/payments/${capture}`&&options.method==='GET'){proofReads++;return response(razorResource);}
    if(endpoint===`https://api.razorpay.com/v1/orders/${order}`&&options.method==='GET'){proofReads++;return response({id:order,entity:'order',receipt:razorReceipt,currency:'INR',amount:paise,amount_paid:paise,amount_due:0,status:'paid'});}
    if(endpoint==='https://api.razorpay.com/v1/orders'&&options.method==='POST'){
      creates++;
      const body=JSON.parse(options.body);razorReceipt=body.receipt;assert.equal(body.amount,paise);assert.equal(body.currency,'INR');assert.equal(body.partial_payment,false);
      return response({id:order,entity:'order',receipt:body.receipt,currency:'INR',amount:paise,amount_due:paise,amount_paid:0,attempts:0,status:'created'});
    }
    assert.fail('unexpected mocked provider request');
  });
  // Use a second loopback Nest app with test-only injection of the same stubbed
  // adapters and disposable database. Normal application startup is offline.
  const webhookRuntime=new AuthRuntime(runtime.config,database,runtime.redis,dummyHash,async()=>{},null,undefined,runtime.clinicalKey,adapters);
  const webhookApp=await createAuthApplication(webhookRuntime);
  try {
  await webhookApp.listen(0,'127.0.0.1');
  const base=await webhookApp.getUrl(), ack={success:true,data:{accepted:true},message:'OK'};
  const endpoint=method=>'/payments/webhook/'+method.toLowerCase();
  function signed(method,event) {
    // Noncanonical whitespace and a large but bounded body prove that the real
    // route verifies the original bytes, not JSON.stringify(req.body).
    const raw=Buffer.isBuffer(event)?event:Buffer.from(JSON.stringify(event,null,2)+'\n');
    const t=Math.floor(Date.now()/1000),mac=createHmac('sha256',method==='STRIPE'?env.STRIPE_TEST_WEBHOOK_SECRET:env.RAZORPAY_TEST_WEBHOOK_SECRET);
    if(method==='STRIPE')mac.update(`${t}.`);
    const sig=mac.update(raw).digest('hex');
    return {raw,headers:{'content-type':'application/json',[method==='STRIPE'?'stripe-signature':'x-razorpay-signature']:method==='STRIPE'?`t=${t},v1=${sig}`:sig}};
  }
  async function deliver(method,event,{expected=200,headers={},url=endpoint(method),host=base,rawOverride}={}){
    const {raw,headers:signature}=signed(method,event);
    const result=await fetch(host+url,{method:'POST',headers:{...signature,...headers},body:rawOverride??raw,redirect:'error',signal:AbortSignal.timeout(35000)});
    const payload=await result.json();
    assert.equal(result.status,expected);
    assert.equal(result.headers.get('cache-control'),'no-store');
    assert.match(result.headers.get('x-request-id'),/^[0-9a-f-]{36}$/);
    if(expected===200)assert.deepEqual(payload,ack);
    else {assert.equal(payload.success,false);assert.equal(typeof payload.error.code,'string');assert.equal(typeof payload.error.message,'string');assert.deepEqual(Object.keys(payload).sort(),['error','success']);assert.ok(!JSON.stringify(payload).includes('Simulated'));}
    return payload;
  }
  async function chunked(method,bytes,headers,expected){
    await new Promise((resolve,reject)=>{
      const req=httpRequest(base+endpoint(method),{method:'POST',headers:{...headers,'transfer-encoding':'chunked'}},res=>{
        const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);res.on('end',()=>{try{assert.equal(res.statusCode,expected);const payload=JSON.parse(Buffer.concat(chunks).toString());if(expected===200)assert.deepEqual(payload,ack);else assert.equal(payload.success,false);resolve();}catch(e){reject(e);}});
      });
      req.on('error',reject);req.setTimeout(10000,()=>req.destroy(new Error('Webhook test timeout')));
      req.write(bytes.subarray(0,Math.min(16000,bytes.length)));req.end(bytes.subarray(Math.min(16000,bytes.length)));
    });
  }
  const checkoutCsrf=new Map();
  async function checkoutHttp(c,body,{expected=200,host=base,target=path+'/checkout',csrf=true,auth=true,origin=runtime.config.allowedOrigin}={}) {
    // Issue one fresh token per fixture account, reusing it for this bounded scenario.
    if(!checkoutCsrf.has(c))checkoutCsrf.set(c,(await request(c,'/csrf')).data.csrfToken);
    const csrfToken=checkoutCsrf.get(c);
    const headers={'Content-Type':'application/json',Origin:origin,Cookie:[...c.cookies].map(([k,v])=>`${k}=${v}`).join('; ')};
    if(auth)headers.Authorization=`Bearer ${c.access}`;
    if(csrf)headers['X-CSRF-Token']=csrfToken;
    const res=await fetch(host+target,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(35000)});
    const payload=await res.json();
    assert.equal(res.status,expected,`Checkout HTTP expected ${expected}, got ${res.status}`);
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.equal(payload.success,res.ok);
    if(res.ok)assert.deepEqual(Object.keys(payload).sort(),['data','message','success']);
    else assert.deepEqual(Object.keys(payload).sort(),['error','success']);
    return payload.data;
  }
  async function read(paymentId){const [row]=await db.$queryRaw`SELECT p."status"::text AS status,p."amount"::text AS amount,p."confirmedAt",p."providerReference",i."status"::text AS "invoiceStatus",(SELECT count(*)::int FROM "PaymentEvent" e WHERE e."hospitalId"=p."hospitalId" AND e."paymentId"=p."id") AS events,(SELECT count(*)::int FROM "AuditLog" a WHERE a."hospitalId"=p."hospitalId" AND a."entityId"=p."id"::text AND a."action" IN ('ONLINE_PAYMENT_CONFIRMED','ONLINE_CHECKOUT_EXPIRED')) AS audits,(SELECT count(*)::int FROM "Notification" n WHERE n."hospitalId"=p."hospitalId" AND n."type"='PAYMENT_RECEIVED' AND n."linkedEntityId"=p."id") AS notifications FROM "Payment" p JOIN "Invoice" i ON i."hospitalId"=p."hospitalId" AND i."id"=p."invoiceId" WHERE p."hospitalId"=${h}::uuid AND p."id"=${paymentId}::uuid`;
    assert.ok(row);return row;}
  setStage('exact raw webhook HTTP boundaries and offline default');
  const before=await read(saved.id);assert.deepEqual(before,{status:'PENDING',amount,confirmedAt:null,providerReference:reference,invoiceStatus:'ISSUED',events:0,audits:0,notifications:0});
  await deliver('STRIPE',expiration,{expected:503,host:offlineBase});
  await deliver('STRIPE',expiration,{expected:400,headers:{'stripe-signature':'invalid'}});
  await deliver('STRIPE',expiration,{expected:400,rawOverride:Buffer.from(JSON.stringify(expiration))});
  for(const key of ['origin','authorization','cookie','x-csrf-token'])await deliver('STRIPE',expiration,{expected:403,headers:{[key]:'fictional'}});
  await deliver('STRIPE',expiration,{expected:400,headers:{'x-razorpay-signature':'a'.repeat(64)}});
  for(const headers of [{'content-type':'text/plain'},{'content-encoding':'gzip'}])await deliver('STRIPE',expiration,{expected:415,headers});
  for(const url of [endpoint('STRIPE')+'/',endpoint('STRIPE')+'?tenant=forged',endpoint('STRIPE').toUpperCase(),path+'/cash-payments','/auth/login'])await deliver('STRIPE',expiration,{expected:403,url});
  await deliver('STRIPE',Buffer.alloc(MAX_GATEWAY_BODY_BYTES+1,32),{expected:413});
  const ignored={...expiration,type:'customer.created',padding:'x'.repeat(20000)};
  await deliver('STRIPE',ignored);
  const large=signed('STRIPE',ignored);await chunked('STRIPE',large.raw,large.headers,200);
  const oversized=signed('STRIPE',Buffer.alloc(MAX_GATEWAY_BODY_BYTES+1,32));await chunked('STRIPE',oversized.raw,oversized.headers,413);
  // Browser JSON keeps its existing limit even when the webhook parser is registered.
  await mutate(accountant,path+'/cash-payments','POST',{amount,padding:'x'.repeat(20000)},413);
  assert.equal(proofReads,0);assert.deepEqual(await read(saved.id),before);
  setStage('authenticated checkout HTTP CSRF, scope, input and resume');
  const startBody={method:'STRIPE',confirmed:true,expectedOutstanding:amount,idempotencyKey:randomUUID()};
  const resumeBody={paymentId:saved.id,expectedOutstanding:amount,confirmed:true};
  await checkoutHttp(patient1,startBody,{expected:503,host:offlineBase});
  await checkoutHttp(patient1,resumeBody,{expected:503,host:offlineBase});
  await checkoutHttp(patient1,startBody,{expected:403,csrf:false});
  await checkoutHttp(patient1,resumeBody,{expected:403,origin:'https://foreign.example.invalid'});
  await checkoutHttp(patient1,startBody,{expected:401,auth:false});
  for(const c of [accountant,clients.reception,clients.platform])await checkoutHttp(c,startBody,{expected:403});
  for(const c of [patient2,foreignPatient]){
    await checkoutHttp(c,startBody,{expected:404});
    await checkoutHttp(c,resumeBody,{expected:404});
  }
  await checkoutHttp(patient1,{...startBody,paymentId:saved.id},{expected:400});
  await checkoutHttp(patient1,{...resumeBody,providerReference:reference},{expected:400});
  await checkoutHttp(patient1,startBody,{expected:400,target:path+'/checkout?hospitalId='+h});
  await checkoutHttp(patient1,startBody,{expected:409}); // another pending reservation blocks CREATE
  assert.equal(creates,0);assert.equal(proofReads,0);
  const returnUrl=env.AUTH_ALLOWED_ORIGIN+'/portal?tab=billing';
  const checkoutUrl=`https://checkout.stripe.com/c/pay/${reference}#fictional`;
  stripeResource={...stripeExpired,status:'open',success_url:returnUrl,cancel_url:returnUrl,url:checkoutUrl};
  assert.deepEqual(await checkoutHttp(patient1,resumeBody),{status:'resumed',paymentId:saved.id,amount,checkout:{method:'STRIPE',reference,url:checkoutUrl}});
  assert.equal(proofReads,1);assert.equal(creates,0);assert.deepEqual(await read(saved.id),before);
  console.log('PASS authenticated checkout HTTP route, no-store, CSRF, bearer, patient-only scope, offline denial, strict input and read-only resume');
  setStage('signed Stripe expiry through HTTP and provider proof');
  await deliver('STRIPE',expiration,{expected:503});
  assert.deepEqual(await read(saved.id),before);
  // Simulate a lost acknowledgement using only the disposable fixture.
  await db.$executeRaw`UPDATE "Payment" SET "providerReference"=NULL WHERE "hospitalId"=${h}::uuid AND "id"=${saved.id}::uuid`;
  const unbound={...before,providerReference:null};assert.deepEqual(await read(saved.id),unbound);
  stripeResource=stripeExpired;
  setAuditFailure(true);try{await deliver('STRIPE',expiration,{expected:503});}finally{setAuditFailure(false);}
  assert.deepEqual(await read(saved.id),unbound);
  await deliver('STRIPE',expiration);
  const cancelled={...before,status:'CANCELLED',events:2,audits:1};assert.deepEqual(await read(saved.id),cancelled);
  await deliver('STRIPE',expiration);assert.deepEqual(await read(saved.id),cancelled);
  assert.deepEqual((await request(patient1,path)).data,issued);
  setStage('Razorpay test order and nonterminal failed attempt');
  const razorBody={method:'RAZORPAY',confirmed:true,expectedOutstanding:amount,idempotencyKey:randomUUID()};
  const checkout=await checkoutHttp(patient1,razorBody);
  assert.equal(checkout.status,'created');assert.equal(checkout.amount,amount);assert.equal(checkout.checkout.reference,order);assert.equal(creates,1);
  const paymentId=checkout.paymentId,pending=await read(paymentId);assert.deepEqual(pending,{...before,providerReference:order});
  assert.deepEqual(await checkoutHttp(patient1,razorBody),{status:'existing',paymentId,amount,paymentStatus:'PENDING'});assert.equal(creates,1);
  await deliver('RAZORPAY',failedEvent);
  const failed={...pending,events:1};assert.deepEqual(await read(paymentId),failed);
  await deliver('RAZORPAY',failedEvent);assert.deepEqual(await read(paymentId),failed);
  await mutate(accountant,path+'/cash-payments','POST',{amount,idempotencyKey:randomUUID()},409);
  setStage('signed capture proof and unbound settlement rollback');
  await db.$executeRaw`UPDATE "Payment" SET "providerReference"=NULL WHERE "hospitalId"=${h}::uuid AND "id"=${paymentId}::uuid`;
  const unboundRazor={...failed,providerReference:null};assert.deepEqual(await read(paymentId),unboundRazor);
  const realReceipt=razorReceipt;razorReceipt=randomUUID();await deliver('RAZORPAY',paidEvent,{expected:409});razorReceipt=realReceipt;
  assert.deepEqual(await read(paymentId),unboundRazor);
  razorResource={...captured,amount:paise+1};await deliver('RAZORPAY',paidEvent,{expected:503});razorResource=captured;
  setAuditFailure(true);try{await deliver('RAZORPAY',paidEvent,{expected:503});}finally{setAuditFailure(false);}
  assert.deepEqual(await read(paymentId),unboundRazor);
  setNotificationFailure(true);try{await deliver('RAZORPAY',paidEvent,{expected:503});}finally{setNotificationFailure(false);}
  assert.deepEqual(await read(paymentId),unboundRazor);assert.deepEqual((await request(patient1,path)).data,issued);
  setStage('concurrent signed capture deduplication and exact receipt');
  await Promise.all([deliver('RAZORPAY',paidEvent),deliver('RAZORPAY',paidEvent)]);
  const recovered=await db.$queryRaw`SELECT "entityId" FROM "AuditLog" WHERE "hospitalId"=${h}::uuid AND "action"='ONLINE_CHECKOUT_REFERENCE_RECOVERED' AND "entityId" IN (${saved.id},${paymentId}) ORDER BY "entityId"`;
  assert.deepEqual(recovered.map(r=>r.entityId).sort(),[saved.id,paymentId].sort());
  const final=await read(paymentId);assert.ok(final.confirmedAt instanceof Date);assert.deepEqual(final,{...failed,status:'SUCCEEDED',confirmedAt:final.confirmedAt,invoiceStatus:'PAID',events:3,audits:1,notifications:1});
  await deliver('RAZORPAY',{...paidEvent,contains:['payment']});
  assert.deepEqual(await read(paymentId),{...final,events:4});await deliver('RAZORPAY',failedEvent);
  const settled=(await request(patient1,path)).data;assert.equal(settled.status,'PAID');assert.equal(settled.outstanding,'0.00');assert.equal(settled.total,amount);
  const history=await request(patient1,path+'/payments');assert.equal(history.meta.total,2);assert.deepEqual(history.data.map(p=>p.status).sort(),['CANCELLED','SUCCEEDED']);
  await request(patient2,path,{expected:404});await request(foreignPatient,path,{expected:404});
  await request(patient1,`/payments/${saved.id}/receipt`,{expected:404,pdfResponse:true});
  await request(patient2,`/payments/${paymentId}/receipt`,{expected:404,pdfResponse:true});
  await request(foreignPatient,`/payments/${paymentId}/receipt`,{expected:404,pdfResponse:true});
  const receipt=await request(patient1,`/payments/${paymentId}/receipt`,{pdfResponse:true});assert.equal(receipt.status,200);
  const delivery=await db.$queryRaw`SELECT n."userId",d."channel"::text AS channel,d."status"::text AS status,d."attempts" FROM "Notification" n JOIN "NotificationDelivery" d ON d."hospitalId"=n."hospitalId" AND d."notificationId"=n."id" WHERE n."hospitalId"=${h}::uuid AND n."type"='PAYMENT_RECEIVED' AND n."linkedEntityId"=${paymentId}::uuid ORDER BY channel`;
  assert.deepEqual(delivery,[{userId:patient1.id,channel:'EMAIL',status:'PENDING',attempts:0},{userId:patient1.id,channel:'SMS',status:'PENDING',attempts:0}]);
  console.log('PASS HTTP Razorpay checkout reservation, exact replay, verified settlement and receipt');
  console.log('PASS exact raw HTTP webhook routes, 256kb limit, offline and CSRF isolation, signed Stripe expiry, Razorpay failure and concurrent verified capture, unbound-reference recovery, atomic rollback and deduplication');
  setStage('credential-free demo payment HTTP, atomic rollback and durable receipt');
  const demoRuntime=new AuthRuntime(runtime.config,database,runtime.redis,dummyHash,async()=>{},null,undefined,runtime.clinicalKey,Object.freeze({}),true);
  const demoApp=await createAuthApplication(demoRuntime);
  try {
    await demoApp.listen(0,'127.0.0.1');
    const host=await demoApp.getUrl();
    for(const method of ['STRIPE','RAZORPAY']) {
      // Fresh historical fixtures only in the disposable booking-test database.
      // Use an earlier unique slot to avoid touching any previous test records.
      const slot=randomUUID(),appointment=randomUUID(),invoice=randomUUID(),line=randomUUID();
      assert.equal(await db.$executeRaw`INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt") SELECT ${slot}::uuid,a."hospitalId",a."doctorId",a."departmentId",(SELECT min(s."startsAt") FROM "AppointmentSlot" s WHERE s."hospitalId"=a."hospitalId")-interval '2 days',(SELECT min(s."startsAt") FROM "AppointmentSlot" s WHERE s."hospitalId"=a."hospitalId")-interval '2 days'+interval '30 minutes',clock_timestamp() FROM "Appointment" a JOIN "Invoice" i ON i."hospitalId"=a."hospitalId" AND i."appointmentId"=a."id" WHERE i."hospitalId"=${h}::uuid AND i."id"=${id}::uuid`,1);
      assert.equal(await db.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status","updatedAt") SELECT ${appointment}::uuid,"hospitalId",${patient1.patientId}::uuid,"doctorId","departmentId","id","startsAt","endsAt",'COMPLETED',clock_timestamp() FROM "AppointmentSlot" WHERE "hospitalId"=${h}::uuid AND "id"=${slot}::uuid`,1);
      assert.equal(await db.$executeRaw`INSERT INTO "Invoice" ("id","hospitalId","patientId","appointmentId","invoiceNumber","status","total","issuedAt","updatedAt") VALUES (${invoice}::uuid,${h}::uuid,${patient1.patientId}::uuid,${appointment}::uuid,${'INV-DEMO-'+invoice},'ISSUED',75.25,clock_timestamp(),clock_timestamp())`,1);
      assert.equal(await db.$executeRaw`INSERT INTO "InvoiceItem" ("id","hospitalId","invoiceId","source","sourceId","description","quantity","unitPrice","amount","updatedAt") VALUES (${line}::uuid,${h}::uuid,${invoice}::uuid,'CONSULTATION',${appointment}::uuid,'Fictional demonstration consultation',1,75.25,75.25,clock_timestamp())`,1);
      const demoPath='/invoices/'+invoice, target=demoPath+'/checkout';
      const body={method,confirmed:true,expectedOutstanding:'75.25',idempotencyKey:randomUUID(),simulation:true};
      await checkoutHttp(patient1,body,{host:offlineBase,target,expected:503});
      await checkoutHttp(patient1,body,{host,target,csrf:false,expected:403});
      await checkoutHttp(accountant,body,{host,target,expected:403});
      await checkoutHttp(patient2,body,{host,target,expected:404});
      await checkoutHttp(foreignPatient,body,{host,target,expected:404});
      await checkoutHttp(patient1,{...body,expectedOutstanding:'75.24'},{host,target,expected:409});
      await checkoutHttp(patient1,{...body,status:'SUCCEEDED'},{host,target,expected:400});
      setAuditFailure(true);try{await checkoutHttp(patient1,body,{host,target,expected:503});}finally{setAuditFailure(false);}
      setNotificationFailure(true);try{await checkoutHttp(patient1,body,{host,target,expected:503});}finally{setNotificationFailure(false);}
      assert.equal((await request(patient1,demoPath+'/payments')).meta.total,0);
      assert.equal((await request(patient1,demoPath)).data.status,'ISSUED');
      const [one,two]=await Promise.all([checkoutHttp(patient1,body,{host,target}),checkoutHttp(patient1,body,{host,target})]);
      assert.deepEqual(one,two);assert.deepEqual(one,{status:'simulated',paymentId:one.paymentId,amount:'75.25',simulated:true});
      await checkoutHttp(patient1,{...body,idempotencyKey:randomUUID()},{host,target,expected:409});
      const ledger=(await request(patient1,demoPath)).data;assert.equal(ledger.status,'PAID');assert.equal(ledger.outstanding,'0.00');
      const history=await request(patient1,demoPath+'/payments');assert.equal(history.meta.total,1);assert.equal(history.data[0].simulated,true);assert.equal(history.data[0].status,'SUCCEEDED');assert.equal(history.data[0].id,one.paymentId);
      const [counts]=await db.$queryRaw`SELECT (SELECT count(*)::int FROM "PaymentEvent" WHERE "hospitalId"=${h}::uuid AND "paymentId"=${one.paymentId}::uuid) AS events,(SELECT count(*)::int FROM "AuditLog" WHERE "hospitalId"=${h}::uuid AND "entityId"=${one.paymentId} AND "action"='DEMO_PAYMENT_CONFIRMED') AS audits,(SELECT count(*)::int FROM "Notification" WHERE "hospitalId"=${h}::uuid AND "linkedEntityId"=${one.paymentId}::uuid AND "type"='PAYMENT_RECEIVED' AND "title"='Simulated payment recorded') AS notifications`;
      assert.deepEqual(counts,{events:2,audits:1,notifications:1});
      await request(patient2,`/payments/${one.paymentId}/receipt`,{expected:404,pdfResponse:true});
      const receipt=await request(patient1,`/payments/${one.paymentId}/receipt`,{pdfResponse:true});assert.equal(receipt.status,200);
      setStage('credential-free receipt notification delivery and inbox isolation');
      const deliveries=await db.$queryRaw`SELECT n."id" AS "notificationId",d."id",d."channel"::text AS channel FROM "Notification" n JOIN "NotificationDelivery" d ON d."notificationId"=n."id" AND d."hospitalId"=n."hospitalId" WHERE n."hospitalId"=${h}::uuid AND n."userId"=${patient1.id}::uuid AND n."linkedEntityId"=${one.paymentId}::uuid AND n."type"='PAYMENT_RECEIVED' ORDER BY d."channel"::text`;
      assert.deepEqual(deliveries.map(d=>d.channel),['EMAIL','SMS']);
      const nid=deliveries[0].notificationId,email=deliveries[0].id,sms=deliveries[1].id;
      await request(patient1,`/notifications/${nid}`,{expected:404});
      // Force an exception after both transitions in a real transaction; neither
      // reservation nor marker may survive. No provider transport is supplied.
      await assert.rejects(processExternalDelivery({$transaction:work=>database.$transaction(async tx=>{await work(tx);throw new Error('fixture rollback');})},'EMAIL',email,undefined,true),/fixture rollback/);
      const [before]=await db.$queryRaw`SELECT "status"::text AS status,"attempts","providerReference" FROM "NotificationDelivery" WHERE "id"=${email}::uuid`;
      assert.deepEqual(before,{status:'PENDING',attempts:0,providerReference:null});
      await Promise.all([processExternalDelivery(database,'EMAIL',email,undefined,true),processExternalDelivery(database,'EMAIL',email,undefined,true)]);
      await processExternalDelivery(database,'SMS',sms,undefined,true);
      const [savedEmail]=await db.$queryRaw`SELECT "status"::text AS status,"attempts","providerReference" FROM "NotificationDelivery" WHERE "id"=${email}::uuid`;
      assert.deepEqual(savedEmail,{status:'SENT',attempts:1,providerReference:'medcore-demo-v1-'+email});
      const d=(await request(patient1,`/notifications/${nid}`)).data;
      assert.equal(d.notification.id,nid);assert.equal(d.notification.title,'Simulated payment recorded');
      assert.deepEqual(d.deliveries.map(x=>[x.channel,x.status,x.attempts,x.simulated]),[['EMAIL','SENT',1,true],['SMS','SENT',1,true]]);
      assert.ok(!JSON.stringify(d).includes('medcore-demo-v1-'));
      const visible=await request(patient1,'/notifications/me?type=PAYMENT_RECEIVED&search=Simulated%20payment%20recorded&limit=100');assert.ok(visible.data.some(n=>n.id===nid));
      await request(patient2,`/notifications/${nid}`,{expected:404});await request(foreignPatient,`/notifications/${nid}`,{expected:404});
      assert.ok((await mutate(patient1,`/notifications/${nid}`,'PATCH',{read:true})).data.readAt);
      assert.equal((await request(patient1,demoPath)).data.outstanding,'0.00');
    }
    console.log('PASS credential-free Stripe and Razorpay simulation, scoped HTTP, atomic rollback, exact replay, labelled history and receipt');
    console.log('PASS simulated email and SMS receipts, atomic rollback, concurrent deduplication, scoped inbox reads and unchanged ledger');
  } finally { await demoApp.close(); }
  } finally { await webhookApp.close(); }
}
module.exports={gatewaySettlementScenario};
