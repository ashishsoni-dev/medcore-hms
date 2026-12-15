// Local-only maintenance connections. Read from the project's own ignored .env.
const path = require('node:path');
const fs = require('node:fs');
const dotenv = require('dotenv');
const { Client } = require('pg');
function localConfig() {
  const env = dotenv.parse(fs.readFileSync(path.resolve(__dirname, '..', '.env')));
  const infra = dotenv.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'infra', '.env')));
  const owner = new URL(env.DATABASE_URL);
  const app = new URL(env.APP_DATABASE_URL);
  for (const url of [owner, app]) {
    if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.port !== infra.MEDCORE_POSTGRES_PORT || url.pathname !== '/medcore' || url.search || url.hash || !/^[a-f0-9]{64}$/.test(url.password)) {
      throw new Error('Refusing a connection outside the MedCore local configuration.');
    }
  }
  if (owner.username !== 'medcore' || owner.password !== infra.MEDCORE_POSTGRES_PASSWORD || app.username !== 'medcore_app') throw new Error('Invalid local database credentials.');
  return { owner, app };
}
async function withLocalClient(action) {
  const config = localConfig();
  const client = new Client({ connectionString: config.owner.toString(), connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const result = await client.query('SELECT current_database() AS db, current_user AS username');
    if (result.rows[0].db !== 'medcore' || result.rows[0].username !== 'medcore') throw new Error('Unexpected maintenance connection.');
    return await action(client, config);
  } finally { await client.end(); }
}
function fail(error) {
  // PostgreSQL error details may contain credential-bearing SQL; print only the code.
  console.error('Local database command failed:', error.code || error.name || 'Error');
  process.exitCode = 1;
}
module.exports = { localConfig, withLocalClient, fail };
