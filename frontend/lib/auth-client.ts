import type {
  ApiPage,
  GlobalSearchPage,
  GlobalSearchQuery,
  LiveReport,
  LiveReportQuery,
  Notification,
  NotificationInboxPage,
  NotificationDetail,
  NotificationRecordView,
  Subscription,
  SubscriptionStatus,
  BillingInvoice,
  BillingInvoiceSummary,
  BillingPayment,
  TestCheckoutResult,
  SimulatedCheckoutResult,
  TestGateway,
  InsuranceClaim,
  PatientInsuranceClaim,
  InsuranceClaimDocument,
  ReconciliationPayment,
  PaymentReconciliationReceipt,
  BillingVisitCandidate,
  BillingRoomCandidate,
  InvoiceStatus,
  FacilityKind,
  FacilityDirectoryEntry,
  FacilityMutation,
  AdmissionCandidate,
  BedStay,
  Attachment,
  Prescription,
  PrescriptionInput,
  PrescriptionMedicine,
  ClinicalNoteInput,
  MedicalRecordSummary,
  MedicalRecordDetail,
  MedicalHistoryInput,
  MedicalHistoryEntry,
  RecordClinicalNote,
  RecordVitals,
  MedicationAdministrationInput,
  RecordMedicationAdministration,
  RecordAttachment,
  VitalsInput,
  AppointmentDetail,
  AppointmentFilterOptions,
  AppointmentStatus,
  AppointmentSummary,
  AppointmentSlot,
  BookingInput,
  EmergencyBookingInput,
  AuditAction,
  PatientDirectoryEntry,
  PatientDirectoryQuery,
  PatientInput,
  PatientUpdate,
  PatientProfile,
  AuditEntry,
  DoctorAdminSummary,
  DoctorSchedule,
  BookableSlots,
  DoctorSummary,
  DoctorScheduleUpdate,
  DoctorInput,
  DoctorUpdate,
  StaffSummary,
  StaffRole,
  StaffUpdate,
  ProvisionStaffInput,
  AuthSession,
  CurrentUser,
  DashboardSummary,
  Department,
  DepartmentInput,
  Hospital,
  HospitalAdminSummary,
  HospitalAdminUpdate,
  ProvisionAdminInput,
  HospitalInput,
  HospitalStatus,
  LoginRequest,
  LoginResponse,
  PhoneVerificationRequest,
  PublicHospital,
  RegisterRequest,
  ResetPasswordRequest,
  VerificationChallenge,
  VerificationRequest,
  VerificationResponse,
} from '@medcore/types';
import { searchQueryString, searchTypes, searchProjection } from './global-search.ts';
import { canReadAnalytics, liveReportPermission, liveReportProjection, reportQuery } from './analytics-live.ts';
import { navigationFor, roles } from '../constants/navigation.ts';
import { scheduleBody, scheduleProjection } from './schedule-wire.ts';
import {
  slotRange,
  slotProjection,
  slotDate,
  slotDateAt,
} from './slot-wire.ts';
import {
  appointmentDetailProjection,
  appointmentFiltersProjection,
  appointmentProjection,
  appointmentStatuses,
  emergencyReason,
  type AppointmentAction,
} from './appointment-wire.ts';

import {
  clinicalNoteBody,
  detailProjection,
  noteProjection,
  recordPage,
  recordProjection,
  validPage,
  vitalsBody,
  vitalsProjection,
} from './record-wire.ts';
import {
  prescriptionBody,
  prescriptionProjection,
  medicineProjection,
  signatureProjection,
  fulfillmentAction,
  fulfillmentReceipt,
  type FulfillmentAction,
  type FulfillmentReceipt,
  type PharmacyView,
} from './prescription-wire.ts';
import type { LabOrderListItem, LabStatus, LabOrderPdf, LabReportDetail } from '@medcore/types';
import { canLab, labCatalogueBody, labCatalogueProjection, labCatalogueQuery, labOrderProjection, labOrderQuery, canCreateLabOrder, labOrderCreationBody, labOrderCreationReceipt, labSampleAction, labSampleReceipt, canReadLabReport, canEnterLabResults, canReviewLabResults, labReportProjection, labPdfProjection, labResultBody, labResultReceipt, labReviewBody, labReviewReceipt, type LabCatalogueRow, type CatalogueStatus, type LabSampleAction } from './lab-wire.ts';
import { canInventory, catalogueBody, catalogueUpdate, receiptBody, inventoryReceipt, batchProjection, batchMatchesStatus, movementProjection, batchQuery, movementQuery, adjustmentBody, quarantineBody, adjustmentReceipt, quarantineReceipt, type InventoryBatch, type StockMovementRow, type BatchStatus } from './inventory-wire.ts';
import {
  attachmentFileInfo,
  attachmentProjection,
  mayUploadAttachment,
} from './attachment-wire.ts';

import { historyInput, historyProjection } from './history-wire.ts';
import {
  facilityRoutes,
  facilityProjection,
  facilityBody,
  facilitySearch,
} from './facility-wire.ts';
import {
  admissionCandidateProjection,
  bedStayProjection,
} from './admission-wire.ts';
import {
  medicationBody,
  medicationProjection,
  mayAddMedicationNote,
} from './medication-wire.ts';
import {
  hasCoreDashboard,
  coreDashboardProjection,
} from './care-dashboard-wire.ts';
import {
  billingSearch,
  canReadInvoice,
  canWriteInvoice,
  invoiceStatuses,
  invoiceSummaryProjection,
  invoiceDetailProjection,
  visitCandidateProjection,
  roomCandidateProjection,
  fullInvoice,
  canReadPayment,
  cashPaymentBody,
  paymentProjection,
  invoiceMutationProjection,
} from './invoice-wire.ts';

import { canCheckout, checkoutPermission, checkoutResult, startCheckoutBody, resumeCheckoutBody, simulatedCheckoutBody, simulatedCheckoutResult } from './checkout-wire.ts';

import { canFinance, claimQuery, canReadPatientClaims, patientClaimQuery, patientClaimProjection, reconciliationQuery, claimProjection, claimCreateBody, claimDecisionBody, claimDocumentProjection, reconciliationProjection, reconciliationReceipt, type ClaimFilter, type ReconciliationFilter } from './insurance-wire.ts';

import { canManageSubscriptions, subscriptionId, subscriptionPage, subscriptionCreateBody, subscriptionCreateReceipt, subscriptionProjection, subscriptionUpdateBody, subscriptionUpdateReceipt } from './subscription-wire.ts';

import { notificationRecordId, notificationRecordRoute, notificationRecordProjection, notificationRecordPdf } from './notification-record-wire.ts';
import { canUseInbox, sameInboxScope, inboxQueryString, notificationPage, notificationProjection, notificationReceipt, notificationReadAllReceipt, notificationDetail, type InboxPermission, type InboxQuery } from './notification-wire.ts';

export class AuthClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;
  constructor(status: number, code: string, retryAfterSeconds?: number) {
    super('Authentication request failed.');
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
const invalidResponse = () => new AuthClientError(503, 'INVALID_RESPONSE');
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const uuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const iso = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));

export function profileFrom(value: unknown): CurrentUser {
  if (
    !object(value) ||
    !uuid(value.id) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    typeof value.email !== 'string' ||
    !roles.some((role) => role === value.role) ||
    value.active !== true ||
    value.emailVerified !== true ||
    typeof value.phoneVerified !== 'boolean' ||
    !Array.isArray(value.permissions) ||
    !value.permissions.every((p) => typeof p === 'string') ||
    (value.role === 'SUPER_ADMIN'
      ? value.hospitalId !== null
      : !uuid(value.hospitalId)) ||
    (value.role === 'PATIENT' && !uuid(value.patientId)) ||
    (value.patientId !== undefined &&
      (value.role !== 'PATIENT' || !uuid(value.patientId))) ||
    (value.doctorId !== undefined &&
      (value.role !== 'DOCTOR' || !uuid(value.doctorId)))
  )
    throw invalidResponse();
  // Copy only the documented safe fields, never cache additional response properties.
  return {
    id: value.id,
    hospitalId: value.hospitalId as string | null,
    name: value.name,
    email: value.email,
    role: value.role as CurrentUser['role'],
    active: true,
    emailVerified: true,
    phoneVerified: value.phoneVerified,
    permissions: [...value.permissions],
    ...(uuid(value.patientId) ? { patientId: value.patientId } : {}),
    ...(uuid(value.doctorId) ? { doctorId: value.doctorId } : {}),
  };
}
export function challengeFrom(value: unknown): VerificationChallenge {
  if (
    !object(value) ||
    !uuid(value.challengeId) ||
    (value.channel !== 'EMAIL' && value.channel !== 'PHONE') ||
    !iso(value.expiresAt) ||
    !iso(value.resendAvailableAt) ||
    Date.parse(value.resendAvailableAt) > Date.parse(value.expiresAt) ||
    (value.delivery !== 'LOCAL_RESTRICTED' &&
      value.delivery !== 'QUEUED' &&
      value.delivery !== 'UNAVAILABLE')
  )
    throw invalidResponse();
  return {
    challengeId: value.challengeId,
    channel: value.channel,
    expiresAt: value.expiresAt,
    resendAvailableAt: value.resendAvailableAt,
    delivery: value.delivery,
  };
}
function sessionFrom(value: unknown): AuthSession {
  if (
    !object(value) ||
    typeof value.accessToken !== 'string' ||
    value.accessToken.length > 4096 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
      value.accessToken,
    ) ||
    value.expiresIn !== 900
  )
    throw invalidResponse();
  return {
    accessToken: value.accessToken,
    expiresIn: 900,
    user: profileFrom(value.user),
  };
}
export function authErrorMessage(
  error: unknown,
  action: 'general' | 'login' | 'verify' | 'reset' | 'logout' = 'general',
): string {
  if (!(error instanceof AuthClientError))
    return 'The service is unavailable. Please try again.';
  if (error.code === 'LOCAL_ORIGIN_REQUIRED')
    return 'Open http://127.0.0.1:3000 to use local authentication.';
  if (error.code === 'BROWSER_UNSUPPORTED')
    return 'Use a current browser supporting secure local session coordination.';
  if (error.code === 'SESSION_EXISTS')
    return 'A browser session already exists. Open your dashboard or sign out first.';
  if (error.code === 'REPORT_UNAVAILABLE')
    return 'This report could not be generated. Try a smaller scope or date range.';
  if (error.code === 'ONLINE_SERVICE_REQUIRED')
    return 'This service requires online configuration.';
  if (error.code === 'REVIEW_ACCESS_REQUIRED')
    return 'Reviewer access expired or is missing. Open /review-access to continue.';
  if (error.code === 'GOOGLE_FAILED')
    return 'Google sign-in could not be completed. Link an existing verified account first, or sign in with your password.';
  if (error.status === 429) {
    const seconds = error.retryAfterSeconds;
    if (seconds !== undefined) {
      const value = seconds > 60 ? Math.ceil(seconds / 60) : seconds;
      const unit = seconds > 60 ? 'minute' : 'second';
      return `Too many requests. Try again in ${value} ${unit}${value === 1 ? '' : 's'}.`;
    }
    return 'Too many requests or an active cooldown. Wait before trying again.';
  }
  if (error.status === 401)
    return action === 'login'
      ? 'Invalid email or password, or account unavailable.'
      : 'Your session is no longer valid. Sign in again.';
  if (error.status === 403)
    return 'Request could not be authorized. Reload this page and try again.';
  if (error.code === 'SLOT_UNAVAILABLE')
    return 'The selected time is no longer available for this doctor or patient. Refresh availability and choose another slot.';
  if (error.code === 'ENCOUNTER_ADMITTED')
    return 'Discharge the patient from the bed before completing the encounter.';
  if (error.code === 'BED_ALLOCATION_STATE')
    return 'The bed, patient or encounter is no longer available. Refresh before making changes.';
  if (error.code === 'ENCOUNTER_IN_PROGRESS')
    return 'Complete the existing encounter before starting another.';
  if (
    ['APPOINTMENT_CHANGED', 'APPOINTMENT_STATE', 'APPOINTMENT_IN_USE'].includes(
      error.code,
    )
  )
    return 'The appointment has changed or has dependent records. Refresh before continuing.';
  if (error.code === 'PDF_UNAVAILABLE')
    return 'The signed PDF is unavailable. Check the configured browser and original signature, then try again.';
  if (error.code === 'INVENTORY_STATE')
    return 'The medicine or batch already exists, has changed, or is not eligible. Refresh and review the inventory.';
  if (error.code === 'DISPENSING_STATE')
    return 'The prescription, eligible stock or invoice has changed or cannot be processed. Refresh and review before continuing.';
  if (error.code === 'PRESCRIPTION_STATE')
    return 'Check that the encounter is open, no prescription has been issued, and your signature is uploaded. Refresh before trying again.';
  if (error.code === 'FACILITY_IN_USE')
    return 'Resolve open allocations and deactivate active children first.';
  if (error.code === 'FACILITY_NAME_EXISTS')
    return 'This name is already used in the selected directory.';
  if (error.code === 'FACILITY_PARENT_INACTIVE')
    return 'Activate the parent facility first.';
  if (error.code === 'WARD_ASSIGNMENT_UNAVAILABLE')
    return 'Select an active ward with fewer than 50 assigned nurses.';
  if (error.code === 'LAB_CATALOGUE_STATE')
    return 'The laboratory test already exists, has changed, or its used reference ranges cannot be replaced. Refresh and review the catalogue.';
  if (error.code === 'LAB_ORDER_STATE')
    return 'The laboratory order or encounter has changed, has outstanding duplicate tests, or is no longer eligible. Refresh and review before continuing.';
  if (error.code === 'INVOICE_STATE')
    return 'The invoice or charge source has changed, is already included, or is not eligible. Refresh and review before continuing.';
  if (error.code === 'RECORD_STATE')
    return 'The encounter is no longer open for this change. Reload the record.';
  if (error.status === 409)
    return 'Registration could not be completed. Check your details or sign in.';
  if (error.status === 400)
    return action === 'verify' || action === 'reset'
      ? 'Invalid or expired challenge, or invalid input. Check your details.'
      : 'Check the entered details and try again.';
  return action === 'logout'
    ? 'Sign out could not be confirmed. Retry when the service is available.'
    : 'The service is unavailable. Please try again.';
}
export function localApiOrigin(
  mode: string | undefined,
  browserOrigin: string,
  localDemoBuild?: string,
  hostedDemoBuild?: string,
): string {
  if (hostedDemoBuild === 'true') {
    if (mode !== 'production' || localDemoBuild === 'true' ||
        !/^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.onrender\.com$/.test(browserOrigin))
      throw new AuthClientError(503, 'ONLINE_SERVICE_REQUIRED');
    // Same-origin HTTPS: no cross-site cookie or third-party API origin.
    return `${browserOrigin}/api/medcore`;
  }
  // A compiled offline demo is opt-in at build time and loopback-only.
  // This does not enable development previews or authorize a hosted origin.
  if (mode !== 'development' && !(mode === 'production' && localDemoBuild === 'true'))
    throw new AuthClientError(503, 'ONLINE_SERVICE_REQUIRED');
  if (browserOrigin !== 'http://127.0.0.1:3000')
    throw new AuthClientError(503, 'LOCAL_ORIGIN_REQUIRED');
  return 'http://127.0.0.1:3001';
}
export function canOpenWorkspace(user: CurrentUser, path: string): boolean {
  const grants: Record<string, string> = {
    '/dashboard': 'GET /dashboard',
    '/hospitals': 'GET /hospitals',
    '/hospital-admin': 'GET /staff',
    '/availability': 'GET /doctors/:id/availability',
    '/patients': 'GET /patients',
    '/appointments': 'GET /appointments',
    '/medical-records': 'GET /medical-records/:patientId',
    '/wards': 'GET /wards',
    '/laboratory': 'GET /lab-orders',
    '/pharmacy': 'GET /medicine-batches',
    '/billing': 'GET /invoices',
    '/analytics': 'GET /analytics/revenue',
    '/portal': 'GET /patients/:id',
    '/notifications': 'GET /notifications/me',
  };
  // These are navigation hints only. Future data endpoints independently enforce resource-level scope.
  return (
    navigationFor(user.role).some((item) => item.href === path) &&
    !!grants[path] &&
    user.permissions.includes(grants[path])
  );
}
export function workspaceKind(
  mode: string | undefined,
  preview: unknown,
  hasCookie: boolean,
): 'live' | 'preview' | 'login' {
  if (hasCookie) return 'live';
  if (mode === 'development' && preview !== undefined) return 'preview';
  return 'login';
}

export type AuthTransport = {
  origin: string;
  fetch: typeof fetch;
  lock: <T>(work: () => Promise<T>) => Promise<T>;
  changed: () => void;
  now?: () => number;
};
export type HospitalPage = {
  items: PublicHospital[];
  page: number;
  totalPages: number;
  total: number;
};
export type AdminHospitalPage = {
  items: Hospital[];
  page: number;
  totalPages: number;
  total: number;
};
export type HospitalAdministratorPage = {
  items: HospitalAdminSummary[];
  page: number;
  totalPages: number;
  total: number;
};
export type DepartmentPage = {
  items: Department[];
  page: number;
  totalPages: number;
  total: number;
};
export type AuditPage = {
  items: AuditEntry[];
  page: number;
  totalPages: number;
  total: number;
};
const auditActions: Readonly<Record<AuditAction, AuditEntry['entityType']>> = {
  HOSPITAL_CREATED: 'Hospital',
  HOSPITAL_UPDATED: 'Hospital',
  HOSPITAL_VERIFIED: 'Hospital',
  HOSPITAL_SUSPENDED: 'Hospital',
  HOSPITAL_ADMIN_PROVISIONED: 'User',
  HOSPITAL_ADMIN_INVITATION_REISSUED: 'User',
  HOSPITAL_ADMIN_ENABLED: 'User',
  HOSPITAL_ADMIN_INVITATION_CANCELLED: 'User',
  HOSPITAL_ADMIN_DISABLED: 'User',
  HOSPITAL_ADMIN_UPDATED: 'User',
  HOSPITAL_ADMIN_ACTIVATED: 'User',
  DEPARTMENT_CREATED: 'Department',
  DEPARTMENT_UPDATED: 'Department',
  DEPARTMENT_REACTIVATED: 'Department',
  DEPARTMENT_DEACTIVATED: 'Department',
  STAFF_PROVISIONED: 'User',
  STAFF_INVITATION_REISSUED: 'User',
  STAFF_ENABLED: 'User',
  STAFF_INVITATION_CANCELLED: 'User',
  STAFF_DISABLED: 'User',
  STAFF_ACCESS_UPDATED: 'User',
  STAFF_UPDATED: 'User',
  STAFF_ACTIVATED: 'User',
  DOCTOR_PROFILE_CREATED: 'Doctor',
  DOCTOR_PROFILE_ENABLED: 'Doctor',
  DOCTOR_PROFILE_DISABLED: 'Doctor',
  DOCTOR_PROFILE_UPDATED: 'Doctor',
  WARD_CREATED: 'Ward',
  WARD_UPDATED: 'Ward',
  WARD_REACTIVATED: 'Ward',
  WARD_DEACTIVATED: 'Ward',
  ROOM_CREATED: 'Room',
  ROOM_UPDATED: 'Room',
  ROOM_REACTIVATED: 'Room',
  ROOM_DEACTIVATED: 'Room',
  BED_CREATED: 'Bed',
  BED_UPDATED: 'Bed',
  BED_REACTIVATED: 'Bed',
  BED_DEACTIVATED: 'Bed',
  WARD_NURSE_ASSIGNED: 'Ward',
  WARD_NURSE_REMOVED: 'Ward',
};
function auditDate(value: string): boolean {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
  );
}
function auditFrom(value: unknown, hospitalId: string): AuditEntry {
  if (
    !object(value) ||
    !uuid(value.id) ||
    value.hospitalId !== hospitalId ||
    !uuid(value.actorId) ||
    (value.actorName !== null &&
      (typeof value.actorName !== 'string' ||
        !value.actorName.trim() ||
        value.actorName.length > 120)) ||
    typeof value.action !== 'string' ||
    !Object.hasOwn(auditActions, value.action) ||
    auditActions[value.action as AuditAction] !== value.entityType ||
    !uuid(value.entityId) ||
    !iso(value.timestamp) ||
    new Date(value.timestamp).toISOString() !== value.timestamp
  )
    throw invalidResponse();
  return {
    id: value.id,
    hospitalId,
    actorId: value.actorId,
    actorName: value.actorName,
    action: value.action as AuditAction,
    entityType: auditActions[value.action as AuditAction],
    entityId: value.entityId,
    timestamp: value.timestamp,
  };
}
export type DoctorPage = {
  items: DoctorAdminSummary[];
  page: number;
  totalPages: number;
  total: number;
};
export type StaffPage = {
  items: StaffSummary[];
  page: number;
  totalPages: number;
  total: number;
};
export const staffRoles: readonly StaffRole[] = [
  'DOCTOR',
  'NURSE',
  'RECEPTIONIST',
  'LAB_TECHNICIAN',
  'PHARMACIST',
  'ACCOUNTANT',
];
export function isStaffRole(value: unknown): value is StaffRole {
  return staffRoles.some((role) => role === value);
}
function staffIds(value: unknown): string[] | null {
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    !value.every(uuid) ||
    new Set(value).size !== value.length
  )
    return null;
  return [...value].sort();
}
function staffFrom(value: unknown, hospitalId: string): StaffSummary {
  if (
    !object(value) ||
    !uuid(value.id) ||
    value.hospitalId !== hospitalId ||
    !isStaffRole(value.role) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    value.name.length > 120 ||
    typeof value.email !== 'string' ||
    !value.email.includes('@') ||
    (value.phone !== null &&
      (typeof value.phone !== 'string' ||
        !/^\+[1-9]\d{7,14}$/.test(value.phone))) ||
    typeof value.active !== 'boolean' ||
    (value.activation !== 'ACTIVE' &&
      value.activation !== 'UNACTIVATED' &&
      value.activation !== 'DISABLED') ||
    value.active !== (value.activation === 'ACTIVE') ||
    typeof value.labApprovalAllowed !== 'boolean' ||
    (value.labApprovalAllowed && value.role !== 'LAB_TECHNICIAN')
  )
    throw invalidResponse();
  const departmentIds = staffIds(value.departmentIds);
  if (
    !departmentIds ||
    !Array.isArray(value.departments) ||
    value.departments.length !== departmentIds.length
  )
    throw invalidResponse();
  const departments = value.departments
    .map((department) => {
      if (
        !object(department) ||
        !uuid(department.id) ||
        typeof department.name !== 'string' ||
        !department.name.trim() ||
        department.name.length > 120 ||
        typeof department.active !== 'boolean'
      )
        throw invalidResponse();
      return {
        id: department.id,
        name: department.name,
        active: department.active,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  if (
    JSON.stringify(departments.map((d) => d.id)) !==
    JSON.stringify(departmentIds)
  )
    throw invalidResponse();
  return {
    id: value.id,
    hospitalId,
    name: value.name,
    email: value.email,
    phone: value.phone,
    role: value.role,
    active: value.active,
    activation: value.activation as StaffSummary['activation'],
    labApprovalAllowed: value.labApprovalAllowed,
    departmentIds,
    departments,
  };
}
function doctorFrom(value: unknown, hospitalId: string): DoctorAdminSummary {
  if (
    !object(value) ||
    !uuid(value.id) ||
    !uuid(value.userId) ||
    value.hospitalId !== hospitalId ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    value.name.length > 120 ||
    typeof value.specialisation !== 'string' ||
    !value.specialisation.trim() ||
    value.specialisation.length > 120 ||
    typeof value.active !== 'boolean' ||
    typeof value.accountActive !== 'boolean' ||
    typeof value.consultationFee !== 'string' ||
    departmentFee(value.consultationFee) !== value.consultationFee
  )
    throw invalidResponse();
  const departmentIds = staffIds(value.departmentIds);
  if (
    !departmentIds?.length ||
    !Array.isArray(value.staffDepartments) ||
    value.staffDepartments.length > 100
  )
    throw invalidResponse();
  const staffDepartments = value.staffDepartments
    .map((department) => {
      if (
        !object(department) ||
        !uuid(department.id) ||
        typeof department.name !== 'string' ||
        !department.name.trim() ||
        department.name.length > 120 ||
        typeof department.active !== 'boolean'
      )
        throw invalidResponse();
      return {
        id: department.id,
        name: department.name,
        active: department.active,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  if (
    new Set(staffDepartments.map((d) => d.id)).size !==
      staffDepartments.length ||
    !departmentIds.every((id) =>
      staffDepartments.some((d) => d.id === id && (!value.active || d.active)),
    )
  )
    throw invalidResponse();
  return {
    id: value.id,
    userId: value.userId,
    hospitalId,
    name: value.name,
    specialisation: value.specialisation,
    consultationFee: value.consultationFee,
    active: value.active,
    accountActive: value.accountActive,
    departmentIds,
    staffDepartments,
  };
}
function doctorBody(input: DoctorUpdate): DoctorUpdate {
  const body: DoctorUpdate = {};
  if (input.specialisation !== undefined) {
    if (
      typeof input.specialisation !== 'string' ||
      !input.specialisation.trim() ||
      input.specialisation.length > 120
    )
      throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.specialisation = input.specialisation.trim();
  }
  if (input.consultationFee !== undefined) {
    const fee = departmentFee(input.consultationFee);
    if (fee === null) throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.consultationFee = fee;
  }
  if (input.departmentIds !== undefined) {
    const ids = staffIds(input.departmentIds);
    if (!ids?.length) throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.departmentIds = ids;
  }
  if (input.active !== undefined) {
    if (typeof input.active !== 'boolean' || Object.keys(body).length)
      throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.active = input.active;
  }
  if (!Object.keys(body).length)
    throw new AuthClientError(400, 'VALIDATION_ERROR');
  return body;
}
function checkDoctorResult(
  result: DoctorAdminSummary,
  body: DoctorUpdate,
  id?: string,
) {
  if (
    (id && result.id !== id) ||
    (body.specialisation !== undefined &&
      result.specialisation !== body.specialisation) ||
    (body.consultationFee !== undefined &&
      result.consultationFee !== body.consultationFee) ||
    (body.departmentIds !== undefined &&
      JSON.stringify(result.departmentIds) !==
        JSON.stringify(body.departmentIds)) ||
    (body.active !== undefined && result.active !== body.active)
  )
    throw invalidResponse();
  return result;
}
function staffEditBody(input: StaffUpdate): StaffUpdate {
  const body: StaffUpdate = {};
  if (input.name !== undefined) {
    if (
      typeof input.name !== 'string' ||
      !input.name.trim() ||
      input.name.length > 120
    )
      throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.name = input.name.trim();
  }
  if (input.phone !== undefined) {
    if (typeof input.phone !== 'string' || input.phone.length > 25)
      throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.phone = input.phone.trim();
  }
  if (input.role !== undefined) {
    if (!isStaffRole(input.role))
      throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.role = input.role;
  }
  if (input.departmentIds !== undefined) {
    const ids = staffIds(input.departmentIds);
    if (!ids) throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.departmentIds = ids;
  }
  if (input.labApprovalAllowed !== undefined) {
    if (
      typeof input.labApprovalAllowed !== 'boolean' ||
      (input.labApprovalAllowed && body.role && body.role !== 'LAB_TECHNICIAN')
    )
      throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.labApprovalAllowed = input.labApprovalAllowed;
  }
  if (input.active !== undefined) {
    if (typeof input.active !== 'boolean' || Object.keys(body).length)
      throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.active = input.active;
  }
  if (!Object.keys(body).length)
    throw new AuthClientError(400, 'VALIDATION_ERROR');
  return body;
}
function checkStaffResult(
  result: StaffSummary,
  body: StaffUpdate,
  id?: string,
) {
  if (
    (id && result.id !== id) ||
    (body.name !== undefined && result.name !== body.name) ||
    (body.role !== undefined && result.role !== body.role) ||
    (body.departmentIds !== undefined &&
      JSON.stringify(result.departmentIds) !==
        JSON.stringify(body.departmentIds)) ||
    (body.labApprovalAllowed !== undefined &&
      result.labApprovalAllowed !== body.labApprovalAllowed) ||
    (body.active === false && result.active) ||
    (body.active === true && result.activation === 'DISABLED')
  )
    throw invalidResponse();
  return result;
}
export function departmentFee(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$(?![\s\S])/.test(value)
  )
    return null;
  const [whole, fraction = ''] = value.split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}
function departmentFrom(value: unknown, hospitalId: string): Department {
  if (
    !object(value) ||
    !uuid(value.id) ||
    value.hospitalId !== hospitalId ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    value.name.length > 120 ||
    typeof value.active !== 'boolean' ||
    typeof value.consultationFee !== 'string' ||
    departmentFee(value.consultationFee) !== value.consultationFee
  )
    throw invalidResponse();
  return {
    id: value.id,
    hospitalId,
    name: value.name,
    active: value.active,
    consultationFee: value.consultationFee,
  };
}
function departmentBody(
  input: Partial<DepartmentInput>,
  partial: boolean,
): Partial<DepartmentInput> {
  const body: Partial<DepartmentInput> = {};
  if (input.name !== undefined) {
    if (
      typeof input.name !== 'string' ||
      !input.name.trim() ||
      input.name.length > 120
    )
      throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.name = input.name.trim();
  }
  if (input.consultationFee !== undefined) {
    const fee = departmentFee(input.consultationFee);
    if (fee === null) throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.consultationFee = fee;
  }
  if (input.active !== undefined) {
    if (typeof input.active !== 'boolean')
      throw new AuthClientError(400, 'VALIDATION_ERROR');
    body.active = input.active;
  }
  if ((!partial && !body.name) || !Object.keys(body).length)
    throw new AuthClientError(400, 'VALIDATION_ERROR');
  return body;
}
function checkDepartmentResult(
  result: Department,
  body: Partial<DepartmentInput>,
  id?: string,
) {
  if (
    (id && result.id !== id) ||
    (body.name !== undefined && result.name !== body.name) ||
    (body.consultationFee !== undefined &&
      result.consultationFee !== body.consultationFee) ||
    (body.active !== undefined && result.active !== body.active)
  )
    throw invalidResponse();
  return result;
}
function hospitalAdminFrom(
  value: unknown,
  hospitalId: string,
): HospitalAdminSummary {
  if (
    !object(value) ||
    !uuid(value.id) ||
    value.hospitalId !== hospitalId ||
    value.role !== 'HOSPITAL_ADMIN' ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    typeof value.email !== 'string' ||
    !value.email.includes('@') ||
    (value.phone !== null &&
      (typeof value.phone !== 'string' ||
        !/^\+[1-9]\d{7,14}$/.test(value.phone))) ||
    typeof value.active !== 'boolean' ||
    (value.activation !== 'UNACTIVATED' &&
      value.activation !== 'ACTIVE' &&
      value.activation !== 'DISABLED') ||
    value.active !== (value.activation === 'ACTIVE')
  )
    throw invalidResponse();
  return {
    id: value.id,
    hospitalId,
    name: value.name,
    email: value.email,
    phone: value.phone,
    role: 'HOSPITAL_ADMIN',
    active: value.active,
    activation: value.activation,
  };
}
const hospitalStatuses: readonly HospitalStatus[] = [
  'PENDING',
  'VERIFIED',
  'SUSPENDED',
];
export function hospitalFrom(value: unknown): Hospital {
  if (
    !object(value) ||
    !uuid(value.id) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    typeof value.city !== 'string' ||
    !hospitalStatuses.some((status) => status === value.status) ||
    !object(value.address)
  )
    throw invalidResponse();
  const address = value.address;
  if (
    typeof address.line1 !== 'string' ||
    (address.line2 !== undefined && typeof address.line2 !== 'string') ||
    typeof address.city !== 'string' ||
    address.city !== value.city ||
    typeof address.state !== 'string' ||
    typeof address.postalCode !== 'string' ||
    typeof address.country !== 'string'
  )
    throw invalidResponse();
  return {
    id: value.id,
    name: value.name,
    city: value.city,
    status: value.status as HospitalStatus,
    address: {
      line1: address.line1,
      ...(typeof address.line2 === 'string' ? { line2: address.line2 } : {}),
      city: address.city,
      state: address.state,
      postalCode: address.postalCode,
      country: address.country,
    },
  };
}
function hospitalBody(input: HospitalInput): HospitalInput {
  const { name, address } = input;
  return {
    name,
    address: {
      line1: address.line1,
      ...(address.line2 ? { line2: address.line2 } : {}),
      city: address.city,
      state: address.state,
      postalCode: address.postalCode,
      country: address.country,
    },
  };
}
export type PatientPage = {
  items: PatientDirectoryEntry[];
  page: number;
  total: number;
  totalPages: number;
};

function patientDirectoryFrom(
  value: unknown,
  role: CurrentUser['role'],
): PatientDirectoryEntry {
  if (
    !object(value) ||
    !uuid(value.id) ||
    typeof value.patientNumber !== 'string' ||
    !value.patientNumber ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    !iso(value.registeredAt)
  )
    throw invalidResponse();
  const basic = {
    id: value.id,
    patientNumber: value.patientNumber,
    name: value.name,
    registeredAt: value.registeredAt,
  };
  if (role === 'HOSPITAL_ADMIN') return basic;
  if (
    typeof value.dateOfBirth !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.dateOfBirth) ||
    !iso(value.dateOfBirth) ||
    typeof value.sex !== 'string' ||
    !value.sex
  )
    throw invalidResponse();
  return {
    ...basic,
    dateOfBirth: value.dateOfBirth,
    sex: value.sex,
    ...(role === 'RECEPTIONIST' &&
    typeof value.phoneMasked === 'string' &&
    /^••••• \d{4}$/.test(value.phoneMasked)
      ? { phoneMasked: value.phoneMasked }
      : {}),
  };
}
function patientDetailFrom(
  value: unknown,
  role: CurrentUser['role'],
  id?: string,
): PatientProfile | PatientDirectoryEntry {
  const basic = patientDirectoryFrom(value, role);
  if (id !== undefined && basic.id !== id) throw invalidResponse();
  if (role !== 'RECEPTIONIST' && role !== 'PATIENT') return basic;
  if (!object(value) || !basic.dateOfBirth || !basic.sex)
    throw invalidResponse();
  const { email, phone, address, emergencyContact } = value;
  if (
    (email !== undefined && typeof email !== 'string') ||
    (phone !== undefined && typeof phone !== 'string')
  )
    throw invalidResponse();
  const result: PatientProfile = {
    id: basic.id,
    patientNumber: basic.patientNumber,
    name: basic.name,
    registeredAt: basic.registeredAt,
    dateOfBirth: basic.dateOfBirth,
    sex: basic.sex,
    ...(typeof email === 'string' ? { email } : {}),
    ...(typeof phone === 'string' ? { phone } : {}),
  };
  if (address !== undefined) {
    if (
      !object(address) ||
      typeof address.line1 !== 'string' ||
      typeof address.city !== 'string' ||
      typeof address.state !== 'string' ||
      typeof address.postalCode !== 'string' ||
      typeof address.country !== 'string' ||
      (address.line2 !== undefined && typeof address.line2 !== 'string')
    )
      throw invalidResponse();
    result.address = {
      line1: address.line1,
      ...(typeof address.line2 === 'string' ? { line2: address.line2 } : {}),
      city: address.city,
      state: address.state,
      postalCode: address.postalCode,
      country: address.country,
    };
  }
  if (emergencyContact !== undefined) {
    if (
      !object(emergencyContact) ||
      typeof emergencyContact.name !== 'string' ||
      typeof emergencyContact.phone !== 'string' ||
      typeof emergencyContact.relationship !== 'string'
    )
      throw invalidResponse();
    result.emergencyContact = {
      name: emergencyContact.name,
      phone: emergencyContact.phone,
      relationship: emergencyContact.relationship,
    };
  }
  return result;
}

export function createAuthClient(transport: AuthTransport) {
  let session: { value: AuthSession; expiresAt: number } | null = null;
  let challenge: VerificationChallenge | null = null;
  let revision = 0;
  // The auth budget is per IP, not per account. Session invalidation must not
  // clear a known server cooldown or encourage repeated authentication calls.
  let authRateLimitedUntil = 0;
  const now = transport.now ?? Date.now;
  const notificationCredentialListeners = new Set<() => void>();
  function invalidate() {
    revision++;
    session = null;
    challenge = null;
  }
  const changed = () => transport.changed();
  function remember(value: AuthSession) {
    const rotated = session?.value.accessToken !== value.accessToken;
    session = { value, expiresAt: now() + value.expiresIn * 1000 };
    if (rotated) for (const listener of notificationCredentialListeners) {
      // A transport callback cannot make credential rotation fail.
      try { listener(); } catch { /* REST remains available. */ }
    }
  }
  async function request(
    path: string,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'GET',
    body?: unknown,
    csrf?: string,
    token?: string,
  ): Promise<Record<string, unknown>> {
    const authPath = path === '/csrf' || path.startsWith('/auth/');
    if (authPath && now() < authRateLimitedUntil)
      throw new AuthClientError(
        429,
        'RATE_LIMITED',
        Math.max(1, Math.ceil((authRateLimitedUntil - now()) / 1000)),
      );
    const headers: Record<string, string> = { Accept: 'application/json' };
    const multipart = body instanceof FormData;
    if (method !== 'GET') {
      if (!multipart) headers['Content-Type'] = 'application/json';
      if (!csrf) throw invalidResponse();
      headers['X-CSRF-Token'] = csrf;
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    let response: Response;
    try {
      response = await transport.fetch(`${transport.origin}${path}`, {
        method,
        headers,
        credentials: 'include',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.onrender\.com\/api\/medcore$/.test(transport.origin) ? 'same-origin' : 'no-referrer',
        ...(method !== 'GET'
          ? { body: multipart ? body : JSON.stringify(body) }
          : {}),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new AuthClientError(503, 'NETWORK_ERROR');
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code =
        object(payload) &&
        object(payload.error) &&
        typeof payload.error.code === 'string'
          ? payload.error.code
          : 'REQUEST_FAILED';
      const retry = response.headers.get('retry-after');
      const seconds =
        response.status === 429 && retry && /^\d{1,4}$/.test(retry)
          ? Number(retry)
          : undefined;
      const retryAfter =
        seconds !== undefined && seconds >= 1 && seconds <= 900
          ? seconds
          : undefined;
      if (authPath && code === 'RATE_LIMITED' && retryAfter !== undefined)
        authRateLimitedUntil = Math.max(
          authRateLimitedUntil,
          now() + retryAfter * 1000,
        );
      throw new AuthClientError(response.status, code, retryAfter);
    }
    if (
      !object(payload) ||
      payload.success !== true ||
      !Object.hasOwn(payload, 'data')
    )
      throw invalidResponse();
    return payload;
  }
  // Each mutation bootstraps its own CSRF under the *same* cross-tab lock as the POST.
  // Do not automatically retry a mutation/refresh after an uncertain network response.
  async function post(
    path: string,
    body: unknown,
    token?: string,
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'POST',
    expectedRevision?: number,
  ): Promise<unknown> {
    const { data } = await request('/csrf');
    if (
      !object(data) ||
      typeof data.csrfToken !== 'string' ||
      !/^c1\.\d{1,12}\.[A-Za-z0-9_-]{43}$/.test(data.csrfToken)
    )
      throw invalidResponse();
    if (expectedRevision !== undefined && revision !== expectedRevision)
      throw new AuthClientError(401, 'SESSION_CHANGED');
    return (await request(path, method, body, data.csrfToken, token)).data;
  }
  async function refresh(): Promise<AuthSession> {
    const start = revision;
    try {
      const next = sessionFrom(await post('/auth/refresh', {}));
      if (revision !== start) throw new AuthClientError(401, 'SESSION_CHANGED');
      remember(next);
      return next;
    } catch (error) {
      session = null;
      throw error;
    }
  }
  // This is a credential, not a cached authorization result. Every protected
  // resource GET independently checks the live session, account, role and
  // resource scope on the server. Avoid a redundant /auth/me before each GET.
  async function readCredential(): Promise<AuthSession> {
    if (!session || session.expiresAt - now() <= 30000) return refresh();
    return session.value;
  }
  async function current(): Promise<AuthSession> {
    if (!session || session.expiresAt - now() <= 30000) return refresh();
    const start = revision;
    const prior = session.value;
    try {
      const user = profileFrom(
        (
          await request(
            '/auth/me',
            'GET',
            undefined,
            undefined,
            prior.accessToken,
          )
        ).data,
      );
      if (
        start !== revision ||
        user.id !== prior.user.id ||
        user.hospitalId !== prior.user.hospitalId ||
        user.role !== prior.user.role
      )
        throw new AuthClientError(401, 'SESSION_CHANGED');
      const next = { ...prior, user };
      if (session) session.value = next;
      return next;
    } catch (error) {
      // A rate-limit denial is not proof of an invalid credential. Retain the
      // bearer in memory, but the failed check never authorizes the workspace.
      if (!(error instanceof AuthClientError && error.status === 429))
        session = null;
      // A revoked token is never treated as authorized. Ask the server to validate the cookie once.
      if (
        error instanceof AuthClientError &&
        error.status === 401 &&
        start === revision &&
        error.code !== 'SESSION_CHANGED'
      )
        return refresh();
      throw error;
    }
  }
  async function verification(
    path: '/auth/verify-email' | '/auth/verify-phone',
    body: VerificationRequest | PhoneVerificationRequest,
  ): Promise<VerificationResponse> {
    return transport.lock(async () => {
      const start = revision;
      const token =
        path === '/auth/verify-phone'
          ? (await current()).accessToken
          : undefined;
      const data = await post(path, body, token);
      if (start !== revision) throw new AuthClientError(401, 'SESSION_CHANGED');
      if (!object(data)) throw invalidResponse();
      if (data.status === 'VERIFIED') {
        challenge = null;
        return { status: 'VERIFIED' };
      }
      if (data.status !== 'CHALLENGE') throw invalidResponse();
      const next = challengeFrom(data.challenge);
      if (next.channel !== (path === '/auth/verify-phone' ? 'PHONE' : 'EMAIL'))
        throw invalidResponse();
      challenge = next;
      return { status: 'CHALLENGE', challenge: next };
    });
  }
  async function hospitalAccess<T>(
    expectedUserId: string,
    permission: string,
    targetId: string | null,
    work: (token: string, start: number) => Promise<T>,
    platformOnly = false,
  ): Promise<T> {
    return transport.lock(async () => {
      const start = revision;
      const active = await (permission.startsWith('GET ')
        ? readCredential()
        : current());
      if (start !== revision || active.user.id !== expectedUserId)
        throw new AuthClientError(401, 'SESSION_CHANGED');
      const user = active.user;
      if (
        (platformOnly && user.role !== 'SUPER_ADMIN') ||
        !user.permissions.includes(permission) ||
        (user.role !== 'SUPER_ADMIN' &&
          (user.role !== 'HOSPITAL_ADMIN' ||
            !targetId ||
            user.hospitalId !== targetId))
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      try {
        const result = await work(active.accessToken, start);
        if (start !== revision)
          throw new AuthClientError(401, 'SESSION_CHANGED');
        return result;
      } catch (error) {
        if (
          start === revision &&
          error instanceof AuthClientError &&
          error.status === 401
        )
          session = null;
        throw error;
      }
    });
  }
  async function patientAccess<T>(
    expected: CurrentUser,
    permission: string,
    work: (token: string, start: number) => Promise<T>,
  ): Promise<T> {
    return transport.lock(async () => {
      const start = revision;
      const active = await (permission.startsWith('GET ')
        ? readCredential()
        : current());
      const user = active.user;
      if (
        start !== revision ||
        user.id !== expected.id ||
        user.hospitalId !== expected.hospitalId ||
        user.role !== expected.role ||
        user.patientId !== expected.patientId ||
        user.doctorId !== expected.doctorId
      )
        throw new AuthClientError(401, 'SESSION_CHANGED');
      if (!user.hospitalId || !user.permissions.includes(permission))
        throw new AuthClientError(403, 'FORBIDDEN');
      try {
        const result = await work(active.accessToken, start);
        if (start !== revision)
          throw new AuthClientError(401, 'SESSION_CHANGED');
        return result;
      } catch (error) {
        if (
          start === revision &&
          error instanceof AuthClientError &&
          error.status === 401
        )
          session = null;
        throw error;
      }
    });
  }
  async function inboxAccess<T>(expected: CurrentUser, permission: InboxPermission, work: (token: string, start: number) => Promise<T>): Promise<T> {
    if (!canUseInbox(expected, permission)) throw new AuthClientError(403, 'FORBIDDEN');
    return transport.lock(async () => {
      const start = revision;
      const active = await (permission.startsWith('GET ') ? readCredential() : current());
      if (start !== revision || !sameInboxScope(expected, active.user)) throw new AuthClientError(401, 'SESSION_CHANGED');
      if (!canUseInbox(active.user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      try {
        const result = await work(active.accessToken, start);
        if (start !== revision) throw new AuthClientError(401, 'SESSION_CHANGED');
        return result;
      } catch (error) {
        if (start === revision && error instanceof AuthClientError && error.status === 401) session = null;
        throw error;
      }
    });
  }
  async function labBinary(path: string, token: string, mime: string, max: number, expectedSize?: number): Promise<Blob> {
    let response: Response;
    try {
      response = await transport.fetch(`${transport.origin}${path}`, { method: 'GET', headers: { Accept: mime, Authorization: `Bearer ${token}` }, credentials: 'include', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(45000) });
    } catch { throw new AuthClientError(503, 'NETWORK_ERROR'); }
    if (!response.ok) throw new AuthClientError(response.status, 'REQUEST_FAILED');
    const length = response.headers.get('content-length'), size = Number(length);
    if (response.headers.get('content-type') !== mime || !length || !/^\d+$/.test(length) || !Number.isSafeInteger(size) || size < (mime === 'application/pdf' ? 100 : 5) || size > max || (expectedSize !== undefined && size !== expectedSize) || !response.body) throw invalidResponse();
    const reader = response.body.getReader(), bytes = new Uint8Array(size);
    let offset = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > size) { await reader.cancel(); throw invalidResponse(); }
        bytes.set(value, offset); offset += value.length;
      }
    } finally { reader.releaseLock(); }
    if (offset !== size || new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') throw invalidResponse();
    return new Blob([bytes.buffer], { type: mime });
  }
  return {
    invalidate,
    pendingChallenge: () => (challenge ? { ...challenge } : null),
    clearChallenge: () => {
      challenge = null;
    },
    async notificationInbox(user: CurrentUser, query: InboxQuery): Promise<NotificationInboxPage> {
      const q = inboxQueryString(query);
      if (!q) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return inboxAccess(user, 'GET /notifications/me', async token => {
        const result = notificationPage(await request(`/notifications/me?${q}`, 'GET', undefined, undefined, token), query);
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async notificationDetail(user: CurrentUser, previous: Notification): Promise<NotificationDetail> {
      const selected = notificationProjection(previous);
      if (!selected) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return inboxAccess(user, 'GET /notifications/:id', async token => {
        const result = notificationDetail((await request(`/notifications/${selected.id}`, 'GET', undefined, undefined, token)).data, selected);
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async notificationRecord(user: CurrentUser, id: unknown, path: string): Promise<NotificationRecordView> {
      const selected = notificationRecordId(id);
      if (!selected || !['/portal','/appointments','/medical-records','/pharmacy'].includes(path)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (!canOpenWorkspace(user, path)) throw new AuthClientError(403, 'FORBIDDEN');
      return inboxAccess(user, 'GET /notifications/:id/record', async token => {
        const result = notificationRecordProjection((await request(`/notifications/${selected}/record`, 'GET', undefined, undefined, token)).data, user, selected, path);
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async downloadNotificationRecord(user: CurrentUser, selected: NotificationRecordView): Promise<Blob> {
      const path = notificationRecordRoute(user, selected.notification);
      if (!path || !notificationRecordPdf(user, selected, selected)) throw new AuthClientError(403, 'FORBIDDEN');
      return inboxAccess(user, 'GET /notifications/:id/record', async token => {
        const fresh = notificationRecordProjection((await request(`/notifications/${selected.notification.id}/record`, 'GET', undefined, undefined, token)).data, user, selected.notification.id, path);
        const pdf = fresh && notificationRecordPdf(user, selected, fresh);
        if (!pdf) throw new AuthClientError(403, 'FORBIDDEN');
        return labBinary(pdf, token, 'application/pdf', 8 * 1024 * 1024);
      });
    },
    async markNotification(user: CurrentUser, previous: Notification, read: boolean): Promise<Notification> {
      const selected = notificationProjection(previous);
      if (!selected || typeof read !== 'boolean') throw new AuthClientError(400, 'VALIDATION_ERROR');
      return inboxAccess(user, 'PATCH /notifications/:id', async (token, start) => {
        const result = notificationReceipt(await post(`/notifications/${selected.id}`, { read }, token, 'PATCH', start), selected, read);
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async markAllNotifications(user: CurrentUser, confirmed: boolean): Promise<{ updated: number }> {
      if (confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return inboxAccess(user, 'POST /notifications/read-all', async (token, start) => {
        const result = notificationReadAllReceipt(await post('/notifications/read-all', { confirmed: true }, token, 'POST', start));
        if (!result) throw invalidResponse();
        return result;
      });
    },
    onNotificationCredentialChanged(listener: () => void): () => void {
      notificationCredentialListeners.add(listener);
      return () => { notificationCredentialListeners.delete(listener); };
    },
    // The token is used only by the in-memory, receive-only handshake callback.
    // The socket server independently revalidates the live session and scope.
    async connectNotificationSocket(user: CurrentUser, connect: (origin: string, token: string) => void): Promise<void> {
      return inboxAccess(user, 'GET /notifications/me', async token => { connect(transport.origin, token); });
    },
    async hospitals(page: number, search: string): Promise<HospitalPage> {
      if (
        !Number.isInteger(page) ||
        page < 1 ||
        page > 100000 ||
        search.length > 120
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const payload = await request(
        `/hospitals/public?page=${page}&limit=20&search=${encodeURIComponent(search)}`,
      );
      if (
        !Array.isArray(payload.data) ||
        !object(payload.meta) ||
        payload.meta.page !== page ||
        typeof payload.meta.total !== 'number' ||
        !Number.isSafeInteger(payload.meta.total) ||
        payload.meta.total < 0 ||
        payload.meta.totalPages !== Math.ceil(payload.meta.total / 20) ||
        payload.data.length > 20
      )
        throw invalidResponse();
      const items = payload.data.map((item: unknown) => {
        if (
          !object(item) ||
          !uuid(item.id) ||
          typeof item.name !== 'string' ||
          typeof item.city !== 'string'
        )
          throw invalidResponse();
        return { id: item.id, name: item.name, city: item.city };
      });
      return {
        items,
        page,
        total: payload.meta.total,
        totalPages: payload.meta.totalPages as number,
      };
    },
    async adminHospitals(
      expectedUserId: string,
      page: number,
      search: string,
      status: HospitalStatus | '',
    ): Promise<AdminHospitalPage> {
      if (
        !Number.isInteger(page) ||
        page < 1 ||
        page > 100000 ||
        search.length > 120 ||
        (status && !hospitalStatuses.includes(status))
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'GET /hospitals',
        null,
        async (token) => {
          const payload = await request(
            `/hospitals?page=${page}&limit=20&search=${encodeURIComponent(search)}${status ? `&status=${status}` : ''}`,
            'GET',
            undefined,
            undefined,
            token,
          );
          if (
            !Array.isArray(payload.data) ||
            !object(payload.meta) ||
            payload.meta.page !== page ||
            payload.meta.limit !== 20 ||
            typeof payload.meta.total !== 'number' ||
            !Number.isSafeInteger(payload.meta.total) ||
            payload.meta.total < 0 ||
            payload.meta.totalPages !== Math.ceil(payload.meta.total / 20) ||
            payload.data.length !==
              Math.min(20, Math.max(0, payload.meta.total - (page - 1) * 20))
          )
            throw invalidResponse();
          const items = payload.data.map(hospitalFrom);
          if (
            new Set(items.map((item) => item.id)).size !== items.length ||
            (status && items.some((item) => item.status !== status))
          )
            throw invalidResponse();
          return {
            items,
            page,
            total: payload.meta.total,
            totalPages: payload.meta.totalPages as number,
          };
        },
      );
    },
    async hospitalDetail(
      expectedUserId: string,
      id: string,
    ): Promise<Hospital> {
      if (!uuid(id)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'GET /hospitals/:id',
        id,
        async (token) => {
          const result = hospitalFrom(
            (
              await request(
                `/hospitals/${id}`,
                'GET',
                undefined,
                undefined,
                token,
              )
            ).data,
          );
          if (result.id !== id) throw invalidResponse();
          return result;
        },
      );
    },
    async subscriptions(user: CurrentUser, hospitalId: string, page: number): Promise<ApiPage<Subscription>> {
      const permission = 'GET /hospitals/:id/subscriptions';
      if (!canManageSubscriptions(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      if (!subscriptionId(hospitalId) || !validPage(page)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(user.id, permission, hospitalId, async token => {
        const result = subscriptionPage(await request(`/hospitals/${hospitalId}/subscriptions?${new URLSearchParams({ page: String(page), limit: '20' })}`, 'GET', undefined, undefined, token), hospitalId, page);
        if (!result) throw invalidResponse();
        return result;
      }, true);
    },
    async createSubscription(user: CurrentUser, hospitalId: string, input: unknown, confirmed: boolean): Promise<Subscription> {
      const permission = 'POST /hospitals/:id/subscriptions';
      if (!canManageSubscriptions(user) || !canManageSubscriptions(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const body = subscriptionCreateBody(input, confirmed);
      if (!subscriptionId(hospitalId) || !body) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(user.id, permission, hospitalId, async (token, start) => {
        const saved = subscriptionCreateReceipt(await post(`/hospitals/${hospitalId}/subscriptions`, body, token, 'POST', start), hospitalId, body);
        if (!saved) throw invalidResponse();
        return saved;
      }, true);
    },
    async updateSubscription(user: CurrentUser, hospitalId: string, raw: Subscription, next: SubscriptionStatus, confirmed: boolean): Promise<Subscription> {
      const permission = 'PATCH /subscriptions/:id';
      if (!canManageSubscriptions(user) || !canManageSubscriptions(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const row = subscriptionProjection(raw, hospitalId), body = row && subscriptionUpdateBody(row, next, confirmed);
      if (!row || !body) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(user.id, permission, hospitalId, async (token, start) => {
        const saved = subscriptionUpdateReceipt(await post(`/subscriptions/${row.id}`, body, token, 'PATCH', start), row, next);
        if (!saved) throw invalidResponse();
        return saved;
      }, true);
    },
    async departments(
      expectedUserId: string,
      hospitalId: string,
      page: number,
      search: string,
      active: boolean | null,
    ): Promise<DepartmentPage> {
      if (
        !uuid(hospitalId) ||
        !Number.isInteger(page) ||
        page < 1 ||
        page > 100000 ||
        typeof search !== 'string' ||
        search.length > 120 ||
        (active !== null && typeof active !== 'boolean')
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'GET /hospitals/:id/departments',
        hospitalId,
        async (token) => {
          const payload = await request(
            `/hospitals/${hospitalId}/departments?page=${page}&limit=20&search=${encodeURIComponent(search)}${active === null ? '' : `&active=${active}`}`,
            'GET',
            undefined,
            undefined,
            token,
          );
          const meta = payload.meta;
          if (
            !Array.isArray(payload.data) ||
            !object(meta) ||
            meta.page !== page ||
            meta.limit !== 20 ||
            typeof meta.total !== 'number' ||
            !Number.isSafeInteger(meta.total) ||
            meta.total < 0 ||
            meta.totalPages !== Math.ceil(meta.total / 20) ||
            payload.data.length !==
              Math.min(20, Math.max(0, meta.total - (page - 1) * 20))
          )
            throw invalidResponse();
          const items = payload.data.map((item) =>
            departmentFrom(item, hospitalId),
          );
          if (
            new Set(items.map((item) => item.id)).size !== items.length ||
            (active !== null && items.some((item) => item.active !== active))
          )
            throw invalidResponse();
          return {
            items,
            page,
            total: meta.total,
            totalPages: meta.totalPages as number,
          };
        },
      );
    },
    async createDepartment(
      expectedUserId: string,
      hospitalId: string,
      input: DepartmentInput,
    ): Promise<Department> {
      if (!uuid(hospitalId)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body = {
        active: true,
        consultationFee: '0.00',
        ...departmentBody(input, false),
      };
      return hospitalAccess(
        expectedUserId,
        'POST /hospitals/:id/departments',
        hospitalId,
        async (token, start) =>
          checkDepartmentResult(
            departmentFrom(
              await post(
                `/hospitals/${hospitalId}/departments`,
                body,
                token,
                'POST',
                start,
              ),
              hospitalId,
            ),
            body,
          ),
      );
    },
    async updateDepartment(
      expectedUserId: string,
      hospitalId: string,
      id: string,
      input: Partial<DepartmentInput>,
    ): Promise<Department> {
      if (!uuid(hospitalId) || !uuid(id))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body = departmentBody(input, true);
      return hospitalAccess(
        expectedUserId,
        'PATCH /departments/:id',
        hospitalId,
        async (token, start) =>
          checkDepartmentResult(
            departmentFrom(
              await post(`/departments/${id}`, body, token, 'PATCH', start),
              hospitalId,
            ),
            body,
            id,
          ),
      );
    },
    async staff(
      expectedUserId: string,
      hospitalId: string,
      page: number,
      search: string,
      role: StaffRole | '',
    ): Promise<StaffPage> {
      if (
        !uuid(hospitalId) ||
        !Number.isInteger(page) ||
        page < 1 ||
        page > 100000 ||
        typeof search !== 'string' ||
        search.length > 120 ||
        (role && !isStaffRole(role))
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'GET /staff',
        hospitalId,
        async (token) => {
          const payload = await request(
            `/staff?hospitalId=${hospitalId}&page=${page}&limit=20&search=${encodeURIComponent(search)}${role ? `&role=${role}` : ''}`,
            'GET',
            undefined,
            undefined,
            token,
          );
          const meta = payload.meta;
          if (
            !Array.isArray(payload.data) ||
            !object(meta) ||
            meta.page !== page ||
            meta.limit !== 20 ||
            typeof meta.total !== 'number' ||
            !Number.isSafeInteger(meta.total) ||
            meta.total < 0 ||
            meta.totalPages !== Math.ceil(meta.total / 20) ||
            payload.data.length !==
              Math.min(20, Math.max(0, meta.total - (page - 1) * 20))
          )
            throw invalidResponse();
          const items = payload.data.map((item) => staffFrom(item, hospitalId));
          if (
            new Set(items.map((item) => item.id)).size !== items.length ||
            (role && items.some((item) => item.role !== role))
          )
            throw invalidResponse();
          return {
            items,
            page,
            total: meta.total,
            totalPages: meta.totalPages as number,
          };
        },
      );
    },
    async provisionStaff(
      expectedUserId: string,
      hospitalId: string,
      input: ProvisionStaffInput,
    ): Promise<StaffSummary> {
      if (
        !uuid(hospitalId) ||
        typeof input.email !== 'string' ||
        !input.email.trim() ||
        input.email.length > 254
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body = staffEditBody({
        name: input.name,
        phone: input.phone,
        role: input.role,
        departmentIds: input.departmentIds ?? [],
        labApprovalAllowed: input.labApprovalAllowed ?? false,
      });
      if (!body.name || !body.role)
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const email = input.email.trim().toLowerCase();
      return hospitalAccess(
        expectedUserId,
        'POST /staff',
        hospitalId,
        async (token, start) => {
          const result = checkStaffResult(
            staffFrom(
              await post('/staff', { ...body, email }, token, 'POST', start),
              hospitalId,
            ),
            body,
          );
          if (result.activation !== 'UNACTIVATED' || result.email !== email)
            throw invalidResponse();
          return result;
        },
      );
    },
    async updateStaff(
      expectedUserId: string,
      hospitalId: string,
      id: string,
      input: StaffUpdate,
    ): Promise<StaffSummary> {
      if (!uuid(hospitalId) || !uuid(id))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body = staffEditBody(input);
      return hospitalAccess(
        expectedUserId,
        'PATCH /staff/:id',
        hospitalId,
        async (token, start) =>
          checkStaffResult(
            staffFrom(
              await post(`/staff/${id}`, body, token, 'PATCH', start),
              hospitalId,
            ),
            body,
            id,
          ),
      );
    },
    async auditEntries(
      expectedUserId: string,
      hospitalId: string,
      page: number,
      from = '',
      to = '',
    ): Promise<AuditPage> {
      if (
        !uuid(hospitalId) ||
        !Number.isInteger(page) ||
        page < 1 ||
        page > 100000 ||
        (from !== '' && !auditDate(from)) ||
        (to !== '' && !auditDate(to)) ||
        (from && to && from > to)
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'GET /audit-logs',
        hospitalId,
        async (token) => {
          const query = new URLSearchParams({
            hospitalId,
            page: String(page),
            limit: '20',
            ...(from ? { from } : {}),
            ...(to ? { to } : {}),
          });
          const payload = await request(
            `/audit-logs?${query}`,
            'GET',
            undefined,
            undefined,
            token,
          );
          const meta = payload.meta;
          if (
            !Array.isArray(payload.data) ||
            !object(meta) ||
            meta.page !== page ||
            meta.limit !== 20 ||
            typeof meta.total !== 'number' ||
            !Number.isSafeInteger(meta.total) ||
            meta.total < 0 ||
            meta.totalPages !== Math.ceil(meta.total / 20) ||
            payload.data.length !==
              Math.min(20, Math.max(0, meta.total - (page - 1) * 20))
          )
            throw invalidResponse();
          const items = payload.data.map((item) => auditFrom(item, hospitalId));
          if (
            new Set(items.map((item) => item.id)).size !== items.length ||
            items.some(
              (item, index) =>
                (from && item.timestamp.slice(0, 10) < from) ||
                (to && item.timestamp.slice(0, 10) > to) ||
                (index > 0 &&
                  (items[index - 1].timestamp < item.timestamp ||
                    (items[index - 1].timestamp === item.timestamp &&
                      items[index - 1].id <= item.id))),
            )
          )
            throw invalidResponse();
          return {
            items,
            page,
            total: meta.total,
            totalPages: meta.totalPages as number,
          };
        },
      );
    },
    async facilities(
      user: CurrentUser,
      kind: FacilityKind,
      page: number,
      search: string,
      parentId?: string,
    ): Promise<ApiPage<FacilityDirectoryEntry>> {
      if (!['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE'].includes(user.role))
        throw new AuthClientError(403, 'FORBIDDEN');
      if (
        !Object.hasOwn(facilityRoutes, kind) ||
        !validPage(page) ||
        !facilitySearch(search) ||
        (parentId !== undefined && (kind === 'WARD' || !uuid(parentId)))
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const route = facilityRoutes[kind],
        q = new URLSearchParams({
          page: String(page),
          limit: '20',
          search: search.trim(),
        });
      if (parentId) q.set(kind === 'ROOM' ? 'wardId' : 'roomId', parentId);
      return patientAccess(user, `GET /${route}`, async (token) => {
        const result = recordPage(
          await request(`/${route}?${q}`, 'GET', undefined, undefined, token),
          page,
          (r) => facilityProjection(r, user, kind, parentId),
        );
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async saveFacility(
      user: CurrentUser,
      kind: FacilityKind,
      raw: FacilityMutation,
      id?: string,
    ): Promise<FacilityDirectoryEntry> {
      if (user.role !== 'HOSPITAL_ADMIN')
        throw new AuthClientError(403, 'FORBIDDEN');
      if (
        !Object.hasOwn(facilityRoutes, kind) ||
        (id !== undefined && !uuid(id))
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body = facilityBody(kind, raw, id !== undefined);
      if (!body) throw new AuthClientError(400, 'VALIDATION_ERROR');
      const route = facilityRoutes[kind];
      return patientAccess(
        user,
        id ? `PATCH /${route}/:id` : `POST /${route}`,
        async (token, start) => {
          const result = facilityProjection(
            await post(
              id ? `/${route}/${id}` : `/${route}`,
              body,
              token,
              id ? 'PATCH' : 'POST',
              start,
            ),
            user,
            kind,
            body.parentId,
          );
          if (
            !result ||
            (id && result.id !== id) ||
            (body.name !== undefined && result.name !== body.name) ||
            (body.active !== undefined && result.active !== body.active) ||
            (body.chargePerDay !== undefined &&
              result.chargePerDay !== body.chargePerDay) ||
            (body.addNurseId &&
              !result.nurses.some((n) => n.id === body.addNurseId)) ||
            (body.removeNurseId &&
              result.nurses.some((n) => n.id === body.removeNurseId))
          )
            throw invalidResponse();
          return result;
        },
      );
    },
    async invoices(
      user: CurrentUser,
      page: number,
      search = '',
      status?: InvoiceStatus,
    ): Promise<ApiPage<BillingInvoiceSummary>> {
      if (!canReadInvoice(user)) throw new AuthClientError(403, 'FORBIDDEN');
      if (
        !validPage(page) ||
        !billingSearch(search) ||
        (status !== undefined && !invoiceStatuses.includes(status))
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const q = new URLSearchParams({
        page: String(page),
        limit: '20',
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(status ? { status } : {}),
      });
      return patientAccess(user, 'GET /invoices', async (token) => {
        const result = recordPage(
          await request(`/invoices?${q}`, 'GET', undefined, undefined, token),
          page,
          (r) => invoiceSummaryProjection(r, user, status),
        );
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async invoice(
      user: CurrentUser,
      summary: BillingInvoiceSummary,
    ): Promise<BillingInvoice | BillingInvoiceSummary> {
      if (
        !canReadInvoice(user) ||
        !user.permissions.includes('GET /invoices/:id')
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      if (!invoiceSummaryProjection(summary, user))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, 'GET /invoices/:id', async (token) => {
        const result = invoiceDetailProjection(
          (
            await request(
              `/invoices/${summary.id}`,
              'GET',
              undefined,
              undefined,
              token,
            )
          ).data,
          user,
          summary.id,
        );
        if (
          !result ||
          result.patientId !== summary.patientId ||
          result.appointmentId !== summary.appointmentId ||
          result.invoiceNumber !== summary.invoiceNumber
        )
          throw invalidResponse();
        return result;
      });
    },
    async billingVisits(
      user: CurrentUser,
      page: number,
      search = '',
    ): Promise<ApiPage<BillingVisitCandidate>> {
      if (!canWriteInvoice(user) || !canReadInvoice(user))
        throw new AuthClientError(403, 'FORBIDDEN');
      if (!validPage(page) || !billingSearch(search))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const q = new URLSearchParams({
        view: 'eligible-visits',
        page: String(page),
        limit: '20',
        search: search.trim(),
      });
      return patientAccess(user, 'GET /invoices', async (token) => {
        const result = recordPage(
          await request(`/invoices?${q}`, 'GET', undefined, undefined, token),
          page,
          (r) => visitCandidateProjection(r, user),
        );
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async billingRooms(
      user: CurrentUser,
      invoice: BillingInvoice,
      page: number,
    ): Promise<ApiPage<BillingRoomCandidate>> {
      if (
        !canReadInvoice(user) ||
        !canWriteInvoice(user, 'POST /invoices/:id/items')
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      const detail = invoiceDetailProjection(invoice, user);
      if (
        !validPage(page) ||
        !detail ||
        !('items' in detail) ||
        detail.status !== 'DRAFT'
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const q = new URLSearchParams({
        view: 'available-room-charges',
        invoiceId: detail.id,
        page: String(page),
        limit: '20',
      });
      return patientAccess(user, 'GET /invoices', async (token) => {
        const result = recordPage(
          await request(`/invoices?${q}`, 'GET', undefined, undefined, token),
          page,
          (r) => roomCandidateProjection(r, user, detail),
        );
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async createInvoice(
      user: CurrentUser,
      selected: BillingVisitCandidate,
    ): Promise<BillingInvoice> {
      if (!canWriteInvoice(user)) throw new AuthClientError(403, 'FORBIDDEN');
      const visit = visitCandidateProjection(selected, user);
      if (!visit) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, 'POST /invoices', async (token, start) => {
        const result = invoiceDetailProjection(
          await post(
            '/invoices',
            { appointmentId: visit.id },
            token,
            'POST',
            start,
          ),
          user,
        );
        if (
          !result ||
          !('items' in result) ||
          result.status !== 'DRAFT' ||
          result.patientId !== visit.patientId ||
          result.appointmentId !== visit.id ||
          !result.items.some((l) => l.source === 'CONSULTATION')
        )
          throw invalidResponse();
        return result;
      });
    },
    async addInvoiceRoom(
      user: CurrentUser,
      invoice: BillingInvoice,
      selected: BillingRoomCandidate,
    ): Promise<BillingInvoice> {
      if (!canWriteInvoice(user, 'POST /invoices/:id/items'))
        throw new AuthClientError(403, 'FORBIDDEN');
      const detail = invoiceDetailProjection(invoice, user);
      if (!detail || !('items' in detail))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const room = roomCandidateProjection(selected, user, detail);
      if (!room) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(
        user,
        'POST /invoices/:id/items',
        async (token, start) => {
          const result = invoiceDetailProjection(
            await post(
              `/invoices/${detail.id}/items`,
              { source: 'ROOM', sourceId: room.id, quantity: room.quantity },
              token,
              'POST',
              start,
            ),
            user,
            detail.id,
          );
          if (
            !result ||
            !('items' in result) ||
            result.status !== 'DRAFT' ||
            result.appointmentId !== detail.appointmentId ||
            result.patientId !== detail.patientId ||
            result.invoiceNumber !== detail.invoiceNumber ||
            !result.items.some(
              (l) =>
                l.source === 'ROOM' &&
                l.sourceId === room.id &&
                l.quantity === room.quantity &&
                l.unitPrice === room.unitPrice &&
                l.amount === room.amount,
            )
          )
            throw invalidResponse();
          return result;
        },
      );
    },
    async finalizeInvoice(user: CurrentUser, raw: BillingInvoice, confirmed: boolean): Promise<BillingInvoice> {
      const permission = 'POST /invoices/:id/finalize';
      if (!canWriteInvoice(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const invoice = fullInvoice(raw, user);
      if (!invoice || invoice.status !== 'DRAFT' || confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = invoiceMutationProjection(await post(`/invoices/${invoice.id}/finalize`, { confirmed: true, expectedTotal: invoice.total }, token, 'POST', start), user, invoice);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async removeInvoiceRoom(user: CurrentUser, raw: BillingInvoice, itemId: string, confirmed: boolean): Promise<BillingInvoice> {
      const permission = 'DELETE /invoices/:id/items/:itemId';
      if (!canWriteInvoice(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const invoice = fullInvoice(raw, user);
      if (!invoice || invoice.status !== 'DRAFT' || confirmed !== true || !invoice.items.some(i => i.id === itemId && i.source === 'ROOM')) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = invoiceMutationProjection(await post(`/invoices/${invoice.id}/items/${itemId}`, {}, token, 'DELETE', start), user, invoice, itemId);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async invoicePayments(user: CurrentUser, raw: BillingInvoice, page: number): Promise<ApiPage<BillingPayment>> {
      const permission = 'GET /invoices/:id/payments', invoice = fullInvoice(raw, user);
      if (!invoice || !canReadPayment(user, invoice, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      if (!validPage(page)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async token => {
        const result = recordPage(await request(`/invoices/${invoice.id}/payments?${new URLSearchParams({ page: String(page), limit: '20' })}`, 'GET', undefined, undefined, token), page, value => paymentProjection(value, invoice));
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async simulateCheckout(user: CurrentUser, raw: BillingInvoice, method: TestGateway, key: string, confirmed: boolean): Promise<SimulatedCheckoutResult> {
      const invoice = fullInvoice(raw,user);
      if (!invoice || !canCheckout(user,invoice)) throw new AuthClientError(403,'FORBIDDEN');
      const body = simulatedCheckoutBody(user,invoice,method,key,confirmed);
      if (!body) throw new AuthClientError(400,'VALIDATION_ERROR');
      return patientAccess(user,checkoutPermission,async (token,start) => {
        const result = simulatedCheckoutResult(await post(`/invoices/${invoice.id}/checkout`,body,token,'POST',start),body);
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async beginTestCheckout(user: CurrentUser, raw: BillingInvoice, method: TestGateway, key: string, confirmed: boolean): Promise<TestCheckoutResult> {
      const invoice = fullInvoice(raw,user);
      if (!invoice || !canCheckout(user,invoice)) throw new AuthClientError(403,'FORBIDDEN');
      const body = startCheckoutBody(user,invoice,method,key,confirmed);
      if (!body) throw new AuthClientError(400,'VALIDATION_ERROR');
      return patientAccess(user,checkoutPermission,async (token,start) => {
        const result = checkoutResult(await post(`/invoices/${invoice.id}/checkout`,body,token,'POST',start),body,method);
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async resumeTestCheckout(user: CurrentUser, raw: BillingInvoice, rawPayment: BillingPayment, confirmed: boolean): Promise<TestCheckoutResult> {
      const invoice = fullInvoice(raw,user);
      if (!invoice || !canCheckout(user,invoice)) throw new AuthClientError(403,'FORBIDDEN');
      const payment = paymentProjection(rawPayment,invoice);
      const body = payment && resumeCheckoutBody(user,invoice,payment,confirmed);
      if (!body || !payment || payment.method === 'CASH') throw new AuthClientError(400,'VALIDATION_ERROR');
      const method = payment.method;
      return patientAccess(user,checkoutPermission,async (token,start) => {
        const result = checkoutResult(await post(`/invoices/${invoice.id}/checkout`,body,token,'POST',start),body,method);
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async recordCashPayment(user: CurrentUser, raw: BillingInvoice, amount: string, key: string, confirmed: boolean): Promise<BillingPayment> {
      const permission = 'POST /invoices/:id/cash-payments';
      if (!canWriteInvoice(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const invoice = fullInvoice(raw, user), body = invoice && cashPaymentBody(invoice, amount, key, confirmed);
      if (!invoice || !body) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = paymentProjection(await post(`/invoices/${invoice.id}/cash-payments`, body, token, 'POST', start), invoice);
        if (!saved || saved.method !== 'CASH' || saved.status !== 'SUCCEEDED' || saved.amount !== body.amount) throw invalidResponse();
        return saved;
      });
    },
    async downloadInvoicePdf(user: CurrentUser, raw: BillingInvoice): Promise<Blob> {
      const permission = 'GET /invoices/:id/pdf', invoice = fullInvoice(raw, user);
      if (!invoice || !canReadPayment(user, invoice, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, permission, token => labBinary(`/invoices/${invoice.id}/pdf`, token, 'application/pdf', 8 * 1024 * 1024));
    },
    async downloadPaymentReceipt(user: CurrentUser, raw: BillingInvoice, payment: BillingPayment): Promise<Blob> {
      const permission = 'GET /payments/:id/receipt', invoice = fullInvoice(raw, user);
      const receipt = invoice && paymentProjection(payment, invoice);
      if (!invoice || !canReadPayment(user, invoice, permission) || !receipt || receipt.status !== 'SUCCEEDED' || !['PARTIALLY_PAID', 'PAID'].includes(invoice.status)) throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, permission, token => labBinary(`/payments/${receipt.id}/receipt`, token, 'application/pdf', 8 * 1024 * 1024));
    },
    async patientInsuranceClaims(user:CurrentUser,page:number,search='',status?:PatientInsuranceClaim['status']):Promise<ApiPage<PatientInsuranceClaim>> {
      const permission='GET /insurance-claims/me';
      if (!canReadPatientClaims(user)) throw new AuthClientError(403,'FORBIDDEN');
      const q=patientClaimQuery(page,search,status);
      if (!q) throw new AuthClientError(400,'VALIDATION_ERROR');
      return patientAccess(user,permission,async token=>{
        const result=recordPage(await request(`/insurance-claims/me?${q}`,'GET',undefined,undefined,token),page,row=>patientClaimProjection(row,user,status));
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async insuranceClaims(user: CurrentUser, page: number, search = '', filter: ClaimFilter = {}): Promise<ApiPage<InsuranceClaim>> {
      const permission = 'GET /insurance-claims';
      if (!canFinance(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const q = claimQuery(page, search, filter);
      if (!q) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async token => {
        const result = recordPage(await request(`/insurance-claims?${q}`, 'GET', undefined, undefined, token), page, r => claimProjection(r, user, filter));
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async createInsuranceClaim(user: CurrentUser, invoice: BillingInvoiceSummary, input: unknown, confirmed: boolean): Promise<InsuranceClaim> {
      const permission = 'POST /insurance-claims';
      if (!canFinance(user, permission) || !canFinance(user, 'GET /insurance-claims')) throw new AuthClientError(403, 'FORBIDDEN');
      const body = claimCreateBody(user, invoice, input, confirmed);
      if (!body) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = claimProjection(await post('/insurance-claims', body, token, 'POST', start), user, { invoiceId: invoice.id, status: 'DRAFT' });
        if (!saved || saved.patientId !== invoice.patientId || saved.invoiceNumber !== invoice.invoiceNumber || saved.provider !== body.provider || saved.policyNumber !== body.policyNumber || saved.requestedAmount !== body.requestedAmount || saved.attachmentIds?.length || saved.tpaReference !== undefined) throw invalidResponse();
        return saved;
      });
    },
    async updateInsuranceClaim(user: CurrentUser, raw: InsuranceClaim, input: unknown, confirmed: boolean): Promise<InsuranceClaim> {
      const permission = 'PATCH /insurance-claims/:id', claim = claimProjection(raw, user);
      if (!claim || !canFinance(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const body = claimDecisionBody(claim, input, confirmed);
      if (!body) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = claimProjection(await post(`/insurance-claims/${claim.id}`, body, token, 'PATCH', start), user, { id: claim.id, invoiceId: claim.invoiceId, status: body.status });
        if (!saved || saved.patientId !== claim.patientId || saved.invoiceNumber !== claim.invoiceNumber || saved.provider !== claim.provider || saved.policyNumber !== claim.policyNumber || saved.requestedAmount !== claim.requestedAmount || saved.createdAt !== claim.createdAt || saved.updatedAt < claim.updatedAt || saved.approvedAmount !== body.approvedAmount || saved.tpaReference !== (body.tpaReference ?? claim.tpaReference) || !claim.attachmentIds?.every(id => saved.attachmentIds?.includes(id))) throw invalidResponse();
        return saved;
      });
    },
    async insuranceDocuments(user: CurrentUser, raw: InsuranceClaim): Promise<InsuranceClaimDocument[]> {
      const permission = 'GET /insurance-claims/:id/attachments', claim = claimProjection(raw, user);
      if (!claim || !canFinance(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, permission, async token => {
        const data = (await request(`/insurance-claims/${claim.id}/attachments`, 'GET', undefined, undefined, token)).data;
        if (!Array.isArray(data) || data.length > 10 || data.length !== claim.attachmentIds?.length) throw invalidResponse();
        const files: InsuranceClaimDocument[] = [];
        for (const raw of data) {
          const file = claimDocumentProjection(raw, claim);
          if (!file || !claim.attachmentIds.includes(file.id) || files.some(f => f.id === file.id) || file.createdAt > claim.updatedAt) throw invalidResponse();
          files.push(file);
        }
        return files;
      });
    },
    async uploadInsuranceDocument(user: CurrentUser, raw: InsuranceClaim, file: File, confirmed: boolean): Promise<InsuranceClaimDocument> {
      const permission = 'POST /insurance-claims/:id/attachments', claim = claimProjection(raw, user);
      if (!claim || claim.status !== 'DRAFT' || !canFinance(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      if (confirmed !== true || !(file instanceof File) || !attachmentFileInfo(file.name, file.type, file.size)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      const form = new FormData(); form.append('file', file, file.name);
      return patientAccess(user, permission, async (token, start) => {
        const saved = claimDocumentProjection(await post(`/insurance-claims/${claim.id}/attachments`, form, token, 'POST', start), claim);
        if (!saved || saved.fileName !== file.name || saved.mimeType !== file.type || saved.sizeBytes !== file.size) throw invalidResponse();
        return saved;
      });
    },
    async downloadInsuranceDocument(user: CurrentUser, raw: InsuranceClaim, item: InsuranceClaimDocument): Promise<Blob> {
      const permission = 'GET /insurance-claims/:id/attachments', claim = claimProjection(raw, user), file = claim && claimDocumentProjection(item, claim);
      if (!claim || !file || !claim.attachmentIds?.includes(file.id) || file.createdAt > claim.updatedAt || !canFinance(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, permission, async token => {
        let response: Response;
        try {
          response = await transport.fetch(`${transport.origin}/insurance-claims/${claim.id}/attachments?attachmentId=${file.id}`, { method: 'GET', headers: { Accept: 'application/octet-stream', Authorization: `Bearer ${token}` }, credentials: 'include', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(45000) });
        } catch { throw new AuthClientError(503, 'NETWORK_ERROR'); }
        if (!response.ok) throw new AuthClientError(response.status, 'REQUEST_FAILED');
        if (response.headers.get('content-type') !== 'application/octet-stream' || response.headers.get('content-length') !== String(file.sizeBytes) || !response.body) throw invalidResponse();
        const reader = response.body.getReader(), bytes = new Uint8Array(file.sizeBytes);
        let offset = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (offset + value.length > bytes.length) { await reader.cancel(); throw invalidResponse(); }
            bytes.set(value, offset); offset += value.length;
          }
        } finally { reader.releaseLock(); }
        if (offset !== bytes.length) throw invalidResponse();
        return new Blob([bytes.buffer], { type: 'application/octet-stream' });
      });
    },
    async reconciliationPayments(user: CurrentUser, page: number, search = '', filter: ReconciliationFilter = {}): Promise<ApiPage<ReconciliationPayment>> {
      const permission = 'GET /payments/reconciliation';
      if (!canFinance(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const q = reconciliationQuery(page, search, filter);
      if (!q) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async token => {
        const result = recordPage(await request(`/payments/reconciliation?${q}`, 'GET', undefined, undefined, token), page, r => reconciliationProjection(r, user, filter));
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async reconcilePayment(user: CurrentUser, raw: ReconciliationPayment, confirmed: boolean): Promise<PaymentReconciliationReceipt> {
      const permission = 'POST /payments/:id/reconcile', payment = reconciliationProjection(raw, user);
      if (!canFinance(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      if (!payment || confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = reconciliationReceipt(await post(`/payments/${payment.id}/reconcile`, { confirmed: true, expectedAmount: payment.amount }, token, 'POST', start), payment);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async bedStays(
      user: CurrentUser,
      page: number,
      filter: { bedId?: string; wardId?: string; active?: boolean } = {},
    ): Promise<ApiPage<BedStay>> {
      if (!['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE'].includes(user.role))
        throw new AuthClientError(403, 'FORBIDDEN');
      if (
        !validPage(page) ||
        (filter.bedId !== undefined && !uuid(filter.bedId)) ||
        (filter.wardId !== undefined && !uuid(filter.wardId)) ||
        (filter.active !== undefined && typeof filter.active !== 'boolean')
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const q = new URLSearchParams({
        page: String(page),
        limit: '20',
        ...(filter.bedId ? { bedId: filter.bedId } : {}),
        ...(filter.wardId ? { wardId: filter.wardId } : {}),
        ...(filter.active !== undefined
          ? { active: String(filter.active) }
          : {}),
      });
      return patientAccess(user, 'GET /bed-allocations', async (token) => {
        const result = recordPage(
          await request(
            `/bed-allocations?${q}`,
            'GET',
            undefined,
            undefined,
            token,
          ),
          page,
          (r) => bedStayProjection(r, user, filter),
        );
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async admissionCandidate(
      user: CurrentUser,
      rawBed: FacilityDirectoryEntry,
      patientNumber: string,
    ): Promise<AdmissionCandidate> {
      if (user.role !== 'NURSE') throw new AuthClientError(403, 'FORBIDDEN');
      const bed = facilityProjection(rawBed, user, 'BED');
      if (
        !bed ||
        bed.activeBeds !== 1 ||
        bed.occupiedBeds !== 0 ||
        !facilitySearch(patientNumber) ||
        !patientNumber.trim()
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const q = new URLSearchParams({
        bedId: bed.id,
        patientNumber: patientNumber.trim(),
      });
      return patientAccess(
        user,
        'GET /bed-allocations/admission-candidate',
        async (token) => {
          const item = admissionCandidateProjection(
            (
              await request(
                `/bed-allocations/admission-candidate?${q}`,
                'GET',
                undefined,
                undefined,
                token,
              )
            ).data,
            user,
            bed,
            patientNumber.trim(),
          );
          if (!item) throw invalidResponse();
          return item;
        },
      );
    },
    async admitPatient(
      user: CurrentUser,
      rawBed: FacilityDirectoryEntry,
      raw: AdmissionCandidate,
    ): Promise<BedStay> {
      if (user.role !== 'NURSE') throw new AuthClientError(403, 'FORBIDDEN');
      const bed = facilityProjection(rawBed, user, 'BED'),
        candidate = bed && admissionCandidateProjection(raw, user, bed);
      if (!bed || !candidate)
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(
        user,
        'POST /bed-allocations',
        async (token, start) => {
          const item = bedStayProjection(
            await post(
              '/bed-allocations',
              {
                bedId: bed.id,
                patientId: candidate.patientId,
                appointmentId: candidate.appointmentId,
              },
              token,
              'POST',
              start,
            ),
            user,
            { bedId: bed.id, wardId: bed.wardId, active: true },
          );
          if (
            !item ||
            item.patientId !== candidate.patientId ||
            item.appointmentId !== candidate.appointmentId ||
            !item.canDischarge
          )
            throw invalidResponse();
          return item;
        },
      );
    },
    async dischargePatient(user: CurrentUser, raw: BedStay): Promise<BedStay> {
      const stay = bedStayProjection(raw, user, { active: true });
      if (user.role !== 'NURSE' || !stay || !stay.canDischarge)
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(
        user,
        'POST /bed-allocations/:id/discharge',
        async (token, start) => {
          const item = bedStayProjection(
            await post(
              `/bed-allocations/${stay.id}/discharge`,
              { confirm: true },
              token,
              'POST',
              start,
            ),
            user,
            { bedId: stay.bedId, wardId: stay.wardId, active: false },
          );
          if (
            !item ||
            item.id !== stay.id ||
            item.patientId !== stay.patientId ||
            item.appointmentId !== stay.appointmentId ||
            item.admittedAt !== stay.admittedAt ||
            item.chargePerDay !== stay.chargePerDay
          )
            throw invalidResponse();
          return item;
        },
      );
    },
    async medicines(
      user: CurrentUser,
      page: number,
      search: string,
      lowStock = false,
    ): Promise<ApiPage<PrescriptionMedicine>> {
      if (!['DOCTOR', 'PHARMACIST'].includes(user.role) || (lowStock && user.role !== 'PHARMACIST'))
        throw new AuthClientError(403, 'FORBIDDEN');
      if (!validPage(page) || typeof search !== 'string' || search.length > 120 || typeof lowStock !== 'boolean')
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const q = new URLSearchParams({
        page: String(page),
        limit: '20',
        search: search.trim(),
        ...(lowStock ? { lowStock: 'true' } : {}),
      });
      return patientAccess(user, 'GET /medicines', async (token) => {
        const result = recordPage(
          await request(`/medicines?${q}`, 'GET', undefined, undefined, token),
          page,
          (r) => {
            const medicine = medicineProjection(r, user);
            return medicine && (!lowStock || medicine.availableQuantity < medicine.reorderLevel) ? medicine : null;
          },
        );
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async createInventoryMedicine(user: CurrentUser, raw: unknown, confirmed: boolean) {
      const permission = 'POST /medicines';
      if (!canInventory(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const body = catalogueBody(raw);
      if (!body || confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = inventoryReceipt(await post('/medicines', body, token, 'POST', start));
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async updateInventoryMedicine(user: CurrentUser, medicine: PrescriptionMedicine, raw: unknown, confirmed: boolean) {
      const permission = 'PATCH /medicines/:id';
      const selected = medicineProjection(medicine, user);
      if (!canInventory(user, permission) || !selected) throw new AuthClientError(403, 'FORBIDDEN');
      const body = catalogueUpdate(raw);
      if (!body || confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = inventoryReceipt(await post(`/medicines/${selected.id}`, body, token, 'PATCH', start), selected.id);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async receiveInventoryBatch(user: CurrentUser, medicine: PrescriptionMedicine, raw: unknown, confirmed: boolean) {
      const permission = 'POST /medicine-batches';
      const selected = medicineProjection(medicine, user);
      if (!canInventory(user, permission) || !selected) throw new AuthClientError(403, 'FORBIDDEN');
      const body = receiptBody(raw, selected.id);
      if (!body || confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = inventoryReceipt(await post('/medicine-batches', body, token, 'POST', start));
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async labTests(user: CurrentUser, page: number, search: string, status: CatalogueStatus): Promise<ApiPage<LabCatalogueRow>> {
      const permission = 'GET /lab-tests';
      if (!canLab(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const q = labCatalogueQuery(user, page, search, status);
      if (!q) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token) => {
        const result = recordPage(await request(`/lab-tests?${q}`, 'GET', undefined, undefined, token), page, (raw) => {
          const row = labCatalogueProjection(raw, user);
          return row && (status === 'ALL' || row.active === (status === 'ACTIVE')) ? row : null;
        });
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async saveLabTest(user: CurrentUser, selected: LabCatalogueRow | null, raw: unknown, confirmed: boolean) {
      const permission = selected ? 'PATCH /lab-tests/:id' : 'POST /lab-tests';
      if (!canLab(user, permission) || (selected && !labCatalogueProjection(selected, user))) throw new AuthClientError(403, 'FORBIDDEN');
      const body = labCatalogueBody(raw, !!selected);
      if (!body || confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = inventoryReceipt(await post(selected ? `/lab-tests/${selected.id}` : '/lab-tests', body, token, selected ? 'PATCH' : 'POST', start), selected?.id);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async createLabOrder(user: CurrentUser, record: MedicalRecordSummary, selected: readonly LabCatalogueRow[], confirmed: boolean) {
      const permission = 'POST /lab-orders';
      if (!canCreateLabOrder(user, record)) throw new AuthClientError(403, 'FORBIDDEN');
      const body = labOrderCreationBody(user, record, selected);
      if (!body || confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = labOrderCreationReceipt(await post('/lab-orders', body, token, 'POST', start), user.hospitalId!);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async labOrders(user: CurrentUser, page: number, search: string, status: LabStatus | '', medicalRecordId?: string): Promise<ApiPage<LabOrderListItem>> {
      const permission = 'GET /lab-orders';
      if (!canLab(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const q = labOrderQuery(user, page, search, status, medicalRecordId);
      if (!q) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token) => {
        const result = recordPage(await request(`/lab-orders?${q}`, 'GET', undefined, undefined, token), page, (raw) => {
          const row = labOrderProjection(raw, user);
          return row && (!status || row.status === status) && (!medicalRecordId || row.medicalRecordId === medicalRecordId) ? row : null;
        });
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async labReport(user: CurrentUser, order: LabOrderListItem): Promise<LabReportDetail> {
      if (!canReadLabReport(user, order)) throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, 'GET /lab-orders/:id/report', async token => {
        const saved = labReportProjection((await request(`/lab-orders/${order.id}/report?format=detail`, 'GET', undefined, undefined, token)).data, user, order);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async labUploads(user: CurrentUser, order: LabOrderListItem, raw: LabReportDetail): Promise<LabOrderPdf[]> {
      const report = labReportProjection(raw, user, order);
      if (!report || !canEnterLabResults(user, report)) throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, 'GET /lab-orders/:id/report', async token => {
        const data = (await request(`/lab-orders/${order.id}/report?format=uploads`, 'GET', undefined, undefined, token)).data;
        if (!Array.isArray(data) || data.length > 30) throw invalidResponse();
        const files: LabOrderPdf[] = [];
        for (const item of data) {
          const file = labPdfProjection(item, order);
          if (!file || files.some(f => f.id === file.id) || report.results.some(r => r.attachmentId === file.id)) throw invalidResponse();
          files.push(file);
        }
        return files;
      });
    },
    async uploadLabPdf(user: CurrentUser, order: LabOrderListItem, raw: LabReportDetail, file: File, confirmed: boolean): Promise<LabOrderPdf> {
      const report = labReportProjection(raw, user, order), permission = 'POST /lab-orders/:id/attachments';
      if (!report || !canEnterLabResults(user, report) || !canLab(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      if (confirmed !== true || !(file instanceof File) || file.type !== 'application/pdf' || !attachmentFileInfo(file.name, file.type, file.size) || new TextDecoder().decode(await file.slice(0, 5).arrayBuffer()) !== '%PDF-') throw new AuthClientError(400, 'VALIDATION_ERROR');
      const form = new FormData(); form.append('file', file, file.name);
      return patientAccess(user, permission, async (token, start) => {
        const saved = labPdfProjection(await post(`/lab-orders/${order.id}/attachments`, form, token, 'POST', start), order);
        if (!saved || saved.fileName !== file.name || saved.sizeBytes !== file.size || report.results.some(r => r.attachmentId === saved.id)) throw invalidResponse();
        return saved;
      });
    },
    async submitLabResults(user: CurrentUser, order: LabOrderListItem, raw: LabReportDetail, input: unknown, uploads: readonly LabOrderPdf[], confirmed: boolean) {
      const report = labReportProjection(raw, user, order), permission = 'PATCH /lab-orders/:id/result';
      if (!report || !canEnterLabResults(user, report)) throw new AuthClientError(403, 'FORBIDDEN');
      if (!Array.isArray(uploads) || uploads.length > 30 || uploads.some(u => !labPdfProjection(u, order))) throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body = labResultBody(input, report, uploads);
      if (!body || confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = labResultReceipt(await post(`/lab-orders/${order.id}/result`, body, token, 'PATCH', start), report, body);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async reviewLabResults(user: CurrentUser, order: LabOrderListItem, raw: LabReportDetail, input: unknown, confirmed: boolean) {
      const report = labReportProjection(raw, user, order), permission = 'POST /lab-orders/:id/review';
      if (!report || !canReviewLabResults(user, report)) throw new AuthClientError(403, 'FORBIDDEN');
      const body = labReviewBody(input, report);
      if (!body || confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = labReviewReceipt(await post(`/lab-orders/${order.id}/review`, body, token, 'POST', start), report, body);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async downloadLabReport(user: CurrentUser, order: LabOrderListItem, raw: LabReportDetail): Promise<Blob> {
      const report = labReportProjection(raw, user, order);
      if (!report || report.status !== 'APPROVED') throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, 'GET /lab-orders/:id/report', token => labBinary(`/lab-orders/${order.id}/report`, token, 'application/pdf', 8 * 1024 * 1024));
    },
    async downloadLabAttachment(user: CurrentUser, order: LabOrderListItem, raw: LabReportDetail, attachmentId: string, staged?: LabOrderPdf): Promise<Blob> {
      const report = labReportProjection(raw, user, order), file = staged ? labPdfProjection(staged, order) : null;
      const bound = report?.results.some(r => r.attachmentId === attachmentId);
      if (!report || (!bound && !(file && file.id === attachmentId && canEnterLabResults(user, report))) || (staged && (!file || file.id !== attachmentId))) throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, 'GET /lab-orders/:id/report', token => labBinary(`/lab-orders/${order.id}/report?${new URLSearchParams({ attachmentId })}`, token, 'application/octet-stream', 20 * 1024 * 1024, file?.sizeBytes));
    },
    async processLabSample(user: CurrentUser, order: LabOrderListItem, action: LabSampleAction, confirmed: boolean) {
      if (labSampleAction(user, order) !== action || (action !== 'collect' && action !== 'process')) throw new AuthClientError(403, 'FORBIDDEN');
      if (confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      const permission = action === 'collect' ? 'POST /lab-orders/:id/collect' : 'PATCH /lab-orders/:id/status';
      return patientAccess(user, permission, async (token, start) => {
        const saved = labSampleReceipt(await post(`/lab-orders/${order.id}/${action === 'collect' ? 'collect' : 'status'}`, action === 'collect' ? { confirmed: true } : { status: 'PROCESSING' }, token, action === 'collect' ? 'POST' : 'PATCH', start), order, action);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async inventoryBatches(user: CurrentUser, page: number, search: string, status: BatchStatus | '', medicineId?: string): Promise<ApiPage<InventoryBatch>> {
      const permission = 'GET /medicine-batches';
      if (!canInventory(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const q = batchQuery(page, search, status, medicineId);
      if (!q) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token) => {
        const result = recordPage(await request(`/medicine-batches?${q}`, 'GET', undefined, undefined, token), page, (raw) => {
          const batch = batchProjection(raw, user);
          return batch && (!medicineId || batch.medicineId === medicineId) && batchMatchesStatus(batch, status) ? batch : null;
        });
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async stockMovements(user: CurrentUser, page: number, batchId?: string, medicineId?: string): Promise<ApiPage<StockMovementRow>> {
      const permission = 'GET /stock-movements';
      if (!canInventory(user, permission)) throw new AuthClientError(403, 'FORBIDDEN');
      const q = movementQuery(page, batchId, medicineId);
      if (!q) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token) => {
        const result = recordPage(await request(`/stock-movements?${q}`, 'GET', undefined, undefined, token), page, (raw) => {
          const movement = movementProjection(raw, user);
          return movement && (!batchId || movement.batchId === batchId) && (!medicineId || movement.medicineId === medicineId) ? movement : null;
        });
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async adjustInventoryBatch(user: CurrentUser, batch: InventoryBatch, raw: unknown, confirmed: boolean) {
      const permission = 'POST /medicine-batches/:id/adjust';
      const selected = batchProjection(batch, user);
      if (!canInventory(user, permission) || !selected) throw new AuthClientError(403, 'FORBIDDEN');
      const body = adjustmentBody(raw, selected);
      if (!body || confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = adjustmentReceipt(await post(`/medicine-batches/${selected.id}/adjust`, body, token, 'POST', start), selected.id);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async quarantineInventoryBatch(user: CurrentUser, batch: InventoryBatch, raw: unknown, confirmed: boolean) {
      const permission = 'POST /medicine-batches/:id/quarantine';
      const selected = batchProjection(batch, user);
      if (!canInventory(user, permission) || !selected) throw new AuthClientError(403, 'FORBIDDEN');
      const body = quarantineBody(raw, selected);
      if (!body || confirmed !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(user, permission, async (token, start) => {
        const saved = quarantineReceipt(await post(`/medicine-batches/${selected.id}/quarantine`, body, token, 'POST', start), selected.id);
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async prescriptions(
      user: CurrentUser,
      page: number,
      patientId?: string,
      recordId?: string,
      pharmacyView?: PharmacyView,
    ): Promise<ApiPage<Prescription>> {
      if (
        !['DOCTOR', 'PATIENT', 'PHARMACIST'].includes(user.role) ||
        (pharmacyView !== undefined && user.role !== 'PHARMACIST') ||
        (user.role === 'PATIENT' &&
          (!user.patientId || (patientId && patientId !== user.patientId)))
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      if (
        !validPage(page) ||
        (patientId !== undefined && !uuid(patientId)) ||
        (recordId !== undefined && !uuid(recordId)) ||
        (pharmacyView !== undefined && pharmacyView !== 'queue' && pharmacyView !== 'history')
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const q = new URLSearchParams({
        page: String(page),
        limit: '20',
        ...(patientId ? { patientId } : {}),
        ...(recordId ? { medicalRecordId: recordId } : {}),
        ...(pharmacyView ? { pharmacyView } : {}),
      });
      return patientAccess(user, 'GET /prescriptions', async (token) => {
        const result = recordPage(
          await request(
            `/prescriptions?${q}`,
            'GET',
            undefined,
            undefined,
            token,
          ),
          page,
          (r) => prescriptionProjection(r, user, patientId, recordId, pharmacyView),
        );
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async processPrescription(
      user: CurrentUser,
      raw: Prescription,
      action: FulfillmentAction,
      confirm: boolean,
    ): Promise<FulfillmentReceipt> {
      if (
        (action !== 'verify' && action !== 'dispense') ||
        fulfillmentAction(user, raw) !== action
      ) throw new AuthClientError(403, 'FORBIDDEN');
      if (confirm !== true) throw new AuthClientError(400, 'VALIDATION_ERROR');
      const id = raw.id;
      return patientAccess(user, `POST /prescriptions/:id/${action}`, async (token, start) => {
        const saved = fulfillmentReceipt(
          await post(`/prescriptions/${id}/${action}`, { confirm: true }, token, 'POST', start),
          id,
          action,
        );
        if (!saved) throw invalidResponse();
        return saved;
      });
    },
    async downloadPrescriptionPdf(
      user: CurrentUser,
      raw: Prescription,
    ): Promise<Blob> {
      const rx = prescriptionProjection(raw, user);
      if (
        !rx ||
        !rx.pdfAvailable ||
        !['DOCTOR', 'PATIENT'].includes(user.role) ||
        !user.permissions.includes('GET /prescriptions/:id/pdf')
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(
        user,
        'GET /prescriptions/:id/pdf',
        async (token) => {
          let response: Response;
          try {
            response = await transport.fetch(
              `${transport.origin}/prescriptions/${rx.id}/pdf`,
              {
                method: 'GET',
                headers: {
                  Accept: 'application/pdf',
                  Authorization: `Bearer ${token}`,
                },
                credentials: 'include',
                cache: 'no-store',
                redirect: 'error',
                referrerPolicy: 'no-referrer',
                signal: AbortSignal.timeout(45000),
              },
            );
          } catch {
            throw new AuthClientError(503, 'NETWORK_ERROR');
          }
          if (!response.ok)
            throw new AuthClientError(
              response.status,
              response.status === 409 || response.status === 503
                ? 'PDF_UNAVAILABLE'
                : 'REQUEST_FAILED',
            );
          const length = response.headers.get('content-length'),
            size = Number(length),
            max = 8 * 1024 * 1024;
          if (
            response.headers.get('content-type') !== 'application/pdf' ||
            !length ||
            !/^\d+$/.test(length) ||
            !Number.isSafeInteger(size) ||
            size < 100 ||
            size > max ||
            !response.body
          )
            throw invalidResponse();
          const reader = response.body.getReader(),
            bytes = new Uint8Array(size);
          let offset = 0;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (offset + value.length > size) {
                await reader.cancel();
                throw invalidResponse();
              }
              bytes.set(value, offset);
              offset += value.length;
            }
          } finally {
            reader.releaseLock();
          }
          if (
            offset !== size ||
            new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-'
          )
            throw invalidResponse();
          return new Blob([bytes.buffer], { type: 'application/pdf' });
        },
      );
    },
    async saveDoctorSignature(
      user: CurrentUser,
      file: File,
    ): Promise<Attachment> {
      if (user.role !== 'DOCTOR' || !uuid(user.doctorId))
        throw new AuthClientError(403, 'FORBIDDEN');
      if (
        !(file instanceof File) ||
        file.type !== 'image/png' ||
        file.size > 1048576 ||
        !attachmentFileInfo(file.name, file.type, file.size)
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body = new FormData();
      body.append('file', file, file.name);
      return patientAccess(
        user,
        'POST /doctors/:id/signature',
        async (token, start) => {
          const saved = signatureProjection(
            await post(
              `/doctors/${user.doctorId}/signature`,
              body,
              token,
              'POST',
              start,
            ),
            file.size,
          );
          if (!saved) throw invalidResponse();
          return saved;
        },
      );
    },
    async issuePrescription(
      user: CurrentUser,
      record: MedicalRecordSummary,
      items: PrescriptionInput['items'],
    ): Promise<Prescription> {
      const scoped = recordProjection(record, user, record.patientId);
      if (
        !scoped ||
        !scoped.canAddNotes ||
        user.role !== 'DOCTOR' ||
        scoped.doctorId !== user.doctorId
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      const body = prescriptionBody({ medicalRecordId: scoped.id, items });
      if (!body) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(
        user,
        'POST /prescriptions',
        async (token, start) => {
          const saved = prescriptionProjection(
            await post('/prescriptions', body, token, 'POST', start),
            user,
            scoped.patientId,
            scoped.id,
          );
          if (
            !saved ||
            !saved.pdfAvailable ||
            saved.fulfillmentStatus !== 'PENDING' ||
            JSON.stringify(prescriptionBody(saved)) !== JSON.stringify(body)
          )
            throw invalidResponse();
          return saved;
        },
      );
    },
    async medicalRecords(
      user: CurrentUser,
      patientId: string,
      page: number,
    ): Promise<ApiPage<MedicalRecordSummary>> {
      if (!uuid(patientId) || !validPage(page))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (
        !['DOCTOR', 'NURSE', 'PATIENT'].includes(user.role) ||
        (user.role === 'PATIENT' && user.patientId !== patientId)
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(
        user,
        'GET /medical-records/:patientId',
        async (token) => {
          const payload = await request(
            `/medical-records/${patientId}?page=${page}&limit=20`,
            'GET',
            undefined,
            undefined,
            token,
          );
          const result = recordPage(payload, page, (r) =>
            recordProjection(r, user, patientId),
          );
          if (!result) throw invalidResponse();
          return result;
        },
      );
    },
    async medicalRecord(
      user: CurrentUser,
      patientId: string,
      id: string,
      notesPage = 1,
      vitalsPage = 1,
      historyPage?: number,
      attachmentsPage?: number,
      medicationPage?: number,
    ): Promise<MedicalRecordDetail> {
      if (
        !uuid(patientId) ||
        !uuid(id) ||
        !validPage(notesPage) ||
        !validPage(vitalsPage) ||
        (historyPage !== undefined && !validPage(historyPage)) ||
        (attachmentsPage !== undefined && !validPage(attachmentsPage)) ||
        (medicationPage !== undefined && !validPage(medicationPage))
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (
        !['DOCTOR', 'NURSE', 'PATIENT'].includes(user.role) ||
        (user.role === 'PATIENT' && user.patientId !== patientId)
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(
        user,
        'GET /medical-records/:patientId',
        async (token) => {
          const payload = await request(
            `/medical-records/${patientId}?recordId=${id}&notesPage=${notesPage}&vitalsPage=${vitalsPage}${historyPage === undefined ? '' : `&historyPage=${historyPage}`}${attachmentsPage === undefined ? '' : `&attachmentsPage=${attachmentsPage}`}${medicationPage === undefined ? '' : `&medicationPage=${medicationPage}`}`,
            'GET',
            undefined,
            undefined,
            token,
          );
          const result = detailProjection(
            payload.data,
            user,
            patientId,
            id,
            notesPage,
            vitalsPage,
            historyPage,
            attachmentsPage,
            medicationPage,
          );
          if (!result) throw invalidResponse();
          return result;
        },
      );
    },
    async addClinicalNote(
      user: CurrentUser,
      record: MedicalRecordSummary,
      input: ClinicalNoteInput,
    ): Promise<RecordClinicalNote> {
      const scoped = recordProjection(record, user, record.patientId),
        body = clinicalNoteBody(input);
      if (!scoped || !scoped.canAddNotes || user.role !== 'DOCTOR')
        throw new AuthClientError(403, 'FORBIDDEN');
      if (!body) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(
        user,
        'POST /medical-records/:id/notes',
        async (token, start) => {
          const saved = noteProjection(
            await post(
              `/medical-records/${record.id}/notes`,
              body,
              token,
              'POST',
              start,
            ),
            scoped,
          );
          if (
            !saved ||
            saved.authorId !== user.id ||
            JSON.stringify(clinicalNoteBody(saved)) !== JSON.stringify(body)
          )
            throw invalidResponse();
          return saved;
        },
      );
    },
    async addVitals(
      user: CurrentUser,
      record: MedicalRecordSummary,
      input: VitalsInput,
    ): Promise<RecordVitals> {
      const scoped = recordProjection(record, user, record.patientId),
        body = vitalsBody(input);
      if (!scoped || !scoped.canAddVitals)
        throw new AuthClientError(403, 'FORBIDDEN');
      if (!body) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(
        user,
        'POST /medical-records/:id/vitals',
        async (token, start) => {
          const saved = vitalsProjection(
            await post(
              `/medical-records/${record.id}/vitals`,
              body,
              token,
              'POST',
              start,
            ),
            scoped,
          );
          if (
            !saved ||
            JSON.stringify(vitalsBody(saved)) !== JSON.stringify(body)
          )
            throw invalidResponse();
          return saved;
        },
      );
    },
    async addMedicationNote(
      user: CurrentUser,
      record: MedicalRecordSummary,
      input: MedicationAdministrationInput,
    ): Promise<RecordMedicationAdministration> {
      const scoped = recordProjection(record, user, record.patientId),
        body = medicationBody(input);
      if (!scoped || !mayAddMedicationNote(user, scoped))
        throw new AuthClientError(403, 'FORBIDDEN');
      if (
        !body ||
        Date.parse(body.administeredAt) < Date.parse(scoped.createdAt)
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(
        user,
        'POST /medical-records/:id/medication-notes',
        async (token, start) => {
          const saved = medicationProjection(
            await post(
              `/medical-records/${scoped.id}/medication-notes`,
              body,
              token,
              'POST',
              start,
            ),
            scoped,
          );
          if (
            !saved ||
            saved.administeredById !== user.id ||
            JSON.stringify(medicationBody(saved)) !== JSON.stringify(body)
          )
            throw invalidResponse();
          return saved;
        },
      );
    },
    async addMedicalHistory(
      user: CurrentUser,
      record: MedicalRecordSummary,
      input: MedicalHistoryInput,
    ): Promise<MedicalHistoryEntry> {
      const scoped = recordProjection(record, user, record.patientId),
        body = historyInput(input, true);
      if (!scoped || !scoped.canAddHistory || user.role !== 'DOCTOR')
        throw new AuthClientError(403, 'FORBIDDEN');
      if (!body) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(
        user,
        'POST /medical-records/:id/history',
        async (token, start) => {
          const saved = historyProjection(
            await post(
              `/medical-records/${record.id}/history`,
              body,
              token,
              'POST',
              start,
            ),
            scoped,
            user,
          );
          if (
            !saved ||
            saved.medicalRecordId !== record.id ||
            JSON.stringify(historyInput(saved, true)) !== JSON.stringify(body)
          )
            throw invalidResponse();
          return saved;
        },
      );
    },
    async uploadMedicalAttachment(
      user: CurrentUser,
      record: MedicalRecordSummary,
      file: File,
    ): Promise<RecordAttachment> {
      const scoped = recordProjection(record, user, record.patientId);
      if (!scoped || !mayUploadAttachment(user, scoped))
        throw new AuthClientError(403, 'FORBIDDEN');
      if (
        !(file instanceof File) ||
        !attachmentFileInfo(file.name, file.type, file.size)
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body = new FormData();
      body.append('file', file, file.name);
      return patientAccess(
        user,
        'POST /medical-records/:id/attachments',
        async (token, start) => {
          const saved = attachmentProjection(
            await post(
              `/medical-records/${scoped.id}/attachments`,
              body,
              token,
              'POST',
              start,
            ),
            scoped,
          );
          if (
            !saved ||
            saved.fileName !== file.name ||
            saved.mimeType !== file.type ||
            saved.sizeBytes !== file.size
          )
            throw invalidResponse();
          return saved;
        },
      );
    },
    async downloadMedicalAttachment(
      user: CurrentUser,
      record: MedicalRecordSummary,
      raw: RecordAttachment,
    ): Promise<Blob> {
      const scoped = recordProjection(record, user, record.patientId),
        file = scoped ? attachmentProjection(raw, scoped) : null;
      if (
        !scoped ||
        !file ||
        !user.permissions.includes('GET /attachments/:id')
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, 'GET /attachments/:id', async (token) => {
        let response: Response;
        try {
          response = await transport.fetch(
            `${transport.origin}/attachments/${file.id}`,
            {
              method: 'GET',
              headers: {
                Accept: 'application/octet-stream',
                Authorization: `Bearer ${token}`,
              },
              credentials: 'include',
              cache: 'no-store',
              redirect: 'error',
              referrerPolicy: 'no-referrer',
              signal: AbortSignal.timeout(20000),
            },
          );
        } catch {
          throw new AuthClientError(503, 'NETWORK_ERROR');
        }
        if (!response.ok)
          throw new AuthClientError(response.status, 'REQUEST_FAILED');
        if (
          response.headers.get('content-type') !== 'application/octet-stream' ||
          response.headers.get('content-length') !== String(file.sizeBytes) ||
          !response.body
        )
          throw invalidResponse();
        const reader = response.body.getReader(),
          chunks: BlobPart[] = [];
        let size = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > file.sizeBytes) {
              await reader.cancel();
              throw invalidResponse();
            }
            chunks.push(new Uint8Array(value).buffer);
          }
        } finally {
          reader.releaseLock();
        }
        if (size !== file.sizeBytes) throw invalidResponse();
        return new Blob(chunks, { type: 'application/octet-stream' });
      });
    },
    async releaseMedicalRecord(
      user: CurrentUser,
      record: MedicalRecordSummary,
    ): Promise<MedicalRecordSummary> {
      const scoped = recordProjection(record, user, record.patientId);
      if (!scoped || !scoped.canRelease || user.role !== 'DOCTOR')
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(
        user,
        'POST /medical-records/:id/release',
        async (token, start) => {
          const saved = recordProjection(
            await post(
              `/medical-records/${record.id}/release`,
              { confirm: true },
              token,
              'POST',
              start,
            ),
            user,
            record.patientId,
          );
          if (
            !saved ||
            saved.id !== record.id ||
            saved.doctorId !== record.doctorId ||
            saved.appointmentId !== record.appointmentId ||
            saved.createdAt !== record.createdAt ||
            !saved.releasedAt ||
            saved.canRelease
          )
            throw invalidResponse();
          return saved;
        },
      );
    },
    async patients(
      user: CurrentUser,
      page: number,
      search: string,
      filters: PatientDirectoryQuery = {},
    ): Promise<PatientPage> {
      if (
        !Number.isInteger(page) ||
        page < 1 ||
        page > 100000 ||
        typeof search !== 'string' ||
        search.length > 120 ||
        (user.role === 'HOSPITAL_ADMIN' && filters.sex)
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const query = new URLSearchParams({
        page: String(page),
        limit: '20',
        search,
      });
      if (filters.sex) query.set('sex', filters.sex);
      if (filters.registered) query.set('registered', filters.registered);
      return patientAccess(user, 'GET /patients', async (token) => {
        const payload = await request(
          `/patients?${query}`,
          'GET',
          undefined,
          undefined,
          token,
        );
        const meta = payload.meta;
        if (
          !Array.isArray(payload.data) ||
          !object(meta) ||
          meta.page !== page ||
          meta.limit !== 20 ||
          typeof meta.total !== 'number' ||
          !Number.isSafeInteger(meta.total) ||
          meta.total < 0 ||
          meta.totalPages !== Math.ceil(meta.total / 20) ||
          payload.data.length !==
            Math.min(20, Math.max(0, meta.total - (page - 1) * 20))
        )
          throw invalidResponse();
        const items = payload.data.map((item) =>
          patientDirectoryFrom(item, user.role),
        );
        if (new Set(items.map((item) => item.id)).size !== items.length)
          throw invalidResponse();
        return {
          items,
          page,
          total: meta.total,
          totalPages: meta.totalPages as number,
        };
      });
    },
    async patient(
      user: CurrentUser,
      id: string,
    ): Promise<PatientProfile | PatientDirectoryEntry> {
      if (!uuid(id)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (user.role === 'PATIENT' && user.patientId !== id)
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, 'GET /patients/:id', async (token) =>
        patientDetailFrom(
          (await request(`/patients/${id}`, 'GET', undefined, undefined, token))
            .data,
          user.role,
          id,
        ),
      );
    },
    async createPatient(
      user: CurrentUser,
      input: PatientInput,
    ): Promise<PatientProfile> {
      if (user.role !== 'RECEPTIONIST')
        throw new AuthClientError(403, 'FORBIDDEN');
      const body: PatientInput = {
        name: input.name,
        dateOfBirth: input.dateOfBirth,
        sex: input.sex,
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.address
          ? {
              address: {
                line1: input.address.line1,
                ...(input.address.line2 !== undefined
                  ? { line2: input.address.line2 }
                  : {}),
                city: input.address.city,
                state: input.address.state,
                postalCode: input.address.postalCode,
                country: input.address.country,
              },
            }
          : {}),
        ...(input.emergencyContact
          ? {
              emergencyContact: {
                name: input.emergencyContact.name,
                phone: input.emergencyContact.phone,
                relationship: input.emergencyContact.relationship,
              },
            }
          : {}),
      };
      return patientAccess(user, 'POST /patients', async (token, start) => {
        const result = patientDetailFrom(
          await post('/patients', body, token, 'POST', start),
          user.role,
        );
        if (!result.dateOfBirth || !result.sex) throw invalidResponse();
        return result as PatientProfile;
      });
    },
    async updatePatient(
      user: CurrentUser,
      id: string,
      input: PatientUpdate,
    ): Promise<PatientProfile> {
      if (!uuid(id)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (
        user.role !== 'RECEPTIONIST' &&
        (user.role !== 'PATIENT' || user.patientId !== id)
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      const body: PatientUpdate = {
        ...(user.role === 'RECEPTIONIST'
          ? {
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.dateOfBirth !== undefined
                ? { dateOfBirth: input.dateOfBirth }
                : {}),
              ...(input.sex !== undefined ? { sex: input.sex } : {}),
            }
          : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.address !== undefined
          ? {
              address:
                input.address === null
                  ? null
                  : {
                      line1: input.address.line1,
                      ...(input.address.line2 !== undefined
                        ? { line2: input.address.line2 }
                        : {}),
                      city: input.address.city,
                      state: input.address.state,
                      postalCode: input.address.postalCode,
                      country: input.address.country,
                    },
            }
          : {}),
        ...(input.emergencyContact !== undefined
          ? {
              emergencyContact:
                input.emergencyContact === null
                  ? null
                  : {
                      name: input.emergencyContact.name,
                      phone: input.emergencyContact.phone,
                      relationship: input.emergencyContact.relationship,
                    },
            }
          : {}),
      };
      if (!Object.keys(body).length)
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(
        user,
        'PATCH /patients/:id',
        async (token, start) => {
          const result = patientDetailFrom(
            await post(`/patients/${id}`, body, token, 'PATCH', start),
            user.role,
            id,
          );
          return result as PatientProfile;
        },
      );
    },
    async archivePatient(user: CurrentUser, id: string): Promise<void> {
      if (!uuid(id)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (user.role !== 'RECEPTIONIST')
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(
        user,
        'DELETE /patients/:id',
        async (token, start) => {
          const result = await post(
            `/patients/${id}`,
            {},
            token,
            'DELETE',
            start,
          );
          if (!object(result) || result.accepted !== true)
            throw invalidResponse();
        },
      );
    },
    async appointments(
      user: CurrentUser,
      page: number,
      filters: {
        search?: string;
        from?: string;
        to?: string;
        status?: AppointmentStatus;
        doctorId?: string;
        departmentId?: string;
        includeFilters?: true;
      } = {},
    ): Promise<{
      items: AppointmentSummary[];
      page: number;
      total: number;
      totalPages: number;
      filters?: AppointmentFilterOptions;
    }> {
      if (
        !Number.isInteger(page) ||
        page < 1 ||
        page > 100000 ||
        (filters.search !== undefined &&
          (typeof filters.search !== 'string' ||
            filters.search.length > 120)) ||
        (filters.from !== undefined && !slotDate(filters.from)) ||
        (filters.to !== undefined && !slotDate(filters.to)) ||
        (filters.from && filters.to && filters.from > filters.to) ||
        (filters.status !== undefined &&
          !appointmentStatuses.includes(filters.status)) ||
        (filters.doctorId !== undefined && !uuid(filters.doctorId)) ||
        (filters.departmentId !== undefined && !uuid(filters.departmentId)) ||
        (filters.includeFilters !== undefined &&
          filters.includeFilters !== true)
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (
        !['PATIENT', 'DOCTOR', 'RECEPTIONIST', 'HOSPITAL_ADMIN'].includes(
          user.role,
        )
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      const query = new URLSearchParams({ page: String(page), limit: '20' });
      if (filters.search) query.set('search', filters.search);
      if (filters.from) query.set('from', filters.from);
      if (filters.to) query.set('to', filters.to);
      if (filters.status) query.set('status', filters.status);
      if (filters.doctorId) query.set('doctorId', filters.doctorId);
      if (filters.departmentId) query.set('departmentId', filters.departmentId);
      if (filters.includeFilters) query.set('includeFilters', 'true');
      return patientAccess(user, 'GET /appointments', async (token) => {
        const payload = await request(
            `/appointments?${query}`,
            'GET',
            undefined,
            undefined,
            token,
          ),
          meta = payload.meta;
        if (
          !Array.isArray(payload.data) ||
          !object(meta) ||
          meta.page !== page ||
          meta.limit !== 20 ||
          typeof meta.total !== 'number' ||
          !Number.isSafeInteger(meta.total) ||
          meta.total < 0 ||
          meta.totalPages !== Math.ceil(meta.total / 20) ||
          payload.data.length !==
            Math.min(20, Math.max(0, meta.total - (page - 1) * 20))
        )
          throw invalidResponse();
        const items = payload.data.map((row) => {
          const item = appointmentProjection(row, user);
          if (
            !item ||
            (filters.status && item.status !== filters.status) ||
            (filters.doctorId && item.doctorId !== filters.doctorId) ||
            (filters.departmentId && item.departmentId !== filters.departmentId)
          )
            throw invalidResponse();
          const date = slotDateAt(item.timeZone, new Date(item.startsAt));
          if (
            (filters.from && date < filters.from) ||
            (filters.to && date > filters.to)
          )
            throw invalidResponse();
          return item;
        });
        if (new Set(items.map((a) => a.id)).size !== items.length)
          throw invalidResponse();
        const options = filters.includeFilters
          ? appointmentFiltersProjection(meta.filters, user)
          : null;
        if (
          filters.includeFilters &&
          (!options || items.some((a) => a.timeZone !== options.timeZone))
        )
          throw invalidResponse();
        return {
          items,
          page,
          total: meta.total,
          totalPages: meta.totalPages as number,
          ...(options ? { filters: options } : {}),
        };
      });
    },
    async appointment(
      user: CurrentUser,
      id: string,
    ): Promise<AppointmentDetail> {
      if (!uuid(id)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (
        !['PATIENT', 'DOCTOR', 'RECEPTIONIST', 'HOSPITAL_ADMIN'].includes(
          user.role,
        )
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, 'GET /appointments/:id', async (token) => {
        const item = appointmentDetailProjection(
          (
            await request(
              `/appointments/${id}`,
              'GET',
              undefined,
              undefined,
              token,
            )
          ).data,
          user,
        );
        if (!item || item.id !== id) throw invalidResponse();
        return item;
      });
    },
    async bookAppointment(
      user: CurrentUser,
      slot: AppointmentSlot,
      patientId?: string,
    ): Promise<AppointmentSummary> {
      if (user.role !== 'PATIENT' && user.role !== 'RECEPTIONIST')
        throw new AuthClientError(403, 'FORBIDDEN');
      if (
        !uuid(slot.id) ||
        !uuid(slot.doctorId) ||
        !uuid(slot.departmentId) ||
        (user.role === 'RECEPTIONIST' && !uuid(patientId)) ||
        (user.role === 'PATIENT' && patientId !== undefined)
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body: BookingInput = {
        doctorId: slot.doctorId,
        departmentId: slot.departmentId,
        slotId: slot.id,
        ...(user.role === 'RECEPTIONIST' ? { patientId } : {}),
      };
      return patientAccess(user, 'POST /appointments', async (token, start) => {
        const item = appointmentProjection(
          await post('/appointments', body, token, 'POST', start),
          user,
        );
        if (
          !item ||
          item.version !== 0 ||
          item.status !== 'PENDING' ||
          item.emergency ||
          item.patientId !==
            (user.role === 'PATIENT' ? user.patientId : patientId) ||
          item.doctorId !== slot.doctorId ||
          item.departmentId !== slot.departmentId ||
          item.startsAt !== slot.startsAt ||
          item.endsAt !== slot.endsAt
        )
          throw invalidResponse();
        return item;
      });
    },
    async bookEmergency(
      user: CurrentUser,
      input: EmergencyBookingInput,
    ): Promise<AppointmentSummary> {
      if (user.role !== 'RECEPTIONIST')
        throw new AuthClientError(403, 'FORBIDDEN');
      const reason = emergencyReason(input.reason);
      if (
        !uuid(input.patientId) ||
        !uuid(input.doctorId) ||
        !uuid(input.departmentId) ||
        !reason
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body = {
        patientId: input.patientId,
        doctorId: input.doctorId,
        departmentId: input.departmentId,
        reason,
      };
      return patientAccess(
        user,
        'POST /appointments/emergency',
        async (token, start) => {
          const item = appointmentProjection(
            await post('/appointments/emergency', body, token, 'POST', start),
            user,
          );
          if (
            !item ||
            item.version !== 0 ||
            item.status !== 'PENDING' ||
            !item.emergency ||
            item.patientId !== body.patientId ||
            item.doctorId !== body.doctorId ||
            item.departmentId !== body.departmentId ||
            Date.parse(item.endsAt) - Date.parse(item.startsAt) !== 30 * 60000
          )
            throw invalidResponse();
          return item;
        },
      );
    },
    async changeAppointment(
      user: CurrentUser,
      appointment: AppointmentSummary,
      action: AppointmentAction,
    ): Promise<AppointmentSummary | null> {
      const original = appointmentProjection(appointment, user);
      if (!original || original.version >= 2147483647)
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const kind = action.kind;
      if (!(
        (user.role === 'RECEPTIONIST' &&
          ['reschedule', 'confirm', 'no-show', 'cancel', 'archive'].includes(
            kind,
          )) ||
        (user.role === 'PATIENT' &&
          (kind === 'reschedule' || kind === 'cancel')) ||
        (user.role === 'DOCTOR' && (kind === 'start' || kind === 'complete'))
      ))
        throw new AuthClientError(403, 'FORBIDDEN');
      const path = `/appointments/${original.id}`;
      let permission: string,
        method: 'PATCH' | 'POST' | 'DELETE',
        url: string,
        body: Record<string, unknown> = { version: original.version };
      let expectedStatus = original.status,
        startsAt = original.startsAt,
        endsAt = original.endsAt;
      if (action.kind === 'reschedule') {
        const slot = action.slot;
        if (
          !uuid(slot.id) ||
          slot.doctorId !== original.doctorId ||
          slot.departmentId !== original.departmentId ||
          slot.startsAt === original.startsAt ||
          original.emergency
        )
          throw new AuthClientError(400, 'VALIDATION_ERROR');
        body = { ...body, slotId: slot.id };
        startsAt = slot.startsAt;
        endsAt = slot.endsAt;
        permission = 'PATCH /appointments/:id/reschedule';
        method = 'PATCH';
        url = path + '/reschedule';
      } else if (
        kind === 'confirm' ||
        kind === 'no-show' ||
        kind === 'start' ||
        kind === 'complete'
      ) {
        expectedStatus =
          kind === 'confirm'
            ? 'CONFIRMED'
            : kind === 'no-show'
              ? 'NO_SHOW'
              : kind === 'start'
                ? 'IN_PROGRESS'
                : 'COMPLETED';
        body = { ...body, status: expectedStatus };
        permission = 'PATCH /appointments/:id/status';
        method = 'PATCH';
        url = path + '/status';
      } else if (kind === 'cancel') {
        expectedStatus = 'CANCELLED';
        permission = 'POST /appointments/:id/cancel';
        method = 'POST';
        url = path + '/cancel';
      } else {
        permission = 'DELETE /appointments/:id';
        method = 'DELETE';
        url = path;
      }
      return patientAccess(user, permission, async (token, start) => {
        const response = await post(url, body, token, method, start);
        if (kind === 'archive') {
          if (!object(response) || response.accepted !== true)
            throw invalidResponse();
          return null;
        }
        const item = appointmentProjection(response, user);
        if (
          !item ||
          item.id !== original.id ||
          item.patientId !== original.patientId ||
          item.doctorId !== original.doctorId ||
          item.departmentId !== original.departmentId ||
          item.emergency !== original.emergency ||
          item.version !== original.version + 1 ||
          item.status !== expectedStatus ||
          item.startsAt !== startsAt ||
          item.endsAt !== endsAt
        )
          throw invalidResponse();
        return item;
      });
    },
    async doctorSlots(
      user: CurrentUser,
      id: string,
      from: string,
      to: string,
      departmentId: string | null = null,
    ): Promise<BookableSlots> {
      if (
        !uuid(id) ||
        !uuid(user.hospitalId) ||
        !slotRange(from, to) ||
        (departmentId !== null && !uuid(departmentId))
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (
        ![
          'HOSPITAL_ADMIN',
          'DOCTOR',
          'NURSE',
          'RECEPTIONIST',
          'PATIENT',
        ].includes(user.role)
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, 'GET /doctors/:id/slots', async (token) => {
        const result = slotProjection(
          (
            await request(
              `/doctors/${id}/slots?from=${from}&to=${to}${departmentId ? `&departmentId=${departmentId}` : ''}`,
              'GET',
              undefined,
              undefined,
              token,
            )
          ).data,
          user.hospitalId!,
          id,
          from,
          to,
          departmentId,
          user.role === 'HOSPITAL_ADMIN' ||
            (user.role === 'DOCTOR' && user.doctorId === id),
        );
        if (!result) throw invalidResponse();
        return result;
      });
    },
    async bookableDepartments(
      user: CurrentUser,
      page: number,
    ): Promise<{
      items: Pick<Department, 'id' | 'name'>[];
      page: number;
      total: number;
      totalPages: number;
    }> {
      if (!Number.isInteger(page) || page < 1 || page > 100000)
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (!['PATIENT', 'RECEPTIONIST'].includes(user.role))
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, 'GET /departments/bookable', async (token) => {
        const payload = await request(
          `/departments/bookable?page=${page}&limit=20`,
          'GET',
          undefined,
          undefined,
          token,
        );
        const meta = payload.meta;
        if (
          !Array.isArray(payload.data) ||
          !object(meta) ||
          meta.page !== page ||
          meta.limit !== 20 ||
          typeof meta.total !== 'number' ||
          !Number.isSafeInteger(meta.total) ||
          meta.total < 0 ||
          meta.totalPages !== Math.ceil(meta.total / 20) ||
          payload.data.length !==
            Math.min(20, Math.max(0, meta.total - (page - 1) * 20))
        )
          throw invalidResponse();
        const items = payload.data.map((d) => {
          if (
            !object(d) ||
            !uuid(d.id) ||
            typeof d.name !== 'string' ||
            !d.name.trim() ||
            d.name.length > 120
          )
            throw invalidResponse();
          return { id: d.id, name: d.name };
        });
        if (new Set(items.map((d) => d.id)).size !== items.length)
          throw invalidResponse();
        return {
          items,
          page,
          total: meta.total,
          totalPages: meta.totalPages as number,
        };
      });
    },
    async bookableDoctors(
      user: CurrentUser,
      departmentId: string,
      page: number,
      search = '',
    ): Promise<{
      items: DoctorSummary[];
      page: number;
      total: number;
      totalPages: number;
    }> {
      if (
        !uuid(departmentId) ||
        !Number.isInteger(page) ||
        page < 1 ||
        page > 100000 ||
        typeof search !== 'string' ||
        search.length > 120
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (!['PATIENT', 'RECEPTIONIST'].includes(user.role))
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(user, 'GET /doctors', async (token) => {
        const payload = await request(
          `/doctors?page=${page}&limit=20&departmentId=${departmentId}&search=${encodeURIComponent(search)}`,
          'GET',
          undefined,
          undefined,
          token,
        );
        const meta = payload.meta;
        if (
          !Array.isArray(payload.data) ||
          !object(meta) ||
          meta.page !== page ||
          meta.limit !== 20 ||
          typeof meta.total !== 'number' ||
          !Number.isSafeInteger(meta.total) ||
          meta.total < 0 ||
          meta.totalPages !== Math.ceil(meta.total / 20) ||
          payload.data.length !==
            Math.min(20, Math.max(0, meta.total - (page - 1) * 20))
        )
          throw invalidResponse();
        const items = payload.data.map((d) => {
          if (
            !object(d) ||
            !uuid(d.id) ||
            typeof d.name !== 'string' ||
            !d.name.trim() ||
            d.name.length > 120 ||
            typeof d.specialisation !== 'string' ||
            !d.specialisation.trim() ||
            d.specialisation.length > 120 ||
            d.active !== true ||
            typeof d.consultationFee !== 'string' ||
            departmentFee(d.consultationFee) !== d.consultationFee
          )
            throw invalidResponse();
          const ids = staffIds(d.departmentIds);
          if (!ids?.includes(departmentId)) throw invalidResponse();
          return {
            id: d.id,
            name: d.name,
            specialisation: d.specialisation,
            consultationFee: d.consultationFee,
            departmentIds: ids,
            active: true,
          };
        });
        if (new Set(items.map((d) => d.id)).size !== items.length)
          throw invalidResponse();
        return {
          items,
          page,
          total: meta.total,
          totalPages: meta.totalPages as number,
        };
      });
    },
    async doctorSchedule(
      user: CurrentUser,
      id: string,
    ): Promise<DoctorSchedule> {
      if (!uuid(id) || !uuid(user.hospitalId))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (
        user.role !== 'HOSPITAL_ADMIN' &&
        (user.role !== 'DOCTOR' || user.doctorId !== id)
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      return patientAccess(
        user,
        'GET /doctors/:id/availability',
        async (token) => {
          const result = scheduleProjection(
            (
              await request(
                `/doctors/${id}/availability`,
                'GET',
                undefined,
                undefined,
                token,
              )
            ).data,
            user.hospitalId!,
            id,
          );
          if (!result) throw invalidResponse();
          return result;
        },
      );
    },
    async updateDoctorSchedule(
      user: CurrentUser,
      id: string,
      input: DoctorScheduleUpdate,
    ): Promise<DoctorSchedule> {
      if (!uuid(id) || !uuid(user.hospitalId))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      if (
        user.role !== 'HOSPITAL_ADMIN' &&
        (user.role !== 'DOCTOR' || user.doctorId !== id)
      )
        throw new AuthClientError(403, 'FORBIDDEN');
      const body = scheduleBody(input);
      if (!body) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return patientAccess(
        user,
        'PUT /doctors/:id/availability',
        async (token, start) => {
          const result = scheduleProjection(
            await post(
              `/doctors/${id}/availability`,
              body,
              token,
              'PUT',
              start,
            ),
            user.hospitalId!,
            id,
          );
          if (
            !result ||
            result.timeZone !== body.timeZone ||
            JSON.stringify(result.windows) !== JSON.stringify(body.windows) ||
            JSON.stringify(result.exceptions) !==
              JSON.stringify(body.exceptions)
          )
            throw invalidResponse();
          return result;
        },
      );
    },
    async doctors(
      expectedUserId: string,
      hospitalId: string,
      page: number,
      search: string,
      specialisation = '',
    ): Promise<DoctorPage> {
      if (
        !uuid(hospitalId) ||
        !Number.isInteger(page) ||
        page < 1 ||
        page > 100000 ||
        typeof search !== 'string' ||
        search.length > 120 ||
        typeof specialisation !== 'string' ||
        specialisation.length > 120
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'GET /doctors',
        hospitalId,
        async (token) => {
          const payload = await request(
            `/doctors?hospitalId=${hospitalId}&page=${page}&limit=20&search=${encodeURIComponent(search)}&specialisation=${encodeURIComponent(specialisation)}`,
            'GET',
            undefined,
            undefined,
            token,
          );
          const meta = payload.meta;
          if (
            !Array.isArray(payload.data) ||
            !object(meta) ||
            meta.page !== page ||
            meta.limit !== 20 ||
            typeof meta.total !== 'number' ||
            !Number.isSafeInteger(meta.total) ||
            meta.total < 0 ||
            meta.totalPages !== Math.ceil(meta.total / 20) ||
            payload.data.length !==
              Math.min(20, Math.max(0, meta.total - (page - 1) * 20))
          )
            throw invalidResponse();
          const items = payload.data.map((item) =>
            doctorFrom(item, hospitalId),
          );
          if (
            new Set(items.map((item) => item.id)).size !== items.length ||
            new Set(items.map((item) => item.userId)).size !== items.length
          )
            throw invalidResponse();
          return {
            items,
            page,
            total: meta.total,
            totalPages: meta.totalPages as number,
          };
        },
      );
    },
    async createDoctor(
      expectedUserId: string,
      hospitalId: string,
      input: DoctorInput,
    ): Promise<DoctorAdminSummary> {
      if (!uuid(hospitalId) || !uuid(input.userId))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body = doctorBody({
        specialisation: input.specialisation,
        consultationFee: input.consultationFee,
        departmentIds: input.departmentIds,
      });
      if (
        !body.specialisation ||
        !body.departmentIds ||
        body.consultationFee === undefined
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'POST /doctors',
        hospitalId,
        async (token, start) => {
          const result = checkDoctorResult(
            doctorFrom(
              await post(
                '/doctors',
                { ...body, userId: input.userId },
                token,
                'POST',
                start,
              ),
              hospitalId,
            ),
            body,
          );
          if (result.userId !== input.userId || !result.active)
            throw invalidResponse();
          return result;
        },
      );
    },
    async updateDoctor(
      expectedUserId: string,
      hospitalId: string,
      id: string,
      input: DoctorUpdate,
    ): Promise<DoctorAdminSummary> {
      if (!uuid(hospitalId) || !uuid(id))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body = doctorBody(input);
      return hospitalAccess(
        expectedUserId,
        'PATCH /doctors/:id',
        hospitalId,
        async (token, start) =>
          checkDoctorResult(
            doctorFrom(
              await post(`/doctors/${id}`, body, token, 'PATCH', start),
              hospitalId,
            ),
            body,
            id,
          ),
      );
    },
    async hospitalAdministrators(
      expectedUserId: string,
      id: string,
      page: number,
    ): Promise<HospitalAdministratorPage> {
      if (!uuid(id) || !Number.isInteger(page) || page < 1 || page > 100000)
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'GET /hospitals/:id',
        id,
        async (token) => {
          const { data } = await request(
            `/hospitals/${id}?adminPage=${page}`,
            'GET',
            undefined,
            undefined,
            token,
          );
          if (
            !object(data) ||
            hospitalFrom(data).id !== id ||
            !object(data.administrators)
          )
            throw invalidResponse();
          const listing = data.administrators,
            meta = listing.meta;
          if (
            listing.success !== true ||
            !Array.isArray(listing.data) ||
            !object(meta) ||
            meta.page !== page ||
            meta.limit !== 20 ||
            typeof meta.total !== 'number' ||
            !Number.isSafeInteger(meta.total) ||
            meta.total < 0 ||
            meta.totalPages !== Math.ceil(meta.total / 20) ||
            listing.data.length !==
              Math.min(20, Math.max(0, meta.total - (page - 1) * 20))
          )
            throw invalidResponse();
          const items = listing.data.map((item) => hospitalAdminFrom(item, id));
          if (new Set(items.map((item) => item.id)).size !== items.length)
            throw invalidResponse();
          return {
            items,
            page,
            total: meta.total,
            totalPages: meta.totalPages as number,
          };
        },
        true,
      );
    },
    async provisionHospitalAdmin(
      expectedUserId: string,
      id: string,
      input: ProvisionAdminInput,
    ): Promise<HospitalAdminSummary> {
      if (!uuid(id)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'POST /hospitals/:id/admins',
        id,
        async (token, start) => {
          const result = hospitalAdminFrom(
            await post(
              `/hospitals/${id}/admins`,
              {
                name: input.name,
                email: input.email,
                ...(input.phone ? { phone: input.phone } : {}),
              },
              token,
              'POST',
              start,
            ),
            id,
          );
          if (
            result.activation !== 'UNACTIVATED' ||
            result.email !== input.email.trim().toLowerCase()
          )
            throw invalidResponse();
          return result;
        },
        true,
      );
    },
    async updateHospitalAdmin(
      expectedUserId: string,
      id: string,
      adminId: string,
      input: HospitalAdminUpdate,
    ): Promise<HospitalAdminSummary> {
      if (!uuid(id) || !uuid(adminId))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      const body: HospitalAdminUpdate =
        input.active !== undefined
          ? { active: input.active }
          : {
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.phone !== undefined ? { phone: input.phone } : {}),
            };
      if (
        !Object.keys(body).length ||
        (input.active !== undefined &&
          (input.name !== undefined || input.phone !== undefined))
      )
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'PATCH /hospitals/:id/admins/:adminId',
        id,
        async (token, start) => {
          const result = hospitalAdminFrom(
            await post(
              `/hospitals/${id}/admins/${adminId}`,
              body,
              token,
              'PATCH',
              start,
            ),
            id,
          );
          if (
            result.id !== adminId ||
            (body.active === false && result.active) ||
            (body.active === true && result.activation === 'DISABLED')
          )
            throw invalidResponse();
          return result;
        },
        true,
      );
    },
    async createHospital(
      expectedUserId: string,
      input: HospitalInput,
    ): Promise<Hospital> {
      return hospitalAccess(
        expectedUserId,
        'POST /hospitals',
        null,
        async (token, start) => {
          const result = hospitalFrom(
            await post('/hospitals', hospitalBody(input), token, 'POST', start),
          );
          if (result.status !== 'PENDING') throw invalidResponse();
          return result;
        },
      );
    },
    async updateHospital(
      expectedUserId: string,
      id: string,
      input: HospitalInput,
    ): Promise<Hospital> {
      if (!uuid(id)) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'PATCH /hospitals/:id',
        id,
        async (token, start) => {
          const result = hospitalFrom(
            await post(
              `/hospitals/${id}`,
              hospitalBody(input),
              token,
              'PATCH',
              start,
            ),
          );
          if (result.id !== id) throw invalidResponse();
          return result;
        },
      );
    },
    async changeHospitalStatus(
      expectedUserId: string,
      id: string,
      status: 'VERIFIED' | 'SUSPENDED',
    ): Promise<Hospital> {
      if (!uuid(id) || (status !== 'VERIFIED' && status !== 'SUSPENDED'))
        throw new AuthClientError(400, 'VALIDATION_ERROR');
      return hospitalAccess(
        expectedUserId,
        'PATCH /hospitals/:id/status',
        id,
        async (token, start) => {
          const result = hospitalFrom(
            await post(
              `/hospitals/${id}/status`,
              { status },
              token,
              'PATCH',
              start,
            ),
          );
          if (result.id !== id || result.status !== status)
            throw invalidResponse();
          return result;
        },
      );
    },
    async googleAvailable(): Promise<boolean> {
      const { data } = await request('/auth/google');
      if (!object(data) || typeof data.enabled !== 'boolean')
        throw invalidResponse();
      return data.enabled;
    },
    async startGoogle(link?: LoginRequest): Promise<string> {
      return transport.lock(async () => {
        const start = revision;
        const data = await post(
          '/auth/google',
          link
            ? { action: 'link', email: link.email, password: link.password }
            : { action: 'start' },
        );
        if (
          start !== revision ||
          !object(data) ||
          typeof data.authorizationUrl !== 'string' ||
          data.authorizationUrl.length > 4096
        )
          throw invalidResponse();
        let url: URL;
        try {
          url = new URL(data.authorizationUrl);
        } catch {
          throw invalidResponse();
        }
        if (
          url.origin !== 'https://accounts.google.com' ||
          url.pathname !== '/o/oauth2/v2/auth' ||
          url.username ||
          url.password ||
          url.hash
        )
          throw invalidResponse();
        challenge = null;
        return url.href;
      });
    },
    async completeGoogle(): Promise<AuthSession> {
      return transport.lock(async () => {
        const start = revision;
        const data = await post('/auth/google', { action: 'complete' });
        if (start !== revision || !object(data)) throw invalidResponse();
        const next = sessionFrom(data.session);
        challenge = null;
        remember(next);
        changed();
        return next;
      });
    },
    async login(input: LoginRequest): Promise<LoginResponse> {
      return transport.lock(async () => {
        const start = revision;
        const data = await post('/auth/login', {
          email: input.email,
          password: input.password,
        });
        if (start !== revision || !object(data)) throw invalidResponse();
        if (data.status === 'VERIFICATION_REQUIRED') {
          const next = challengeFrom(data.challenge);
          if (next.channel !== 'EMAIL') throw invalidResponse();
          challenge = next;
          return { status: 'VERIFICATION_REQUIRED', challenge: next };
        }
        if (data.status !== 'AUTHENTICATED') throw invalidResponse();
        const next = sessionFrom(data.session);
        challenge = null;
        remember(next);
        changed();
        return { status: 'AUTHENTICATED', session: next };
      });
    },
    async register(input: RegisterRequest): Promise<VerificationChallenge> {
      return transport.lock(async () => {
        const start = revision;
        const next = challengeFrom(
          await post('/auth/register', {
            hospitalId: input.hospitalId,
            name: input.name,
            email: input.email,
            password: input.password,
            ...(input.phone ? { phone: input.phone } : {}),
            dateOfBirth: input.dateOfBirth,
            sex: input.sex,
            consent: input.consent,
          }),
        );
        if (revision !== start || next.channel !== 'EMAIL')
          throw invalidResponse();
        challenge = next;
        return next;
      });
    },
    verifyEmail: (body: VerificationRequest) =>
      verification('/auth/verify-email', body),
    verifyPhone: (body: PhoneVerificationRequest) =>
      verification('/auth/verify-phone', body),
    async forgot(email: string) {
      return transport.lock(async () => {
        const data = await post('/auth/forgot-password', { email });
        if (!object(data) || data.accepted !== true) throw invalidResponse();
      });
    },
    async reset(input: ResetPasswordRequest) {
      return transport.lock(async () => {
        const data = await post('/auth/reset-password', {
          token: input.token,
          password: input.password,
        });
        if (!object(data) || data.accepted !== true) throw invalidResponse();
        invalidate();
        changed();
      });
    },
    async currentUser() {
      return transport.lock(async () => (await current()).user);
    },
    async globalSearch(user: CurrentUser, query: GlobalSearchQuery): Promise<GlobalSearchPage> {
      if (!searchTypes(user).includes(query.type)) throw new AuthClientError(403, 'FORBIDDEN');
      const q = searchQueryString(user, query);
      if (!q) throw new AuthClientError(400, 'VALIDATION_ERROR');
      return transport.lock(async () => {
        const start = revision;
        const active = await readCredential();
        if (start !== revision || active.user.id !== user.id || active.user.role !== user.role || active.user.hospitalId !== user.hospitalId || active.user.patientId !== user.patientId || active.user.doctorId !== user.doctorId) throw new AuthClientError(401, 'SESSION_CHANGED');
        if (!searchTypes(active.user).includes(query.type)) throw new AuthClientError(403, 'FORBIDDEN');
        try {
          const raw = (await request(`/search?${q}`, 'GET', undefined, undefined, active.accessToken)).data;
          if (start !== revision) throw new AuthClientError(401, 'SESSION_CHANGED');
          const result = searchProjection(raw, active.user, query);
          if (!result) throw invalidResponse();
          return result;
        } catch (error) {
          if (start === revision && error instanceof AuthClientError && error.status === 401) session = null;
          throw error;
        }
      });
    },
    async analytics(user: CurrentUser, query: LiveReportQuery): Promise<LiveReport> {
      if (!canReadAnalytics(user, query.report)) throw new AuthClientError(403, 'FORBIDDEN');
      const q = reportQuery(user, query);
      if (!q) throw new AuthClientError(400, 'VALIDATION_ERROR');
      const permission = liveReportPermission(query.report);
      return transport.lock(async () => {
        const start = revision;
        const active = await readCredential();
        if (start !== revision || active.user.id !== user.id || active.user.hospitalId !== user.hospitalId || active.user.role !== user.role) throw new AuthClientError(401, 'SESSION_CHANGED');
        if (!canReadAnalytics(active.user, query.report)) throw new AuthClientError(403, 'FORBIDDEN');
        try {
          const data = (await request(`${permission.slice(4)}?${q}`, 'GET', undefined, undefined, active.accessToken)).data;
          if (start !== revision) throw new AuthClientError(401, 'SESSION_CHANGED');
          const result = liveReportProjection(data, user, query);
          if (!result) throw invalidResponse();
          return result;
        } catch (error) {
          if (start === revision && error instanceof AuthClientError && error.status === 401) session = null;
          throw error;
        }
      });
    },
    async dashboard(includeCore = false): Promise<{
      user: CurrentUser;
      summary: DashboardSummary;
    }> {
      return transport.lock(async () => {
        const start = revision;
        const active = await current();
        if (!canOpenWorkspace(active.user, '/dashboard'))
          throw new AuthClientError(403, 'FORBIDDEN');
        const data = (
          await request(
            includeCore ? '/dashboard?core=true' : '/dashboard',
            'GET',
            undefined,
            undefined,
            active.accessToken,
          )
        ).data;
        if (
          start !== revision ||
          !object(data) ||
          data.role !== active.user.role ||
          !Array.isArray(data.widgets) ||
          data.widgets.length > 12
        )
          throw invalidResponse();
        const widgets = data.widgets.map((value: unknown) => {
          if (
            !object(value) ||
            typeof value.key !== 'string' ||
            (value.state !== 'AVAILABLE' && value.state !== 'DEFERRED')
          )
            throw invalidResponse();
          return {
            key: value.key,
            state: value.state,
          } as DashboardSummary['widgets'][number];
        });
        const expectedCore = includeCore && hasCoreDashboard(active.user);
        const core = expectedCore
          ? coreDashboardProjection(data.core, active.user)
          : null;
        if (
          (expectedCore && !core) ||
          (!expectedCore && data.core !== undefined) ||
          new Set(widgets.map((w) => w.key)).size !== widgets.length ||
          widgets.some(
            (w) => w.key === 'clinical-core' && w.state !== 'AVAILABLE',
          ) ||
          !!core !== widgets.some((w) => w.key === 'clinical-core')
        )
          throw invalidResponse();
        return {
          user: active.user,
          summary: {
            role: active.user.role,
            widgets,
            ...(core ? { core } : {}),
          },
        };
      });
    },
    async logout() {
      return transport.lock(async () => {
        const token = session?.value.accessToken;
        invalidate();
        const data = await post('/auth/logout', {}, token);
        if (!object(data) || data.accepted !== true) throw invalidResponse();
        changed();
      });
    },
  };
}

let browserClient: ReturnType<typeof createAuthClient> | undefined;
let channel: BroadcastChannel | undefined;
const listeners = new Set<() => void>();
export function authClient() {
  if (browserClient) return browserClient;
  const origin = localApiOrigin(
    process.env.NODE_ENV,
    window.location.origin,
    process.env.NEXT_PUBLIC_MEDCORE_LOCAL_DEMO,
    process.env.NEXT_PUBLIC_MEDCORE_HOSTED_DEMO,
  );
  if (!navigator.locks || typeof BroadcastChannel === 'undefined')
    throw new AuthClientError(503, 'BROWSER_UNSUPPORTED');
  channel = new BroadcastChannel('medcore-auth-session-v1');
  browserClient = createAuthClient({
    origin,
    fetch: (...args) => window.fetch(...args),
    lock: async (work) =>
      await navigator.locks.request(
        'medcore-auth-session-v1',
        { mode: 'exclusive' },
        work,
      ),
    changed: () => channel?.postMessage('session-changed'),
  });
  channel.onmessage = (event) => {
    if (event.data !== 'session-changed') return;
    browserClient?.invalidate();
    listeners.forEach((listener) => listener());
  };
  return browserClient;
}
export function onAuthChanged(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
