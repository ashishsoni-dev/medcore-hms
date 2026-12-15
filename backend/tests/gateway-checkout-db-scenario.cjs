const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { authorizedResource } = require('../dist/auth/authorized-resource.js');
const { beginTestCheckout, resumeTestCheckout, checkoutPermission } = require('../dist/billing/gateway-checkout.js');
const { gatewayAdapters } = require('../dist/billing/gateway-adapters.js');

/** Called only in the existing disposable booking database, after the other
 * billing tests. All provider requests are injected fictional responses. */
async function gatewayCheckoutScenario({db,database,runtime,clients,request,mutate,draft,paidInvoice,dummyHash,offlineBase,setAuditFailure,setNotificationFailure,setStage}) {
  const {patient1,patient2,foreignPatient,accountant,reception,platform}=clients;
  const h=patient1.tenant,id=draft.id,path='/invoices/'+id;
  const context={ip:'127.0.0.1',requestId:randomUUID()};
  const input={method:'STRIPE',confirmed:true,expectedOutstanding:draft.total,idempotencyKey:randomUUID()};
  const env={AUTH_ALLOWED_ORIGIN:'https://medcore.example.test',PAYMENT_STRIPE_MODE:'test',PAYMENT_RAZORPAY_MODE:'test',PAYMENT_TEST_ACTIVATION:'approved-demo',STRIPE_TEST_SECRET_KEY:'sk_test_FictionalCheckout0123456789',STRIPE_TEST_WEBHOOK_SECRET:'whsec_FictionalCheckout0123456789',RAZORPAY_TEST_KEY_ID:'rzp_test_FictionalCheckout12345',RAZORPAY_TEST_KEY_SECRET:'FictionalRazorKey012345',RAZORPAY_TEST_WEBHOOK_SECRET:'FictionalRazorWebhook4567',RAZORPAY_TEST_ACCOUNT_ID:'acc_FictionalCheckout12345'};
  const reference='cs_test_'+randomUUID().replace(/-/g,''), url=`https://checkout.stripe.com/c/pay/${reference}#fictional`, redirect=env.AUTH_ALLOWED_ORIGIN+'/portal?tab=billing';
  let remoteCalls=0, start, release;
  const started=new Promise(resolve=>{start=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  let remoteAssertion;
  const readPayments=()=>db.$queryRaw`SELECT "id","hospitalId","invoiceId","method"::text AS method,"status"::text AS status,"amount"::text AS amount,"recordedById","idempotencyKey","providerReference","confirmedAt" FROM "Payment" WHERE "hospitalId"=${h}::uuid AND "invoiceId"=${id}::uuid`;
  const adapters=gatewayAdapters('production',env,async(endpoint,options)=>{
    remoteCalls++;
    try {
      assert.equal(endpoint,'https://api.stripe.com/v1/checkout/sessions');
      assert.equal(options.method,'POST');
      const form=new URLSearchParams(options.body), paymentId=form.get('client_reference_id');
      assert.equal(form.get('metadata[medcore_payment_id]'),paymentId);
      const [saved]=await readPayments();
      assert.equal(saved.id,paymentId);assert.equal(saved.amount,draft.total);assert.equal(saved.recordedById,patient1.id);
      assert.equal(saved.status,'PENDING');assert.equal(saved.confirmedAt,null);assert.equal(saved.providerReference,null);
      assert.equal(options.headers['Idempotency-Key'],`medcore-checkout/${paymentId}`);
      const amount=Number(form.get('line_items[0][price_data][unit_amount]'));
      assert.equal(amount,Number(draft.total.replace('.','')));
      start(saved);
      await gate;
      return new Response(JSON.stringify({id:reference,object:'checkout.session',livemode:false,mode:'payment',currency:'inr',amount_total:amount,amount_subtotal:amount,client_reference_id:paymentId,metadata:{medcore_payment_id:paymentId},payment_method_types:['card'],status:'open',payment_status:'unpaid',payment_intent:null,success_url:redirect,cancel_url:redirect,url}),{headers:{'content-type':'application/json'}});
    }catch(error){remoteAssertion=error;start(null);throw error;}
  });
  const begin=(c,body=input,target=id,providers=adapters)=>beginTestCheckout(work=>authorizedResource(runtime.accounts,c.access,checkoutPermission,work),database,providers,target,body,context);
  const status=n=>error=>error.status===n;
  setStage('checkout reservation draft, offline and role denial');
  await assert.rejects(begin(patient1),status(404));
  const issued=(await mutate(accountant,path+'/finalize','POST',{confirmed:true,expectedTotal:draft.total},201)).data;
  assert.equal(issued.status,'ISSUED');assert.equal(issued.outstanding,draft.total);
  await assert.rejects(begin(patient1,input,id,{}),status(503));
  for(const c of [patient2,foreignPatient])await assert.rejects(begin(c),status(404));
  for(const c of [accountant,reception,platform])await assert.rejects(begin(c),status(403));
  await assert.rejects(begin(patient1,input,paidInvoice.id),status(409));
  await assert.rejects(begin(patient1,{...input,expectedOutstanding:'0.50'}),status(409));
  await assert.rejects(begin(patient1,{...input,patientId:patient2.patientId}),status(400));
  assert.deepEqual(await readPayments(),[]);assert.equal(remoteCalls,0);
  setStage('checkout reservation audit rollback before provider request');
  setAuditFailure(true);
  try{await assert.rejects(begin(patient1),/Simulated invoice audit failure/);}finally{setAuditFailure(false);}
  assert.deepEqual(await readPayments(),[]);assert.equal(remoteCalls,0);
  setStage('committed checkout reservation excludes concurrent online and cash requests');
  let timer, first;
  try {
    first=begin(patient1);
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Checkout reservation was not committed before provider request')),15000);});
    const saved=await Promise.race([started,first.then(()=>{throw new Error('Checkout completed before provider gate');}),deadline]);
    if(remoteAssertion)throw remoteAssertion;
    assert.ok(saved);
    const replay=await begin(patient1);
    assert.deepEqual(replay,{status:'existing',paymentId:saved.id,amount:draft.total,paymentStatus:'PENDING'});
    await assert.rejects(begin(patient1,{...input,method:'RAZORPAY',idempotencyKey:randomUUID()}),status(409));
    await assert.rejects(begin(patient1,{...input,method:'RAZORPAY'}),status(409));
    await mutate(accountant,path+'/cash-payments','POST',{amount:draft.total,idempotencyKey:randomUUID()},409);
    assert.equal(remoteCalls,1);
    assert.deepEqual(await readPayments(),[saved]);
    release();
    const created=await first;
    assert.deepEqual(created,{status:'created',paymentId:saved.id,amount:draft.total,checkout:{method:'STRIPE',reference,url}});
    setStage('checkout reference binding and unchanged confirmed ledger');
    assert.deepEqual(await readPayments(),[{...saved,providerReference:reference}]);
    assert.deepEqual((await request(patient1,path)).data,issued);
    const page=await request(patient1,path+'/payments');assert.equal(page.meta.total,1);assert.equal(page.data[0].status,'PENDING');assert.equal(page.data[0].confirmedAt,null);assert.ok(!('providerReference' in page.data[0]));
    const [counts]=await db.$queryRaw`SELECT (SELECT count(*)::int FROM "AuditLog" WHERE "hospitalId"=${h}::uuid AND "entityId"=${saved.id} AND "action"='ONLINE_CHECKOUT_RESERVED') AS reservations,(SELECT count(*)::int FROM "AuditLog" WHERE "hospitalId"=${h}::uuid AND "entityId"=${saved.id} AND "action"='ONLINE_CHECKOUT_REFERENCE_BOUND') AS bindings,(SELECT count(*)::int FROM "PaymentEvent" WHERE "hospitalId"=${h}::uuid AND "paymentId"=${saved.id}::uuid) AS events,(SELECT count(*)::int FROM "Notification" WHERE "hospitalId"=${h}::uuid AND "type"='PAYMENT_RECEIVED' AND "linkedEntityId"=${saved.id}::uuid) AS notifications`;
    assert.deepEqual(counts,{reservations:1,bindings:1,events:0,notifications:0});
    assert.deepEqual(await begin(patient1),replay);assert.equal(remoteCalls,1);
    setStage('checkout resume exact ownership, bounded discovery and live ledger');
    const resumeBody={paymentId:saved.id,expectedOutstanding:draft.total,confirmed:true};
    const providerSession={id:reference,object:'checkout.session',livemode:false,mode:'payment',currency:'inr',amount_total:Number(draft.total.replace('.','')),amount_subtotal:Number(draft.total.replace('.','')),client_reference_id:saved.id,metadata:{medcore_payment_id:saved.id},payment_method_types:['card'],status:'open',payment_status:'unpaid',success_url:redirect,cancel_url:redirect,url};
    let readCount=0, unknown=false;
    const resumeAdapters=gatewayAdapters('production',env,async(endpoint,options)=>{
      readCount++;assert.equal(options.method,'GET');assert.equal(options.body,undefined);
      const u=new URL(endpoint);assert.equal(u.origin,'https://api.stripe.com');
      const data=u.search?{object:'list',url:'/v1/checkout/sessions',has_more:false,data:unknown?[]:[providerSession]}:providerSession;
      if(u.search){assert.equal(u.pathname,'/v1/checkout/sessions');assert.equal(u.searchParams.get('limit'),'20');}
      else assert.equal(u.pathname,`/v1/checkout/sessions/${reference}`);
      return new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
    });
    const resume=(c,body=resumeBody,providers=resumeAdapters)=>resumeTestCheckout(work=>authorizedResource(runtime.accounts,c.access,checkoutPermission,work),providers,id,body,context);
    await assert.rejects(resume(patient2),status(404));await assert.rejects(resume(foreignPatient),status(404));await assert.rejects(resume(accountant),status(403));
    await assert.rejects(resume(patient1,{...resumeBody,providerReference:reference}),status(400));await assert.rejects(resume(patient1,resumeBody,{}),status(503));assert.equal(readCount,0);
    const resumed={status:'resumed',paymentId:saved.id,amount:draft.total,checkout:{method:'STRIPE',reference,url}};
    assert.deepEqual(await resume(patient1),resumed);assert.equal(readCount,1);
    // The disposable fixture simulates a lost binding acknowledgement. No real ledger is edited.
    await db.$executeRaw`UPDATE "Payment" SET "providerReference"=NULL WHERE "hospitalId"=${h}::uuid AND "id"=${saved.id}::uuid`;
    unknown=true;assert.deepEqual(await resume(patient1),{status:'pending',paymentId:saved.id,amount:draft.total});unknown=false;
    assert.deepEqual(await readPayments(),[saved]);
    await mutate(accountant,path+'/cash-payments','POST',{amount:draft.total,idempotencyKey:randomUUID()},409);
    setAuditFailure(true);try{await assert.rejects(resume(patient1),/Simulated invoice audit failure/);}finally{setAuditFailure(false);}
    assert.deepEqual(await readPayments(),[saved]);
    const pair=await Promise.all([resume(patient1),resume(patient1)]);assert.deepEqual(pair,[resumed,resumed]);
    assert.deepEqual(await readPayments(),[{...saved,providerReference:reference}]);
    assert.deepEqual((await request(patient1,path)).data,issued);assert.equal(remoteCalls,1);
    const [resumeCounts]=await db.$queryRaw`SELECT count(*)::int AS bindings FROM "AuditLog" WHERE "hospitalId"=${h}::uuid AND "entityId"=${saved.id} AND "action"='ONLINE_CHECKOUT_REFERENCE_BOUND'`;
    assert.equal(resumeCounts.bindings,2);
    console.log('PASS owned checkout resume, read-only provider lookup, ambiguous discovery, audit rollback and concurrent single reference binding');
    console.log('PASS own-patient checkout reservation, committed provider binding, concurrent cash and gateway exclusion, exact replay, audit rollback and unchanged confirmed ledger');
    await require('./gateway-settlement-db-scenario.cjs').gatewaySettlementScenario({db,database,runtime,clients,request,mutate,issued,saved,reference,env,context,dummyHash,offlineBase,setAuditFailure,setNotificationFailure,setStage});
  }finally{
    clearTimeout(timer);release();if(first)await Promise.allSettled([first]);
  }
}
module.exports={gatewayCheckoutScenario};
