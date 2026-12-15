BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "User" ADD CONSTRAINT "User_email_normalized" CHECK ("email" = lower(btrim("email")) AND length("email") > 0);

ALTER TABLE "AuthChallenge" ADD CONSTRAINT "AuthChallenge_attempts_nonnegative" CHECK ("attempts" >= 0);

ALTER TABLE "Department" ADD CONSTRAINT "Department_fee_nonnegative" CHECK ("consultationFee" >= 0);

ALTER TABLE "Doctor" ADD CONSTRAINT "Doctor_fee_nonnegative" CHECK ("consultationFee" >= 0);

ALTER TABLE "PatientCareAssignment" ADD CONSTRAINT "PatientCareAssignment_valid_interval" CHECK ("endsAt" IS NULL OR "endsAt" > "startsAt");

ALTER TABLE "MedicationHistory" ADD CONSTRAINT "MedicationHistory_valid_dates" CHECK ("endedOn" IS NULL OR "startedOn" IS NULL OR "endedOn" >= "startedOn");

ALTER TABLE "MedicationHistory" ADD CONSTRAINT "MedicationHistory_key_version_positive" CHECK ("keyVersion" > 0);

ALTER TABLE "DoctorAvailability" ADD CONSTRAINT "DoctorAvailability_valid_minutes" CHECK ("weekday" BETWEEN 0 AND 6 AND "startMinute" >= 0 AND "endMinute" <= 1440 AND "startMinute" < "endMinute" AND "slotMinutes" > 0 AND "slotMinutes" <= "endMinute" - "startMinute");

ALTER TABLE "AvailabilityException" ADD CONSTRAINT "AvailabilityException_valid_minutes" CHECK (("startMinute" IS NULL AND "endMinute" IS NULL) OR ("startMinute" IS NOT NULL AND "endMinute" IS NOT NULL AND "startMinute" >= 0 AND "endMinute" <= 1440 AND "startMinute" < "endMinute"));

ALTER TABLE "AppointmentSlot" ADD CONSTRAINT "AppointmentSlot_valid_interval" CHECK ("startsAt" < "endsAt" AND "version" >= 0);

ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_valid_interval" CHECK ("startsAt" < "endsAt" AND "version" >= 0);

ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_slot_required" CHECK ("emergency" OR "slotId" IS NOT NULL);

ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_key_version_positive" CHECK ("keyVersion" > 0);

ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_valid_metadata" CHECK ("sizeBytes" > 0 AND "sizeBytes" <= 20971520 AND "sha256" ~ '^[0-9a-fA-F]{64}$');

ALTER TABLE "Room" ADD CONSTRAINT "Room_charge_nonnegative" CHECK ("chargePerDay" >= 0);

ALTER TABLE "BedAllocation" ADD CONSTRAINT "BedAllocation_valid_interval" CHECK (("dischargedAt" IS NULL OR "dischargedAt" > "admittedAt") AND "chargePerDay" >= 0);

ALTER TABLE "Medicine" ADD CONSTRAINT "Medicine_reorder_nonnegative" CHECK ("reorderLevel" >= 0);

ALTER TABLE "MedicineBatch" ADD CONSTRAINT "MedicineBatch_valid_stock" CHECK ("quantity" >= 0 AND "unitCost" >= 0 AND "mrp" >= 0 AND "expiresOn" > "manufacturedOn");

ALTER TABLE "PrescriptionItem" ADD CONSTRAINT "PrescriptionItem_duration_positive" CHECK ("durationDays" > 0);

ALTER TABLE "PrescriptionItem" ADD CONSTRAINT "PrescriptionItem_key_version_positive" CHECK ("keyVersion" > 0);

ALTER TABLE "DispenseItem" ADD CONSTRAINT "DispenseItem_valid_amount" CHECK ("quantity" > 0 AND "unitPrice" >= 0);

ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_nonzero_delta" CHECK ("quantityDelta" <> 0);

ALTER TABLE "LabTest" ADD CONSTRAINT "LabTest_charge_nonnegative" CHECK ("charge" >= 0);

ALTER TABLE "LabOrderTest" ADD CONSTRAINT "LabOrderTest_charge_nonnegative" CHECK ("charge" >= 0);

ALTER TABLE "LabReferenceRange" ADD CONSTRAINT "LabReferenceRange_valid_range" CHECK (("lower" IS NULL OR "upper" IS NULL OR "lower" <= "upper") AND ("minAgeYears" IS NULL OR "minAgeYears" >= 0) AND ("maxAgeYears" IS NULL OR "maxAgeYears" >= 0) AND ("minAgeYears" IS NULL OR "maxAgeYears" IS NULL OR "minAgeYears" <= "maxAgeYears"));

ALTER TABLE "LabResult" ADD CONSTRAINT "LabResult_revision_positive" CHECK ("revision" > 0);

ALTER TABLE "LabResult" ADD CONSTRAINT "LabResult_result_present" CHECK ("valueCiphertext" IS NOT NULL OR "attachmentId" IS NOT NULL);

ALTER TABLE "LabResult" ADD CONSTRAINT "LabResult_key_version_positive" CHECK ("keyVersion" > 0);

ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_total_nonnegative" CHECK ("total" >= 0);

ALTER TABLE "InvoiceItem" ADD CONSTRAINT "InvoiceItem_valid_amount" CHECK ("quantity" > 0 AND "unitPrice" >= 0 AND "amount" = "quantity" * "unitPrice");

ALTER TABLE "Payment" ADD CONSTRAINT "Payment_amount_positive" CHECK ("amount" > 0);

ALTER TABLE "InsuranceClaim" ADD CONSTRAINT "InsuranceClaim_valid_amount" CHECK ("requestedAmount" >= 0 AND ("approvedAmount" IS NULL OR ("approvedAmount" >= 0 AND "approvedAmount" <= "requestedAmount")));

ALTER TABLE "InsuranceClaim" ADD CONSTRAINT "InsuranceClaim_key_version_positive" CHECK ("keyVersion" > 0);

ALTER TABLE "HospitalSubscription" ADD CONSTRAINT "HospitalSubscription_valid_period" CHECK ("periodEnd" >= "periodStart" AND "amount" >= 0);

ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_attempts_nonnegative" CHECK ("attempts" >= 0);

ALTER TABLE "Allergy" ADD CONSTRAINT "Allergy_key_version_positive" CHECK ("keyVersion" > 0);

ALTER TABLE "FamilyHistory" ADD CONSTRAINT "FamilyHistory_key_version_positive" CHECK ("keyVersion" > 0);

ALTER TABLE "ClinicalNote" ADD CONSTRAINT "ClinicalNote_key_version_positive" CHECK ("keyVersion" > 0);

ALTER TABLE "MedicationAdministration" ADD CONSTRAINT "MedicationAdministration_key_version_positive" CHECK ("keyVersion" > 0);

ALTER TABLE "LabApproval" ADD CONSTRAINT "LabApproval_key_version_positive" CHECK ("keyVersion" > 0);

CREATE UNIQUE INDEX "Address_one_primary_hospital" ON "Address" ("hospitalId") WHERE "kind" = 'HOSPITAL';

ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_doctor_no_overlap"
  EXCLUDE USING gist ("hospitalId" WITH =, "doctorId" WITH =, tstzrange("startsAt", "endsAt", '[)') WITH &&)
  WHERE ("deletedAt" IS NULL AND "status" NOT IN ('CANCELLED', 'NO_SHOW'));
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_patient_no_overlap"
  EXCLUDE USING gist ("hospitalId" WITH =, "patientId" WITH =, tstzrange("startsAt", "endsAt", '[)') WITH &&)
  WHERE ("deletedAt" IS NULL AND "status" NOT IN ('CANCELLED', 'NO_SHOW'));
ALTER TABLE "BedAllocation" ADD CONSTRAINT "BedAllocation_bed_no_overlap"
  EXCLUDE USING gist ("hospitalId" WITH =, "bedId" WITH =, tstzrange("admittedAt", "dischargedAt", '[)') WITH &&);
ALTER TABLE "BedAllocation" ADD CONSTRAINT "BedAllocation_patient_no_overlap"
  EXCLUDE USING gist ("hospitalId" WITH =, "patientId" WITH =, tstzrange("admittedAt", "dischargedAt", '[)') WITH &&);

-- Each non-platform user must have exactly one hospital membership at commit.
CREATE FUNCTION medcore_check_identity_scope() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE uid uuid; code "RoleCode"; membership_count integer; allow_lab boolean;
BEGIN
  IF TG_TABLE_NAME = 'User' THEN
    uid := NEW."id";
  ELSIF TG_OP = 'DELETE' THEN
    uid := OLD."userId";
  ELSE
    uid := NEW."userId";
  END IF;
  SELECT "roleCode" INTO code FROM "User" WHERE "id" = uid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT count(*) INTO membership_count FROM "HospitalMembership" WHERE "userId" = uid;
  IF (code = 'SUPER_ADMIN' AND membership_count <> 0) OR (code <> 'SUPER_ADMIN' AND membership_count <> 1) THEN
    RAISE EXCEPTION 'Invalid user hospital membership' USING ERRCODE = '23514';
  END IF;
  SELECT "labApprovalAllowed" INTO allow_lab FROM "HospitalMembership" WHERE "userId" = uid;
  IF allow_lab IS TRUE AND code <> 'LAB_TECHNICIAN' THEN
    RAISE EXCEPTION 'Lab approval requires laboratory role' USING ERRCODE = '23514';
  END IF;
  IF code <> 'DOCTOR' AND EXISTS (SELECT 1 FROM "Doctor" WHERE "userId" = uid) THEN
    RAISE EXCEPTION 'Doctor profile requires doctor role' USING ERRCODE = '23514';
  END IF;
  IF code <> 'PATIENT' AND EXISTS (SELECT 1 FROM "PatientAccount" WHERE "userId" = uid) THEN
    RAISE EXCEPTION 'Patient account requires patient role' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER medcore_identity_user AFTER INSERT OR UPDATE ON "User"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION medcore_check_identity_scope();
CREATE CONSTRAINT TRIGGER medcore_identity_membership AFTER INSERT OR UPDATE OR DELETE ON "HospitalMembership"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION medcore_check_identity_scope();
CREATE CONSTRAINT TRIGGER medcore_identity_doctor AFTER INSERT OR UPDATE ON "Doctor"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION medcore_check_identity_scope();
CREATE CONSTRAINT TRIGGER medcore_identity_patient AFTER INSERT OR UPDATE ON "PatientAccount"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION medcore_check_identity_scope();

CREATE FUNCTION medcore_immutable_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."hospitalId" IS DISTINCT FROM OLD."hospitalId" THEN
    RAISE EXCEPTION 'Hospital scope cannot change' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION medcore_immutable_membership_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."userId" IS DISTINCT FROM OLD."userId" THEN
    RAISE EXCEPTION 'Membership user cannot change' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_membership_user BEFORE UPDATE ON "HospitalMembership"
  FOR EACH ROW EXECUTE FUNCTION medcore_immutable_membership_user();

CREATE FUNCTION medcore_check_notification_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'Notification' THEN
    IF NEW."hospitalId" IS NULL THEN
      IF NOT EXISTS (SELECT 1 FROM "User" WHERE "id" = NEW."userId" AND "roleCode" = 'SUPER_ADMIN') THEN
        RAISE EXCEPTION 'Platform notification requires platform user' USING ERRCODE = '23514';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM "HospitalMembership" WHERE "hospitalId" = NEW."hospitalId" AND "userId" = NEW."userId") THEN
      RAISE EXCEPTION 'Notification recipient outside hospital' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NOT EXISTS (SELECT 1 FROM "Notification" WHERE "id" = NEW."notificationId" AND "hospitalId" IS NOT DISTINCT FROM NEW."hospitalId") THEN
      RAISE EXCEPTION 'Notification delivery scope mismatch' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_notification_scope BEFORE INSERT OR UPDATE ON "Notification"
  FOR EACH ROW EXECUTE FUNCTION medcore_check_notification_scope();
CREATE TRIGGER medcore_delivery_scope BEFORE INSERT OR UPDATE ON "NotificationDelivery"
  FOR EACH ROW EXECUTE FUNCTION medcore_check_notification_scope();

CREATE FUNCTION medcore_check_appointment_slot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."slotId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "AppointmentSlot" WHERE "id" = NEW."slotId" AND "hospitalId" = NEW."hospitalId"
      AND "doctorId" = NEW."doctorId" AND "departmentId" = NEW."departmentId"
      AND "startsAt" = NEW."startsAt" AND "endsAt" = NEW."endsAt"
  ) THEN
    RAISE EXCEPTION 'Appointment interval must match its slot' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_appointment_slot BEFORE INSERT OR UPDATE OF "slotId", "startsAt", "endsAt", "doctorId", "departmentId" ON "Appointment"
  FOR EACH ROW EXECUTE FUNCTION medcore_check_appointment_slot();
CREATE FUNCTION medcore_protect_slot_interval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."startsAt", NEW."endsAt") IS DISTINCT FROM (OLD."startsAt", OLD."endsAt") THEN
    RAISE EXCEPTION 'Create a new slot instead of changing its interval' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_slot_interval BEFORE UPDATE ON "AppointmentSlot" FOR EACH ROW EXECUTE FUNCTION medcore_protect_slot_interval();

CREATE FUNCTION medcore_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Append-only history cannot be changed' USING ERRCODE = '23514';
END;
$$;
CREATE FUNCTION medcore_protect_medical_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Medical records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF (NEW."id", NEW."hospitalId", NEW."patientId", NEW."doctorId", NEW."appointmentId", NEW."createdAt") IS DISTINCT FROM
     (OLD."id", OLD."hospitalId", OLD."patientId", OLD."doctorId", OLD."appointmentId", OLD."createdAt")
     OR (OLD."releasedAt" IS NOT NULL AND NEW."releasedAt" IS DISTINCT FROM OLD."releasedAt") THEN
    RAISE EXCEPTION 'Medical record history cannot be rewritten' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_medical_record BEFORE UPDATE OR DELETE ON "MedicalRecord" FOR EACH ROW EXECUTE FUNCTION medcore_protect_medical_record();


CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "ClinicalNote" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();

CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "Vitals" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();

CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "MedicationAdministration" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();

CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "MedicalRecordAttachment" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();

CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "LabResult" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();

CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "LabApproval" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();

CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();

CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "StockMovement" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "HospitalMembership" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Address" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Department" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "StaffDepartment" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Doctor" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "DoctorDepartment" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Patient" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "PatientAccount" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "PatientCareAssignment" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Allergy" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "MedicationHistory" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Vaccination" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "FamilyHistory" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "DoctorAvailability" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "AvailabilityException" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "AppointmentSlot" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Appointment" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Attachment" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "MedicalRecord" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "ClinicalNote" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Vitals" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "MedicalRecordAttachment" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "MedicationAdministration" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Ward" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Room" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Bed" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "BedAllocation" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Medicine" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Supplier" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "MedicineBatch" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Prescription" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "PrescriptionItem" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Dispense" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "DispenseItem" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "StockMovement" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "LabTest" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "LabReferenceRange" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "LabOrder" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "LabOrderTest" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "LabResult" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "LabApproval" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "LabOrderAttachment" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Invoice" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "InvoiceItem" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Payment" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "PaymentEvent" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "InsuranceClaim" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "InsuranceClaimAttachment" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "HospitalSubscription" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "Notification" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "NotificationDelivery" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

COMMIT;
