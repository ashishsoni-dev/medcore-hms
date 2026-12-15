// Generate local-only authentication credentials without changing backend/.env or infra/.env.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { parseEnv } = require('node:util');

function main() {
  const backend = path.resolve(__dirname, '..');
  if (process.env.NODE_ENV === 'production')
    throw new Error('Local configuration cannot run in production.');
  const infra = parseEnv(
    fs.readFileSync(path.join(backend, '..', 'infra', '.env'), 'utf8'),
  );
  const port = infra.MEDCORE_REDIS_PORT;
  const password = infra.MEDCORE_REDIS_PASSWORD;
  if (
    !/^\d+$/.test(port || '') ||
    Number(port) < 1 ||
    Number(port) > 65535 ||
    !/^[0-9a-f]{64}$/.test(password || '')
  ) {
    throw new Error('Invalid MedCore Redis settings. Preserve infra/.env.');
  }
  const file = path.join(backend, '.env.auth');
  const redis = `redis://:${password}@127.0.0.1:${Number(port)}/0`;
  const origin = 'http://127.0.0.1:3000';
  const names = [
    'AUTH_JWT_SECRET',
    'AUTH_CHALLENGE_SECRET',
    'AUTH_CSRF_SECRET',
  ];
  if (fs.existsSync(file)) {
    const current = parseEnv(fs.readFileSync(file, 'utf8'));
    const secrets = names.map((name) => current[name]);
    if (
      secrets.some(
        (s) =>
          !/^[0-9a-f]{64}$/.test(s || '') || new Set(s.match(/../g)).size < 8,
      ) ||
      new Set(secrets).size !== names.length ||
      current.AUTH_REDIS_URL !== redis ||
      current.AUTH_ALLOWED_ORIGIN !== origin
    ) {
      throw new Error(
        'Existing .env.auth does not match the expected local settings. No changes made.',
      );
    }
    for (const key of [...names, 'AUTH_REDIS_URL', 'AUTH_ALLOWED_ORIGIN']) {
      if (process.env[key] !== undefined && process.env[key] !== current[key])
        throw new Error('Conflicting inherited auth settings.');
    }
    console.log('Existing local authentication configuration verified.');
    return;
  }
  if (
    [...names, 'AUTH_REDIS_URL', 'AUTH_ALLOWED_ORIGIN'].some(
      (key) => process.env[key] !== undefined,
    )
  ) {
    throw new Error(
      'Inherited authentication settings present. No local file created.',
    );
  }
  const lines = [
    ...names.map((name) => `${name}=${randomBytes(32).toString('hex')}`),
    `AUTH_REDIS_URL=${redis}`,
    `AUTH_ALLOWED_ORIGIN=${origin}`,
  ];
  fs.writeFileSync(file, `${lines.join('\n')}\n`, { flag: 'wx', mode: 0o600 });
  console.log('Local authentication configuration created.');
}

try {
  main();
} catch {
  console.error(
    'Auth configuration failed. Check MedCore local settings without printing secrets.',
  );
  process.exitCode = 1;
}
