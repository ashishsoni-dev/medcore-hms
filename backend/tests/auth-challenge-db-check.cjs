// Runs against the restricted local application role; all fixture changes are rolled back.
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { localConfig } = require('../prisma/local-db.cjs');
const { createDatabaseClient } = require('../dist/database/client.js');
const { AccountChallenges } = require('../dist/auth/account-challenges.js');
const { hashPassword, verifyPassword } = require('../dist/auth/password.js');
const { RECOVERY_RESPONSE } = require('../dist/auth/challenge-policy.js');
const rollback = new Error('intentional rollback');

async function main() {
  const config = localConfig();
  const db = createDatabaseClient(config.app.toString());
  const hospitalId = randomUUID();
  const pendingId = randomUUID();
  const email = `${randomUUID()}@example.invalid`;
  const password = 'Fictional-test9!';
  const newPassword = 'Fictional-new8!';
  const key = randomBytes(32);
  let stage = 'connect';
  try {
    await db.$transaction(
      async (tx) => {
        const [connection] =
          await tx.$queryRaw`SELECT current_user AS username, current_database() AS db`;
        assert.ok(
          connection.username === 'medcore_app' && connection.db === 'medcore',
        );
        await tx.$executeRaw`INSERT INTO "Hospital" ("id", "name", "status", "updatedAt") VALUES (${hospitalId}::uuid, 'Fictional auth integration hospital', 'VERIFIED', now()), (${pendingId}::uuid, 'Fictional pending hospital', 'PENDING', now())`;
        // Each service transaction gets a savepoint; the outer test transaction always rolls back.
        const database = {
          async $transaction(work) {
            await tx.$executeRaw`SAVEPOINT auth_check`;
            try {
              const result = await work(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT auth_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT auth_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT auth_check`;
              throw error;
            }
          },
        };
        let revokeCount = 0;
        let failRevoke = false;
        let userId;
        const service = new AccountChallenges(database, key, hashPassword, {
          async revokeAll(id) {
            assert.ok(id === userId);
            if (failRevoke) throw new Error('simulated Redis failure');
            revokeCount++;
          },
        });
        const input = {
          name: 'Fictional Auth Test',
          email,
          phone: '+12025550100',
          hospitalId,
          dateOfBirth: '2000-01-01',
          sex: 'unknown',
          password,
          consent: true,
        };
        stage = 'registration';
        assert.equal(
          await service.register({ ...input, hospitalId: pendingId }),
          null,
        );
        assert.equal(
          await service.register({ ...input, roleCode: 'DOCTOR' }),
          null,
        );
        const delivery = await service.register(input);
        assert.ok(delivery && delivery.purpose === 'EMAIL_VERIFICATION');
        assert.equal(await service.register(input), null);
        const rows = await tx.$queryRaw`
        SELECT u."id", u."roleCode"::text AS role, u."active", u."emailVerifiedAt", u."passwordHash", m."hospitalId", p."email" AS "patientEmail"
        FROM "User" u JOIN "HospitalMembership" m ON m."userId"=u."id"
        JOIN "PatientAccount" a ON a."userId"=u."id" AND a."hospitalId"=m."hospitalId"
        JOIN "Patient" p ON p."id"=a."patientId" AND p."hospitalId"=a."hospitalId" WHERE u."email"=${email}
      `;
        assert.equal(rows.length, 1);
        userId = rows[0].id;
        assert.ok(
          rows[0].role === 'PATIENT' &&
            rows[0].active &&
            rows[0].emailVerifiedAt === null &&
            rows[0].hospitalId === hospitalId &&
            rows[0].patientEmail === email,
        );
        assert.ok(await verifyPassword(password, rows[0].passwordHash));
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
        console.log(
          'PASS atomic patient registration, duplicate prevention, verified hospital and schema constraints',
        );

        stage = 'email verification';
        const [stored] =
          await tx.$queryRaw`SELECT "secretDigest", "contactDigest" FROM "AuthChallenge" WHERE "id"=${delivery.challengeId}::uuid`;
        assert.ok(
          stored.secretDigest !== delivery.secret &&
            /^[a-f0-9]{64}$/.test(stored.secretDigest) &&
            /^[a-f0-9]{64}$/.test(stored.contactDigest),
        );
        assert.equal(
          await service.resend(delivery.challengeId, 'EMAIL_VERIFICATION'),
          null,
        );
        const wrong = delivery.secret === '000000' ? '111111' : '000000';
        for (let i = 0; i < 2; i++)
          assert.equal(
            await service.verifyEmail(delivery.challengeId, wrong),
            false,
          );
        await tx.$executeRaw`UPDATE "AuthChallenge" SET "createdAt"=now()-interval '61 seconds' WHERE "id"=${delivery.challengeId}::uuid`;
        const replacement = await service.resend(
          delivery.challengeId,
          'EMAIL_VERIFICATION',
        );
        assert.ok(
          replacement && replacement.challengeId !== delivery.challengeId,
        );
        assert.equal(
          await service.verifyEmail(delivery.challengeId, delivery.secret),
          false,
        );
        const wrongReplacement =
          replacement.secret === '000000' ? '111111' : '000000';
        for (let i = 0; i < 3; i++)
          assert.equal(
            await service.verifyEmail(
              replacement.challengeId,
              wrongReplacement,
            ),
            false,
          );
        assert.equal(
          await service.verifyEmail(
            replacement.challengeId,
            replacement.secret,
          ),
          false,
        );
        const [blocked] =
          await tx.$queryRaw`SELECT sum("attempts")::int AS attempts FROM "AuthChallenge" WHERE "userId"=${userId}::uuid AND "purpose"='EMAIL_VERIFICATION'`;
        assert.ok(blocked.attempts === 5);
        // Move only synthetic challenges outside the rolling window to exercise fresh issuance.
        await tx.$executeRaw`UPDATE "AuthChallenge" SET "createdAt"=now()-interval '16 minutes', "expiresAt"=now()-interval '6 minutes' WHERE "userId"=${userId}::uuid AND "purpose"='EMAIL_VERIFICATION'`;
        const second = await service.issueForAuthorizedAccount(
          userId,
          'EMAIL_VERIFICATION',
        );
        assert.ok(second);
        assert.equal(
          await service.verifyEmail(
            replacement.challengeId,
            replacement.secret,
          ),
          false,
        );
        assert.equal(
          await service.verifyEmail(second.challengeId, second.secret),
          true,
        );
        assert.equal(
          await service.verifyEmail(second.challengeId, second.secret),
          false,
        );
        console.log(
          'PASS digest-only challenges, resend supersession, shared five-attempt limit, expiry and single-use verification',
        );

        stage = 'phone verification';
        const phone = await service.issueForAuthorizedAccount(
          userId,
          'PHONE_VERIFICATION',
        );
        assert.ok(phone);
        assert.equal(
          await service.verifyPhone(
            randomUUID(),
            phone.challengeId,
            phone.secret,
          ),
          false,
        );
        assert.equal(
          await service.verifyEmail(phone.challengeId, phone.secret),
          false,
        );
        assert.equal(
          await service.verifyPhone(userId, phone.challengeId, phone.secret),
          true,
        );
        assert.equal(
          await service.verifyPhone(userId, phone.challengeId, phone.secret),
          false,
        );
        console.log(
          'PASS phone challenge is bound to the verified account and purpose',
        );

        stage = 'recovery';
        const known = await service.forgotPassword(email);
        const unknown = await service.forgotPassword(
          `${randomUUID()}@example.invalid`,
        );
        assert.ok(
          known.message === RECOVERY_RESPONSE &&
            unknown.message === RECOVERY_RESPONSE &&
            unknown.delivery === null &&
            known.delivery,
        );
        const reset = known.delivery;
        assert.equal(
          await service.resetPassword(
            reset.challengeId,
            newOpaque(),
            newPassword,
          ),
          false,
        );
        failRevoke = true;
        await assert.rejects(
          service.resetPassword(reset.challengeId, reset.secret, newPassword),
          { message: 'Authentication account operation failed' },
        );
        const [before] =
          await tx.$queryRaw`SELECT u."passwordHash", c."consumedAt" FROM "User" u JOIN "AuthChallenge" c ON c."userId"=u."id" WHERE c."id"=${reset.challengeId}::uuid`;
        assert.ok(
          before.consumedAt === null &&
            (await verifyPassword(password, before.passwordHash)),
        );
        failRevoke = false;
        assert.equal(
          await service.resetPassword(
            reset.challengeId,
            reset.secret,
            newPassword,
          ),
          true,
        );
        assert.equal(
          await service.resetPassword(
            reset.challengeId,
            reset.secret,
            newPassword,
          ),
          false,
        );
        const [after] =
          await tx.$queryRaw`SELECT "passwordHash" FROM "User" WHERE "id"=${userId}::uuid`;
        assert.ok(
          revokeCount === 1 &&
            (await verifyPassword(newPassword, after.passwordHash)) &&
            !(await verifyPassword(password, after.passwordHash)),
        );
        console.log(
          'PASS generic recovery, one-time reset and rollback on simulated revocation failure',
        );

        stage = 'disabled account';
        await tx.$executeRaw`UPDATE "User" SET "active"=false WHERE "id"=${userId}::uuid`;
        assert.equal((await service.forgotPassword(email)).delivery, null);
        assert.equal(
          await service.issueForAuthorizedAccount(userId, 'PHONE_VERIFICATION'),
          null,
        );
        console.log(
          'PASS disabled account cannot receive or complete a new challenge',
        );
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        throw rollback;
      },
      { timeout: 60000 },
    );
    throw new Error('Expected rollback');
  } catch (error) {
    if (error !== rollback)
      throw new Error(`Challenge database check failed at ${stage}`);
    const [remaining] =
      await db.$queryRaw`SELECT count(*)::int AS count FROM "Hospital" WHERE "id" IN (${hospitalId}::uuid, ${pendingId}::uuid)`;
    assert.ok(remaining.count === 0);
    console.log(
      'All challenge database checks passed; all temporary fixture rows rolled back.',
    );
  } finally {
    await db.$disconnect();
  }
}
function newOpaque() {
  return randomBytes(32).toString('base64url');
}
main().catch((error) => {
  console.error(
    error.message.startsWith('Challenge database check failed at ')
      ? error.message
      : 'Challenge database check failed. No secrets logged.',
  );
  process.exitCode = 1;
});
