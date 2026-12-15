import { publishReleasedPrescriptions } from '../notifications/notification-publisher';
import { randomUUID } from 'node:crypto';
import type {
  ApiPage,
  ClinicalNote,
  ClinicalNoteInput,
  CurrentUser,
  MedicalRecordSummary,
  MedicalRecordDetail,
  RecordClinicalNote,
  RecordVitals,
  Vitals,
  VitalsInput,
  MedicalHistoryInput,
  RecordAttachment,
  MedicationAdministrationInput,
  RecordMedicationAdministration,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import { isAuthId } from '../auth/auth-secrets';
import { validClinicalKey } from '../database/clinical-key';
import { lockPatientIdentity } from '../patients/patient-identity';
import {
  calculateBmi,
  clinicalNoteInput,
  noteFields,
  recordActor,
  medicationInput,
  vitalFields,
  vitalsInput,
  type RecordQuery,
  type RecordPermission,
} from './record-policy';
import { historyInput } from './history-policy';
import { insertHistory, readHistory } from './history-service';
import {
  LocalAttachmentStorage,
  attachmentHash,
  attachmentName,
  MAX_ATTACHMENT_BYTES,
  storageKey,
  validatedAttachment,
} from './attachment-storage';
import { permits } from '../auth/rbac-policy';
const PAGE_SIZE = 20;
function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}
function forbidden(): never {
  throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
}
function unavailable(): never {
  throw new AuthHttpError(
    409,
    'RECORD_STATE',
    'The encounter is not open for this change.',
  );
}
function bad(): never {
  throw new AuthHttpError(400, 'VALIDATION_ERROR', 'Invalid clinical input.');
}
function keyRequired(key: unknown): asserts key is string {
  if (!validClinicalKey(key))
    throw new AuthHttpError(
      503,
      'SERVICE_UNAVAILABLE',
      'Clinical service unavailable.',
    );
}
function scope(actor: CurrentUser, permission: RecordPermission): string {
  if (!recordActor(actor, permission) || !actor.hospitalId) forbidden();
  return actor.hospitalId;
}
interface RecordRow {
  id: string;
  hospitalId: string;
  patientId: string;
  patientName: string;
  patientNumber: string;
  doctorId: string;
  doctorName: string;
  appointmentId: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  createdAt: Date;
  releasedAt: Date | null;
  assigned: boolean;
  activePatient: boolean;
}
function summary(row: RecordRow, actor: CurrentUser): MedicalRecordSummary {
  const writable =
    row.status === 'IN_PROGRESS' &&
    !row.releasedAt &&
    row.activePatient &&
    row.assigned;
  return {
    id: row.id,
    hospitalId: row.hospitalId,
    patientId: row.patientId,
    patientName: row.patientName,
    patientNumber: row.patientNumber,
    doctorId: row.doctorId,
    doctorName: row.doctorName,
    appointmentId: row.appointmentId,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    releasedAt: row.releasedAt?.toISOString() ?? null,
    canAddNotes:
      writable &&
      actor.role === 'DOCTOR' &&
      actor.doctorId === row.doctorId &&
      actor.permissions.includes('POST /medical-records/:id/notes'),
    canAddVitals:
      writable &&
      (actor.role === 'NURSE' ||
        (actor.role === 'DOCTOR' && actor.doctorId === row.doctorId)) &&
      actor.permissions.includes('POST /medical-records/:id/vitals'),
    canAddHistory:
      writable &&
      actor.role === 'DOCTOR' &&
      actor.doctorId === row.doctorId &&
      actor.permissions.includes('POST /medical-records/:id/history'),
    canRelease:
      row.status === 'COMPLETED' &&
      !row.releasedAt &&
      row.activePatient &&
      actor.role === 'DOCTOR' &&
      actor.doctorId === row.doctorId &&
      actor.permissions.includes('POST /medical-records/:id/release'),
  };
}
// Access is checked for the patient before any record or encrypted content is queried.
// A doctor without a current care assignment sees only records of their own encounters.
async function readPatientScope(
  tx: AuthTransaction,
  actor: CurrentUser,
  patientId: string,
) {
  const hospitalId = scope(actor, 'GET /medical-records/:patientId');
  if (
    !isAuthId(patientId) ||
    (actor.role === 'PATIENT' && actor.patientId !== patientId)
  )
    missing();
  await lockPatientIdentity(tx, hospitalId);
  const [patient] = await tx.$queryRaw<{ assigned: boolean }[]>`
    SELECT p."deletedAt" IS NULL AND (EXISTS(SELECT 1 FROM "PatientCareAssignment" c WHERE c."hospitalId"=p."hospitalId" AND c."patientId"=p."id" AND c."staffId"=${actor.id}::uuid AND c."startsAt"<=clock_timestamp() AND (c."endsAt" IS NULL OR c."endsAt">clock_timestamp())) OR (${actor.role === 'NURSE'}::boolean AND medcore_has_ward_care(p."hospitalId",p."id",${actor.id}::uuid))) AS assigned
    FROM "Patient" p WHERE p."hospitalId"=${hospitalId}::uuid AND p."id"=${patientId}::uuid
      AND (${actor.role === 'PATIENT'}::boolean AND p."deletedAt" IS NULL OR ${actor.role === 'DOCTOR'}::boolean AND EXISTS(SELECT 1 FROM "MedicalRecord" m WHERE m."hospitalId"=p."hospitalId" AND m."patientId"=p."id" AND m."doctorId"=${actor.doctorId ?? null}::uuid) OR ${actor.role !== 'PATIENT'}::boolean AND p."deletedAt" IS NULL AND (EXISTS(SELECT 1 FROM "PatientCareAssignment" c WHERE c."hospitalId"=p."hospitalId" AND c."patientId"=p."id" AND c."staffId"=${actor.id}::uuid AND c."startsAt"<=clock_timestamp() AND (c."endsAt" IS NULL OR c."endsAt">clock_timestamp())) OR (${actor.role === 'NURSE'}::boolean AND medcore_has_ward_care(p."hospitalId",p."id",${actor.id}::uuid))))`;
  if (!patient) missing();
  return { hospitalId, assigned: patient.assigned };
}
function page<T>(
  items: T[],
  total: number,
  p: number,
  limit: number,
): ApiPage<T> {
  return {
    success: true,
    data: items,
    meta: { page: p, limit, total, totalPages: Math.ceil(total / limit) },
  };
}
async function records(
  tx: AuthTransaction,
  actor: CurrentUser,
  hospitalId: string,
  patientId: string,
  q: RecordQuery,
) {
  const [result] = await tx.$queryRaw<
    {
      total: number;
      items: (Omit<RecordRow, 'createdAt' | 'releasedAt'> & {
        createdAt: string;
        releasedAt: string | null;
      })[];
    }[]
  >`
    WITH visible AS (
      SELECT r."id",r."hospitalId",r."patientId",p."name" AS "patientName",p."patientNumber",r."doctorId",u."name" AS "doctorName",r."appointmentId",a."status"::text AS status,r."createdAt",r."releasedAt",p."deletedAt" IS NULL AS "activePatient",
      (EXISTS(SELECT 1 FROM "PatientCareAssignment" c WHERE c."hospitalId"=r."hospitalId" AND c."patientId"=r."patientId" AND c."staffId"=${actor.id}::uuid AND c."startsAt"<=clock_timestamp() AND (c."endsAt" IS NULL OR c."endsAt">clock_timestamp())) OR (${actor.role === 'NURSE'}::boolean AND medcore_has_ward_care(r."hospitalId",r."patientId",${actor.id}::uuid))) AS assigned
      FROM "MedicalRecord" r JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId"
      JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId"
      JOIN "Doctor" d ON d."hospitalId"=r."hospitalId" AND d."id"=r."doctorId" JOIN "User" u ON u."id"=d."userId"
      WHERE r."hospitalId"=${hospitalId}::uuid AND r."patientId"=${patientId}::uuid AND (${q.recordId ?? null}::uuid IS NULL OR r."id"=${q.recordId ?? null}::uuid) AND a."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED')
    ), scoped AS (SELECT * FROM visible WHERE (${actor.role === 'PATIENT'}::boolean AND "releasedAt" IS NOT NULL AND status='COMPLETED' AND "activePatient") OR (${actor.role !== 'PATIENT'}::boolean AND ((assigned AND "activePatient") OR (${actor.role === 'DOCTOR'}::boolean AND "doctorId"=${actor.doctorId ?? null}::uuid)))), selected AS (SELECT * FROM scoped ORDER BY "createdAt" DESC,id OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit})
    SELECT (SELECT count(*)::int FROM scoped) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY "createdAt" DESC,id),'[]'::jsonb) AS items FROM selected`;
  if (!result) throw new Error('Clinical read unavailable');
  return page(
    result.items.map((row) =>
      summary(
        {
          ...row,
          createdAt: new Date(row.createdAt),
          releasedAt: row.releasedAt ? new Date(row.releasedAt) : null,
        },
        actor,
      ),
    ),
    result.total,
    q.page,
    q.limit,
  );
}
interface NoteRow extends Record<(typeof noteFields)[number], string | null> {
  id: string;
  authorId: string;
  createdAt: Date;
  keyVersion: number;
}
function noteProjection(row: NoteRow): ClinicalNote {
  if (row.keyVersion !== 1) throw new Error('Clinical key version unavailable');
  const note: ClinicalNote = {
    id: row.id,
    authorId: row.authorId,
    createdAt: row.createdAt.toISOString(),
  };
  for (const key of noteFields) if (row[key] !== null) note[key] = row[key];
  return note;
}
interface VitalRow extends Record<(typeof vitalFields)[number], number | null> {
  id: string;
  recordedAt: Date;
  bmi: number | null;
}
function vitalProjection(row: VitalRow): Vitals {
  const vital: Vitals = {
    id: row.id,
    recordedAt: row.recordedAt.toISOString(),
  };
  for (const key of vitalFields) if (row[key] !== null) vital[key] = row[key];
  if (row.bmi !== null) vital.bmi = row.bmi;
  return vital;
}
export async function readRecords(
  tx: AuthTransaction,
  actor: CurrentUser,
  patientId: string,
  q: RecordQuery,
  key: unknown,
): Promise<
  | ApiPage<MedicalRecordSummary>
  | { success: true; data: MedicalRecordDetail; message: string }
> {
  if (
    q.attachmentsPage !== undefined &&
    !permits(actor, 'GET /attachments/:id')
  )
    forbidden();
  const { hospitalId, assigned } = await readPatientScope(tx, actor, patientId),
    result = await records(tx, actor, hospitalId, patientId, q);
  if (!q.recordId) return result;
  const [record] = result.data;
  if (!record) missing();
  keyRequired(key);
  // Decryption happens only after an authorized record is found; unknown key versions fail closed.
  const [counts] = await tx.$queryRaw<
    { notes: number; vitals: number }[]
  >`SELECT (SELECT count(*)::int FROM "ClinicalNote" WHERE "hospitalId"=${hospitalId}::uuid AND "medicalRecordId"=${record.id}::uuid) AS notes,(SELECT count(*)::int FROM "Vitals" WHERE "hospitalId"=${hospitalId}::uuid AND "medicalRecordId"=${record.id}::uuid) AS vitals`;
  const notes = await tx.$queryRaw<
    NoteRow[]
  >`SELECT "id","authorId","createdAt","keyVersion",CASE WHEN "keyVersion"=1 THEN pgp_sym_decrypt("chiefComplaintCiphertext",${key}::text) END AS "chiefComplaint",CASE WHEN "keyVersion"=1 THEN pgp_sym_decrypt("symptomsCiphertext",${key}::text) END AS symptoms,CASE WHEN "keyVersion"=1 THEN pgp_sym_decrypt("differentialDiagnosisCiphertext",${key}::text) END AS "differentialDiagnosis",CASE WHEN "keyVersion"=1 THEN pgp_sym_decrypt("confirmedDiagnosisCiphertext",${key}::text) END AS "confirmedDiagnosis",CASE WHEN "keyVersion"=1 THEN pgp_sym_decrypt("icd10CodeCiphertext",${key}::text) END AS "icd10Code",CASE WHEN "keyVersion"=1 THEN pgp_sym_decrypt("treatmentPlanCiphertext",${key}::text) END AS "treatmentPlan",CASE WHEN "keyVersion"=1 THEN pgp_sym_decrypt("instructionsCiphertext",${key}::text) END AS instructions,CASE WHEN "keyVersion"=1 THEN pgp_sym_decrypt("noteCiphertext",${key}::text) END AS note FROM "ClinicalNote" WHERE "hospitalId"=${hospitalId}::uuid AND "medicalRecordId"=${record.id}::uuid ORDER BY "createdAt" DESC,id OFFSET ${(q.notesPage - 1) * PAGE_SIZE} LIMIT ${PAGE_SIZE}`;
  const vitals = await tx.$queryRaw<
    VitalRow[]
  >`SELECT "id","recordedAt","systolic","diastolic","pulse","temperatureC"::float8 AS "temperatureC","spo2"::float8,"heightCm"::float8 AS "heightCm","weightKg"::float8 AS "weightKg","bmi"::float8 FROM "Vitals" WHERE "hospitalId"=${hospitalId}::uuid AND "medicalRecordId"=${record.id}::uuid ORDER BY "recordedAt" DESC,id OFFSET ${(q.vitalsPage - 1) * PAGE_SIZE} LIMIT ${PAGE_SIZE}`;
  if (!counts) throw new Error('Clinical read unavailable');
  return {
    success: true,
    data: {
      ...record,
      notes: page(
        notes.map((n) => ({
          ...noteProjection(n),
          hospitalId,
          medicalRecordId: record.id,
        })),
        counts.notes,
        q.notesPage,
        PAGE_SIZE,
      ),
      vitals: page(
        vitals.map((v) => ({
          ...vitalProjection(v),
          hospitalId,
          medicalRecordId: record.id,
        })),
        counts.vitals,
        q.vitalsPage,
        PAGE_SIZE,
      ),
      ...(q.historyPage !== undefined
        ? {
            history: await readHistory(
              tx,
              record,
              actor.role !== 'PATIENT' && assigned,
              q.historyPage,
              key,
            ),
          }
        : {}),
      ...(q.attachmentsPage !== undefined
        ? {
            attachments: await listMedicalAttachments(
              tx,
              record,
              q.attachmentsPage,
            ),
          }
        : {}),
      ...(q.medicationPage !== undefined
        ? {
            medicationNotes: await readMedicationNotes(
              tx,
              record,
              q.medicationPage,
              key,
            ),
          }
        : {}),
    },
    message: 'OK',
  };
}
async function lockWritableRecord(
  tx: AuthTransaction,
  actor: CurrentUser,
  permission: Exclude<RecordPermission, 'GET /medical-records/:patientId'>,
  id: string,
  byAppointment = false,
  release = false,
): Promise<RecordRow> {
  const hospitalId = scope(actor, permission);
  if (!isAuthId(id)) missing();
  await lockPatientIdentity(tx, hospitalId);
  const [row] = await tx.$queryRaw<
    RecordRow[]
  >`SELECT r."id",r."hospitalId",r."patientId",p."name" AS "patientName",p."patientNumber",r."doctorId",u."name" AS "doctorName",r."appointmentId",a."status"::text AS status,r."createdAt",r."releasedAt",p."deletedAt" IS NULL AS "activePatient",true AS assigned
    FROM "MedicalRecord" r JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId"
    JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId"
    JOIN "Doctor" d ON d."hospitalId"=r."hospitalId" AND d."id"=r."doctorId" JOIN "User" u ON u."id"=d."userId"
    WHERE r."hospitalId"=${hospitalId}::uuid AND (CASE WHEN ${byAppointment}::boolean THEN r."appointmentId" ELSE r."id" END)=${id}::uuid AND p."deletedAt" IS NULL AND a."deletedAt" IS NULL
      AND (${actor.role === 'NURSE'}::boolean OR r."doctorId"=${actor.doctorId ?? null}::uuid)
      AND (${release}::boolean OR (EXISTS(SELECT 1 FROM "PatientCareAssignment" c WHERE c."hospitalId"=r."hospitalId" AND c."patientId"=r."patientId" AND c."staffId"=${actor.id}::uuid AND c."startsAt"<=clock_timestamp() AND (c."endsAt" IS NULL OR c."endsAt">clock_timestamp())) OR (${actor.role === 'NURSE'}::boolean AND medcore_has_ward_care(r."hospitalId",r."patientId",${actor.id}::uuid,r."appointmentId"))))
    FOR UPDATE OF p,a,r`;
  if (!row) missing();
  if (
    release
      ? row.status !== 'COMPLETED'
      : row.status !== 'IN_PROGRESS' || row.releasedAt
  )
    unavailable();
  return row;
}
async function audit(
  tx: AuthTransaction,
  actor: CurrentUser,
  row: RecordRow,
  action: string,
  entityId: string,
  context: AuditContext,
) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata","createdAt") VALUES (${randomUUID()}::uuid,${row.hospitalId}::uuid,${actor.id}::uuid,${action},'MedicalRecord',${row.id},${context.ip},${context.requestId},${JSON.stringify({ entryId: entityId })}::jsonb,clock_timestamp())`;
}
async function insertNote(
  tx: AuthTransaction,
  actor: CurrentUser,
  row: RecordRow,
  input: ClinicalNoteInput,
  key: unknown,
  context: AuditContext,
): Promise<RecordClinicalNote> {
  keyRequired(key);
  const id = randomUUID();
  const [saved] = await tx.$queryRaw<
    { createdAt: Date }[]
  >`INSERT INTO "ClinicalNote" ("id","hospitalId","medicalRecordId","authorId","chiefComplaintCiphertext","symptomsCiphertext","differentialDiagnosisCiphertext","confirmedDiagnosisCiphertext","icd10CodeCiphertext","treatmentPlanCiphertext","instructionsCiphertext","noteCiphertext","keyVersion") VALUES (${id}::uuid,${row.hospitalId}::uuid,${row.id}::uuid,${actor.id}::uuid,pgp_sym_encrypt(${input.chiefComplaint ?? null}::text,${key}::text,'cipher-algo=aes256'),pgp_sym_encrypt(${input.symptoms ?? null}::text,${key}::text,'cipher-algo=aes256'),pgp_sym_encrypt(${input.differentialDiagnosis ?? null}::text,${key}::text,'cipher-algo=aes256'),pgp_sym_encrypt(${input.confirmedDiagnosis ?? null}::text,${key}::text,'cipher-algo=aes256'),pgp_sym_encrypt(${input.icd10Code ?? null}::text,${key}::text,'cipher-algo=aes256'),pgp_sym_encrypt(${input.treatmentPlan ?? null}::text,${key}::text,'cipher-algo=aes256'),pgp_sym_encrypt(${input.instructions ?? null}::text,${key}::text,'cipher-algo=aes256'),pgp_sym_encrypt(${input.note ?? null}::text,${key}::text,'cipher-algo=aes256'),1) RETURNING "createdAt"`;
  if (!saved) throw new Error('Clinical insert unavailable');
  await audit(tx, actor, row, 'CLINICAL_NOTE_ADDED', id, context);
  return {
    ...input,
    id,
    hospitalId: row.hospitalId,
    medicalRecordId: row.id,
    authorId: actor.id,
    createdAt: saved.createdAt.toISOString(),
  };
}
/** The appointment-start transaction creates the unique record. This endpoint opens that existing record; an optional initial note is accepted once. */
export async function openRecord(
  tx: AuthTransaction,
  actor: CurrentUser,
  input: { appointmentId: string; initialNote?: ClinicalNoteInput },
  key: unknown,
  context: AuditContext,
) {
  const row = await lockWritableRecord(
    tx,
    actor,
    'POST /medical-records',
    input.appointmentId,
    true,
  );
  if (input.initialNote !== undefined) {
    const note = clinicalNoteInput(input.initialNote);
    if (!note) bad();
    const [prior] = await tx.$queryRaw<
      { used: boolean }[]
    >`SELECT EXISTS(SELECT 1 FROM "ClinicalNote" WHERE "hospitalId"=${row.hospitalId}::uuid AND "medicalRecordId"=${row.id}::uuid) AS used`;
    if (!prior || prior.used) unavailable();
    await insertNote(tx, actor, row, note, key, context);
  }
  return summary(row, actor);
}
export async function appendClinicalNote(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  raw: ClinicalNoteInput,
  key: unknown,
  context: AuditContext,
) {
  const input = clinicalNoteInput(raw);
  if (!input) bad();
  const row = await lockWritableRecord(
    tx,
    actor,
    'POST /medical-records/:id/notes',
    id,
  );
  return insertNote(tx, actor, row, input, key, context);
}
export async function appendVitals(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  raw: VitalsInput,
  context: AuditContext,
) {
  const input = vitalsInput(raw);
  if (!input) bad();
  const row = await lockWritableRecord(
      tx,
      actor,
      'POST /medical-records/:id/vitals',
      id,
    ),
    entryId = randomUUID(),
    bmi = calculateBmi(input);
  const [saved] = await tx.$queryRaw<
    { recordedAt: Date }[]
  >`INSERT INTO "Vitals" ("id","hospitalId","medicalRecordId","recordedById","systolic","diastolic","pulse","temperatureC","spo2","heightCm","weightKg","bmi") VALUES (${entryId}::uuid,${row.hospitalId}::uuid,${row.id}::uuid,${actor.id}::uuid,${input.systolic ?? null}::int,${input.diastolic ?? null}::int,${input.pulse ?? null}::int,${input.temperatureC ?? null}::numeric,${input.spo2 ?? null}::numeric,${input.heightCm ?? null}::numeric,${input.weightKg ?? null}::numeric,${bmi ?? null}::numeric) RETURNING "recordedAt"`;
  if (!saved) throw new Error('Vitals insert unavailable');
  await audit(tx, actor, row, 'VITALS_RECORDED', entryId, context);
  const result: RecordVitals = {
    ...input,
    id: entryId,
    hospitalId: row.hospitalId,
    medicalRecordId: row.id,
    recordedAt: saved.recordedAt.toISOString(),
    ...(bmi !== undefined ? { bmi } : {}),
  };
  return result;
}

export async function appendHistory(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  raw: MedicalHistoryInput,
  key: unknown,
  context: AuditContext,
) {
  const input = historyInput(raw);
  if (!input) bad();
  keyRequired(key);
  const row = await lockWritableRecord(
    tx,
    actor,
    'POST /medical-records/:id/history',
    id,
  );
  const saved = await insertHistory(tx, summary(row, actor), input, key);
  await audit(tx, actor, row, 'MEDICAL_HISTORY_ADDED', saved.id, context);
  return saved;
}
export async function releaseRecord(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  context: AuditContext,
) {
  const row = await lockWritableRecord(
    tx,
    actor,
    'POST /medical-records/:id/release',
    id,
    false,
    true,
  );
  if (row.releasedAt) return summary(row, actor);
  const [saved] = await tx.$queryRaw<
    { releasedAt: Date }[]
  >`UPDATE "MedicalRecord" SET "releasedAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE "hospitalId"=${row.hospitalId}::uuid AND "id"=${row.id}::uuid AND "releasedAt" IS NULL RETURNING "releasedAt"`;
  if (!saved) throw new Error('Record release unavailable');
  await audit(tx, actor, row, 'MEDICAL_RECORD_RELEASED', row.id, context);
  await publishReleasedPrescriptions(tx, row.hospitalId, row.id);
  return summary({ ...row, releasedAt: saved.releasedAt }, actor);
}

interface AttachmentRow {
  id: string;
  hospitalId: string;
  medicalRecordId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date | string;
  storageKey?: string;
  sha256?: string;
}
function attachmentProjection(
  row: AttachmentRow,
  record: MedicalRecordSummary,
): RecordAttachment {
  if (
    row.hospitalId !== record.hospitalId ||
    row.medicalRecordId !== record.id ||
    !isAuthId(row.id) ||
    !attachmentName(row.fileName, row.mimeType) ||
    !Number.isSafeInteger(row.sizeBytes) ||
    row.sizeBytes <= 0 ||
    row.sizeBytes > MAX_ATTACHMENT_BYTES
  )
    throw new Error('Attachment metadata unavailable');
  const createdAt = new Date(row.createdAt).toISOString();
  if (record.releasedAt && createdAt > record.releasedAt)
    throw new Error('Attachment is newer than release');
  return {
    id: row.id,
    hospitalId: record.hospitalId,
    medicalRecordId: record.id,
    fileName: row.fileName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    createdAt,
  };
}
async function listMedicalAttachments(
  tx: AuthTransaction,
  record: MedicalRecordSummary,
  p: number,
) {
  const [result] = await tx.$queryRaw<
    { total: number; items: AttachmentRow[] }[]
  >`
    WITH visible AS (SELECT a."id",a."hospitalId",l."medicalRecordId",a."fileName",a."mimeType",a."sizeBytes",a."createdAt" FROM "MedicalRecordAttachment" l JOIN "Attachment" a ON a."hospitalId"=l."hospitalId" AND a."id"=l."attachmentId" WHERE l."hospitalId"=${record.hospitalId}::uuid AND l."medicalRecordId"=${record.id}::uuid AND a."status"='AVAILABLE' AND a."storageKey"='local-v1/'||a."hospitalId"::text||'/'||a."id"::text AND (${record.releasedAt}::timestamptz IS NULL OR a."createdAt"<=${record.releasedAt}::timestamptz)), selected AS (SELECT * FROM visible ORDER BY "createdAt" DESC,id OFFSET ${(p - 1) * PAGE_SIZE} LIMIT ${PAGE_SIZE}) SELECT (SELECT count(*)::int FROM visible) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY "createdAt" DESC,id),'[]'::jsonb) AS items FROM selected`;
  if (!result) throw new Error('Attachment list unavailable');
  return page(
    result.items.map((row) => attachmentProjection(row, record)),
    result.total,
    p,
    PAGE_SIZE,
  );
}
export async function appendMedicalAttachment(
  tx: AuthTransaction,
  actor: CurrentUser,
  recordId: string,
  raw: unknown,
  key: unknown,
  context: AuditContext,
  storage = new LocalAttachmentStorage(),
): Promise<RecordAttachment> {
  if (!recordActor(actor, 'POST /medical-records/:id/attachments')) forbidden();
  const file = validatedAttachment(raw);
  if (!file) bad();
  keyRequired(key);
  const record = await lockWritableRecord(
      tx,
      actor,
      'POST /medical-records/:id/attachments',
      recordId,
    ),
    id = randomUUID(),
    storedKey = storageKey(record.hospitalId, id),
    hash = attachmentHash(file.buffer);
  const [saved] = await tx.$queryRaw<
    { createdAt: Date }[]
  >`INSERT INTO "Attachment" ("id","hospitalId","storageKey","fileName","mimeType","sizeBytes","sha256","status","uploadedById","updatedAt") VALUES (${id}::uuid,${record.hospitalId}::uuid,${storedKey},${file.originalname},${file.mimetype},${file.size}::int,${hash},'AVAILABLE',${actor.id}::uuid,clock_timestamp()) RETURNING "createdAt"`;
  if (!saved) throw new Error('Attachment insert unavailable');
  await tx.$executeRaw`INSERT INTO "MedicalRecordAttachment" ("id","hospitalId","medicalRecordId","attachmentId") VALUES (${randomUUID()}::uuid,${record.hospitalId}::uuid,${record.id}::uuid,${id}::uuid)`;
  await audit(tx, actor, record, 'MEDICAL_ATTACHMENT_ADDED', id, context);
  // Disk write precedes database commit. A crash or uncertain commit can leave an encrypted orphan. Missing files and corrupt files fail closed.
  await storage.write(record.hospitalId, id, file.buffer, key);
  return attachmentProjection(
    {
      id,
      hospitalId: record.hospitalId,
      medicalRecordId: record.id,
      fileName: file.originalname,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      createdAt: saved.createdAt,
    },
    summary(record, actor),
  );
}
export async function readMedicalAttachment(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  key: unknown,
  storage = new LocalAttachmentStorage(),
): Promise<{ attachment: RecordAttachment; bytes: Buffer }> {
  if (
    !permits(actor, 'GET /attachments/:id') ||
    !recordActor(actor, 'GET /medical-records/:patientId') ||
    !actor.hospitalId
  )
    forbidden();
  if (!isAuthId(id)) missing();
  const hospitalId = actor.hospitalId;
  await lockPatientIdentity(tx, hospitalId);
  const sources = await tx.$queryRaw<
    { medicalRecordId: string; patientId: string }[]
  >`SELECT l."medicalRecordId",r."patientId" FROM "MedicalRecordAttachment" l JOIN "MedicalRecord" r ON r."hospitalId"=l."hospitalId" AND r."id"=l."medicalRecordId" WHERE l."hospitalId"=${hospitalId}::uuid AND l."attachmentId"=${id}::uuid ORDER BY l."medicalRecordId" LIMIT 2`;
  if (sources.length !== 1) missing();
  const [source] = sources;
  await readPatientScope(tx, actor, source.patientId);
  const result = await records(tx, actor, hospitalId, source.patientId, {
    page: 1,
    limit: 1,
    recordId: source.medicalRecordId,
    notesPage: 1,
    vitalsPage: 1,
  });
  const [record] = result.data;
  if (!record) missing();
  const [stored] = await tx.$queryRaw<
    AttachmentRow[]
  >`SELECT a."id",a."hospitalId",l."medicalRecordId",a."fileName",a."mimeType",a."sizeBytes",a."createdAt",a."sha256",a."storageKey" FROM "Attachment" a JOIN "MedicalRecordAttachment" l ON l."hospitalId"=a."hospitalId" AND l."attachmentId"=a."id" WHERE a."hospitalId"=${hospitalId}::uuid AND a."id"=${id}::uuid AND l."medicalRecordId"=${record.id}::uuid AND a."status"='AVAILABLE' AND (${record.releasedAt}::timestamptz IS NULL OR a."createdAt"<=${record.releasedAt}::timestamptz)`;
  if (
    !stored ||
    stored.storageKey !== storageKey(hospitalId, id) ||
    !stored.sha256 ||
    !/^[a-f0-9]{64}$/.test(stored.sha256)
  )
    missing();
  const attachment = attachmentProjection(stored, record);
  keyRequired(key);
  return {
    attachment,
    bytes: await storage.read(attachment, key, stored.sha256),
  };
}

interface MedicationRow {
  id: string;
  medicineName: string;
  dose: string;
  administeredAt: Date | string;
  createdAt: Date | string;
  administeredById: string;
  administeredByName: string;
  prescriptionItemId: string | null;
  note: string | null;
  keyVersion: number;
}
function medicationProjection(
  row: MedicationRow,
  record: MedicalRecordSummary,
): RecordMedicationAdministration {
  if (row.keyVersion !== 1)
    throw new Error('Medication note key version unavailable');
  const input = medicationInput({
    medicineName: row.medicineName,
    dose: row.dose,
    administeredAt: new Date(row.administeredAt).toISOString(),
    ...(row.prescriptionItemId
      ? { prescriptionItemId: row.prescriptionItemId }
      : {}),
    ...(row.note !== null ? { note: row.note } : {}),
  });
  const createdAt = new Date(row.createdAt).toISOString();
  if (
    !input ||
    !isAuthId(row.id) ||
    !isAuthId(row.administeredById) ||
    typeof row.administeredByName !== 'string' ||
    !row.administeredByName.trim() ||
    row.administeredByName.length > 2000 ||
    Date.parse(input.administeredAt) < Date.parse(record.createdAt) ||
    Date.parse(input.administeredAt) > Date.parse(createdAt) ||
    (record.releasedAt && Date.parse(createdAt) > Date.parse(record.releasedAt))
  )
    throw new Error('Medication note unavailable');
  return {
    ...input,
    id: row.id,
    hospitalId: record.hospitalId,
    medicalRecordId: record.id,
    administeredById: row.administeredById,
    administeredByName: row.administeredByName,
    createdAt,
  };
}
async function readMedicationNotes(
  tx: AuthTransaction,
  record: MedicalRecordSummary,
  p: number,
  key: string,
): Promise<ApiPage<RecordMedicationAdministration>> {
  const [result] = await tx.$queryRaw<
    { total: number; items: MedicationRow[] }[]
  >`
    WITH visible AS (SELECT * FROM "MedicationAdministration" WHERE "hospitalId"=${record.hospitalId}::uuid AND "medicalRecordId"=${record.id}::uuid AND (${record.releasedAt}::timestamptz IS NULL OR ("createdAt"<=${record.releasedAt}::timestamptz AND "administeredAt"<=${record.releasedAt}::timestamptz))),
    selected AS (SELECT * FROM visible ORDER BY "administeredAt" DESC,"createdAt" DESC,id OFFSET ${(p - 1) * PAGE_SIZE} LIMIT ${PAGE_SIZE}),
    projected AS (SELECT s."id",s."medicineName",s."dose",s."administeredAt",s."createdAt",s."administeredById",u."name" AS "administeredByName",s."prescriptionItemId",s."keyVersion",CASE WHEN s."keyVersion"=1 THEN pgp_sym_decrypt(s."noteCiphertext",${key}::text) END AS note FROM selected s JOIN "User" u ON u."id"=s."administeredById")
    SELECT (SELECT count(*)::int FROM visible) AS total,coalesce(jsonb_agg(to_jsonb(projected) ORDER BY "administeredAt" DESC,"createdAt" DESC,id),'[]'::jsonb) AS items FROM projected`;
  if (!result) throw new Error('Medication history unavailable');
  return page(
    result.items.map((r) => medicationProjection(r, record)),
    result.total,
    p,
    PAGE_SIZE,
  );
}
export async function appendMedicationNote(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  raw: MedicationAdministrationInput,
  key: unknown,
  context: AuditContext,
): Promise<RecordMedicationAdministration> {
  const input = medicationInput(raw);
  if (!input) bad();
  keyRequired(key);
  const row = await lockWritableRecord(
    tx,
    actor,
    'POST /medical-records/:id/medication-notes',
    id,
  );
  if (Date.parse(input.administeredAt) < row.createdAt.getTime()) bad();
  if (input.prescriptionItemId) {
    const [linked] = await tx.$queryRaw<
      { valid: boolean }[]
    >`SELECT EXISTS(SELECT 1 FROM "PrescriptionItem" i JOIN "Prescription" s ON s."hospitalId"=i."hospitalId" AND s."id"=i."prescriptionId" WHERE i."hospitalId"=${row.hospitalId}::uuid AND i."id"=${input.prescriptionItemId}::uuid AND s."medicalRecordId"=${row.id}::uuid AND s."signedAt" IS NOT NULL AND s."signedAt"<=${input.administeredAt}::timestamptz) AS valid`;
    if (!linked?.valid) missing();
  }
  const entryId = randomUUID();
  const [saved] = await tx.$queryRaw<
    { createdAt: Date }[]
  >`INSERT INTO "MedicationAdministration" ("id","hospitalId","medicalRecordId","administeredById","prescriptionItemId","medicineName","dose","administeredAt","noteCiphertext","keyVersion","createdAt") SELECT ${entryId}::uuid,${row.hospitalId}::uuid,${row.id}::uuid,${actor.id}::uuid,${input.prescriptionItemId ?? null}::uuid,${input.medicineName},${input.dose},${input.administeredAt}::timestamptz,pgp_sym_encrypt(${input.note ?? null}::text,${key}::text,'cipher-algo=aes256'),1,clock_timestamp() WHERE ${input.administeredAt}::timestamptz<=clock_timestamp() RETURNING "createdAt"`;
  if (!saved) bad();
  await audit(
    tx,
    actor,
    row,
    'MEDICATION_ADMINISTRATION_RECORDED',
    entryId,
    context,
  );
  return {
    ...input,
    id: entryId,
    hospitalId: row.hospitalId,
    medicalRecordId: row.id,
    administeredById: actor.id,
    administeredByName: actor.name,
    createdAt: saved.createdAt.toISOString(),
  };
}
