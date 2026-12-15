import { randomUUID } from 'node:crypto';
import { authAudit, type AuditContext } from './auth-audit';
import { staffRole } from '../staff/staff-policy';
import {
  auditPatientRegistration,
  patientIdentityAvailable,
} from '../patients/patient-identity';
import {
  registrationInput,
  normalizeEmail,
  normalizePhone,
} from './account-input';
import {
  challengeDigest,
  isAuthId,
  newOpaqueSecret,
  newOtp,
  passwordIssue,
  type ChallengeKind,
} from './auth-secrets';
import {
  canIssueChallenge,
  CHALLENGE_WINDOW_SECONDS,
  challengeLifetime,
  contactDigest,
  decideChallenge,
  isChallengeSecret,
  RECOVERY_RESPONSE,
  type ChallengeBudget,
  type ChallengeRow,
} from './challenge-policy';

/** Structural subset of Prisma's transaction client; all queries are parameterized. */
export interface AuthTransaction {
  $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $executeRaw(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<number>;
}
export interface AccountDatabase {
  $transaction<T>(work: (tx: AuthTransaction) => Promise<T>): Promise<T>;
}
export interface SessionRevoker {
  revokeAll(userId: string): Promise<void>;
}

/** Sensitive internal delivery envelope, NEVER a controller response or log field. */
export interface ChallengeDelivery {
  challengeId: string;
  purpose: ChallengeKind;
  contact: string;
  secret: string;
  expiresAt: Date;
}
interface Account {
  id: string;
  email: string;
  phone: string | null;
  roleCode: string;
  active: boolean;
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
  passwordHash: string | null;
  passwordChangedAt: Date | null;
}

export class AccountChallenges {
  constructor(
    private readonly db: AccountDatabase,
    private readonly key: Buffer,
    private readonly hashPassword: (password: string) => Promise<string>,
    private readonly sessions: SessionRevoker,
    private readonly audit?: AuditContext,
  ) {
    if (key.length !== 32)
      throw new Error('Invalid account challenge configuration');
  }

  private async transaction<T>(
    work: (tx: AuthTransaction) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.$transaction(work);
    } catch {
      // Do not propagate database, bcrypt or Redis diagnostics to HTTP callers.
      throw new Error('Authentication account operation failed');
    }
  }

  private async passwordHash(password: string): Promise<string> {
    try {
      const encoded = await this.hashPassword(password);
      if (!/^\$2[ab]\$12\$[./A-Za-z0-9]{53}$/.test(encoded))
        throw new Error('Invalid hash');
      return encoded;
    } catch {
      throw new Error('Authentication password hashing failed');
    }
  }

  private async now(tx: AuthTransaction): Promise<Date> {
    const [row] = await tx.$queryRaw<
      { now: Date }[]
    >`SELECT clock_timestamp() AS now`;
    return row.now;
  }

  /** Every account-changing operation (including future login/refresh) must lock User first. */
  private async lockAccount(
    tx: AuthTransaction,
    userId: string,
    invitation = false,
  ): Promise<Account | null> {
    const [user] = await tx.$queryRaw<Account[]>`
      SELECT "id", "email", "phone", "roleCode"::text AS "roleCode", "active", "emailVerifiedAt", "phoneVerifiedAt", "passwordHash", "passwordChangedAt"
      FROM "User" WHERE "id" = ${userId}::uuid FOR UPDATE
    `;
    if (!user || (invitation ? !this.invitable(user) : !user.active))
      return null;
    const membership = await tx.$queryRaw<{ hospitalId: string }[]>`
      SELECT "hospitalId" FROM "HospitalMembership" WHERE "userId" = ${userId}::uuid
    `;
    if (user.roleCode === 'SUPER_ADMIN')
      return membership.length === 0 ? user : null;
    if (membership.length !== 1) return null;
    const [hospital] = await tx.$queryRaw<{ status: string }[]>`
      SELECT "status"::text AS status FROM "Hospital" WHERE "id" = ${membership[0].hospitalId}::uuid FOR SHARE
    `;
    if (hospital?.status !== 'VERIFIED') return null;
    if (invitation && staffRole(user.roleCode)) {
      // Serialize activation with department deactivation and staff reassignment.
      const hospitalId = membership[0].hospitalId;
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${hospitalId}::text, 94672777::bigint))`;
      const [assignment] = await tx.$queryRaw<
        { unavailable: boolean }[]
      >`SELECT EXISTS (SELECT 1 FROM "StaffDepartment" s JOIN "Department" d ON d."hospitalId"=s."hospitalId" AND d."id"=s."departmentId" WHERE s."hospitalId"=${hospitalId}::uuid AND s."userId"=${userId}::uuid AND NOT d."active") AS unavailable`;
      if (!assignment || assignment.unavailable) return null;
    }
    if (user.roleCode === 'PATIENT') {
      const links = await tx.$queryRaw<{ id: string }[]>`
        SELECT p."id" FROM "PatientAccount" a JOIN "Patient" p
        ON p."hospitalId" = a."hospitalId" AND p."id" = a."patientId"
        WHERE a."userId" = ${userId}::uuid AND a."hospitalId" = ${membership[0].hospitalId}::uuid AND p."deletedAt" IS NULL
      `;
      if (links.length !== 1) return null;
    }
    return user;
  }

  private invitable(user: Account): boolean {
    // Only never-activated, explicitly provisioned administrators or staff may use an invitation.
    // Normal password recovery never enables an inactive account.
    return (
      (user.roleCode === 'HOSPITAL_ADMIN' || staffRole(user.roleCode)) &&
      !user.active &&
      !user.emailVerifiedAt &&
      user.passwordChangedAt === null &&
      !!user.passwordHash
    );
  }

  private contact(user: Account, purpose: ChallengeKind): string | null {
    if (purpose === 'STAFF_INVITATION')
      return this.invitable(user) ? normalizeEmail(user.email) : null;
    if (purpose === 'EMAIL_VERIFICATION')
      return !user.emailVerifiedAt && user.passwordHash
        ? normalizeEmail(user.email)
        : null;
    if (!user.emailVerifiedAt) return null;
    if (purpose === 'PHONE_VERIFICATION')
      return user.phoneVerifiedAt ? null : normalizePhone(user.phone);
    if (purpose === 'PASSWORD_RESET')
      return user.passwordHash ? normalizeEmail(user.email) : null;
    return null;
  }

  private async budget(
    tx: AuthTransaction,
    userId: string,
    purpose: ChallengeKind,
    now: Date,
  ): Promise<ChallengeBudget> {
    const since = new Date(now.getTime() - CHALLENGE_WINDOW_SECONDS * 1000);
    const [row] = await tx.$queryRaw<ChallengeBudget[]>`
      SELECT count(*)::int AS count, coalesce(sum("attempts"), 0)::int AS attempts, max("createdAt") AS "latestAt"
      FROM "AuthChallenge" WHERE "userId" = ${userId}::uuid AND "purpose" = ${purpose}::"ChallengePurpose" AND "createdAt" >= ${since}
    `;
    return row;
  }

  private async issue(
    tx: AuthTransaction,
    user: Account,
    purpose: ChallengeKind,
    now: Date,
  ): Promise<ChallengeDelivery | null> {
    const contact = this.contact(user, purpose);
    if (
      !contact ||
      !canIssueChallenge(await this.budget(tx, user.id, purpose, now), now)
    )
      return null;
    const challengeId = randomUUID();
    const secret =
      purpose === 'PASSWORD_RESET' || purpose === 'STAFF_INVITATION'
        ? newOpaqueSecret()
        : newOtp();
    const expiresAt = new Date(
      now.getTime() + challengeLifetime(purpose) * 1000,
    );
    // Supersession and new challenge creation share the locked account transaction.
    await tx.$executeRaw`UPDATE "AuthChallenge" SET "consumedAt" = ${now} WHERE "userId" = ${user.id}::uuid AND "purpose" = ${purpose}::"ChallengePurpose" AND "consumedAt" IS NULL`;
    await tx.$executeRaw`
      INSERT INTO "AuthChallenge" ("id", "userId", "purpose", "secretDigest", "contactDigest", "expiresAt", "createdAt")
      VALUES (${challengeId}::uuid, ${user.id}::uuid, ${purpose}::"ChallengePurpose", ${challengeDigest(this.key, purpose, challengeId, secret)}, ${contactDigest(this.key, user.id, purpose, contact)}, ${expiresAt}, ${now})
    `;
    await authAudit(
      tx,
      this.audit,
      user.id,
      `AUTH_${purpose}_ISSUED`,
      'AuthChallenge',
      challengeId,
      false,
    );
    return { challengeId, purpose, contact, secret, expiresAt };
  }

  /** Public patient registration input only; never accepts a role or existing patient ID. */
  async register(input: unknown): Promise<ChallengeDelivery | null> {
    const fields = registrationInput(input);
    if (!fields) return null;
    const hash = await this.passwordHash(fields.password);
    return this.transaction(async (tx) => {
      const [hospital] = await tx.$queryRaw<
        { status: string }[]
      >`SELECT "status"::text AS status FROM "Hospital" WHERE "id" = ${fields.hospitalId}::uuid FOR SHARE`;
      if (hospital?.status !== 'VERIFIED') return null;
      if (!(await patientIdentityAvailable(tx, fields.hospitalId, fields)))
        return null;
      const userId = randomUUID();
      const patientId = randomUUID();
      const now = await this.now(tx);
      // active denotes administratively enabled; emailVerifiedAt is independently required for login.
      const inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO "User" ("id", "name", "email", "phone", "passwordHash", "roleCode", "active", "passwordChangedAt", "updatedAt")
        VALUES (${userId}::uuid, ${fields.name}, ${fields.email}, ${fields.phone}, ${hash}, 'PATIENT', true, ${now}, ${now})
        ON CONFLICT ("email") DO NOTHING RETURNING "id"
      `;
      if (!inserted.length) return null;
      await tx.$executeRaw`INSERT INTO "HospitalMembership" ("hospitalId", "userId", "updatedAt") VALUES (${fields.hospitalId}::uuid, ${userId}::uuid, ${now})`;
      await tx.$executeRaw`
        INSERT INTO "Patient" ("id", "hospitalId", "patientNumber", "name", "dateOfBirth", "sex", "email", "phone", "updatedAt")
        VALUES (${patientId}::uuid, ${fields.hospitalId}::uuid, ${`P-${patientId}`}, ${fields.name}, ${fields.dateOfBirth}::date, ${fields.sex}, ${fields.email}, ${fields.phone}, ${now})
      `;
      await tx.$executeRaw`INSERT INTO "PatientAccount" ("id", "hospitalId", "patientId", "userId", "updatedAt") VALUES (${randomUUID()}::uuid, ${fields.hospitalId}::uuid, ${patientId}::uuid, ${userId}::uuid, ${now})`;
      const user = await this.lockAccount(tx, userId);
      const delivery =
        user && (await this.issue(tx, user, 'EMAIL_VERIFICATION', now));
      if (!delivery) throw new Error('Registration challenge unavailable'); // rolls back every insert
      await authAudit(
        tx,
        this.audit,
        userId,
        'AUTH_REGISTERED',
        'User',
        userId,
        false,
      );
      if (this.audit)
        await auditPatientRegistration(
          tx,
          fields.hospitalId,
          patientId,
          null,
          this.audit,
        );
      return delivery;
    });
  }

  /** Internal only: caller must first verify the user's password, or verified session for phone. */
  async issueForAuthorizedAccount(
    userId: unknown,
    purpose: 'EMAIL_VERIFICATION' | 'PHONE_VERIFICATION',
  ): Promise<ChallengeDelivery | null> {
    if (
      !isAuthId(userId) ||
      (purpose !== 'EMAIL_VERIFICATION' && purpose !== 'PHONE_VERIFICATION')
    )
      return null;
    return this.transaction(async (tx) => {
      const user = await this.lockAccount(tx, userId);
      return user ? this.issue(tx, user, purpose, await this.now(tx)) : null;
    });
  }

  /** Internal only: authorized provisioning has authorized and locked the target account.
   * Uses the caller's transaction when constructed by AccountAuth.challenges(context, tx). */
  async issueStaffInvitation(
    userId: unknown,
  ): Promise<ChallengeDelivery | null> {
    if (!isAuthId(userId)) return null;
    return this.transaction(async (tx) => {
      const user = await this.lockAccount(tx, userId, true);
      return user
        ? this.issue(tx, user, 'STAFF_INVITATION', await this.now(tx))
        : null;
    });
  }

  /** Internal recovery delivery; public response must ALWAYS contain only the generic message. */
  async forgotPassword(
    emailInput: unknown,
  ): Promise<{ message: string; delivery: ChallengeDelivery | null }> {
    const email = normalizeEmail(emailInput);
    const delivery = email
      ? await this.transaction(async (tx) => {
          const [row] = await tx.$queryRaw<
            { id: string }[]
          >`SELECT "id" FROM "User" WHERE "email" = ${email}`;
          const user = row && (await this.lockAccount(tx, row.id));
          return user && user.email === email
            ? this.issue(tx, user, 'PASSWORD_RESET', await this.now(tx))
            : null;
        })
      : null;
    return { message: RECOVERY_RESPONSE, delivery };
  }

  private async challengeAccount(
    tx: AuthTransaction,
    challengeId: string,
    purpose: ChallengeKind,
    requiredUserId?: string,
  ): Promise<{
    user: Account;
    row: ChallengeRow;
    now: Date;
    contact: string;
  } | null> {
    const [owner] = await tx.$queryRaw<
      { userId: string }[]
    >`SELECT "userId" FROM "AuthChallenge" WHERE "id" = ${challengeId}::uuid AND "purpose" = ${purpose}::"ChallengePurpose"`;
    if (!owner || (requiredUserId && owner.userId !== requiredUserId))
      return null;
    const user = await this.lockAccount(
      tx,
      owner.userId,
      purpose === 'STAFF_INVITATION',
    );
    if (!user) return null;
    const contact = this.contact(user, purpose);
    if (!contact) return null;
    // Read again after locking User: competing consumes/resends have committed or rolled back.
    const [row] = await tx.$queryRaw<
      ChallengeRow[]
    >`SELECT "id", "userId", "purpose"::text AS purpose, "secretDigest", "contactDigest", "expiresAt", "consumedAt", "attempts", "createdAt" FROM "AuthChallenge" WHERE "id" = ${challengeId}::uuid AND "userId" = ${user.id}::uuid AND "purpose" = ${purpose}::"ChallengePurpose" FOR UPDATE`;
    if (!row) return null;
    return { user, row, now: await this.now(tx), contact };
  }

  /** Possession of the current opaque challenge ID authorizes resend; phone additionally requires the current verified session. */
  async resend(
    challengeId: unknown,
    purpose: 'EMAIL_VERIFICATION' | 'PHONE_VERIFICATION',
    authorizedUserId?: string,
  ): Promise<ChallengeDelivery | null> {
    if (
      !isAuthId(challengeId) ||
      (purpose !== 'EMAIL_VERIFICATION' && purpose !== 'PHONE_VERIFICATION') ||
      (purpose === 'PHONE_VERIFICATION' && !isAuthId(authorizedUserId))
    )
      return null;
    return this.transaction(async (tx) => {
      const bound = await this.challengeAccount(
        tx,
        challengeId,
        purpose,
        authorizedUserId,
      );
      if (
        !bound ||
        bound.row.consumedAt ||
        bound.row.expiresAt <= bound.now ||
        bound.row.contactDigest !==
          contactDigest(this.key, bound.user.id, purpose, bound.contact)
      )
        return null;
      return this.issue(tx, bound.user, purpose, bound.now);
    });
  }

  private async consume(
    tx: AuthTransaction,
    challengeId: string,
    purpose: ChallengeKind,
    secret: string,
    requiredUserId?: string,
  ): Promise<{ user: Account; now: Date } | null> {
    const bound = await this.challengeAccount(
      tx,
      challengeId,
      purpose,
      requiredUserId,
    );
    if (!bound) return null;
    const budget = await this.budget(tx, bound.user.id, purpose, bound.now);
    const decision = decideChallenge(
      bound.row,
      this.key,
      bound.user.id,
      purpose,
      bound.contact,
      secret,
      bound.now,
      budget.attempts,
    );
    if (decision === 'wrong') {
      // Return normally so the failed attempt is committed, not rolled back.
      await tx.$executeRaw`UPDATE "AuthChallenge" SET "attempts" = "attempts" + 1 WHERE "id" = ${challengeId}::uuid`;
      await authAudit(
        tx,
        this.audit,
        bound.user.id,
        `AUTH_${purpose}_FAILED_ATTEMPT`,
        'AuthChallenge',
        challengeId,
        false,
      );
    }
    if (decision !== 'consume') return null;
    await tx.$executeRaw`UPDATE "AuthChallenge" SET "consumedAt" = ${bound.now} WHERE "id" = ${challengeId}::uuid`;
    await authAudit(
      tx,
      this.audit,
      bound.user.id,
      `AUTH_${purpose}_CONSUMED`,
      'AuthChallenge',
      challengeId,
      true,
    );
    return { user: bound.user, now: bound.now };
  }

  async verifyEmail(challengeId: unknown, otp: unknown): Promise<boolean> {
    if (!isAuthId(challengeId) || !isChallengeSecret('EMAIL_VERIFICATION', otp))
      return false;
    return this.transaction(async (tx) => {
      const result = await this.consume(
        tx,
        challengeId,
        'EMAIL_VERIFICATION',
        otp,
      );
      if (!result) return false;
      await tx.$executeRaw`UPDATE "User" SET "emailVerifiedAt" = ${result.now}, "updatedAt" = ${result.now} WHERE "id" = ${result.user.id}::uuid`;
      return true;
    });
  }

  async verifyPhone(
    userId: unknown,
    challengeId: unknown,
    otp: unknown,
  ): Promise<boolean> {
    if (
      !isAuthId(userId) ||
      !isAuthId(challengeId) ||
      !isChallengeSecret('PHONE_VERIFICATION', otp)
    )
      return false;
    return this.transaction(async (tx) => {
      const result = await this.consume(
        tx,
        challengeId,
        'PHONE_VERIFICATION',
        otp,
        userId,
      );
      if (!result) return false;
      await tx.$executeRaw`UPDATE "User" SET "phoneVerifiedAt" = ${result.now}, "updatedAt" = ${result.now} WHERE "id" = ${result.user.id}::uuid`;
      return true;
    });
  }

  async resetPassword(
    challengeId: unknown,
    token: unknown,
    password: unknown,
  ): Promise<boolean> {
    if (
      !isAuthId(challengeId) ||
      !isChallengeSecret('PASSWORD_RESET', token) ||
      typeof password !== 'string' ||
      passwordIssue(password)
    )
      return false;
    const hash = await this.passwordHash(password);
    return this.transaction(async (tx) => {
      const reset = await this.consume(
        tx,
        challengeId,
        'PASSWORD_RESET',
        token,
      );
      const result =
        reset ??
        (await this.consume(tx, challengeId, 'STAFF_INVITATION', token));
      if (!result) return false;
      // The User lock must also surround future login/refresh session creation. Revoke before
      // commit: a Redis failure rolls back the password and challenge; a DB failure may log out
      // devices but cannot leave the changed password with live old sessions.
      await this.sessions.revokeAll(result.user.id);
      if (reset) {
        await tx.$executeRaw`UPDATE "User" SET "passwordHash" = ${hash}, "passwordChangedAt" = ${result.now}, "updatedAt" = ${result.now} WHERE "id" = ${result.user.id}::uuid`;
      } else {
        await tx.$executeRaw`UPDATE "User" SET "passwordHash" = ${hash}, "passwordChangedAt" = ${result.now}, "emailVerifiedAt" = ${result.now}, "active" = true, "updatedAt" = ${result.now} WHERE "id" = ${result.user.id}::uuid`;
        await authAudit(
          tx,
          this.audit,
          result.user.id,
          result.user.roleCode === 'HOSPITAL_ADMIN'
            ? 'HOSPITAL_ADMIN_ACTIVATED'
            : 'STAFF_ACTIVATED',
          'User',
          result.user.id,
          true,
        );
      }
      await tx.$executeRaw`UPDATE "AuthSession" SET "revokedAt" = ${result.now}, "updatedAt" = ${result.now} WHERE "userId" = ${result.user.id}::uuid AND "revokedAt" IS NULL`;
      return true;
    });
  }
}
