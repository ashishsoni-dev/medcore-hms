const assert=require('node:assert/strict');
const test=require('./unit-runner.cjs');
const {randomUUID}=require('node:crypto');
const {deliveryTransports}=require('../dist/notifications/delivery-providers.js');
const {notificationSubject,notificationText,reminderText,receiptSubject,receiptSms,receiptText,validDeliveryText}=require('../dist/notifications/delivery-templates.js');
// All tests inject an HTTP stub. The configuration values are fictional and
// no test obtains a real provider credential or initiates a network request.
const fromEmail='sender@example.test',toEmail='patient@example.test',fromPhone='+12025550111',toPhone='+12025550123';
const account='AC'+'ab'.repeat(16),token='cd'.repeat(16),messageSid='SM'+'ef'.repeat(16),key='re_fictional_test_key';
const env={NOTIFICATION_EXTERNAL_ACTIVATION:'approved-demo',NOTIFICATION_EMAIL_PROVIDER:'resend',NOTIFICATION_SMS_PROVIDER:'twilio',RESEND_API_KEY:key,RESEND_FROM_EMAIL:fromEmail,RESEND_ALLOWED_RECIPIENTS:toEmail,TWILIO_ACCOUNT_SID:account,TWILIO_AUTH_TOKEN:token,TWILIO_FROM_NUMBER:fromPhone,TWILIO_ALLOWED_RECIPIENTS:toPhone};
const id=randomUUID(),emailId=randomUUID();
const email={id,channel:'EMAIL',to:toEmail,subject:notificationSubject,text:notificationText};
const sms={...email,channel:'SMS',to:toPhone};
const twilioReceipt={sid:messageSid,account_sid:account,to:toPhone,from:fromPhone,direction:'outbound-api',status:'queued',error_code:null};
const reply=(status,body,headers={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json',...headers}});
function fixture(handler,overrides={}){const calls=[];const transports=deliveryTransports('production',{...env,...overrides},async(url,init)=>{calls.push({url,init});return handler(url,init);});return {transports,calls};}

test('external providers are offline by default and require deployment mode, explicit activation, valid credentials and bounded exact demo allowlists',()=>{
  const never=()=>assert.fail('configuration must not perform I/O');
  assert.deepEqual(deliveryTransports('development',{},never),{});
  assert.deepEqual(deliveryTransports('development',{RESEND_API_KEY:key,TWILIO_AUTH_TOKEN:token},never),{});
  assert.deepEqual(deliveryTransports('production',{},never),{});
  assert.throws(()=>deliveryTransports('development',env,never),/Invalid external notification provider configuration/);
  for(const overrides of [{NOTIFICATION_EXTERNAL_ACTIVATION:undefined},{NOTIFICATION_EMAIL_PROVIDER:'unknown'},{NOTIFICATION_SMS_PROVIDER:'resend'},{RESEND_API_KEY:'invalid-secret\r\n'},{RESEND_FROM_EMAIL:'Sender <sender@example.test>'},{RESEND_ALLOWED_RECIPIENTS:''},{RESEND_ALLOWED_RECIPIENTS:toEmail+','+toEmail},{RESEND_ALLOWED_RECIPIENTS:'delivered@resend.dev'},{RESEND_ALLOWED_RECIPIENTS:'*@example.test'},{RESEND_ALLOWED_RECIPIENTS:Array.from({length:21},(_,i)=>`patient${i}@example.test`).join(',')},{TWILIO_ACCOUNT_SID:'ACinvalid-secret'},{TWILIO_AUTH_TOKEN:'invalid-secret'},{TWILIO_FROM_NUMBER:'+15005550006'},{TWILIO_ALLOWED_RECIPIENTS:'+15005550006'},{TWILIO_ALLOWED_RECIPIENTS:'2025550123'}]){
    assert.throws(()=>deliveryTransports('production',{...env,...overrides},never),{message:'Invalid external notification provider configuration'});
  }
  assert.deepEqual(Object.keys(deliveryTransports('production',{...env,NOTIFICATION_SMS_PROVIDER:'offline',TWILIO_AUTH_TOKEN:undefined},never)),['EMAIL']);
  assert.deepEqual(Object.keys(deliveryTransports('production',{...env,NOTIFICATION_EMAIL_PROVIDER:'offline',RESEND_API_KEY:undefined},never)),['SMS']);
});
test('Resend uses the fixed HTTPS endpoint, exact plain-text body, secret header and stable delivery idempotency key',async()=>{
  const {transports,calls}=fixture(()=>reply(200,{id:emailId,private:'ignore'}));
  assert.deepEqual(await transports.EMAIL(email),{status:'accepted',reference:emailId});
  assert.equal(calls.length,1);const [{url,init}]=calls;
  assert.equal(url,'https://api.resend.com/emails');assert.equal(init.method,'POST');assert.equal(init.redirect,'error');assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(init.headers,{Authorization:`Bearer ${key}`,'Content-Type':'application/json','Idempotency-Key':`medcore-notification/${id}`});
  assert.deepEqual(JSON.parse(init.body),{from:fromEmail,to:[toEmail],subject:notificationSubject,text:notificationText});
  assert.deepEqual(await transports.EMAIL(email),{status:'accepted',reference:emailId});
  assert.equal(calls[1].init.headers['Idempotency-Key'],init.headers['Idempotency-Key']);assert.equal(calls[1].init.body,init.body);
  const text=receiptText('INV-test','100.01','CASH','2026-12-13T06:00:00.000Z');
  const receiptId=randomUUID();await transports.EMAIL({...email,id:receiptId,subject:receiptSubject,text});
  assert.equal(calls[2].init.headers['Idempotency-Key'],`medcore-notification/${receiptId}`);assert.equal(JSON.parse(calls[2].init.body).text,text);
});
test('Twilio creates one outbound SMS through its account-scoped HTTPS endpoint and accepts only an exact matching message receipt',async()=>{
  const {transports,calls}=fixture(()=>reply(201,twilioReceipt));
  assert.deepEqual(await transports.SMS({...sms,subject:receiptSubject,text:receiptSms}),{status:'accepted',reference:messageSid});
  const [{url,init}]=calls;assert.equal(calls.length,1);
  assert.equal(url,`https://api.twilio.com/2010-04-01/Accounts/${account}/Messages.json`);
  assert.equal(init.method,'POST');assert.equal(init.redirect,'error');assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(init.headers,{Authorization:`Basic ${Buffer.from(`${account}:${token}`).toString('base64')}`,'Content-Type':'application/x-www-form-urlencoded'});
  assert.deepEqual(Object.fromEntries(new URLSearchParams(init.body)),{From:fromPhone,To:toPhone,Body:receiptSms,ValidityPeriod:'60'});
});
test('wrong channels, malformed IDs, unapproved recipients, arbitrary content and extra envelope fields never reach a provider',async()=>{
  const {transports,calls}=fixture(()=>assert.fail('must not send'));
  for(const envelope of [{...email,to:'other@example.test'},{...email,to:'PATIENT@example.test'},{...email,id:'bad'},{...email,channel:'SMS'},{...email,text:'clinical data'},{...email,subject:'private data'},{...email,patientId:randomUUID()}])assert.deepEqual(await transports.EMAIL(envelope),{status:'rejected'});
  for(const envelope of [{...sms,to:'+12025550124'},{...sms,channel:'EMAIL'},{...sms,text:receiptText('INV-test','1.00','CASH','2026-12-13T06:00:00.000Z'),subject:receiptSubject}])assert.deepEqual(await transports.SMS(envelope),{status:'rejected'});
  assert.equal(calls.length,0);
});
test('Resend retries only documented short rate-limit rejection, never quota exhaustion, ambiguous or malformed acknowledgements',async()=>{
  for(const [status,data,headers,expected] of [[429,{name:'rate_limit_exceeded'},{'retry-after':'5'},'retryable'],[429,{name:'rate_limit_exceeded'},{'retry-after':'90'},'rejected'],[429,{name:'daily_quota_exceeded'},{},'rejected'],[429,{name:'monthly_quota_exceeded'},{},'rejected'],[429,{name:'other'},{},'rejected'],[409,{name:'concurrent_idempotent_requests'},{},'rejected'],[500,{id:emailId},{},'rejected'],[401,{id:emailId},{},'rejected'],[200,{id:'not-a-uuid'},{},'rejected'],[200,[{id:emailId}],{},'rejected']]){
    const f=fixture(()=>reply(status,data,headers));assert.deepEqual(await f.transports.EMAIL(email),{status:expected});assert.equal(f.calls.length,1);
  }
});
test('Twilio retries only documented unprocessed concurrency rejection and rejects mismatched, failed or malformed message receipts',async()=>{
  for(const [status,data,headers,expected] of [[429,{code:20429},{'retry-after':'10'},'retryable'],[429,{code:20429},{'retry-after':'120'},'rejected'],[429,{code:30001},{},'rejected'],[500,twilioReceipt,{},'rejected'],[201,{...twilioReceipt,sid:'MM'+'ab'.repeat(16)}, {},'rejected'],[201,{...twilioReceipt,to:'+12025550124'}, {},'rejected'],[201,{...twilioReceipt,from:toPhone}, {},'rejected'],[201,{...twilioReceipt,account_sid:'AC'+'ef'.repeat(16)}, {},'rejected'],[201,{...twilioReceipt,status:'failed'}, {},'rejected'],[201,{...twilioReceipt,error_code:30001}, {},'rejected'],[201,{...twilioReceipt,direction:'inbound'}, {},'rejected']]){
    const f=fixture(()=>reply(status,data,headers));assert.deepEqual(await f.transports.SMS(sms),{status:expected});assert.equal(f.calls.length,1);
  }
});
test('provider failures and oversized or non-JSON replies are sanitized and do not retry inside the adapter',async()=>{
  for(const handler of [()=>{throw new Error('private provider failure '+key);},()=>new Response('not-json',{status:200,headers:{'content-type':'application/json'}}),()=>new Response(JSON.stringify({id:emailId}),{status:200,headers:{'content-type':'text/html'}}),()=>reply(200,{id:emailId,data:'x'.repeat(17000)})]){
    const f=fixture(handler);assert.deepEqual(await f.transports.EMAIL(email),{status:'rejected'});assert.equal(f.calls.length,1);
  }
});
test('receipt templates include exact confirmed finance fields only, keep SMS generic and reject malformed money, dates, methods and injected content',()=>{
  const date='2026-12-13T06:00:00.000Z',text=receiptText('INV-test','100.01','CASH',date);
  assert.equal(text,`MedCore HMS payment receipt\nInvoice: INV-test\nConfirmed amount: INR 100.01\nMethod: CASH\nConfirmed at (UTC): ${date}\nSign in to view or download the full receipt.`);
  assert.ok(validDeliveryText('EMAIL',receiptSubject,text));assert.ok(validDeliveryText('SMS',receiptSubject,receiptSms));assert.ok(validDeliveryText('SMS',notificationSubject,reminderText));
  for(const args of [['INV\nprivate','1.00','CASH',date],['INV-test','01.00','CASH',date],['INV-test','0.00','CASH',date],['INV-test','1.001','CASH',date],['INV-test','1.00','CARD',date],['INV-test','1.00','STRIPE','2026-02-30T06:00:00.000Z']])assert.equal(receiptText(...args),null);
  assert.equal(validDeliveryText('EMAIL',receiptSubject,text+'\nprivate data'),false);
  assert.equal(validDeliveryText('SMS',receiptSubject,text),false);
});
