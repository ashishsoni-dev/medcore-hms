-- Phase 2 schedules durable reminder intents; Phase 3 dispatches them through BullMQ.
BEGIN;
CREATE TABLE "AppointmentReminder" (
  "hospitalId" UUID NOT NULL,
  "appointmentId" UUID NOT NULL,
  "leadMinutes" INTEGER NOT NULL,
  "scheduleVersion" INTEGER NOT NULL,
  "dueAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "AppointmentReminder_pkey" PRIMARY KEY ("hospitalId", "appointmentId", "leadMinutes"),
  CONSTRAINT "AppointmentReminder_valid" CHECK ("leadMinutes" IN (60,1440) AND "scheduleVersion" >= 0),
  CONSTRAINT "AppointmentReminder_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "AppointmentReminder_hospitalId_appointmentId_fkey" FOREIGN KEY ("hospitalId","appointmentId") REFERENCES "Appointment"("hospitalId","id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "AppointmentReminder_dueAt_idx" ON "AppointmentReminder"("dueAt");
CREATE TRIGGER medcore_immutable_scope BEFORE UPDATE ON "AppointmentReminder" FOR EACH ROW EXECUTE FUNCTION medcore_immutable_scope();

-- Same transaction as the appointment and audit. A status-only confirmation preserves the existing schedule.
-- No secrets, patient identifiers or contact details are copied into the reminder intent.
CREATE FUNCTION public.medcore_sync_appointment_reminders() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."deletedAt" IS NOT NULL OR NEW."emergency" OR NEW."status" NOT IN ('PENDING','CONFIRMED') THEN
    DELETE FROM public."AppointmentReminder" WHERE "hospitalId"=NEW."hospitalId" AND "appointmentId"=NEW."id";
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."deletedAt" IS NULL AND NOT OLD."emergency" AND OLD."status" IN ('PENDING','CONFIRMED') AND OLD."startsAt"=NEW."startsAt" THEN
      RETURN NEW;
    END IF;
  END IF;
  DELETE FROM public."AppointmentReminder" WHERE "hospitalId"=NEW."hospitalId" AND "appointmentId"=NEW."id";
  INSERT INTO public."AppointmentReminder" ("hospitalId","appointmentId","leadMinutes","scheduleVersion","dueAt")
  SELECT NEW."hospitalId",NEW."id",lead.minutes,NEW."version",NEW."startsAt" - lead.minutes * interval '1 minute'
  FROM (VALUES (60),(1440)) AS lead(minutes)
  WHERE NEW."startsAt" - lead.minutes * interval '1 minute' > clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_appointment_reminders AFTER INSERT OR UPDATE OF "startsAt","status","emergency","deletedAt" ON public."Appointment"
FOR EACH ROW EXECUTE FUNCTION public.medcore_sync_appointment_reminders();

-- Backfill only future deadlines for existing open non-emergency bookings. Never send retrospective reminders.
INSERT INTO "AppointmentReminder" ("hospitalId","appointmentId","leadMinutes","scheduleVersion","dueAt")
SELECT a."hospitalId",a."id",lead.minutes,a."version",a."startsAt" - lead.minutes * interval '1 minute'
FROM "Appointment" a CROSS JOIN (VALUES (60),(1440)) AS lead(minutes)
WHERE a."deletedAt" IS NULL AND NOT a."emergency" AND a."status" IN ('PENDING','CONFIRMED')
  AND a."startsAt" - lead.minutes * interval '1 minute' > clock_timestamp();
COMMIT;
