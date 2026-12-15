const assert = require('node:assert/strict');
const test = require('./unit-runner.cjs');
const {createHmac, createHash} = require('node:crypto');
const {gatewayAdapters, gatewayAmount} = require('../dist/billing/gateway-adapters.js');

// All values are invented. Every adapter receives an in-process HTTP stub.
const paymentId = '01811111-2222-4333-8444-555555555555';
const stripeId = 'cs_test_FictionalSession12345', pi = 'pi_FictionalPayment12345';
const orderId = 'order_Fictional12345', payId = 'pay_Fictional12345';
const env = {
  AUTH_ALLOWED_ORIGIN: 'https://medcore.example.test', PAYMENT_STRIPE_MODE: 'test', PAYMENT_RAZORPAY_MODE: 'test', PAYMENT_TEST_ACTIVATION: 'approved-demo',
  STRIPE_TEST_SECRET_KEY: 'sk_test_FictionalSecret0123456789', STRIPE_TEST_WEBHOOK_SECRET: 'whsec_FictionalWebhook0123456789',
  RAZORPAY_TEST_KEY_ID: 'rzp_test_Fictional12345', RAZORPAY_TEST_KEY_SECRET: 'FictionalRazorSecret0123', RAZORPAY_TEST_WEBHOOK_SECRET: 'FictionalRazorWebhook4567', RAZORPAY_TEST_ACCOUNT_ID: 'acc_Fictional12345',
};
const amount = '125.07', amountPaise = 12507, redirect = `${env.AUTH_ALLOWED_ORIGIN}/portal?tab=billing`;
const stripeIntent = {method:'STRIPE',paymentId,amount}, razorIntent = {...stripeIntent,method:'RAZORPAY'};
const stripeSession = {id:stripeId,object:'checkout.session',livemode:false,mode:'payment',currency:'inr',amount_total:amountPaise,amount_subtotal:amountPaise,client_reference_id:paymentId,metadata:{medcore_payment_id:paymentId},payment_method_types:['card'],status:'open',payment_status:'unpaid',payment_intent:null,success_url:redirect,cancel_url:redirect,url:`https://checkout.stripe.com/c/pay/${stripeId}#fictional`};
const stripePaid = {...stripeSession,status:'complete',payment_status:'paid',payment_intent:pi,url:null};
const razorOrder = {id:orderId,entity:'order',amount:amountPaise,amount_due:amountPaise,amount_paid:0,currency:'INR',receipt:paymentId,status:'created',attempts:0};
const razorPaid = {id:payId,entity:'payment',order_id:orderId,amount:amountPaise,currency:'INR',method:'upi',status:'captured',captured:true,amount_refunded:0,contact:'fictional contact',email:'private@example.test'};
const now = Date.UTC(2026,11,13,8,0,0), timestamp = Math.floor(now/1000);
const stripeEvent = {object:'event',id:'evt_Fictional12345',livemode:false,created:timestamp,type:'checkout.session.completed',data:{object:stripePaid}};
const razorEvent = {entity:'event',account_id:env.RAZORPAY_TEST_ACCOUNT_ID,event:'payment.captured',created_at:timestamp,contains:['payment'],payload:{payment:{entity:razorPaid}}};
const bytes = value => Buffer.from(JSON.stringify(value));
const sSign = (body, t=timestamp, key=env.STRIPE_TEST_WEBHOOK_SECRET) => `t=${t},v1=${createHmac('sha256',key).update(`${t}.`).update(body).digest('hex')}`;
const rSign = (body,key=env.RAZORPAY_TEST_WEBHOOK_SECRET) => createHmac('sha256',key).update(body).digest('hex');
const reply = (body,status=200,headers={'content-type':'application/json'}) => new Response(JSON.stringify(body),{status,headers});
const fixture = (handler=()=>assert.fail('unexpected network request'),overrides={}) => {const calls=[]; const adapters=gatewayAdapters('production',{...env,...overrides},async(url,init)=>{calls.push({url,init});return handler(url,init);});return {adapters,calls};};
const sNotice = (adapter,event=stripeEvent) => {const raw=bytes(event);return adapter.verify(raw,sSign(raw),now);};
const rNotice = (adapter,event=razorEvent) => {const raw=bytes(event);return adapter.verify(raw,rSign(raw),now);};

test('test gateways default offline, require explicit deployment activation and reject live or malformed credentials',()=>{
  const never=()=>assert.fail('configuration must not send HTTP');
  for(const mode of ['development','test','production']) assert.deepEqual(gatewayAdapters(mode,{},never),{});
  assert.deepEqual(gatewayAdapters('development',{STRIPE_TEST_SECRET_KEY:env.STRIPE_TEST_SECRET_KEY},never),{});
  for(const mode of ['development','test','unknown']) assert.throws(()=>gatewayAdapters(mode,env,never),{message:'Invalid test payment gateway configuration'});
  for(const change of [{PAYMENT_TEST_ACTIVATION:undefined},{PAYMENT_STRIPE_MODE:'live'},{PAYMENT_RAZORPAY_MODE:'live'},{STRIPE_TEST_SECRET_KEY:'sk_live_Fictional0123456789'},{STRIPE_TEST_SECRET_KEY:env.STRIPE_TEST_SECRET_KEY+'\n'},{STRIPE_TEST_WEBHOOK_SECRET:'invalid'},{RAZORPAY_TEST_KEY_ID:'rzp_live_Fictional12345'},{RAZORPAY_TEST_KEY_SECRET:'secret\r\n'},{RAZORPAY_TEST_WEBHOOK_SECRET:env.RAZORPAY_TEST_KEY_SECRET},{RAZORPAY_TEST_ACCOUNT_ID:'bad'},{AUTH_ALLOWED_ORIGIN:'https://medcore.example.test/extra'},{AUTH_ALLOWED_ORIGIN:'http://127.0.0.1:3000'},{AUTH_ALLOWED_ORIGIN:'https://private@medcore.example.test'}]){
    assert.throws(()=>gatewayAdapters('production',{...env,...change},never),{message:'Invalid test payment gateway configuration'});
  }
  assert.deepEqual(Object.keys(gatewayAdapters('production',{...env,PAYMENT_RAZORPAY_MODE:'offline',RAZORPAY_TEST_KEY_SECRET:undefined},never)),['STRIPE']);
  assert.deepEqual(Object.keys(gatewayAdapters('production',{...env,PAYMENT_STRIPE_MODE:'offline',STRIPE_TEST_SECRET_KEY:undefined},never)),['RAZORPAY']);
});
test('INR conversion is exact and accepts only canonical bounded decimal strings and gateway-specific minimums',()=>{
  assert.equal(gatewayAmount('STRIPE','0.50'),50);assert.equal(gatewayAmount('RAZORPAY','1.00'),100);assert.equal(gatewayAmount('STRIPE',amount),amountPaise);
  assert.equal(gatewayAmount('STRIPE','9999999.99'),999999999);
  for(const raw of [null,125.07,'1','1.0','01.00','1e2','1.00\n',' 1.00','0.49','-1.00','10000000.00','1.001']) assert.equal(gatewayAmount('STRIPE',raw),null);
  assert.equal(gatewayAmount('RAZORPAY','0.99'),null);assert.equal(gatewayAmount('CASH','100.00'),null);
});
test('Stripe creates a card-only test session with exact paise, opaque reservation ID and stable idempotency',async()=>{
  const f=fixture(()=>reply(stripeSession));
  const expected={status:'created',checkout:{method:'STRIPE',reference:stripeId,url:stripeSession.url}};
  assert.deepEqual(await f.adapters.STRIPE.create(stripeIntent),expected);
  assert.deepEqual(await f.adapters.STRIPE.create(stripeIntent),expected);
  const [{url,init}]=f.calls;
  assert.equal(url,'https://api.stripe.com/v1/checkout/sessions');assert.equal(init.method,'POST');assert.equal(init.redirect,'error');assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(init.headers,{Authorization:`Bearer ${env.STRIPE_TEST_SECRET_KEY}`,'Stripe-Version':'2024-06-20','Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':`medcore-checkout/${paymentId}`});
  assert.deepEqual(Object.fromEntries(new URLSearchParams(init.body)),{mode:'payment',success_url:redirect,cancel_url:redirect,client_reference_id:paymentId,'metadata[medcore_payment_id]':paymentId,'payment_method_types[0]':'card','line_items[0][price_data][currency]':'inr','line_items[0][price_data][unit_amount]':String(amountPaise),'line_items[0][price_data][product_data][name]':'MedCore HMS test payment','line_items[0][quantity]':'1'});
  assert.equal(f.calls[1].init.body,init.body);assert.deepEqual(f.calls[1].init.headers,init.headers);
});
test('Razorpay creates a single test order with exact paise, stable unique receipt and no partial payment or private metadata',async()=>{
  const f=fixture(()=>reply(razorOrder,201));
  assert.deepEqual(await f.adapters.RAZORPAY.create(razorIntent),{status:'created',checkout:{method:'RAZORPAY',reference:orderId,publicKey:env.RAZORPAY_TEST_KEY_ID}});
  assert.equal(f.calls.length,1);const [{url,init}]=f.calls;
  assert.equal(url,'https://api.razorpay.com/v1/orders');assert.equal(init.method,'POST');assert.equal(init.redirect,'error');assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(init.headers,{Authorization:`Basic ${Buffer.from(`${env.RAZORPAY_TEST_KEY_ID}:${env.RAZORPAY_TEST_KEY_SECRET}`).toString('base64')}`,'Content-Type':'application/json'});
  assert.deepEqual(JSON.parse(init.body),{amount:amountPaise,currency:'INR',receipt:paymentId,partial_payment:false});
});
test('invalid intents cannot reach either provider, including scope and amount overrides',async()=>{
  const f=fixture();
  for(const [method,input] of [['STRIPE',stripeIntent],['RAZORPAY',razorIntent]]){
    for(const raw of [null,[],{...input,paymentId:'bad'},{...input,paymentId:paymentId+'\n'},{...input,amount:'0.00'},{...input,amount:125.07},{...input,method:'CASH'},{...input,patientId:paymentId},{...input,returnUrl:'https://evil.example'},{...input,currency:'USD'}]) assert.deepEqual(await f.adapters[method].create(raw),{status:'invalid-intent'});
  }
  assert.equal(f.calls.length,0);
});
test('checkout URL rejects every ASCII control character, DEL and whitespace without relaxing the trusted URL check',async()=>{
  for (const char of [...Array.from({length:32},(_,code)=>String.fromCharCode(code)),String.fromCharCode(127),' ','\u00a0','\u2028','\u2029']) {
    const f=fixture(()=>reply({...stripeSession,url:stripeSession.url+char+'suffix'}));
    assert.deepEqual(await f.adapters.STRIPE.create(stripeIntent),{status:'uncertain'});
    assert.equal(f.calls.length,1);
  }
  assert.deepEqual(await fixture(()=>reply(stripeSession)).adapters.STRIPE.create(stripeIntent),{status:'created',checkout:{method:'STRIPE',reference:stripeId,url:stripeSession.url}});
});
test('creation requires exact test acknowledgement and trusted session URL; ambiguous errors never trigger replay',async()=>{
  for(const overrides of [{livemode:true},{id:stripeId.replace('_test_','_live_')},{amount_total:amountPaise+1},{amount_subtotal:amountPaise+1},{currency:'usd'},{mode:'subscription'},{status:'complete'},{payment_status:'paid'},{metadata:{medcore_payment_id:'wrong'}},{payment_method_types:['card','link']},{success_url:'https://evil.example'},{url:`https://checkout.stripe.com.evil.example/c/pay/${stripeId}`},{url:`https://checkout.stripe.com@evil.example/c/pay/${stripeId}`},{url:`https://checkout.stripe.com/c/pay/cs_test_Other12345678`},{url:`http://checkout.stripe.com/c/pay/${stripeId}`},{url:`https://checkout.stripe.com:444/c/pay/${stripeId}`},{url:stripeSession.url+'\n'}]){
    const f=fixture(()=>reply({...stripeSession,...overrides}));assert.deepEqual(await f.adapters.STRIPE.create(stripeIntent),{status:'uncertain'});assert.equal(f.calls.length,1);
  }
  for(const overrides of [{id:'pay_Fictional12345'},{receipt:'other'},{currency:'USD'},{amount:1},{amount_due:0},{amount_paid:amountPaise},{status:'paid'},{attempts:1}]){
    const f=fixture(()=>reply({...razorOrder,...overrides}));assert.deepEqual(await f.adapters.RAZORPAY.create(razorIntent),{status:'uncertain'});assert.equal(f.calls.length,1);
  }
  for(const handler of [()=>{throw Error(`secret ${env.STRIPE_TEST_SECRET_KEY}`);},()=>reply(stripeSession,500),()=>reply(stripeSession,429),()=>reply(stripeSession,409),()=>reply(stripeSession,401),()=>new Response('not JSON',{headers:{'content-type':'application/json'}}),()=>reply(stripeSession,200,{'content-type':'text/html'}),()=>reply({...stripeSession,large:'x'.repeat(262144)})]){
    const f=fixture(handler);assert.deepEqual(await f.adapters.STRIPE.create(stripeIntent),{status:'uncertain'});assert.equal(f.calls.length,1);
  }
});
test('Stripe verifies exact raw bytes with constant-time HMAC, bounded timestamp and multiple rotation signatures',()=>{
  const {adapters,calls}=fixture();const a=adapters.STRIPE, raw=bytes(stripeEvent), sign=sSign(raw);
  const expected={method:'STRIPE',kind:'paid',eventId:stripeEvent.id,reference:stripeId,paymentId,amountPaise,captureReference:pi};
  assert.deepEqual(a.verify(raw,sign,now),expected);assert.deepEqual(a.verify(raw,`${sign},v1=${'0'.repeat(64)}`,now),expected);
  for(const [body,header,clock] of [[Buffer.concat([raw,Buffer.from(' ')]),sign,now],[raw,sSign(raw,timestamp-301),now],[raw,sSign(raw,timestamp+301),now],[raw,sSign(raw,timestamp,'wrong'),now],[raw,`t=${timestamp},${sign}`,now],[raw,sign+',v1=invalid',now],[raw,['not','string'],now],[stripeEvent,sign,now],[Buffer.alloc(262145),sign,now],[raw,sign,NaN]]) assert.equal(a.verify(body,header,clock),null);
  assert.equal(calls.length,0);
});
test('Stripe distinguishes paid, unpaid, expired and unrelated events, rejecting live, mismatched or malformed objects',()=>{
  const a=fixture().adapters.STRIPE;
  assert.deepEqual(sNotice(a,{...stripeEvent,type:'checkout.session.expired',data:{object:{...stripeSession,status:'expired'}}}),{method:'STRIPE',kind:'expired',eventId:stripeEvent.id,reference:stripeId,paymentId,amountPaise});
  assert.deepEqual(sNotice(a,{...stripeEvent,data:{object:{...stripePaid,payment_status:'unpaid'}}}),{kind:'ignored'});
  assert.deepEqual(sNotice(a,{...stripeEvent,type:'charge.refunded'}),{kind:'ignored'});
  assert.equal(sNotice(a,{...stripeEvent,livemode:true}),null);
  for(const changes of [{livemode:true},{id:'cs_live_Fictional12345'},{currency:'usd'},{amount_total:1},{amount_subtotal:amountPaise+1},{client_reference_id:'other'},{payment_intent:'bad'},{payment_status:'no_payment_required'},{status:'open'},{payment_method_types:['card','link']}]) assert.equal(sNotice(a,{...stripeEvent,data:{object:{...stripePaid,...changes}}}),null);
  assert.equal(sNotice(a,{...stripeEvent,type:'checkout.session.expired',data:{object:stripePaid}}),null);
});
test('Razorpay verifies exact raw-body HMAC and account, derives replay identity from signed bytes, and never treats a failed attempt as paid',()=>{
  const f=fixture(),a=f.adapters.RAZORPAY,raw=bytes(razorEvent),sig=rSign(raw);
  const expected={method:'RAZORPAY',kind:'paid',eventId:`razorpay:v1:${createHash('sha256').update(raw).digest('hex')}`,reference:orderId,amountPaise,captureReference:payId,paymentMethod:'upi'};
  assert.deepEqual(a.verify(raw,sig,now),expected);assert.deepEqual(a.verify(raw,sig,now),expected);
  for(const [body,signature] of [[Buffer.concat([raw,Buffer.from(' ')]),sig],[raw,rSign(raw,'other')],[raw,'invalid'],[razorEvent,sig],[Buffer.alloc(262145),sig]]) assert.equal(a.verify(body,signature,now),null);
  assert.equal(rNotice(a,{...razorEvent,account_id:'acc_other12345678'}),null);
  assert.deepEqual(rNotice(a,{...razorEvent,event:'payment.authorized'}),{kind:'ignored'});
  const failed={...razorEvent,event:'payment.failed',payload:{payment:{entity:{...razorPaid,status:'failed',captured:false}}}};
  assert.equal(rNotice(a,failed).kind,'failed-attempt');assert.notEqual(rNotice(a,failed).eventId,expected.eventId);
  for(const changes of [{status:'authorized'},{captured:false},{amount_refunded:1},{currency:'USD'},{order_id:null},{amount:1},{method:'card'}]) assert.equal(rNotice(a,{...razorEvent,payload:{payment:{entity:{...razorPaid,...changes}}}}),null);
  assert.equal(f.calls.length,0);
});
test('capture confirmation retrieves the exact provider resource with test credentials; mismatch or unavailable proof is never confirmation',async()=>{
  const f=fixture(url=>reply(url.includes('stripe.com')?stripePaid:razorPaid));
  const s=sNotice(f.adapters.STRIPE),r=rNotice(f.adapters.RAZORPAY);
  assert.equal(await f.adapters.STRIPE.confirmCapture(s),true);assert.equal(await f.adapters.RAZORPAY.confirmCapture(r),true);
  assert.deepEqual(f.calls.map(c=>[c.url,c.init.method,c.init.redirect]),[[`https://api.stripe.com/v1/checkout/sessions/${stripeId}`,'GET','error'],[`https://api.razorpay.com/v1/payments/${payId}`,'GET','error']]);
  assert.ok(f.calls[0].init.headers.Authorization.startsWith('Bearer sk_test_'));assert.equal(f.calls[1].init.headers.Authorization,`Basic ${Buffer.from(`${env.RAZORPAY_TEST_KEY_ID}:${env.RAZORPAY_TEST_KEY_SECRET}`).toString('base64')}`);
  assert.equal(await f.adapters.STRIPE.confirmCapture({...s,reference:'cs_live_Fictional12345'}),false);assert.equal(await f.adapters.RAZORPAY.confirmCapture({...r,kind:'failed-attempt'}),false);assert.equal(f.calls.length,2);
  for(const response of [{...stripePaid,payment_intent:'pi_Other12345'},{...stripePaid,payment_status:'unpaid'},{...stripePaid,id:'cs_test_Other12345'},{...stripePaid,amount_total:1},{...stripePaid,livemode:true}]) assert.equal(await fixture(()=>reply(response)).adapters.STRIPE.confirmCapture(s),false);
  for(const response of [{...razorPaid,order_id:'order_Other12345'},{...razorPaid,id:'pay_Other12345'},{...razorPaid,amount:1},{...razorPaid,captured:false},{...razorPaid,amount_refunded:1},{...razorPaid,method:'netbanking'}]) assert.equal(await fixture(()=>reply(response)).adapters.RAZORPAY.confirmCapture(r),false);
  assert.equal(await fixture(()=>reply(razorPaid,404)).adapters.RAZORPAY.confirmCapture(r),false);
  assert.equal(await fixture(()=>{throw Error('network failure');}).adapters.STRIPE.confirmCapture(s),false);
});

const sResume={...stripeIntent,reference:stripeId,createdAt:timestamp};
const rResume={...razorIntent,reference:orderId,createdAt:timestamp};
const sCheckout={method:'STRIPE',reference:stripeId,url:stripeSession.url};
const rCheckout={method:'RAZORPAY',reference:orderId,publicKey:env.RAZORPAY_TEST_KEY_ID};
const stripeList=(data,has_more=false)=>({object:'list',url:'/v1/checkout/sessions',has_more,data});
const orders=items=>({entity:'collection',count:items.length,items});

test('resume validates exact server intents and retrieves only matching open bound sessions or orders',async()=>{
  for(const [method,body,provider,checkout,url] of [['STRIPE',sResume,stripeSession,sCheckout,`https://api.stripe.com/v1/checkout/sessions/${stripeId}`],['RAZORPAY',rResume,razorOrder,rCheckout,`https://api.razorpay.com/v1/orders/${orderId}`]]){
    const f=fixture((endpoint,init)=>{assert.equal(endpoint,url);assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.body,undefined);return reply(provider);});
    for(const raw of [null,{}, {...body,method:'CASH'},{...body,paymentId:'not-a-uuid'},{...body,reference:'../../escape'},{...body,reference:body.reference+'\n'},{...body,amount:'125.070'},{...body,createdAt:-1},{...body,createdAt:0.5},{...body,url:'https://evil.example'}])assert.equal(await f.adapters[method].resume(raw),null);
    assert.equal(f.calls.length,0);
    assert.deepEqual(await f.adapters[method].resume(body),checkout);assert.equal(f.calls.length,1);
  }
  for(const data of [stripePaid,{...stripeSession,status:'expired'},{...stripeSession,id:'cs_test_Different12345'},{...stripeSession,livemode:true},{...stripeSession,amount_total:1},{...stripeSession,metadata:{}},{...stripeSession,url:'https://evil.example'},{...stripeSession,cancel_url:'https://evil.example'}])assert.equal(await fixture(()=>reply(data)).adapters.STRIPE.resume(sResume),null);
  for(const data of [{...razorOrder,status:'paid'},{...razorOrder,receipt:'different'},{...razorOrder,id:'order_Different12345'},{...razorOrder,amount_due:1},{...razorOrder,amount_paid:1},{...razorOrder,attempts:1}])assert.equal(await fixture(()=>reply(data)).adapters.RAZORPAY.resume(rResume),null);
});
test('unbound Stripe discovery is bounded, unique, metadata-bound and re-read by exact ID',async()=>{
  const unrelated={...stripeSession,id:'cs_test_Unrelated12345',client_reference_id:'different',metadata:{}};
  const f=fixture((url,init)=>{
    assert.equal(init.method,'GET');const parsed=new URL(url);
    if(parsed.search){assert.equal(parsed.pathname,'/v1/checkout/sessions');assert.deepEqual(Object.fromEntries(parsed.searchParams),{'created[gte]':String(timestamp-300),'created[lte]':String(timestamp+3600),limit:'20'});return reply(stripeList([unrelated,stripeSession]));}
    assert.equal(parsed.pathname,`/v1/checkout/sessions/${stripeId}`);return reply(stripeSession);
  });
  const body={...sResume,reference:null};assert.deepEqual(await f.adapters.STRIPE.resume(body),sCheckout);assert.equal(f.calls.length,2);
  for(const list of [stripeList([]),stripeList([stripeSession],true),stripeList([stripeSession,stripeSession]),stripeList([stripeSession,{...unrelated,metadata:{medcore_payment_id:paymentId}}]),stripeList([{...stripeSession,client_reference_id:'wrong'}]),stripeList([null]),stripeList([stripeSession,...Array(20).fill(unrelated)])]){
    const g=fixture(()=>reply(list));assert.equal(await g.adapters.STRIPE.resume(body),null);assert.equal(g.calls.length,1);
  }
  const closed=fixture(url=>reply(url.includes('?')?stripeList([stripeSession]):stripePaid));assert.equal(await closed.adapters.STRIPE.resume(body),null);assert.equal(closed.calls.length,2);
});
test('unbound Razorpay discovery requires one exact receipt and fresh order proof',async()=>{
  const body={...rResume,reference:null};
  const f=fixture((url,init)=>{assert.equal(init.method,'GET');const u=new URL(url);if(u.search){assert.equal(u.pathname,'/v1/orders');assert.deepEqual(Object.fromEntries(u.searchParams),{receipt:paymentId,count:'2'});return reply(orders([razorOrder]));}assert.equal(u.pathname,`/v1/orders/${orderId}`);return reply(razorOrder);});
  assert.deepEqual(await f.adapters.RAZORPAY.resume(body),rCheckout);assert.equal(f.calls.length,2);
  for(const list of [orders([]),orders([razorOrder,razorOrder]),orders([{...razorOrder,receipt:'other'}]),{...orders([razorOrder]),count:2}]){const g=fixture(()=>reply(list));assert.equal(await g.adapters.RAZORPAY.resume(body),null);assert.equal(g.calls.length,1);}
  assert.equal(await fixture(url=>reply(url.includes('?')?orders([razorOrder]):{...razorOrder,status:'paid'})).adapters.RAZORPAY.resume(body),null);
});
test('attempted Razorpay orders resume only if every bounded attempt failed and a fresh order read is unchanged',async()=>{
  const attempted={...razorOrder,status:'attempted',attempts:1}, failed={...razorPaid,status:'failed',captured:false};
  const f=fixture(url=>reply(url.endsWith('/payments')?orders([failed]):attempted));assert.deepEqual(await f.adapters.RAZORPAY.resume(rResume),rCheckout);assert.equal(f.calls.length,3);assert.ok(f.calls.every(c=>c.init.method==='GET'));
  for(const list of [orders([]),orders([razorPaid]),orders([{...failed,status:'authorized'}]),orders([{...failed,order_id:'order_Different12345'}]),orders([{...failed,amount_refunded:1}]),orders([failed,failed])]){const g=fixture(url=>reply(url.endsWith('/payments')?list:attempted));assert.equal(await g.adapters.RAZORPAY.resume(rResume),null);}
  let reads=0;const raced=fixture(url=>reply(url.endsWith('/payments')?orders([failed]):++reads===1?attempted:{...attempted,attempts:2}));assert.equal(await raced.adapters.RAZORPAY.resume(rResume),null);
  assert.equal(await fixture(()=>reply({...attempted,attempts:11})).adapters.RAZORPAY.resume(rResume),null);
});
