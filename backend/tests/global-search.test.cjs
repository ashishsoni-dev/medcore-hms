const {test}=require('./unit-runner.cjs');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {ROLES,roleGrants}=require('../dist/auth/role-grants.js');
const {canSearch,searchQuery}=require('../dist/search/search-policy.js');
const {globalSearch}=require('../dist/search/search-service.js');
const h=randomUUID(), foreign=randomUUID(), id=randomUUID(), pid=randomUUID(), did=randomUUID();
const actor=role=>({id,role,hospitalId:role==='SUPER_ADMIN'?null:h,active:true,emailVerified:true,permissions:roleGrants(role,false),...(role==='PATIENT'?{patientId:pid}:{}),...(role==='DOCTOR'?{doctorId:did}:{})});
const q=(type='PATIENT',page=1)=>({type,search:'Demo_%',page});
const expected={SUPER_ADMIN:['DOCTOR'],HOSPITAL_ADMIN:['PATIENT','DOCTOR'],DOCTOR:['PATIENT','DOCTOR','MEDICINE'],NURSE:['PATIENT','DOCTOR'],RECEPTIONIST:['PATIENT','DOCTOR'],LAB_TECHNICIAN:['DOCTOR'],PHARMACIST:['DOCTOR','MEDICINE'],ACCOUNTANT:['DOCTOR'],PATIENT:['PATIENT','DOCTOR']};
function fake(raw){const calls=[];return {calls,tx:{$queryRaw:async(sql,...params)=>{calls.push({sql:sql.join('?'),params});return raw;},$executeRaw:async()=>assert.fail('Search may not mutate')}};}
const patient={id:pid,name:'Demo_% patient',patientNumber:'DEMO-001',registeredAt:'2026-12-09T00:00:00Z',dateOfBirth:'2000-01-01',sex:'unknown',email:'private@example.invalid',phoneMasked:'private'};
const doctor={id:did,hospitalId:h,userId:id,name:'Demo_% doctor',specialisation:'Medicine',active:true,accountActive:true,departmentIds:[],staffDepartments:[],consultationFee:'500.00'};
const medicine={id:randomUUID(),hospitalId:h,name:'Demo_% medicine',form:'TABLET',strength:'5 mg',category:'Fictional catalogue',reorderLevel:1,availableQuantity:12};
test('global search accepts only bounded literal terms, a single category and canonical pages',()=>{
  assert.deepEqual(searchQuery({type:'PATIENT',search:'  Demo_%  '}),q());
  assert.deepEqual(searchQuery({type:'DOCTOR',search:'Demo_%',page:'2'}),q('DOCTOR',2));
  for(const raw of [null,[],{type:'PATIENT',search:'a'},{type:'PATIENT',search:['Demo','Other']},{type:'PATIENT',search:'Demo\n'},{type:'PATIENT',search:'a'.repeat(121)},{type:'PATIENT',search:'Demo',page:['1','2']},{type:'PATIENT',search:'Demo',page:'01'},{type:'PATIENT',search:'Demo',page:'10001'},{type:'PATIENT',search:'Demo',hospitalId:foreign},{type:'PATIENT',search:'Demo',patientId:pid},{type:'ALL',search:'Demo'}])assert.equal(searchQuery(raw),null);
});
test('global search inherits resource grants for all roles and denies revoked and malformed identities before SQL',async()=>{
  for(const role of ROLES)for(const type of ['PATIENT','DOCTOR','MEDICINE']){
    const user=actor(role), allowed=expected[role].includes(type);assert.equal(canSearch(user,type),allowed);
    if(!allowed){const f=fake([]);await assert.rejects(globalSearch(f.tx,user,q(type)),e=>e.status===403);assert.equal(f.calls.length,0);}
  }
  for(const user of [{...actor('DOCTOR'),doctorId:undefined},{...actor('HOSPITAL_ADMIN'),permissions:['GET /search']},{...actor('HOSPITAL_ADMIN'),permissions:['GET /patients']},{...actor('HOSPITAL_ADMIN'),hospitalId:null}]){const f=fake([]);await assert.rejects(globalSearch(f.tx,user,q()),e=>e.status===403);assert.equal(f.calls.length,0);}
});
test('search reuses scoped indexed directories, exact pagination and minimal result projections',async()=>{
  for(const [role,type,row,match] of [['DOCTOR','PATIENT',patient,/PatientCareAssignment/],['NURSE','PATIENT',patient,/medcore_has_ward_care/],['RECEPTIONIST','PATIENT',patient,/p\."deletedAt" IS NULL/],['HOSPITAL_ADMIN','DOCTOR',doctor,/HospitalMembership/],['SUPER_ADMIN','DOCTOR',doctor,/DoctorDepartment/],['PHARMACIST','MEDICINE',medicine,/MedicineBatch/]]){
    const f=fake([{items:[row],total:1}]), result=await globalSearch(f.tx,actor(role),q(type));
    assert.equal(f.calls.length,1);assert.match(f.calls[0].sql,match);assert.ok(f.calls[0].params.includes('Demo_%'));assert.doesNotMatch(f.calls[0].sql,/Demo_%/);assert.equal(result.hospitalId,actor(role).hospitalId);assert.equal(result.total,1);assert.deepEqual(Object.keys(result.rows[0]).sort(),['detail','hospitalId','id','name','type']);assert.equal(result.rows[0].id,row.id);
    if(role!=='SUPER_ADMIN')assert.ok(f.calls[0].params.includes(h));
  }
  const f=fake([{items:[],total:11}]);await assert.rejects(globalSearch(f.tx,actor('RECEPTIONIST'),q('PATIENT',2)),e=>e.status===503);
  const end=fake([{items:[],total:11}]);assert.deepEqual((await globalSearch(end.tx,actor('RECEPTIONIST'),q('PATIENT',3))).rows,[]);
});
test('patient self search binds account, patient and tenant; no foreign identity or malformed projection survives',async()=>{
  const f=fake([patient]);const result=await globalSearch(f.tx,actor('PATIENT'),q());assert.equal(result.rows[0].id,pid);assert.equal(result.rows[0].detail,patient.patientNumber);assert.match(f.calls[0].sql,/PatientAccount/);for(const key of [h,pid,id])assert.ok(f.calls[0].params.includes(key));
  const page=fake([patient]);assert.equal((await globalSearch(page.tx,actor('PATIENT'),q('PATIENT',2))).rows.length,0);
  for(const rows of [[{...patient,id:foreign}],[patient,patient]])await assert.rejects(globalSearch(fake(rows).tx,actor('PATIENT'),q()),e=>e.status===503);
  await assert.rejects(globalSearch(fake([{items:[{...doctor,hospitalId:foreign}],total:1}]).tx,actor('HOSPITAL_ADMIN'),q('DOCTOR')),e=>e.status===503);
});
