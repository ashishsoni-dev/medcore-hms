const assert=require('node:assert/strict');
async function globalSearchScenario({clients,request}){
  const q=(type,search='Fictional',page=1)=>`/search?${new URLSearchParams({type,search,page:String(page)})}`;
  async function search(client,type,term='Fictional',page=1){const {data}=await request(client,q(type,term,page));assert.equal(data.type,type);assert.equal(data.search,term);assert.equal(data.hospitalId,client.tenant);assert.equal(data.page,page);assert.equal(data.limit,10);assert.equal(data.totalPages,Math.ceil(data.total/10));assert.equal(data.rows.length,Math.max(0,Math.min(10,data.total-(page-1)*10)));for(const row of data.rows){assert.deepEqual(Object.keys(row).sort(),['detail','hospitalId','id','name','type']);assert.equal(row.type,type);if(client.tenant)assert.equal(row.hospitalId,client.tenant);}return data;}
  for(const [client,type,route] of [[clients.reception,'PATIENT','/patients'],[clients.doctor1,'PATIENT','/patients'],[clients.nurse,'PATIENT','/patients'],[clients.admin,'DOCTOR','/doctors'],[clients.patient1,'DOCTOR','/doctors'],[clients.platform,'DOCTOR','/doctors'],[clients.pharmacist,'MEDICINE','/medicines']]){
    const direct=await request(client,`${route}?page=1&limit=10&search=Fictional`), result=await search(client,type);assert.equal(result.total,direct.meta.total);assert.deepEqual(result.rows.map(r=>r.id),direct.data.map(r=>r.id));
  }
  const own=await search(clients.patient1,'PATIENT','DEMO-'+clients.patient1.patientId);assert.equal(own.total,1);assert.equal(own.rows[0].id,clients.patient1.patientId);
  assert.equal((await search(clients.patient1,'PATIENT','DEMO-'+clients.patient2.patientId)).total,0);
  assert.equal((await search(clients.reception,'PATIENT','DEMO-'+clients.foreignPatient.patientId)).total,0);
  assert.equal((await search(clients.patient1,'PATIENT','DEMO-'+clients.patient1.patientId,2)).rows.length,0);
  for(const [client,type] of [[clients.platform,'PATIENT'],[clients.patient1,'MEDICINE'],[clients.accountant,'PATIENT']])await request(client,q(type),{expected:403});
  for(const invalid of [q('PATIENT','a'),q('PATIENT')+'&hospitalId='+clients.foreignPatient.tenant,q('PATIENT')+'&page=2',q('ALL')])await request(clients.reception,invalid,{expected:400});
  console.log('PASS global search inherited directory scope, patient self, literal search, pagination, role and tenant isolation');
}
module.exports={globalSearchScenario};
