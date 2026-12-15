import { randomUUID } from 'node:crypto';
import type {
  ApiPage,
  Attachment,
  CurrentUser,
  Prescription,
  PrescriptionInput,
  PrescriptionMedicine,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import { isAuthId } from '../auth/auth-secrets';
import { validClinicalKey } from '../database/clinical-key';
import { lockPatientIdentity } from '../patients/patient-identity';
import {
  LocalAttachmentStorage,
  attachmentHash,
  storageKey,
} from '../medical-records/attachment-storage';
import {
  parseDocument,
  type PrescriptionDocument,
} from './prescription-document';
import {
  prescriptionActor,
  prescriptionInput,
  signatureFile,
  type PrescriptionQuery,
  type MedicineQuery,
  MAX_SIGNATURE_BYTES,
} from './prescription-policy';
function forbidden(): never {
  throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
}
function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}
function bad(): never {
  throw new AuthHttpError(
    400,
    'VALIDATION_ERROR',
    'Invalid prescription input.',
  );
}
function conflict(message: string): never {
  throw new AuthHttpError(409, 'PRESCRIPTION_STATE', message);
}
function requireKey(key: unknown): asserts key is string {
  if (!validClinicalKey(key))
    throw new AuthHttpError(
      503,
      'SERVICE_UNAVAILABLE',
      'Clinical service unavailable.',
    );
}
function scope(
  actor: CurrentUser,
  permission: Parameters<typeof prescriptionActor>[1],
) {
  if (!prescriptionActor(actor, permission) || !actor.hospitalId) forbidden();
  return actor.hospitalId;
}
function page<T>(
  data: T[],
  total: number,
  q: { page: number; limit: number },
): ApiPage<T> {
  return {
    success: true,
    data,
    meta: {
      page: q.page,
      limit: q.limit,
      total,
      totalPages: Math.ceil(total / q.limit),
    },
  };
}
export async function searchMedicines(
  tx: AuthTransaction,
  actor: CurrentUser,
  q: MedicineQuery,
): Promise<ApiPage<PrescriptionMedicine>> {
  const hospitalId = scope(actor, 'GET /medicines');
  if (q.lowStock && actor.role !== 'PHARMACIST') forbidden();
  const [result] = await tx.$queryRaw<
    {
      total: number;
      items: (PrescriptionMedicine & { strength: string | null })[];
    }[]
  >`WITH visible AS (
    SELECT m."id",m."hospitalId",m."name",m."form"::text AS form,m."category",m."strength",m."reorderLevel",coalesce((SELECT sum(b."quantity") FROM "MedicineBatch" b JOIN "Hospital" h ON h."id"=b."hospitalId" WHERE b."hospitalId"=m."hospitalId" AND b."medicineId"=m."id" AND NOT b."quarantined" AND b."manufacturedOn"<=(clock_timestamp() AT TIME ZONE h."timeZone")::date AND b."expiresOn">=(clock_timestamp() AT TIME ZONE h."timeZone")::date),0)::bigint AS "availableQuantity" FROM "Medicine" m WHERE m."hospitalId"=${hospitalId}::uuid AND m."active" AND (${q.search}='' OR strpos(lower(m."name"),lower(${q.search}))>0 OR strpos(lower(coalesce(m."strength",'')),lower(${q.search}))>0) AND (${q.category ?? null}::text IS NULL OR m."category"=${q.category ?? null})
  ), filtered AS (SELECT * FROM visible WHERE NOT ${q.lowStock === true}::boolean OR "availableQuantity"<"reorderLevel"), selected AS (SELECT * FROM filtered ORDER BY lower(name),id OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit}) SELECT (SELECT count(*)::int FROM filtered) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY lower(name),id),'[]'::jsonb) AS items FROM selected`;
  if (!result) throw new Error('Medicine catalogue unavailable');
  return page(
    result.items.map((m) => ({
      id: m.id,
      hospitalId,
      name: m.name,
      form: m.form,
      category: m.category,
      reorderLevel: m.reorderLevel,
      availableQuantity: m.availableQuantity,
      ...(m.strength ? { strength: m.strength } : {}),
    })),
    result.total,
    q,
  );
}
interface StoredSignature extends Attachment {
  hospitalId: string;
  storageKey: string;
  sha256: string;
}
async function audit(
  tx: AuthTransaction,
  actor: CurrentUser,
  hospitalId: string,
  action: string,
  entityType: string,
  id: string,
  context: AuditContext,
) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata","createdAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actor.id}::uuid,${action},${entityType},${id},${context.ip},${context.requestId},'{}'::jsonb,clock_timestamp())`;
}
export async function saveSignature(
  tx: AuthTransaction,
  actor: CurrentUser,
  doctorId: string,
  raw: unknown,
  key: unknown,
  context: AuditContext,
  storage = new LocalAttachmentStorage(),
): Promise<Attachment> {
  const hospitalId = scope(actor, 'POST /doctors/:id/signature');
  if (!isAuthId(doctorId) || actor.doctorId !== doctorId) missing();
  const file = signatureFile(raw);
  if (!file) bad();
  requireKey(key);
  const [doctor] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT "id" FROM "Doctor" WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${doctorId}::uuid AND "userId"=${actor.id}::uuid AND "active" AND "deletedAt" IS NULL FOR UPDATE`;
  if (!doctor) missing();
  const id = randomUUID(),
    name = 'signature.png',
    hash = attachmentHash(file.buffer);
  await tx.$executeRaw`INSERT INTO "Attachment" ("id","hospitalId","storageKey","fileName","mimeType","sizeBytes","sha256","status","uploadedById","updatedAt") VALUES (${id}::uuid,${hospitalId}::uuid,${storageKey(hospitalId, id)},${name},'image/png',${file.size}::int,${hash},'AVAILABLE',${actor.id}::uuid,clock_timestamp())`;
  await tx.$executeRaw`UPDATE "Doctor" SET "signatureAttachmentId"=${id}::uuid,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${doctorId}::uuid`;
  await audit(
    tx,
    actor,
    hospitalId,
    'DOCTOR_SIGNATURE_UPDATED',
    'Doctor',
    doctorId,
    context,
  );
  await storage.write(hospitalId, id, file.buffer, key);
  return { id, fileName: name, mimeType: 'image/png', sizeBytes: file.size };
}
interface Encounter {
  id: string;
  patientId: string;
  patientName: string;
  patientNumber: string;
  doctorId: string;
  doctorName: string;
  status: string;
  releasedAt: Date | null;
  signatureId: string | null;
  hospitalName: string;
  hospitalAddress: string | null;
  timeZone: string;
  specialisation: string;
  licenseNumber: string | null;
  documentAt: Date;
}
export async function issuePrescription(
  tx: AuthTransaction,
  actor: CurrentUser,
  raw: PrescriptionInput,
  key: unknown,
  context: AuditContext,
  storage = new LocalAttachmentStorage(),
): Promise<Prescription> {
  const hospitalId = scope(actor, 'POST /prescriptions'),
    input = prescriptionInput(raw);
  if (!input) bad();
  requireKey(key);
  await lockPatientIdentity(tx, hospitalId);
  const [r] = await tx.$queryRaw<
    Encounter[]
  >`SELECT r."id",r."patientId",p."name" AS "patientName",p."patientNumber",r."doctorId",u."name" AS "doctorName",a."status"::text AS status,r."releasedAt",d."signatureAttachmentId" AS "signatureId",h."name" AS "hospitalName",h."timeZone",d."specialisation",d."licenseNumber",(SELECT concat_ws(', ',adr."line1",NULLIF(adr."line2",''),adr."city",adr."state",adr."postalCode",adr."country") FROM "Address" adr WHERE adr."hospitalId"=h."id" AND adr."kind"='HOSPITAL' ORDER BY adr."createdAt",adr."id" LIMIT 1) AS "hospitalAddress",date_trunc('milliseconds',clock_timestamp()) AS "documentAt" FROM "MedicalRecord" r JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId" JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId" JOIN "Doctor" d ON d."hospitalId"=r."hospitalId" AND d."id"=r."doctorId" JOIN "User" u ON u."id"=d."userId" JOIN "Hospital" h ON h."id"=r."hospitalId" WHERE r."hospitalId"=${hospitalId}::uuid AND r."id"=${input.medicalRecordId}::uuid AND d."id"=${actor.doctorId}::uuid AND d."userId"=${actor.id}::uuid AND d."active" AND d."deletedAt" IS NULL AND p."deletedAt" IS NULL AND a."deletedAt" IS NULL AND EXISTS(SELECT 1 FROM "PatientCareAssignment" c WHERE c."hospitalId"=r."hospitalId" AND c."patientId"=r."patientId" AND c."staffId"=${actor.id}::uuid AND c."startsAt"<=clock_timestamp() AND (c."endsAt" IS NULL OR c."endsAt">clock_timestamp())) FOR UPDATE OF p,a,r`;
  if (!r) missing();
  if (r.status !== 'IN_PROGRESS' || r.releasedAt)
    conflict('The encounter is not open.');
  const [prior] = await tx.$queryRaw<
    { used: boolean }[]
  >`SELECT EXISTS(SELECT 1 FROM "Prescription" WHERE "hospitalId"=${hospitalId}::uuid AND "medicalRecordId"=${r.id}::uuid) AS used`;
  if (!prior || prior.used)
    conflict('A prescription already exists for this encounter.');
  if (!r.signatureId)
    conflict('Upload your signature before issuing a prescription.');
  const [signature] = await tx.$queryRaw<
    StoredSignature[]
  >`SELECT "id","hospitalId","storageKey","fileName","mimeType","sizeBytes","sha256" FROM "Attachment" WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${r.signatureId}::uuid AND "uploadedById"=${actor.id}::uuid AND "status"='AVAILABLE' AND "mimeType"='image/png'`;
  if (
    !signature ||
    signature.storageKey !== storageKey(hospitalId, r.signatureId) ||
    signature.sizeBytes > MAX_SIGNATURE_BYTES
  )
    conflict('Upload a valid signature before issuing a prescription.');
  const signatureBytes = await storage.read(signature, key, signature.sha256);
  if (
    !signatureFile({
      originalname: signature.fileName,
      mimetype: signature.mimeType,
      size: signatureBytes.length,
      buffer: signatureBytes,
    })
  )
    conflict('Upload a valid signature before issuing a prescription.');
  const ids = input.items.map((i) => i.medicineId).sort();
  const medicines = await tx.$queryRaw<
    {
      id: string;
      name: string;
      form: PrescriptionInput['items'][number]['form'];
      strength: string | null;
    }[]
  >`SELECT "id","name","form"::text AS form,"strength" FROM "Medicine" WHERE "hospitalId"=${hospitalId}::uuid AND "id" IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) AND "active" ORDER BY "id" FOR SHARE`;
  if (
    medicines.length !== ids.length ||
    input.items.some(
      (i) => !medicines.some((m) => m.id === i.medicineId && m.form === i.form),
    )
  )
    bad();
  const id = randomUUID(),
    issuedAt = r.documentAt.toISOString();
  const items = input.items.map((i) => {
    const m = medicines.find((m) => m.id === i.medicineId)!;
    return {
      ...i,
      medicineName: m.name,
      ...(m.strength ? { strength: m.strength } : {}),
    };
  });
  const document: PrescriptionDocument = {
    version: 1,
    id,
    hospitalId,
    medicalRecordId: r.id,
    patientId: r.patientId,
    doctorId: r.doctorId,
    signatureId: signature.id,
    signatureDigest: signature.sha256,
    hospitalName: r.hospitalName,
    hospitalAddress: r.hospitalAddress,
    timeZone: r.timeZone,
    patientName: r.patientName,
    patientNumber: r.patientNumber,
    doctorName: r.doctorName,
    specialisation: r.specialisation,
    licenseNumber: r.licenseNumber,
    issuedAt,
    signedAt: issuedAt,
    items,
  };
  const snapshot = JSON.stringify(document);
  if (!parseDocument(snapshot, documentIdentity(document)))
    throw new AuthHttpError(
      409,
      'PRESCRIPTION_STATE',
      'Check the hospital, doctor and patient document details.',
    );
  await tx.$executeRaw`INSERT INTO "Prescription" ("id","hospitalId","medicalRecordId","signatureAttachmentId","issuedAt","updatedAt") VALUES (${id}::uuid,${hospitalId}::uuid,${r.id}::uuid,${signature.id}::uuid,${r.documentAt}::timestamptz,clock_timestamp())`;
  for (const i of input.items)
    await tx.$executeRaw`INSERT INTO "PrescriptionItem" ("id","hospitalId","prescriptionId","medicineId","form","dosage","frequency","durationDays","instructionsCiphertext","keyVersion") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${id}::uuid,${i.medicineId}::uuid,${i.form}::"MedicineForm",${i.dosage},${i.frequency}::"DosageFrequency",${i.durationDays}::int,pgp_sym_encrypt(${i.instructions ?? null}::text,${key}::text,'cipher-algo=aes256'),1)`;
  const [saved] = await tx.$queryRaw<
    { issuedAt: Date; signedAt: Date }[]
  >`UPDATE "Prescription" SET "signedAt"="issuedAt","snapshotCiphertext"=pgp_sym_encrypt(${snapshot}::text,${key}::text,'cipher-algo=aes256'),"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid AND "signedAt" IS NULL RETURNING "issuedAt","signedAt"`;
  if (
    !saved ||
    saved.issuedAt.toISOString() !== issuedAt ||
    saved.signedAt.toISOString() !== issuedAt
  )
    throw new Error('Prescription finalization unavailable');
  await audit(
    tx,
    actor,
    hospitalId,
    'PRESCRIPTION_ISSUED',
    'Prescription',
    id,
    context,
  );
  return {
    id,
    hospitalId,
    medicalRecordId: r.id,
    patientId: r.patientId,
    patientName: r.patientName,
    patientNumber: r.patientNumber,
    doctorId: r.doctorId,
    doctorName: r.doctorName,
    issuedAt,
    signedAt: issuedAt,
    fulfillmentStatus: 'PENDING',
    pdfAvailable: true,
    items,
  };
}
interface PrescriptionRow extends Omit<
  Prescription,
  'items' | 'issuedAt' | 'signedAt' | 'fulfilledAt'
> {
  fulfilledAt?: Date | string | null;
  issuedAt: Date | string;
  signedAt: Date | string;
  signatureId: string;
}
export async function listPrescriptions(
  tx: AuthTransaction,
  actor: CurrentUser,
  q: PrescriptionQuery,
  key: unknown,
): Promise<ApiPage<Prescription>> {
  const hospitalId = scope(actor, 'GET /prescriptions');
  if (q.pharmacyView && actor.role !== 'PHARMACIST') forbidden();
  if (
    actor.role === 'PATIENT' &&
    q.patientId &&
    q.patientId !== actor.patientId
  )
    missing();
  requireKey(key);
  const [result] = await tx.$queryRaw<
    { total: number; items: PrescriptionRow[] }[]
  >`WITH visible AS (SELECT s."id",s."hospitalId",s."medicalRecordId",r."patientId",p."name" AS "patientName",p."patientNumber",r."doctorId",u."name" AS "doctorName",s."issuedAt",s."signedAt",s."fulfillmentStatus"::text AS "fulfillmentStatus",s."signatureAttachmentId" AS "signatureId",s."snapshotCiphertext" IS NOT NULL AS "pdfAvailable",f."fulfilledAt" FROM "Prescription" s JOIN "MedicalRecord" r ON r."hospitalId"=s."hospitalId" AND r."id"=s."medicalRecordId" JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId" JOIN "Doctor" d ON d."hospitalId"=r."hospitalId" AND d."id"=r."doctorId" JOIN "User" u ON u."id"=d."userId" JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" LEFT JOIN LATERAL (SELECT max(disp."fulfilledAt") AS "fulfilledAt" FROM "Dispense" disp WHERE disp."hospitalId"=s."hospitalId" AND disp."prescriptionId"=s."id" HAVING count(*)=1) f ON ${q.pharmacyView === 'history'}::boolean WHERE s."hospitalId"=${hospitalId}::uuid AND s."signedAt" IS NOT NULL AND s."signatureAttachmentId" IS NOT NULL AND a."deletedAt" IS NULL AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId" AND a."status" IN ('IN_PROGRESS','COMPLETED') AND (NOT ${q.pharmacyView === 'queue'}::boolean OR s."fulfillmentStatus" IN ('PENDING','VERIFIED')) AND (NOT ${q.pharmacyView === 'history'}::boolean OR (s."fulfillmentStatus"='FULFILLED' AND f."fulfilledAt">=s."signedAt")) AND (${q.patientId ?? null}::uuid IS NULL OR r."patientId"=${q.patientId ?? null}::uuid) AND (${q.medicalRecordId ?? null}::uuid IS NULL OR r."id"=${q.medicalRecordId ?? null}::uuid) AND (${actor.role === 'DOCTOR'}::boolean AND r."doctorId"=${actor.doctorId ?? null}::uuid OR ${actor.role === 'PHARMACIST'}::boolean OR ${actor.role === 'PATIENT'}::boolean AND r."patientId"=${actor.patientId ?? null}::uuid AND p."deletedAt" IS NULL AND a."status"='COMPLETED' AND r."releasedAt" IS NOT NULL AND s."signedAt"<=r."releasedAt")), selected AS (SELECT * FROM visible ORDER BY coalesce("fulfilledAt","issuedAt") DESC,id OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit}) SELECT (SELECT count(*)::int FROM visible) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY coalesce("fulfilledAt","issuedAt") DESC,id),'[]'::jsonb) AS items FROM selected`;
  if (!result) throw new Error('Prescription list unavailable');
  const rows: Prescription[] = [];
  for (const s of result.items) {
    const history = q.pharmacyView === 'history' && s.fulfilledAt
      ? { fulfilledAt: new Date(s.fulfilledAt).toISOString() } : {};
    if (s.pdfAvailable) {
      const doc = await loadDocument(tx, s, key);
      rows.push({
        id: s.id,
        hospitalId,
        medicalRecordId: s.medicalRecordId,
        patientId: s.patientId,
        patientName: doc.patientName,
        patientNumber: doc.patientNumber,
        doctorId: s.doctorId,
        doctorName: doc.doctorName,
        issuedAt: doc.issuedAt,
        signedAt: doc.signedAt,
        fulfillmentStatus: s.fulfillmentStatus,
        ...history,
        pdfAvailable: true,
        items: doc.items,
      });
      continue;
    }
    const items = await tx.$queryRaw<
      (Prescription['items'][number] & {
        instructions: string | null;
        strength: string | null;
      })[]
    >`SELECT i."medicineId",m."name" AS "medicineName",m."strength",i."form"::text AS form,i."dosage",i."frequency"::text AS frequency,i."durationDays",pgp_sym_decrypt(i."instructionsCiphertext",${key}::text) AS instructions FROM "PrescriptionItem" i JOIN "Medicine" m ON m."hospitalId"=i."hospitalId" AND m."id"=i."medicineId" WHERE i."hospitalId"=${hospitalId}::uuid AND i."prescriptionId"=${s.id}::uuid ORDER BY i."createdAt",i."id" LIMIT 12`;
    rows.push({
      id: s.id,
      hospitalId,
      medicalRecordId: s.medicalRecordId,
      patientId: s.patientId,
      patientName: s.patientName,
      patientNumber: s.patientNumber,
      doctorId: s.doctorId,
      doctorName: s.doctorName,
      issuedAt: new Date(s.issuedAt).toISOString(),
      signedAt: new Date(s.signedAt).toISOString(),
      fulfillmentStatus: s.fulfillmentStatus,
      ...history,
      pdfAvailable: false,
      items: items.map((i) => ({
        medicineId: i.medicineId,
        medicineName: i.medicineName,
        form: i.form,
        dosage: i.dosage,
        frequency: i.frequency,
        durationDays: i.durationDays,
        ...(i.instructions ? { instructions: i.instructions } : {}),
        ...(i.strength ? { strength: i.strength } : {}),
      })),
    });
  }
  return page(rows, result.total, q);
}

type DocumentRow = {
  id: string;
  hospitalId: string;
  medicalRecordId: string;
  patientId: string;
  doctorId: string;
  signatureId: string;
  issuedAt: Date | string;
  signedAt: Date | string;
  pdfAvailable?: boolean;
};
function documentIdentity(row: DocumentRow) {
  return {
    id: row.id,
    hospitalId: row.hospitalId,
    medicalRecordId: row.medicalRecordId,
    patientId: row.patientId,
    doctorId: row.doctorId,
    signatureId: row.signatureId,
    issuedAt: new Date(row.issuedAt).toISOString(),
    signedAt: new Date(row.signedAt).toISOString(),
  };
}
async function loadDocument(
  tx: AuthTransaction,
  row: DocumentRow,
  key: string,
): Promise<PrescriptionDocument> {
  const [saved] = await tx.$queryRaw<
    { snapshot: string | null }[]
  >`SELECT pgp_sym_decrypt("snapshotCiphertext",${key}::text) AS snapshot FROM "Prescription" WHERE "hospitalId"=${row.hospitalId}::uuid AND "id"=${row.id}::uuid AND "medicalRecordId"=${row.medicalRecordId}::uuid`;
  const doc = parseDocument(saved?.snapshot, documentIdentity(row));
  if (!doc)
    throw new AuthHttpError(
      503,
      'PDF_UNAVAILABLE',
      'Signed document unavailable.',
    );
  return doc;
}
export async function authorizePrescriptionPdf(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
): Promise<DocumentRow> {
  const hospitalId = scope(actor, 'GET /prescriptions/:id/pdf');
  if (!isAuthId(id)) missing();
  const [row] = await tx.$queryRaw<
    DocumentRow[]
  >`SELECT s."id",s."hospitalId",s."medicalRecordId",r."patientId",r."doctorId",s."signatureAttachmentId" AS "signatureId",s."issuedAt",s."signedAt",s."snapshotCiphertext" IS NOT NULL AS "pdfAvailable" FROM "Prescription" s JOIN "MedicalRecord" r ON r."hospitalId"=s."hospitalId" AND r."id"=s."medicalRecordId" JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId" JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId" WHERE s."hospitalId"=${hospitalId}::uuid AND s."id"=${id}::uuid AND s."signedAt" IS NOT NULL AND s."signatureAttachmentId" IS NOT NULL AND a."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED') AND ((${actor.role === 'DOCTOR'}::boolean AND r."doctorId"=${actor.doctorId ?? null}::uuid) OR (${actor.role === 'PATIENT'}::boolean AND r."patientId"=${actor.patientId ?? null}::uuid AND p."deletedAt" IS NULL AND a."status"='COMPLETED' AND r."releasedAt" IS NOT NULL AND s."signedAt"<=r."releasedAt"))`;
  if (!row) missing();
  if (!row.pdfAvailable)
    throw new AuthHttpError(
      409,
      'PDF_UNAVAILABLE',
      'This prescription predates signed document snapshots.',
    );
  return row;
}
export async function readPrescriptionDocument(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  key: unknown,
  storage = new LocalAttachmentStorage(),
): Promise<{ document: PrescriptionDocument; signature: Buffer }> {
  const row = await authorizePrescriptionPdf(tx, actor, id);
  requireKey(key);
  const document = await loadDocument(tx, row, key);
  const [signature] = await tx.$queryRaw<
    StoredSignature[]
  >`SELECT a."id",a."hospitalId",a."storageKey",a."fileName",a."mimeType",a."sizeBytes",a."sha256" FROM "Attachment" a JOIN "Doctor" d ON d."hospitalId"=a."hospitalId" AND d."userId"=a."uploadedById" WHERE a."hospitalId"=${row.hospitalId}::uuid AND a."id"=${row.signatureId}::uuid AND d."id"=${row.doctorId}::uuid AND a."status"='AVAILABLE' AND a."mimeType"='image/png'`;
  if (
    !signature ||
    signature.storageKey !== storageKey(row.hospitalId, row.signatureId) ||
    signature.sha256 !== document.signatureDigest ||
    signature.sizeBytes > MAX_SIGNATURE_BYTES
  )
    throw new AuthHttpError(
      503,
      'PDF_UNAVAILABLE',
      'Original signature unavailable.',
    );
  const bytes = await storage.read(signature, key, document.signatureDigest);
  if (
    !signatureFile({
      originalname: signature.fileName,
      mimetype: signature.mimeType,
      size: bytes.length,
      buffer: bytes,
    }) ||
    attachmentHash(bytes) !== document.signatureDigest
  )
    throw new AuthHttpError(
      503,
      'PDF_UNAVAILABLE',
      'Original signature unavailable.',
    );
  return { document, signature: bytes };
}
