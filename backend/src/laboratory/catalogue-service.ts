import { randomUUID } from 'node:crypto';
import type { CurrentUser } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { labCatalogueQuery, labTestInput, labTestUpdate, type ReferenceRangeInput } from './catalogue-policy';

function forbidden(): never { throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.'); }
function scope(actor: CurrentUser, permission: string): string {
  if (!actor.hospitalId || !permits(actor, permission)) forbidden();
  return actor.hospitalId;
}
/** All catalogue writers serialize within the live tenant. Ordering will also lock selected tests. */
async function catalogueLock(tx: AuthTransaction, h: string) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${h}::text, 94672784::bigint))`;
}
async function insertRanges(tx: AuthTransaction, h: string, id: string, ranges: ReferenceRangeInput[]) {
  for (const r of ranges) {
    await tx.$executeRaw`INSERT INTO "LabReferenceRange" ("id","hospitalId","testId","unit","lower","upper","sex","minAgeYears","maxAgeYears","createdAt","updatedAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${id}::uuid,${r.unit},${r.lower}::numeric,${r.upper}::numeric,${r.sex}::text,${r.minAgeYears}::integer,${r.maxAgeYears}::integer,clock_timestamp(),clock_timestamp())`;
  }
}
async function audit(tx: AuthTransaction, actor: CurrentUser, h: string, id: string, action: 'LAB_TEST_CREATED' | 'LAB_TEST_UPDATED', context: AuditContext) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata","createdAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${action},'LabTest',${id},${context.ip},${context.requestId},'{}'::jsonb,clock_timestamp())`;
}
export async function createLabTest(tx: AuthTransaction, actor: CurrentUser, raw: unknown, context: AuditContext) {
  const h = scope(actor, 'POST /lab-tests'), input = labTestInput(raw);
  if (!input) invalidRequest();
  await catalogueLock(tx, h);
  const [duplicate] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "LabTest" WHERE "hospitalId"=${h}::uuid AND lower("name")=lower(${input.name}) LIMIT 1`;
  if (duplicate) throw new AuthHttpError(409, 'LAB_CATALOGUE_STATE', 'A test with this name already exists.');
  const id = randomUUID();
  await tx.$executeRaw`INSERT INTO "LabTest" ("id","hospitalId","name","category","charge","active","createdAt","updatedAt") VALUES (${id}::uuid,${h}::uuid,${input.name},${input.category},${input.charge}::numeric,true,clock_timestamp(),clock_timestamp())`;
  await insertRanges(tx, h, id, input.referenceRanges);
  await audit(tx, actor, h, id, 'LAB_TEST_CREATED', context);
  return { id };
}
export async function updateLabTest(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, context: AuditContext) {
  const h = scope(actor, 'PATCH /lab-tests/:id'), input = labTestUpdate(raw);
  if (!isAuthId(id) || !input) invalidRequest();
  await catalogueLock(tx, h);
  const [test] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "LabTest" WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid FOR UPDATE`;
  if (!test) throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
  // Keep reference definitions stable once any order refers to the test. A new distinct
  // test definition is required for changed ranges; prices may change for future orders.
  if (input.referenceRanges !== undefined) {
    const [used] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "LabOrderTest" WHERE "hospitalId"=${h}::uuid AND "testId"=${id}::uuid LIMIT 1`;
    if (used) throw new AuthHttpError(409, 'LAB_CATALOGUE_STATE', 'Reference ranges cannot change after this test has been ordered.');
    await tx.$executeRaw`DELETE FROM "LabReferenceRange" WHERE "hospitalId"=${h}::uuid AND "testId"=${id}::uuid`;
    await insertRanges(tx, h, id, input.referenceRanges);
  }
  await tx.$executeRaw`UPDATE "LabTest" SET "category"=${input.category},"charge"=${input.charge}::numeric,"active"=${input.active},"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid`;
  await audit(tx, actor, h, id, 'LAB_TEST_UPDATED', context);
  return { id };
}
export async function listLabTests(tx: AuthTransaction, actor: CurrentUser, raw: unknown) {
  const h = scope(actor, 'GET /lab-tests'), q = labCatalogueQuery(raw);
  if (!q) invalidRequest();
  if (actor.role === 'DOCTOR' && q.status !== null && q.status !== 'ACTIVE') forbidden();
  const status = q.status ?? (actor.role === 'DOCTOR' ? 'ACTIVE' : 'ALL');
  const [result] = await tx.$queryRaw<{ total: number; items: unknown[] }[]>`WITH visible AS (
    SELECT t."id",t."hospitalId",t."name",t."category",t."charge"::text AS charge,t."active" FROM "LabTest" t WHERE t."hospitalId"=${h}::uuid AND (${status}::text='ALL' OR t."active"=(${status}::text='ACTIVE')) AND (strpos(lower(t."name"),lower(${q.search}))>0 OR strpos(lower(t."category"),lower(${q.search}))>0)
  ), selected AS (SELECT * FROM visible ORDER BY lower("name"),id OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit}), projected AS (
    SELECT s.*,coalesce((SELECT jsonb_agg(jsonb_build_object('id',r."id",'unit',r."unit",'lower',r."lower"::text,'upper',r."upper"::text,'sex',r."sex",'minAgeYears',r."minAgeYears",'maxAgeYears',r."maxAgeYears") ORDER BY r."sex" NULLS FIRST,r."minAgeYears" NULLS FIRST,r."maxAgeYears" NULLS FIRST,r."id") FROM "LabReferenceRange" r WHERE r."hospitalId"=s."hospitalId" AND r."testId"=s."id"),'[]'::jsonb) AS "referenceRanges" FROM selected s
  ) SELECT (SELECT count(*)::int FROM visible) AS total,coalesce(jsonb_agg(to_jsonb(projected) ORDER BY lower("name"),id),'[]'::jsonb) AS items FROM projected`;
  if (!result) throw new Error('Lab catalogue unavailable');
  return { success: true as const, data: result.items, meta: { page: q.page, limit: q.limit, total: result.total, totalPages: Math.ceil(result.total / q.limit) } };
}
