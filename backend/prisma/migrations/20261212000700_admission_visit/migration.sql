-- Historical allocations without a known visit are retained, never guessed/backfilled.
BEGIN;
ALTER TABLE "BedAllocation" ADD COLUMN "appointmentId" UUID;
ALTER TABLE "BedAllocation" ADD CONSTRAINT "BedAllocation_appointment_fkey" FOREIGN KEY ("hospitalId", "appointmentId", "patientId") REFERENCES "Appointment"("hospitalId", "id", "patientId") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "BedAllocation_visit_idx" ON "BedAllocation"("hospitalId", "appointmentId");
-- Only a linked, open encounter confers live ward care. This function does not grant a role.
CREATE FUNCTION medcore_has_ward_care(h uuid, p uuid, n uuid, visit uuid DEFAULT NULL) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT 1 FROM "BedAllocation" a
    JOIN "Bed" b ON b."hospitalId"=a."hospitalId" AND b."id"=a."bedId" AND b."active"
    JOIN "Room" r ON r."hospitalId"=b."hospitalId" AND r."id"=b."roomId" AND r."active"
    JOIN "Ward" w ON w."hospitalId"=r."hospitalId" AND w."id"=r."wardId" AND w."active"
    JOIN "WardNurseAssignment" na ON na."hospitalId"=w."hospitalId" AND na."wardId"=w."id" AND na."nurseId"=n
    JOIN "Appointment" ap ON ap."hospitalId"=a."hospitalId" AND ap."id"=a."appointmentId" AND ap."patientId"=a."patientId"
    WHERE a."hospitalId"=h AND a."patientId"=p AND a."dischargedAt" IS NULL AND a."admittedAt"<=statement_timestamp()::timestamptz(3)
      AND ap."status"='IN_PROGRESS' AND ap."deletedAt" IS NULL AND (visit IS NULL OR ap."id"=visit)
  );
$$;
CREATE FUNCTION medcore_allocation_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Allocation history cannot be deleted' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    -- Unlinked historical/import fixtures remain nonbillable and confer no ward care.
    IF NEW."appointmentId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "Appointment" a JOIN "MedicalRecord" m ON m."hospitalId"=a."hospitalId" AND m."appointmentId"=a."id" AND m."patientId"=a."patientId" AND m."doctorId"=a."doctorId"
      JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p."id"=a."patientId" AND p."deletedAt" IS NULL
      WHERE a."hospitalId"=NEW."hospitalId" AND a."id"=NEW."appointmentId" AND a."patientId"=NEW."patientId" AND a."status"='IN_PROGRESS' AND a."deletedAt" IS NULL AND m."releasedAt" IS NULL
    ) THEN RAISE EXCEPTION 'Allocation requires an open encounter' USING ERRCODE='23514'; END IF;
    IF NEW."appointmentId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "Bed" b JOIN "Room" r ON r."hospitalId"=b."hospitalId" AND r."id"=b."roomId" AND r."active"
      JOIN "Ward" w ON w."hospitalId"=r."hospitalId" AND w."id"=r."wardId" AND w."active"
      JOIN "WardNurseAssignment" n ON n."hospitalId"=w."hospitalId" AND n."wardId"=w."id" AND n."nurseId"=NEW."admittedById"
      JOIN "User" u ON u."id"=n."nurseId" AND u."roleCode"='NURSE'
      WHERE b."hospitalId"=NEW."hospitalId" AND b."id"=NEW."bedId" AND b."active" AND r."chargePerDay"=NEW."chargePerDay"
    ) THEN RAISE EXCEPTION 'Allocation requires assigned ward and current room charge' USING ERRCODE='23514'; END IF;
    IF NEW."appointmentId" IS NOT NULL AND (NEW."dischargedAt" IS NOT NULL OR NEW."dischargedById" IS NOT NULL) THEN RAISE EXCEPTION 'New admission must be open' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW."id",NEW."hospitalId",NEW."patientId",NEW."bedId",NEW."appointmentId",NEW."admittedAt",NEW."admittedById",NEW."chargePerDay",NEW."createdAt") IS DISTINCT FROM ROW(OLD."id",OLD."hospitalId",OLD."patientId",OLD."bedId",OLD."appointmentId",OLD."admittedAt",OLD."admittedById",OLD."chargePerDay",OLD."createdAt")
    OR OLD."dischargedAt" IS NOT NULL OR NEW."dischargedAt" IS NULL OR NEW."dischargedById" IS NULL THEN
    RAISE EXCEPTION 'Allocation history is immutable except first discharge' USING ERRCODE='23514';
  END IF;
  IF NEW."appointmentId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "Bed" b JOIN "Room" r ON r."hospitalId"=b."hospitalId" AND r."id"=b."roomId"
    JOIN "WardNurseAssignment" n ON n."hospitalId"=r."hospitalId" AND n."wardId"=r."wardId" AND n."nurseId"=NEW."dischargedById"
    JOIN "User" u ON u."id"=n."nurseId" AND u."roleCode"='NURSE'
    WHERE b."hospitalId"=NEW."hospitalId" AND b."id"=NEW."bedId"
  ) THEN RAISE EXCEPTION 'Discharge requires assigned ward nurse' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_allocation_history BEFORE INSERT OR UPDATE OR DELETE ON "BedAllocation" FOR EACH ROW EXECUTE FUNCTION medcore_allocation_history();
COMMIT;
