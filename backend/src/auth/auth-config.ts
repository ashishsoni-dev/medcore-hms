export const ACCESS_TOKEN_SECONDS = 15 * 60;
export const REFRESH_TOKEN_SECONDS = 7 * 24 * 60 * 60;
export const BCRYPT_COST = 12;
export const OTP_SECONDS = 10 * 60;
export const RESET_TOKEN_SECONDS = 30 * 60;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_SECONDS = 60;
export const JWT_ISSUER = 'medcore-hms';
export const JWT_AUDIENCE = 'medcore-hms-api';

export const RATE_LIMITS = {
  auth: { limit: 100, windowSeconds: 15 * 60 },
  api: { limit: 1000, windowSeconds: 60 },
} as const;

export type AuthMode = 'development' | 'test' | 'production';
export const AUTH_ENV_KEYS = [
  'AUTH_JWT_SECRET',
  'AUTH_CHALLENGE_SECRET',
  'AUTH_CSRF_SECRET',
  'AUTH_REDIS_URL',
  'AUTH_ALLOWED_ORIGIN',
] as const;

export interface AuthConfig {
  readonly mode: AuthMode;
  readonly jwtSecret: Buffer;
  readonly challengeSecret: Buffer;
  readonly csrfSecret: Buffer;
  readonly redisUrl: string;
  readonly allowedOrigin: string;
  readonly hostedDemoDelivery?: true;
}

function invalid(key: string): never {
  // Configuration errors must never include environment values or URLs.
  throw new Error(`Missing or invalid authentication setting: ${key}`);
}

export function parseAuthConfig(
  mode: AuthMode,
  env: Readonly<Record<string, string | undefined>>,
): AuthConfig {
  if (!['development', 'test', 'production'].includes(mode)) invalid('mode');
  const readSecret = (key: string): Buffer => {
    const value = env[key];
    if (!value || !/^[0-9a-f]{64}$/.test(value)) invalid(key);
    // Reject obvious example secrets and identical-byte placeholders.
    if (new Set(value.match(/../g)).size < 8) invalid(key);
    return Buffer.from(value, 'hex');
  };
  const jwtSecret = readSecret('AUTH_JWT_SECRET');
  const challengeSecret = readSecret('AUTH_CHALLENGE_SECRET');
  const csrfSecret = readSecret('AUTH_CSRF_SECRET');
  if (
    jwtSecret.equals(challengeSecret) ||
    jwtSecret.equals(csrfSecret) ||
    challengeSecret.equals(csrfSecret)
  ) {
    invalid('independent secrets required');
  }
  const redisUrl = env.AUTH_REDIS_URL;
  if (!redisUrl) invalid('AUTH_REDIS_URL');
  let redis: URL;
  try {
    redis = new URL(redisUrl);
  } catch {
    invalid('AUTH_REDIS_URL');
  }
  if (
    !redis.password ||
    redis.search ||
    redis.hash ||
    !/^\/(?:0|[1-9][0-9]*)$/.test(redis.pathname)
  ) {
    invalid('AUTH_REDIS_URL');
  }
  if (mode === 'production') {
    // Future production deployment must configure authenticated TLS Redis.
    if (redis.protocol !== 'rediss:') invalid('AUTH_REDIS_URL');
  } else if (
    redis.protocol !== 'redis:' ||
    redis.hostname !== '127.0.0.1' ||
    !redis.port ||
    !/^[0-9a-f]{64}$/.test(redis.password) ||
    redis.username ||
    redis.pathname !== '/0'
  ) {
    invalid('AUTH_REDIS_URL');
  }
  const allowedOrigin = env.AUTH_ALLOWED_ORIGIN;
  if (!allowedOrigin) invalid('AUTH_ALLOWED_ORIGIN');
  let origin: URL;
  try {
    origin = new URL(allowedOrigin);
  } catch {
    invalid('AUTH_ALLOWED_ORIGIN');
  }
  if (
    origin.origin !== allowedOrigin ||
    origin.username ||
    origin.password ||
    (mode === 'production'
      ? origin.protocol !== 'https:'
      : allowedOrigin !== 'http://127.0.0.1:3000')
  ) {
    invalid('AUTH_ALLOWED_ORIGIN');
  }
  const demo = env.AUTH_DEMO_MODE;
  if (demo !== undefined && demo !== 'true' && demo !== 'false') invalid('AUTH_DEMO_MODE');
  if (demo === 'true' && mode === 'test') invalid('AUTH_DEMO_MODE');
  return {
    mode,
    jwtSecret,
    challengeSecret,
    csrfSecret,
    redisUrl,
    allowedOrigin,
    ...(mode === 'production' && demo === 'true' ? { hostedDemoDelivery: true as const } : {}),
  };
}
