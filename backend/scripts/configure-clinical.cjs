// Local-only, idempotent configuration. Never print or replace an existing key.
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { randomBytes } = require('node:crypto');
const { parseEnv } = require('node:util');
try {
  if (process.env.NODE_ENV && process.env.NODE_ENV !== 'development')
    throw new Error('Local configuration only');
  const path = resolve(__dirname, '../.env.clinical');
  const auth = parseEnv(
    readFileSync(resolve(__dirname, '../.env.auth'), 'utf8'),
  );
  const existing = existsSync(path);
  const key = existing
    ? parseEnv(readFileSync(path, 'utf8')).MEDCORE_CLINICAL_KEY
    : randomBytes(32).toString('hex');
  if (
    !/^[0-9a-f]{64}$/.test(key || '') ||
    new Set(key.match(/../g)).size < 8 ||
    [
      auth.AUTH_JWT_SECRET,
      auth.AUTH_CHALLENGE_SECRET,
      auth.AUTH_CSRF_SECRET,
    ].includes(key) ||
    (process.env.MEDCORE_CLINICAL_KEY !== undefined &&
      process.env.MEDCORE_CLINICAL_KEY !== key)
  )
    throw new Error('Invalid or conflicting key');
  if (!existing)
    writeFileSync(path, `MEDCORE_CLINICAL_KEY=${key}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
  console.log(
    existing
      ? 'Existing local clinical key verified.'
      : 'Local clinical key created. Preserve backend/.env.clinical securely.',
  );
} catch {
  console.error(
    'Clinical configuration failed. Preserve existing configuration; no key printed.',
  );
  process.exitCode = 1;
}
