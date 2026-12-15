import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from 'node:crypto';
import type { AuthConfig } from './auth-config';
import { isAuthId, type ChallengeKind } from './auth-secrets';
import { isChallengeSecret } from './challenge-policy';
import type { ChallengeDelivery } from './account-challenges';
import { normalizeEmail, normalizePhone } from './account-input';

export interface DeliveryRedis {
  get(key: string): Promise<string | null>;
  eval(
    script: string,
    options: { keys: string[]; arguments: string[] },
  ): Promise<unknown>;
}
export interface AuthDelivery {
  ensureAvailable(): void;
  send(envelope: ChallengeDelivery): Promise<void>;
}
const SAVE = `local old=redis.call('GET',KEYS[1]); if old and tonumber(string.sub(old,1,13)) > tonumber(ARGV[1]) then return 1 end; redis.call('SET',KEYS[1],ARGV[2],'PX',ARGV[3]); return 1`;
export function localDeliveryAvailable(config: AuthConfig): boolean {
  return config.mode === 'development' || (config.mode === 'production' && config.hostedDemoDelivery === true);
}
// Private operator inbox; no browser or HTTP route reads it.
export class LocalDelivery implements AuthDelivery {
  private readonly key: Buffer;
  constructor(
    private readonly config: AuthConfig,
    private readonly redis: DeliveryRedis,
  ) {
    this.key = createHmac('sha256', config.challengeSecret)
      .update('medcore:local-delivery:v1')
      .digest();
  }
  ensureAvailable(): void {
    if (!localDeliveryAvailable(this.config))
      throw new Error('External delivery is not configured');
  }
  mailbox(purpose: ChallengeKind, contact: string): string {
    this.ensureAvailable();
    if (
      ![
        'EMAIL_VERIFICATION',
        'PHONE_VERIFICATION',
        'PASSWORD_RESET',
        'STAFF_INVITATION',
      ].includes(purpose) ||
      (purpose === 'PHONE_VERIFICATION'
        ? normalizePhone(contact)
        : normalizeEmail(contact)) !== contact
    )
      throw new Error('Invalid delivery address');
    return `medcore:auth:local-mail:${createHmac('sha256', this.key)
      .update(JSON.stringify([purpose, contact]))
      .digest('hex')}`;
  }
  async send(e: ChallengeDelivery): Promise<void> {
    const mailbox = this.mailbox(e.purpose, e.contact);
    const expires = e.expiresAt.getTime();
    const ttl = expires - Date.now();
    if (
      !isAuthId(e.challengeId) ||
      !isChallengeSecret(e.purpose, e.secret) ||
      !Number.isSafeInteger(ttl) ||
      ttl <= 0 ||
      ttl > 31 * 60 * 1000
    )
      throw new Error('Invalid delivery');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(mailbox));
    const data = Buffer.concat([
      cipher.update(JSON.stringify(e), 'utf8'),
      cipher.final(),
    ]);
    const value = `${expires}.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${data.toString('base64url')}`;
    if (
      (await this.redis.eval(SAVE, {
        keys: [mailbox],
        arguments: [String(expires), value, String(ttl)],
      })) !== 1
    )
      throw new Error('Local delivery unavailable');
  }
  async read(
    purpose: ChallengeKind,
    contact: string,
  ): Promise<ChallengeDelivery | null> {
    const mailbox = this.mailbox(purpose, contact);
    const value = await this.redis.get(mailbox);
    if (!value) return null;
    try {
      const [stamp, iv, tag, data, extra] = value.split('.');
      if (
        extra !== undefined ||
        !/^\d{13}$/.test(stamp) ||
        Number(stamp) <= Date.now() ||
        !iv ||
        !tag ||
        !data ||
        data.length > 4096
      )
        return null;
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.key,
        Buffer.from(iv, 'base64url'),
      );
      decipher.setAAD(Buffer.from(mailbox));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      const parsed = JSON.parse(
        Buffer.concat([
          decipher.update(Buffer.from(data, 'base64url')),
          decipher.final(),
        ]).toString('utf8'),
      ) as ChallengeDelivery;
      const expiresAt = new Date(parsed.expiresAt);
      if (
        parsed.purpose !== purpose ||
        parsed.contact !== contact ||
        !isAuthId(parsed.challengeId) ||
        !isChallengeSecret(purpose, parsed.secret) ||
        expiresAt.getTime() !== Number(stamp)
      )
        return null;
      return { ...parsed, expiresAt };
    } catch {
      return null;
    }
  }
}
