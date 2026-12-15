import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { CurrentUser, Role } from '@medcore/types';
import type {
  AccountDatabase,
  AuthTransaction,
  ChallengeDelivery,
} from './account-challenges';
import { AccountChallenges } from './account-challenges';
import type { AuthConfig } from './auth-config';
import { AccessTokens } from './access-token';
import { RefreshCredentials } from './refresh-credential';
import { SessionService, type SessionGrant } from './session-service';
import { hashPassword, verifyPassword } from './password';
import { normalizeEmail } from './account-input';
import { isPasswordInput } from './auth-secrets';
import { ROLES, roleGrants } from './role-grants';
import { authAudit, type AuditContext } from './auth-audit';
import {
  googleIdentity,
  googleLink,
  type GoogleIdentity,
  type GoogleLink,
} from './google-policy';

interface LockedUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  active: boolean;
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
  passwordHash: string | null;
}
interface Account {
  row: LockedUser;
  profile: CurrentUser;
}
export type AccountLogin =
  | { status: 'authenticated'; grant: SessionGrant; user: CurrentUser }
  | { status: 'verification'; delivery: ChallengeDelivery | null }
  | { status: 'invalid' };
export type AccountRefresh = { grant: SessionGrant; user: CurrentUser } | null;
export class AccountAuth {
  private readonly access: AccessTokens;
  private readonly refreshCredentials: RefreshCredentials;
  constructor(
    private readonly db: AccountDatabase,
    private readonly sessions: SessionService,
    private readonly config: AuthConfig,
    private readonly dummyHash: string,
  ) {
    this.access = new AccessTokens(config.jwtSecret);
    this.refreshCredentials = new RefreshCredentials(config.challengeSecret);
  }
  // Serialize account-changing work and live authorization against the same
  // User row. NO KEY UPDATE still conflicts with other account writers,
  // but permits KEY SHARE checks when another transaction inserts a
  // notification or audit referencing this user. Holding FOR UPDATE here
  // while waiting on a tenant lock can deadlock multi-recipient publishing.
  private async locked(
    tx: AuthTransaction,
    id: string,
  ): Promise<LockedUser | null> {
    const [row] = await tx.$queryRaw<
      LockedUser[]
    >`SELECT "id","name","email","phone","roleCode"::text AS role,"active","emailVerifiedAt","phoneVerifiedAt","passwordHash" FROM "User" WHERE "id"=${id}::uuid FOR NO KEY UPDATE`;
    return row ?? null;
  }
  private async account(
    tx: AuthTransaction,
    row: LockedUser | null,
  ): Promise<Account | null> {
    if (!row?.active || !ROLES.includes(row.role)) return null;
    const [member] = await tx.$queryRaw<
      { hospitalId: string; labApprovalAllowed: boolean }[]
    >`SELECT "hospitalId","labApprovalAllowed" FROM "HospitalMembership" WHERE "userId"=${row.id}::uuid`;
    if (row.role === 'SUPER_ADMIN' ? !!member : !member) return null;
    let patientId: string | undefined, doctorId: string | undefined;
    if (member) {
      const [hospital] = await tx.$queryRaw<
        { status: string }[]
      >`SELECT "status"::text AS status FROM "Hospital" WHERE "id"=${member.hospitalId}::uuid FOR SHARE`;
      if (hospital?.status !== 'VERIFIED') return null;
      if (row.role === 'PATIENT') {
        const [patient] = await tx.$queryRaw<
          { id: string }[]
        >`SELECT p."id" FROM "PatientAccount" a JOIN "Patient" p ON p."id"=a."patientId" AND p."hospitalId"=a."hospitalId" WHERE a."userId"=${row.id}::uuid AND a."hospitalId"=${member.hospitalId}::uuid AND p."deletedAt" IS NULL`;
        if (!patient) return null;
        patientId = patient.id;
      }
      if (row.role === 'DOCTOR') {
        const [doctor] = await tx.$queryRaw<
          { id: string }[]
        >`SELECT "id" FROM "Doctor" WHERE "userId"=${row.id}::uuid AND "hospitalId"=${member.hospitalId}::uuid AND "active"=true AND "deletedAt" IS NULL`;
        doctorId = doctor?.id;
      }
    }
    return {
      row,
      profile: {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        hospitalId: member?.hospitalId ?? null,
        active: true,
        emailVerified: !!row.emailVerifiedAt,
        phoneVerified: !!row.phoneVerifiedAt,
        permissions: roleGrants(row.role, !!member?.labApprovalAllowed),
        ...(patientId ? { patientId } : {}),
        ...(doctorId ? { doctorId } : {}),
      },
    };
  }
  private async durableActive(
    tx: AuthTransaction,
    userId: string,
    sessionId: string,
    expiresAtMs: number,
  ): Promise<boolean> {
    const [row] = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "AuthSession" WHERE "id"=${sessionId}::uuid AND "userId"=${userId}::uuid AND "revokedAt" IS NULL AND "expiresAt"=${new Date(expiresAtMs)} AND "expiresAt">clock_timestamp()`;
    return !!row;
  }
  private async markRevoked(
    tx: AuthTransaction,
    userId: string,
    sessionId: string,
    context: AuditContext,
    reuse = false,
  ) {
    if (reuse)
      await tx.$executeRaw`UPDATE "AuthSession" SET "revokedAt"=coalesce("revokedAt",clock_timestamp()),"reuseDetectedAt"=coalesce("reuseDetectedAt",clock_timestamp()),"updatedAt"=clock_timestamp() WHERE "id"=${sessionId}::uuid AND "userId"=${userId}::uuid`;
    else
      await tx.$executeRaw`UPDATE "AuthSession" SET "revokedAt"=coalesce("revokedAt",clock_timestamp()),"updatedAt"=clock_timestamp() WHERE "id"=${sessionId}::uuid AND "userId"=${userId}::uuid`;
    await authAudit(
      tx,
      context,
      userId,
      reuse ? 'AUTH_REFRESH_REUSE' : 'AUTH_SESSION_REVOKED',
      'AuthSession',
      sessionId,
      true,
    );
  }
  private async compensate(grant: SessionGrant | undefined) {
    if (grant)
      try {
        await this.sessions.revokeSession(
          grant.session.userId,
          grant.session.sessionId,
        );
      } catch {
        /* no credentials or diagnostics */
      }
  }
  // Internal transaction adapter keeps account checks, challenge changes and audit under the same User lock.
  challenges(context: AuditContext, tx?: AuthTransaction): AccountChallenges {
    const database: AccountDatabase = tx
      ? { $transaction: (work) => work(tx) }
      : this.db;
    return new AccountChallenges(
      database,
      this.config.challengeSecret,
      hashPassword,
      this.sessions,
      context,
    );
  }
  private async issueSession(
    tx: AuthTransaction,
    account: Account,
    context: AuditContext,
    action: string,
    remember: (grant: SessionGrant) => void,
  ): Promise<NonNullable<AccountRefresh>> {
    const grant = await this.sessions.create(account.row.id);
    remember(grant);
    const s = grant.session;
    await tx.$executeRaw`INSERT INTO "AuthSession" ("id","userId","deviceId","familyId","createdAt","expiresAt","lastSeenAt","updatedAt") VALUES (${s.sessionId}::uuid,${s.userId}::uuid,${s.deviceId},${s.familyId}::uuid,${new Date(s.createdAtMs)},${new Date(s.expiresAtMs)},${new Date(s.lastSeenAtMs)},clock_timestamp())`;
    await tx.$executeRaw`UPDATE "User" SET "lastLoginAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE "id"=${account.row.id}::uuid`;
    await authAudit(
      tx,
      context,
      account.row.id,
      action,
      'AuthSession',
      s.sessionId,
      true,
    );
    return { grant, user: account.profile };
  }
  private linkProof(account: Account): string {
    return createHmac('sha256', this.config.challengeSecret)
      .update(
        JSON.stringify([
          'medcore:google-link:v1',
          account.row.id,
          account.row.passwordHash,
          account.row.email,
          account.profile.role,
          account.profile.hospitalId,
        ]),
      )
      .digest('base64url');
  }
  /** Password proof is short-lived in the OAuth flow and invalidated by password, account or tenant changes. */
  async googleLinkProof(
    emailInput: unknown,
    password: unknown,
  ): Promise<GoogleLink | null> {
    const email = normalizeEmail(emailInput);
    if (!email || !isPasswordInput(password)) return null;
    return this.db.$transaction(async (tx) => {
      const [found] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT "id" FROM "User" WHERE "email"=${email}`;
      const row = found ? await this.locked(tx, found.id) : null;
      const encoded =
        row?.passwordHash &&
        /^\$2[ab]\$(?:12|13|14|15|16)\$[./A-Za-z0-9]{53}$/.test(
          row.passwordHash,
        )
          ? row.passwordHash
          : this.dummyHash;
      const matches = await verifyPassword(password, encoded);
      if (
        !row ||
        row.email !== email ||
        !row.emailVerifiedAt ||
        !row.passwordHash ||
        encoded !== row.passwordHash ||
        !matches
      )
        return null;
      const account = await this.account(tx, row);
      return account
        ? { userId: row.id, proof: this.linkProof(account) }
        : null;
    });
  }
  /** Sign in by immutable Google subject, never by email lookup. Explicit linking additionally requires current password proof. */
  async loginGoogle(
    input: GoogleIdentity,
    link: GoogleLink | null,
    context: AuditContext,
  ): Promise<AccountRefresh> {
    const identity = googleIdentity(input);
    if (!identity || (link !== null && !googleLink(link))) return null;
    let grant: SessionGrant | undefined;
    try {
      return await this.db.$transaction(async (tx) => {
        const [known] = await tx.$queryRaw<
          { userId: string }[]
        >`SELECT "userId" FROM "AuthIdentity" WHERE "provider"='GOOGLE' AND "providerSubject"=${identity.subject}`;
        const userId = link?.userId ?? known?.userId;
        if (!userId || (known && known.userId !== userId)) return null;
        const row = await this.locked(tx, userId);
        const account = await this.account(tx, row);
        if (
          !account?.profile.emailVerified ||
          account.row.email !== identity.email
        )
          return null;
        if (link) {
          if (
            !account.row.passwordHash ||
            !timingSafeEqual(
              Buffer.from(this.linkProof(account), 'base64url'),
              Buffer.from(link.proof, 'base64url'),
            )
          )
            return null;
          const inserted =
            await tx.$executeRaw`INSERT INTO "AuthIdentity" ("id","provider","providerSubject","userId","updatedAt") VALUES (${randomUUID()}::uuid,'GOOGLE',${identity.subject},${userId}::uuid,clock_timestamp()) ON CONFLICT DO NOTHING`;
          if (inserted === 1)
            await authAudit(
              tx,
              context,
              userId,
              'AUTH_GOOGLE_LINK',
              'User',
              userId,
              true,
            );
        }
        const [confirmed] = await tx.$queryRaw<
          { userId: string }[]
        >`SELECT "userId" FROM "AuthIdentity" WHERE "provider"='GOOGLE' AND "providerSubject"=${identity.subject} AND "userId"=${userId}::uuid FOR SHARE`;
        if (!confirmed) return null;
        return this.issueSession(
          tx,
          account,
          context,
          'AUTH_GOOGLE_LOGIN',
          (value) => {
            grant = value;
          },
        );
      });
    } catch (error) {
      await this.compensate(grant);
      throw error;
    }
  }
  async login(
    emailInput: unknown,
    password: unknown,
    context: AuditContext,
    allowChallenge: () => void,
  ): Promise<AccountLogin> {
    const email = normalizeEmail(emailInput);
    if (!email || !isPasswordInput(password)) return { status: 'invalid' };
    let grant: SessionGrant | undefined;
    try {
      return await this.db.$transaction<AccountLogin>(async (tx) => {
        const [found] = await tx.$queryRaw<
          { id: string }[]
        >`SELECT "id" FROM "User" WHERE "email"=${email}`;
        const row = found ? await this.locked(tx, found.id) : null;
        // Always run cost-12 comparison for a syntactically valid login, even for absent accounts.
        const encoded =
          row?.passwordHash &&
          /^\$2[ab]\$(?:12|13|14|15|16)\$[./A-Za-z0-9]{53}$/.test(
            row.passwordHash,
          )
            ? row.passwordHash
            : this.dummyHash;
        const matches = await verifyPassword(password, encoded);
        if (
          !row ||
          row.email !== email ||
          !row.passwordHash ||
          encoded !== row.passwordHash ||
          !matches
        )
          return { status: 'invalid' };
        const account = await this.account(tx, row);
        if (!account) return { status: 'invalid' };
        if (!row.emailVerifiedAt) {
          allowChallenge();
          return {
            status: 'verification',
            delivery: await this.challenges(
              context,
              tx,
            ).issueForAuthorizedAccount(row.id, 'EMAIL_VERIFICATION'),
          };
        }
        const result = await this.issueSession(
          tx,
          account,
          context,
          'AUTH_LOGIN',
          (value) => {
            grant = value;
          },
        );
        return { status: 'authenticated', ...result };
      });
    } catch (error) {
      await this.compensate(grant);
      throw error;
    }
  }
  async refresh(
    token: unknown,
    context: AuditContext,
  ): Promise<AccountRefresh> {
    const ref = this.refreshCredentials.parse(token);
    if (!ref) return null;
    let grant: SessionGrant | undefined;
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await this.locked(tx, ref.userId);
        if (!row) return null;
        const account = await this.account(tx, row);
        if (!account?.profile.emailVerified) {
          if (await this.sessions.revokeByRefresh(token))
            await this.markRevoked(tx, ref.userId, ref.sessionId, context);
          return null;
        }
        const result = await this.sessions.rotate(token);
        if (result.status === 'reuse-detected') {
          await this.markRevoked(tx, ref.userId, ref.sessionId, context, true);
          return null;
        }
        if (result.status !== 'rotated') return null;
        grant = result.grant;
        const s = grant.session;
        if (
          !(await this.durableActive(
            tx,
            ref.userId,
            ref.sessionId,
            s.expiresAtMs,
          ))
        ) {
          await this.sessions.revokeSession(ref.userId, ref.sessionId);
          return null;
        }
        await tx.$executeRaw`UPDATE "AuthSession" SET "lastSeenAt"=${new Date(s.lastSeenAtMs)},"updatedAt"=clock_timestamp() WHERE "id"=${ref.sessionId}::uuid AND "userId"=${ref.userId}::uuid`;
        await authAudit(
          tx,
          context,
          ref.userId,
          'AUTH_REFRESH',
          'AuthSession',
          ref.sessionId,
          true,
        );
        return { grant, user: account.profile };
      });
    } catch (error) {
      await this.compensate(grant);
      throw error;
    }
  }
  async authorized<T>(
    token: unknown,
    work: (tx: AuthTransaction, account: Account) => Promise<T>,
  ): Promise<T | null> {
    const claims = await this.access.verify(token);
    if (!claims) return null;
    return this.db.$transaction(async (tx) => {
      const row = await this.locked(tx, claims.sub);
      const account = await this.account(tx, row);
      if (!account?.profile.emailVerified) return null;
      const active = await this.sessions.verifyAccess(token);
      if (
        !active ||
        !(await this.durableActive(
          tx,
          claims.sub,
          claims.sid,
          active.session.expiresAtMs,
        ))
      )
        return null;
      return work(tx, account);
    });
  }
  async me(token: unknown): Promise<CurrentUser | null> {
    return this.authorized(token, async (_tx, account) => account.profile);
  }
  async logout(
    refresh: unknown,
    access: unknown,
    context: AuditContext,
  ): Promise<void> {
    const ref = this.refreshCredentials.parse(refresh);
    const claims = ref ? null : await this.access.verify(access);
    const userId = ref?.userId ?? claims?.sub;
    const sessionId = ref?.sessionId ?? claims?.sid;
    if (!userId || !sessionId) return;
    await this.db.$transaction(async (tx) => {
      if (!(await this.locked(tx, userId))) return;
      const revoked = ref
        ? await this.sessions.revokeByRefresh(refresh)
        : await this.sessions.revokeSession(userId, sessionId);
      if (revoked) await this.markRevoked(tx, userId, sessionId, context);
    });
  }
}
