import { compare, hash } from 'bcrypt';
import { BCRYPT_COST } from './auth-config';
import { isPasswordInput, passwordIssue } from './auth-secrets';

export async function hashPassword(password: string): Promise<string> {
  const issue = passwordIssue(password);
  if (issue) throw new Error(issue);
  return hash(password, BCRYPT_COST);
}

export async function verifyPassword(
  password: unknown,
  encoded: unknown,
): Promise<boolean> {
  if (
    !isPasswordInput(password) ||
    typeof encoded !== 'string' ||
    !/^\$2[ab]\$(?:12|13|14|15|16)\$[./A-Za-z0-9]{53}$/.test(encoded)
  )
    return false;
  return compare(password, encoded);
}
