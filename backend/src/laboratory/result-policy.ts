import { isAuthId } from '../auth/auth-secrets';
import type { LabResultSubmission, LabResultEntry, LabStructuredResult, LabEvaluatedResult } from '@medcore/types';
import type { ReferenceRangeInput } from './catalogue-policy';

function object(raw: unknown, keys: readonly string[]) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) return null;
  const value = raw as Record<string, unknown>;
  return Object.keys(value).every(key => keys.includes(key)) ? value : null;
}
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.length > max || Array.from(value).some(c => {
    const code = c.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= 159) || (code >= 0xd800 && code <= 0xdfff && c.length === 1);
  })) return null;
  return value.trim() || null;
}
export function labResultSubmission(raw: unknown): LabResultSubmission | null {
  const body = object(raw, ['expectedRevision', 'results']);
  if (!body || typeof body.expectedRevision !== 'number' || !Number.isInteger(body.expectedRevision) || body.expectedRevision < 0 || body.expectedRevision >= 2147483647 || !Array.isArray(body.results) || body.results.length < 1 || body.results.length > 30) return null;
  const results: LabResultEntry[] = [];
  for (const rawItem of body.results) {
    const item = object(rawItem, ['testId', 'value', 'unit', 'attachmentId']);
    if (!item || !isAuthId(item.testId) || results.some(r => r.testId === item.testId)) return null;
    if (Object.hasOwn(item, 'attachmentId') && !isAuthId(item.attachmentId)) return null;
    if (item.value === null) {
      if (item.unit !== null || !isAuthId(item.attachmentId)) return null;
      results.push({ testId: item.testId, value: null, unit: null, attachmentId: item.attachmentId });
      continue;
    }
    const value = text(item.value, 500), unit = item.unit === null ? null : text(item.unit, 40);
    if (value === null || (item.unit !== null && unit === null)) return null;
    results.push({ testId: item.testId, value, unit, ...(isAuthId(item.attachmentId) ? { attachmentId: item.attachmentId } : {}) });
  }
  return { expectedRevision: body.expectedRevision, results };
}

// Reference bounds use Decimal(12,4). Compare integer ten-thousandths exactly.
function decimal(value: string): bigint | null {
  if (!/^-?(?:0|[1-9]\d{0,7})(?:\.\d{1,4})?$/.test(value)) return null;
  const [whole, fractional = ''] = value.split('.');
  return BigInt(whole + fractional.padEnd(4, '0'));
}
export type StoredReferenceRange = ReferenceRangeInput & { id: string };
export function evaluateLabResult(input: LabStructuredResult, ranges: readonly StoredReferenceRange[], ageYears: number, sex: string): LabEvaluatedResult | null {
  if (!Number.isInteger(ageYears) || ageYears < 0 || ageYears > 150) return null;
  if (ranges.length === 0) return { ...input, abnormal: null, referenceRange: null };
  const amount = decimal(input.value);
  if (amount === null || ranges.some(r => r.unit !== input.unit)) return null;
  const applicable = ranges.filter(r => (r.sex === null || r.sex === sex) && (r.minAgeYears === null || ageYears >= r.minAgeYears) && (r.maxAgeYears === null || ageYears <= r.maxAgeYears));
  if (applicable.length > 1) throw new Error('Ambiguous laboratory reference configuration');
  const range = applicable[0];
  if (!range) return { ...input, abnormal: null, referenceRange: null };
  const lower = range.lower === null ? null : decimal(range.lower), upper = range.upper === null ? null : decimal(range.upper);
  if ((range.lower !== null && lower === null) || (range.upper !== null && upper === null) || (lower !== null && upper !== null && lower > upper)) throw new Error('Invalid laboratory reference configuration');
  return {
    ...input,
    abnormal: lower === null && upper === null ? null : (lower !== null && amount < lower) || (upper !== null && amount > upper),
    referenceRange: { id: range.id, lower: range.lower, upper: range.upper },
  };
}
