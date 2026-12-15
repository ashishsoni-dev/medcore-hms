import { randomUUID } from 'node:crypto';
import type {
  ApiPage,
  MedicalHistoryEntry,
  MedicalHistoryInput,
  MedicalRecordSummary,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import { AuthHttpError } from '../auth/http-policy';
import { historyInput } from './history-policy';
interface StoredHistory {
  id: string;
  medicalRecordId: string | null;
  createdAt: Date | string;
  kind: MedicalHistoryInput['kind'];
  label: string | null;
  cipher: Buffer | null;
  keyVersion: number | null;
  startedOn: string | null;
  endedOn: string | null;
  batchNumber: string | null;
  relative: string | null;
  detail: string | null;
}
export async function readHistory(
  tx: AuthTransaction,
  record: MedicalRecordSummary,
  wide: boolean,
  page: number,
  key: string,
): Promise<ApiPage<MedicalHistoryEntry>> {
  const [result] = await tx.$queryRaw<
    { total: number; items: StoredHistory[] }[]
  >`
    WITH entries AS (
      SELECT "id","medicalRecordId","createdAt",'ALLERGY'::text AS kind,substance AS label,"reactionCiphertext" AS cipher,"keyVersion",NULL::text AS "startedOn",NULL::text AS "endedOn",NULL::text AS "batchNumber",NULL::text AS relative
      FROM "Allergy" WHERE "hospitalId"=${record.hospitalId}::uuid AND "patientId"=${record.patientId}::uuid AND active AND (${wide}::boolean OR "medicalRecordId"=${record.id}::uuid)
      UNION ALL SELECT "id","medicalRecordId","createdAt",'MEDICATION',name,"detailsCiphertext","keyVersion","startedOn"::text,"endedOn"::text,NULL,NULL FROM "MedicationHistory" WHERE "hospitalId"=${record.hospitalId}::uuid AND "patientId"=${record.patientId}::uuid AND (${wide}::boolean OR "medicalRecordId"=${record.id}::uuid)
      UNION ALL SELECT "id","medicalRecordId","createdAt",'VACCINATION',vaccine,NULL,NULL,date::text,"nextDueDate"::text,"batchNumber",NULL FROM "Vaccination" WHERE "hospitalId"=${record.hospitalId}::uuid AND "patientId"=${record.patientId}::uuid AND (${wide}::boolean OR "medicalRecordId"=${record.id}::uuid)
      UNION ALL SELECT "id","medicalRecordId","createdAt",'FAMILY',NULL,"conditionCiphertext","keyVersion",NULL,NULL,NULL,relative FROM "FamilyHistory" WHERE "hospitalId"=${record.hospitalId}::uuid AND "patientId"=${record.patientId}::uuid AND (${wide}::boolean OR "medicalRecordId"=${record.id}::uuid)
    ), selected AS MATERIALIZED (SELECT * FROM entries ORDER BY "createdAt" DESC,kind,id OFFSET ${(page - 1) * 20} LIMIT 20), decoded AS (
      SELECT "id","medicalRecordId","createdAt",kind,label,"keyVersion","startedOn","endedOn","batchNumber",relative,CASE WHEN "keyVersion"=1 THEN pgp_sym_decrypt(cipher,${key}::text) END AS detail FROM selected
    ) SELECT (SELECT count(*)::int FROM entries) AS total,coalesce(jsonb_agg(to_jsonb(decoded) ORDER BY "createdAt" DESC,kind,id),'[]'::jsonb) AS items FROM decoded`;
  if (!result) throw new Error('History read unavailable');
  const data = result.items.map((r) => {
    if (r.kind !== 'VACCINATION' && r.keyVersion !== 1)
      throw new Error('History key version unavailable');
    const input = historyInput(
      r.kind === 'ALLERGY'
        ? { kind: r.kind, substance: r.label, reaction: r.detail }
        : r.kind === 'MEDICATION'
          ? {
              kind: r.kind,
              name: r.label,
              details: r.detail,
              startedOn: r.startedOn ?? undefined,
              endedOn: r.endedOn ?? undefined,
            }
          : r.kind === 'VACCINATION'
            ? {
                kind: r.kind,
                vaccine: r.label,
                date: r.startedOn,
                batchNumber: r.batchNumber ?? undefined,
                nextDueDate: r.endedOn ?? undefined,
              }
            : {
                kind: r.kind,
                condition: r.detail,
                relative: r.relative ?? undefined,
              },
    );
    if (!input) throw new Error('History projection unavailable');
    return {
      ...input,
      id: r.id,
      hospitalId: record.hospitalId,
      patientId: record.patientId,
      medicalRecordId: r.medicalRecordId,
      createdAt: new Date(r.createdAt).toISOString(),
    };
  });
  return {
    success: true,
    data,
    meta: {
      page,
      limit: 20,
      total: result.total,
      totalPages: Math.ceil(result.total / 20),
    },
  };
}
export async function insertHistory(
  tx: AuthTransaction,
  record: MedicalRecordSummary,
  input: MedicalHistoryInput,
  key: string,
): Promise<MedicalHistoryEntry> {
  const id = randomUUID(),
    h = record.hospitalId,
    p = record.patientId,
    r = record.id;
  // History dates are checked against the hospital's local calendar, not the browser clock.
  if (input.kind === 'MEDICATION' || input.kind === 'VACCINATION') {
    const [day] = await tx.$queryRaw<
      { today: string }[]
    >`SELECT (clock_timestamp() AT TIME ZONE "timeZone")::date::text AS today FROM "Hospital" WHERE "id"=${h}::uuid`;
    if (!day) throw new Error('History calendar unavailable');
    if (
      (input.kind === 'MEDICATION' &&
        [input.startedOn, input.endedOn].some(
          (v) => v !== undefined && v > day.today,
        )) ||
      (input.kind === 'VACCINATION' && input.date > day.today)
    )
      throw new AuthHttpError(
        400,
        'VALIDATION_ERROR',
        'History dates cannot be in the future.',
      );
  }
  let saved: { createdAt: Date } | undefined;
  if (input.kind === 'ALLERGY')
    [saved] = await tx.$queryRaw<
      { createdAt: Date }[]
    >`INSERT INTO "Allergy" ("id","hospitalId","patientId","medicalRecordId",substance,"reactionCiphertext","updatedAt") VALUES (${id}::uuid,${h}::uuid,${p}::uuid,${r}::uuid,${input.substance},pgp_sym_encrypt(${input.reaction}::text,${key}::text,'cipher-algo=aes256'),clock_timestamp()) RETURNING "createdAt"`;
  else if (input.kind === 'MEDICATION')
    [saved] = await tx.$queryRaw<
      { createdAt: Date }[]
    >`INSERT INTO "MedicationHistory" ("id","hospitalId","patientId","medicalRecordId",name,"detailsCiphertext","startedOn","endedOn","updatedAt") VALUES (${id}::uuid,${h}::uuid,${p}::uuid,${r}::uuid,${input.name},pgp_sym_encrypt(${input.details}::text,${key}::text,'cipher-algo=aes256'),${input.startedOn ?? null}::date,${input.endedOn ?? null}::date,clock_timestamp()) RETURNING "createdAt"`;
  else if (input.kind === 'VACCINATION')
    [saved] = await tx.$queryRaw<
      { createdAt: Date }[]
    >`INSERT INTO "Vaccination" ("id","hospitalId","patientId","medicalRecordId",vaccine,date,"batchNumber","nextDueDate","updatedAt") VALUES (${id}::uuid,${h}::uuid,${p}::uuid,${r}::uuid,${input.vaccine},${input.date}::date,${input.batchNumber ?? null},${input.nextDueDate ?? null}::date,clock_timestamp()) RETURNING "createdAt"`;
  else
    [saved] = await tx.$queryRaw<
      { createdAt: Date }[]
    >`INSERT INTO "FamilyHistory" ("id","hospitalId","patientId","medicalRecordId","conditionCiphertext",relative,"updatedAt") VALUES (${id}::uuid,${h}::uuid,${p}::uuid,${r}::uuid,pgp_sym_encrypt(${input.condition}::text,${key}::text,'cipher-algo=aes256'),${input.relative ?? null},clock_timestamp()) RETURNING "createdAt"`;
  if (!saved) throw new Error('History insert unavailable');
  return {
    ...input,
    id,
    hospitalId: h,
    patientId: p,
    medicalRecordId: r,
    createdAt: saved.createdAt.toISOString(),
  };
}
