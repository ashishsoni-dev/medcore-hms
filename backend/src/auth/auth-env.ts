import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import {
  AUTH_ENV_KEYS,
  parseAuthConfig,
  type AuthConfig,
  type AuthMode,
} from './auth-config';

/** Only explicit development mode can load the local credentials file. */
export function loadAuthConfig(mode: AuthMode): AuthConfig {
  if (mode !== 'development') return parseAuthConfig(mode, process.env);
  let local: Record<string, string | undefined>;
  try {
    local = parseEnv(
      readFileSync(resolve(__dirname, '../../.env.auth'), 'utf8'),
    );
  } catch {
    throw new Error('Local auth configuration missing. Run auth:configure.');
  }
  for (const key of AUTH_ENV_KEYS) {
    if (process.env[key] !== undefined && process.env[key] !== local[key]) {
      throw new Error(`Conflicting inherited authentication setting: ${key}`);
    }
  }
  return parseAuthConfig(mode, local);
}
