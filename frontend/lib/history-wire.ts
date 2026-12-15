import type { MedicalHistoryInput } from '@medcore/types';

const shape: Record<MedicalHistoryInput['kind'], readonly string[]> = {
  ALLERGY: ['substance', 'reaction'],
  MEDICATION: ['name', 'details', 'startedOn', 'endedOn'],
  VACCINATION: ['vaccine', 'date', 'batchNumber', 'nextDueDate'],
  FAMILY: ['condition', 'relative'],
};
function day(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    v >= '1900-01-01' &&
    v <= '9999-12-31' &&
    Number.isFinite(Date.parse(v + 'T00:00:00Z')) &&
    new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v
  );
}
function text(v: unknown, max: number): string | null {
  return typeof v === 'string' &&
    !!v.trim() &&
    v.length <= max &&
    !Array.from(v).some((c) => {
      const n = c.charCodeAt(0);
      return n < 32 || (n >= 127 && n <= 159);
    })
    ? v.trim()
    : null;
}
export function historyInput(
  value: unknown,
  project = false,
): MedicalHistoryInput | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return null;
  const r = value as Record<string, unknown>,
    kind = r.kind;
  if (typeof kind !== 'string' || !Object.hasOwn(shape, kind)) return null;
  if (
    !project &&
    Object.keys(r).some(
      (k) =>
        k !== 'kind' && !shape[kind as MedicalHistoryInput['kind']].includes(k),
    )
  )
    return null;
  if (kind === 'ALLERGY') {
    const substance = text(r.substance, 160),
      reaction = text(r.reaction, 1000);
    return substance && reaction ? { kind, substance, reaction } : null;
  }
  if (kind === 'MEDICATION') {
    const name = text(r.name, 160),
      details = text(r.details, 1000),
      startedOn = r.startedOn,
      endedOn = r.endedOn;
    if (
      !name ||
      !details ||
      (startedOn !== undefined && !day(startedOn)) ||
      (endedOn !== undefined && !day(endedOn)) ||
      (typeof startedOn === 'string' &&
        typeof endedOn === 'string' &&
        endedOn < startedOn)
    )
      return null;
    return {
      kind,
      name,
      details,
      ...(typeof startedOn === 'string' ? { startedOn } : {}),
      ...(typeof endedOn === 'string' ? { endedOn } : {}),
    };
  }
  if (kind === 'VACCINATION') {
    const vaccine = text(r.vaccine, 160),
      date = r.date,
      batchNumber =
        r.batchNumber === undefined ? undefined : text(r.batchNumber, 100),
      nextDueDate = r.nextDueDate;
    if (
      !vaccine ||
      !day(date) ||
      batchNumber === null ||
      (nextDueDate !== undefined && (!day(nextDueDate) || nextDueDate < date))
    )
      return null;
    return {
      kind,
      vaccine,
      date,
      ...(batchNumber ? { batchNumber } : {}),
      ...(typeof nextDueDate === 'string' ? { nextDueDate } : {}),
    };
  }
  if (kind === 'FAMILY') {
    const condition = text(r.condition, 160),
      relative = r.relative === undefined ? undefined : text(r.relative, 100);
    return condition && relative !== null
      ? { kind, condition, ...(relative ? { relative } : {}) }
      : null;
  }
  return null;
}

import type {
  MedicalHistoryEntry,
  MedicalRecordSummary,
  CurrentUser,
} from '@medcore/types';
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
export function historyProjection(
  value: unknown,
  record: MedicalRecordSummary,
  user: CurrentUser,
): MedicalHistoryEntry | null {
  const body = historyInput(value, true);
  if (!body || !value || typeof value !== 'object') return null;
  const r = value as Record<string, unknown>;
  if (
    !uuid(r.id) ||
    r.hospitalId !== record.hospitalId ||
    r.patientId !== record.patientId ||
    (r.medicalRecordId !== null && !uuid(r.medicalRecordId)) ||
    typeof r.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(r.createdAt)) ||
    new Date(r.createdAt).toISOString() !== r.createdAt
  )
    return null;
  if (
    user.role === 'PATIENT' &&
    (r.medicalRecordId !== record.id ||
      !record.releasedAt ||
      r.createdAt > record.releasedAt)
  )
    return null;
  return {
    ...body,
    id: r.id,
    hospitalId: record.hospitalId,
    patientId: record.patientId,
    medicalRecordId: r.medicalRecordId,
    createdAt: r.createdAt,
  };
}
