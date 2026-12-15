/** Wire types, not Prisma models. Validate at the API boundary. */
export type Id = string;
export type IsoDate = string;
export type IsoDateTime = string;
/** JSON decimal string; never perform money calculations using JS floats. */
export type DecimalString = string;

export type Role =
  | 'SUPER_ADMIN'
  | 'HOSPITAL_ADMIN'
  | 'DOCTOR'
  | 'NURSE'
  | 'RECEPTIONIST'
  | 'LAB_TECHNICIAN'
  | 'PHARMACIST'
  | 'ACCOUNTANT'
  | 'PATIENT';

export type StaffRole = Exclude<
  Role,
  'SUPER_ADMIN' | 'HOSPITAL_ADMIN' | 'PATIENT'
>;
export type HospitalStatus = 'PENDING' | 'VERIFIED' | 'SUSPENDED';
export type AppointmentStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'NO_SHOW';
export type LabStatus =
  | 'ORDERED'
  | 'SAMPLE_COLLECTED'
  | 'PROCESSING'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'REJECTED';
export type InvoiceStatus =
  'DRAFT' | 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'VOID';
export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
/** Test-only checkout contracts. A hosted checkout is never a payment receipt. */
export type TestGateway = 'STRIPE' | 'RAZORPAY';
export type TestCheckoutRequest =
  | { method: TestGateway; expectedOutstanding: DecimalString; idempotencyKey: Id; confirmed: true }
  | { paymentId: Id; expectedOutstanding: DecimalString; confirmed: true };
export type SimulatedCheckoutRequest = Extract<TestCheckoutRequest, { method: TestGateway }> & { simulation: true };
export type SimulatedCheckoutResult = { status: 'simulated'; paymentId: Id; amount: DecimalString; simulated: true };
export type TestCheckoutDescriptor =
  | { method: 'STRIPE'; reference: string; url: string }
  | { method: 'RAZORPAY'; reference: string; publicKey: string };
export type TestCheckoutResult =
  | { status: 'pending'; paymentId: Id; amount: DecimalString }
  | { status: 'existing'; paymentId: Id; amount: DecimalString; paymentStatus: PaymentStatus }
  | { status: 'created' | 'resumed'; paymentId: Id; amount: DecimalString; checkout: TestCheckoutDescriptor };

export type MedicineForm =
  'TABLET' | 'CAPSULE' | 'SYRUP' | 'INJECTION' | 'TOPICAL';
export type DosageFrequency = 'OD' | 'BD' | 'TDS' | 'QID' | 'SOS';

export interface AddressInput {
  line1: string;
  line2?: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

/** Safe public hospital projection for registration. */
export interface PublicHospital {
  id: Id;
  name: string;
  city: string;
}

export interface Hospital extends PublicHospital {
  status: HospitalStatus;
  address: AddressInput;
}

export interface HospitalInput {
  name: string;
  address: AddressInput;
}

export interface Department {
  id: Id;
  hospitalId: Id;
  name: string;
  active: boolean;
  consultationFee: DecimalString;
}

export interface DepartmentInput {
  name: string;
  consultationFee?: DecimalString;
  active?: boolean;
}

export interface UserSummary {
  id: Id;
  hospitalId: Id | null;
  name: string;
  email: string;
  role: Role;
  active: boolean;
}

export interface CurrentUser extends UserSummary {
  emailVerified: boolean;
  phoneVerified: boolean;
  permissions: string[];
  patientId?: Id;
  doctorId?: Id;
}

export interface ProvisionStaffInput {
  name: string;
  email: string;
  phone?: string;
  role: StaffRole;
  departmentIds?: Id[];
  labApprovalAllowed?: boolean;
}

export interface StaffSummary extends UserSummary {
  hospitalId: Id;
  role: StaffRole;
  phone: string | null;
  departmentIds: Id[];
  departments: Pick<Department, 'id' | 'name' | 'active'>[];
  labApprovalAllowed: boolean;
  activation: 'UNACTIVATED' | 'ACTIVE' | 'DISABLED';
}

export interface StaffUpdate {
  name?: string;
  phone?: string;
  role?: StaffRole;
  departmentIds?: Id[];
  active?: boolean;
  labApprovalAllowed?: boolean;
}

export interface HospitalAdminSummary extends UserSummary {
  role: 'HOSPITAL_ADMIN';
  hospitalId: Id;
  phone: string | null;
  activation: 'UNACTIVATED' | 'ACTIVE' | 'DISABLED';
}

export interface HospitalAdminUpdate {
  name?: string;
  phone?: string;
  active?: boolean;
}

export interface ProvisionAdminInput {
  name: string;
  email: string;
  phone?: string;
}

/** Dedicated directory projection: no private user contact/clinical data. */
export interface DoctorSummary {
  id: Id;
  name: string;
  specialisation: string;
  departmentIds: Id[];
  consultationFee: DecimalString;
  active: boolean;
}

/** Administrative projection; ordinary directory readers receive DoctorSummary only. */
export interface DoctorAdminSummary extends DoctorSummary {
  hospitalId: Id;
  userId: Id;
  accountActive: boolean;
  staffDepartments: StaffSummary['departments'];
}

export interface DoctorInput {
  userId: Id;
  specialisation: string;
  departmentIds: Id[];
  consultationFee: DecimalString;
}

export type DoctorUpdate = Partial<Omit<DoctorInput, 'userId'>> & {
  active?: boolean;
};

export interface PatientSummary {
  id: Id;
  patientNumber: string;
  name: string;
}

/** Administrative directory returns only identity and registration date; clinical and intake
 * projections add demographics, with masked phone for intake only. */
export interface PatientDirectoryEntry extends PatientSummary {
  registeredAt: IsoDateTime;
  dateOfBirth?: IsoDate;
  sex?: string;
  phoneMasked?: string;
}

export interface PatientDirectoryQuery {
  sex?: 'female' | 'male' | 'other' | 'unknown';
  registered?: 'today' | 'last7' | 'last30';
}

export interface PatientInput {
  name: string;
  dateOfBirth: IsoDate;
  sex: string;
  email?: string;
  phone?: string;
  address?: AddressInput;
  emergencyContact?: { name: string; phone: string; relationship: string };
}

/** Omitted fields are unchanged; null explicitly clears optional profile data.
 * Profile contact details do not change authentication or verified credentials. */
export type PatientUpdate = Partial<
  Pick<PatientInput, 'name' | 'dateOfBirth' | 'sex'>
> & {
  email?: string | null;
  phone?: string | null;
  address?: AddressInput | null;
  emergencyContact?: PatientInput['emergencyContact'] | null;
};

/** Return only when demographic access has been checked. */
export interface PatientProfile extends PatientSummary, PatientInput {
  registeredAt: IsoDateTime;
}

export interface AvailabilityWindow {
  weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  startTime: string;
  endTime: string;
  slotMinutes: number;
  departmentId: Id;
}

export interface AvailabilityException {
  date: IsoDate;
  unavailable: boolean;
  startTime?: string;
  endTime?: string;
}

export interface DoctorScheduleUpdate {
  timeZone: string;
  revision: string;
  windows: AvailabilityWindow[];
  exceptions: AvailabilityException[];
}

export interface DoctorSchedule extends DoctorScheduleUpdate {
  doctorId: Id;
  hospitalId: Id;
  doctorName: string;
  departments: { id: Id; name: string; active: boolean }[];
}

export interface AppointmentSlot {
  id: Id;
  doctorId: Id;
  departmentId: Id;
  startsAt: IsoDateTime;
  endsAt: IsoDateTime;
}

/** Dated availability projection; IDs are persisted slots, not reservation guarantees. */
export interface BookableSlots {
  hospitalId: Id;
  doctorId: Id;
  timeZone: string;
  from: IsoDate;
  to: IsoDate;
  departmentId: Id | null;
  slots: AppointmentSlot[];
  /** Only administrators and the owning doctor receive occupied schedule windows. */
  occupied: Omit<AppointmentSlot, 'id' | 'doctorId'>[];
}

export interface Appointment {
  id: Id;
  patientId: Id;
  doctorId: Id;
  departmentId: Id;
  startsAt: IsoDateTime;
  endsAt: IsoDateTime;
  status: AppointmentStatus;
  emergency: boolean;
}

/** Safe scheduling projection; no medical notes or private contact data. */
export interface AppointmentFilterOptions {
  hospitalId: Id;
  timeZone: string;
  today: IsoDate;
  doctors: { id: Id; name: string }[];
  departments: { id: Id; name: string }[];
  truncated: boolean;
}

export interface AppointmentSummary extends Appointment {
  version: number;
  hospitalId: Id;
  hospitalName: string;
  patientName: string;
  patientNumber: string;
  doctorName: string;
  departmentName: string;
  timeZone: string;
}

export interface AppointmentHistoryEntry {
  action:
    | 'APPOINTMENT_BOOKED'
    | 'APPOINTMENT_CONFIRMED'
    | 'APPOINTMENT_RESCHEDULED'
    | 'APPOINTMENT_CANCELLED'
    | 'APPOINTMENT_NO_SHOW'
    | 'APPOINTMENT_EMERGENCY_BOOKED'
    | 'APPOINTMENT_STARTED'
    | 'APPOINTMENT_COMPLETED';
  at: IsoDateTime;
  status: AppointmentStatus;
}

export interface AppointmentDetail extends AppointmentSummary {
  history: AppointmentHistoryEntry[];
  historyTruncated: boolean;
}

export interface BookingInput {
  patientId?: Id;
  doctorId: Id;
  departmentId: Id;
  slotId: Id;
}

export interface EmergencyBookingInput {
  patientId: Id;
  doctorId: Id;
  departmentId: Id;
  reason: string;
}

export interface VitalsInput {
  systolic?: number;
  diastolic?: number;
  pulse?: number;
  temperatureC?: number;
  spo2?: number;
  heightCm?: number;
  weightKg?: number;
}

export interface Vitals extends VitalsInput {
  id: Id;
  recordedAt: IsoDateTime;
  bmi?: number;
}

export interface ClinicalNoteInput {
  chiefComplaint?: string;
  symptoms?: string;
  differentialDiagnosis?: string;
  confirmedDiagnosis?: string;
  icd10Code?: string;
  treatmentPlan?: string;
  instructions?: string;
  note?: string;
}

export interface ClinicalNote extends ClinicalNoteInput {
  id: Id;
  authorId: Id;
  createdAt: IsoDateTime;
}

export interface PatientHistory {
  allergies: { substance: string; reaction: string }[];
  medications: { name: string; details: string }[];
  vaccinations: {
    vaccine: string;
    date: IsoDate;
    batchNumber?: string;
    nextDueDate?: IsoDate;
  }[];
  familyHistory: { condition: string; relative?: string }[];
}

export interface Attachment {
  id: Id;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface RecordAttachment extends Attachment {
  hospitalId: Id;
  medicalRecordId: Id;
  createdAt: IsoDateTime;
}

export type MedicalHistoryInput =
  | { kind: 'ALLERGY'; substance: string; reaction: string }
  | {
      kind: 'MEDICATION';
      name: string;
      details: string;
      startedOn?: IsoDate;
      endedOn?: IsoDate;
    }
  | {
      kind: 'VACCINATION';
      vaccine: string;
      date: IsoDate;
      batchNumber?: string;
      nextDueDate?: IsoDate;
    }
  | { kind: 'FAMILY'; condition: string; relative?: string };
export type MedicalHistoryEntry = MedicalHistoryInput & {
  id: Id;
  hospitalId: Id;
  patientId: Id;
  medicalRecordId: Id | null;
  createdAt: IsoDateTime;
};

// Phase 2 EMR timeline and independently paginated content.
export interface MedicalRecordSummary {
  id: Id;
  hospitalId: Id;
  patientId: Id;
  patientName: string;
  patientNumber: string;
  doctorId: Id;
  doctorName: string;
  appointmentId: Id;
  status: 'IN_PROGRESS' | 'COMPLETED';
  createdAt: IsoDateTime;
  releasedAt: IsoDateTime | null;
  canAddNotes: boolean;
  canAddVitals: boolean;
  canAddHistory: boolean;
  canRelease: boolean;
}
export interface RecordClinicalNote extends ClinicalNote {
  hospitalId: Id;
  medicalRecordId: Id;
}
export interface RecordVitals extends Vitals {
  hospitalId: Id;
  medicalRecordId: Id;
}
export interface MedicationAdministrationInput {
  medicineName: string;
  dose: string;
  administeredAt: IsoDateTime;
  prescriptionItemId?: Id;
  note?: string;
}
export interface RecordMedicationAdministration extends MedicationAdministrationInput {
  id: Id;
  hospitalId: Id;
  medicalRecordId: Id;
  administeredById: Id;
  administeredByName: string;
  createdAt: IsoDateTime;
}
export interface MedicalRecordDetail extends MedicalRecordSummary {
  medicationNotes?: import('./api').ApiPage<RecordMedicationAdministration>;
  notes: import('./api').ApiPage<RecordClinicalNote>;
  vitals: import('./api').ApiPage<RecordVitals>;
  history?: import('./api').ApiPage<MedicalHistoryEntry>;
  attachments?: import('./api').ApiPage<RecordAttachment>;
}

export interface MedicalRecord {
  id: Id;
  appointmentId: Id;
  patientId: Id;
  doctorId: Id;
  createdAt: IsoDateTime;
  notes: ClinicalNote[];
  vitals: Vitals[];
  attachments: Attachment[];
  history: PatientHistory;
}

export interface PrescriptionItemInput {
  medicineId: Id;
  form: MedicineForm;
  dosage: string;
  frequency: DosageFrequency;
  durationDays: number;
  /** Doctor-authorized count of stock units; absent only on historical prescriptions. */
  authorizedQuantity?: number;
  instructions?: string;
}

export interface PrescriptionInput {
  medicalRecordId: Id;
  items: PrescriptionItemInput[];
}

export interface Prescription extends PrescriptionInput {
  id: Id;
  hospitalId: Id;
  patientName: string;
  patientNumber: string;
  doctorName: string;
  signedAt: IsoDateTime;
  items: (PrescriptionItemInput & {
    medicineName: string;
    strength?: string;
  })[];
  patientId: Id;
  doctorId: Id;
  issuedAt: IsoDateTime;
  fulfillmentStatus: 'PENDING' | 'VERIFIED' | 'FULFILLED';
  /** Present only in the authorized pharmacy fulfillment-history view. */
  fulfilledAt?: IsoDateTime;
  pdfAvailable: boolean;
}

export interface FacilityInput {
  name: string;
  parentId?: Id;
  chargePerDay?: DecimalString;
}

export interface Facility extends FacilityInput {
  id: Id;
  kind: 'WARD' | 'ROOM' | 'BED';
  active: boolean;
}

export type FacilityKind = 'WARD' | 'ROOM' | 'BED';
export interface FacilityMutation {
  name?: string;
  parentId?: Id;
  chargePerDay?: DecimalString;
  active?: boolean;
  addNurseId?: Id;
  removeNurseId?: Id;
}
export interface FacilityDirectoryEntry {
  id: Id;
  hospitalId: Id;
  kind: FacilityKind;
  name: string;
  active: boolean;
  parentId: Id | null;
  wardId: Id;
  chargePerDay: DecimalString | null;
  activeBeds: number;
  occupiedBeds: number;
  nurses: { id: Id; name: string; active: boolean }[];
}

export interface BedAllocation {
  id: Id;
  bedId: Id;
  patientId: Id;
  admittedAt: IsoDateTime;
  dischargedAt?: IsoDateTime;
}

/** Live admission projection. Admins see occupancy/charges without patient identity. */
export interface AdmissionCandidate {
  hospitalId: Id;
  bedId: Id;
  patientId: Id;
  patientName: string;
  patientNumber: string;
  appointmentId: Id;
}
export interface BedStay {
  id: Id;
  hospitalId: Id;
  wardId: Id;
  roomId: Id;
  bedId: Id;
  wardName: string;
  roomName: string;
  bedName: string;
  patientId: Id | null;
  patientName: string | null;
  patientNumber: string | null;
  appointmentId: Id | null;
  admittedAt: IsoDateTime;
  dischargedAt: IsoDateTime | null;
  chargePerDay: DecimalString;
  billableDays: number | null;
  roomChargeTotal: DecimalString | null;
  canDischarge: boolean;
}

export interface LabReferenceRange {
  unit: string;
  lower?: DecimalString;
  upper?: DecimalString;
  sex?: string;
  minAgeYears?: number;
  maxAgeYears?: number;
}

export interface LabTestInput {
  name: string;
  category: string;
  charge: DecimalString;
  referenceRanges: LabReferenceRange[];
}

export interface LabTest extends LabTestInput {
  id: Id;
}

export interface LabResultInput {
  testId: Id;
  value?: string;
  unit?: string;
  attachmentId?: Id;
}

export interface LabOrderSummary {
  id: Id;
  patientId: Id;
  testIds: Id[];
  status: LabStatus;
}

/** Metadata-only order list. Result contents use a separate approved report contract. */
export interface LabOrderListItem extends LabOrderSummary {
  hospitalId: Id;
  medicalRecordId: Id;
  patientName: string;
  patientNumber: string;
  doctorId: Id;
  doctorName: string;
  createdAt: IsoDateTime;
  sampleCollectedAt: IsoDateTime | null;
  approvedAt: IsoDateTime | null;
  tests: { id: Id; testId: Id; name: string; charge: DecimalString }[];
}
export interface LabOrderReceipt {
  id: Id;
  hospitalId: Id;
  status: LabStatus;
  sampleCollectedAt: IsoDateTime | null;
}

/** A complete, optimistic-concurrency checked structured result revision. */
export interface LabStructuredResult {
  testId: Id;
  value: string;
  unit: string | null;
}
export type LabResultEntry = (LabStructuredResult & { attachmentId?: Id }) | { testId: Id; value: null; unit: null; attachmentId: Id };
export interface LabResultSubmission {
  expectedRevision: number;
  results: LabResultEntry[];
}
export interface LabOrderPdf extends Attachment {
  hospitalId: Id;
  orderId: Id;
  mimeType: 'application/pdf';
  createdAt: IsoDateTime;
}
export interface LabEvaluatedResult {
  testId: Id;
  value: string | null;
  unit: string | null;
  attachmentId?: Id;
  /** Null means no applicable numeric reference, not a normal result. */
  abnormal: boolean | null;
  referenceRange: { id: Id; lower: DecimalString | null; upper: DecimalString | null } | null;
}
export interface LabResultReceipt extends LabOrderReceipt {
  status: 'PENDING_APPROVAL';
  revision: number;
  results: LabEvaluatedResult[];
}

export interface LabReviewInput {
  expectedRevision: number;
  approved: boolean;
  reason?: string;
}
export interface LabReviewReceipt extends LabOrderReceipt {
  status: 'APPROVED' | 'REJECTED';
  revision: number;
  approvedAt: IsoDateTime | null;
}

/** Scoped latest revision; only laboratory staff may read non-approved contents. */
export interface LabReportDetail extends LabOrderReceipt {
  hospitalName: string;
  medicalRecordId: Id;
  patientId: Id;
  patientName: string;
  patientNumber: string;
  doctorId: Id;
  doctorName: string;
  createdAt: IsoDateTime;
  approvedAt: IsoDateTime | null;
  revision: number;
  tests: { testId: Id; name: string }[];
  results: (LabEvaluatedResult & { testName: string })[];
  rejectionReason: string | null;
}

export interface LabOrder extends LabOrderSummary {
  medicalRecordId: Id;
  results: (LabResultInput & { abnormal?: boolean })[];
}

export interface MedicineInput {
  name: string;
  form: MedicineForm;
  category: string;
  reorderLevel: number;
}

export interface Medicine extends MedicineInput {
  id: Id;
  availableQuantity: number;
}

export interface PrescriptionMedicine extends Medicine {
  hospitalId: Id;
  strength?: string;
}

export interface MedicineBatchInput {
  medicineId: Id;
  batchNumber: string;
  manufacturedOn: IsoDate;
  expiresOn: IsoDate;
  quantity: number;
  unitCost: DecimalString;
  mrp: DecimalString;
}

export interface MedicineBatch extends MedicineBatchInput {
  id: Id;
  quarantined: boolean;
}

export interface StockMovement {
  id: Id;
  batchId: Id;
  quantityDelta: number;
  reason: string;
  createdAt: IsoDateTime;
}

export interface InvoiceItem {
  id: Id;
  source: 'CONSULTATION' | 'LAB' | 'PHARMACY' | 'ROOM';
  sourceId: Id;
  description: string;
  quantity: number;
  unitPrice: DecimalString;
  amount: DecimalString;
}

export interface InvoiceSummary {
  id: Id;
  status: InvoiceStatus;
  currency: string;
  total: DecimalString;
  outstanding: DecimalString;
}

export interface Invoice extends InvoiceSummary {
  appointmentId: Id;
  patientId: Id;
  items: InvoiceItem[];
}

/** Invoice list metadata; administrators receive null identity fields. */
export interface BillingInvoiceSummary extends InvoiceSummary {
  hospitalId: Id;
  createdAt: IsoDateTime;
  invoiceNumber: string | null;
  patientId: Id | null;
  patientName: string | null;
  patientNumber: string | null;
  appointmentId: Id | null;
}
export type BillingInvoice = BillingInvoiceSummary &
  Invoice & {
    invoiceNumber: string;
    patientName: string;
    patientNumber: string;
  };

/** Minimal billing-only visit selection; not a clinical record or fee guarantee. */
export interface BillingVisitCandidate {
  id: Id;
  hospitalId: Id;
  patientId: Id;
  patientName: string;
  patientNumber: string;
  doctorName: string;
  startsAt: IsoDateTime;
  status: 'IN_PROGRESS' | 'COMPLETED';
  consultationFee: DecimalString;
}
export interface BillingRoomCandidate {
  id: Id;
  hospitalId: Id;
  invoiceId: Id;
  appointmentId: Id;
  admittedAt: IsoDateTime;
  dischargedAt: IsoDateTime;
  quantity: number;
  unitPrice: DecimalString;
  amount: DecimalString;
}

export interface Payment {
  id: Id;
  invoiceId: Id;
  method: 'CASH' | 'STRIPE' | 'RAZORPAY';
  status: PaymentStatus;
  amount: DecimalString;
  createdAt: IsoDateTime;
}

/** Scoped payment history; provider references and idempotency keys remain private. */
export interface BillingPayment extends Payment {
  hospitalId: Id;
  simulated?: true;
  confirmedAt: IsoDateTime | null;
}

export interface InsuranceClaimInput {
  invoiceId: Id;
  provider: string;
  policyNumber: string;
  requestedAmount: DecimalString;
  attachmentIds?: Id[];
}

/** Accountant-only financial projection. Policy number is encrypted at rest. */
export interface InsuranceClaim extends InsuranceClaimInput {
  id: Id;
  hospitalId: Id;
  invoiceNumber: string;
  patientId: Id;
  patientName: string;
  patientNumber: string;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED';
  approvedAmount?: DecimalString;
  tpaReference?: string;
  outstanding: DecimalString;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** Read-only patient projection of submitted claim history. No policy or provider internals. */
export interface PatientInsuranceClaim {
  id: Id;
  hospitalId: Id;
  patientId: Id;
  invoiceId: Id;
  invoiceNumber: string;
  provider: string;
  status: Exclude<InsuranceClaim['status'], 'DRAFT'>;
  requestedAmount: DecimalString;
  approvedAmount: DecimalString | null;
  outstanding: DecimalString;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** Reconciliation never credits a payment a second time. */
export interface ReconciliationPayment extends BillingPayment {
  invoiceNumber: string;
  patientId: Id;
  patientName: string;
  patientNumber: string;
  outstanding: DecimalString;
  reconciledAt: IsoDateTime | null;
}

/** A supporting document belongs only to its claim. */
export interface InsuranceClaimDocument extends Attachment {
  hospitalId: Id;
  claimId: Id;
  createdAt: IsoDateTime;
}
export interface PaymentReconciliationReceipt {
  id: Id;
  hospitalId: Id;
  invoiceId: Id;
  amount: DecimalString;
  reconciledAt: IsoDateTime;
}

export type SubscriptionStatus = 'ACTIVE' | 'INACTIVE' | 'EXPIRED';

export interface SubscriptionInput {
  status: SubscriptionStatus;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  amount: DecimalString;
}

export interface Subscription extends SubscriptionInput {
  id: Id;
  hospitalId: Id;
  currency: 'INR';
  /** Status as of the hospital-local calendar date; does not change access. */
  effectiveStatus: SubscriptionStatus;
  asOfDate: IsoDate;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface SubscriptionCreate extends SubscriptionInput {
  confirmed: true;
}

export interface SubscriptionUpdate {
  hospitalId: Id;
  expectedStatus: SubscriptionStatus;
  expectedUpdatedAt: IsoDateTime;
  status: SubscriptionStatus;
  confirmed: true;
}

export interface Notification {
  id: Id;
  type: string;
  title: string;
  message: string;
  createdAt: IsoDateTime;
  readAt?: IsoDateTime;
  linkedEntity?: { type: string; id: Id };
}

/** SENT means in-app availability, explicitly simulated availability, or provider
 * acceptance; it is not proof of downstream email/SMS receipt. */
export interface NotificationDeliverySummary {
  channel: 'IN_APP' | 'EMAIL' | 'SMS';
  status: 'PENDING' | 'SENT' | 'FAILED' | 'UNAVAILABLE';
  attempts: number;
  sentAt?: IsoDateTime;
  simulated?: true;
}
export interface NotificationDetail {
  notification: Notification;
  deliveries: NotificationDeliverySummary[];
}

/** Exact current record reached from an owned in-app notification. No raw URLs,
 * provider references or private clinical payloads are returned. */
export interface NotificationRecordView {
  notification: Notification;
  hospitalId: Id;
  record:
    | { kind: 'Appointment'; id: Id; status: AppointmentStatus; startsAt: IsoDateTime; endsAt: IsoDateTime; timeZone: string; doctorName: string; departmentName: string; emergency: boolean }
    | { kind: 'LabOrder'; id: Id; status: 'APPROVED'; approvedAt: IsoDateTime; doctorName: string; patientNumber: string }
    | { kind: 'Prescription'; id: Id; issuedAt: IsoDateTime; signedAt: IsoDateTime }
    | { kind: 'Invoice'; id: Id; status: Exclude<InvoiceStatus, 'DRAFT'>; number: string; total: DecimalString; outstanding: DecimalString; currency: 'INR'; createdAt: IsoDateTime }
    | { kind: 'Medicine'; id: Id; name: string; availableQuantity: string; reorderLevel: number }
    | { kind: 'MedicineBatch'; id: Id; name: string; batchNumber: string; expiresOn: IsoDate; quantity: number; quarantined: boolean; expired: boolean; expiringSoon: boolean };
}

export type AuditAction =
  | 'HOSPITAL_CREATED'
  | 'HOSPITAL_UPDATED'
  | 'HOSPITAL_VERIFIED'
  | 'HOSPITAL_SUSPENDED'
  | 'HOSPITAL_ADMIN_PROVISIONED'
  | 'HOSPITAL_ADMIN_INVITATION_REISSUED'
  | 'HOSPITAL_ADMIN_ENABLED'
  | 'HOSPITAL_ADMIN_INVITATION_CANCELLED'
  | 'HOSPITAL_ADMIN_DISABLED'
  | 'HOSPITAL_ADMIN_UPDATED'
  | 'HOSPITAL_ADMIN_ACTIVATED'
  | 'DEPARTMENT_CREATED'
  | 'DEPARTMENT_UPDATED'
  | 'DEPARTMENT_REACTIVATED'
  | 'DEPARTMENT_DEACTIVATED'
  | 'STAFF_PROVISIONED'
  | 'STAFF_INVITATION_REISSUED'
  | 'STAFF_ENABLED'
  | 'STAFF_INVITATION_CANCELLED'
  | 'STAFF_DISABLED'
  | 'STAFF_ACCESS_UPDATED'
  | 'STAFF_UPDATED'
  | 'STAFF_ACTIVATED'
  | 'DOCTOR_PROFILE_CREATED'
  | 'DOCTOR_PROFILE_ENABLED'
  | 'DOCTOR_PROFILE_DISABLED'
  | 'DOCTOR_PROFILE_UPDATED'
  | 'WARD_CREATED'
  | 'WARD_UPDATED'
  | 'WARD_REACTIVATED'
  | 'WARD_DEACTIVATED'
  | 'ROOM_CREATED'
  | 'ROOM_UPDATED'
  | 'ROOM_REACTIVATED'
  | 'ROOM_DEACTIVATED'
  | 'BED_CREATED'
  | 'BED_UPDATED'
  | 'BED_REACTIVATED'
  | 'BED_DEACTIVATED'
  | 'WARD_NURSE_ASSIGNED'
  | 'WARD_NURSE_REMOVED';

/** Read-only, hospital-scoped administrative events. No arbitrary metadata or network identifiers. */
export interface AuditEntry {
  id: Id;
  hospitalId: Id;
  actorId: Id;
  actorName: string | null;
  action: AuditAction;
  entityType:
    'Hospital' | 'User' | 'Department' | 'Doctor' | 'Ward' | 'Room' | 'Bed';
  entityId: Id;
  timestamp: IsoDateTime;
}

export interface DashboardWidget {
  key: string;
  state: 'AVAILABLE' | 'DEFERRED';
}

export interface DashboardRegistration {
  id: Id;
  hospitalId: Id;
  patientNumber: string;
  name: string;
  registeredAt: string;
}

export interface DashboardPrescription {
  id: Id;
  hospitalId: Id;
  doctorId: Id;
  patientId: Id;
  medicalRecordId: Id;
  patientName: string;
  patientNumber: string;
  issuedAt: string;
}

export type SchedulingDashboard = {
  hospitalId: Id;
  hospitalName: string;
  timeZone: string;
  today: string;
  asOf: string;
  statusCounts: Record<AppointmentStatus, number>;
  appointments: AppointmentSummary[];
} & (
  | {
      role: 'DOCTOR';
      upcomingDates: { date: string; count: number }[];
      admittedPatients: number;
      labStatusCounts: Record<LabStatus, number>;
      recentPrescriptions: DashboardPrescription[];
    }
  | {
      role: 'RECEPTIONIST';
      registrationsToday: number;
      draftInvoices: number;
      recentRegistrations: DashboardRegistration[];
    }
);

export interface DashboardSummary {
  role: Role;
  widgets: DashboardWidget[];
  core?: CoreDashboard;
}

export interface AnalyticsPoint {
  label: string;
  value: DecimalString;
}

export type SearchResultType = 'PATIENT' | 'DOCTOR' | 'MEDICINE';
export interface SearchResult {
  type: SearchResultType;
  id: Id;
  hospitalId: Id;
  name: string;
  detail: string;
}
export interface GlobalSearchQuery {
  type: SearchResultType;
  search: string;
  page: number;
}
export interface GlobalSearchPage extends GlobalSearchQuery {
  hospitalId: Id | null;
  limit: number;
  total: number;
  totalPages: number;
  rows: SearchResult[];
}

/** The dashboard is a bounded summary, not a replacement for the clinical record. */
export interface CareDashboardContext {
  hospitalId: Id;
  hospitalName: string;
  timeZone: string;
  today: string;
  asOf: IsoDateTime;
}
export interface DashboardWard {
  id: Id;
  hospitalId: Id;
  name: string;
  activeBeds: number;
  occupiedBeds: number;
}
export interface DashboardAssignedPatient {
  id: Id;
  hospitalId: Id;
  patientName: string;
  patientNumber: string;
  bed: {
    wardId: Id;
    wardName: string;
    roomName: string;
    bedName: string;
  } | null;
}
export interface DashboardCareActivity {
  id: Id;
  hospitalId: Id;
  patientId: Id;
  patientName: string;
  patientNumber: string;
  medicalRecordId: Id;
  at: IsoDateTime;
}
export interface DashboardVital extends DashboardCareActivity {
  measurements: VitalsInput & { bmi?: number };
}
export interface NurseDashboard extends CareDashboardContext {
  role: 'NURSE';
  assignedPatients: number;
  assignedWards: number;
  activeBeds: number;
  occupiedBeds: number;
  patients: DashboardAssignedPatient[];
  wards: DashboardWard[];
  recentVitals: DashboardVital[];
  recentCareNotes: DashboardCareActivity[];
}
export interface DashboardReleasedRecord {
  id: Id;
  hospitalId: Id;
  patientId: Id;
  doctorId: Id;
  doctorName: string;
  appointmentId: Id;
  createdAt: IsoDateTime;
  releasedAt: IsoDateTime;
}
export interface DashboardReleasedPrescription {
  id: Id;
  hospitalId: Id;
  patientId: Id;
  doctorId: Id;
  doctorName: string;
  medicalRecordId: Id;
  issuedAt: IsoDateTime;
  releasedAt: IsoDateTime;
  pdfAvailable: boolean;
}
export interface PatientDashboard extends CareDashboardContext {
  role: 'PATIENT';
  patientId: Id;
  upcomingAppointments: number;
  releasedRecords: number;
  releasedPrescriptions: number;
  approvedLabReports: number;
  issuedInvoices: number;
  outstandingBalance: DecimalString;
  appointments: AppointmentSummary[];
  recentRecords: DashboardReleasedRecord[];
  recentPrescriptions: DashboardReleasedPrescription[];
}
/** Bounded, read-only operational summaries; record-level data stays in its domain API. */
export type OperationalDashboardRole = Extract<Role,
  'SUPER_ADMIN' | 'HOSPITAL_ADMIN' | 'LAB_TECHNICIAN' | 'PHARMACIST' | 'ACCOUNTANT'>;
export interface OperationalDashboardRow {
  id: Id;
  hospitalId: Id;
  label: string;
  detail: string;
  status: string;
  at: IsoDateTime | null;
  amount: DecimalString | null;
  balance: DecimalString | null;
  quantity: number | null;
  capacity: number | null;
}
export interface OperationalDashboardGroup {
  total: number;
  rows: OperationalDashboardRow[];
}
export interface OperationalDashboard extends Omit<CareDashboardContext, 'hospitalId'> {
  role: OperationalDashboardRole;
  hospitalId: Id | null;
  counts: Record<string, number>;
  amounts: Record<string, DecimalString>;
  groups: Record<string, OperationalDashboardGroup>;
  trend: { date: string; count: number }[];
}
export type CoreDashboard =
  SchedulingDashboard | NurseDashboard | PatientDashboard | OperationalDashboard;
