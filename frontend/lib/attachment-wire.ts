import type {
  CurrentUser,
  MedicalRecordSummary,
  RecordAttachment,
} from '@medcore/types';
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
export function attachmentFileInfo(
  name: unknown,
  mime: unknown,
  size: unknown,
): boolean {
  if (
    typeof name !== 'string' ||
    name.length > 120 ||
    !/^([A-Za-z0-9][A-Za-z0-9 _-]{0,110})\.(pdf|png|jpg|jpeg)$/i.test(name) ||
    /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])\./i.test(name) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_ATTACHMENT_BYTES
  )
    return false;
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return (
    mime ===
    (ext === 'pdf'
      ? 'application/pdf'
      : ext === 'png'
        ? 'image/png'
        : 'image/jpeg')
  );
}
export function attachmentProjection(
  value: unknown,
  record: MedicalRecordSummary,
): RecordAttachment | null {
  if (
    !object(value) ||
    !uuid(value.id) ||
    value.hospitalId !== record.hospitalId ||
    value.medicalRecordId !== record.id ||
    typeof value.fileName !== 'string' ||
    typeof value.mimeType !== 'string' ||
    typeof value.sizeBytes !== 'number' ||
    !attachmentFileInfo(value.fileName, value.mimeType, value.sizeBytes) ||
    typeof value.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(value.createdAt)) ||
    new Date(value.createdAt).toISOString() !== value.createdAt ||
    (record.releasedAt !== null && value.createdAt > record.releasedAt)
  )
    return null;
  return {
    id: value.id,
    hospitalId: record.hospitalId,
    medicalRecordId: record.id,
    fileName: value.fileName,
    mimeType: value.mimeType,
    sizeBytes: value.sizeBytes,
    createdAt: value.createdAt,
  };
}
export function mayUploadAttachment(
  user: CurrentUser,
  record: MedicalRecordSummary,
) {
  return (
    user.role === 'DOCTOR' &&
    user.doctorId === record.doctorId &&
    user.hospitalId === record.hospitalId &&
    record.status === 'IN_PROGRESS' &&
    record.releasedAt === null &&
    record.canAddNotes &&
    user.permissions.includes('POST /medical-records/:id/attachments')
  );
}
