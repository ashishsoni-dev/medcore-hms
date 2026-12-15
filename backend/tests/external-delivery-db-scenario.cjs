// Called only from the existing disposable PostgreSQL integration suite.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {deliveryTransports}=require('../dist/notifications/delivery-providers.js');
const {receiptText,receiptSubject}=require('../dist/notifications/delivery-templates.js');
const {setTimeout:delay}=require('node:timers/promises');
const {deliveryPage,processExternalDelivery}=require('../dist/notifications/external-delivery.js');
async function externalDeliveryScenario({db,database,clients,medicineId,dayNotification,hourNotification,freshNotification,setStage}){
  const {patient1:patient,pharmacist,secondPharmacist,admin}=clients,h=patient.tenant;
  async function delivery(notificationId,channel){const rows=await db.$queryRaw`SELECT d."id",d."status"::text AS status,d."attempts",d."sentAt",d."providerReference" FROM "NotificationDelivery" d WHERE d."hospitalId"=${h}::uuid AND d."notificationId"=${notificationId}::uuid AND d."channel"=${channel}::"DeliveryChannel"`;assert.equal(rows.length,1);return rows[0];}
  async function stockNotification(userId){const rows=await db.$queryRaw`SELECT "id" FROM "Notification" WHERE "hospitalId"=${h}::uuid AND "userId"=${userId}::uuid AND "type"='LOW_STOCK' AND "linkedEntityId"=${medicineId}::uuid`;assert.equal(rows.length,1);return rows[0].id;}
  const pharmacyN=await stockNotification(pharmacist.id),secondN=await stockNotification(secondPharmacist.id),adminN=await stockNotification(admin.id);
  const pharmacy=await delivery(pharmacyN,'EMAIL'),second=await delivery(secondN,'EMAIL'),administrator=await delivery(adminN,'EMAIL');
  const deliver=(channel,id,send)=>processExternalDelivery(database,channel,id,send);
  const denied=async()=>assert.fail('Unexpected external transport call');
  setStage('external delivery discovery and atomic reservation');
  const all=[];for(let cursor=null;;){const ids=await database.$transaction(tx=>deliveryPage(tx,'EMAIL',true,cursor));all.push(...ids);if(ids.length<100)break;cursor=ids.at(-1);}
  assert.ok(all.includes(pharmacy.id)&&all.includes(second.id)&&all.includes(administrator.id));
  let sends=0;
  // Two separate transactions compete for the same row; the winning send is
  // outside the transaction and observes the durable reservation already committed.
  const mock=async envelope=>{sends++;assert.equal(envelope.to,pharmacist.email);assert.equal(envelope.channel,'EMAIL');assert.equal(envelope.id,pharmacy.id);assert.match(envelope.text,/Sign in/);assert.ok(!envelope.text.includes(medicineId));const reserved=await delivery(pharmacyN,'EMAIL');assert.equal(reserved.status,'PENDING');assert.equal(reserved.attempts,1);await delay(30);return {status:'accepted',reference:'fixture-email-reference'};};
  await Promise.all([deliver('EMAIL',pharmacy.id,mock),deliver('EMAIL',pharmacy.id,mock)]);
  assert.equal(sends,1);const confirmed=await delivery(pharmacyN,'EMAIL');assert.equal(confirmed.status,'SENT');assert.equal(confirmed.attempts,1);assert.equal(confirmed.providerReference,'fixture-email-reference');assert.ok(confirmed.sentAt instanceof Date);
  await deliver('EMAIL',pharmacy.id,denied);assert.deepEqual(await delivery(pharmacyN,'EMAIL'),confirmed);
  const app=await delivery(pharmacyN,'IN_APP');assert.equal(app.status,'SENT');assert.equal(app.attempts,1);assert.equal(app.providerReference,null);
  setStage('external delivery offline and retry state');
  await deliver('SMS',second.id,denied);assert.deepEqual(await delivery(secondN,'EMAIL'),second);
  await deliver('EMAIL',second.id);const offline=await delivery(secondN,'EMAIL');assert.deepEqual(offline,{...second,status:'UNAVAILABLE'});
  await deliver('EMAIL',second.id,denied);assert.deepEqual(await delivery(secondN,'EMAIL'),offline);
  await deliver('EMAIL',administrator.id,async envelope=>{assert.equal(envelope.to,admin.email);return {status:'retryable'};});
  const retry=await delivery(adminN,'EMAIL');assert.equal(retry.status,'UNAVAILABLE');assert.equal(retry.attempts,1);assert.equal(retry.sentAt,null);assert.equal(retry.providerReference,null);
  await deliver('EMAIL',administrator.id,denied);assert.deepEqual(await delivery(adminN,'EMAIL'),retry);
  // Advance only fictional fixture timestamps to model the retry cooldown.
  await db.$transaction(async tx=>{await tx.$executeRaw`UPDATE "Notification" SET "createdAt"=clock_timestamp()-interval '3 minutes' WHERE "id"=${adminN}::uuid`;await tx.$executeRaw`UPDATE "NotificationDelivery" SET "updatedAt"=clock_timestamp()-interval '2 minutes' WHERE "id"=${administrator.id}::uuid`;});
  await deliver('EMAIL',administrator.id,async envelope=>{assert.equal(envelope.to,admin.email);return {status:'accepted',reference:'fixture-retry-reference'};});
  const retried=await delivery(adminN,'EMAIL');assert.equal(retried.status,'SENT');assert.equal(retried.attempts,2);
  console.log('PASS external delivery atomic reservation, single acceptance, channel isolation, offline status and bounded retry');
  setStage('external delivery stale reminder revalidation');
  for(const nid of [dayNotification,hourNotification]){const prior=await delivery(nid,'EMAIL');await deliver('EMAIL',prior.id,denied);assert.deepEqual(await delivery(nid,'EMAIL'),{...prior,status:'UNAVAILABLE'});}
  // A current reminder has a real linked patient, but SMS is permitted only
  // for a verified phone. The reserved example number is never sent externally.
  await db.$executeRaw`UPDATE "User" SET "phone"='+12025550123',"phoneVerifiedAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE "id"=${patient.id}::uuid`;
  const fresh=await delivery(freshNotification,'SMS');let sms=0;
  await deliver('SMS',fresh.id,async envelope=>{sms++;assert.equal(envelope.to,'+12025550123');assert.match(envelope.text,/appointment is approaching/);return {status:'accepted',reference:'fixture-sms-reference'};});
  assert.equal(sms,1);const delivered=await delivery(freshNotification,'SMS');assert.equal(delivered.status,'SENT');assert.equal(delivered.attempts,1);
  const freshEmail=await delivery(freshNotification,'EMAIL');await deliver('EMAIL',freshEmail.id,async()=>{throw new Error('fictional uncertain transport outcome');});
  const uncertain=await delivery(freshNotification,'EMAIL');assert.equal(uncertain.status,'FAILED');assert.equal(uncertain.attempts,1);assert.equal(uncertain.sentAt,null);assert.equal(uncertain.providerReference,null);await deliver('EMAIL',freshEmail.id,denied);assert.deepEqual(await delivery(freshNotification,'EMAIL'),uncertain);
  console.log('PASS stale appointment reminder exclusion, verified SMS contact, uncertain outcome and no replay');
  setStage('confirmed payment receipt email through mocked provider');
  const payments=await db.$queryRaw`SELECT n."id" AS "notificationId",pay."id" AS "paymentId",i."invoiceNumber",pay."amount"::text AS amount,pay."method"::text AS method,pay."confirmedAt"
    FROM "Notification" n JOIN "Payment" pay ON pay."hospitalId"=n."hospitalId" AND pay."id"=n."linkedEntityId"
    JOIN "Invoice" i ON i."hospitalId"=pay."hospitalId" AND i."id"=pay."invoiceId"
    WHERE n."hospitalId"=${h}::uuid AND n."userId"=${patient.id}::uuid AND n."type"='PAYMENT_RECEIVED' AND pay."status"='SUCCEEDED'
      AND pay."amount"=100.01 AND pay."method"='CASH'`;
  assert.equal(payments.length,1);const payment=payments[0],receipt=await delivery(payment.notificationId,'EMAIL'),smsBefore=await delivery(payment.notificationId,'SMS');
  assert.equal(receipt.status,'PENDING');assert.equal(receipt.attempts,0);
  const expected=receiptText(payment.invoiceNumber,payment.amount,payment.method,payment.confirmedAt.toISOString());assert.ok(expected);
  const reference=randomUUID();let httpCalls=0;
  const transports=deliveryTransports('production',{
    NOTIFICATION_EXTERNAL_ACTIVATION:'approved-demo',NOTIFICATION_EMAIL_PROVIDER:'resend',RESEND_API_KEY:'re_fictional_test_key',
    RESEND_FROM_EMAIL:'sender@example.test',RESEND_ALLOWED_RECIPIENTS:patient.email,
  },async(url,init)=>{
    httpCalls++;assert.equal(url,'https://api.resend.com/emails');assert.equal(init.redirect,'error');assert.equal(init.headers['Idempotency-Key'],`medcore-notification/${receipt.id}`);
    assert.deepEqual(JSON.parse(init.body),{from:'sender@example.test',to:[patient.email],subject:receiptSubject,text:expected});
    const reserved=await delivery(payment.notificationId,'EMAIL');assert.equal(reserved.status,'PENDING');assert.equal(reserved.attempts,1);
    return new Response(JSON.stringify({id:reference}),{status:200,headers:{'content-type':'application/json'}});
  });
  await Promise.all([deliver('EMAIL',receipt.id,transports.EMAIL),deliver('EMAIL',receipt.id,transports.EMAIL)]);
  assert.equal(httpCalls,1);const accepted=await delivery(payment.notificationId,'EMAIL');assert.equal(accepted.status,'SENT');assert.equal(accepted.attempts,1);assert.equal(accepted.providerReference,reference);assert.ok(accepted.sentAt instanceof Date);
  await deliver('EMAIL',receipt.id,transports.EMAIL);assert.equal(httpCalls,1);assert.deepEqual(await delivery(payment.notificationId,'SMS'),smsBefore);
  const [unchanged]=await db.$queryRaw`SELECT "status"::text AS status,"amount"::text AS amount,"confirmedAt" FROM "Payment" WHERE "hospitalId"=${h}::uuid AND "id"=${payment.paymentId}::uuid`;
  assert.deepEqual(unchanged,{status:'SUCCEEDED',amount:payment.amount,confirmedAt:payment.confirmedAt});
  console.log('PASS confirmed payment receipt email, exact amount and recipient, mocked provider acceptance, concurrent duplicate prevention and unchanged payment ledger');
}
module.exports={externalDeliveryScenario};
