import { randomUUID } from 'node:crypto';
import type { AuditContext } from '../auth/auth-audit';
import type { AuthTransaction } from '../auth/account-challenges';

/** Use after the actor and hospital locks, before locking a patient row. */
export async function lockPatientIdentity(
  tx: AuthTransaction,
  hospitalId: string,
) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${hospitalId}::text, 94672778::bigint))`;
}

/** Both intake and public registration use this lock after the verified hospital
 * lock. Never infer an account link from unverified contact/demographic data. */
export async function patientIdentityAvailable(
  tx: AuthTransaction,
  hospitalId: string,
  input: {
    name: string;
    dateOfBirth: string;
    email?: string | null;
    phone?: string | null;
  },
  excludeId: string | null = null,
): Promise<boolean> {
  await lockPatientIdentity(tx, hospitalId);
  const email = input.email ?? null,
    phone = input.phone ?? null;
  // Include archived records: a possible duplicate must be reviewed, never linked automatically.
  const [found] = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Patient" WHERE "hospitalId"=${hospitalId}::uuid
    AND (${excludeId}::uuid IS NULL OR "id"<>${excludeId}::uuid)
    AND lower(btrim("name"))=lower(btrim(${input.name}::text)) AND "dateOfBirth"=${input.dateOfBirth}::date
    AND (("email" IS NULL AND "phone" IS NULL) OR (${email}::text IS NULL AND ${phone}::text IS NULL)
      OR (${email}::text IS NOT NULL AND lower("email")=${email}::text)
      OR (${phone}::text IS NOT NULL AND "phone"=${phone}::text)) LIMIT 1`;
  return !found;
}

/** Only an already verified staff actor is attributed to intake. Public account
 * creation is unauthenticated and is also covered by the existing AUTH_REGISTERED event. */
export async function auditPatientRegistration(
  tx: AuthTransaction,
  hospitalId: string,
  patientId: string,
  actorId: string | null,
  context: AuditContext,
) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actorId}::uuid,'PATIENT_REGISTERED','Patient',${patientId},${context.ip},${context.requestId})`;
}
