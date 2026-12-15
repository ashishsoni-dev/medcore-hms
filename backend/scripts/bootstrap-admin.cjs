// Local-only, explicit maintenance command. Password arrives through stdin, never argv or env.
const { TextDecoder } = require('node:util');

const messages = {
  mode: 'Run in explicit development mode with a piped password and no command-line arguments.',
  input:
    'Could not read the password JSON from stdin. Use the supplied PowerShell command.',
  helpers:
    'Could not load the built authentication/database helpers. Rebuild the backend.',
  password:
    'Password policy: 16 or more characters, an ASCII letter, a digit and a special character; at most 72 UTF-8 bytes, no line breaks or NUL.',
  config:
    'Could not validate the existing local database configuration. Check the configured MedCore containers and ignored environment files.',
  database:
    'Could not connect to the configured local database. Check that PostgreSQL is healthy.',
  transaction:
    'Administrator transaction failed. No password or database details logged.',
  close:
    'Could not close the database connection cleanly. The account operation may already have committed; do not reset or delete an account.',
};

// Only fixed, recognized codes are safe to print. Never print raw error text, metadata or SQL.
const safeCodes = new Set([
  'P1000',
  'P1001',
  'P1002',
  'P1010',
  'P1017',
  'P2002',
  'P2003',
  'P2004',
  'P2010',
  'P2024',
  'P2028',
  'P2034',
  '23502',
  '23503',
  '23505',
  '23514',
  '40001',
  '40P01',
  '42501',
  'ECONNREFUSED',
  'ETIMEDOUT',
]);
function safeDiagnostic(error) {
  return error && typeof error.code === 'string' && safeCodes.has(error.code)
    ? ` (${error.code})`
    : '';
}

async function readPasswordJson(stream) {
  const chunks = [];
  let raw;
  let size = 0;
  try {
    for await (const value of stream) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
      chunks.push(chunk);
      size += chunk.length;
      if (size > 1024) throw new Error('Invalid input');
    }
    raw = Buffer.concat(chunks);
    // Handles UTF-8 BOM and the final CRLF produced by Windows PowerShell.
    const input = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(raw),
    );
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'password') ||
      typeof input.password !== 'string'
    )
      throw new Error('Invalid input');
    return input;
  } finally {
    if (raw) raw.fill(0);
    for (const chunk of chunks) chunk.fill(0);
  }
}

function loadHelpers() {
  const { localConfig } = require('../prisma/local-db.cjs');
  const { createDatabaseClient } = require('../dist/database/client.js');
  const { hashPassword } = require('../dist/auth/password.js');
  const {
    bootstrapInitialAdmin,
    bootstrapPasswordValid,
    INITIAL_ADMIN_EMAIL,
  } = require('../dist/auth/bootstrap-admin.js');
  return {
    localConfig,
    createDatabaseClient,
    hashPassword,
    bootstrapInitialAdmin,
    bootstrapPasswordValid,
    INITIAL_ADMIN_EMAIL,
  };
}

async function runBootstrap({
  mode,
  argumentCount,
  stdin,
  load = loadHelpers,
  out = console.log,
  err = console.error,
}) {
  let stage = 'mode';
  let input;
  let db;
  let result;
  let email;
  try {
    if (mode !== 'development' || argumentCount !== 0 || stdin.isTTY)
      throw new Error('Invalid mode');
    stage = 'input';
    input = await readPasswordJson(stdin);
    stage = 'helpers';
    const helpers = load();
    stage = 'password';
    if (!helpers.bootstrapPasswordValid(input.password))
      throw new Error('Invalid password');
    stage = 'config';
    const connectionString = helpers.localConfig().app.toString();
    stage = 'database';
    db = helpers.createDatabaseClient(connectionString);
    await db.$connect();
    stage = 'transaction';
    // The integration test uses a longer outer transaction. Give the standalone maintenance
    // command a bounded window for bcrypt and deferred constraints on slower local machines.
    const database = {
      $transaction: (work) =>
        db.$transaction(work, { maxWait: 10000, timeout: 30000 }),
    };
    result = await helpers.bootstrapInitialAdmin(
      database,
      mode,
      input.password,
      helpers.hashPassword,
    );
    email = helpers.INITIAL_ADMIN_EMAIL;
    stage = 'close';
    await db.$disconnect();
    db = undefined;
    if (result === 'created') {
      out(`Local fictional Super Admin created: ${email}`);
      return 0;
    }
    if (result === 'already-exists') {
      out('A Super Admin already exists. No account or password was changed.');
      return 0;
    }
    err('The initial email is already used. No account was changed.');
    return 1;
  } catch (error) {
    err(
      `Administrator bootstrap [${stage}]: ${messages[stage]}${safeDiagnostic(error)}`,
    );
    return 1;
  } finally {
    if (input) input.password = '';
    if (db && stage !== 'close') {
      try {
        await db.$disconnect();
      } catch {
        /* Preserve the original, sanitized failure. */
      }
    }
  }
}

if (require.main === module) {
  runBootstrap({
    mode: process.env.NODE_ENV,
    argumentCount: process.argv.length - 2,
    stdin: process.stdin,
  })
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      console.error(
        'Administrator bootstrap failed unexpectedly. No secrets logged.',
      );
      process.exitCode = 1;
    });
}
module.exports = { readPasswordJson, runBootstrap };
