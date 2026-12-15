import { z } from 'zod';
import type { BillingInvoiceSummary, CurrentUser, InsuranceClaim, LabOrderPdf, LabReportDetail } from '@medcore/types';
import { MAX_STOCK, catalogueBody, catalogueUpdate, receiptBody, adjustmentBody, quarantineBody, type InventoryBatch } from './inventory-wire.ts';
import { labCatalogueBody, labResultBody, labReviewBody } from './lab-wire.ts';
import { claimCreateBody, claimDecisionBody, positiveFinanceAmount } from './insurance-wire.ts';

// These schemas validate form inputs without coercion or mutation. The existing
// wire functions still enforce domain invariants, scope and canonical encoding.
const uuid = z.string().length(36).regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const text = (max: number) => z.string().min(1).max(max);
const day = z.string().length(10);
const stock = z.number().int().min(0).max(MAX_STOCK);
const decimal = z.string().min(1).max(15);
const money = z.string().regex(/^(?:0|[1-9]\d{0,11})\.\d{2}$(?![\s\S])/);
const catalogueFields = { category: text(120), reorderLevel: stock };
const medicineCreate = z.object({ ...catalogueFields, name: text(120), form: z.enum(['TABLET', 'CAPSULE', 'SYRUP', 'INJECTION', 'TOPICAL']), strength: z.string().max(80).nullish() }).strict();
const medicineUpdate = z.object(catalogueFields).strict();
const batchReceipt = z.object({ batchNumber: text(80), manufacturedOn: day, expiresOn: day, quantity: stock.min(1), unitCost: decimal, mrp: decimal }).strict();
const stockAdjustment = z.object({ quantityDelta: z.number().int().min(-MAX_STOCK).max(MAX_STOCK), reason: z.enum(['STOCK_COUNT', 'DAMAGED', 'RETURN_TO_SUPPLIER']) }).strict();
const batchQuarantine = z.object({ reason: z.enum(['QUALITY_CONCERN', 'EXPIRED']) }).strict();
const age = z.number().int().min(0).max(150).nullable();
const referenceRange = z.object({ unit: text(40), lower: decimal.nullable(), upper: decimal.nullable(), sex: z.enum(['female', 'male', 'other', 'unknown']).nullable(), minAgeYears: age, maxAgeYears: age }).strict();
const ranges = z.array(referenceRange).max(30);
const labCommon = { category: text(120), charge: decimal };
const testCreate = z.object({ ...labCommon, name: text(120), referenceRanges: ranges }).strict();
const testUpdate = z.object({ ...labCommon, active: z.boolean(), referenceRanges: ranges.optional() }).strict();
const resultEntry = z.object({ testId: uuid, value: text(500).nullable(), unit: text(40).nullable(), attachmentId: uuid.optional() }).strict();
const revision = z.number().int().min(0).max(2147483647);
const testResults = z.object({ expectedRevision: revision, results: z.array(resultEntry).min(1).max(30) }).strict();
const testReview = z.object({ expectedRevision: revision, approved: z.boolean(), reason: text(1000).optional() }).strict();
const claimCreate = z.object({ provider: text(120), policyNumber: text(120), requestedAmount: money }).strict();
const claimDecision = z.object({ status: z.enum(['SUBMITTED', 'APPROVED', 'REJECTED']), approvedAmount: money.optional(), tpaReference: text(120).optional() }).strict();

function checked<T>(schema: z.ZodType, input: unknown, canonicalize: (value: unknown) => T | null): T | null {
  const parsed = schema.safeParse(input);
  return parsed.success ? canonicalize(parsed.data) : null;
}
export function validateMedicineCreate(input: unknown) { return checked(medicineCreate, input, catalogueBody); }
export function validateMedicineUpdate(input: unknown) { return checked(medicineUpdate, input, catalogueUpdate); }
export function validateBatchReceipt(input: unknown, medicineId: string) { return checked(batchReceipt, input, value => receiptBody(value, medicineId)); }
export function validateStockAdjustment(input: unknown, batch: InventoryBatch) { return checked(stockAdjustment, input, value => adjustmentBody(value, batch)); }
export function validateBatchQuarantine(input: unknown, batch: InventoryBatch) { return checked(batchQuarantine, input, value => quarantineBody(value, batch)); }
export function validateLabCatalogue(input: unknown, update = false) { return checked(update ? testUpdate : testCreate, input, value => labCatalogueBody(value, update)); }
export function validateLabResults(input: unknown, report: LabReportDetail, uploads: readonly LabOrderPdf[]) { return checked(testResults, input, value => labResultBody(value, report, uploads)); }
export function validateLabReview(input: unknown, report: LabReportDetail) { return checked(testReview, input, value => labReviewBody(value, report)); }
export function validateClaimCreate(user: CurrentUser, invoice: BillingInvoiceSummary, input: unknown, confirmed: boolean) { return checked(claimCreate, input, value => claimCreateBody(user, invoice, value, confirmed)); }
export function validateClaimDecision(claim: InsuranceClaim, input: unknown, confirmed: boolean) { return checked(claimDecision, input, value => claimDecisionBody(claim, value, confirmed)); }
export function validateCashAmount(input: unknown, outstanding: string) { return money.safeParse(input).success && positiveFinanceAmount(input, outstanding); }
