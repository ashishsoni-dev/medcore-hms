import type { CurrentUser, Subscription, SubscriptionCreate, SubscriptionInput, SubscriptionStatus, SubscriptionUpdate } from '@medcore/types';
import { slotDate } from './slot-wire.ts';
import { recordPage } from './record-wire.ts';

export const subscriptionId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$(?![\s\S])/.test(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const instant = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export const subscriptionStatuses = ['ACTIVE', 'INACTIVE', 'EXPIRED'] as const;
const status = (value: unknown): value is SubscriptionStatus => subscriptionStatuses.includes(value as SubscriptionStatus);
const amount = (value: unknown): value is string => typeof value === 'string' && /^(?:0|[1-9]\d{0,11})\.\d{2}$(?![\s\S])/.test(value);
export type SubscriptionPermission = 'GET /hospitals/:id/subscriptions' | 'POST /hospitals/:id/subscriptions' | 'PATCH /subscriptions/:id';
export function canManageSubscriptions(user: CurrentUser, permission: SubscriptionPermission = 'GET /hospitals/:id/subscriptions') {
  return user.role === 'SUPER_ADMIN' && user.active === true && user.emailVerified === true && user.hospitalId === null && subscriptionId(user.id) && user.permissions.includes(permission);
}
export function subscriptionEffectiveStatus(stored: SubscriptionStatus, start: string, end: string, today: string): SubscriptionStatus {
  if (today > end || stored === 'EXPIRED') return 'EXPIRED';
  return stored === 'ACTIVE' && start <= today ? 'ACTIVE' : 'INACTIVE';
}
export function subscriptionProjection(raw: unknown, hospitalId: string): Subscription | null {
  if (!subscriptionId(hospitalId) || !object(raw) || !subscriptionId(raw.id) || raw.hospitalId !== hospitalId || !status(raw.status) || !slotDate(raw.periodStart) || !slotDate(raw.periodEnd) || raw.periodStart > raw.periodEnd || !amount(raw.amount) || raw.currency !== 'INR' || !slotDate(raw.asOfDate) || !instant(raw.createdAt) || !instant(raw.updatedAt) || raw.updatedAt < raw.createdAt || !status(raw.effectiveStatus) || raw.effectiveStatus !== subscriptionEffectiveStatus(raw.status, raw.periodStart, raw.periodEnd, raw.asOfDate)) return null;
  return { id: raw.id, hospitalId, status: raw.status, periodStart: raw.periodStart, periodEnd: raw.periodEnd, amount: raw.amount, currency: 'INR', effectiveStatus: raw.effectiveStatus, asOfDate: raw.asOfDate, createdAt: raw.createdAt, updatedAt: raw.updatedAt };
}
export function subscriptionPage(raw: unknown, hospitalId: string, page: number) {
  const result = recordPage(raw, page, row => subscriptionProjection(row, hospitalId));
  if (!result || result.data.some((row, index, rows) => index > 0 && (row.asOfDate !== rows[0].asOfDate || row.periodEnd >= rows[index - 1].periodStart))) return null;
  return result;
}
export function subscriptionCreateBody(raw: unknown, confirmed: boolean): SubscriptionCreate | null {
  if (confirmed !== true || !object(raw) || Object.keys(raw).length !== 4 || Object.keys(raw).some(key => !['status', 'periodStart', 'periodEnd', 'amount'].includes(key)) || !status(raw.status) || !slotDate(raw.periodStart) || !slotDate(raw.periodEnd) || raw.periodStart > raw.periodEnd || !amount(raw.amount)) return null;
  return { status: raw.status, periodStart: raw.periodStart, periodEnd: raw.periodEnd, amount: raw.amount, confirmed: true };
}
export function subscriptionStatusAllowed(input: SubscriptionInput, today: string) {
  return input.status === 'ACTIVE' ? input.periodStart <= today && today <= input.periodEnd : input.status === 'EXPIRED' ? today > input.periodEnd : true;
}
export function subscriptionActions(row: Subscription): SubscriptionStatus[] {
  if (row.status === 'EXPIRED') return [];
  if (row.asOfDate > row.periodEnd) return ['EXPIRED'];
  return row.status === 'ACTIVE' ? ['INACTIVE'] : row.periodStart <= row.asOfDate ? ['ACTIVE'] : [];
}
export function subscriptionUpdateBody(row: Subscription, next: unknown, confirmed: boolean): SubscriptionUpdate | null {
  const current = subscriptionProjection(row, row.hospitalId);
  if (confirmed !== true || !current || !status(next) || !subscriptionActions(current).includes(next)) return null;
  return { hospitalId: current.hospitalId, expectedStatus: current.status, expectedUpdatedAt: current.updatedAt, status: next, confirmed: true };
}
export function subscriptionCreateReceipt(raw: unknown, hospitalId: string, input: SubscriptionCreate): Subscription | null {
  const row = subscriptionProjection(raw, hospitalId);
  return row && row.status === input.status && row.periodStart === input.periodStart && row.periodEnd === input.periodEnd && row.amount === input.amount && subscriptionStatusAllowed(row, row.asOfDate) ? row : null;
}
export function subscriptionUpdateReceipt(raw: unknown, previous: Subscription, next: SubscriptionStatus): Subscription | null {
  const row = subscriptionProjection(raw, previous.hospitalId);
  return row && row.id === previous.id && row.status === next && row.periodStart === previous.periodStart && row.periodEnd === previous.periodEnd && row.amount === previous.amount && row.createdAt === previous.createdAt && row.updatedAt > previous.updatedAt && subscriptionStatusAllowed(row, row.asOfDate) ? row : null;
}
