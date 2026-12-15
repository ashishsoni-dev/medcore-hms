import type { CurrentUser, MedicineForm } from '@medcore/types';
import { medicineForms } from './prescription-wire.ts';

export const MAX_STOCK = 2147483647;
const uuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every((key) => keys.includes(key)) ? row : null;
}
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || Array.from(value).some((c) => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159))) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}
const integer = (value: unknown, min: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= MAX_STOCK;
function money(value: unknown): string | null {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,11})(\.\d{1,2})?$(?![\s\S])/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}
function day(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function canInventory(user: CurrentUser, permission: string) {
  return user.active === true && user.role === 'PHARMACIST' && !!user.hospitalId && user.permissions.includes(permission);
}
export function catalogueBody(raw: unknown) {
  const row = fields(raw, ['name', 'form', 'category', 'strength', 'reorderLevel']);
  if (!row) return null;
  const name = text(row.name, 120), category = text(row.category, 120);
  const strength = row.strength === null || row.strength === undefined || row.strength === '' ? null : text(row.strength, 80);
  if (!name || !category || !medicineForms.includes(row.form as MedicineForm) || !integer(row.reorderLevel, 0) || (!strength && row.strength !== null && row.strength !== undefined && row.strength !== '')) return null;
  return { name, category, form: row.form as MedicineForm, strength, reorderLevel: row.reorderLevel };
}
export function catalogueUpdate(raw: unknown) {
  const row = fields(raw, ['category', 'reorderLevel']);
  if (!row || !integer(row.reorderLevel, 0)) return null;
  const category = text(row.category, 120);
  return category ? { category, reorderLevel: row.reorderLevel } : null;
}
export function receiptBody(raw: unknown, medicineId: string) {
  const row = fields(raw, ['batchNumber', 'manufacturedOn', 'expiresOn', 'quantity', 'unitCost', 'mrp']);
  if (!row || !uuid(medicineId)) return null;
  const batchNumber = text(row.batchNumber, 80), unitCost = money(row.unitCost), mrp = money(row.mrp);
  if (!batchNumber || !day(row.manufacturedOn) || !day(row.expiresOn) || row.expiresOn <= row.manufacturedOn || !integer(row.quantity, 1) || unitCost === null || mrp === null || BigInt(mrp.replace('.', '')) < BigInt(unitCost.replace('.', ''))) return null;
  return { medicineId, batchNumber, manufacturedOn: row.manufacturedOn, expiresOn: row.expiresOn, quantity: row.quantity, unitCost, mrp };
}
export function inventoryReceipt(raw: unknown, expectedId?: string): { id: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  return uuid(row.id) && (expectedId === undefined || row.id === expectedId) ? { id: row.id } : null;
}

export const batchStatuses = ['AVAILABLE', 'EXPIRED', 'EXPIRING', 'QUARANTINED', 'EMPTY'] as const;
export type BatchStatus = (typeof batchStatuses)[number];
export interface InventoryBatch {
  id: string;
  hospitalId: string;
  medicineId: string;
  medicineName: string;
  form: MedicineForm;
  strength: string | null;
  category: string;
  medicineActive: boolean;
  batchNumber: string;
  manufacturedOn: string;
  expiresOn: string;
  receivedAt: string;
  quantity: number;
  unitCost: string;
  mrp: string;
  quarantined: boolean;
  expired: boolean;
  expiringSoon: boolean;
  eligible: boolean;
}
const stockReasons = ['RECEIPT', 'DISPENSE', 'ADJUSTMENT', 'QUARANTINE', 'RETURN'] as const;
export interface StockMovementRow {
  id: string;
  hospitalId: string;
  batchId: string;
  medicineId: string;
  medicineName: string;
  batchNumber: string;
  quantityDelta: number;
  reason: (typeof stockReasons)[number];
  reference: string | null;
  createdAt: string;
}
function record(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
}
function timestamp(value: unknown): string | null {
  // PostgreSQL JSON timestamps include explicit offsets, not always .000Z.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !day(value.slice(0, 10)) || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}
export function batchMatchesStatus(batch: InventoryBatch, status: BatchStatus | '') {
  switch (status) {
    case 'AVAILABLE': return batch.eligible;
    case 'EXPIRED': return batch.expired && batch.quantity > 0;
    case 'EXPIRING': return batch.eligible && batch.expiringSoon;
    case 'QUARANTINED': return batch.quarantined;
    case 'EMPTY': return batch.quantity === 0;
    default: return true;
  }
}
export function batchProjection(raw: unknown, user: CurrentUser): InventoryBatch | null {
  const r = record(raw);
  if (!r || !canInventory(user, 'GET /medicine-batches') || !uuid(r.id) || !uuid(r.hospitalId) || r.hospitalId !== user.hospitalId || !uuid(r.medicineId) || !integer(r.quantity, 0) || !day(r.manufacturedOn) || !day(r.expiresOn) || r.expiresOn <= r.manufacturedOn || !medicineForms.includes(r.form as MedicineForm)) return null;
  const medicineName = text(r.medicineName, 120), batchNumber = text(r.batchNumber, 80), category = text(r.category, 120);
  const strength = r.strength === null ? null : text(r.strength, 80);
  const receivedAt = timestamp(r.receivedAt), unitCost = money(r.unitCost), mrp = money(r.mrp);
  if (!medicineName || !batchNumber || !category || (r.strength !== null && !strength) || !receivedAt || unitCost === null || mrp === null || BigInt(mrp.replace('.', '')) < BigInt(unitCost.replace('.', '')) || typeof r.medicineActive !== 'boolean' || typeof r.quarantined !== 'boolean' || typeof r.expired !== 'boolean' || typeof r.expiringSoon !== 'boolean' || typeof r.eligible !== 'boolean' || (r.expired && r.expiringSoon) || r.eligible !== (r.medicineActive && !r.quarantined && !r.expired && r.quantity > 0)) return null;
  return { id: r.id, hospitalId: r.hospitalId, medicineId: r.medicineId, medicineName, form: r.form as MedicineForm, strength, category, medicineActive: r.medicineActive, batchNumber, manufacturedOn: r.manufacturedOn, expiresOn: r.expiresOn, receivedAt, quantity: r.quantity, unitCost, mrp, quarantined: r.quarantined, expired: r.expired, expiringSoon: r.expiringSoon, eligible: r.eligible };
}
export function movementProjection(raw: unknown, user: CurrentUser): StockMovementRow | null {
  const r = record(raw);
  if (!r || !canInventory(user, 'GET /stock-movements') || !uuid(r.id) || !uuid(r.hospitalId) || r.hospitalId !== user.hospitalId || !uuid(r.batchId) || !uuid(r.medicineId) || !integer(r.quantityDelta, -MAX_STOCK) || r.quantityDelta === 0 || !stockReasons.includes(r.reason as StockMovementRow['reason'])) return null;
  const medicineName = text(r.medicineName, 120), batchNumber = text(r.batchNumber, 80), createdAt = timestamp(r.createdAt);
  // Only known operational references are exposed, never arbitrary stored strings.
  const reference = r.reference === null ? null : r.reason === 'DISPENSE' && uuid(r.reference) ? r.reference : ['STOCK_COUNT', 'DAMAGED', 'RETURN_TO_SUPPLIER'].includes(r.reference as string) ? r.reference as string : null;
  if (!medicineName || !batchNumber || !createdAt || (r.reason === 'RECEIPT' && r.quantityDelta < 0) || (['DISPENSE', 'RETURN'].includes(r.reason as string) && r.quantityDelta > 0)) return null;
  return { id: r.id, hospitalId: r.hospitalId, batchId: r.batchId, medicineId: r.medicineId, medicineName, batchNumber, quantityDelta: r.quantityDelta, reason: r.reason as StockMovementRow['reason'], reference, createdAt };
}
export function batchQuery(page: number, search: string, status: BatchStatus | '', medicineId?: string) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || typeof search !== 'string' || search.length > 120 || (search.trim() && !text(search, 120)) || (status !== '' && !batchStatuses.includes(status)) || (medicineId !== undefined && !uuid(medicineId))) return null;
  const q = new URLSearchParams({ page: String(page), limit: '20', search: search.trim() });
  if (status) q.set('status', status);
  if (medicineId) q.set('medicineId', medicineId);
  return q;
}
export function movementQuery(page: number, batchId?: string, medicineId?: string) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || (batchId !== undefined && !uuid(batchId)) || (medicineId !== undefined && !uuid(medicineId))) return null;
  const q = new URLSearchParams({ page: String(page), limit: '20' });
  if (batchId) q.set('batchId', batchId);
  if (medicineId) q.set('medicineId', medicineId);
  return q;
}
export function adjustmentBody(raw: unknown, batch: InventoryBatch) {
  const r = fields(raw, ['quantityDelta', 'reason']);
  if (!r || !integer(r.quantityDelta, -MAX_STOCK) || r.quantityDelta === 0 || !['STOCK_COUNT', 'DAMAGED', 'RETURN_TO_SUPPLIER'].includes(r.reason as string) || (r.quantityDelta > 0 && (r.reason !== 'STOCK_COUNT' || batch.expired || batch.quarantined || !batch.medicineActive)) || !integer(batch.quantity + r.quantityDelta, 0)) return null;
  return { quantityDelta: r.quantityDelta, reason: r.reason as string };
}
export function quarantineBody(raw: unknown, batch: InventoryBatch) {
  const r = fields(raw, ['reason']);
  if (!r || batch.quarantined || (r.reason !== 'QUALITY_CONCERN' && !(r.reason === 'EXPIRED' && batch.expired))) return null;
  return { reason: r.reason as string };
}
export function adjustmentReceipt(raw: unknown, id: string) {
  const r = record(raw);
  return r && r.id === id && integer(r.quantity, 0) ? { id, quantity: r.quantity } : null;
}
export function quarantineReceipt(raw: unknown, id: string) {
  const r = record(raw);
  return r && r.id === id && r.quarantined === true ? { id, quarantined: true as const } : null;
}
