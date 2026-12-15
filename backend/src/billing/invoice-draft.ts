import { randomUUID } from 'node:crypto';
import type { CurrentUser, InvoiceItem } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import { finalRoomCharge } from '../wards/admission-policy';
import { decimal, MAX_INVOICE_PAISE, paise } from './invoice-policy';

/** Internal helpers only. Caller must use an authorized transaction and hold the
 * patient-identity lock before selecting/locking the visit or invoice. */
export function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}
export function conflict(): never {
  throw new AuthHttpError(
    409,
    'INVOICE_STATE',
    'The invoice or charge source is not eligible, already included, or exceeds supported billing limits. Refresh before continuing.',
  );
}
export type Visit = { patientId: string; fee: string };
export async function visit(
  tx: AuthTransaction,
  h: string,
  id: string,
): Promise<Visit> {
  const [row] = await tx.$queryRaw<
    Visit[]
  >`SELECT a."patientId",d."consultationFee"::text AS fee FROM "Appointment" a JOIN "Doctor" d ON d."hospitalId"=a."hospitalId" AND d."id"=a."doctorId" JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p."id"=a."patientId" JOIN "MedicalRecord" m ON m."hospitalId"=a."hospitalId" AND m."appointmentId"=a."id" AND m."patientId"=a."patientId" AND m."doctorId"=a."doctorId" WHERE a."hospitalId"=${h}::uuid AND a."id"=${id}::uuid AND a."deletedAt" IS NULL AND p."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED') FOR UPDATE OF a`;
  if (!row) missing();
  return row;
}
export type Stay = { id: string; admittedAt: Date; dischargedAt: Date; rate: string };
export type Line = Omit<InvoiceItem, 'id'>;
export function charge(
  source: Line['source'],
  sourceId: string,
  description: string,
  quantity: number,
  unitPrice: string,
): Line {
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2147483647)
    conflict();
  const value = paise(unitPrice) * BigInt(quantity);
  if (value > MAX_INVOICE_PAISE) conflict();
  return {
    source,
    sourceId,
    description,
    quantity,
    unitPrice,
    amount: decimal(value),
  };
}
export async function rooms(
  tx: AuthTransaction,
  h: string,
  appointmentId: string,
  patientId: string,
  id: string | null,
): Promise<Line[]> {
  const rows = await tx.$queryRaw<
    Stay[]
  >`SELECT "id","admittedAt","dischargedAt","chargePerDay"::text AS rate FROM "BedAllocation" WHERE "hospitalId"=${h}::uuid AND "appointmentId"=${appointmentId}::uuid AND "patientId"=${patientId}::uuid AND "dischargedAt" IS NOT NULL AND "dischargedAt"<=clock_timestamp() AND (${id}::uuid IS NULL OR "id"=${id}::uuid) ORDER BY "admittedAt","id"`;
  return rows.map((r) =>
    charge(
      'ROOM',
      r.id,
      'Room charge',
      finalRoomCharge(r.rate, r.admittedAt, r.dischargedAt).billableDays,
      r.rate,
    ),
  );
}
async function insertLine(
  tx: AuthTransaction,
  h: string,
  id: string,
  line: Line,
) {
  const changed =
    await tx.$executeRaw`INSERT INTO "InvoiceItem" ("id","hospitalId","invoiceId","source","sourceId","description","quantity","unitPrice","amount","updatedAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${id}::uuid,${line.source}::"InvoiceSource",${line.sourceId}::uuid,${line.description},${line.quantity},${line.unitPrice}::numeric(14,2),${line.amount}::numeric(14,2),clock_timestamp()) ON CONFLICT ("hospitalId","invoiceId","source","sourceId") DO NOTHING`;
  if (changed !== 1) conflict();
}
export async function recalculate(tx: AuthTransaction, h: string, id: string) {
  const [row] = await tx.$queryRaw<
    { total: string }[]
  >`SELECT COALESCE(sum("amount"),0)::text AS total FROM "InvoiceItem" WHERE "hospitalId"=${h}::uuid AND "invoiceId"=${id}::uuid`;
  // Sum may exceed the database column's precision; fail with a controlled conflict, not a partial write.
  if (!row || !/^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(row.total)) conflict();
  const n =
    await tx.$executeRaw`UPDATE "Invoice" SET "total"=${row.total}::numeric(14,2),"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "status"='DRAFT'`;
  if (n !== 1) conflict();
}
async function audit(
  tx: AuthTransaction,
  actor: CurrentUser,
  h: string,
  id: string,
  action: string,
  context: AuditContext,
) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${action},'Invoice',${id},${context.ip},${context.requestId})`;
}
/** Caller has already locked and validated the eligible draft (or just created it).
 * The surrounding transaction must roll back on ANY failure, including audit. */
export async function appendDraftLines(
  tx: AuthTransaction,
  actor: CurrentUser,
  h: string,
  id: string,
  lines: readonly Line[],
  action:
    | 'INVOICE_DRAFT_CREATED'
    | 'INVOICE_DRAFT_ITEM_ADDED'
    | 'INVOICE_DEPARTMENT_ITEMS_ADDED',
  context: AuditContext,
): Promise<void> {
  if (actor.hospitalId !== h || lines.length === 0) conflict();
  for (const line of lines) await insertLine(tx, h, id, line);
  await recalculate(tx, h, id);
  await audit(tx, actor, h, id, action, context);
}

/** Creates exactly one draft for a validated visit. Duplicate creation is a conflict. */
export async function createDraft(
  tx: AuthTransaction,
  actor: CurrentUser,
  h: string,
  appointmentId: string,
  patientId: string,
  lines: readonly Line[],
  context: AuditContext,
): Promise<string> {
  if (actor.hospitalId !== h || lines.length === 0) conflict();
  if (lines.reduce((sum, l) => sum + paise(l.amount), 0n) > MAX_INVOICE_PAISE)
    conflict();
  const id = randomUUID();
  const changed =
    await tx.$executeRaw`INSERT INTO "Invoice" ("id","hospitalId","patientId","appointmentId","invoiceNumber","status","currency","total","updatedAt") VALUES (${id}::uuid,${h}::uuid,${patientId}::uuid,${appointmentId}::uuid,${'INV-' + id},'DRAFT','INR',0,clock_timestamp()) ON CONFLICT ("hospitalId","appointmentId") DO NOTHING`;
  if (changed !== 1) conflict();
  await appendDraftLines(
    tx,
    actor,
    h,
    id,
    lines,
    'INVOICE_DRAFT_CREATED',
    context,
  );
  return id;
}
