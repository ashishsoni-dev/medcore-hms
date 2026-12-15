import { isAuthId } from '../auth/auth-secrets';

export const MAX_STOCK = 2_147_483_647;
const forms = ['TABLET', 'CAPSULE', 'SYRUP', 'INJECTION', 'TOPICAL'] as const;
export type MedicineForm = (typeof forms)[number];
export interface MedicineInput {
  name: string;
  form: MedicineForm;
  category: string;
  strength: string | null;
  reorderLevel: number;
}
export interface BatchInput {
  medicineId: string;
  batchNumber: string;
  manufacturedOn: string;
  expiresOn: string;
  quantity: number;
  unitCost: string;
  mrp: string;
}
export type BatchStatus = 'AVAILABLE' | 'EXPIRED' | 'EXPIRING' | 'QUARANTINED' | 'EMPTY';
export interface InventoryQuery {
  page: number;
  limit: number;
  search: string;
  medicineId: string | null;
  batchId: string | null;
  status: BatchStatus | null;
}
function object(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every((key) => keys.includes(key)) ? row : null;
}
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 31 || code === 127) return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}
function money(value: unknown): string | null {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(value)) return null;
  const [whole, decimal = ''] = value.split('.');
  return `${whole}.${decimal.padEnd(2, '0')}`;
}
function minor(value: string): bigint {
  return BigInt(value.replace('.', ''));
}
function date(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
export function medicineInput(value: unknown): MedicineInput | null {
  const row = object(value, ['name', 'form', 'category', 'strength', 'reorderLevel']);
  if (!row) return null;
  const name = text(row.name, 120), category = text(row.category, 120);
  const strength = row.strength === undefined || row.strength === null || row.strength === '' ? null : text(row.strength, 80);
  if (!name || !category || !forms.includes(row.form as MedicineForm) || !integer(row.reorderLevel, 0, MAX_STOCK) || (strength === null && row.strength !== undefined && row.strength !== null && row.strength !== '')) return null;
  return { name, category, strength, form: row.form as MedicineForm, reorderLevel: row.reorderLevel };
}
/** Identity and formulation cannot be edited through the inventory metadata endpoint. */
export function medicineUpdate(value: unknown): { category: string; reorderLevel: number } | null {
  const row = object(value, ['category', 'reorderLevel']);
  if (!row || !integer(row.reorderLevel, 0, MAX_STOCK)) return null;
  const category = text(row.category, 120);
  return category ? { category, reorderLevel: row.reorderLevel } : null;
}
export function batchInput(value: unknown): BatchInput | null {
  const row = object(value, ['medicineId', 'batchNumber', 'manufacturedOn', 'expiresOn', 'quantity', 'unitCost', 'mrp']);
  if (!row) return null;
  const batchNumber = text(row.batchNumber, 80), unitCost = money(row.unitCost), mrp = money(row.mrp);
  if (!isAuthId(row.medicineId) || !batchNumber || !date(row.manufacturedOn) || !date(row.expiresOn) || row.expiresOn <= row.manufacturedOn || !integer(row.quantity, 1, MAX_STOCK) || unitCost === null || mrp === null || minor(mrp) < minor(unitCost)) return null;
  return { medicineId: row.medicineId, batchNumber, manufacturedOn: row.manufacturedOn, expiresOn: row.expiresOn, quantity: row.quantity, unitCost, mrp };
}
export type AdjustmentReason = 'STOCK_COUNT' | 'DAMAGED' | 'RETURN_TO_SUPPLIER';
export function adjustmentInput(value: unknown): { quantityDelta: number; reason: AdjustmentReason } | null {
  const row = object(value, ['quantityDelta', 'reason']);
  if (!row || !integer(row.quantityDelta, -MAX_STOCK, MAX_STOCK) || row.quantityDelta === 0 || !['STOCK_COUNT', 'DAMAGED', 'RETURN_TO_SUPPLIER'].includes(row.reason as string) || (row.quantityDelta > 0 && row.reason !== 'STOCK_COUNT')) return null;
  return { quantityDelta: row.quantityDelta, reason: row.reason as AdjustmentReason };
}
export function quarantineInput(value: unknown): { reason: 'EXPIRED' | 'QUALITY_CONCERN' } | null {
  const row = object(value, ['reason']);
  return row && (row.reason === 'EXPIRED' || row.reason === 'QUALITY_CONCERN') ? { reason: row.reason } : null;
}
function positive(value: unknown, fallback: number, max: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d{0,5}$/.test(value)) return null;
  const result = Number(value);
  return result <= max ? result : null;
}
export function inventoryQuery(value: unknown, movement = false): InventoryQuery | null {
  const row = object(value, movement ? ['page', 'limit', 'medicineId', 'batchId'] : ['page', 'limit', 'search', 'medicineId', 'status']);
  if (!row) return null;
  const page = positive(row.page, 1, 100000), limit = positive(row.limit, 20, 100);
  const search = row.search === undefined || row.search === '' ? '' : text(row.search, 120);
  if (!page || !limit || search === null || (row.medicineId !== undefined && !isAuthId(row.medicineId)) || (row.batchId !== undefined && !isAuthId(row.batchId)) || (row.status !== undefined && !['AVAILABLE', 'EXPIRED', 'EXPIRING', 'QUARANTINED', 'EMPTY'].includes(row.status as string))) return null;
  return { page, limit, search, medicineId: (row.medicineId as string | undefined) ?? null, batchId: (row.batchId as string | undefined) ?? null, status: (row.status as BatchStatus | undefined) ?? null };
}
/** The expiry date itself is the last eligible day, consistent with prescription search. */
export function adjustedQuantity(current: number, delta: number, blocked: boolean): number | null {
  if (!integer(current, 0, MAX_STOCK) || !integer(delta, -MAX_STOCK, MAX_STOCK) || delta === 0 || (blocked && delta > 0)) return null;
  const next = current + delta;
  return integer(next, 0, MAX_STOCK) ? next : null;
}
