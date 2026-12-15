// Local Redis/JWT integration only. Random synthetic identities; no database users,
// credentials from existing sessions, key scans, FLUSHDB or changes to other projects.
const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { loadAuthConfig } = require('../dist/auth/auth-env.js');
const { connectAuthRedis } = require('../dist/auth/auth-redis.js');
const { SessionService } = require('../dist/auth/session-service.js');
const {
  SessionStore,
  sessionEpochKey,
  sessionKey,
} = require('../dist/auth/session-store.js');
const { RefreshCredentials } = require('../dist/auth/refresh-credential.js');
const {
  REFRESH_TOKEN_SECONDS,
  ACCESS_TOKEN_SECONDS,
} = require('../dist/auth/auth-config.js');

let currentCheck = 'configuration and authenticated Redis connection';
const lifetime = REFRESH_TOKEN_SECONDS * 1000;
function check(label) {
  currentCheck = label;
}
function passed() {
  console.log(`PASS ${currentCheck}`);
}

async function main() {
  if (process.env.NODE_ENV === 'production')
    throw new Error('Local check cannot run in production');
  const config = loadAuthConfig('development');
  const client = await connectAuthRedis(config);
  const keys = new Set();
  const service = new SessionService(client, config);
  const store = new SessionStore(client, config);
  const codec = new RefreshCredentials(config.challengeSecret);
  const user = randomUUID(),
    otherUser = randomUUID();
  const create = async (id) => {
    // Epoch is tracked even if a subsequent operation throws. Session expiry
    // is bounded independently, so no untracked permanent keys can remain.
    keys.add(sessionEpochKey(id));
    const grant = await service.create(id);
    keys.add(sessionKey(id, grant.session.sessionId));
    return grant;
  };
  const active = async (grant) =>
    Boolean(await service.verifyAccess(grant.accessToken));
  try {
    assert.equal(await client.ping(), 'PONG');
    passed();
    check(
      'session issuance, seven-day expiry, digest-only storage and valid access JWT',
    );
    const a = await create(user),
      b = await create(user),
      c = await create(otherUser);
    const aKey = sessionKey(user, a.session.sessionId);
    assert.notEqual(a.session.sessionId, b.session.sessionId);
    assert.equal(a.session.expiresAtMs - a.session.createdAtMs, lifetime);
    const aTtl = await client.pTTL(aKey);
    assert.ok(aTtl > 0 && aTtl <= lifetime);
    const row = await client.hGetAll(aKey);
    assert.equal(
      row.digest,
      createHash('sha256').update(a.refreshToken).digest('hex'),
    );
    assert.ok(!JSON.stringify(row).includes(a.refreshToken));
    assert.ok(!JSON.stringify(row).includes(a.accessToken));
    const auth = await service.verifyAccess(a.accessToken);
    assert.ok(auth);
    assert.equal(auth.claims.sub, user);
    assert.equal(auth.claims.sid, a.session.sessionId);
    assert.equal(auth.claims.exp - auth.claims.iat, ACCESS_TOKEN_SECONDS);
    assert.equal(await store.findActive(otherUser, a.session.sessionId), null);
    passed();

    check(
      'refresh rotation preserves the original expiry and invalidates the old credential',
    );
    const first = await service.rotate(a.refreshToken);
    assert.equal(first.status, 'rotated');
    const a2 = first.grant;
    assert.notEqual(a2.refreshToken, a.refreshToken);
    assert.equal(a2.session.sessionId, a.session.sessionId);
    assert.equal(a2.session.generation, 2);
    assert.equal(a2.session.expiresAtMs, a.session.expiresAtMs);
    const second = await service.rotate(a2.refreshToken);
    assert.equal(second.status, 'rotated');
    const a3 = second.grant;
    assert.equal(a3.session.generation, 3);
    assert.equal(a3.session.expiresAtMs, a.session.expiresAtMs);
    assert.ok((await client.pTTL(aKey)) <= aTtl);
    assert.equal(await active(a3), true);
    assert.equal(
      (await client.hGetAll(aKey)).digest,
      createHash('sha256').update(a3.refreshToken).digest('hex'),
    );
    passed();

    check(
      'forged, wrong-key, future and unissued same-generation credentials do not revoke sessions',
    );
    const parts = a.refreshToken.split('.');
    parts[5] = randomBytes(32).toString('base64url');
    for (const token of [
      parts.join('.'),
      new RefreshCredentials(randomBytes(32)).issue(
        user,
        a.session.sessionId,
        1,
      ).token,
      codec.issue(user, a.session.sessionId, 4).token,
      codec.issue(user, a.session.sessionId, 3).token,
    ]) {
      assert.equal((await service.rotate(token)).status, 'invalid');
      assert.equal(await service.revokeByRefresh(token), false);
    }
    assert.equal(await active(a3), true);
    passed();

    check(
      'replay of a genuine retired token revokes the entire device family and all its access JWTs',
    );
    assert.deepEqual(await service.rotate(a.refreshToken), {
      status: 'reuse-detected',
      userId: user,
      sessionId: a.session.sessionId,
    });
    for (const grant of [a, a2, a3]) assert.equal(await active(grant), false);
    assert.equal((await service.rotate(a3.refreshToken)).status, 'invalid');
    assert.equal((await service.rotate(a.refreshToken)).status, 'invalid');
    const revoked = await client.hGetAll(aKey);
    assert.equal(revoked.status, 'reused');
    assert.ok(revoked.revokedAt && revoked.reuseDetectedAt);
    assert.equal(revoked.digest, undefined);
    assert.equal(await active(b), true);
    assert.equal(await active(c), true);
    passed();

    check(
      'concurrent refresh requests cannot both succeed; replay revokes the winner family',
    );
    const race = await create(user);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => service.rotate(race.refreshToken)),
    );
    assert.equal(results.filter((r) => r.status === 'rotated').length, 1);
    assert.equal(
      results.filter((r) => r.status === 'reuse-detected').length,
      1,
    );
    assert.equal(results.filter((r) => r.status === 'invalid').length, 6);
    const winner = results.find((r) => r.status === 'rotated').grant;
    assert.equal(await active(winner), false);
    assert.equal((await service.rotate(winner.refreshToken)).status, 'invalid');
    assert.equal(await active(b), true);
    passed();

    check(
      'logout by refresh or trusted session identity revokes only the selected device',
    );
    const d = await create(user);
    assert.equal(await service.revokeByRefresh(d.refreshToken), true);
    assert.equal(await service.revokeByRefresh(d.refreshToken), false);
    assert.equal(await active(d), false);
    assert.equal((await service.rotate(d.refreshToken)).status, 'invalid');
    assert.equal(
      await service.revokeSession(otherUser, b.session.sessionId),
      false,
    );
    assert.equal(await active(b), true);
    assert.equal(await service.revokeSession(user, b.session.sessionId), true);
    assert.equal(await active(b), false);
    assert.equal(await active(c), true);
    passed();

    check(
      'all-device revocation is atomic, account-scoped and old sessions never revive',
    );
    const e = await create(user),
      f = await create(user);
    await service.revokeAll(user);
    assert.equal(await active(e), false);
    assert.equal(await active(f), false);
    assert.equal((await service.rotate(e.refreshToken)).status, 'invalid');
    assert.equal(await active(c), true);
    const fresh = await create(user);
    assert.equal(await active(fresh), true);
    assert.equal(await active(e), false);
    assert.equal(await active(f), false);
    assert.equal((await service.rotate(f.refreshToken)).status, 'invalid');
    passed();

    check(
      'expired or missing Redis sessions fail closed even with a still-valid JWT',
    );
    const short = await create(user);
    await client.pExpire(sessionKey(user, short.session.sessionId), 30);
    await delay(150);
    assert.equal(await active(short), false);
    assert.equal((await service.rotate(short.refreshToken)).status, 'invalid');
    assert.equal(await active(fresh), true);
    const broken = await create(user);
    await client.hSet(
      sessionKey(user, broken.session.sessionId),
      'digest',
      'invalid',
    );
    assert.equal(await active(broken), false);
    assert.equal((await service.rotate(broken.refreshToken)).status, 'invalid');
    passed();

    check(
      'missing account epoch invalidates all affected sessions; another account remains valid',
    );
    await client.del(sessionEpochKey(user));
    assert.equal(await active(fresh), false);
    const next = await create(user);
    assert.equal(await active(next), true);
    assert.equal(await active(fresh), false);
    assert.equal(await active(c), true);
    passed();

    check(
      'Redis outage fails closed rather than trusting signed access or refresh tokens',
    );
    const disconnected = await connectAuthRedis(config);
    const unavailable = new SessionService(disconnected, config);
    disconnected.destroy();
    await assert.rejects(unavailable.verifyAccess(c.accessToken), {
      message: 'Authentication session service unavailable',
    });
    await assert.rejects(unavailable.rotate(c.refreshToken), {
      message: 'Authentication session service unavailable',
    });
    passed();
  } finally {
    try {
      if (keys.size) await client.del([...keys]);
    } finally {
      if (client.isOpen) client.destroy();
    }
  }
  console.log(
    'All session infrastructure checks passed; temporary keys removed.',
  );
}
main().catch(() => {
  console.error(
    `Session infrastructure check failed during: ${currentCheck}. No secrets logged.`,
  );
  process.exitCode = 1;
});
