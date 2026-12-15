import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthClient } from '../lib/auth-client.ts';
import { roles } from '../constants/navigation.ts';
import { roleGrants } from '../../backend/src/auth/role-grants.ts';
import { canUseInbox, sameInboxScope, inboxDefault, inboxQueryString, notificationProjection, notificationPage, notificationReceipt, notificationReadAllReceipt, notificationPresentation, notificationDetail, deliveryPresentation } from '../lib/notification-wire.ts';
import { createInboxRefresh } from '../lib/inbox-refresh.ts';
const id = '11111111-1111-4111-8111-111111111111';
const hospitalId = '22222222-2222-4222-8222-222222222222';
const patientId = '33333333-3333-4333-8333-333333333333';
const noticeId = '44444444-4444-4444-8444-444444444444';
const entityId = '55555555-5555-4555-8555-555555555555';
const createdAt = '2026-12-13T01:00:00.000Z', readAt = '2026-12-13T01:02:00.000Z';
const notice = { id: noticeId, type: 'APPOINTMENT_CONFIRMED', title: 'Appointment confirmed', message: 'Review your appointment.', createdAt, linkedEntity: { type: 'Appointment', id: entityId } };
const profile = (role = 'PATIENT', extra = {}) => ({ id, hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId, name: 'Fictional account', email: 'demo@example.invalid', role, active: true, emailVerified: true, phoneVerified: false, permissions: roleGrants(role, false), ...(role === 'PATIENT' ? { patientId } : {}), ...extra });
const page = (data = [notice], total = data.length, unreadCount = data.filter(n => !n.readAt).length, p = 1) => ({ success: true, data, unreadCount, meta: { page: p, limit: 20, total, totalPages: Math.ceil(total / 20) } });
const response = data => ({ success: true, data });
const csrf = 'c1.1234567890.' + 'A'.repeat(43);
function harness(user = profile(), handler = () => { throw new Error('Unexpected route'); }) {
  const calls = []; let current = user, token = 'header.payload.signature', time = 0;
  const client = createAuthClient({ origin: 'http://127.0.0.1:3001', lock: async work => work(), changed: () => {}, now: () => time, fetch: async (url, init) => {
    const path = new URL(url).pathname, headers = new Headers(init.headers), body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path, url, method: init.method, headers, body });
    assert.equal(init.cache, 'no-store'); assert.equal(init.credentials, 'include');
    const result = path === '/csrf' ? response({ csrfToken: csrf }) : path === '/auth/refresh' ? response({ accessToken: token, expiresIn: 900, user: current }) : path === '/auth/me' ? response(current) : await handler(path, body, init, url);
    if (result instanceof Response) return result;
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  } });
  return { client, calls, current: value => { current = value; }, rotate: () => { time = 900000; token = 'new.header.signature'; } };
}
const status = n => e => e.status === n;

test('all nine live roles have own inbox permissions including platform null scope; revoked grants or identity mismatches fail', () => {
  for (const role of roles) for (const permission of ['GET /notifications/me', 'GET /notifications/:id', 'PATCH /notifications/:id', 'POST /notifications/read-all']) assert.ok(canUseInbox(profile(role), permission));
  for (const bad of [profile('PATIENT', { active: false }), profile('PATIENT', { emailVerified: false }), profile('PATIENT', { hospitalId: null }), profile('SUPER_ADMIN', { hospitalId }), profile('PATIENT', { permissions: [] })]) assert.equal(canUseInbox(bad), false);
  assert.ok(sameInboxScope(profile(), profile()));
  assert.equal(sameInboxScope(profile(), profile('PATIENT', { patientId: entityId })), false);
  assert.equal(sameInboxScope(profile(), profile('PATIENT', { hospitalId: entityId })), false);
});
test('inbox filter query is exact, bounded and encodes literal search without tenant or recipient scope', () => {
  assert.equal(inboxQueryString(inboxDefault), 'page=1&limit=20');
  const q = new URLSearchParams(inboxQueryString({ page: 2, filter: 'read', type: notice.type, search: '  %_&x  ' }));
  assert.deepEqual(Object.fromEntries(q), { page: '2', limit: '20', readOnly: 'true', type: notice.type, search: '%_&x' });
  for (const change of [{ page: 0 }, { page: 100001 }, { page: '1' }, { filter: 'both' }, { type: 'a' }, { type: 'LOW_STOCK\n' }, { search: '\0' }, { search: '\ud800' }, { search: 'a'.repeat(121) }, { hospitalId }, { userId: id }]) assert.equal(inboxQueryString({ ...inboxDefault, ...change }), null);
});
test('notification wire validates exact IDs, timestamps, bounded messages and strips unneeded provider fields', () => {
  assert.deepEqual(notificationProjection({ ...notice, providerReference: 'private', userId: id, linkedEntity: { ...notice.linkedEntity, arbitrary: 'private' } }), notice);
  for (const change of [{ id: 'bad' }, { type: 'bad' }, { title: ' ' }, { message: 'x\0' }, { createdAt: 'invalid' }, { readAt: '2025-01-01T00:00:00.000Z' }, { readAt: null }, { linkedEntity: { type: 'https://example.invalid', id: entityId } }, { linkedEntity: { type: 'Appointment', id: 'bad' } }]) assert.equal(notificationProjection({ ...notice, ...change }), null);
  assert.deepEqual(notificationPresentation('UNKNOWN_EVENT'), { label: 'Notification', category: 'Administration' });
});
test('inbox page preserves full unread count for filters, rejects duplicate or inconsistent counts and impossible read states', () => {
  assert.deepEqual(notificationPage(page(), inboxDefault), page());
  const query = { ...inboxDefault, filter: 'read', type: notice.type };
  const filtered = page([{ ...notice, readAt }], 1, 10);
  assert.deepEqual(notificationPage(filtered, query), filtered);
  for (const bad of [page([notice, notice]), page([notice], 1, 0), page([notice], 1, 2), page([], 1, 1), page([notice], 2, 1), page([notice], 1, -1), { ...page(), meta: { ...page().meta, limit: 100 } }]) assert.equal(notificationPage(bad, inboxDefault), null);
  assert.equal(notificationPage(page(), query), null);
  assert.equal(notificationPage(page(), { ...inboxDefault, type: 'LOW_STOCK' }), null);
  assert.equal(notificationPage(page([notice], 1, 2), { ...inboxDefault, filter: 'unread' }), null);
});
test('mutation receipts bind the original content and linked identity and never invent a read timestamp or bulk count', () => {
  const marked = { ...notice, readAt };
  assert.deepEqual(notificationReceipt(marked, notice, true), marked);
  assert.deepEqual(notificationReceipt(notice, marked, false), notice);
  for (const bad of [notice, { ...marked, id: entityId }, { ...marked, message: 'changed' }, { ...marked, linkedEntity: { ...notice.linkedEntity, id } }]) assert.equal(notificationReceipt(bad, notice, true), null);
  for (const bad of [{ updated: -1 }, { updated: '1' }, { updated: 1, unread: 0 }, null]) assert.equal(notificationReadAllReceipt(bad), null);
  assert.deepEqual(notificationReadAllReceipt({ updated: 0 }), { updated: 0 });
});
test('live inbox methods use the exact authenticated routes, verified projection, CSRF and no caller tenant', async () => {
  const user = profile('SUPER_ADMIN');
  const h = harness(user, (path, body, init, url) => {
    if (path === '/notifications/me') { assert.equal(new URL(url).search, '?page=1&limit=20'); assert.equal(body, null); return page(); }
    const headers = new Headers(init.headers); assert.equal(headers.get('authorization'), 'Bearer header.payload.signature'); assert.equal(headers.get('x-csrf-token'), csrf);
    if (path === `/notifications/${noticeId}`) { assert.equal(init.method, 'PATCH'); assert.deepEqual(body, { read: true }); return response({ ...notice, readAt }); }
    assert.equal(path, '/notifications/read-all'); assert.equal(init.method, 'POST'); assert.deepEqual(body, { confirmed: true }); return response({ updated: 1 });
  });
  assert.deepEqual(await h.client.notificationInbox(user, inboxDefault), page());
  assert.equal((await h.client.markNotification(user, notice, true)).readAt, readAt);
  assert.deepEqual(await h.client.markAllNotifications(user, true), { updated: 1 });
  assert.equal(h.calls.filter(c => c.path === '/notifications/me').length, 1);
  assert.equal(h.calls.filter(c => c.path === '/auth/me').length, 2);
});
test('inbox access refuses forged scopes, malformed writes, changed identities and revoked permissions before protected endpoints', async () => {
  const user = profile(), h = harness(user);
  await assert.rejects(h.client.notificationInbox(user, { ...inboxDefault, hospitalId }), status(400));
  await assert.rejects(h.client.markNotification(user, notice, 'true'), status(400));
  await assert.rejects(h.client.markAllNotifications(user, false), status(400));
  await assert.rejects(h.client.notificationInbox(profile('PATIENT', { permissions: [] }), inboxDefault), status(403));
  assert.equal(h.calls.length, 0);
  await assert.rejects(h.client.notificationInbox(profile('PATIENT', { patientId: entityId }), inboxDefault), status(401));
  assert.equal(h.calls.filter(c => c.path.startsWith('/notifications/')).length, 0);
  h.current(profile('PATIENT', { permissions: ['GET /notifications/me'] }));
  await assert.rejects(h.client.markAllNotifications(user, true), status(403));
  assert.equal(h.calls.filter(c => c.path.startsWith('/notifications/')).length, 0);
});
test('socket credential is memory-only and scope bound; fresh access-token rotation signals without disclosing it', async () => {
  const user = profile(), h = harness(user, () => page());
  let changes = 0; const seen = [];
  const unsubscribe = h.client.onNotificationCredentialChanged((...args) => { assert.deepEqual(args, []); changes++; });
  await h.client.connectNotificationSocket(user, (origin, token) => seen.push([origin, token]));
  assert.deepEqual(seen, [['http://127.0.0.1:3001', 'header.payload.signature']]); assert.equal(changes, 1);
  await assert.rejects(h.client.connectNotificationSocket(profile('PATIENT', { hospitalId: entityId }), () => assert.fail('foreign socket')), status(401));
  h.rotate(); await h.client.notificationInbox(user, inboxDefault); assert.equal(changes, 2);
  await h.client.connectNotificationSocket(user, (origin, token) => seen.push([origin, token]));
  assert.equal(seen[1][1], 'new.header.signature'); assert.equal(changes, 2); unsubscribe();
});
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const tick = () => new Promise(resolve => setImmediate(resolve));
test('refresh bursts coalesce into one in-flight read and exactly one trailing read', async () => {
  const a = deferred(), b = deferred(), pending = [a, b], received = []; let reads = 0;
  const cycle = createInboxRefresh({ read: () => pending[reads++].promise, received: value => received.push(value), failed: () => assert.fail('unexpected failure'), minimumMs: 0 });
  cycle.refresh(); await tick(); for (let i = 0; i < 30; i++) cycle.refresh(); assert.equal(reads, 1);
  a.resolve('first'); await tick(); assert.equal(reads, 2); b.resolve('second'); await tick(); assert.deepEqual(received, ['first', 'second']); cycle.stop();
});
test('discarded scope and invalidated reads cannot commit stale inbox state or start discarded setup reads', async () => {
  const a = deferred(), b = deferred(), pending = [a, b], received = []; let reads = 0;
  const cycle = createInboxRefresh({ read: () => pending[reads++].promise, received: value => received.push(value), failed: () => assert.fail('unexpected failure'), minimumMs: 0 });
  cycle.refresh(); await tick(); cycle.invalidate(); a.resolve('stale'); await tick(); assert.equal(reads, 2); assert.deepEqual(received, []); cycle.stop(); b.resolve('late'); await tick(); assert.deepEqual(received, []);
  const discarded = createInboxRefresh({ read: async () => assert.fail('discarded setup'), received: () => assert.fail(), failed: () => assert.fail(), minimumMs: 0 }); discarded.refresh(); discarded.stop(); await tick();
});
test('failed reads honor cooldown and stop cancels delayed refresh without silently retrying', async () => {
  const a = deferred(); let reads = 0, failures = 0;
  const cycle = createInboxRefresh({ read: () => { reads++; return a.promise; }, received: () => assert.fail(), failed: () => { failures++; return 60000; }, minimumMs: 0 });
  cycle.refresh(); await tick(); a.reject(new Error('fictional failure')); await tick(); cycle.refresh(); cycle.refresh(); await tick(); assert.equal(reads, 1); assert.equal(failures, 1); cycle.stop();
});

const delivery = { channel: 'IN_APP', status: 'SENT', attempts: 1, sentAt: readAt };
const detail = { notification: notice, deliveries: [delivery, { channel: 'EMAIL', status: 'UNAVAILABLE', attempts: 0 }, { channel: 'SMS', status: 'PENDING', attempts: 1 }] };
test('delivery detail binds the selected notification and strips private fields without guessing unrecorded channels', () => {
  assert.deepEqual(notificationDetail({ notification: { ...notice, providerReference: 'private' }, deliveries: detail.deliveries.map(d => ({ ...d, address: 'private', providerReference: 'secret' })) }, notice), detail);
  assert.deepEqual(notificationDetail({ ...detail, notification: { ...notice, readAt } }, notice).notification.readAt, readAt);
  for (const bad of [{ ...detail, notification: { ...notice, id } }, { ...detail, notification: { ...notice, linkedEntity: { type: 'Appointment', id } } }, ...[[],[delivery,delivery],[detail.deliveries[1]],[{ ...delivery, attempts: 2 }],[{ ...delivery, sentAt: null }],[{ ...delivery, sentAt: '2026-12-12T01:00:00.000Z' }],[delivery,{ channel:'EMAIL', status:'SENT', attempts:0, sentAt:readAt }],[delivery,{ channel:'SMS', status:'FAILED', attempts:1, sentAt:readAt }],[delivery,{ channel:'SMS', status:'FAKE', attempts:0 }],[delivery,{ channel:'SMS', status:'PENDING', attempts:4 }]].map(deliveries => ({ ...detail, deliveries }))]) assert.equal(notificationDetail(bad, notice), null);
});
test('status labels distinguish provider acceptance from final delivery and unavailable offline sends', () => {
  assert.equal(deliveryPresentation(delivery).label, 'Available in inbox');
  assert.equal(deliveryPresentation({ ...delivery, channel: 'EMAIL' }).label, 'Provider accepted');
  assert.match(deliveryPresentation({ ...delivery, channel: 'EMAIL' }).description, /final receipt is not confirmed/);
  assert.match(deliveryPresentation(detail.deliveries[1]).description, /No send was attempted/);
  assert.equal(deliveryPresentation({ channel:'SMS',status:'FAILED',attempts:1 }).tone,'danger');
  assert.equal(deliveryPresentation(detail.deliveries[2]).label,'Pending');
});
test('delivery detail uses only an authenticated exact GET, denies revoked scope and discards late replies', async () => {
  const user = profile();
  const h = harness(user,(path,body,init,url) => { assert.equal(path,`/notifications/${noticeId}`); assert.equal(init.method,'GET'); assert.equal(body,null); assert.equal(new URL(url).search,''); assert.equal(new Headers(init.headers).get('authorization'),'Bearer header.payload.signature'); return response(detail); });
  assert.deepEqual(await h.client.notificationDetail(user,notice),detail);
  await assert.rejects(h.client.notificationDetail(profile('PATIENT',{permissions:[]}),notice),status(403));
  await assert.rejects(h.client.notificationDetail(user,{...notice,id:'bad'}),status(400));
  await assert.rejects(h.client.notificationDetail(profile('PATIENT',{patientId:entityId}),notice),status(401));
  assert.equal(h.calls.filter(c=>c.path.startsWith('/notifications/')).length,1);
  const revoked = harness(profile('PATIENT',{permissions:roleGrants('PATIENT',false).filter(p=>p!=='GET /notifications/:id')}));
  await assert.rejects(revoked.client.notificationDetail(user,notice),status(403));
  const invalid = harness(user,()=>response({...detail,notification:{...notice,id}}));
  await assert.rejects(invalid.client.notificationDetail(user,notice),e=>e.code==='INVALID_RESPONSE');
  const pending = deferred(), late = harness(user,()=>pending.promise);
  const read = late.client.notificationDetail(user,notice); await tick(); late.client.invalidate(); pending.resolve(response(detail)); await assert.rejects(read,status(401));
});

// Linked record views retain the original notification ID in the URL; the API
// returns the exact current authorized record, not an arbitrary destination.
import { notificationRecordId, notificationRecordHref, notificationRecordRoute, notificationRecordProjection, notificationRecordPdf } from '../lib/notification-record-wire.ts';
const linkedAppointment = { notification: notice, hospitalId, record: { kind:'Appointment', id:entityId, status:'CONFIRMED', startsAt:createdAt, endsAt:readAt, timeZone:'Asia/Kolkata', doctorName:'Fictional doctor', departmentName:'Medicine', emergency:false } };
const linked = (type, kind, fields) => ({notification:{...notice,type,linkedEntity:{id:entityId,type:kind}}, hospitalId,record:{kind,id:entityId,...fields}});
const linkedInvoice = linked('INVOICE_GENERATED','Invoice',{status:'ISSUED',number:'DEMO-001',total:'20.00',outstanding:'20.00',currency:'INR',createdAt});
const linkedLab = linked('LAB_REPORT_APPROVED','LabOrder',{status:'APPROVED',approvedAt:readAt,doctorName:'Fictional doctor',patientNumber:'DEMO'});
const linkedPrescription = linked('PRESCRIPTION_READY','Prescription',{issuedAt:createdAt,signedAt:readAt});
const linkedStock = linked('LOW_STOCK','Medicine',{name:'Fictional medicine',availableQuantity:'5',reorderLevel:10});
const linkedBatch = linked('STOCK_EXPIRY_ALERT','MedicineBatch',{name:'Fictional medicine',batchNumber:'DEMO',expiresOn:'2026-12-12',quantity:2,quarantined:true,expired:true,expiringSoon:false});
test('record links are fixed relative workspace paths, exact event/entity and recipient role with no scope or URL injection',()=>{
  const patient=profile(), doctor=profile('DOCTOR',{doctorId:entityId}), pharma=profile('PHARMACIST');
  const emergency=linked('EMERGENCY_APPOINTMENT','Appointment',{...linkedAppointment.record, emergency:true});
  for(const [data,user,path] of [[linkedAppointment,patient,'/portal'],[emergency,doctor,'/appointments'],[linkedLab,patient,'/portal'],[linkedLab,doctor,'/medical-records'],[linkedPrescription,patient,'/portal'],[linkedInvoice,patient,'/portal'],[linkedStock,pharma,'/pharmacy'],[linkedBatch,pharma,'/pharmacy']]){
    assert.equal(notificationRecordHref(user,data.notification),`${path}?notification=${noticeId}`);
    assert.equal(notificationRecordRoute(user,{...data.notification,linkedEntity:{type:'Wrong',id:entityId}}),null);
    assert.equal(notificationRecordHref(user,{...data.notification,id:'//evil.invalid'}),null);
  }
  for(const role of ['SUPER_ADMIN','HOSPITAL_ADMIN','NURSE','RECEPTIONIST','LAB_TECHNICIAN','ACCOUNTANT']) assert.equal(notificationRecordHref(profile(role),linkedStock.notification),null);
  assert.equal(notificationRecordHref(patient,{...notice,type:'PAYMENT_RECEIVED',linkedEntity:{type:'Payment',id:entityId}}),null);
  assert.equal(notificationRecordHref(patient,{...notice,type:'APPOINTMENT_REMINDER_24H'}),null);
  for(const permission of ['GET /notifications/:id/record','GET /notifications/:id','GET /appointments/:id','GET /patients/:id']) assert.equal(notificationRecordHref({...patient,permissions:patient.permissions.filter(p=>p!==permission)},notice),null);
  for(const raw of [undefined,null,[],[noticeId],`${noticeId}\n`,'../billing',{}]) assert.equal(notificationRecordId(raw),null);
});
test('record wire validates exact source ID, current scope, destination and fixed record fields',()=>{
  for(const [data,user,path] of [[linkedAppointment,profile(),'/portal'],[linkedInvoice,profile(),'/portal'],[linkedLab,profile(),'/portal'],[linkedPrescription,profile(),'/portal'],[linkedStock,profile('PHARMACIST'),'/pharmacy'],[linkedBatch,profile('PHARMACIST'),'/pharmacy']]){
    assert.deepEqual(notificationRecordProjection({...data,providerReference:'secret',record:{...data.record,private:'secret',href:'https://evil.invalid'}},user,noticeId,path),data);
    for(const raw of [{...data,hospitalId:id},{...data,record:{...data.record,id}},{...data,record:{...data.record,kind:'Wrong'}},{...data,notification:{...data.notification,id}},{...data,notification:{...data.notification,linkedEntity:{...data.notification.linkedEntity,id}}}]) assert.equal(notificationRecordProjection(raw,user,noticeId,path),null);
    assert.equal(notificationRecordProjection(data,user,noticeId,'/billing'),null);
  }
  for(const [data,user,path,changes] of [[linkedAppointment,profile(),'/portal',[{endsAt:createdAt},{status:'FAKE'},{timeZone:'bad'}]],[linkedInvoice,profile(),'/portal',[{total:'2.999'},{outstanding:'21.00'},{status:'DRAFT'},{status:'PAID'}]],[linkedLab,profile(),'/portal',[{status:'REJECTED'},{approvedAt:null}]],[linkedPrescription,profile(),'/portal',[{signedAt:'2025-12-13T01:00:00.000Z'}]],[linkedBatch,profile('PHARMACIST'),'/pharmacy',[{expiresOn:'2026-02-30'},{expiringSoon:true},{quantity:-1}]],[linkedStock,profile('PHARMACIST'),'/pharmacy',[{availableQuantity:'-1'},{reorderLevel:1.5}]]]) for(const change of changes) assert.equal(notificationRecordProjection({...data,record:{...data.record,...change}},user,noticeId,path),null);
});
test('authorized linked PDF routes bind original and fresh notification and deny void or changed source',()=>{
  const user=profile();
  assert.equal(notificationRecordPdf(user,linkedInvoice,linkedInvoice),`/invoices/${entityId}/pdf`);
  assert.equal(notificationRecordPdf(user,linkedLab,linkedLab),`/lab-orders/${entityId}/report`);
  assert.equal(notificationRecordPdf(user,linkedPrescription,linkedPrescription),`/prescriptions/${entityId}/pdf`);
  assert.equal(notificationRecordPdf(user,linkedAppointment,linkedAppointment),null);
  assert.equal(notificationRecordPdf(user,linkedInvoice,{...linkedInvoice,record:{...linkedInvoice.record,status:'VOID',outstanding:'0.00'}}),null);
  assert.equal(notificationRecordPdf(user,linkedInvoice,{...linkedInvoice,notification:{...linkedInvoice.notification,linkedEntity:{type:'Invoice',id}}}),null);
  assert.equal(notificationRecordPdf({...user,permissions:user.permissions.filter(p=>p!=='GET /invoices/:id/pdf')},linkedInvoice,linkedInvoice),null);
});
test('linked record API is exact GET, validates permission, destination and changed sessions',async()=>{
  const user=profile(), h=harness(user,(path,body,init,url)=>{assert.equal(path,`/notifications/${noticeId}/record`); assert.equal(init.method,'GET'); assert.equal(new URL(url).search,''); assert.equal(body,null); return response(linkedAppointment);});
  assert.deepEqual(await h.client.notificationRecord(user,noticeId,'/portal'),linkedAppointment);
  await assert.rejects(h.client.notificationRecord(user,[noticeId],'/portal'),status(400));
  await assert.rejects(h.client.notificationRecord(user,noticeId,'https://evil.invalid'),status(400));
  await assert.rejects(h.client.notificationRecord(user,noticeId,'/pharmacy'),status(403));
  await assert.rejects(h.client.notificationRecord({...user,permissions:user.permissions.filter(p=>p!=='GET /notifications/:id/record')},noticeId,'/portal'),status(403));
  const malformed=harness(user,()=>response({...linkedAppointment,hospitalId:id})); await assert.rejects(malformed.client.notificationRecord(user,noticeId,'/portal'),e=>e.code==='INVALID_RESPONSE');
  let release; const late=harness(user,()=>new Promise(resolve=>{release=resolve;}));
  const pending=late.client.notificationRecord(user,noticeId,'/portal'); await tick(); late.client.invalidate(); release(response(linkedAppointment)); await assert.rejects(pending,status(401));
});
test('linked PDF download first revalidates the exact record then requests bounded authenticated PDF; no stale or void PDF',async()=>{
  const user=profile(), bytes=new Uint8Array(128); bytes.set(new TextEncoder().encode('%PDF-1.7'));
  const calls=[]; const h=harness(user,(path,body,init)=>{calls.push(path);assert.equal(init.method,'GET');assert.equal(body,null);assert.equal(new Headers(init.headers).get('authorization'),'Bearer header.payload.signature');return path.endsWith('/record')?response(linkedInvoice):new Response(bytes,{headers:{'content-type':'application/pdf','content-length':String(bytes.length)}});});
  const pdf=await h.client.downloadNotificationRecord(user,linkedInvoice); assert.equal(pdf.size,128); assert.deepEqual(calls,[`/notifications/${noticeId}/record`,`/invoices/${entityId}/pdf`]);
  const denied=harness(user,path=>{assert.equal(path,`/notifications/${noticeId}/record`);return response({...linkedInvoice,record:{...linkedInvoice.record,status:'VOID',outstanding:'0.00'}});});
  await assert.rejects(denied.client.downloadNotificationRecord(user,linkedInvoice),status(403));
  assert.equal(denied.calls.filter(c=>c.path.endsWith('/pdf')).length,0);
});

test('simulated email and SMS are accepted only as labelled persisted demo deliveries, not actual sends',()=>{
  const simulated={channel:'EMAIL',status:'SENT',attempts:1,sentAt:readAt,simulated:true};
  const local={notification:notice,deliveries:[simulated]};
  assert.deepEqual(notificationDetail({...local,deliveries:[{...simulated,providerReference:'private'}]},notice),local);
  assert.equal(deliveryPresentation(simulated).label,'Simulated delivery');
  assert.match(deliveryPresentation(simulated).description,/No real email or SMS was sent/);
  for(const change of [{simulated:false},{simulated:'true'},{channel:'IN_APP'},{attempts:2},{status:'FAILED'},{sentAt:undefined}]) assert.equal(notificationDetail({...local,deliveries:[{...simulated,...change}]},notice),null);
  assert.equal(notificationDetail({...local,deliveries:[{...simulated,simulated:undefined}]},notice),null);
});
