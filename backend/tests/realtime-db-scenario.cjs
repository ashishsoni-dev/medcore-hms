// Runs only in the disposable booking database. Socket.IO client over actual
// WebSocket, actual committed PG triggers and Redis-backed session authorization.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { setTimeout: sleep } = require('node:timers/promises');
const { io } = require('socket.io-client');
const { startNotificationRealtime } = require('../dist/notifications/realtime-server.js');
const { INBOX_CHANGED, REALTIME_PATH } = require('../dist/notifications/realtime-policy.js');
async function until(check) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(50);
  }
  assert.fail('Expected socket state was not reached');
}
async function realtimeScenario({ db, runtime, clients, request, mutate, connectionString, setStage }) {
  const http = createServer((_req,res)=>{res.writeHead(404);res.end();});
  const sockets = [];
  const origin = runtime.config.allowedOrigin;
  const realtime = startNotificationRealtime(http,runtime,connectionString);
  const { patient1,patient2,foreignPatient,platform } = clients;
  try {
    setStage('realtime listener startup');
    await new Promise((resolve,reject)=>{http.once('error',reject);http.listen(0,'127.0.0.1',resolve);});
    const address = http.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port;
    await until(()=>realtime.ready());
    function open(auth, expectedOrigin=origin) {
      const socket=io(base,{path:REALTIME_PATH,transports:['websocket'],extraHeaders:{Origin:expectedOrigin},auth,reconnection:false,forceNew:true,timeout:5000,autoConnect:false});
      const state={socket,connected:0,errors:0,hints:[],disconnected:0};
      socket.on('connect',()=>state.connected++);
      socket.on('connect_error',()=>state.errors++);
      socket.on(INBOX_CHANGED,(...args)=>state.hints.push(args));
      socket.on('disconnect',()=>state.disconnected++);
      sockets.push(state);
      socket.connect();
      return state;
    }
    async function accepted(c) {
      const s=open({token:c.access});
      await until(()=>s.connected===1);
      return s;
    }
    async function rejected(auth, badOrigin) {
      const s=open(auth,badOrigin);
      await until(()=>s.errors===1);
      assert.equal(s.connected,0);assert.deepEqual(s.hints,[]);s.socket.disconnect();
    }
    setStage('realtime handshake rejection and scoped sockets');
    await rejected({},origin);
    await rejected({token:'invalid.token.signature'},origin);
    await rejected({token:patient1.access,hospitalId:foreignPatient.tenant},origin);
    await rejected({token:patient1.access},'https://foreign.example.invalid');
    const own=await accepted(patient1), ownTab=await accepted(patient1), same=await accepted(patient2), foreign=await accepted(foreignPatient), global=await accepted(platform);
    const state=()=>[own,ownTab,same,foreign,global].map(s=>s.hints.length);
    async function insert(tx,c,channel) {
      const id=randomUUID();
      await tx.$executeRaw`INSERT INTO "Notification" ("id","hospitalId","userId","type","title","message") VALUES (${id}::uuid,${c.tenant}::uuid,${c.id}::uuid,'DEMO_SOCKET','Fictional test','Fictional inbox test')`;
      await tx.$executeRaw`INSERT INTO "NotificationDelivery" ("id","hospitalId","notificationId","channel","status","attempts","sentAt","updatedAt") VALUES (${randomUUID()}::uuid,${c.tenant}::uuid,${id}::uuid,${channel}::"DeliveryChannel",'SENT',1,clock_timestamp(),clock_timestamp())`;
      return id;
    }
    setStage('realtime commit and rollback isolation');
    const rollback=new Error('intentional fixture rollback');
    await assert.rejects(db.$transaction(async tx=>{await insert(tx,patient1,'IN_APP');await sleep(650);assert.deepEqual(state(),[0,0,0,0,0]);throw rollback;}),e=>e===rollback);
    await db.$transaction(tx=>insert(tx,patient1,'EMAIL'));
    await sleep(650);assert.deepEqual(state(),[0,0,0,0,0]);
    const notice=await db.$transaction(async tx=>{const id=await insert(tx,patient1,'IN_APP');await sleep(650);assert.deepEqual(state(),[0,0,0,0,0]);return id;});
    await until(()=>own.hints.length===1 && ownTab.hints.length===1);
    assert.deepEqual(state(),[1,1,0,0,0]);
    assert.deepEqual(own.hints,[[]]);assert.deepEqual(ownTab.hints,[[]]);
    const inbox=await request(patient1,'/notifications/me?type=DEMO_SOCKET');
    assert.ok(inbox.data.some(n=>n.id===notice));
    const other=await request(patient2,'/notifications/me?type=DEMO_SOCKET');assert.equal(other.data.length,0);
    setStage('realtime read state and platform isolation');
    await mutate(patient1,'/notifications/'+notice,'PATCH',{read:true});
    await until(()=>own.hints.length===2 && ownTab.hints.length===2);
    await mutate(patient1,'/notifications/'+notice,'PATCH',{read:true});
    await sleep(650);assert.deepEqual(state(),[2,2,0,0,0]);
    setStage('realtime mark-all and duplicate-safe read state');
    await mutate(patient1,'/notifications/'+notice,'PATCH',{read:false});
    await until(()=>own.hints.length===3 && ownTab.hints.length===3);
    const bulk=await mutate(patient1,'/notifications/read-all','POST',{confirmed:true});
    assert.ok(Number.isSafeInteger(bulk.data.updated) && bulk.data.updated >= 1);
    await until(()=>own.hints.length===4 && ownTab.hints.length===4);
    assert.equal((await request(patient1,'/notifications/me')).unreadCount,0);
    assert.deepEqual((await mutate(patient1,'/notifications/read-all','POST',{confirmed:true})).data,{updated:0});
    await sleep(650);assert.deepEqual(state(),[4,4,0,0,0]);
    assert.ok(own.hints.every(args=>args.length===0));assert.ok(ownTab.hints.every(args=>args.length===0));
    await db.$transaction(tx=>insert(tx,platform,'IN_APP'));
    await until(()=>global.hints.length===1);assert.deepEqual(state(),[4,4,0,0,1]);assert.deepEqual(global.hints,[[]]);
    setStage('realtime client command rejection and revocation');
    same.socket.emit('join',{userId:patient1.id});await until(()=>same.disconnected===1);
    // Revoking the current durable session blocks the next hint without waiting
    // for the 30-second idle validation. The authorized second user is unaffected.
    await mutate(patient1,'/auth/logout','POST',{});
    await db.$transaction(tx=>insert(tx,patient1,'IN_APP'));
    await until(()=>own.disconnected===1 && ownTab.disconnected===1);
    assert.deepEqual(state(),[4,4,0,0,1]);
    await db.$transaction(tx=>insert(tx,foreignPatient,'IN_APP'));
    await until(()=>foreign.hints.length===1);assert.deepEqual(foreign.hints,[[]]);
    console.log('PASS Socket.IO exact-origin JWT handshake, commit-only recipient hints, read and mark-all synchronization, platform isolation and session revocation');
  } finally {
    for(const s of sockets)s.socket.disconnect();
    await realtime.close();
  }
}
module.exports={realtimeScenario};
