BEGIN;
-- Hints are delivered by PostgreSQL only on commit. The payload is a routing
-- tuple, never a message, record ID, amount, contact, token or clinical data.
-- Durable Notification/NotificationDelivery rows remain the source of truth.
CREATE FUNCTION public.medcore_inbox_delivery_hint() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE recipient uuid; tenant uuid;
BEGIN
  IF NEW."channel" <> 'IN_APP' OR NEW."status" <> 'SENT' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."channel" = 'IN_APP' AND OLD."status" = 'SENT' THEN RETURN NEW; END IF;
  END IF;
  SELECT n."userId", n."hospitalId" INTO recipient, tenant
  FROM public."Notification" n WHERE n."id" = NEW."notificationId"
    AND n."hospitalId" IS NOT DISTINCT FROM NEW."hospitalId";
  IF FOUND THEN PERFORM pg_catalog.pg_notify('medcore_inbox_v1', json_build_array(recipient, tenant)::text); END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_inbox_delivery_hint AFTER INSERT OR UPDATE OF "status", "channel" ON public."NotificationDelivery"
FOR EACH ROW EXECUTE FUNCTION public.medcore_inbox_delivery_hint();

CREATE FUNCTION public.medcore_inbox_read_hint() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD."readAt" IS DISTINCT FROM NEW."readAt" AND EXISTS (
    SELECT 1 FROM public."NotificationDelivery" d WHERE d."notificationId" = NEW."id"
      AND d."hospitalId" IS NOT DISTINCT FROM NEW."hospitalId" AND d."channel" = 'IN_APP' AND d."status" = 'SENT'
  ) THEN
    PERFORM pg_catalog.pg_notify('medcore_inbox_v1', json_build_array(NEW."userId", NEW."hospitalId")::text);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER medcore_inbox_read_hint AFTER UPDATE OF "readAt" ON public."Notification"
FOR EACH ROW EXECUTE FUNCTION public.medcore_inbox_read_hint();
COMMIT;
