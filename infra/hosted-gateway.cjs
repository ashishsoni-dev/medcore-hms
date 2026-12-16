'use strict';
// Restricted fictional hosted demo only. Render terminates HTTPS; every
// application upstream is fixed to loopback. No client-selected destinations.
const http = require('node:http');
const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');

const apiPrefix = '/api/medcore';
const reviewerPath = '/review-access';
const cookieName = '__Host-medcore_reviewer';
const lifetime = 8 * 60 * 60;
const maxBody = 22 * 1024 * 1024;
const hexKey = /^[0-9a-f]{64}$/;
const apiHeaders = ['accept', 'accept-language', 'authorization', 'content-type', 'content-length', 'content-encoding', 'content-transfer-encoding', 'cookie', 'origin', 'user-agent', 'x-csrf-token', 'range', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest'];
const frontendHeaders = ['accept', 'accept-language', 'accept-encoding', 'cookie', 'user-agent', 'rsc', 'next-router-state-tree', 'next-router-prefetch', 'next-router-segment-prefetch', 'next-url', 'if-none-match', 'if-modified-since', 'range', 'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site'];
const commonHeaders = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'x-robots-tag': 'noindex, nofollow, noarchive', 'strict-transport-security': 'max-age=31536000' };
const gateHeaders = { ...commonHeaders, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" };
const gatewayError = { success: false, error: { code: 'REVIEW_ACCESS_REQUIRED', message: 'Reviewer access is required. Open the review access page.' } };
function reply(res, status, body = '', headers = {}) {
  res.writeHead(status, { ...gateHeaders, 'content-type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}
function equals(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
function safeOrigin(value) {
  const url = new URL(value);
  if (url.origin !== value || url.protocol !== 'https:' || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.onrender\.com$/.test(url.hostname) || url.port || url.username || url.password) throw new Error('Invalid hosted demo origin');
  return url;
}
function pathOf(raw) {
  if (typeof raw !== 'string' || raw.length > 16384 || !raw.startsWith('/') || raw.startsWith('//') || /[\\\x00-\x20\x7f#]/.test(raw)) return null;
  const path = raw.split('?')[0];
  try {
    const decoded = decodeURIComponent(path);
    if (/[\\%\x00-\x20\x7f?#]/.test(decoded) || decoded.includes('//') || decoded.split('/').some(part => part === '.' || part === '..') || /%2f/i.test(path)) return null;
    return { path, decoded, query: raw.slice(path.length) };
  } catch { return null; }
}
function cookieValues(header, name) {
  if (typeof header !== 'string' || header.length > 8192) return [];
  return header.split(';').map(v => v.trim()).filter(v => v.startsWith(`${name}=`)).map(v => v.slice(name.length + 1));
}
function withoutReviewer(header) {
  if (typeof header !== 'string') return undefined;
  return header.split(';').map(v => v.trim()).filter(v => !v.startsWith(`${cookieName}=`)).join('; ') || undefined;
}
function ticketSigner(key) {
  const tag = value => createHmac('sha256', Buffer.from(key, 'hex')).update(`medcore-review-ticket-v1:${value}`).digest('hex');
  return {
    issue() { const value = `v1.${Math.floor(Date.now()/1000) + lifetime}.${randomBytes(16).toString('hex')}`; return `${value}.${tag(value)}`; },
    expiration(header) {
      const matches = cookieValues(header, cookieName);
      if (matches.length !== 1 || !/^v1\.\d{10}\.\w{32}\.[0-9a-f]{64}$/.test(matches[0])) return 0;
      const [version, expiry, nonce, signature] = matches[0].split('.');
      if (!/^[0-9a-f]{32}$/.test(nonce) || !equals(signature, tag(`${version}.${expiry}.${nonce}`))) return 0;
      const seconds = Number(expiry), now = Math.floor(Date.now()/1000);
      return seconds > now && seconds <= now + lifetime ? seconds : 0;
    }
  };
}
function gatePage(res, failed = false) {
  reply(res, failed ? 403 : 200, `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MedCore HMS - Reviewer access</title><style>body{margin:0;background:#eaf8f6;color:#12313b;font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}main{width:min(390px,82vw);padding:28px;background:white;border:1px solid #cfe7e5;border-radius:14px}label,input,button{display:block}input,button{box-sizing:border-box;width:100%;padding:12px;margin-top:10px;border:1px solid #b7d4d2;border-radius:8px}button{background:#007e77;color:white;font-weight:600}p{line-height:1.5}</style><main><h1>MedCore HMS</h1><h2>Reviewer access</h2><p>Fictional internship demonstration. Enter the private reviewer access key supplied with your review instructions. Do not enter real patient data.</p>${failed ? '<p role="alert">Access denied. Check your reviewer key.</p>' : ''}<form method="post" action="/review-access"><label for="key">Reviewer access key</label><input id="key" name="key" type="password" required maxlength="64" autocomplete="off" spellcheck="false"><button type="submit">Continue</button></form></main></html>`, { 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'same-origin' });
}
function selectedHeaders(req, keys, origin) {
  const result = { host: origin.host, 'x-forwarded-host': origin.host, 'x-forwarded-proto': 'https' };
  const connection = new Set(String(req.headers.connection || '').toLowerCase().split(',').map(x => x.trim()));
  for (const name of keys) {
    if (connection.has(name)) continue;
    const value = req.headers[name];
    if (typeof value === 'string') result[name] = value;
  }
  const cookies = withoutReviewer(result.cookie);
  if (cookies) result.cookie = cookies; else delete result.cookie;
  // Never propagate client IP/forwarded or middleware-control headers. Existing
  // backend socket-IP limits remain a conservative shared bucket in this demo.
  return result;
}
function responseHeaders(headers) {
  const blocked = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', ...String(headers.connection || '').toLowerCase().split(',').map(x => x.trim())]);
  const result = Object.fromEntries(Object.entries(headers).filter(([name, value]) => value !== undefined && !blocked.has(name)));
  return { ...result, ...commonHeaders };
}
function rejectSocket(socket, status = 403) {
  if (!socket.destroyed) socket.end(`HTTP/1.1 ${status} ${status === 503 ? 'Service Unavailable' : 'Forbidden'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
function createHostedGateway({ origin: rawOrigin, reviewerKey, frontendPort = 3000, apiPort = 3001, ready = () => false }) {
  const origin = safeOrigin(rawOrigin);
  if (!hexKey.test(reviewerKey || '') || new Set(reviewerKey.match(/../g)).size < 8) throw new Error('Independent reviewer key required');
  for (const port of [frontendPort, apiPort]) if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid loopback port');
  if (frontendPort === apiPort || typeof ready !== 'function') throw new Error('Invalid gateway configuration');
  const tickets = ticketSigner(reviewerKey);
  const sockets = new Set();
  const server = http.createServer({ requestTimeout: 60000, headersTimeout: 10000, maxHeaderSize: 32768 }, async (req, res) => {
    req.on('error', () => { if (!res.destroyed) res.destroy(); });
    res.on('error', () => {});
    const route = pathOf(req.url);
    if (!route) { reply(res, 400); return; }
    // Minimal readiness response; no patient data, secrets, or dependency details.
    if (route.path === '/healthz' && !route.query && (req.method === 'GET' || req.method === 'HEAD')) { reply(res, ready() ? 200 : 503, ready() ? 'OK' : 'Unavailable'); return; }
    if (req.headers.host !== origin.host) { reply(res, 421); return; }
    if (!ready()) { reply(res, 503, 'Demo unavailable.'); return; }
    if (route.path === reviewerPath && !route.query) {
      if (req.method === 'GET' || req.method === 'HEAD') { gatePage(res); return; }
      if (req.method !== 'POST' || req.headers.origin !== origin.origin || !/^application\/x-www-form-urlencoded(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '') || req.headers['content-encoding']) { reply(res, 403); return; }
      try {
        let size = 0; const chunks = [];
        for await (const chunk of req) { size += chunk.length; if (size > 1024) { reply(res, 413); return; } chunks.push(chunk); }
        const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        if ([...form.keys()].length !== 1 || !equals(form.get('key'), reviewerKey)) { gatePage(res, true); return; }
        reply(res, 303, '', { location: '/', 'set-cookie': `${cookieName}=${tickets.issue()}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${lifetime}` });
      } catch { if (!res.headersSent && !res.destroyed) reply(res, 400); }
      return;
    }
    const api = route.path.startsWith(`${apiPrefix}/`);
    const authorized = tickets.expiration(req.headers.cookie) > 0;
    if (!authorized) {
      if (!api && (req.method === 'GET' || req.method === 'HEAD')) reply(res, 303, '', { location: reviewerPath });
      else reply(res, 403, JSON.stringify(gatewayError), { 'content-type': 'application/json; charset=utf-8' });
      return;
    }
    if (route.decoded.startsWith(apiPrefix) && !api) { reply(res, 404); return; }
    const target = api ? route.path.slice(apiPrefix.length) : route.path;
    // No external payment webhooks are enabled in this fictional deployment.
    if (api && (/^\/payments\/webhook(?:\/|$)/i.test(route.decoded.slice(apiPrefix.length)) || /^\/socket\.io(?:\/|$)/i.test(target))) { reply(res, 404); return; }
    if ((!api && !['GET', 'HEAD'].includes(req.method)) || (api && !['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'].includes(req.method))) { reply(res, 405); return; }
    const length = req.headers['content-length'];
    if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > maxBody)) { reply(res, 413); return; }
    const permitted = api ? apiHeaders : frontendHeaders;
    const hop = String(req.headers.connection || '').toLowerCase().split(',').map(value => value.trim());
    if (hop.some(name => permitted.includes(name))) { reply(res, 400); return; }
    const headers = selectedHeaders(req, permitted, origin);
    const upstream = http.request({ hostname: '127.0.0.1', port: api ? apiPort : frontendPort, path: target + route.query, method: req.method, headers, timeout: 60000 }, incoming => {
      incoming.on('error', () => res.destroy());
      res.writeHead(incoming.statusCode || 502, responseHeaders(incoming.headers));
      incoming.pipe(res);
    });
    upstream.on('timeout', () => upstream.destroy());
    upstream.on('error', () => { if (!res.headersSent && !res.destroyed) reply(res, 503, 'Demo unavailable.'); else res.destroy(); });
    res.on('close', () => upstream.destroy());
    req.on('aborted', () => upstream.destroy());
    let bytes = 0;
    req.on('data', chunk => { bytes += chunk.length; if (bytes > maxBody) { upstream.destroy(); req.destroy(); } });
    req.pipe(upstream);
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const route = pathOf(req.url), expires = tickets.expiration(req.headers.cookie);
    if (!ready()) { rejectSocket(socket, 503); return; }
    if (!route || route.path !== `${apiPrefix}/socket.io/` || req.headers.host !== origin.host || req.headers.origin !== origin.origin || !expires || req.method !== 'GET' || String(req.headers.upgrade).toLowerCase() !== 'websocket') { rejectSocket(socket); return; }
    const headers = selectedHeaders(req, ['origin', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions'], origin);
    // Engine.IO only receives an ordinary authenticated upgrade. The ticket is
    // checked at the gateway and the backend still independently verifies JWT/RBAC.
    headers.connection = 'Upgrade'; headers.upgrade = 'websocket';
    const upstream = http.request({ hostname: '127.0.0.1', port: apiPort, path: '/socket.io/' + route.query, method: 'GET', headers, timeout: 10000 });
    let upgraded = false;
    upstream.on('timeout', () => upstream.destroy());
    upstream.on('response', response => { response.resume(); rejectSocket(socket); });
    upstream.on('error', () => { if (!upgraded) rejectSocket(socket, 503); else socket.destroy(); });
    socket.once('close', () => { if (!upgraded) upstream.destroy(); });
    upstream.on('upgrade', (response, peer, remainder) => {
      if (socket.destroyed || response.statusCode !== 101) { peer.destroy(); socket.destroy(); return; }
      upgraded = true; peer.on('error', () => socket.destroy());
      const allowed = ['connection', 'upgrade', 'sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions'];
      const lines = allowed.flatMap(name => typeof response.headers[name] === 'string' ? [`${name}: ${response.headers[name]}`] : []);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (remainder.length) socket.write(remainder);
      if (head.length) peer.write(head);
      const timer = setTimeout(() => { socket.destroy(); peer.destroy(); }, Math.max(1, expires * 1000 - Date.now()));
      timer.unref();
      socket.once('close', () => { clearTimeout(timer); peer.destroy(); });
      peer.once('close', () => { clearTimeout(timer); socket.destroy(); });
      socket.pipe(peer).pipe(socket);
    });
    upstream.end();
  });
  return { server, close() { for (const socket of sockets) socket.destroy(); return new Promise(resolve => server.close(() => resolve())); } };
}
module.exports = { createHostedGateway };
