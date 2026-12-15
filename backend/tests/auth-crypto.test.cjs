const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const bcrypt = require('bcrypt');
const { JwtService } = require('@nestjs/jwt');
const { hashPassword, verifyPassword } = require('../dist/auth/password.js');
const { AccessTokens } = require('../dist/auth/access-token.js');
const {
  JWT_ISSUER,
  JWT_AUDIENCE,
  ACCESS_TOKEN_SECONDS,
} = require('../dist/auth/auth-config.js');

test('real bcrypt cost 12, distinct salts and exact password verification', async () => {
  const password = 'Fictional!123';
  const one = await hashPassword(password);
  const two = await hashPassword(password);
  assert.equal(bcrypt.getRounds(one), 12);
  assert.equal(bcrypt.getRounds(two), 12);
  assert.notEqual(one, two);
  assert.equal(await verifyPassword(password, one), true);
  assert.equal(await verifyPassword(password + ' ', one), false);
  assert.equal(await verifyPassword('Fictional!124', one), false);
  assert.equal(await verifyPassword('A1!' + 'a'.repeat(70), one), false);
  assert.equal(await verifyPassword(password, 'invalid'), false);
  const weak = await bcrypt.hash(password, 4);
  assert.equal(await verifyPassword(password, weak), false);
  await assert.rejects(hashPassword('weak'));
});

test('real signed JWT contains only minimal identity/session claims and expires after 15 minutes', async () => {
  const key = randomBytes(32);
  const jwt = new AccessTokens(key);
  const user = randomUUID(),
    session = randomUUID();
  const token = await jwt.issue(user, session);
  const claims = await jwt.verify(token);
  assert.ok(claims);
  assert.equal(claims.sub, user);
  assert.equal(claims.sid, session);
  assert.equal(claims.exp - claims.iat, ACCESS_TOKEN_SECONDS);
  assert.equal(claims.token_use, 'access');
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
  assert.deepEqual(
    Object.keys(payload).sort(),
    ['aud', 'exp', 'iat', 'iss', 'jti', 'sid', 'sub', 'token_use'].sort(),
  );
  assert.notEqual(
    (await jwt.verify(await jwt.issue(user, session))).jti,
    claims.jti,
  );
  await assert.rejects(jwt.issue('invalid', session));
});

test('JWT verification rejects tampering, wrong secret, issuer, audience, algorithm, purpose and expiry', async () => {
  const key = randomBytes(32);
  const tokens = new AccessTokens(key);
  const signer = new JwtService({ secret: key });
  const sub = randomUUID(),
    sid = randomUUID(),
    jti = randomUUID();
  const payload = { sub, sid, jti, token_use: 'access' };
  const opts = {
    algorithm: 'HS256',
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    expiresIn: 900,
  };
  const token = await tokens.issue(sub, sid);
  const [header, , signature] = token.split('.');
  const tampered = `${header}.${Buffer.from(JSON.stringify({ ...payload, sid: randomUUID() })).toString('base64url')}.${signature}`;
  assert.equal(await tokens.verify(tampered), null);
  assert.equal(await new AccessTokens(randomBytes(32)).verify(token), null);
  for (const options of [
    { issuer: 'other' },
    { audience: 'other' },
    { algorithm: 'HS384' },
    { expiresIn: 901 },
    { expiresIn: -1 },
  ]) {
    assert.equal(
      await tokens.verify(
        await signer.signAsync(payload, { ...opts, ...options }),
      ),
      null,
    );
  }
  assert.equal(
    await tokens.verify(
      await signer.signAsync({ ...payload, token_use: 'refresh' }, opts),
    ),
    null,
  );
  assert.equal(
    await tokens.verify(
      await signer.signAsync({ ...payload, sid: 'not-a-uuid' }, opts),
    ),
    null,
  );
  assert.equal(
    await tokens.verify(
      await signer.signAsync(
        { ...payload, iat: Math.floor(Date.now() / 1000) + 60 },
        opts,
      ),
    ),
    null,
  );
  assert.equal(await tokens.verify(null), null);
  assert.equal(await tokens.verify('A'.repeat(4097)), null);
});
