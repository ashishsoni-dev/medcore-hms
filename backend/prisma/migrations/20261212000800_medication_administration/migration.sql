BEGIN;
-- Existing medication entries are preserved. New entries must belong to an open encounter and live nurse care.
CREATE FUNCTION medcore_medication_administration_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."keyVersion"<>1 OR length(btrim(NEW."medicineName")) NOT BETWEEN 1 AND 160 OR length(btrim(NEW."dose")) NOT BETWEEN 1 AND 120 OR NEW."administeredAt">NEW."createdAt" OR NEW."createdAt">clock_timestamp()::timestamptz(3) THEN
    RAISE EXCEPTION 'Invalid medication administration' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM "MedicalRecord" r
    JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId"
    JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId"
    JOIN "HospitalMembership" m ON m."hospitalId"=r."hospitalId" AND m."userId"=NEW."administeredById"
    JOIN "User" u ON u."id"=m."userId" AND u."roleCode"='NURSE' AND u."active" AND u."emailVerifiedAt" IS NOT NULL
    WHERE r."hospitalId"=NEW."hospitalId" AND r."id"=NEW."medicalRecordId" AND a."status"='IN_PROGRESS' AND a."deletedAt" IS NULL AND r."releasedAt" IS NULL AND p."deletedAt" IS NULL AND NEW."administeredAt">=r."createdAt"
    AND (EXISTS(SELECT 1 FROM "PatientCareAssignment" c WHERE c."hospitalId"=r."hospitalId" AND c."patientId"=r."patientId" AND c."staffId"=NEW."administeredById" AND c."startsAt"<=clock_timestamp() AND (c."endsAt" IS NULL OR c."endsAt">clock_timestamp())) OR medcore_has_ward_care(r."hospitalId",r."patientId",NEW."administeredById",r."appointmentId"))
    FOR UPDATE OF r,a,p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Medication documentation requires current nurse care and an open encounter' USING ERRCODE='23514'; END IF;
  IF NEW."prescriptionItemId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "PrescriptionItem" i JOIN "Prescription" s ON s."hospitalId"=i."hospitalId" AND s."id"=i."prescriptionId"
    WHERE i."hospitalId"=NEW."hospitalId" AND i."id"=NEW."prescriptionItemId" AND s."medicalRecordId"=NEW."medicalRecordId" AND s."signedAt" IS NOT NULL AND s."signedAt"<=NEW."administeredAt"
  ) THEN RAISE EXCEPTION 'Medication reference must belong to the signed encounter prescription' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_medication_administration_open BEFORE INSERT ON "MedicationAdministration" FOR EACH ROW EXECUTE FUNCTION medcore_medication_administration_open();
COMMIT;
