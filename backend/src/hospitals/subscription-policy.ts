import type { CurrentUser, SubscriptionCreate, SubscriptionStatus, SubscriptionUpdate } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';
import { calendarDate } from '../availability/availability-policy';
import { paymentPageQuery } from '../billing/invoice-policy';

export const subscriptionStatuses = ['ACTIVE', 'INACTIVE', 'EXPIRED'] as const;
export type SubscriptionPermission = 'GET /hospitals/:id/subscriptions' | 'POST /hospitals/:id/subscriptions' | 'PATCH /subscriptions/:id';
export function subscriptionScope(actor: CurrentUser, permission: SubscriptionPermission): boolean {
  return actor.role === 'SUPER_ADMIN' && actor.hospitalId === null && permits(actor, permission);
}
function exact(raw: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) return null;
  return Object.keys(raw).length === keys.length && Object.keys(raw).every(k => keys.includes(k)) ? raw as Record<string, unknown> : null;
}
export function subscriptionStatus(value: unknown): value is SubscriptionStatus {
  return subscriptionStatuses.includes(value as SubscriptionStatus);
}
export function subscriptionAmount(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(value);
}
export function subscriptionCreate(raw: unknown): SubscriptionCreate | null {
  const r = exact(raw, ['status', 'periodStart', 'periodEnd', 'amount', 'confirmed']);
  if (!r || r.confirmed !== true || !subscriptionStatus(r.status) || !calendarDate(r.periodStart) || !calendarDate(r.periodEnd) || r.periodStart > r.periodEnd || !subscriptionAmount(r.amount)) return null;
  return { status: r.status, periodStart: r.periodStart, periodEnd: r.periodEnd, amount: r.amount, confirmed: true };
}
function canonicalInstant(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}
export function subscriptionUpdate(raw: unknown): SubscriptionUpdate | null {
  const r = exact(raw, ['hospitalId', 'expectedStatus', 'expectedUpdatedAt', 'status', 'confirmed']);
  if (!r || r.confirmed !== true || !isAuthId(r.hospitalId) || !subscriptionStatus(r.expectedStatus) || !canonicalInstant(r.expectedUpdatedAt) || !subscriptionStatus(r.status)) return null;
  return { hospitalId: r.hospitalId, expectedStatus: r.expectedStatus, expectedUpdatedAt: r.expectedUpdatedAt, status: r.status, confirmed: true };
}
export const subscriptionQuery = paymentPageQuery;
export function effectiveSubscriptionStatus(status: SubscriptionStatus, start: string, end: string, today: string): SubscriptionStatus {
  if (today > end || status === 'EXPIRED') return 'EXPIRED';
  return status === 'ACTIVE' && start <= today ? 'ACTIVE' : 'INACTIVE';
}
/** Periods are inclusive. Expired records cannot be reactivated; renewals are new records. */
export function validSubscriptionStatus(status: SubscriptionStatus, start: string, end: string, today: string): boolean {
  return status === 'ACTIVE' ? start <= today && today <= end : status === 'EXPIRED' ? today > end : true;
}
