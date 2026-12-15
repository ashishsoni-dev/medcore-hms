import { createHmac } from 'node:crypto';
import {
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_SECONDS,
  OTP_SECONDS,
  RESET_TOKEN_SECONDS,
} from './auth-config';
import {
  isAuthId,
  isOpaqueSecret,
  matchesChallenge,
  type ChallengeKind,
} from './auth-secrets';

// Per-account issuance cap across all resends in a rolling 15-minute window.
export const CHALLENGE_WINDOW_SECONDS = 15 * 60;
export const CHALLENGE_MAX_ISSUES = 5;
export const RECOVERY_RESPONSE =
  'If the account is eligible, recovery instructions will be sent.';

export interface ChallengeRow {
  id: string;
  userId: string;
  purpose: ChallengeKind;
  secretDigest: string;
  contactDigest: string | null;
  expiresAt: Date;
  consumedAt: Date | null;
  attempts: number;
  createdAt: Date;
}

export interface ChallengeBudget {
  count: number;
  attempts: number;
  latestAt: Date | null;
}

export function contactDigest(
  key: Buffer,
  userId: string,
  purpose: ChallengeKind,
  contact: string,
): string {
  if (key.length !== 32 || !isAuthId(userId) || !contact)
    throw new Error('Invalid challenge binding');
  return createHmac('sha256', key)
    .update(JSON.stringify(['medcore:contact:v1', userId, purpose, contact]))
    .digest('hex');
}

export function challengeLifetime(purpose: ChallengeKind): number {
  return purpose === 'PASSWORD_RESET' || purpose === 'STAFF_INVITATION'
    ? RESET_TOKEN_SECONDS
    : OTP_SECONDS;
}

export function canIssueChallenge(budget: ChallengeBudget, now: Date): boolean {
  return (
    Number.isInteger(budget.count) &&
    budget.count >= 0 &&
    budget.count < CHALLENGE_MAX_ISSUES &&
    Number.isInteger(budget.attempts) &&
    budget.attempts >= 0 &&
    budget.attempts < OTP_MAX_ATTEMPTS &&
    (!budget.latestAt ||
      now.getTime() - budget.latestAt.getTime() >= OTP_RESEND_SECONDS * 1000)
  );
}

export function isChallengeSecret(
  purpose: ChallengeKind,
  secret: unknown,
): secret is string {
  return purpose === 'PASSWORD_RESET' || purpose === 'STAFF_INVITATION'
    ? isOpaqueSecret(secret)
    : typeof secret === 'string' && /^[0-9]{6}$/.test(secret);
}

export function decideChallenge(
  row: ChallengeRow,
  key: Buffer,
  expectedUserId: string,
  purpose: ChallengeKind,
  contact: string,
  secret: unknown,
  now: Date,
  recentAttempts: number,
): 'reject' | 'wrong' | 'consume' {
  if (
    row.userId !== expectedUserId ||
    row.purpose !== purpose ||
    row.consumedAt !== null ||
    !Number.isFinite(row.expiresAt.getTime()) ||
    row.expiresAt <= now ||
    !Number.isInteger(row.attempts) ||
    row.attempts < 0 ||
    row.attempts >= OTP_MAX_ATTEMPTS ||
    !Number.isInteger(recentAttempts) ||
    recentAttempts < 0 ||
    recentAttempts >= OTP_MAX_ATTEMPTS ||
    row.contactDigest !==
      contactDigest(key, expectedUserId, purpose, contact) ||
    !isChallengeSecret(purpose, secret)
  )
    return 'reject';
  return matchesChallenge(key, purpose, row.id, secret, row.secretDigest)
    ? 'consume'
    : 'wrong';
}
