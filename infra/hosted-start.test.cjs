'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {createServer}=require('node:net');
const {setTimeout:sleep}=require('node:timers/promises');
const {join,resolve}=require('node:path');
const {hostedConfig,systemEnv}=require('./hosted-config.cjs');
const {buildEnv}=require('./hosted-build.cjs');
const {supervise}=require('./hosted-start.cjs');
const origin='https://fictional-medcore.onrender.com';
const key=()=>randomBytes(32).toString('hex');
const ref='abcdefghijklmnopqrst';
function fixture(){
  const ca=resolve('fictional-ca.crt'), browser=resolve('fictional-browser');
  return {PORT:'10000',RENDER_EXTERNAL_URL:origin,MEDCORE_HOSTED_RUNTIME:'approved-demo',
    MEDCORE_REVIEWER_KEY:key(),AUTH_JWT_SECRET:key(),AUTH_CHALLENGE_SECRET:key(),AUTH_CSRF_SECRET:key(),MEDCORE_CLINICAL_KEY:key(),
    APP_DATABASE_URL:`postgresql://medcore_app.${ref}:${key()}@aws-1-eu-west-2.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=${encodeURIComponent(ca)}`,
    AUTH_REDIS_URL:`rediss://default:${key()}@fictional.aivencloud.com:25901`,MEDCORE_CHROME_PATH:browser,
    MEDCORE_S3_ENDPOINT:`https://${ref}.storage.supabase.co/storage/v1/s3`,MEDCORE_S3_REGION:'eu-west-2',MEDCORE_S3_BUCKET:'medcore-private',
    MEDCORE_S3_ACCESS_KEY_ID:randomBytes(16).toString('hex'),MEDCORE_S3_SECRET_ACCESS_KEY:key(),
    BREVO_API_KEY:key(),BREVO_FROM_EMAIL:'owner@fictional.example.org',BREVO_ALLOWED_RECIPIENTS:'owner@fictional.example.org',
    DATABASE_URL:'owner-secret',MC_SEED_ADMIN:'owner-secret',NODE_OPTIONS:'--inspect',DEBUG:'*',AUTH_GOOGLE_CLIENT_SECRET:'unapproved',NEXT_PUBLIC_OTHER:'not-approved'};
}
test('hosted startup binds fixed demo providers, independent keys and TLS, without forwarding secrets to Next',()=>{
  const env=fixture(), cfg=hostedConfig(env,()=>true);
  assert.equal(cfg.origin,origin);assert.equal(cfg.port,10000);
  assert.equal(cfg.backendEnv.AUTH_ALLOWED_ORIGIN,origin);
  assert.equal(new URL(cfg.backendEnv.AUTH_REDIS_URL).pathname,'/0');
  assert.equal(cfg.backendEnv.AUTH_EMAIL_PROVIDER,'brevo');
  assert.equal(cfg.backendEnv.NOTIFICATION_BREVO_DEMO_FALLBACK,'true');
  assert.equal(cfg.backendEnv.MEDCORE_ATTACHMENT_PROVIDER,'s3');
  assert.equal(cfg.backendEnv.PAYMENT_DEMO_MODE,'true');
  assert.equal(cfg.backendEnv.MEDCORE_API_DOCS,'false');
  assert.equal(cfg.frontendEnv.NEXT_PUBLIC_MEDCORE_HOSTED_DEMO,'true');
  for(const name of ['MEDCORE_REVIEWER_KEY','APP_DATABASE_URL','AUTH_JWT_SECRET','MEDCORE_CLINICAL_KEY','AUTH_REDIS_URL','BREVO_API_KEY','MEDCORE_S3_SECRET_ACCESS_KEY','DATABASE_URL','MC_SEED_ADMIN','NODE_OPTIONS','DEBUG','NEXT_PUBLIC_OTHER'])assert.equal(cfg.frontendEnv[name],undefined);
  for(const name of ['MEDCORE_REVIEWER_KEY','DATABASE_URL','MC_SEED_ADMIN','NODE_OPTIONS','DEBUG','AUTH_GOOGLE_CLIENT_SECRET'])assert.equal(cfg.backendEnv[name],undefined);
});
test('invalid ports, origin, insecure connections, wrong database or bucket and key reuse fail closed',()=>{
  for(const [name,value] of [['PORT','3001'],['PORT','18012'],['RENDER_EXTERNAL_URL','http://fictional-medcore.onrender.com'],['AUTH_ALLOWED_ORIGIN','https://other.onrender.com'],['AUTH_REDIS_URL','redis://:password@fictional.aivencloud.com:25901/0'],['MEDCORE_S3_BUCKET','public'],['MEDCORE_S3_ENDPOINT','https://zzzzzzzzzzzzzzzzzzzz.storage.supabase.co/storage/v1/s3'],['MEDCORE_HOSTED_RUNTIME','false'],['NEXT_PUBLIC_MEDCORE_LOCAL_DEMO','true'],['NODE_TLS_REJECT_UNAUTHORIZED','0']]){
    assert.throws(()=>hostedConfig({...fixture(),[name]:value},()=>true),/Invalid hosted setting/);
  }
  const env=fixture();
  for(const bad of [env.APP_DATABASE_URL.replace('medcore_app.','postgres.'),env.APP_DATABASE_URL.replace('verify-full','require'),env.APP_DATABASE_URL+'&sslmode=disable'])assert.throws(()=>hostedConfig({...env,APP_DATABASE_URL:bad},()=>true),/APP_DATABASE_URL/);
  assert.throws(()=>hostedConfig({...env,AUTH_JWT_SECRET:env.MEDCORE_REVIEWER_KEY},()=>true),/independent keys/);
  assert.throws(()=>hostedConfig(env,()=>false),/APP_DATABASE_URL/);
});
test('hosted build excludes runtime and provider secrets and uses the unreachable generation-only URL',()=>{
  const env=fixture(), build=buildEnv({...env,NEXT_PUBLIC_MEDCORE_LOCAL_DEMO:'true'});
  assert.equal(build.NEXT_PUBLIC_MEDCORE_HOSTED_DEMO,'true');
  assert.equal(build.NEXT_PUBLIC_MEDCORE_LOCAL_DEMO,undefined);
  assert.equal(build.DATABASE_URL,'postgresql://build:build@127.0.0.1:1/medcore');
  for(const name of ['APP_DATABASE_URL','AUTH_REDIS_URL','MEDCORE_CLINICAL_KEY','BREVO_API_KEY','MEDCORE_S3_SECRET_ACCESS_KEY','MEDCORE_REVIEWER_KEY','MC_SEED_ADMIN','NODE_OPTIONS','DEBUG'])assert.equal(build[name],undefined);
});
async function availablePort(){const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
function child(port,api,delay=0,exitAfter=0){
  const code=`const http=require('node:http');setTimeout(()=>{const s=http.createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(${JSON.stringify(api?' {"status":"ok","service":"medcore-api"}':'{}')});});s.listen(${port},'127.0.0.1');${exitAfter?`setTimeout(()=>process.exit(1),${exitAfter});`:''}},${delay});`;
  return {args:['-e',code],cwd:__dirname,env:systemEnv(process.env)};
}
async function health(port){try{return (await fetch(`http://127.0.0.1:${port}/healthz`,{signal:AbortSignal.timeout(1000)})).status;}catch{return 0;}}
async function awaitHealth(port,status){for(let n=0;n<60;n++){if(await health(port)===status)return;await sleep(100);}throw new Error('Expected health status not reached');}
test('supervisor refuses traffic until both local upstreams are ready, then shuts down both', {timeout:15000},async()=>{
  const frontendPort=await availablePort(),apiPort=await availablePort();
  assert.notEqual(frontendPort,apiPort);
  const service=await supervise({config:{origin,reviewerKey:key(),port:0},specs:[child(frontendPort,false,800),child(apiPort,true,800)],frontendPort,apiPort,bind:'127.0.0.1',pollMs:100,startupMs:5000});
  try{assert.equal(await health(service.port),503);await awaitHealth(service.port,200);}
  finally{await service.stop(0);}
  assert.equal(await service.done,0);assert.equal(await health(service.port),0);
});
test('unexpected child exit closes public gateway and stops sibling', {timeout:15000},async()=>{
  const frontendPort=await availablePort(),apiPort=await availablePort();assert.notEqual(frontendPort,apiPort);
  const service=await supervise({config:{origin,reviewerKey:key(),port:0},specs:[child(frontendPort,false,0,2200),child(apiPort,true)],frontendPort,apiPort,bind:'127.0.0.1',pollMs:100,startupMs:5000});
  try{await awaitHealth(service.port,200);assert.equal(await service.done,1);assert.equal(await health(service.port),0);}
  finally{await service.stop(0);}
});
