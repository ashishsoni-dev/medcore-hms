const {test}=require('./unit-runner.cjs');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {ROLES,roleGrants}=require('../dist/auth/role-grants.js');
const {analyticsQuery,analyticsScope,checkedReport,reportPermission}=require('../dist/analytics/analytics-policy.js');
const {readAnalytics}=require('../dist/analytics/analytics-service.js');
const hospital=randomUUID(), foreign=randomUUID(), id=randomUUID(), department=randomUUID(), day='2026-12-09';
const actor=role=>({id,role,hospitalId:role==='SUPER_ADMIN'?null:hospital,active:true,emailVerified:true,permissions:roleGrants(role,false)});
const query=(report='revenue',extra={})=>({report,from:day,to:day,...extra});
const reportIds=['revenue','invoices','services','appointments','doctors','occupancy','beds','patients'];
const raw=(role,q)=>{
  const scope=role==='SUPER_ADMIN'?q.hospitalId??null:hospital;
  const width={revenue:6,invoices:4,services:1,appointments:4,doctors:3,occupancy:3,beds:3,patients:1}[q.report];
  const row=(key,label=key)=>({key,label,values:Array(width).fill(0)});
  return {report:q.report,hospitalId:scope,departmentId:q.departmentId??null,from:q.from,to:q.to,today:day,asOf:'2026-12-09T04:45:00.000Z',scopeValid:true,hospitals:role==='SUPER_ADMIN'?[{id:hospital,label:'Fictional hospital'}]:[],departments:scope?[{id:department,label:'Fictional department'}]:[],rows:q.report==='services'?['CONSULTATION','LAB','PHARMACY','ROOM'].map(k=>row(k)):q.report==='beds'?[row('all','All beds')]:q.report==='occupancy'?[row(department,'Fictional ward')]:[row(day)]};
};
const fake=(value)=>{const calls=[];return {calls,tx:{$queryRaw:async(parts,...params)=>{calls.push({sql:parts.join('?'),params});return [value];},$executeRaw:async()=>assert.fail('Analytics may not write')}};};
test('analytics input uses exact report routes, calendar dates, bounded ranges and scope filters',()=>{
  for(const report of reportIds){const q=query(report);assert.deepEqual(analyticsQuery(q,reportPermission(report)),q);assert.equal(analyticsQuery(q,reportPermission(report)==='GET /analytics/revenue'?'GET /analytics/operations':'GET /analytics/revenue'),null);}
  assert.deepEqual(analyticsQuery({from:day,to:day},'GET /analytics/revenue'),query());
  for(const q of [query('revenue',{from:'2026-11-08'}),query('revenue',{from:'2026-02-30'}),query('revenue',{from:'2026-12-10'}),query('revenue',{from:[day,day]}),query('revenue',{hospitalId:'bad'}),query('revenue',{patientId:id}),query('revenue',{report:'__proto__'})])assert.equal(analyticsQuery(q,'GET /analytics/revenue'),null);
  for(const report of ['occupancy','beds','patients'])assert.equal(analyticsQuery(query(report,{departmentId:department}),'GET /analytics/operations'),null);
});
test('all nine roles enforce analytics permission and tenant policy before SQL',async()=>{
  for(const role of ROLES){for(const report of reportIds){const q=query(report),f=fake(raw(role,q));const allowed=['SUPER_ADMIN','HOSPITAL_ADMIN'].includes(role)||(role==='ACCOUNTANT'&&reportPermission(report)==='GET /analytics/revenue');if(allowed){await readAnalytics(f.tx,actor(role),q);assert.equal(f.calls.length,1);}else{await assert.rejects(readAnalytics(f.tx,actor(role),q),e=>e.status===403);assert.equal(f.calls.length,0);}}}
  for(const role of ['HOSPITAL_ADMIN','ACCOUNTANT']){const f=fake({});await assert.rejects(readAnalytics(f.tx,actor(role),query('revenue',{hospitalId:foreign})),e=>e.status===400);assert.equal(f.calls.length,0);}
  const f=fake({});await assert.rejects(readAnalytics(f.tx,{...actor('SUPER_ADMIN'),permissions:[]},query()),e=>e.status===403);await assert.rejects(readAnalytics(f.tx,actor('SUPER_ADMIN'),query('revenue',{departmentId:department})),e=>e.status===400);assert.equal(f.calls.length,0);
});
test('the aggregate statement uses parameterized scope, exact paid ledger, independent delivery modes and ward/slot rules',async()=>{
  const q=query('revenue',{hospitalId:hospital,departmentId:department}), data=raw('SUPER_ADMIN',q);data.private='discard';data.rows[0].private='discard';const f=fake(data);const out=await readAnalytics(f.tx,actor('SUPER_ADMIN'),q);assert.deepEqual(f.calls[0].params,[hospital,department,'revenue',day,day,true]);assert.ok(!('private' in out)&&!('private' in out.rows[0])&&!('scopeValid'in out));const sql=f.calls[0].sql;
  for(const pattern of [/h.status='VERIFIED'/,/p.status='SUCCEEDED'/,/online:demo:v1:%/,/i.currency='INR'/,/sum\(total-paid\)/,/a\."departmentId"=c.department_id/,/e\."doctorId"=v\."doctorId"/,/a\."dischargedAt" IS NULL/,/LIMIT 201/])assert.match(sql,pattern);
  assert.doesNotMatch(sql,/pgp_sym_decrypt|"passwordHash"|"email"|"phone"|"policyNumber"|"diagnosis"|"providerReference"/);
});
test('invalid, incomplete, oversized or inconsistent aggregates fail closed instead of exposing partial results',()=>{
  const q=query(),data=raw('HOSPITAL_ADMIN',q);
  for(const v of [{...data,scopeValid:false},{...data,hospitalId:foreign},{...data,rows:[]},{...data,rows:[...data.rows,...data.rows]},{...data,rows:[{...data.rows[0],values:[0,0,0,0,1,0]}]},{...data,rows:[{...data.rows[0],values:[1e15,0,0,0,0,0]}]}])assert.throws(()=>checkedReport(v,q,hospital),e=>[404,409].includes(e.status));
  assert.throws(()=>checkedReport({...data,today:'2026-12-08'},q,hospital),e=>e.status===400);
  assert.equal(analyticsScope(actor('SUPER_ADMIN'),query()),null);
});
