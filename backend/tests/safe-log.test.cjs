const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { logServiceFailure, observeHttpFailure } = require('../dist/observability/safe-log.js');

function capture(t) {
  const lines = [];
  t.mock.method(console, 'error', (...args) => lines.push(args));
  return lines;
}
function parse(args, expected) {
  assert.equal(args.length, 1);
  const { timestamp, ...entry } = JSON.parse(args[0]);
  assert.equal(new Date(timestamp).toISOString(), timestamp);
  assert.deepEqual(entry, { level: 'error', ...expected });
}
function response(statusCode = 200) {
  return Object.assign(new EventEmitter(), { statusCode });
}
test('operational logs accept only fixed event names and never serialize arbitrary fields', t => {
  const lines = capture(t);
  logServiceFailure('API_STARTUP_FAILED', { password: 'FictionalSecret9!' });
  for (const invalid of ['UNKNOWN', 'API_STARTUP_FAILED\nsecret', { token: 'fictional' }, null, '__proto__']) logServiceFailure(invalid);
  assert.equal(lines.length, 1);
  parse(lines[0], { event: 'API_STARTUP_FAILED' });
});
test('HTTP failure logs only the final 5xx status and server-generated request correlation', t => {
  const lines = capture(t), res = response(), requestId = randomUUID();
  res.body = { otp: '123456', clinicalNote: 'Fictional note' };
  observeHttpFailure(res, requestId);
  assert.equal(lines.length, 0);
  res.statusCode = 503;
  res.emit('finish');
  res.emit('finish');
  assert.equal(lines.length, 1);
  parse(lines[0], { event: 'HTTP_SERVER_ERROR', requestId, status: 503 });
});
test('ordinary responses, invalid statuses and invalid correlation IDs produce no error record', t => {
  const lines = capture(t);
  for (const status of [200, 302, 400, 401, 403, 429, 499, 600, 501.5, '503']) {
    const res = response(status);
    observeHttpFailure(res, randomUUID());
    res.emit('finish');
  }
  for (const id of ['secret', randomUUID() + '\n', { email: 'fictional@example.invalid' }, undefined]) {
    const res = response(503);
    observeHttpFailure(res, id);
    res.emit('finish');
  }
  assert.equal(lines.length, 0);
});
test('a diagnostic sink failure does not interrupt request completion or worker error handling', t => {
  t.mock.method(console, 'error', () => { throw new Error('unavailable'); });
  assert.doesNotThrow(() => logServiceFailure('DELIVERY_SCAN_FAILED'));
  const res = response(500);
  observeHttpFailure(res, randomUUID());
  assert.doesNotThrow(() => res.emit('finish'));
});
