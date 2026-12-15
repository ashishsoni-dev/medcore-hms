import type { CurrentUser, DashboardSummary, PatientDashboard } from '@medcore/types';
import { portalTabs, type PortalTab } from '../constants/portal-tabs.ts';
import { hasCareDashboard } from './care-dashboard-wire.ts';
import { workspaceScopeKey } from './workspace-lifecycle.ts';

export type PortalSelection = { tab: PortalTab; booking: boolean };
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$(?![\s\S])/.test(value);

/** Query parameters choose a fixed view, never an account or a resource ID. */
export function portalSelection(tab: unknown, view?: unknown): PortalSelection {
  const resolved = portalTabs.find(t => t.id === tab)?.id ?? 'overview';
  return { tab: resolved, booking: resolved === 'appointments' && view === 'book' };
}
export function portalHref(tab: PortalTab, booking = false): string {
  const selection = portalSelection(tab, booking ? 'book' : undefined);
  return selection.tab === 'overview' ? '/portal' : `/portal?tab=${selection.tab}${selection.booking ? '&view=book' : ''}`;
}
export function canUsePortal(user: CurrentUser): boolean {
  return user.role === 'PATIENT' && user.active === true && user.emailVerified === true &&
    uuid(user.id) && uuid(user.hospitalId) && uuid(user.patientId) && user.permissions.includes('GET /patients/:id');
}
const sectionGrants: Record<PortalTab, readonly string[]> = {
  overview: [],
  appointments: ['GET /appointments', 'GET /appointments/:id'],
  records: ['GET /medical-records/:patientId'],
  prescriptions: ['GET /prescriptions'],
  reports: ['GET /lab-orders'],
  billing: ['GET /invoices', 'GET /invoices/:id'],
  insurance: ['GET /insurance-claims/me'],
  profile: ['GET /patients/:id'],
  notifications: ['GET /notifications/me'],
};
export function canUsePortalSection(user: CurrentUser, tab: PortalTab): boolean {
  return canUsePortal(user) && portalTabs.some(t => t.id === tab) && sectionGrants[tab].every(p => user.permissions.includes(p));
}
export function canBookPortalAppointment(user: CurrentUser): boolean {
  return canUsePortalSection(user, 'appointments') && ['GET /departments/bookable', 'GET /doctors', 'GET /doctors/:id/slots', 'POST /appointments'].every(p => user.permissions.includes(p));
}
export function canReadPortalCare(user: CurrentUser): boolean {
  return canUsePortal(user) && hasCareDashboard(user);
}
/** The shared dashboard client already validates rows and chronology; additionally
 * bind its returned session to the portal's expected current account and grants. */
export function portalCareFor(expected: CurrentUser, response: { user: CurrentUser; summary: DashboardSummary }): PatientDashboard | null {
  const core = response.summary.core;
  return canReadPortalCare(expected) && canReadPortalCare(response.user) &&
    workspaceScopeKey(expected) === workspaceScopeKey(response.user) &&
    response.summary.role === 'PATIENT' && core?.role === 'PATIENT' &&
    core.patientId === expected.patientId && core.hospitalId === expected.hospitalId ? core : null;
}
