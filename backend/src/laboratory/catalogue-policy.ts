export type RangeSex = 'female' | 'male' | 'other' | 'unknown';
export interface ReferenceRangeInput {
  unit: string;
  lower: string | null;
  upper: string | null;
  sex: RangeSex | null;
  minAgeYears: number | null;
  maxAgeYears: number | null;
}
export interface LabTestInput {
  name: string;
  category: string;
  charge: string;
  referenceRanges: ReferenceRangeInput[];
}
export interface LabTestUpdate {
  category: string;
  charge: string;
  active: boolean;
  referenceRanges?: ReferenceRangeInput[];
}
export interface LabCatalogueQuery {
  page: number;
  limit: number;
  search: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ALL' | null;
}
function record(value: unknown, keys: readonly string[], query = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && !(query && proto === null)) return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every(key => keys.includes(key)) ? row : null;
}
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.length > max || Array.from(value).some(c => {
    const code = c.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= 159);
  })) return null;
  return value.trim() || null;
}
function charge(value: unknown): string | null {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}
// Decimal(12,4): exact signed values, including zero; no floating-point conversion.
function bound(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d{0,7})(?:\.\d{1,4})?$/.test(value)) return undefined;
  const [whole, fraction = ''] = value.split('.');
  const result = `${whole}.${fraction.padEnd(4, '0')}`;
  return BigInt(result.replace('.', '')) === 0n ? '0.0000' : result;
}
function age(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 150);
}
function range(value: unknown): ReferenceRangeInput | null {
  const row = record(value, ['unit', 'lower', 'upper', 'sex', 'minAgeYears', 'maxAgeYears']);
  if (!row) return null;
  const unit = text(row.unit, 40), lower = bound(row.lower), upper = bound(row.upper);
  if (!unit || lower === undefined || upper === undefined || !age(row.minAgeYears) || !age(row.maxAgeYears)) return null;
  if (row.sex !== null && !['female', 'male', 'other', 'unknown'].includes(row.sex as string)) return null;
  if (lower !== null && upper !== null && BigInt(lower.replace('.', '')) > BigInt(upper.replace('.', ''))) return null;
  if ((row.minAgeYears ?? 0) > (row.maxAgeYears ?? 150)) return null;
  return { unit, lower, upper, sex: row.sex as RangeSex | null, minAgeYears: row.minAgeYears, maxAgeYears: row.maxAgeYears };
}
function ranges(value: unknown): ReferenceRangeInput[] | null {
  if (!Array.isArray(value) || value.length > 30) return null;
  const result: ReferenceRangeInput[] = [];
  for (const item of value) {
    const parsed = range(item);
    if (!parsed || result.some(r => r.unit !== parsed.unit || (
      (r.sex === null || parsed.sex === null || r.sex === parsed.sex) &&
      (r.minAgeYears ?? 0) <= (parsed.maxAgeYears ?? 150) &&
      (parsed.minAgeYears ?? 0) <= (r.maxAgeYears ?? 150)
    ))) return null;
    result.push(parsed);
  }
  return result;
}
export function labTestInput(raw: unknown): LabTestInput | null {
  const row = record(raw, ['name', 'category', 'charge', 'referenceRanges']);
  if (!row) return null;
  const name = text(row.name, 120), category = text(row.category, 120), price = charge(row.charge), referenceRanges = ranges(row.referenceRanges);
  return name && category && price !== null && referenceRanges !== null ? { name, category, charge: price, referenceRanges } : null;
}
export function labTestUpdate(raw: unknown): LabTestUpdate | null {
  const row = record(raw, ['category', 'charge', 'active', 'referenceRanges']);
  if (!row) return null;
  const category = text(row.category, 120), price = charge(row.charge);
  if (!category || price === null || typeof row.active !== 'boolean') return null;
  if (row.referenceRanges === undefined) return { category, charge: price, active: row.active };
  const referenceRanges = ranges(row.referenceRanges);
  return referenceRanges === null ? null : { category, charge: price, active: row.active, referenceRanges };
}
export function labCatalogueQuery(raw: unknown): LabCatalogueQuery | null {
  const row = record(raw, ['page', 'limit', 'search', 'status'], true);
  if (!row) return null;
  const positive = (value: unknown, fallback: number, max: number) => value === undefined ? fallback : typeof value === 'string' && /^[1-9]\d{0,5}$/.test(value) && Number(value) <= max ? Number(value) : null;
  const page = positive(row.page, 1, 100000), limit = positive(row.limit, 20, 100);
  const search = row.search === undefined || row.search === '' ? '' : text(row.search, 120);
  if (!page || !limit || search === null || (row.status !== undefined && !['ACTIVE', 'INACTIVE', 'ALL'].includes(row.status as string))) return null;
  return { page, limit, search, status: (row.status as LabCatalogueQuery['status']) ?? null };
}
