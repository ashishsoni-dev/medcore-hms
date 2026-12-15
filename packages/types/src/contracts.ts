import type * as A from './api';
import type * as M from './models';

/**
 * Planned method/path contracts. Entries are NOT implemented routes.
 * Runtime validation and server-side authorization are mandatory.
 */
export interface ApiContracts {
  'GET /health': A.Endpoint<A.EmptyRequest, A.HealthResponse>;
  'GET /csrf': A.Endpoint<A.EmptyRequest, A.ApiResult<A.CsrfResponse>>;
  'GET /hospitals/public': A.Endpoint<
    { query: A.PaginationQuery },
    A.PaginatedResult<M.PublicHospital>
  >;
  'POST /auth/register': A.Endpoint<
    { body: A.RegisterRequest },
    A.ApiResult<A.VerificationChallenge>
  >;
  'POST /auth/login': A.Endpoint<
    { body: A.LoginRequest },
    A.ApiResult<A.LoginResponse>
  >;
  'POST /auth/refresh': A.Endpoint<A.EmptyRequest, A.ApiResult<A.AuthSession>>;
  'POST /auth/forgot-password': A.Endpoint<
    { body: A.ForgotPasswordRequest },
    A.ApiResult<A.Ack>
  >;
  'POST /auth/reset-password': A.Endpoint<
    { body: A.ResetPasswordRequest },
    A.ApiResult<A.Ack>
  >;
  'POST /auth/verify-email': A.Endpoint<
    { body: A.VerificationRequest },
    A.ApiResult<A.VerificationResponse>
  >;
  'POST /auth/verify-phone': A.Endpoint<
    { body: A.PhoneVerificationRequest },
    A.ApiResult<A.VerificationResponse>
  >;
  'POST /auth/logout': A.Endpoint<A.EmptyRequest, A.ApiResult<A.Ack>>;
  'GET /auth/me': A.Endpoint<A.EmptyRequest, A.ApiResult<M.CurrentUser>>;
  'GET /users/:id': A.Endpoint<
    { params: { id: M.Id } },
    A.ApiResult<M.UserSummary>
  >;
  'GET /dashboard': A.Endpoint<
    { query?: { core?: 'true' } },
    A.ApiResult<M.DashboardSummary>
  >;
  'GET /hospitals': A.Endpoint<
    { query: A.PaginationQuery & { status?: M.HospitalStatus } },
    A.PaginatedResult<M.Hospital>
  >;
  'POST /hospitals': A.Endpoint<
    { body: M.HospitalInput },
    A.ApiResult<M.Hospital>
  >;
  'GET /hospitals/:id': A.Endpoint<
    { params: { id: M.Id }; query?: { adminPage?: number } },
    A.ApiResult<
      M.Hospital & { administrators?: A.ApiPage<M.HospitalAdminSummary> }
    >
  >;
  'PATCH /hospitals/:id': A.Endpoint<
    { params: { id: M.Id }; body: Partial<M.HospitalInput> },
    A.ApiResult<M.Hospital>
  >;
  'PATCH /hospitals/:id/status': A.Endpoint<
    { params: { id: M.Id }; body: { status: M.HospitalStatus } },
    A.ApiResult<M.Hospital>
  >;
  'POST /hospitals/:id/admins': A.Endpoint<
    { params: { id: M.Id }; body: M.ProvisionAdminInput },
    A.ApiResult<M.HospitalAdminSummary>
  >;
  'PATCH /hospitals/:id/admins/:adminId': A.Endpoint<
    { params: { id: M.Id; adminId: M.Id }; body: M.HospitalAdminUpdate },
    A.ApiResult<M.HospitalAdminSummary>
  >;
  'GET /hospitals/:id/departments': A.Endpoint<
    { params: { id: M.Id }; query: A.PaginationQuery & { active?: boolean } },
    A.PaginatedResult<M.Department>
  >;
  'POST /hospitals/:id/departments': A.Endpoint<
    { params: { id: M.Id }; body: M.DepartmentInput },
    A.ApiResult<M.Department>
  >;
  'PATCH /departments/:id': A.Endpoint<
    { params: { id: M.Id }; body: Partial<M.DepartmentInput> },
    A.ApiResult<M.Department>
  >;
  'GET /staff': A.Endpoint<
    { query: A.PaginationQuery & { hospitalId?: M.Id; role?: M.StaffRole } },
    A.PaginatedResult<M.StaffSummary>
  >;
  'POST /staff': A.Endpoint<
    { body: M.ProvisionStaffInput },
    A.ApiResult<M.StaffSummary>
  >;
  'PATCH /staff/:id': A.Endpoint<
    { params: { id: M.Id }; body: M.StaffUpdate },
    A.ApiResult<M.StaffSummary>
  >;
  'GET /doctors': A.Endpoint<
    {
      query: A.PaginationQuery & {
        hospitalId?: M.Id;
        specialisation?: string;
        departmentId?: M.Id;
      };
    },
    A.PaginatedResult<M.DoctorSummary | M.DoctorAdminSummary>
  >;
  'POST /doctors': A.Endpoint<
    { body: M.DoctorInput },
    A.ApiResult<M.DoctorAdminSummary>
  >;
  'PATCH /doctors/:id': A.Endpoint<
    { params: { id: M.Id }; body: M.DoctorUpdate },
    A.ApiResult<M.DoctorAdminSummary>
  >;
  'GET /audit-logs': A.Endpoint<
    {
      query: A.PaginationQuery & {
        hospitalId?: M.Id;
        from?: M.IsoDate;
        to?: M.IsoDate;
      };
    },
    A.PaginatedResult<M.AuditEntry>
  >;
  'GET /patients': A.Endpoint<
    { query: A.PaginationQuery & M.PatientDirectoryQuery },
    A.PaginatedResult<M.PatientDirectoryEntry>
  >;
  'POST /patients': A.Endpoint<
    { body: M.PatientInput },
    A.ApiResult<M.PatientProfile>
  >;
  'GET /patients/:id': A.Endpoint<
    { params: { id: M.Id } },
    A.ApiResult<M.PatientProfile | M.PatientDirectoryEntry>
  >;
  'PATCH /patients/:id': A.Endpoint<
    { params: { id: M.Id }; body: M.PatientUpdate },
    A.ApiResult<M.PatientProfile>
  >;
  'DELETE /patients/:id': A.Endpoint<
    { params: { id: M.Id } },
    A.ApiResult<A.Ack>
  >;
  'GET /departments/bookable': A.Endpoint<
    { query: A.PaginationQuery },
    A.PaginatedResult<Pick<M.Department, 'id' | 'name'>>
  >;
  'GET /doctors/:id/availability': A.Endpoint<
    { params: { id: M.Id } },
    A.ApiResult<M.DoctorSchedule>
  >;
  'PUT /doctors/:id/availability': A.Endpoint<
    { params: { id: M.Id }; body: M.DoctorScheduleUpdate },
    A.ApiResult<M.DoctorSchedule>
  >;
  'GET /doctors/:id/slots': A.Endpoint<
    {
      params: { id: M.Id };
      query: { from: M.IsoDate; to: M.IsoDate; departmentId?: M.Id };
    },
    A.ApiResult<M.BookableSlots>
  >;
  'GET /appointments': A.Endpoint<
    {
      query: A.PaginationQuery & {
        from?: M.IsoDate;
        to?: M.IsoDate;
        doctorId?: M.Id;
        departmentId?: M.Id;
        status?: M.AppointmentStatus;
        includeFilters?: true;
      };
    },
    | (A.ApiPage<M.AppointmentSummary> & {
        meta: A.PaginationMeta & { filters?: M.AppointmentFilterOptions };
      })
    | A.ApiFailure
  >;
  'POST /appointments': A.Endpoint<
    { body: M.BookingInput },
    A.ApiResult<M.AppointmentSummary>
  >;
  'POST /appointments/emergency': A.Endpoint<
    { body: M.EmergencyBookingInput },
    A.ApiResult<M.Appointment>
  >;
  'GET /appointments/:id': A.Endpoint<
    { params: { id: M.Id } },
    A.ApiResult<M.AppointmentDetail>
  >;
  'PATCH /appointments/:id/reschedule': A.Endpoint<
    { params: { id: M.Id }; body: { slotId: M.Id; version: number } },
    A.ApiResult<M.AppointmentSummary>
  >;
  'PATCH /appointments/:id/status': A.Endpoint<
    {
      params: { id: M.Id };
      body: { status: M.AppointmentStatus; version: number };
    },
    A.ApiResult<M.AppointmentSummary>
  >;
  'POST /appointments/:id/cancel': A.Endpoint<
    { params: { id: M.Id }; body: { version: number } },
    A.ApiResult<M.AppointmentSummary>
  >;
  'DELETE /appointments/:id': A.Endpoint<
    { params: { id: M.Id }; body: { version: number } },
    A.ApiResult<A.Ack>
  >;
  'POST /medical-records': A.Endpoint<
    { body: { appointmentId: M.Id; initialNote?: M.ClinicalNoteInput } },
    A.ApiResult<M.MedicalRecordSummary>
  >;
  'GET /medical-records/:patientId': A.Endpoint<
    {
      params: { patientId: M.Id };
      query:
        | Pick<A.PaginationQuery, 'page' | 'limit'>
        | {
            recordId: M.Id;
            notesPage?: number;
            vitalsPage?: number;
            historyPage?: number;
            attachmentsPage?: number;
            medicationPage?: number;
          };
    },
    | A.PaginatedResult<M.MedicalRecordSummary>
    | A.ApiResult<M.MedicalRecordDetail>
  >;
  'POST /medical-records/:id/notes': A.Endpoint<
    { params: { id: M.Id }; body: M.ClinicalNoteInput },
    A.ApiResult<M.RecordClinicalNote>
  >;
  'POST /medical-records/:id/vitals': A.Endpoint<
    { params: { id: M.Id }; body: M.VitalsInput },
    A.ApiResult<M.RecordVitals>
  >;
  'POST /medical-records/:id/history': A.Endpoint<
    { params: { id: M.Id }; body: M.MedicalHistoryInput },
    A.ApiResult<M.MedicalHistoryEntry>
  >;
  'POST /medical-records/:id/release': A.Endpoint<
    { params: { id: M.Id }; body: { confirm: true } },
    A.ApiResult<M.MedicalRecordSummary>
  >;
  'POST /medical-records/:id/attachments': A.Endpoint<
    { params: { id: M.Id }; body: A.MultipartFile },
    A.ApiResult<M.RecordAttachment>
  >;
  'GET /attachments/:id': A.Endpoint<
    { params: { id: M.Id } },
    A.BinaryResponse | A.ApiFailure
  >;
  'GET /prescriptions': A.Endpoint<
    { query: A.PaginationQuery & { patientId?: M.Id; medicalRecordId?: M.Id } },
    A.PaginatedResult<M.Prescription>
  >;
  'POST /prescriptions': A.Endpoint<
    { body: M.PrescriptionInput },
    A.ApiResult<M.Prescription>
  >;
  'POST /doctors/:id/signature': A.Endpoint<
    { params: { id: M.Id }; body: A.MultipartFile },
    A.ApiResult<M.Attachment>
  >;
  'GET /prescriptions/:id/pdf': A.Endpoint<
    { params: { id: M.Id } },
    A.BinaryResponse | A.ApiFailure
  >;
  'GET /wards': A.Endpoint<
    { query: A.PaginationQuery & { search?: string } },
    A.PaginatedResult<M.FacilityDirectoryEntry>
  >;
  'POST /wards': A.Endpoint<
    { body: { name: string } },
    A.ApiResult<M.FacilityDirectoryEntry>
  >;
  'PATCH /wards/:id': A.Endpoint<
    {
      params: { id: M.Id };
      body: Pick<
        M.FacilityMutation,
        'name' | 'active' | 'addNurseId' | 'removeNurseId'
      >;
    },
    A.ApiResult<M.FacilityDirectoryEntry>
  >;
  'GET /rooms': A.Endpoint<
    { query: A.PaginationQuery & { wardId?: M.Id; search?: string } },
    A.PaginatedResult<M.FacilityDirectoryEntry>
  >;
  'POST /rooms': A.Endpoint<
    { body: { name: string; parentId: M.Id; chargePerDay: M.DecimalString } },
    A.ApiResult<M.FacilityDirectoryEntry>
  >;
  'PATCH /rooms/:id': A.Endpoint<
    {
      params: { id: M.Id };
      body: Pick<M.FacilityMutation, 'name' | 'active' | 'chargePerDay'>;
    },
    A.ApiResult<M.FacilityDirectoryEntry>
  >;
  'GET /beds': A.Endpoint<
    { query: A.PaginationQuery & { roomId?: M.Id; search?: string } },
    A.PaginatedResult<M.FacilityDirectoryEntry>
  >;
  'POST /beds': A.Endpoint<
    { body: { name: string; parentId: M.Id } },
    A.ApiResult<M.FacilityDirectoryEntry>
  >;
  'PATCH /beds/:id': A.Endpoint<
    { params: { id: M.Id }; body: Pick<M.FacilityMutation, 'name' | 'active'> },
    A.ApiResult<M.FacilityDirectoryEntry>
  >;
  'GET /bed-allocations': A.Endpoint<
    {
      query: A.PaginationQuery & {
        wardId?: M.Id;
        bedId?: M.Id;
        active?: 'true' | 'false';
      };
    },
    A.PaginatedResult<M.BedStay>
  >;
  'GET /bed-allocations/admission-candidate': A.Endpoint<
    { query: { bedId: M.Id; patientNumber: string } },
    A.ApiResult<M.AdmissionCandidate>
  >;
  'POST /bed-allocations': A.Endpoint<
    { body: { bedId: M.Id; patientId: M.Id; appointmentId: M.Id } },
    A.ApiResult<M.BedStay>
  >;
  'POST /bed-allocations/:id/discharge': A.Endpoint<
    { params: { id: M.Id }; body: { confirm: true } },
    A.ApiResult<M.BedStay>
  >;
  'POST /medical-records/:id/medication-notes': A.Endpoint<
    {
      params: { id: M.Id };
      body: M.MedicationAdministrationInput;
    },
    A.ApiResult<M.RecordMedicationAdministration>
  >;
  'GET /invoices': A.Endpoint<
    {
      query:
        | (A.PaginationQuery & { status?: M.InvoiceStatus; view?: never })
        | (A.PaginationQuery & { view: 'eligible-visits' })
        | {
            page?: number;
            limit?: number;
            view: 'available-room-charges';
            invoiceId: M.Id;
          };
    },
    A.PaginatedResult<
      M.BillingInvoiceSummary | M.BillingVisitCandidate | M.BillingRoomCandidate
    >
  >;
  'GET /invoices/:id': A.Endpoint<
    { params: { id: M.Id } },
    A.ApiResult<M.BillingInvoice | M.BillingInvoiceSummary>
  >;
  'POST /invoices': A.Endpoint<
    { body: { appointmentId: M.Id } },
    A.ApiResult<M.BillingInvoice>
  >;
  'POST /invoices/:id/items': A.Endpoint<
    {
      params: { id: M.Id };
      body: {
        source: Extract<M.InvoiceItem['source'], 'CONSULTATION' | 'ROOM'>;
        sourceId: M.Id;
        quantity: number;
      };
    },
    A.ApiResult<M.BillingInvoice>
  >;
  'GET /lab-tests': A.Endpoint<
    { query: A.PaginationQuery },
    A.PaginatedResult<M.LabTest>
  >;
  'POST /lab-tests': A.Endpoint<
    { body: M.LabTestInput },
    A.ApiResult<M.LabTest>
  >;
  'PATCH /lab-tests/:id': A.Endpoint<
    { params: { id: M.Id }; body: Partial<M.LabTestInput> },
    A.ApiResult<M.LabTest>
  >;
  'GET /lab-orders': A.Endpoint<
    { query: A.PaginationQuery & { status?: M.LabStatus; medicalRecordId?: M.Id; id?: M.Id } },
    A.PaginatedResult<M.LabOrderListItem>
  >;
  'POST /lab-orders': A.Endpoint<
    { body: { medicalRecordId: M.Id; testIds: M.Id[] } },
    A.ApiResult<M.LabOrderReceipt>
  >;
  'POST /lab-orders/:id/collect': A.Endpoint<
    { params: { id: M.Id }; body: { confirmed: true } },
    A.ApiResult<M.LabOrderReceipt>
  >;
  'PATCH /lab-orders/:id/status': A.Endpoint<
    { params: { id: M.Id }; body: { status: 'PROCESSING' } },
    A.ApiResult<M.LabOrderReceipt>
  >;
  'POST /lab-orders/:id/attachments': A.Endpoint<
    { params: { id: M.Id }; body: A.MultipartFile },
    A.ApiResult<M.LabOrderPdf>
  >;
  'PATCH /lab-orders/:id/result': A.Endpoint<
    { params: { id: M.Id }; body: M.LabResultSubmission },
    A.ApiResult<M.LabResultReceipt>
  >;
  'POST /lab-orders/:id/review': A.Endpoint<
    { params: { id: M.Id }; body: M.LabReviewInput },
    A.ApiResult<M.LabReviewReceipt>
  >;
  'GET /lab-orders/:id/report': A.Endpoint<
    { params: { id: M.Id }; query?: { format: 'detail' | 'uploads' } | { attachmentId: M.Id } },
    A.BinaryResponse | A.ApiResult<M.LabReportDetail> | A.ApiResult<M.LabOrderPdf[]> | A.ApiFailure
  >;
  'GET /medicines': A.Endpoint<
    { query: A.PaginationQuery & { category?: string } },
    A.PaginatedResult<M.PrescriptionMedicine>
  >;
  'POST /medicines': A.Endpoint<
    { body: M.MedicineInput },
    A.ApiResult<M.Medicine>
  >;
  'PATCH /medicines/:id': A.Endpoint<
    { params: { id: M.Id }; body: Partial<M.MedicineInput> },
    A.ApiResult<M.Medicine>
  >;
  'GET /medicine-batches': A.Endpoint<
    { query: A.PaginationQuery & { medicineId?: M.Id } },
    A.PaginatedResult<M.MedicineBatch>
  >;
  'POST /medicine-batches': A.Endpoint<
    { body: M.MedicineBatchInput },
    A.ApiResult<M.MedicineBatch>
  >;
  'POST /medicine-batches/:id/adjust': A.Endpoint<
    { params: { id: M.Id }; body: { quantityDelta: number; reason: string } },
    A.ApiResult<M.StockMovement>
  >;
  'POST /medicine-batches/:id/quarantine': A.Endpoint<
    { params: { id: M.Id } },
    A.ApiResult<M.MedicineBatch>
  >;
  'GET /stock-movements': A.Endpoint<
    { query: A.PaginationQuery & { batchId?: M.Id } },
    A.PaginatedResult<M.StockMovement>
  >;
  'POST /prescriptions/:id/verify': A.Endpoint<
    { params: { id: M.Id } },
    A.ApiResult<M.Prescription>
  >;
  'POST /prescriptions/:id/dispense': A.Endpoint<
    {
      params: { id: M.Id };
      body: { items: { medicineId: M.Id; quantity: number }[] };
    },
    A.ApiResult<M.Prescription>
  >;
  'DELETE /invoices/:id/items/:itemId': A.Endpoint<
    { params: { id: M.Id; itemId: M.Id } },
    A.ApiResult<M.BillingInvoice>
  >;
  'POST /invoices/:id/finalize': A.Endpoint<
    { params: { id: M.Id }; body: { confirmed: true; expectedTotal: M.DecimalString } },
    A.ApiResult<M.BillingInvoice>
  >;
  'GET /invoices/:id/pdf': A.Endpoint<
    { params: { id: M.Id } },
    A.BinaryResponse | A.ApiFailure
  >;
  'GET /invoices/:id/payments': A.Endpoint<
    { params: { id: M.Id }; query: Pick<A.PaginationQuery, 'page' | 'limit'> },
    A.PaginatedResult<M.BillingPayment>
  >;
  'POST /invoices/:id/cash-payments': A.Endpoint<
    {
      params: { id: M.Id };
      body: { amount: M.DecimalString; idempotencyKey: string };
    },
    A.ApiResult<M.BillingPayment>
  >;
  'POST /invoices/:id/checkout': A.Endpoint<
    {
      params: { id: M.Id };
      body: M.TestCheckoutRequest | M.SimulatedCheckoutRequest;
    },
    A.ApiResult<M.TestCheckoutResult | M.SimulatedCheckoutResult>
  >;
  // Provider sends the original JSON bytes, not a JSON rawBody wrapper.
  'POST /payments/webhook/stripe': A.Endpoint<
    { body: Uint8Array; headers: { 'stripe-signature': string; 'content-type': 'application/json' } },
    A.ApiResult<A.Ack>
  >;
  'POST /payments/webhook/razorpay': A.Endpoint<
    { body: Uint8Array; headers: { 'x-razorpay-signature': string; 'content-type': 'application/json' } },
    A.ApiResult<A.Ack>
  >;
  'GET /payments/:id/receipt': A.Endpoint<
    { params: { id: M.Id } },
    A.BinaryResponse | A.ApiFailure
  >;
  'GET /payments/reconciliation': A.Endpoint<
    {
      query: A.PaginationQuery & {
        from?: M.IsoDate;
        to?: M.IsoDate;
        status?: M.PaymentStatus;
        reconciled?: boolean;
      };
    },
    A.PaginatedResult<M.ReconciliationPayment>
  >;
  'POST /payments/:id/reconcile': A.Endpoint<
    { params: { id: M.Id }; body: { confirmed: true; expectedAmount: M.DecimalString } },
    A.ApiResult<M.PaymentReconciliationReceipt>
  >;
  'GET /insurance-claims/me': A.Endpoint<
    { query: A.PaginationQuery & { status?: M.PatientInsuranceClaim['status'] } },
    A.PaginatedResult<M.PatientInsuranceClaim>
  >;
  'GET /insurance-claims': A.Endpoint<
    { query: A.PaginationQuery & { id?: M.Id; invoiceId?: M.Id; status?: M.InsuranceClaim['status'] } },
    A.PaginatedResult<M.InsuranceClaim>
  >;
  'POST /insurance-claims': A.Endpoint<
    { body: M.InsuranceClaimInput },
    A.ApiResult<M.InsuranceClaim>
  >;
  'PATCH /insurance-claims/:id': A.Endpoint<
    {
      params: { id: M.Id };
      body: {
        status: Exclude<M.InsuranceClaim['status'], 'DRAFT'>;
        approvedAmount?: M.DecimalString;
        tpaReference?: string;
      };
    },
    A.ApiResult<M.InsuranceClaim>
  >;
  'POST /insurance-claims/:id/attachments': A.Endpoint<
    { params: { id: M.Id }; body: A.MultipartFile },
    A.ApiResult<M.InsuranceClaimDocument>
  >;
  'GET /insurance-claims/:id/attachments': A.Endpoint<
    { params: { id: M.Id }; query?: { attachmentId: M.Id } },
    A.ApiResult<M.InsuranceClaimDocument[]> | A.BinaryResponse | A.ApiFailure
  >;
  'GET /hospitals/:id/subscriptions': A.Endpoint<
    { params: { id: M.Id }; query: Pick<A.PaginationQuery, 'page' | 'limit'> },
    A.PaginatedResult<M.Subscription>
  >;
  'POST /hospitals/:id/subscriptions': A.Endpoint<
    { params: { id: M.Id }; body: M.SubscriptionCreate },
    A.ApiResult<M.Subscription>
  >;
  'PATCH /subscriptions/:id': A.Endpoint<
    { params: { id: M.Id }; body: M.SubscriptionUpdate },
    A.ApiResult<M.Subscription>
  >;
  'GET /analytics/revenue': A.Endpoint<
    {
      query: {
        from: M.IsoDate;
        to: M.IsoDate;
        hospitalId?: M.Id;
        departmentId?: M.Id;
      };
    },
    A.ApiResult<M.AnalyticsPoint[]>
  >;
  'GET /analytics/operations': A.Endpoint<
    {
      query: {
        metric:
          | 'APPOINTMENTS'
          | 'PATIENT_GROWTH'
          | 'OCCUPANCY'
          | 'DOCTOR_ACTIVITY'
          | 'INVOICE_STATUS';
        from: M.IsoDate;
        to: M.IsoDate;
        hospitalId?: M.Id;
        departmentId?: M.Id;
      };
    },
    A.ApiResult<M.AnalyticsPoint[]>
  >;
  'GET /search': A.Endpoint<
    { query: M.GlobalSearchQuery },
    A.ApiResult<M.GlobalSearchPage>
  >;
  'GET /notifications/me': A.Endpoint<
    { query: A.PaginationQuery & { unreadOnly?: boolean; readOnly?: boolean; type?: string } },
    A.NotificationInboxPage | A.ApiFailure
  >;
  'GET /notifications/:id': A.Endpoint<
    { params: { id: M.Id } },
    A.ApiResult<M.NotificationDetail>
  >;
  'GET /notifications/:id/record': A.Endpoint<
    { params: { id: M.Id } },
    A.ApiResult<M.NotificationRecordView>
  >;
  'POST /notifications/read-all': A.Endpoint<
    { body: { confirmed: true } },
    A.ApiResult<{ updated: number }>
  >;
  'PATCH /notifications/:id': A.Endpoint<
    { params: { id: M.Id }; body: { read: boolean } },
    A.ApiResult<M.Notification>
  >;
}

export type ApiEndpoint = keyof ApiContracts;
export type RequestOf<E extends ApiEndpoint> = ApiContracts[E]['request'];
export type ResponseOf<E extends ApiEndpoint> = ApiContracts[E]['response'];

/** Bounded aggregate reporting; currency values are integer INR paise. */
export type LiveReportId = 'revenue' | 'invoices' | 'services' | 'appointments' | 'doctors' | 'occupancy' | 'beds' | 'patients';
export interface LiveReportQuery {
  report: LiveReportId;
  from: string;
  to: string;
  hospitalId?: string;
  departmentId?: string;
}
export interface LiveReportOption { id: string; label: string }
export interface LiveReportRow { key: string; label: string; values: number[] }
export interface LiveReport {
  report: LiveReportId;
  hospitalId: string | null;
  departmentId: string | null;
  from: string;
  to: string;
  asOf: string;
  today: string;
  hospitals: LiveReportOption[];
  departments: LiveReportOption[];
  rows: LiveReportRow[];
}
