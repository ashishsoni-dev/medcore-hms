import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isAuthId, isOpaqueSecret, newOpaqueSecret } from './auth-secrets';

export const MAX_REFRESH_GENERATION = 2_147_483_647;

export interface RefreshReference {
  userId: string;
  sessionId: string;
  generation: number;
  digest: string;
}

interface IssuedRefresh {
  token: string;
  reference: RefreshReference;
}

function validGeneration(value: number): boolean {
  return (
    Number.isSafeInteger(value) && value >= 1 && value <= MAX_REFRESH_GENERATION
  );
}

/**
 * Internal opaque refresh credential, not an access JWT. The MAC authenticates
 * its generation and identity before Redis can revoke a family for replay.
 * The random nonce and entire credential are never stored in Redis.
 */
export class RefreshCredentials {
  private readonly key: Buffer;

  constructor(challengeSecret: Buffer) {
    if (challengeSecret.length !== 32)
      throw new Error('Invalid refresh signing configuration');
    // Domain-separated key; no changes to the existing generated local secrets.
    this.key = createHmac('sha256', challengeSecret)
      .update('medcore:refresh-signing-key:v1')
      .digest();
  }

  private tag(body: string): Buffer {
    return createHmac('sha256', this.key).update(body).digest();
  }

  issue(userId: string, sessionId: string, generation: number): IssuedRefresh {
    if (
      !isAuthId(userId) ||
      !isAuthId(sessionId) ||
      !validGeneration(generation)
    ) {
      throw new Error('Invalid refresh reference');
    }
    const body = `r1.${userId}.${sessionId}.${generation}.${newOpaqueSecret()}`;
    const token = `${body}.${this.tag(body).toString('base64url')}`;
    return {
      token,
      reference: {
        userId,
        sessionId,
        generation,
        digest: createHash('sha256').update(token).digest('hex'),
      },
    };
  }

  parse(token: unknown): RefreshReference | null {
    if (typeof token !== 'string' || token.length > 200) return null;
    const parts = token.split('.');
    if (parts.length !== 6) return null;
    const [prefix, userId, sessionId, version, nonce, tag] = parts;
    if (
      prefix !== 'r1' ||
      !isAuthId(userId) ||
      !isAuthId(sessionId) ||
      !/^[1-9][0-9]{0,9}$/.test(version) ||
      !isOpaqueSecret(nonce) ||
      !isOpaqueSecret(tag)
    )
      return null;
    const generation = Number(version);
    if (!validGeneration(generation)) return null;
    if (
      !timingSafeEqual(
        this.tag(parts.slice(0, 5).join('.')),
        Buffer.from(tag, 'base64url'),
      )
    )
      return null;
    return {
      userId,
      sessionId,
      generation,
      digest: createHash('sha256').update(token).digest('hex'),
    };
  }
}
