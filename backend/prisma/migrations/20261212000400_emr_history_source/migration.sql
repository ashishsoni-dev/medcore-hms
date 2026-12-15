BEGIN;
CREATE UNIQUE INDEX "MedicalRecord_source_patient_key" ON "MedicalRecord" ("hospitalId", "id", "patientId");
ALTER TABLE "Allergy" ADD COLUMN "medicalRecordId" UUID;
ALTER TABLE "Allergy" ADD CONSTRAINT "Allergy_source_record_fkey" FOREIGN KEY ("hospitalId", "medicalRecordId", "patientId") REFERENCES "MedicalRecord" ("hospitalId", "id", "patientId") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "Allergy_source_record_idx" ON "Allergy" ("hospitalId", "medicalRecordId", "patientId");
CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "Allergy" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();
ALTER TABLE "MedicationHistory" ADD COLUMN "medicalRecordId" UUID;
ALTER TABLE "MedicationHistory" ADD CONSTRAINT "MedicationHistory_source_record_fkey" FOREIGN KEY ("hospitalId", "medicalRecordId", "patientId") REFERENCES "MedicalRecord" ("hospitalId", "id", "patientId") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "MedicationHistory_source_record_idx" ON "MedicationHistory" ("hospitalId", "medicalRecordId", "patientId");
CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "MedicationHistory" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();
ALTER TABLE "Vaccination" ADD COLUMN "medicalRecordId" UUID;
ALTER TABLE "Vaccination" ADD CONSTRAINT "Vaccination_source_record_fkey" FOREIGN KEY ("hospitalId", "medicalRecordId", "patientId") REFERENCES "MedicalRecord" ("hospitalId", "id", "patientId") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "Vaccination_source_record_idx" ON "Vaccination" ("hospitalId", "medicalRecordId", "patientId");
CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "Vaccination" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();
ALTER TABLE "FamilyHistory" ADD COLUMN "medicalRecordId" UUID;
ALTER TABLE "FamilyHistory" ADD CONSTRAINT "FamilyHistory_source_record_fkey" FOREIGN KEY ("hospitalId", "medicalRecordId", "patientId") REFERENCES "MedicalRecord" ("hospitalId", "id", "patientId") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "FamilyHistory_source_record_idx" ON "FamilyHistory" ("hospitalId", "medicalRecordId", "patientId");
CREATE TRIGGER medcore_append_only BEFORE UPDATE OR DELETE ON "FamilyHistory" FOR EACH ROW EXECUTE FUNCTION medcore_append_only();
CREATE FUNCTION medcore_history_source_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "MedicalRecord" r JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId"
    WHERE r."hospitalId"=NEW."hospitalId" AND r."id"=NEW."medicalRecordId" AND r."patientId"=NEW."patientId"
      AND r."releasedAt" IS NULL AND a."deletedAt" IS NULL AND a."status"='IN_PROGRESS'
    FOR UPDATE OF a,r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'History must belong to an open encounter' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_history_source_open BEFORE INSERT ON "Allergy" FOR EACH ROW EXECUTE FUNCTION medcore_history_source_open();
CREATE TRIGGER medcore_history_source_open BEFORE INSERT ON "MedicationHistory" FOR EACH ROW EXECUTE FUNCTION medcore_history_source_open();
CREATE TRIGGER medcore_history_source_open BEFORE INSERT ON "Vaccination" FOR EACH ROW EXECUTE FUNCTION medcore_history_source_open();
CREATE TRIGGER medcore_history_source_open BEFORE INSERT ON "FamilyHistory" FOR EACH ROW EXECUTE FUNCTION medcore_history_source_open();
CREATE FUNCTION medcore_release_completed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."releasedAt" IS NOT NULL THEN
    PERFORM 1 FROM "Appointment" a WHERE a."hospitalId"=NEW."hospitalId" AND a."id"=NEW."appointmentId" AND a."patientId"=NEW."patientId" AND a."doctorId"=NEW."doctorId" AND a."status"='COMPLETED' AND a."deletedAt" IS NULL FOR SHARE;
    IF NOT FOUND OR NEW."releasedAt"<NEW."createdAt" THEN
      RAISE EXCEPTION 'Only completed encounters can be released' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_release_completed BEFORE INSERT OR UPDATE OF "releasedAt" ON "MedicalRecord" FOR EACH ROW EXECUTE FUNCTION medcore_release_completed();
COMMIT;
