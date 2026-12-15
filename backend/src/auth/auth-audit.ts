import { randomUUID } from 'node:crypto';
import type { AuthTransaction } from './account-challenges';
export interface AuditContext {
  ip: string;
  requestId: string;
}
export async function authAudit(
  tx: AuthTransaction,
  context: AuditContext | undefined,
  userId: string,
  action: string,
  entityType: 'User' | 'AuthChallenge' | 'AuthSession',
  entityId: string,
  actor: boolean,
): Promise<void> {
  if (!context) return;
  // Explicit event metadata only. Never log request bodies, email, token, OTP or hash.
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id", "hospitalId", "actorId", "action", "entityType", "entityId", "ipAddress", "requestId") VALUES (${randomUUID()}::uuid, (SELECT "hospitalId" FROM "HospitalMembership" WHERE "userId"=${userId}::uuid), ${actor ? userId : null}::uuid, ${action}, ${entityType}, ${entityId}, ${context.ip}, ${context.requestId})`;
}
