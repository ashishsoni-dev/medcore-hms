const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const {
  runBootstrap,
  readPasswordJson,
} = require('../scripts/bootstrap-admin.cjs');
const {
  bootstrapPasswordValid,
  INITIAL_ADMIN_EMAIL,
} = require('../dist/auth/bootstrap-admin.js');

const password = 'Fictional-Only-Test!19';
const input = (value) =>
  Readable.from([
    Buffer.from(JSON.stringify({ password: value }) + '\r\n', 'utf8'),
  ]);
function fixture({ stage, result = 'created' } = {}) {
  const log = [],
    calls = [];
  const sensitive = Object.assign(
    new Error(`PRIVATE ${password} postgres://private:secret@host`),
    { code: 'P2028' },
  );
  const db = {
    async $connect() {
      calls.push('connect');
      if (stage === 'database') throw sensitive;
    },
    async $disconnect() {
      calls.push('disconnect');
      if (stage === 'close') throw sensitive;
    },
    async $transaction(work, options) {
      calls.push('transaction');
      assert.deepEqual(options, { maxWait: 10000, timeout: 30000 });
      return work({});
    },
  };
  const load = () => {
    calls.push('load');
    if (stage === 'helpers') throw sensitive;
    return {
      bootstrapPasswordValid,
      INITIAL_ADMIN_EMAIL,
      localConfig() {
        calls.push('config');
        if (stage === 'config') throw sensitive;
        return { app: 'postgresql://private:secret@127.0.0.1:1234/medcore' };
      },
      createDatabaseClient() {
        calls.push('client');
        return db;
      },
      hashPassword() {
        throw new Error('Never called directly by CLI');
      },
      async bootstrapInitialAdmin(database, mode, secret) {
        assert.equal(mode, 'development');
        assert.equal(secret, password);
        return database.$transaction(async () => {
          if (stage === 'transaction') throw sensitive;
          return result;
        });
      },
    };
  };
  return {
    calls,
    log,
    execute: (overrides = {}) =>
      runBootstrap({
        mode: 'development',
        argumentCount: 0,
        stdin: input(password),
        load,
        out: (line) => log.push(line),
        err: (line) => log.push(line),
        ...overrides,
      }),
  };
}

test('CLI accepts chunked UTF-8, BOM and PowerShell CRLF; preserves the exact password', async () => {
  const bytes = Buffer.from(
    '\uFEFF' + JSON.stringify({ password: password + '\u00e9' }) + '\r\n',
    'utf8',
  );
  const split = bytes.indexOf(0xc3) + 1;
  const chunks = [
    Buffer.from(bytes.subarray(0, split)),
    Buffer.from(bytes.subarray(split)),
  ];
  assert.equal(
    (await readPasswordJson(Readable.from(chunks))).password,
    password + '\u00e9',
  );
  assert.ok(chunks.every((chunk) => chunk.every((byte) => byte === 0)));
});

test('CLI rejects malformed, oversized, non-UTF8 or unexpected payloads before loading database helpers', async () => {
  for (const bytes of [
    Buffer.from('bad'),
    Buffer.from('{"password":"a","role":"SUPER_ADMIN"}'),
    Buffer.from('{"password":1}'),
    Buffer.from('x'.repeat(1025)),
    Buffer.from([0xff]),
  ]) {
    const f = fixture();
    assert.equal(await f.execute({ stdin: Readable.from([bytes]) }), 1);
    assert.match(f.log[0], /\[input\]/);
    assert.deepEqual(f.calls, []);
  }
});

test('CLI refuses non-development mode, arguments and weak passwords before connecting', async () => {
  for (const overrides of [{ mode: 'production' }, { argumentCount: 1 }]) {
    const f = fixture();
    assert.equal(await f.execute(overrides), 1);
    assert.match(f.log[0], /\[mode\]/);
    assert.deepEqual(f.calls, []);
  }
  for (const value of [
    'TooShort1!',
    'JustLettersWithoutADigit!',
    'NoSpecialCharacter123',
    'Abcdefghijklmnop1!\n',
    'A1!' + 'x'.repeat(73),
  ]) {
    const f = fixture();
    assert.equal(await f.execute({ stdin: input(value) }), 1);
    assert.match(f.log[0], /\[password\]/);
    assert.deepEqual(f.calls, ['load']);
    assert.ok(!f.log.join(' ').includes(value));
  }
});

test('CLI connects, uses bounded transaction, and reports creation only after commit/close', async () => {
  const f = fixture();
  assert.equal(await f.execute(), 0);
  assert.deepEqual(f.calls, [
    'load',
    'config',
    'client',
    'connect',
    'transaction',
    'disconnect',
  ]);
  assert.deepEqual(f.log, [
    `Local fictional Super Admin created: ${INITIAL_ADMIN_EMAIL}`,
  ]);
});

test('CLI retains existing administrator and collision semantics', async () => {
  const existing = fixture({ result: 'already-exists' });
  assert.equal(await existing.execute(), 0);
  assert.match(existing.log[0], /No account or password was changed/);
  const conflict = fixture({ result: 'email-conflict' });
  assert.equal(await conflict.execute(), 1);
  assert.match(conflict.log[0], /No account was changed/);
});

test('CLI reports only the fixed stage and safe code, never raw error details or secret', async () => {
  for (const stage of [
    'helpers',
    'config',
    'database',
    'transaction',
    'close',
  ]) {
    const f = fixture({ stage });
    assert.equal(await f.execute(), 1);
    assert.equal(f.log.length, 1);
    assert.ok(f.log[0].includes(`[${stage}]`));
    assert.ok(f.log[0].includes('P2028'));
    assert.ok(!f.log[0].includes(password));
    assert.ok(!f.log[0].includes('postgres'));
    assert.ok(!f.log[0].includes('PRIVATE'));
    if (['database', 'transaction', 'close'].includes(stage))
      assert.ok(f.calls.includes('disconnect'));
  }
  const f = fixture();
  assert.equal(
    await f.execute({
      load: () => {
        throw Object.assign(new Error(password), { code: password });
      },
    }),
    1,
  );
  assert.ok(!f.log[0].includes(password));
});
