'use strict';
const { spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { createHostedGateway } = require('./hosted-gateway.cjs');
const { hostedConfig } = require('./hosted-config.cjs');
const root = resolve(__dirname,'..');

async function probe(frontendPort, apiPort) {
  try {
    const [page,api] = await Promise.all([
      fetch(`http://127.0.0.1:${frontendPort}/`,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(5000)}),
      fetch(`http://127.0.0.1:${apiPort}/health`,{redirect:'manual',signal:AbortSignal.timeout(5000)})
    ]);
    if (page.status !== 200 || api.status !== 200) { await api.body?.cancel(); return false; }
    const data = await api.json();
    return data.status === 'ok' && data.service === 'medcore-api';
  } catch { return false; }
}

async function supervise({config, specs, frontendPort=3000, apiPort=3001, startupMs=180000, pollMs=15000, bind='0.0.0.0'}) {
  let ready=false, stopping=false, stopPromise;
  let resolveDone;
  const done = new Promise(resolve => { resolveDone=resolve; });
  const children=[];
  const abort=new AbortController();
  const gateway=createHostedGateway({origin:config.origin,reviewerKey:config.reviewerKey,frontendPort,apiPort,ready:()=>ready&&!stopping});
  function stop(code=0) {
    if (stopPromise) return stopPromise;
    stopping=true; ready=false; abort.abort();
    stopPromise=(async()=>{
      const gatewayClosed=gateway.close();
      const active=children.filter(entry=>!entry.exited);
      for (const entry of active) entry.child.kill('SIGTERM');
      const killer=setTimeout(()=>{ for (const entry of active) if (!entry.exited) entry.child.kill('SIGKILL'); },8000);
      try { await Promise.all([gatewayClosed,...children.map(entry=>entry.done)]); }
      finally { clearTimeout(killer); resolveDone(code); }
    })();
    return stopPromise;
  }
  try {
    await new Promise((resolve,reject)=>{ gateway.server.once('error',reject); gateway.server.listen(config.port,bind,resolve); });
    for (const spec of specs) {
      const child=spawn(process.execPath,spec.args,{cwd:spec.cwd,env:spec.env,stdio:['ignore','inherit','inherit']});
      const entry={child,exited:false};
      entry.done=new Promise(resolve=>{
        child.once('close',()=>{entry.exited=true;resolve();if(!stopping) void stop(1);});
        child.once('error',()=>{if(!stopping) void stop(1);});
      });
      children.push(entry);
    }
    void (async()=>{
      const deadline=Date.now()+startupMs;
      let wasReady=false,failures=0;
      while (!stopping) {
        const healthy=await probe(frontendPort,apiPort);
        if(stopping) break;
        ready=healthy;
        if(healthy){failures=0;if(!wasReady){wasReady=true;console.log('MedCore hosted gateway ready.');}}
        else if ((!wasReady && Date.now()>=deadline) || (wasReady && ++failures>=3)) {await stop(1);return;}
        try {await sleep(wasReady?pollMs:1000,undefined,{signal:abort.signal});} catch {break;}
      }
    })().catch(()=>{void stop(1);});
    return {done,stop,port:gateway.server.address().port};
  } catch (error) {
    await stop(1);throw error;
  }
}
async function main() {
  const config=hostedConfig(process.env);
  const id=readFileSync(join(root,'frontend','.next','BUILD_ID'),'utf8').trim();
  if(!id || readFileSync(join(root,'frontend','.next','medcore-hosted-build'),'utf8').trim()!==id) throw new Error('Hosted build required');
  const specs=[
    {args:['dist/hosted-main.js'],cwd:join(root,'backend'),env:config.backendEnv},
    {args:['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','3000'],cwd:join(root,'frontend'),env:config.frontendEnv}
  ];
  const service=await supervise({config,specs});
  for(const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>{void service.stop(0);});
  process.exitCode=await service.done;
  if(process.exitCode) console.error('HOSTED_SERVICE_STOPPED');
}
if(require.main===module) void main().catch(()=>{console.error('HOSTED_START_FAILED');process.exitCode=1;});
module.exports={supervise,probe};
