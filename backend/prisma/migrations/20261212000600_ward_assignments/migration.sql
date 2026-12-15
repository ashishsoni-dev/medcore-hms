-- Explicit current ward assignment. Historical changes are retained in AuditLog.
CREATE TABLE "WardNurseAssignment" (
    "hospitalId" UUID NOT NULL,
    "wardId" UUID NOT NULL,
    "nurseId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WardNurseAssignment_pkey" PRIMARY KEY ("hospitalId", "wardId", "nurseId"),
    CONSTRAINT "WardNurseAssignment_ward_fkey" FOREIGN KEY ("hospitalId", "wardId") REFERENCES "Ward"("hospitalId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "WardNurseAssignment_nurse_fkey" FOREIGN KEY ("hospitalId", "nurseId") REFERENCES "HospitalMembership"("hospitalId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "WardNurseAssignment_nurse_idx" ON "WardNurseAssignment"("hospitalId", "nurseId");
CREATE FUNCTION medcore_ward_nurse_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'Ward assignment cannot be updated' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "User" WHERE "id"=NEW."nurseId" AND "roleCode"='NURSE') THEN
        RAISE EXCEPTION 'Ward assignment requires nurse role' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_ward_nurse_role BEFORE INSERT OR UPDATE ON "WardNurseAssignment" FOR EACH ROW EXECUTE FUNCTION medcore_ward_nurse_role();
