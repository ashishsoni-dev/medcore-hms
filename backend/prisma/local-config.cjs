// Local configuration only; never print connection strings or credentials.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const dotenv = require('dotenv');
const backend = path.resolve(__dirname, '..');
const envPath = path.join(backend, '.env');
const infra = dotenv.parse(fs.readFileSync(path.join(backend, '..', 'infra', '.env')));
const port = infra.MEDCORE_POSTGRES_PORT;
const secret = infra.MEDCORE_POSTGRES_PASSWORD;
if (!/^\d+$/.test(port || '') || Number(port) < 1 || Number(port) > 65535 || !/^[a-f0-9]{64}$/.test(secret || '')) {
  throw new Error('Invalid local PostgreSQL configuration; preserve infra/.env and inspect locally.');
}
const ownerUrl = `postgresql://medcore:${secret}@127.0.0.1:${port}/medcore`;
if (fs.existsSync(envPath)) {
  const existing = dotenv.parse(fs.readFileSync(envPath));
  const app = new URL(existing.APP_DATABASE_URL || 'invalid:');
  if (existing.DATABASE_URL !== ownerUrl || app.protocol !== 'postgresql:' || app.hostname !== '127.0.0.1' || app.port !== port || app.pathname !== '/medcore' || app.username !== 'medcore_app' || !/^[a-f0-9]{64}$/.test(app.password)) {
    throw new Error('Existing backend/.env differs from the expected local configuration. No changes made.');
  }
  console.log('Existing local database configuration verified.');
} else {
  const appSecret = randomBytes(32).toString('hex');
  const appUrl = `postgresql://medcore_app:${appSecret}@127.0.0.1:${port}/medcore`;
  fs.writeFileSync(envPath, `DATABASE_URL=${ownerUrl}\nAPP_DATABASE_URL=${appUrl}\n`, { flag: 'wx', mode: 0o600 });
  console.log('Local database configuration created.');
}
