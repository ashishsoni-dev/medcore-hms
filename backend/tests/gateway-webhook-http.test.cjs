const assert = require('node:assert/strict');
const test = require('./unit-runner.cjs');
const { createHmac, randomUUID } = require('node:crypto');
const { webhookGateway, webhookEnvelope, receiveGatewayWebhook } = require('../dist/billing/gateway-webhook-http.js');
const { gatewayAdapters, MAX_GATEWAY_BODY_BYTES } = require('../dist/billing/gateway-adapters.js');
const env = { AUTH_ALLOWED_ORIGIN:'https://medcore.example.test', PAYMENT_STRIPE_MODE:'test', PAYMENT_RAZORPAY_MODE:'test', PAYMENT_TEST_ACTIVATION:'approved-demo', STRIPE_TEST_SECRET_KEY:'sk_test_FictionalSecret0123456789', STRIPE_TEST_WEBHOOK_SECRET:'whsec_FictionalWebhook0123456789', RAZORPAY_TEST_KEY_ID:'rzp_test_Fictional12345', RAZORPAY_TEST_KEY_SECRET:'FictionalRazorSecret0123', RAZORPAY_TEST_WEBHOOK_SECRET:'FictionalRazorWebhook4567', RAZORPAY_TEST_ACCOUNT_ID:'acc_Fictional12345' };
const path = method => '/payments/webhook/'+method.toLowerCase();
const signatureHeader = method => method==='STRIPE'?'stripe-signature':'x-razorpay-signature';
const status = n => e => e.status===n;
const ack = {success:true,data:{accepted:true},message:'OK'};
function request(method, headers={}, url=path(method)) {
  const fields = {'content-type':'application/json','content-length':'100',[signatureHeader(method)]:method==='STRIPE'?'t=1234,v1='+'a'.repeat(64):'a'.repeat(64),...headers};
  return {method:'POST',path:url.split('?')[0],originalUrl:url,headers:fields,rawHeaders:Object.entries(fields).filter(([,v])=>v!==undefined).flatMap(([k,v])=>[k,String(v)]),socket:{remoteAddress:'127.0.0.1'},authContext:{ip:'127.0.0.1',requestId:randomUUID()}};
}
function signed(method,extra={}) {
  const time=Math.floor(Date.now()/1000);
  const body=Buffer.from(JSON.stringify(method==='STRIPE'?{object:'event',id:'evt_Fictional12345',livemode:false,created:time,type:'customer.created',...extra}:{entity:'event',account_id:env.RAZORPAY_TEST_ACCOUNT_ID,created_at:time,event:'order.paid',...extra},null,2)+'\n');
  const mac=createHmac('sha256',method==='STRIPE'?env.STRIPE_TEST_WEBHOOK_SECRET:env.RAZORPAY_TEST_WEBHOOK_SECRET);
  if(method==='STRIPE')mac.update(`${time}.`);
  const hex=mac.update(body).digest('hex');
  const signature=method==='STRIPE'?`t=${time},v1=${hex}`:hex;
  return {body,req:request(method,{'content-length':String(body.length),[signatureHeader(method)]:signature})};
}
const db={$transaction:async()=>assert.fail('unexpected database transaction')};
const adapters=gatewayAdapters('production',env,async()=>assert.fail('unexpected provider request'));

test('webhook CSRF exception classifies only exact approved POST paths, never query, case, encoded, slash or other method aliases',()=>{
  for(const m of ['STRIPE','RAZORPAY']){
    assert.equal(webhookGateway('POST',path(m)),m);
    for(const url of [path(m)+'/',path(m)+'?',path(m)+'?id=1',path(m).toUpperCase(),path(m).replace('/webhook/','//webhook/'),path(m).replace('webhook','%77ebhook'),'https://example.test'+path(m)])assert.equal(webhookGateway('POST',url),null);
    for(const verb of ['GET','HEAD','OPTIONS','PATCH','PUT','DELETE','post',undefined])assert.equal(webhookGateway(verb,path(m)),null);
    assert.equal(webhookEnvelope(request(m,{},path(m)+'?'),m).error.status,400);
    assert.equal(webhookEnvelope({...request(m),path:'/auth/login'},m).error.status,400);
  }
  assert.equal(webhookGateway('POST','/invoices/123/checkout'),null);
});
test('provider envelopes reject browser credentials and missing, duplicate or mixed signatures before raw-body processing',()=>{
  for(const m of ['STRIPE','RAZORPAY']){
    assert.ok(webhookEnvelope(request(m),m).signature);
    for(const key of ['origin','cookie','authorization','x-csrf-token']){
      assert.equal(webhookEnvelope(request(m,{[key]:''}),m).error.status,403);
      const hidden=request(m);hidden.rawHeaders.push(key.toUpperCase(),'value');assert.equal(webhookEnvelope(hidden,m).error.status,403);
    }
    for(const value of [undefined,'',['a','b'],'x'.repeat(m==='STRIPE'?4097:65)]) assert.equal(webhookEnvelope(request(m,{[signatureHeader(m)]:value}),m).error.status,400);
    const duplicate=request(m);duplicate.rawHeaders.push(signatureHeader(m).toUpperCase(),'other');assert.equal(webhookEnvelope(duplicate,m).error.status,400);
    assert.equal(webhookEnvelope(request(m,{[signatureHeader(m==='STRIPE'?'RAZORPAY':'STRIPE')]:'other'}),m).error.status,400);
  }
});
test('webhook media, original header lines and body size are bounded independently of normal JSON parser',()=>{
  for(const m of ['STRIPE','RAZORPAY']){
    assert.ok(webhookEnvelope(request(m,{'content-type':'application/json; charset=utf-8','content-length':String(MAX_GATEWAY_BODY_BYTES)}),m).signature);
    for(const value of ['text/plain','application/json; charset=latin1',undefined])assert.equal(webhookEnvelope(request(m,{'content-type':value}),m).error.status,415);
    for(const key of ['content-encoding','content-transfer-encoding'])assert.equal(webhookEnvelope(request(m,{[key]:'gzip'}),m).error.status,415);
    for(const value of ['0','-1','01','1e4','abc','10, 20'])assert.equal(webhookEnvelope(request(m,{'content-length':value}),m).error.status,400);
    assert.equal(webhookEnvelope(request(m,{'content-length':String(MAX_GATEWAY_BODY_BYTES+1)}),m).error.status,413);
    const dup=request(m);dup.rawHeaders.push('Content-Type','application/json');assert.equal(webhookEnvelope(dup,m).error.status,400);
    assert.ok(webhookEnvelope(request(m,{'content-length':undefined,'transfer-encoding':'chunked'}),m).signature);
    assert.equal(webhookEnvelope(request(m,{'transfer-encoding':'chunked'}),m).error.status,400);
    assert.equal(webhookEnvelope(request(m,{'content-length':undefined}),m).error.status,400);
  }
});
test('raw HTTP dispatch accepts original signed bytes for both providers, including bodies larger than 16kb, with minimal acknowledgement',async()=>{
  for(const m of ['STRIPE','RAZORPAY']){
    const {req,body}=signed(m,{padding:'x'.repeat(20000)});assert.ok(body.length>16*1024);
    assert.deepEqual(await receiveGatewayWebhook(db,adapters,m,req,body),ack);
    await assert.rejects(receiveGatewayWebhook(db,adapters,m,req,Buffer.from(JSON.stringify(JSON.parse(body.toString())))),status(400));
    await assert.rejects(receiveGatewayWebhook(db,adapters,m,req,Buffer.concat([body,Buffer.from(' ')])),status(400));
  }
});
test('offline, parsed, empty, oversized, forged and contextless webhook requests cannot enter settlement',async()=>{
  for(const m of ['STRIPE','RAZORPAY']){
    const {req,body}=signed(m);
    await assert.rejects(receiveGatewayWebhook(db,{},m,req,body),status(503));
    for(const invalid of [body.toString(),JSON.parse(body.toString()),new Uint8Array(body),Buffer.alloc(0),Buffer.alloc(MAX_GATEWAY_BODY_BYTES+1)])await assert.rejects(receiveGatewayWebhook(db,adapters,m,req,invalid),status(400));
    await assert.rejects(receiveGatewayWebhook(db,adapters,m,{...req,authContext:undefined},body),status(503));
    await assert.rejects(receiveGatewayWebhook(db,adapters,m,request(m,{'cookie':'forged'}),body),status(403));
    await assert.rejects(receiveGatewayWebhook(db,adapters,m,request(m),body),status(400));
    await assert.rejects(receiveGatewayWebhook(db,adapters,m,req,Buffer.from('{}')),status(400));
  }
});
