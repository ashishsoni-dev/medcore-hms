import { AccessTokens, type AccessClaims } from './access-token';
import type { AuthConfig } from './auth-config';
import {
  SessionStore,
  type RefreshGrant,
  type SessionMetadata,
  type SessionRedis,
} from './session-store';

/** Internal grant. HTTP controllers must put refreshToken ONLY in an HttpOnly cookie. */
export interface SessionGrant extends RefreshGrant {
  accessToken: string;
}

export type SessionRotation =
  | { status: 'rotated'; grant: SessionGrant }
  | { status: 'invalid' }
  | { status: 'reuse-detected'; userId: string; sessionId: string };

export interface ActiveAccess {
  claims: AccessClaims;
  session: SessionMetadata;
}

/**
 * Session primitive for the upcoming auth controllers/guards. This is not a
 * login API or an RBAC check: callers still have to validate account status,
 * credentials, verification, role and current hospital membership in PostgreSQL.
 */
export class SessionService {
  private readonly store: SessionStore;
  private readonly access: AccessTokens;

  constructor(
    client: SessionRedis,
    config: Pick<AuthConfig, 'jwtSecret' | 'challengeSecret'>,
  ) {
    this.store = new SessionStore(client, config);
    this.access = new AccessTokens(config.jwtSecret);
  }

  private async issueAccess(grant: RefreshGrant): Promise<SessionGrant> {
    try {
      const accessToken = await this.access.issue(
        grant.session.userId,
        grant.session.sessionId,
      );
      return { ...grant, accessToken };
    } catch {
      // Never return a grant if access-token issuance fails. Best-effort
      // revocation; an undisclosed refresh token cannot be used by a client.
      try {
        await this.store.revokeSession(
          grant.session.userId,
          grant.session.sessionId,
        );
      } catch {
        // Suppress dependency details; the caller receives a sanitized failure.
      }
      throw new Error('Authentication token issuance failed');
    }
  }

  /** Trusted caller only, after identity/account validation. */
  async create(userId: string): Promise<SessionGrant> {
    return this.issueAccess(await this.store.create(userId));
  }

  /** Before returning a rotated grant, the HTTP layer must revalidate the account. */
  async rotate(refreshToken: unknown): Promise<SessionRotation> {
    const result = await this.store.rotate(refreshToken);
    if (result.status !== 'rotated') return result;
    return { status: 'rotated', grant: await this.issueAccess(result.grant) };
  }

  /** Valid JWTs are insufficient on their own: Redis must confirm a live session. */
  async verifyAccess(token: unknown): Promise<ActiveAccess | null> {
    const claims = await this.access.verify(token);
    if (!claims) return null;
    const session = await this.store.findActive(claims.sub, claims.sid);
    return session ? { claims, session } : null;
  }

  async revokeByRefresh(token: unknown): Promise<boolean> {
    return this.store.revokeByRefresh(token);
  }

  async revokeSession(userId: string, sessionId: string): Promise<boolean> {
    return this.store.revokeSession(userId, sessionId);
  }

  async revokeAll(userId: string): Promise<void> {
    return this.store.revokeAll(userId);
  }
}
