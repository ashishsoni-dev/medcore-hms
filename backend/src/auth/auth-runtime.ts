import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { createDatabaseClient } from '../database/client';
import { loadClinicalKey } from '../database/clinical-key';
import type { AccountDatabase } from './account-challenges';
import { AccountAuth } from './account-auth';
import { type AuthConfig, type AuthMode } from './auth-config';
import { loadAuthConfig } from './auth-env';
import { connectAuthRedis, type AuthRedisClient } from './auth-redis';
import { LocalDelivery } from './local-delivery';
import { authBrevoMailer, type BrevoMailer } from '../notifications/brevo-email';
import { SessionService } from './session-service';
import { hashPassword } from './password';
import { newOpaqueSecret } from './auth-secrets';
import { CsrfPolicy } from './http-policy';
import { GoogleFlow, type GoogleProvider } from './google-flow';
import { parseGoogleConfig, type GoogleConfig } from './google-policy';
import { googleProvider } from './google-provider';
import { GooglePassport } from './google-passport';
import { gatewayAdapters, type GatewayAdapters } from '../billing/gateway-adapters';
import { demoPaymentMode } from '../billing/demo-payment-proof';

export class AuthRuntime {
  readonly sessions: SessionService;
  readonly accounts: AccountAuth;
  readonly csrf: CsrfPolicy;
  readonly delivery: LocalDelivery;
  readonly google: GoogleFlow | null;
  readonly googlePassport: GooglePassport | null;
  constructor(
    readonly config: AuthConfig,
    readonly db: AccountDatabase,
    readonly redis: AuthRedisClient,
    dummyHash: string,
    private readonly close: () => Promise<void>,
    googleConfig: GoogleConfig | null = null,
    provider?: GoogleProvider,
    readonly clinicalKey?: string,
    readonly gateways: GatewayAdapters = Object.freeze({}),
    readonly demoPayments = false,
    email?: BrevoMailer,
  ) {
    this.sessions = new SessionService(redis, config);
    this.accounts = new AccountAuth(db, this.sessions, config, dummyHash);
    this.csrf = new CsrfPolicy(config);
    this.delivery = new LocalDelivery(config, redis, email);
    this.google = googleConfig
      ? new GoogleFlow(
          redis,
          config,
          googleConfig,
          provider ?? googleProvider(googleConfig),
        )
      : null;
    this.googlePassport = this.google ? new GooglePassport(this.google) : null;
  }
  async onModuleDestroy() {
    await this.close();
  }
}
export function databaseUrl(mode: AuthMode): string {
  if (mode === 'development') {
    const env = parseEnv(
      readFileSync(resolve(__dirname, '../../.env'), 'utf8'),
    );
    const infra = parseEnv(
      readFileSync(resolve(__dirname, '../../../infra/.env'), 'utf8'),
    );
    const raw = env.APP_DATABASE_URL;
    if (
      !raw ||
      (process.env.APP_DATABASE_URL && process.env.APP_DATABASE_URL !== raw)
    )
      throw new Error('Invalid application database configuration');
    const url = new URL(raw);
    if (
      url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' ||
      url.port !== infra.MEDCORE_POSTGRES_PORT ||
      url.username !== 'medcore_app' ||
      !/^[0-9a-f]{64}$/.test(url.password) ||
      url.pathname !== '/medcore' ||
      url.search ||
      url.hash
    )
      throw new Error('Invalid application database configuration');
    return raw;
  }
  const raw = process.env.APP_DATABASE_URL;
  if (!raw) throw new Error('Application database configuration missing');
  return raw;
}
export async function createAuthRuntime(mode: AuthMode): Promise<AuthRuntime> {
  const config = loadAuthConfig(mode);
  const email = authBrevoMailer(mode, process.env);
  const clinicalKey = loadClinicalKey(config);
  const googleConfig = parseGoogleConfig(mode, process.env);
  const gateways = gatewayAdapters(mode, process.env);
  const demoPayments = demoPaymentMode(mode,process.env.PAYMENT_DEMO_MODE,Object.keys(gateways).length !== 0);
  const db = createDatabaseClient(databaseUrl(mode));
  let redis: AuthRedisClient | undefined;
  try {
    await db.$connect();
    if (mode === 'development') {
      const [row] = await db.$queryRaw<
        { username: string; db: string }[]
      >`SELECT current_user AS username,current_database() AS db`;
      if (row.username !== 'medcore_app' || row.db !== 'medcore')
        throw new Error('Unexpected application database');
    }
    redis = await connectAuthRedis(config);
    const connected = redis;
    const dummy = await hashPassword(`A1!${newOpaqueSecret()}`);
    return new AuthRuntime(
      config,
      db,
      connected,
      dummy,
      async () => {
        try {
          if (connected.isOpen) connected.destroy();
        } finally {
          await db.$disconnect();
        }
      },
      googleConfig,
      undefined,
      clinicalKey,
      gateways,
      demoPayments,
      email,
    );
  } catch {
    if (redis?.isOpen) redis.destroy();
    await db.$disconnect();
    throw new Error('Authentication startup failed');
  }
}
