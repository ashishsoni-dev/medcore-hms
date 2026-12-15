// Real BullMQ and Redis with a disposable namespace. No real contacts or providers.
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {Queue}=require('bullmq');
const {failedJobSnapshot}=require('./queue-check-helpers.cjs');
const {loadAuthConfig}=require('../dist/auth/auth-env.js');
const {connectAuthRedis}=require('../dist/auth/auth-redis.js');
const {redisConnection}=require('../dist/notifications/scheduler-policy.js');
const {startDeliveryWorkers,deliveryChannels}=require('../dist/notifications/delivery-worker.js');
async function until(check,limit=25000){const deadline=Date.now()+limit;while(Date.now()<deadline){const result=await check();if(result)return result;await delay(100);}throw new Error('External queue check timeout');}
async function main(){
  if(process.env.NODE_ENV==='production')throw new Error('Local checks only');
  const config=loadAuthConfig('development'),prefix='medcore:delivery:test:'+randomBytes(16).toString('hex');
  const preflight=await connectAuthRedis(config);preflight.destroy();
  const queues=new Map(),calls={EMAIL:0,SMS:0};let worker,other,stage='queue setup';
  const db={$transaction:async work=>work({$queryRaw:async(parts,channel)=>{
    assert.match(parts.join('?'),/FROM "NotificationDelivery" d/);assert.ok(deliveryChannels.includes(channel));calls[channel]++;
    if(channel==='EMAIL'&&calls.EMAIL===1)throw new Error('fictional-private-diagnostic');return [];
  }})};
  try{
    for(const channel of deliveryChannels){const kind=channel.toLowerCase(),q=new Queue(kind,{prefix,connection:redisConnection(config.redisUrl,false)});q.on('error',()=>{});queues.set(kind,q);await q.waitUntilReady();}
    stage='registration and independent channel retry';worker=await startDeliveryWorkers(db,config.redisUrl,{},prefix);
    for(const [kind,q] of queues){const schedules=await q.getJobSchedulers(0,-1,true);assert.equal(schedules.length,1);assert.equal(schedules[0].key,`scan-${kind}-v1`);assert.equal(Number(schedules[0].every),30000);assert.equal(await q.getGlobalConcurrency(),1);}
    const sms=await until(async()=>(await queues.get('sms').getJobs(['completed'],0,99)).find(j=>j.name==='sms'&&j.returnvalue===0));assert.deepEqual(sms.data,{version:1});
    const email=await until(async()=>(await queues.get('email').getJobs(['completed'],0,99)).find(j=>j.name==='email'&&j.attemptsMade>=2&&j.returnvalue===0));assert.deepEqual(email.data,{version:1});assert.ok(calls.EMAIL>=2&&calls.SMS>=1);
    console.log('PASS separate email/SMS schedulers, offline processing and independent retry');
    stage='second worker startup';other=await startDeliveryWorkers(db,config.redisUrl,{},prefix);
    for(const [kind,q] of queues){
      stage=`duplicate ${kind} scheduler count and identity`;
      const schedules=await q.getJobSchedulers(0,-1,true);assert.equal(schedules.length,1);assert.equal(schedules[0].key,`scan-${kind}-v1`);
      stage=`duplicate ${kind} scheduler interval and concurrency`;
      assert.equal(Number(schedules[0].every),30000);assert.equal(await q.getGlobalConcurrency(),1);
    }
    stage='enqueue malformed email job';
    const q=queues.get('email'),bad=await q.add('email',{version:1,recipient:'fictional-private-diagnostic'},{attempts:1,jobId:'invalid-payload'});
    stage='wait for malformed email job terminal failure';
    const failed=await until(()=>failedJobSnapshot(q,bad.id));
    stage='malformed email job exact failed reason';assert.equal(failed.failedReason,'Invalid external notification job');
    stage='malformed email job single attempt';assert.equal(failed.attemptsMade,1);
    stage='retained delivery diagnostics redaction';
    for(const queue of queues.values())for(const j of await queue.getJobs(['completed','failed'],0,99))assert.ok(!JSON.stringify([j.failedReason,j.stacktrace]).includes('fictional-private-diagnostic'));
    console.log('PASS duplicate scheduler registration and sanitized invalid-job handling');
  }catch{console.error(`External delivery queue integration failed at ${stage}. No secrets logged.`);throw new Error('External delivery queue integration failed');}
  finally{const workers=await Promise.allSettled([other?.close(),worker?.close()]);const cleaned=await Promise.allSettled([...queues.values()].map(async q=>{try{await q.obliterate({force:true});}finally{await q.close();}}));assert.ok([...workers,...cleaned].every(r=>r.status==='fulfilled'),'External queue cleanup failed');}
  console.log('All external delivery BullMQ Redis checks passed; disposable queues removed.');
}
main().catch(()=>{console.error('External delivery Redis check failed. No secrets logged.');process.exitCode=1;});
