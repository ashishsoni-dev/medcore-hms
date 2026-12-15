import type { CurrentUser, UserSummary } from '@medcore/types';
import type { AuthTransaction } from './account-challenges';
import { userReadScope, userSummary } from './rbac-policy';

export async function readUser(
  tx: AuthTransaction,
  actor: CurrentUser,
  targetId: string,
): Promise<UserSummary | null> {
  const scope = userReadScope(actor, targetId);
  if (!scope) return null;
  if (scope.kind === 'self') return userSummary(actor);
  // Scope in SQL, not after fetching a foreign record. Explicit staff-only safe projection.
  const hospitalId = scope.kind === 'tenant-staff' ? scope.hospitalId : null;
  const [row] = await tx.$queryRaw<UserSummary[]>`
    SELECT u."id", u."name", u."email", u."roleCode"::text AS role, u."active", m."hospitalId"
    FROM "User" u JOIN "HospitalMembership" m ON m."userId"=u."id"
    WHERE u."id"=${targetId}::uuid AND u."roleCode" IN ('HOSPITAL_ADMIN','DOCTOR','NURSE','RECEPTIONIST','LAB_TECHNICIAN','PHARMACIST','ACCOUNTANT')
      AND (${hospitalId}::uuid IS NULL OR m."hospitalId"=${hospitalId}::uuid)`;
  return row ? userSummary(row) : null;
}
