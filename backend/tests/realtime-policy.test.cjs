const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { handshakeToken, signalScope, realtimeIdentity, InboxConnections, INBOX_CHANNEL, RECHECK_MS, MAX_ACCOUNT_SOCKETS, MAX_SOCKETS } = require('../dist/notifications/realtime-policy.js');
const id = randomUUID(), hospitalId = randomUUID();
const token = 'aaa.bbb.ccc';
const user = (role = 'PATIENT', overrides = {}) => ({ id, hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId, role, active: true, emailVerified: true, permissions: roleGrants(role, false), ...(role === 'PATIENT' ? {patientId: randomUUID()} : {}), ...(role === 'DOCTOR' ? {doctorId: randomUUID()} : {}), ...overrides });
const patient = user();
function peer() {
  let connected = true, hints = 0, drops = 0;
  return { connected: () => connected, changed: () => hints++, disconnect: () => { connected = false; drops++; }, counts: () => [hints, drops] };
}
const signal = (registry, actor) => registry.hint(INBOX_CHANNEL, JSON.stringify([actor.id, actor.hospitalId]));
test('socket handshake accepts only an access-token shaped credential; payload scope accepts only exact internal recipient tuples', () => {
  assert.equal(handshakeToken({token}),token);
  for (const raw of [null, [], {}, {token, hospitalId}, {token, room:'other'}, {token: 'Bearer '+token}, {token:'a'.repeat(4097)}, {token:42}, Object.create({token})]) assert.equal(handshakeToken(raw),null);
  assert.equal(signalScope(INBOX_CHANNEL, JSON.stringify([id,hospitalId])),JSON.stringify([id,hospitalId]));
  assert.equal(signalScope(INBOX_CHANNEL, JSON.stringify([id,null])),JSON.stringify([id,null]));
  for (const raw of [null, 'bad', 'x'.repeat(129), JSON.stringify([id]), JSON.stringify([id,hospitalId,'private']), JSON.stringify([id,'bad']), JSON.stringify({id,hospitalId})]) assert.equal(signalScope(INBOX_CHANNEL,raw),null);
  assert.equal(signalScope('other', JSON.stringify([id,hospitalId])),null);
});
test('all nine roles derive identity and scope from authorized profiles; invalid grants, tenants and missing identities are denied', () => {
  for (const role of ROLES) assert.ok(realtimeIdentity(user(role)),role);
  for (const raw of [null,{...patient, active:false},{...patient,emailVerified:false},{...patient,permissions:[]},{...patient,hospitalId:null},{...patient,patientId:undefined},user('DOCTOR',{doctorId:undefined}),user('SUPER_ADMIN',{hospitalId})]) assert.equal(realtimeIdentity(raw),null);
  assert.equal(realtimeIdentity({...patient,permissions:[...patient.permissions].reverse()}).identity,realtimeIdentity(patient).identity);
});
test('committed hints coalesce and address only the exact recipient and tenant across devices', async () => {
  const same = {...patient,id:randomUUID()}, foreign = {...patient,hospitalId:randomUUID()}, platform=user('SUPER_ADMIN',{id:randomUUID()});
  const actors = new Map([[token,patient],['a.b.d',same],['a.b.e',foreign],['a.b.f',platform]]), checks=[];
  const registry = new InboxConnections(async key => { checks.push(key); return actors.get(key); });
  const a=peer(), b=peer(), c=peer(), d=peer(), e=peer();
  for (const [p,k] of [[a,token],[b,token],[c,'a.b.d'],[d,'a.b.e'],[e,'a.b.f']]) assert.ok(registry.add(p,k,actors.get(k)));
  signal(registry,patient); signal(registry,patient); await registry.tick();
  assert.deepEqual([a,b,c,d,e].map(p=>p.counts()),[[1,0],[1,0],[0,0],[0,0],[0,0]]);
  assert.deepEqual(checks,[token,token]);
  signal(registry,platform); await registry.tick(); assert.deepEqual(e.counts(),[1,0]);
  registry.disconnectAll(); assert.ok([a,b,c,d,e].every(p=>!p.connected()));
});
test('live account, session, tenant and grants are checked before hints and periodically even when idle', async () => {
  for (const next of [null,{...patient,active:false},{...patient,hospitalId:randomUUID()},{...patient,role:'RECEPTIONIST',permissions:roleGrants('RECEPTIONIST',false)},{...patient,patientId:randomUUID()},{...patient,permissions:[]}]) {
    const r = new InboxConnections(async()=>next), a=peer(); assert.ok(r.add(a,token,patient)); signal(r,patient); await r.tick(); assert.deepEqual(a.counts(),[0,1]);
  }
  let now=100, calls=0; const r=new InboxConnections(async()=>{calls++;throw Error('private failure');},()=>now), a=peer(); r.add(a,token,patient);
  await r.tick(); assert.equal(calls,0); now+=RECHECK_MS; await r.tick(); assert.deepEqual(a.counts(),[0,1]);
});
test('late authorization cannot revive disconnected peers; a hint received during authorization is not lost', async () => {
  let release; const r=new InboxConnections(()=>new Promise(resolve=>{release=resolve})), a=peer(); r.add(a,token,patient);
  signal(r,patient); const inflight=r.tick(); signal(r,patient); await r.tick(); release(patient); await inflight; assert.deepEqual(a.counts(),[1,0]);
  const second=r.tick(); release(patient); await second; assert.deepEqual(a.counts(),[2,0]);
  signal(r,patient); const third=r.tick(); r.disconnectAll(); release(patient); await third; assert.deepEqual(a.counts(),[2,1]);
});
test('connection caps, bounded authorization batches and fair scheduling prevent unbounded socket work', async () => {
  let calls=0; const r=new InboxConnections(async()=>{calls++;return null},()=>0), peers=[];
  for(let i=0;i<MAX_ACCOUNT_SOCKETS;i++) { const p=peer(); peers.push(p); assert.ok(r.add(p,token,patient)); }
  assert.equal(r.add(peer(),token,patient),false);
  for(let i=MAX_ACCOUNT_SOCKETS;i<MAX_SOCKETS;i++){const p=peer(), a={...patient,id:randomUUID()};peers.push(p);assert.ok(r.add(p,token,a));signal(r,a);}
  assert.equal(r.add(peer(),token,{...patient,id:randomUUID()}),false);
  signal(r,patient); await r.tick(); assert.equal(calls,8);
  while(calls<MAX_SOCKETS) await r.tick(); assert.ok(peers.every(p=>!p.connected()));
});
