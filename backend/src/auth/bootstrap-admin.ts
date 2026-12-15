import { randomUUID } from 'node:crypto';
import type { AccountDatabase } from './account-challenges';
import { passwordIssue } from './auth-secrets';

export const INITIAL_ADMIN_EMAIL = 'platform.admin@example.invalid';
export const INITIAL_ADMIN_NAME = 'MedCore Fictional Platform Administrator';
export type BootstrapResult = 'created' | 'already-exists' | 'email-conflict';
export function bootstrapPasswordValid(password: unknown): password is string {
  return (
    typeof password === 'string' &&
    password.length >= 16 &&
    passwordIssue(password) === null &&
    !/[\r\n]/.test(password)
  );
}

/** Local maintenance only. Not injectable as an HTTP service and not called at application startup. */
export async function bootstrapInitialAdmin(
  db: AccountDatabase,
  mode: unknown,
  password: unknown,
  hashPassword: (value: string) => Promise<string>,
): Promise<BootstrapResult> {
  if (mode !== 'development' || !bootstrapPasswordValid(password))
    throw new Error('Invalid local bootstrap request');
  return db.$transaction(async (tx) => {
    const [connection] = await tx.$queryRaw<
      { username: string; db: string }[]
    >`SELECT current_user AS username, current_database() AS db`;
    if (connection?.username !== 'medcore_app' || connection.db !== 'medcore')
      throw new Error('Unexpected application database');
    // Serialize concurrent first-account bootstrap calls; disabled administrators also count.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(714803921, 1)`;
    const [existing] = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "User" WHERE "roleCode"='SUPER_ADMIN' LIMIT 1`;
    if (existing) return 'already-exists';
    const [collision] = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "User" WHERE "email"=${INITIAL_ADMIN_EMAIL}`;
    if (collision) return 'email-conflict';
    const id = randomUUID(),
      encoded = await hashPassword(password);
    const inserted =
      await tx.$executeRaw`INSERT INTO "User" ("id","name","email","roleCode","active","emailVerifiedAt","passwordHash","passwordChangedAt","updatedAt") VALUES (${id}::uuid,${INITIAL_ADMIN_NAME},${INITIAL_ADMIN_EMAIL},'SUPER_ADMIN',true,clock_timestamp(),${encoded},clock_timestamp(),clock_timestamp()) ON CONFLICT ("email") DO NOTHING`;
    if (inserted !== 1) return 'email-conflict';
    // Local operator establishes the fictional account's trust; not external email ownership proof.
    await tx.$executeRaw`INSERT INTO "AuditLog" ("id","actorId","hospitalId","action","entityType","entityId","requestId") VALUES (${randomUUID()}::uuid,${id}::uuid,NULL,'AUTH_LOCAL_ADMIN_BOOTSTRAP','User',${id},${randomUUID()})`;
    return 'created';
  });
}
