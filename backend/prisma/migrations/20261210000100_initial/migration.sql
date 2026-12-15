BEGIN;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "RoleCode" AS ENUM ('SUPER_ADMIN', 'HOSPITAL_ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST', 'LAB_TECHNICIAN', 'PHARMACIST', 'ACCOUNTANT', 'PATIENT');

-- CreateEnum
CREATE TYPE "HospitalStatus" AS ENUM ('PENDING', 'VERIFIED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "AddressKind" AS ENUM ('HOSPITAL', 'PATIENT', 'SUPPLIER');

-- CreateEnum
CREATE TYPE "AppointmentStatus" AS ENUM ('PENDING', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW');

-- CreateEnum
CREATE TYPE "LabStatus" AS ENUM ('ORDERED', 'SAMPLE_COLLECTED', 'PROCESSING', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "MedicineForm" AS ENUM ('TABLET', 'CAPSULE', 'SYRUP', 'INJECTION', 'TOPICAL');

-- CreateEnum
CREATE TYPE "DosageFrequency" AS ENUM ('OD', 'BD', 'TDS', 'QID', 'SOS');

-- CreateEnum
CREATE TYPE "PrescriptionStatus" AS ENUM ('PENDING', 'VERIFIED', 'FULFILLED');

-- CreateEnum
CREATE TYPE "InvoiceSource" AS ENUM ('CONSULTATION', 'LAB', 'PHARMACY', 'ROOM');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'STRIPE', 'RAZORPAY');

-- CreateEnum
CREATE TYPE "InsuranceStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ChallengePurpose" AS ENUM ('EMAIL_VERIFICATION', 'PHONE_VERIFICATION', 'PASSWORD_RESET', 'STAFF_INVITATION');

-- CreateEnum
CREATE TYPE "DeliveryChannel" AS ENUM ('IN_APP', 'EMAIL', 'SMS');

-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'UNAVAILABLE');

-- CreateEnum
CREATE TYPE "AttachmentStatus" AS ENUM ('PENDING', 'AVAILABLE', 'REJECTED');

-- CreateEnum
CREATE TYPE "StockReason" AS ENUM ('RECEIPT', 'DISPENSE', 'ADJUSTMENT', 'QUARANTINE', 'RETURN');

-- CreateEnum
CREATE TYPE "AuthProvider" AS ENUM ('GOOGLE');

-- CreateTable
CREATE TABLE "Role" (
    "code" "RoleCode" NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "Hospital" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "status" "HospitalStatus" NOT NULL DEFAULT 'PENDING',
    "timeZone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "verifiedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "verifiedById" UUID,

    CONSTRAINT "Hospital_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "passwordHash" TEXT,
    "roleCode" "RoleCode" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "emailVerifiedAt" TIMESTAMPTZ(3),
    "phoneVerifiedAt" TIMESTAMPTZ(3),
    "lastLoginAt" TIMESTAMPTZ(3),
    "passwordChangedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HospitalMembership" (
    "hospitalId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "labApprovalAllowed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "HospitalMembership_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "Address" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "kind" "AddressKind" NOT NULL,
    "line1" TEXT NOT NULL,
    "line2" TEXT,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "postalCode" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Address_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Department" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "consultationFee" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Department_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffDepartment" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "userId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,

    CONSTRAINT "StaffDepartment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Doctor" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "specialisation" TEXT NOT NULL,
    "licenseNumber" TEXT,
    "consultationFee" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "userId" UUID NOT NULL,
    "signatureAttachmentId" UUID,

    CONSTRAINT "Doctor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DoctorDepartment" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "doctorId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,

    CONSTRAINT "DoctorDepartment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthIdentity" (
    "id" UUID NOT NULL,
    "provider" "AuthProvider" NOT NULL,
    "providerSubject" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "userId" UUID NOT NULL,

    CONSTRAINT "AuthIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthSession" (
    "id" UUID NOT NULL,
    "deviceId" TEXT NOT NULL,
    "familyId" UUID NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMPTZ(3),
    "reuseDetectedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "userId" UUID NOT NULL,

    CONSTRAINT "AuthSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthChallenge" (
    "id" UUID NOT NULL,
    "purpose" "ChallengePurpose" NOT NULL,
    "secretDigest" TEXT NOT NULL,
    "contactDigest" TEXT,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID NOT NULL,

    CONSTRAINT "AuthChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Patient" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientNumber" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "dateOfBirth" DATE NOT NULL,
    "sex" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "emergencyContactName" TEXT,
    "emergencyContactPhone" TEXT,
    "emergencyContactRelationship" TEXT,
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "addressId" UUID,

    CONSTRAINT "Patient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientAccount" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "patientId" UUID NOT NULL,
    "userId" UUID NOT NULL,

    CONSTRAINT "PatientAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientCareAssignment" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "patientId" UUID NOT NULL,
    "staffId" UUID NOT NULL,

    CONSTRAINT "PatientCareAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Allergy" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "substance" TEXT NOT NULL,
    "reactionCiphertext" BYTEA NOT NULL,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "patientId" UUID NOT NULL,

    CONSTRAINT "Allergy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MedicationHistory" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "detailsCiphertext" BYTEA NOT NULL,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "startedOn" DATE,
    "endedOn" DATE,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "patientId" UUID NOT NULL,

    CONSTRAINT "MedicationHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Vaccination" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "vaccine" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "batchNumber" TEXT,
    "nextDueDate" DATE,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "patientId" UUID NOT NULL,

    CONSTRAINT "Vaccination_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyHistory" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "conditionCiphertext" BYTEA NOT NULL,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "relative" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "patientId" UUID NOT NULL,

    CONSTRAINT "FamilyHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DoctorAvailability" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "weekday" INTEGER NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "endMinute" INTEGER NOT NULL,
    "slotMinutes" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "doctorId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,

    CONSTRAINT "DoctorAvailability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AvailabilityException" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "unavailable" BOOLEAN NOT NULL DEFAULT true,
    "startMinute" INTEGER,
    "endMinute" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "doctorId" UUID NOT NULL,

    CONSTRAINT "AvailabilityException_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppointmentSlot" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "doctorId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,

    CONSTRAINT "AppointmentSlot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Appointment" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "status" "AppointmentStatus" NOT NULL DEFAULT 'PENDING',
    "emergency" BOOLEAN NOT NULL DEFAULT false,
    "emergencyReasonCiphertext" BYTEA,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "doctorId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    "createdById" UUID,
    "slotId" UUID,

    CONSTRAINT "Appointment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Attachment" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "storageKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "status" "AttachmentStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "uploadedById" UUID,

    CONSTRAINT "Attachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MedicalRecord" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "releasedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "patientId" UUID NOT NULL,
    "doctorId" UUID NOT NULL,
    "appointmentId" UUID NOT NULL,

    CONSTRAINT "MedicalRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClinicalNote" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "chiefComplaintCiphertext" BYTEA,
    "symptomsCiphertext" BYTEA,
    "differentialDiagnosisCiphertext" BYTEA,
    "confirmedDiagnosisCiphertext" BYTEA,
    "icd10CodeCiphertext" BYTEA,
    "treatmentPlanCiphertext" BYTEA,
    "instructionsCiphertext" BYTEA,
    "noteCiphertext" BYTEA,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "medicalRecordId" UUID NOT NULL,
    "authorId" UUID NOT NULL,

    CONSTRAINT "ClinicalNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Vitals" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "systolic" INTEGER,
    "diastolic" INTEGER,
    "pulse" INTEGER,
    "temperatureC" DECIMAL(5,2),
    "spo2" DECIMAL(5,2),
    "heightCm" DECIMAL(6,2),
    "weightKg" DECIMAL(6,2),
    "bmi" DECIMAL(6,2),
    "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "medicalRecordId" UUID NOT NULL,
    "recordedById" UUID NOT NULL,

    CONSTRAINT "Vitals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MedicalRecordAttachment" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "medicalRecordId" UUID NOT NULL,
    "attachmentId" UUID NOT NULL,

    CONSTRAINT "MedicalRecordAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MedicationAdministration" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "medicineName" TEXT NOT NULL,
    "dose" TEXT NOT NULL,
    "administeredAt" TIMESTAMPTZ(3) NOT NULL,
    "noteCiphertext" BYTEA,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "medicalRecordId" UUID NOT NULL,
    "administeredById" UUID NOT NULL,
    "prescriptionItemId" UUID,

    CONSTRAINT "MedicationAdministration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Ward" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Ward_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Room" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "chargePerDay" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "wardId" UUID NOT NULL,

    CONSTRAINT "Room_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Bed" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "roomId" UUID NOT NULL,

    CONSTRAINT "Bed_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BedAllocation" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "admittedAt" TIMESTAMPTZ(3) NOT NULL,
    "dischargedAt" TIMESTAMPTZ(3),
    "chargePerDay" DECIMAL(14,2) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "bedId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "admittedById" UUID NOT NULL,
    "dischargedById" UUID,

    CONSTRAINT "BedAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Medicine" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "form" "MedicineForm" NOT NULL,
    "category" TEXT NOT NULL,
    "strength" TEXT,
    "reorderLevel" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Medicine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Supplier" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "addressId" UUID,

    CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MedicineBatch" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "batchNumber" TEXT NOT NULL,
    "manufacturedOn" DATE NOT NULL,
    "expiresOn" DATE NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "quantity" INTEGER NOT NULL,
    "unitCost" DECIMAL(14,2) NOT NULL,
    "mrp" DECIMAL(14,2) NOT NULL,
    "quarantined" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "medicineId" UUID NOT NULL,
    "supplierId" UUID,

    CONSTRAINT "MedicineBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Prescription" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fulfillmentStatus" "PrescriptionStatus" NOT NULL DEFAULT 'PENDING',
    "signedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "medicalRecordId" UUID NOT NULL,
    "signatureAttachmentId" UUID,
    "pdfAttachmentId" UUID,

    CONSTRAINT "Prescription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrescriptionItem" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "form" "MedicineForm" NOT NULL,
    "dosage" TEXT NOT NULL,
    "frequency" "DosageFrequency" NOT NULL,
    "durationDays" INTEGER NOT NULL,
    "instructionsCiphertext" BYTEA,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "prescriptionId" UUID NOT NULL,
    "medicineId" UUID NOT NULL,

    CONSTRAINT "PrescriptionItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Dispense" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "verifiedAt" TIMESTAMPTZ(3),
    "fulfilledAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "prescriptionId" UUID NOT NULL,
    "pharmacistId" UUID NOT NULL,

    CONSTRAINT "Dispense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DispenseItem" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispenseId" UUID NOT NULL,
    "prescriptionItemId" UUID NOT NULL,
    "batchId" UUID NOT NULL,

    CONSTRAINT "DispenseItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockMovement" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "quantityDelta" INTEGER NOT NULL,
    "reason" "StockReason" NOT NULL,
    "reference" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "batchId" UUID NOT NULL,
    "dispenseItemId" UUID,
    "actorId" UUID,

    CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabTest" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "charge" DECIMAL(14,2) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LabTest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabReferenceRange" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "unit" TEXT NOT NULL,
    "lower" DECIMAL(12,4),
    "upper" DECIMAL(12,4),
    "sex" TEXT,
    "minAgeYears" INTEGER,
    "maxAgeYears" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "testId" UUID NOT NULL,

    CONSTRAINT "LabReferenceRange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabOrder" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "status" "LabStatus" NOT NULL DEFAULT 'ORDERED',
    "sampleCollectedAt" TIMESTAMPTZ(3),
    "approvedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "medicalRecordId" UUID NOT NULL,
    "collectedById" UUID,

    CONSTRAINT "LabOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabOrderTest" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "charge" DECIMAL(14,2) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "orderId" UUID NOT NULL,
    "testId" UUID NOT NULL,

    CONSTRAINT "LabOrderTest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabResult" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "valueCiphertext" BYTEA,
    "unit" TEXT,
    "abnormal" BOOLEAN,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "orderTestId" UUID NOT NULL,
    "attachmentId" UUID,
    "recordedById" UUID NOT NULL,

    CONSTRAINT "LabResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabApproval" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "approved" BOOLEAN NOT NULL,
    "reasonCiphertext" BYTEA,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "orderId" UUID NOT NULL,
    "reviewedById" UUID NOT NULL,

    CONSTRAINT "LabApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabOrderAttachment" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "orderId" UUID NOT NULL,
    "attachmentId" UUID NOT NULL,

    CONSTRAINT "LabOrderAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'DRAFT',
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "issuedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "patientId" UUID NOT NULL,
    "appointmentId" UUID NOT NULL,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceItem" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "source" "InvoiceSource" NOT NULL,
    "sourceId" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "invoiceId" UUID NOT NULL,

    CONSTRAINT "InvoiceItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "amount" DECIMAL(14,2) NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "providerReference" TEXT,
    "confirmedAt" TIMESTAMPTZ(3),
    "reconciledAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "invoiceId" UUID NOT NULL,
    "recordedById" UUID,
    "reconciledById" UUID,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentEvent" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "provider" "PaymentMethod" NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "processedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paymentId" UUID NOT NULL,

    CONSTRAINT "PaymentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InsuranceClaim" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "policyNumberCiphertext" BYTEA NOT NULL,
    "requestedAmount" DECIMAL(14,2) NOT NULL,
    "approvedAmount" DECIMAL(14,2),
    "status" "InsuranceStatus" NOT NULL DEFAULT 'DRAFT',
    "tpaReference" TEXT,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "invoiceId" UUID NOT NULL,

    CONSTRAINT "InsuranceClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InsuranceClaimAttachment" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimId" UUID NOT NULL,
    "attachmentId" UUID NOT NULL,

    CONSTRAINT "InsuranceClaimAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HospitalSubscription" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'INACTIVE',
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "HospitalSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" UUID NOT NULL,
    "hospitalId" UUID,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "linkedEntityType" TEXT,
    "linkedEntityId" UUID,
    "readAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID NOT NULL,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationDelivery" (
    "id" UUID NOT NULL,
    "hospitalId" UUID,
    "channel" "DeliveryChannel" NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "providerReference" TEXT,
    "sentAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "notificationId" UUID NOT NULL,

    CONSTRAINT "NotificationDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "hospitalId" UUID,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "ipAddress" TEXT,
    "requestId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" UUID,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Role_name_key" ON "Role"("name");

-- CreateIndex
CREATE INDEX "Hospital_status_name_idx" ON "Hospital"("status", "name");

-- CreateIndex
CREATE INDEX "Hospital_verifiedById_idx" ON "Hospital"("verifiedById");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_roleCode_active_idx" ON "User"("roleCode", "active");

-- CreateIndex
CREATE UNIQUE INDEX "HospitalMembership_hospitalId_userId_key" ON "HospitalMembership"("hospitalId", "userId");

-- CreateIndex
CREATE INDEX "Address_hospitalId_kind_idx" ON "Address"("hospitalId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "Address_hospitalId_id_key" ON "Address"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "Department_hospitalId_active_idx" ON "Department"("hospitalId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "Department_hospitalId_id_key" ON "Department"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Department_hospitalId_name_key" ON "Department"("hospitalId", "name");

-- CreateIndex
CREATE INDEX "StaffDepartment_hospitalId_departmentId_idx" ON "StaffDepartment"("hospitalId", "departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "StaffDepartment_hospitalId_id_key" ON "StaffDepartment"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "StaffDepartment_hospitalId_userId_departmentId_key" ON "StaffDepartment"("hospitalId", "userId", "departmentId");

-- CreateIndex
CREATE INDEX "Doctor_hospitalId_deletedAt_active_idx" ON "Doctor"("hospitalId", "deletedAt", "active");

-- CreateIndex
CREATE INDEX "Doctor_hospitalId_signatureAttachmentId_idx" ON "Doctor"("hospitalId", "signatureAttachmentId");

-- CreateIndex
CREATE UNIQUE INDEX "Doctor_hospitalId_id_key" ON "Doctor"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Doctor_hospitalId_userId_key" ON "Doctor"("hospitalId", "userId");

-- CreateIndex
CREATE INDEX "DoctorDepartment_hospitalId_departmentId_idx" ON "DoctorDepartment"("hospitalId", "departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "DoctorDepartment_hospitalId_id_key" ON "DoctorDepartment"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "DoctorDepartment_hospitalId_doctorId_departmentId_key" ON "DoctorDepartment"("hospitalId", "doctorId", "departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthIdentity_provider_providerSubject_key" ON "AuthIdentity"("provider", "providerSubject");

-- CreateIndex
CREATE UNIQUE INDEX "AuthIdentity_userId_provider_key" ON "AuthIdentity"("userId", "provider");

-- CreateIndex
CREATE INDEX "AuthSession_userId_deviceId_revokedAt_idx" ON "AuthSession"("userId", "deviceId", "revokedAt");

-- CreateIndex
CREATE INDEX "AuthSession_expiresAt_idx" ON "AuthSession"("expiresAt");

-- CreateIndex
CREATE INDEX "AuthSession_familyId_idx" ON "AuthSession"("familyId");

-- CreateIndex
CREATE INDEX "AuthChallenge_userId_purpose_expiresAt_idx" ON "AuthChallenge"("userId", "purpose", "expiresAt");

-- CreateIndex
CREATE INDEX "AuthChallenge_expiresAt_idx" ON "AuthChallenge"("expiresAt");

-- CreateIndex
CREATE INDEX "Patient_hospitalId_name_idx" ON "Patient"("hospitalId", "name");

-- CreateIndex
CREATE INDEX "Patient_hospitalId_deletedAt_idx" ON "Patient"("hospitalId", "deletedAt");

-- CreateIndex
CREATE INDEX "Patient_hospitalId_addressId_idx" ON "Patient"("hospitalId", "addressId");

-- CreateIndex
CREATE UNIQUE INDEX "Patient_hospitalId_id_key" ON "Patient"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Patient_hospitalId_patientNumber_key" ON "Patient"("hospitalId", "patientNumber");

-- CreateIndex
CREATE UNIQUE INDEX "PatientAccount_hospitalId_id_key" ON "PatientAccount"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PatientAccount_hospitalId_patientId_key" ON "PatientAccount"("hospitalId", "patientId");

-- CreateIndex
CREATE UNIQUE INDEX "PatientAccount_hospitalId_userId_key" ON "PatientAccount"("hospitalId", "userId");

-- CreateIndex
CREATE INDEX "PatientCareAssignment_hospitalId_patientId_endsAt_idx" ON "PatientCareAssignment"("hospitalId", "patientId", "endsAt");

-- CreateIndex
CREATE INDEX "PatientCareAssignment_hospitalId_staffId_endsAt_idx" ON "PatientCareAssignment"("hospitalId", "staffId", "endsAt");

-- CreateIndex
CREATE UNIQUE INDEX "PatientCareAssignment_hospitalId_id_key" ON "PatientCareAssignment"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "Allergy_hospitalId_patientId_idx" ON "Allergy"("hospitalId", "patientId");

-- CreateIndex
CREATE UNIQUE INDEX "Allergy_hospitalId_id_key" ON "Allergy"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "MedicationHistory_hospitalId_patientId_idx" ON "MedicationHistory"("hospitalId", "patientId");

-- CreateIndex
CREATE UNIQUE INDEX "MedicationHistory_hospitalId_id_key" ON "MedicationHistory"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "Vaccination_hospitalId_patientId_idx" ON "Vaccination"("hospitalId", "patientId");

-- CreateIndex
CREATE UNIQUE INDEX "Vaccination_hospitalId_id_key" ON "Vaccination"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "FamilyHistory_hospitalId_patientId_idx" ON "FamilyHistory"("hospitalId", "patientId");

-- CreateIndex
CREATE UNIQUE INDEX "FamilyHistory_hospitalId_id_key" ON "FamilyHistory"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "DoctorAvailability_hospitalId_doctorId_weekday_idx" ON "DoctorAvailability"("hospitalId", "doctorId", "weekday");

-- CreateIndex
CREATE INDEX "DoctorAvailability_hospitalId_doctorId_departmentId_idx" ON "DoctorAvailability"("hospitalId", "doctorId", "departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "DoctorAvailability_hospitalId_id_key" ON "DoctorAvailability"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "AvailabilityException_hospitalId_doctorId_date_idx" ON "AvailabilityException"("hospitalId", "doctorId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "AvailabilityException_hospitalId_id_key" ON "AvailabilityException"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "AppointmentSlot_hospitalId_doctorId_startsAt_idx" ON "AppointmentSlot"("hospitalId", "doctorId", "startsAt");

-- CreateIndex
CREATE INDEX "AppointmentSlot_hospitalId_doctorId_departmentId_idx" ON "AppointmentSlot"("hospitalId", "doctorId", "departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AppointmentSlot_hospitalId_id_key" ON "AppointmentSlot"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AppointmentSlot_hospitalId_doctorId_startsAt_endsAt_key" ON "AppointmentSlot"("hospitalId", "doctorId", "startsAt", "endsAt");

-- CreateIndex
CREATE UNIQUE INDEX "AppointmentSlot_hospitalId_id_doctorId_departmentId_key" ON "AppointmentSlot"("hospitalId", "id", "doctorId", "departmentId");

-- CreateIndex
CREATE INDEX "Appointment_hospitalId_doctorId_startsAt_idx" ON "Appointment"("hospitalId", "doctorId", "startsAt");

-- CreateIndex
CREATE INDEX "Appointment_hospitalId_patientId_startsAt_idx" ON "Appointment"("hospitalId", "patientId", "startsAt");

-- CreateIndex
CREATE INDEX "Appointment_hospitalId_status_startsAt_idx" ON "Appointment"("hospitalId", "status", "startsAt");

-- CreateIndex
CREATE INDEX "Appointment_hospitalId_startsAt_idx" ON "Appointment"("hospitalId", "startsAt");

-- CreateIndex
CREATE INDEX "Appointment_hospitalId_departmentId_idx" ON "Appointment"("hospitalId", "departmentId");

-- CreateIndex
CREATE INDEX "Appointment_hospitalId_createdById_idx" ON "Appointment"("hospitalId", "createdById");

-- CreateIndex
CREATE INDEX "Appointment_hospitalId_doctorId_departmentId_idx" ON "Appointment"("hospitalId", "doctorId", "departmentId");

-- CreateIndex
CREATE INDEX "Appointment_hospitalId_slotId_doctorId_departmentId_idx" ON "Appointment"("hospitalId", "slotId", "doctorId", "departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "Appointment_hospitalId_id_key" ON "Appointment"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Appointment_hospitalId_id_patientId_doctorId_key" ON "Appointment"("hospitalId", "id", "patientId", "doctorId");

-- CreateIndex
CREATE UNIQUE INDEX "Appointment_hospitalId_id_patientId_key" ON "Appointment"("hospitalId", "id", "patientId");

-- CreateIndex
CREATE UNIQUE INDEX "Attachment_storageKey_key" ON "Attachment"("storageKey");

-- CreateIndex
CREATE INDEX "Attachment_hospitalId_status_idx" ON "Attachment"("hospitalId", "status");

-- CreateIndex
CREATE INDEX "Attachment_hospitalId_uploadedById_idx" ON "Attachment"("hospitalId", "uploadedById");

-- CreateIndex
CREATE UNIQUE INDEX "Attachment_hospitalId_id_key" ON "Attachment"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "MedicalRecord_hospitalId_patientId_createdAt_idx" ON "MedicalRecord"("hospitalId", "patientId", "createdAt");

-- CreateIndex
CREATE INDEX "MedicalRecord_hospitalId_doctorId_createdAt_idx" ON "MedicalRecord"("hospitalId", "doctorId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MedicalRecord_hospitalId_id_key" ON "MedicalRecord"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MedicalRecord_hospitalId_appointmentId_key" ON "MedicalRecord"("hospitalId", "appointmentId");

-- CreateIndex
CREATE UNIQUE INDEX "MedicalRecord_hospitalId_appointmentId_patientId_doctorId_key" ON "MedicalRecord"("hospitalId", "appointmentId", "patientId", "doctorId");

-- CreateIndex
CREATE INDEX "ClinicalNote_hospitalId_medicalRecordId_createdAt_idx" ON "ClinicalNote"("hospitalId", "medicalRecordId", "createdAt");

-- CreateIndex
CREATE INDEX "ClinicalNote_hospitalId_authorId_idx" ON "ClinicalNote"("hospitalId", "authorId");

-- CreateIndex
CREATE UNIQUE INDEX "ClinicalNote_hospitalId_id_key" ON "ClinicalNote"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "Vitals_hospitalId_medicalRecordId_recordedAt_idx" ON "Vitals"("hospitalId", "medicalRecordId", "recordedAt");

-- CreateIndex
CREATE INDEX "Vitals_hospitalId_recordedById_idx" ON "Vitals"("hospitalId", "recordedById");

-- CreateIndex
CREATE UNIQUE INDEX "Vitals_hospitalId_id_key" ON "Vitals"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "MedicalRecordAttachment_hospitalId_attachmentId_idx" ON "MedicalRecordAttachment"("hospitalId", "attachmentId");

-- CreateIndex
CREATE UNIQUE INDEX "MedicalRecordAttachment_hospitalId_id_key" ON "MedicalRecordAttachment"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MedicalRecordAttachment_hospitalId_medicalRecordId_attachme_key" ON "MedicalRecordAttachment"("hospitalId", "medicalRecordId", "attachmentId");

-- CreateIndex
CREATE INDEX "MedicationAdministration_hospitalId_medicalRecordId_adminis_idx" ON "MedicationAdministration"("hospitalId", "medicalRecordId", "administeredAt");

-- CreateIndex
CREATE INDEX "MedicationAdministration_hospitalId_administeredById_idx" ON "MedicationAdministration"("hospitalId", "administeredById");

-- CreateIndex
CREATE INDEX "MedicationAdministration_hospitalId_prescriptionItemId_idx" ON "MedicationAdministration"("hospitalId", "prescriptionItemId");

-- CreateIndex
CREATE UNIQUE INDEX "MedicationAdministration_hospitalId_id_key" ON "MedicationAdministration"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Ward_hospitalId_id_key" ON "Ward"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Ward_hospitalId_name_key" ON "Ward"("hospitalId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Room_hospitalId_id_key" ON "Room"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Room_hospitalId_wardId_name_key" ON "Room"("hospitalId", "wardId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Bed_hospitalId_id_key" ON "Bed"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Bed_hospitalId_roomId_name_key" ON "Bed"("hospitalId", "roomId", "name");

-- CreateIndex
CREATE INDEX "BedAllocation_hospitalId_bedId_dischargedAt_idx" ON "BedAllocation"("hospitalId", "bedId", "dischargedAt");

-- CreateIndex
CREATE INDEX "BedAllocation_hospitalId_patientId_dischargedAt_idx" ON "BedAllocation"("hospitalId", "patientId", "dischargedAt");

-- CreateIndex
CREATE INDEX "BedAllocation_hospitalId_admittedById_idx" ON "BedAllocation"("hospitalId", "admittedById");

-- CreateIndex
CREATE INDEX "BedAllocation_hospitalId_dischargedById_idx" ON "BedAllocation"("hospitalId", "dischargedById");

-- CreateIndex
CREATE UNIQUE INDEX "BedAllocation_hospitalId_id_key" ON "BedAllocation"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "Medicine_hospitalId_name_idx" ON "Medicine"("hospitalId", "name");

-- CreateIndex
CREATE INDEX "Medicine_hospitalId_category_idx" ON "Medicine"("hospitalId", "category");

-- CreateIndex
CREATE UNIQUE INDEX "Medicine_hospitalId_id_key" ON "Medicine"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "Supplier_hospitalId_addressId_idx" ON "Supplier"("hospitalId", "addressId");

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_hospitalId_id_key" ON "Supplier"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_hospitalId_name_key" ON "Supplier"("hospitalId", "name");

-- CreateIndex
CREATE INDEX "MedicineBatch_hospitalId_medicineId_receivedAt_idx" ON "MedicineBatch"("hospitalId", "medicineId", "receivedAt");

-- CreateIndex
CREATE INDEX "MedicineBatch_hospitalId_expiresOn_quarantined_idx" ON "MedicineBatch"("hospitalId", "expiresOn", "quarantined");

-- CreateIndex
CREATE INDEX "MedicineBatch_hospitalId_supplierId_idx" ON "MedicineBatch"("hospitalId", "supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "MedicineBatch_hospitalId_id_key" ON "MedicineBatch"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MedicineBatch_hospitalId_medicineId_batchNumber_key" ON "MedicineBatch"("hospitalId", "medicineId", "batchNumber");

-- CreateIndex
CREATE INDEX "Prescription_hospitalId_fulfillmentStatus_issuedAt_idx" ON "Prescription"("hospitalId", "fulfillmentStatus", "issuedAt");

-- CreateIndex
CREATE INDEX "Prescription_hospitalId_medicalRecordId_idx" ON "Prescription"("hospitalId", "medicalRecordId");

-- CreateIndex
CREATE INDEX "Prescription_hospitalId_signatureAttachmentId_idx" ON "Prescription"("hospitalId", "signatureAttachmentId");

-- CreateIndex
CREATE INDEX "Prescription_hospitalId_pdfAttachmentId_idx" ON "Prescription"("hospitalId", "pdfAttachmentId");

-- CreateIndex
CREATE UNIQUE INDEX "Prescription_hospitalId_id_key" ON "Prescription"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "PrescriptionItem_hospitalId_prescriptionId_idx" ON "PrescriptionItem"("hospitalId", "prescriptionId");

-- CreateIndex
CREATE INDEX "PrescriptionItem_hospitalId_medicineId_idx" ON "PrescriptionItem"("hospitalId", "medicineId");

-- CreateIndex
CREATE UNIQUE INDEX "PrescriptionItem_hospitalId_id_key" ON "PrescriptionItem"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "Dispense_hospitalId_prescriptionId_idx" ON "Dispense"("hospitalId", "prescriptionId");

-- CreateIndex
CREATE INDEX "Dispense_hospitalId_pharmacistId_idx" ON "Dispense"("hospitalId", "pharmacistId");

-- CreateIndex
CREATE UNIQUE INDEX "Dispense_hospitalId_id_key" ON "Dispense"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "DispenseItem_hospitalId_dispenseId_idx" ON "DispenseItem"("hospitalId", "dispenseId");

-- CreateIndex
CREATE INDEX "DispenseItem_hospitalId_prescriptionItemId_idx" ON "DispenseItem"("hospitalId", "prescriptionItemId");

-- CreateIndex
CREATE INDEX "DispenseItem_hospitalId_batchId_idx" ON "DispenseItem"("hospitalId", "batchId");

-- CreateIndex
CREATE UNIQUE INDEX "DispenseItem_hospitalId_id_key" ON "DispenseItem"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "StockMovement_hospitalId_batchId_createdAt_idx" ON "StockMovement"("hospitalId", "batchId", "createdAt");

-- CreateIndex
CREATE INDEX "StockMovement_hospitalId_dispenseItemId_idx" ON "StockMovement"("hospitalId", "dispenseItemId");

-- CreateIndex
CREATE INDEX "StockMovement_hospitalId_actorId_idx" ON "StockMovement"("hospitalId", "actorId");

-- CreateIndex
CREATE UNIQUE INDEX "StockMovement_hospitalId_id_key" ON "StockMovement"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "LabTest_hospitalId_category_idx" ON "LabTest"("hospitalId", "category");

-- CreateIndex
CREATE UNIQUE INDEX "LabTest_hospitalId_id_key" ON "LabTest"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LabTest_hospitalId_name_key" ON "LabTest"("hospitalId", "name");

-- CreateIndex
CREATE INDEX "LabReferenceRange_hospitalId_testId_idx" ON "LabReferenceRange"("hospitalId", "testId");

-- CreateIndex
CREATE UNIQUE INDEX "LabReferenceRange_hospitalId_id_key" ON "LabReferenceRange"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "LabOrder_hospitalId_status_createdAt_idx" ON "LabOrder"("hospitalId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "LabOrder_hospitalId_medicalRecordId_idx" ON "LabOrder"("hospitalId", "medicalRecordId");

-- CreateIndex
CREATE INDEX "LabOrder_hospitalId_collectedById_idx" ON "LabOrder"("hospitalId", "collectedById");

-- CreateIndex
CREATE UNIQUE INDEX "LabOrder_hospitalId_id_key" ON "LabOrder"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "LabOrderTest_hospitalId_testId_idx" ON "LabOrderTest"("hospitalId", "testId");

-- CreateIndex
CREATE UNIQUE INDEX "LabOrderTest_hospitalId_id_key" ON "LabOrderTest"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LabOrderTest_hospitalId_orderId_testId_key" ON "LabOrderTest"("hospitalId", "orderId", "testId");

-- CreateIndex
CREATE INDEX "LabResult_hospitalId_attachmentId_idx" ON "LabResult"("hospitalId", "attachmentId");

-- CreateIndex
CREATE INDEX "LabResult_hospitalId_recordedById_idx" ON "LabResult"("hospitalId", "recordedById");

-- CreateIndex
CREATE UNIQUE INDEX "LabResult_hospitalId_id_key" ON "LabResult"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LabResult_hospitalId_orderTestId_revision_key" ON "LabResult"("hospitalId", "orderTestId", "revision");

-- CreateIndex
CREATE INDEX "LabApproval_hospitalId_orderId_createdAt_idx" ON "LabApproval"("hospitalId", "orderId", "createdAt");

-- CreateIndex
CREATE INDEX "LabApproval_hospitalId_reviewedById_idx" ON "LabApproval"("hospitalId", "reviewedById");

-- CreateIndex
CREATE UNIQUE INDEX "LabApproval_hospitalId_id_key" ON "LabApproval"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "LabOrderAttachment_hospitalId_attachmentId_idx" ON "LabOrderAttachment"("hospitalId", "attachmentId");

-- CreateIndex
CREATE UNIQUE INDEX "LabOrderAttachment_hospitalId_id_key" ON "LabOrderAttachment"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LabOrderAttachment_hospitalId_orderId_attachmentId_key" ON "LabOrderAttachment"("hospitalId", "orderId", "attachmentId");

-- CreateIndex
CREATE INDEX "Invoice_hospitalId_patientId_createdAt_idx" ON "Invoice"("hospitalId", "patientId", "createdAt");

-- CreateIndex
CREATE INDEX "Invoice_hospitalId_status_createdAt_idx" ON "Invoice"("hospitalId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_hospitalId_id_key" ON "Invoice"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_hospitalId_invoiceNumber_key" ON "Invoice"("hospitalId", "invoiceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_hospitalId_appointmentId_key" ON "Invoice"("hospitalId", "appointmentId");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_hospitalId_appointmentId_patientId_key" ON "Invoice"("hospitalId", "appointmentId", "patientId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceItem_hospitalId_id_key" ON "InvoiceItem"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceItem_hospitalId_invoiceId_source_sourceId_key" ON "InvoiceItem"("hospitalId", "invoiceId", "source", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_idempotencyKey_key" ON "Payment"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_providerReference_key" ON "Payment"("providerReference");

-- CreateIndex
CREATE INDEX "Payment_hospitalId_invoiceId_status_idx" ON "Payment"("hospitalId", "invoiceId", "status");

-- CreateIndex
CREATE INDEX "Payment_hospitalId_recordedById_idx" ON "Payment"("hospitalId", "recordedById");

-- CreateIndex
CREATE INDEX "Payment_hospitalId_reconciledById_idx" ON "Payment"("hospitalId", "reconciledById");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_hospitalId_id_key" ON "Payment"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "PaymentEvent_hospitalId_paymentId_idx" ON "PaymentEvent"("hospitalId", "paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentEvent_hospitalId_id_key" ON "PaymentEvent"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentEvent_provider_providerEventId_key" ON "PaymentEvent"("provider", "providerEventId");

-- CreateIndex
CREATE INDEX "InsuranceClaim_hospitalId_status_createdAt_idx" ON "InsuranceClaim"("hospitalId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "InsuranceClaim_hospitalId_invoiceId_idx" ON "InsuranceClaim"("hospitalId", "invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "InsuranceClaim_hospitalId_id_key" ON "InsuranceClaim"("hospitalId", "id");

-- CreateIndex
CREATE INDEX "InsuranceClaimAttachment_hospitalId_attachmentId_idx" ON "InsuranceClaimAttachment"("hospitalId", "attachmentId");

-- CreateIndex
CREATE UNIQUE INDEX "InsuranceClaimAttachment_hospitalId_id_key" ON "InsuranceClaimAttachment"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InsuranceClaimAttachment_hospitalId_claimId_attachmentId_key" ON "InsuranceClaimAttachment"("hospitalId", "claimId", "attachmentId");

-- CreateIndex
CREATE INDEX "HospitalSubscription_hospitalId_status_periodEnd_idx" ON "HospitalSubscription"("hospitalId", "status", "periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "HospitalSubscription_hospitalId_id_key" ON "HospitalSubscription"("hospitalId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "HospitalSubscription_hospitalId_periodStart_key" ON "HospitalSubscription"("hospitalId", "periodStart");

-- CreateIndex
CREATE INDEX "Notification_userId_readAt_createdAt_idx" ON "Notification"("userId", "readAt", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_hospitalId_createdAt_idx" ON "Notification"("hospitalId", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationDelivery_status_updatedAt_idx" ON "NotificationDelivery"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "NotificationDelivery_hospitalId_idx" ON "NotificationDelivery"("hospitalId");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationDelivery_notificationId_channel_key" ON "NotificationDelivery"("notificationId", "channel");

-- CreateIndex
CREATE INDEX "AuditLog_hospitalId_createdAt_idx" ON "AuditLog"("hospitalId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_actorId_createdAt_idx" ON "AuditLog"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_entityType_entityId_createdAt_idx" ON "AuditLog"("entityType", "entityId", "createdAt");

-- AddForeignKey
ALTER TABLE "Hospital" ADD CONSTRAINT "Hospital_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_roleCode_fkey" FOREIGN KEY ("roleCode") REFERENCES "Role"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "HospitalMembership" ADD CONSTRAINT "HospitalMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "HospitalMembership" ADD CONSTRAINT "HospitalMembership_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Address" ADD CONSTRAINT "Address_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Department" ADD CONSTRAINT "Department_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "StaffDepartment" ADD CONSTRAINT "StaffDepartment_hospitalId_userId_fkey" FOREIGN KEY ("hospitalId", "userId") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "StaffDepartment" ADD CONSTRAINT "StaffDepartment_hospitalId_departmentId_fkey" FOREIGN KEY ("hospitalId", "departmentId") REFERENCES "Department"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "StaffDepartment" ADD CONSTRAINT "StaffDepartment_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Doctor" ADD CONSTRAINT "Doctor_hospitalId_userId_fkey" FOREIGN KEY ("hospitalId", "userId") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Doctor" ADD CONSTRAINT "Doctor_hospitalId_signatureAttachmentId_fkey" FOREIGN KEY ("hospitalId", "signatureAttachmentId") REFERENCES "Attachment"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Doctor" ADD CONSTRAINT "Doctor_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DoctorDepartment" ADD CONSTRAINT "DoctorDepartment_hospitalId_doctorId_fkey" FOREIGN KEY ("hospitalId", "doctorId") REFERENCES "Doctor"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DoctorDepartment" ADD CONSTRAINT "DoctorDepartment_hospitalId_departmentId_fkey" FOREIGN KEY ("hospitalId", "departmentId") REFERENCES "Department"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DoctorDepartment" ADD CONSTRAINT "DoctorDepartment_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuthIdentity" ADD CONSTRAINT "AuthIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuthSession" ADD CONSTRAINT "AuthSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuthChallenge" ADD CONSTRAINT "AuthChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Patient" ADD CONSTRAINT "Patient_hospitalId_addressId_fkey" FOREIGN KEY ("hospitalId", "addressId") REFERENCES "Address"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Patient" ADD CONSTRAINT "Patient_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PatientAccount" ADD CONSTRAINT "PatientAccount_hospitalId_patientId_fkey" FOREIGN KEY ("hospitalId", "patientId") REFERENCES "Patient"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PatientAccount" ADD CONSTRAINT "PatientAccount_hospitalId_userId_fkey" FOREIGN KEY ("hospitalId", "userId") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PatientAccount" ADD CONSTRAINT "PatientAccount_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PatientCareAssignment" ADD CONSTRAINT "PatientCareAssignment_hospitalId_patientId_fkey" FOREIGN KEY ("hospitalId", "patientId") REFERENCES "Patient"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PatientCareAssignment" ADD CONSTRAINT "PatientCareAssignment_hospitalId_staffId_fkey" FOREIGN KEY ("hospitalId", "staffId") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PatientCareAssignment" ADD CONSTRAINT "PatientCareAssignment_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Allergy" ADD CONSTRAINT "Allergy_hospitalId_patientId_fkey" FOREIGN KEY ("hospitalId", "patientId") REFERENCES "Patient"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Allergy" ADD CONSTRAINT "Allergy_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicationHistory" ADD CONSTRAINT "MedicationHistory_hospitalId_patientId_fkey" FOREIGN KEY ("hospitalId", "patientId") REFERENCES "Patient"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicationHistory" ADD CONSTRAINT "MedicationHistory_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Vaccination" ADD CONSTRAINT "Vaccination_hospitalId_patientId_fkey" FOREIGN KEY ("hospitalId", "patientId") REFERENCES "Patient"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Vaccination" ADD CONSTRAINT "Vaccination_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "FamilyHistory" ADD CONSTRAINT "FamilyHistory_hospitalId_patientId_fkey" FOREIGN KEY ("hospitalId", "patientId") REFERENCES "Patient"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "FamilyHistory" ADD CONSTRAINT "FamilyHistory_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DoctorAvailability" ADD CONSTRAINT "DoctorAvailability_hospitalId_doctorId_departmentId_fkey" FOREIGN KEY ("hospitalId", "doctorId", "departmentId") REFERENCES "DoctorDepartment"("hospitalId", "doctorId", "departmentId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DoctorAvailability" ADD CONSTRAINT "DoctorAvailability_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AvailabilityException" ADD CONSTRAINT "AvailabilityException_hospitalId_doctorId_fkey" FOREIGN KEY ("hospitalId", "doctorId") REFERENCES "Doctor"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AvailabilityException" ADD CONSTRAINT "AvailabilityException_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AppointmentSlot" ADD CONSTRAINT "AppointmentSlot_hospitalId_doctorId_departmentId_fkey" FOREIGN KEY ("hospitalId", "doctorId", "departmentId") REFERENCES "DoctorDepartment"("hospitalId", "doctorId", "departmentId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AppointmentSlot" ADD CONSTRAINT "AppointmentSlot_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_hospitalId_doctorId_fkey" FOREIGN KEY ("hospitalId", "doctorId") REFERENCES "Doctor"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_hospitalId_patientId_fkey" FOREIGN KEY ("hospitalId", "patientId") REFERENCES "Patient"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_hospitalId_departmentId_fkey" FOREIGN KEY ("hospitalId", "departmentId") REFERENCES "Department"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_hospitalId_createdById_fkey" FOREIGN KEY ("hospitalId", "createdById") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_hospitalId_doctorId_departmentId_fkey" FOREIGN KEY ("hospitalId", "doctorId", "departmentId") REFERENCES "DoctorDepartment"("hospitalId", "doctorId", "departmentId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_hospitalId_slotId_doctorId_departmentId_fkey" FOREIGN KEY ("hospitalId", "slotId", "doctorId", "departmentId") REFERENCES "AppointmentSlot"("hospitalId", "id", "doctorId", "departmentId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_hospitalId_uploadedById_fkey" FOREIGN KEY ("hospitalId", "uploadedById") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicalRecord" ADD CONSTRAINT "MedicalRecord_hospitalId_patientId_fkey" FOREIGN KEY ("hospitalId", "patientId") REFERENCES "Patient"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicalRecord" ADD CONSTRAINT "MedicalRecord_hospitalId_doctorId_fkey" FOREIGN KEY ("hospitalId", "doctorId") REFERENCES "Doctor"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicalRecord" ADD CONSTRAINT "MedicalRecord_hospitalId_appointmentId_patientId_doctorId_fkey" FOREIGN KEY ("hospitalId", "appointmentId", "patientId", "doctorId") REFERENCES "Appointment"("hospitalId", "id", "patientId", "doctorId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicalRecord" ADD CONSTRAINT "MedicalRecord_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClinicalNote" ADD CONSTRAINT "ClinicalNote_hospitalId_medicalRecordId_fkey" FOREIGN KEY ("hospitalId", "medicalRecordId") REFERENCES "MedicalRecord"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClinicalNote" ADD CONSTRAINT "ClinicalNote_hospitalId_authorId_fkey" FOREIGN KEY ("hospitalId", "authorId") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClinicalNote" ADD CONSTRAINT "ClinicalNote_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Vitals" ADD CONSTRAINT "Vitals_hospitalId_medicalRecordId_fkey" FOREIGN KEY ("hospitalId", "medicalRecordId") REFERENCES "MedicalRecord"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Vitals" ADD CONSTRAINT "Vitals_hospitalId_recordedById_fkey" FOREIGN KEY ("hospitalId", "recordedById") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Vitals" ADD CONSTRAINT "Vitals_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicalRecordAttachment" ADD CONSTRAINT "MedicalRecordAttachment_hospitalId_medicalRecordId_fkey" FOREIGN KEY ("hospitalId", "medicalRecordId") REFERENCES "MedicalRecord"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicalRecordAttachment" ADD CONSTRAINT "MedicalRecordAttachment_hospitalId_attachmentId_fkey" FOREIGN KEY ("hospitalId", "attachmentId") REFERENCES "Attachment"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicalRecordAttachment" ADD CONSTRAINT "MedicalRecordAttachment_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicationAdministration" ADD CONSTRAINT "MedicationAdministration_hospitalId_medicalRecordId_fkey" FOREIGN KEY ("hospitalId", "medicalRecordId") REFERENCES "MedicalRecord"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicationAdministration" ADD CONSTRAINT "MedicationAdministration_hospitalId_administeredById_fkey" FOREIGN KEY ("hospitalId", "administeredById") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicationAdministration" ADD CONSTRAINT "MedicationAdministration_hospitalId_prescriptionItemId_fkey" FOREIGN KEY ("hospitalId", "prescriptionItemId") REFERENCES "PrescriptionItem"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicationAdministration" ADD CONSTRAINT "MedicationAdministration_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Ward" ADD CONSTRAINT "Ward_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Room" ADD CONSTRAINT "Room_hospitalId_wardId_fkey" FOREIGN KEY ("hospitalId", "wardId") REFERENCES "Ward"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Room" ADD CONSTRAINT "Room_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Bed" ADD CONSTRAINT "Bed_hospitalId_roomId_fkey" FOREIGN KEY ("hospitalId", "roomId") REFERENCES "Room"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Bed" ADD CONSTRAINT "Bed_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "BedAllocation" ADD CONSTRAINT "BedAllocation_hospitalId_bedId_fkey" FOREIGN KEY ("hospitalId", "bedId") REFERENCES "Bed"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "BedAllocation" ADD CONSTRAINT "BedAllocation_hospitalId_patientId_fkey" FOREIGN KEY ("hospitalId", "patientId") REFERENCES "Patient"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "BedAllocation" ADD CONSTRAINT "BedAllocation_hospitalId_admittedById_fkey" FOREIGN KEY ("hospitalId", "admittedById") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "BedAllocation" ADD CONSTRAINT "BedAllocation_hospitalId_dischargedById_fkey" FOREIGN KEY ("hospitalId", "dischargedById") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "BedAllocation" ADD CONSTRAINT "BedAllocation_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Medicine" ADD CONSTRAINT "Medicine_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Supplier" ADD CONSTRAINT "Supplier_hospitalId_addressId_fkey" FOREIGN KEY ("hospitalId", "addressId") REFERENCES "Address"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Supplier" ADD CONSTRAINT "Supplier_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicineBatch" ADD CONSTRAINT "MedicineBatch_hospitalId_medicineId_fkey" FOREIGN KEY ("hospitalId", "medicineId") REFERENCES "Medicine"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicineBatch" ADD CONSTRAINT "MedicineBatch_hospitalId_supplierId_fkey" FOREIGN KEY ("hospitalId", "supplierId") REFERENCES "Supplier"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MedicineBatch" ADD CONSTRAINT "MedicineBatch_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Prescription" ADD CONSTRAINT "Prescription_hospitalId_medicalRecordId_fkey" FOREIGN KEY ("hospitalId", "medicalRecordId") REFERENCES "MedicalRecord"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Prescription" ADD CONSTRAINT "Prescription_hospitalId_signatureAttachmentId_fkey" FOREIGN KEY ("hospitalId", "signatureAttachmentId") REFERENCES "Attachment"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Prescription" ADD CONSTRAINT "Prescription_hospitalId_pdfAttachmentId_fkey" FOREIGN KEY ("hospitalId", "pdfAttachmentId") REFERENCES "Attachment"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Prescription" ADD CONSTRAINT "Prescription_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PrescriptionItem" ADD CONSTRAINT "PrescriptionItem_hospitalId_prescriptionId_fkey" FOREIGN KEY ("hospitalId", "prescriptionId") REFERENCES "Prescription"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PrescriptionItem" ADD CONSTRAINT "PrescriptionItem_hospitalId_medicineId_fkey" FOREIGN KEY ("hospitalId", "medicineId") REFERENCES "Medicine"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PrescriptionItem" ADD CONSTRAINT "PrescriptionItem_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Dispense" ADD CONSTRAINT "Dispense_hospitalId_prescriptionId_fkey" FOREIGN KEY ("hospitalId", "prescriptionId") REFERENCES "Prescription"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Dispense" ADD CONSTRAINT "Dispense_hospitalId_pharmacistId_fkey" FOREIGN KEY ("hospitalId", "pharmacistId") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Dispense" ADD CONSTRAINT "Dispense_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DispenseItem" ADD CONSTRAINT "DispenseItem_hospitalId_dispenseId_fkey" FOREIGN KEY ("hospitalId", "dispenseId") REFERENCES "Dispense"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DispenseItem" ADD CONSTRAINT "DispenseItem_hospitalId_prescriptionItemId_fkey" FOREIGN KEY ("hospitalId", "prescriptionItemId") REFERENCES "PrescriptionItem"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DispenseItem" ADD CONSTRAINT "DispenseItem_hospitalId_batchId_fkey" FOREIGN KEY ("hospitalId", "batchId") REFERENCES "MedicineBatch"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DispenseItem" ADD CONSTRAINT "DispenseItem_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_hospitalId_batchId_fkey" FOREIGN KEY ("hospitalId", "batchId") REFERENCES "MedicineBatch"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_hospitalId_dispenseItemId_fkey" FOREIGN KEY ("hospitalId", "dispenseItemId") REFERENCES "DispenseItem"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_hospitalId_actorId_fkey" FOREIGN KEY ("hospitalId", "actorId") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabTest" ADD CONSTRAINT "LabTest_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabReferenceRange" ADD CONSTRAINT "LabReferenceRange_hospitalId_testId_fkey" FOREIGN KEY ("hospitalId", "testId") REFERENCES "LabTest"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabReferenceRange" ADD CONSTRAINT "LabReferenceRange_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabOrder" ADD CONSTRAINT "LabOrder_hospitalId_medicalRecordId_fkey" FOREIGN KEY ("hospitalId", "medicalRecordId") REFERENCES "MedicalRecord"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabOrder" ADD CONSTRAINT "LabOrder_hospitalId_collectedById_fkey" FOREIGN KEY ("hospitalId", "collectedById") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabOrder" ADD CONSTRAINT "LabOrder_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabOrderTest" ADD CONSTRAINT "LabOrderTest_hospitalId_orderId_fkey" FOREIGN KEY ("hospitalId", "orderId") REFERENCES "LabOrder"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabOrderTest" ADD CONSTRAINT "LabOrderTest_hospitalId_testId_fkey" FOREIGN KEY ("hospitalId", "testId") REFERENCES "LabTest"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabOrderTest" ADD CONSTRAINT "LabOrderTest_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabResult" ADD CONSTRAINT "LabResult_hospitalId_orderTestId_fkey" FOREIGN KEY ("hospitalId", "orderTestId") REFERENCES "LabOrderTest"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabResult" ADD CONSTRAINT "LabResult_hospitalId_attachmentId_fkey" FOREIGN KEY ("hospitalId", "attachmentId") REFERENCES "Attachment"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabResult" ADD CONSTRAINT "LabResult_hospitalId_recordedById_fkey" FOREIGN KEY ("hospitalId", "recordedById") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabResult" ADD CONSTRAINT "LabResult_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabApproval" ADD CONSTRAINT "LabApproval_hospitalId_orderId_fkey" FOREIGN KEY ("hospitalId", "orderId") REFERENCES "LabOrder"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabApproval" ADD CONSTRAINT "LabApproval_hospitalId_reviewedById_fkey" FOREIGN KEY ("hospitalId", "reviewedById") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabApproval" ADD CONSTRAINT "LabApproval_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabOrderAttachment" ADD CONSTRAINT "LabOrderAttachment_hospitalId_orderId_fkey" FOREIGN KEY ("hospitalId", "orderId") REFERENCES "LabOrder"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabOrderAttachment" ADD CONSTRAINT "LabOrderAttachment_hospitalId_attachmentId_fkey" FOREIGN KEY ("hospitalId", "attachmentId") REFERENCES "Attachment"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LabOrderAttachment" ADD CONSTRAINT "LabOrderAttachment_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_hospitalId_patientId_fkey" FOREIGN KEY ("hospitalId", "patientId") REFERENCES "Patient"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_hospitalId_appointmentId_patientId_fkey" FOREIGN KEY ("hospitalId", "appointmentId", "patientId") REFERENCES "Appointment"("hospitalId", "id", "patientId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InvoiceItem" ADD CONSTRAINT "InvoiceItem_hospitalId_invoiceId_fkey" FOREIGN KEY ("hospitalId", "invoiceId") REFERENCES "Invoice"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InvoiceItem" ADD CONSTRAINT "InvoiceItem_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_hospitalId_invoiceId_fkey" FOREIGN KEY ("hospitalId", "invoiceId") REFERENCES "Invoice"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_hospitalId_recordedById_fkey" FOREIGN KEY ("hospitalId", "recordedById") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_hospitalId_reconciledById_fkey" FOREIGN KEY ("hospitalId", "reconciledById") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PaymentEvent" ADD CONSTRAINT "PaymentEvent_hospitalId_paymentId_fkey" FOREIGN KEY ("hospitalId", "paymentId") REFERENCES "Payment"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PaymentEvent" ADD CONSTRAINT "PaymentEvent_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InsuranceClaim" ADD CONSTRAINT "InsuranceClaim_hospitalId_invoiceId_fkey" FOREIGN KEY ("hospitalId", "invoiceId") REFERENCES "Invoice"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InsuranceClaim" ADD CONSTRAINT "InsuranceClaim_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InsuranceClaimAttachment" ADD CONSTRAINT "InsuranceClaimAttachment_hospitalId_claimId_fkey" FOREIGN KEY ("hospitalId", "claimId") REFERENCES "InsuranceClaim"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InsuranceClaimAttachment" ADD CONSTRAINT "InsuranceClaimAttachment_hospitalId_attachmentId_fkey" FOREIGN KEY ("hospitalId", "attachmentId") REFERENCES "Attachment"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InsuranceClaimAttachment" ADD CONSTRAINT "InsuranceClaimAttachment_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "HospitalSubscription" ADD CONSTRAINT "HospitalSubscription_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

COMMIT;
