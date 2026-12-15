import {
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isAuthId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** Match the approved form policy; bcrypt operates on at most 72 UTF-8 bytes. */
export function passwordIssue(password: unknown): string | null {
  if (typeof password !== 'string' || !isPasswordInput(password)) {
    return 'Use a password between 1 and 72 UTF-8 bytes without NUL characters.';
  }
  if (
    password.length < 8 ||
    !/[A-Za-z]/.test(password) ||
    !/[0-9]/.test(password) ||
    !/[^A-Za-z0-9\s]/.test(password)
  ) {
    return 'Use at least 8 characters, including a letter, a number and a special character.';
  }
  return null;
}

/** For login, do not impose the new-password composition rule on existing accounts. */
export function isPasswordInput(password: unknown): password is string {
  return (
    typeof password === 'string' &&
    password.length > 0 &&
    password.length <= 72 &&
    Buffer.byteLength(password, 'utf8') <= 72 &&
    !password.includes('\0')
  );
}

export type ChallengeKind =
  | 'EMAIL_VERIFICATION'
  | 'PHONE_VERIFICATION'
  | 'PASSWORD_RESET'
  | 'STAFF_INVITATION';

export function newOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function newOpaqueSecret(): string {
  return randomBytes(32).toString('base64url');
}

export function isOpaqueSecret(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9_-]{43}$/.test(value) &&
    Buffer.from(value, 'base64url').toString('base64url') === value
  );
}

function validChallengeSecret(kind: ChallengeKind, secret: string): boolean {
  return (
    typeof secret === 'string' &&
    (kind === 'PASSWORD_RESET' || kind === 'STAFF_INVITATION'
      ? isOpaqueSecret(secret)
      : /^[0-9]{6}$/.test(secret))
  );
}

/** HMAC, not a plain OTP hash: a leaked database must not permit a six-digit offline search. */
export function challengeDigest(
  key: Buffer,
  kind: ChallengeKind,
  challengeId: string,
  secret: string,
): string {
  if (
    key.length !== 32 ||
    !isAuthId(challengeId) ||
    ![
      'EMAIL_VERIFICATION',
      'PHONE_VERIFICATION',
      'PASSWORD_RESET',
      'STAFF_INVITATION',
    ].includes(kind) ||
    !validChallengeSecret(kind, secret)
  ) {
    throw new Error('Invalid challenge input');
  }
  return createHmac('sha256', key)
    .update(`medcore:challenge:v1:${kind}:${challengeId}:${secret}`)
    .digest('hex');
}

export function matchesChallenge(
  key: Buffer,
  kind: ChallengeKind,
  challengeId: string,
  secret: string,
  digest: string,
): boolean {
  if (!/^[0-9a-f]{64}$/.test(digest)) return false;
  try {
    const actual = challengeDigest(key, kind, challengeId, secret);
    return timingSafeEqual(
      Buffer.from(actual, 'hex'),
      Buffer.from(digest, 'hex'),
    );
  } catch {
    return false;
  }
}
