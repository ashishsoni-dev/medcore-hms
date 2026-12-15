import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { ACCESS_TOKEN_SECONDS, JWT_AUDIENCE, JWT_ISSUER } from './auth-config';
import { isAuthId } from './auth-secrets';

export interface AccessClaims {
  sub: string;
  sid: string;
  jti: string;
  token_use: 'access';
  iat: number;
  exp: number;
}

/** Minimal claims; the guard must revalidate the session, account and tenant in Step 8B. */
export class AccessTokens {
  private readonly jwt: JwtService;

  constructor(secret: Buffer) {
    if (secret.length !== 32) throw new Error('Invalid JWT secret length');
    this.jwt = new JwtService({ secret: Buffer.from(secret) });
  }

  async issue(userId: string, sessionId: string): Promise<string> {
    if (!isAuthId(userId) || !isAuthId(sessionId))
      throw new Error('Invalid identity reference');
    return this.jwt.signAsync(
      { sid: sessionId, token_use: 'access' },
      {
        subject: userId,
        jwtid: randomUUID(),
        algorithm: 'HS256',
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        expiresIn: ACCESS_TOKEN_SECONDS,
      },
    );
  }

  async verify(token: unknown): Promise<AccessClaims | null> {
    if (
      typeof token !== 'string' ||
      token.length > 4096 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
    )
      return null;
    try {
      const c = await this.jwt.verifyAsync<AccessClaims>(token, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        maxAge: ACCESS_TOKEN_SECONDS,
      });
      if (
        !c ||
        c.token_use !== 'access' ||
        !isAuthId(c.sub) ||
        !isAuthId(c.sid) ||
        !isAuthId(c.jti) ||
        !Number.isSafeInteger(c.iat) ||
        !Number.isSafeInteger(c.exp) ||
        c.exp - c.iat !== ACCESS_TOKEN_SECONDS ||
        c.iat > Math.floor(Date.now() / 1000)
      )
        return null;
      return {
        sub: c.sub,
        sid: c.sid,
        jti: c.jti,
        token_use: c.token_use,
        iat: c.iat,
        exp: c.exp,
      };
    } catch {
      return null;
    }
  }
}
