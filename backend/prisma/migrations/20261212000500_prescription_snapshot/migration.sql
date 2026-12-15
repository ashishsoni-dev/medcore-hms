BEGIN;
-- Earlier signed rows cannot be truthfully reconstructed from mutable current profiles/catalogues.
ALTER TABLE "Prescription" ADD COLUMN "snapshotCiphertext" BYTEA;

CREATE FUNCTION medcore_prescription_snapshot_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item_count integer; distinct_medicines integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."signedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Signed prescription is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  ELSIF TG_OP = 'INSERT' THEN
    -- Items are staged only inside the issuance transaction, before signing.
    IF NEW."signedAt" IS NOT NULL OR NEW."snapshotCiphertext" IS NOT NULL OR NEW."signatureAttachmentId" IS NULL THEN
      RAISE EXCEPTION 'Stage prescription items before signing' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."signedAt" IS NOT NULL THEN
    IF ROW(NEW."id",NEW."hospitalId",NEW."medicalRecordId",NEW."signatureAttachmentId",NEW."issuedAt",NEW."signedAt",NEW."snapshotCiphertext",NEW."createdAt") IS DISTINCT FROM ROW(OLD."id",OLD."hospitalId",OLD."medicalRecordId",OLD."signatureAttachmentId",OLD."issuedAt",OLD."signedAt",OLD."snapshotCiphertext",OLD."createdAt") THEN
      RAISE EXCEPTION 'Signed prescription snapshot is immutable' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."signedAt" IS NOT NULL THEN
    SELECT count(*)::int,count(DISTINCT "medicineId")::int INTO item_count,distinct_medicines FROM "PrescriptionItem" WHERE "hospitalId"=NEW."hospitalId" AND "prescriptionId"=NEW."id";
    IF NEW."snapshotCiphertext" IS NULL OR NEW."signatureAttachmentId" IS NULL OR NEW."signedAt"<>NEW."issuedAt" OR item_count NOT BETWEEN 1 AND 12 OR distinct_medicines<>item_count THEN
      RAISE EXCEPTION 'Signed prescription requires snapshot, signature and distinct items' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."snapshotCiphertext" IS NOT NULL THEN
    RAISE EXCEPTION 'Unsigned prescription cannot have a signed snapshot' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_prescription_snapshot BEFORE INSERT OR UPDATE OR DELETE ON "Prescription" FOR EACH ROW EXECUTE FUNCTION medcore_prescription_snapshot_guard();

CREATE FUNCTION medcore_prescription_issue_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Prescription" s WHERE s."hospitalId"=NEW."hospitalId" AND s."id"=NEW."id" AND s."signedAt" IS NOT NULL AND s."snapshotCiphertext" IS NOT NULL) THEN
    RAISE EXCEPTION 'Prescription issuance must finalize in one transaction' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER medcore_prescription_issue_complete AFTER INSERT ON "Prescription" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION medcore_prescription_issue_complete();

CREATE FUNCTION medcore_prescription_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE signed_at timestamptz;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT s."signedAt" INTO signed_at FROM "Prescription" s WHERE s."hospitalId"=NEW."hospitalId" AND s."id"=NEW."prescriptionId" FOR UPDATE;
    IF signed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot add items to a signed prescription' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM "Prescription" s WHERE s."hospitalId"=OLD."hospitalId" AND s."id"=OLD."prescriptionId" AND s."signedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'Signed prescription items are immutable' USING ERRCODE = '23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_prescription_item_immutable BEFORE INSERT OR UPDATE OR DELETE ON "PrescriptionItem" FOR EACH ROW EXECUTE FUNCTION medcore_prescription_item_guard();
COMMIT;
