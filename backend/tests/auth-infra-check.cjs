// Local verification only. Use unique Redis keys and remove only those keys.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { loadAuthConfig } = require('../dist/auth/auth-env.js');
const {
  connectAuthRedis,
  rateKey,
  takeRateLimit,
} = require('../dist/auth/auth-redis.js');

async function main() {
  if (process.env.NODE_ENV === 'production')
    throw new Error('Local check cannot run in production');
  const config = loadAuthConfig('development');
  const wrongUrl = new URL(config.redisUrl);
  wrongUrl.password = '0'.repeat(64);
  await assert.rejects(async () => {
    const unexpected = await connectAuthRedis({
      ...config,
      redisUrl: wrongUrl.toString(),
    });
    unexpected.destroy();
  }, /Authentication Redis connection failed/);
  console.log('PASS incorrect Redis credentials rejected');
  const client = await connectAuthRedis(config);
  const subject = `foundation-check:${randomUUID()}`;
  const other = `foundation-check:${randomUUID()}`;
  const keys = [
    rateKey(config, 'auth', subject),
    rateKey(config, 'api', subject),
    rateKey(config, 'auth', other),
  ];
  try {
    assert.equal(await client.ping(), 'PONG');
    console.log('PASS authenticated Redis connection');
    const auth = await Promise.all(
      Array.from({ length: 102 }, () =>
        takeRateLimit(client, config, 'auth', subject),
      ),
    );
    assert.equal(auth.filter((r) => r.allowed).length, 100);
    assert.equal(auth.filter((r) => !r.allowed).length, 2);
    assert.equal(await client.get(keys[0]), '101');
    const ttl = await client.ttl(keys[0]);
    assert.ok(ttl > 0 && ttl <= 900);
    assert.ok(
      auth.every((r) => r.retryAfterSeconds > 0 && r.retryAfterSeconds <= 900),
    );
    console.log('PASS atomic auth limit: 100 allowed, later requests denied');
    const api = await Promise.all(
      Array.from({ length: 1002 }, () =>
        takeRateLimit(client, config, 'api', subject),
      ),
    );
    assert.equal(api.filter((r) => r.allowed).length, 1000);
    assert.equal(await client.get(keys[1]), '1001');
    const apiTtl = await client.ttl(keys[1]);
    assert.ok(apiTtl > 0 && apiTtl <= 60);
    assert.equal(
      (await takeRateLimit(client, config, 'auth', other)).remaining,
      99,
    );
    console.log('PASS API limit and independent subject/bucket scope');
    await client.pExpire(keys[0], 50);
    await delay(150);
    const reset = await takeRateLimit(client, config, 'auth', subject);
    assert.equal(reset.allowed, true);
    assert.equal(reset.remaining, 99);
    console.log('PASS rate window expiry resets the counter');
  } finally {
    try {
      await client.del(keys);
    } finally {
      if (client.isOpen) client.destroy();
    }
  }
  console.log(
    'Authentication infrastructure checks passed; temporary test keys removed.',
  );
}
main().catch(() => {
  // Never log raw dependency error messages, URLs, JWTs or OTPs.
  console.error(
    'Authentication infrastructure check failed. No secrets logged.',
  );
  process.exitCode = 1;
});
