import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import type { AuthConfig } from '../auth/auth-config';

export function validClinicalKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{64}$/.test(value) &&
    new Set(value.match(/../g)).size >= 8
  );
}

/** Stable independent key, never generated on server startup or logged. */
export function loadClinicalKey(config: AuthConfig): string {
  let key = process.env.MEDCORE_CLINICAL_KEY;
  if (config.mode === 'development') {
    const local = parseEnv(
      readFileSync(resolve(__dirname, '../../.env.clinical'), 'utf8'),
    ).MEDCORE_CLINICAL_KEY;
    if (key !== undefined && key !== local)
      throw new Error('Conflicting clinical key configuration');
    key = local;
  }
  if (
    !validClinicalKey(key) ||
    [config.jwtSecret, config.challengeSecret, config.csrfSecret].some(
      (secret) => secret.toString('hex') === key,
    )
  ) {
    throw new Error('Independent clinical key configuration required');
  }
  return key;
}
