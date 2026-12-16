'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { randomBytes, createHash, createHmac } = require('node:crypto');
const { createHostedGateway } = require('./hosted-gateway.cjs');
const origin = 'https://medcore-hms.onrender.com', host = new URL(origin).host;
const key = randomBytes(32).toString('hex');
const prefix = '/api/medcore';
let gateway, frontend, api, port, ticket, ready = true, apiRequests = 0, frontendRequests = 0, upgrades = 0;
async function listen(server) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return server.address().port;
}
function call(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers: { Host: host, ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}
function gate(body, headers = {}) { return call('/review-access', { method: 'POST', body, headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', ...headers } }); }
function upgrade(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n${Object.entries(headers).map(([k,v]) => `${k}: ${v}\r\n`).join('')}\r\n`);
    });
    let data = '';
    socket.setTimeout(2000, () => { socket.destroy(); reject(new Error('Upgrade timeout')); });
    socket.on('error', reject);
    socket.on('data', chunk => { data += chunk.toString('latin1'); if (data.includes('\r\n\r\n')) { socket.destroy(); resolve(data); } });
  });
}
before(async () => {
  frontend = http.createServer((req, res) => { frontendRequests++; res.setHeader('content-type','application/json'); res.end(JSON.stringify({ url: req.url, headers: req.headers })); });
  api = http.createServer((req,res) => {
    apiRequests++;
    const chunks = []; req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/binary') { res.setHeader('content-type','application/octet-stream'); res.end(Buffer.from([0,255,128,1])); return; }
      res.setHeader('set-cookie', ['__Host-medcore_refresh=abc; Secure; HttpOnly; Path=/; SameSite=Strict','__Host-medcore_csrf=def; Secure; HttpOnly; Path=/; SameSite=Strict']);
      res.setHeader('content-type','application/json'); res.end(JSON.stringify({ url: req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString('base64') }));
    });
  });
  api.on('upgrade', (req,socket) => {
    upgrades++;
    assert.equal(req.url, '/socket.io/?EIO=4&transport=websocket');
    assert.equal(req.headers.origin, origin);
    assert.equal(req.headers.cookie, undefined);
    const hash = createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${hash}\r\n\r\n`);
    socket.on('error', () => {}); socket.on('end', () => socket.destroy());
  });
  gateway = createHostedGateway({ origin, reviewerKey: key, frontendPort: await listen(frontend), apiPort: await listen(api), ready: () => ready });
  port = await listen(gateway.server);
});
after(async () => { await gateway?.close(); for (const server of [frontend,api]) { server?.closeAllConnections(); server?.close(); } });
test('fail closed without valid origin and independent reviewer key', () => {
  for (const bad of ['http://medcore-hms.onrender.com','https://medcore-hms.onrender.com.evil.invalid','https://medcore-hms.onrender.com/','https://medcore-hms.onrender.com:1234']) assert.throws(() => createHostedGateway({ origin: bad, reviewerKey: key }));
  assert.throws(() => createHostedGateway({ origin, reviewerKey:'a'.repeat(64) }));
});
test('readiness, correct host, and reviewer gate protect all upstream requests', async () => {
  ready = false;
  assert.equal((await call('/healthz')).status, 503);
  assert.equal((await call('/')).status, 503);
  ready = true;
  assert.equal((await call('/healthz')).status, 200);
  assert.equal((await call('/', { headers: { Host:'evil.invalid' } })).status, 421);
  assert.equal((await call('/dashboard')).headers.location, '/review-access');
  assert.equal((await call(prefix+'/auth/me')).status, 403);
  assert.equal((await call(prefix+'/health', { headers: { 'x-middleware-subrequest':'middleware','x-forwarded-for':'127.0.0.1','authorization':'Bearer fake' } })).status, 403);
  assert.equal((await call('/_next/static/example.js')).status, 303);
  const page = await call('/review-access');
  assert.equal(page.status, 200);
  assert.equal(page.headers['referrer-policy'], 'same-origin');
  const head = await call('/review-access', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(head.headers['referrer-policy'], 'same-origin');
  assert.equal(head.headers['set-cookie'], undefined);
  assert.equal(apiRequests, 0); assert.equal(frontendRequests, 0);
});
test('key submission requires exact origin and creates an expiring secure cookie, never discloses key', async () => {
  assert.equal((await gate(`key=${key}`, { Origin:'https://evil.invalid' })).status, 403);
  for (const bad of ['null', '']) {
    const rejected = await gate(`key=${key}`, { Origin: bad });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.headers['set-cookie'], undefined);
  }
  const wrong = await gate('key=wrong');
  assert.equal(wrong.status, 403);
  assert.equal(wrong.headers['referrer-policy'], 'same-origin');
  assert.equal((await gate(`key=${key}&key=${key}`)).status, 403);
  const response = await gate(`key=${key}`);
  assert.equal(response.status, 303); assert.equal(response.headers.location, '/');
  const cookie = response.headers['set-cookie'][0];
  assert.match(cookie, /^__Host-medcore_reviewer=v1\./);
  for (const attr of ['Secure','HttpOnly','SameSite=Strict','Path=/','Max-Age=28800']) assert.ok(cookie.includes(attr));
  assert.ok(!cookie.includes(key)); assert.ok(!response.body.toString().includes(key));
  ticket = cookie.split(';')[0];
  assert.equal((await call(prefix+'/health',{headers:{Cookie:ticket+'; '+ticket}})).status,403);
  const tampered = ticket.slice(0,-1)+(ticket.endsWith('a')?'b':'a');
  assert.equal((await call(prefix+'/health',{headers:{Cookie:tampered}})).status,403);
  const expired = `v1.${Math.floor(Date.now()/1000)-10}.${randomBytes(16).toString('hex')}`;
  const signature = createHmac('sha256',Buffer.from(key,'hex')).update(`medcore-review-ticket-v1:${expired}`).digest('hex');
  assert.equal((await call(prefix+'/health',{headers:{Cookie:`__Host-medcore_reviewer=${expired}.${signature}`}})).status,403);
});
test('same-origin REST proxy preserves bytes, credentials and cookies; strips untrusted proxy headers', async () => {
  const body = Buffer.from([0,1,255,5]);
  const response = await call(prefix+'/appointments?scope=one%2Ftwo', { method:'POST', body, headers:{ Cookie:`${ticket}; __Host-medcore_refresh=session`, Origin:origin, Authorization:'Bearer test.jwt.signature', 'X-CSRF-Token':'test-csrf','Content-Type':'application/octet-stream','Content-Length':body.length,'X-Forwarded-For':'attacker','X-Middleware-Subrequest':'attacker','X-Forwarded-Host':'evil.invalid' } });
  assert.equal(response.status,200);
  const observed=JSON.parse(response.body);
  assert.equal(observed.url,'/appointments?scope=one%2Ftwo'); assert.equal(observed.method,'POST');
  assert.equal(observed.body,body.toString('base64'));
  assert.equal(observed.headers.cookie,'__Host-medcore_refresh=session');
  assert.equal(observed.headers.authorization,'Bearer test.jwt.signature');
  assert.equal(observed.headers['x-csrf-token'],'test-csrf'); assert.equal(observed.headers.origin,origin);
  assert.equal(observed.headers['x-forwarded-for'],undefined); assert.equal(observed.headers['x-middleware-subrequest'],undefined);
  assert.equal(observed.headers['x-forwarded-host'],host); assert.equal(observed.headers['x-forwarded-proto'],'https');
  assert.equal(response.headers['set-cookie'].length,2);
  assert.equal(response.headers['cache-control'],'private, no-store');
  assert.equal(response.headers['referrer-policy'],'no-referrer');
  const csrf = await call(prefix+'/csrf', {headers:{Cookie:ticket, 'Sec-Fetch-Site':'same-origin', 'Sec-Fetch-Mode':'cors', 'Sec-Fetch-Dest':'empty'}});
  const metadata = JSON.parse(csrf.body).headers;
  assert.equal(metadata.origin, undefined);
  assert.equal(metadata['sec-fetch-site'], 'same-origin');
  assert.equal(metadata['sec-fetch-mode'], 'cors');
  assert.equal(metadata['sec-fetch-dest'], 'empty');
  const file = await call(prefix+'/binary',{headers:{Cookie:ticket}});
  assert.deepEqual(file.body,Buffer.from([0,255,128,1]));
});
test('frontend navigation keeps refresh cookie but not reviewer key or bearer; reject ambiguous paths and webhooks',async()=>{
  const headers={ Cookie:`${ticket}; __Host-medcore_refresh=session`, Authorization:'Bearer test.jwt.signature', RSC:'1','Next-Router-State-Tree':'%5B%5D','X-Middleware-Subrequest':'attacker' };
  const result=await call('/dashboard?_rsc=abc',{headers});
  const observed=JSON.parse(result.body);
  assert.equal(observed.url,'/dashboard?_rsc=abc'); assert.equal(observed.headers.cookie,'__Host-medcore_refresh=session');
  assert.equal(observed.headers.authorization,undefined); assert.equal(observed.headers.rsc,'1'); assert.equal(observed.headers['next-router-state-tree'],'%5B%5D'); assert.equal(observed.headers['x-middleware-subrequest'],undefined);
  for (const path of [prefix+'/../auth/me',prefix+'/%2e%2e/auth/me',prefix+'/%2fhealth','//api/medcore/auth/me',prefix+'/%252e%252e/auth/me']) assert.equal((await call(path,{headers})).status,400,path);
  assert.equal((await call(prefix+'/payments/webhook/stripe',{headers,method:'POST'})).status,404);
  assert.equal((await call('/dashboard',{headers,method:'POST'})).status,405);
  assert.equal((await call(prefix+'/socket.io/',{headers})).status,404);
  assert.equal((await call(prefix+'/auth/me',{headers:{...headers,Connection:'x-csrf-token','X-CSRF-Token':'test'}})).status,400);
});
test('websocket upgrade requires reviewer cookie, exact origin, and fixed path',async()=>{
  const path=prefix+'/socket.io/?EIO=4&transport=websocket';
  assert.match(await upgrade(path,{Origin:origin}),/^HTTP\/1\.1 403/);
  assert.match(await upgrade(path,{Cookie:ticket,Origin:'https://evil.invalid'}),/^HTTP\/1\.1 403/);
  assert.match(await upgrade('/socket.io/?EIO=4&transport=websocket',{Cookie:ticket,Origin:origin}),/^HTTP\/1\.1 403/);
  assert.match(await upgrade(path,{Cookie:ticket,Origin:origin}),/^HTTP\/1\.1 101/);
  assert.equal(upgrades,1);
});
