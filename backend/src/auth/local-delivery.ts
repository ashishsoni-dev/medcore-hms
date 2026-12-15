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
import type { BrevoMailer } from '../notifications/brevo-email';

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
    private readonly email?: BrevoMailer,
  ) {
    if (email && config.mode !== 'production') throw new Error('External delivery requires production mode');
    this.key = createHmac('sha256', config.challengeSecret)
      .update('medcore:local-delivery:v1')
      .digest();
  }
  method(purpose: ChallengeKind = 'EMAIL_VERIFICATION', contact?: string): 'LOCAL_RESTRICTED' | 'QUEUED' | null {
    if (!this.email || purpose === 'PHONE_VERIFICATION')
      return localDeliveryAvailable(this.config) ? 'LOCAL_RESTRICTED' : null;
    if (contact === undefined || this.email.allows(contact)) return 'QUEUED';
    // Reserved fictional accounts never go to a real email provider. A real
    // unapproved address must never silently fall back to the operator inbox.
    return localDeliveryAvailable(this.config) && normalizeEmail(contact) === contact && contact.endsWith('.invalid')
      ? 'LOCAL_RESTRICTED' : null;
  }
  ensureAvailable(purpose: ChallengeKind = 'EMAIL_VERIFICATION', contact?: string): void {
    if (!this.method(purpose, contact)) throw new Error('External delivery is not configured');
  }
  mailbox(purpose: ChallengeKind, contact: string): string {
    if (!localDeliveryAvailable(this.config) || this.method(purpose, contact) !== 'LOCAL_RESTRICTED')
      throw new Error('Local delivery is not configured');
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
    const method = this.method(e.purpose, e.contact);
    if (!method) throw new Error('Delivery unavailable');
    const expires = e.expiresAt.getTime();
    const ttl = expires - Date.now();
    if (
      !['EMAIL_VERIFICATION', 'PHONE_VERIFICATION', 'PASSWORD_RESET', 'STAFF_INVITATION'].includes(e.purpose) ||
      !isAuthId(e.challengeId) ||
      !isChallengeSecret(e.purpose, e.secret) ||
      !Number.isSafeInteger(ttl) ||
      ttl <= 0 ||
      ttl > 31 * 60 * 1000
    )
      throw new Error('Invalid delivery');
    if (method === 'QUEUED') {
      const verification = e.purpose === 'EMAIL_VERIFICATION';
      const action = e.purpose === 'STAFF_INVITATION' ? 'Staff activation' : 'Password recovery';
      const subject = verification ? 'MedCore HMS email verification' : `MedCore HMS ${action}`;
      const secret = verification ? `Verification code: ${e.secret}` : `${action} token: ${e.challengeId}.${e.secret}`;
      const text = `MedCore HMS fictional demonstration\n${secret}\nExpires (UTC): ${e.expiresAt.toISOString()}\nUse this only in the MedCore HMS verification or password recovery page. Do not share it. If you did not request this, ignore this email.`;
      if (!this.email || !await this.email.send(e.contact, subject, text)) throw new Error('Email delivery unavailable');
      return;
    }
    const mailbox = this.mailbox(e.purpose, e.contact);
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
