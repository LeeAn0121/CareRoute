BEGIN;

CREATE TABLE public.shared_visit_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 150),
  visit_date date NOT NULL CHECK (isfinite(visit_date)),
  scheduled_start text CHECK (scheduled_start COLLATE "C" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  scheduled_end text CHECK (scheduled_end IS NULL OR (
    scheduled_start IS NOT NULL AND scheduled_end COLLATE "C" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND scheduled_end COLLATE "C" > scheduled_start COLLATE "C"
  )),
  status text NOT NULL CHECK (status IN ('planned', 'in_progress', 'completed', 'missed', 'cancelled')),
  version integer NOT NULL DEFAULT 0
);
CREATE INDEX shared_visit_schedules_owner_date_idx ON public.shared_visit_schedules (owner_id, visit_date, id);
ALTER TABLE public.shared_visit_schedules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shared_visit_schedules FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.shared_visit_schedules TO authenticated;
CREATE POLICY shared_visit_schedules_read ON public.shared_visit_schedules FOR SELECT TO authenticated
  USING (owner_id = (SELECT auth.uid()) AND (SELECT public.is_verified_google_user()));

CREATE OR REPLACE FUNCTION public.redeem_schedule_share(p_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  normalized text;
  share schedule_sharing_private.shares%ROWTYPE;
  unavailable constant jsonb := '{"error":"unavailable"}';
BEGIN
  IF public.is_verified_google_user() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Verified Google sign-in required' USING ERRCODE = '42501';
  END IF;
  IF p_code IS NULL OR length(p_code) > 32 OR p_code COLLATE "C" !~ '^[A-Za-z0-9[:space:]-]+$' THEN
    RETURN unavailable;
  END IF;
  normalized := upper(regexp_replace(p_code COLLATE "C", '[[:space:]-]', '', 'g'));
  IF length(normalized) <> 12 OR normalized COLLATE "C" !~ '^[2-9A-HJ-NP-Z]{12}$' THEN
    RETURN unavailable;
  END IF;
  IF NOT schedule_sharing_private.take_quota('redeem', 20) THEN
    RETURN '{"error":"rate_limited"}'::jsonb;
  END IF;
  PERFORM schedule_sharing_private.prune_expired();

  SELECT s.* INTO share
  FROM schedule_sharing_private.shares s
  WHERE s.code_hash = extensions.digest(normalized, 'sha256') AND s.sender_id <> auth.uid()
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN unavailable;
  END IF;

  -- Check the wall clock after acquiring the lock. A waiting caller must
  -- never redeem an expired share, even if its request started in time.
  DELETE FROM schedule_sharing_private.shares WHERE code_hash = share.code_hash;
  IF share.expires_at <= clock_timestamp() THEN
    RETURN unavailable;
  END IF;
  INSERT INTO public.shared_visit_schedules(owner_id, name, visit_date, scheduled_start, scheduled_end, status)
  SELECT auth.uid(), row->>'name', (share.snapshot->>'dateKey')::date,
    nullif(row->>'startTime', ''), nullif(row->>'endTime', ''), row->>'status'
  FROM jsonb_array_elements(share.snapshot->'rows') AS items(row);

  RETURN share.snapshot;
END;
$$;

CREATE FUNCTION public.mutate_shared_visit_schedule(
  p_id uuid, p_expected_version integer, p_action text,
  p_start_time text DEFAULT NULL, p_end_time text DEFAULT NULL
) RETURNS public.shared_visit_schedules
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  visit public.shared_visit_schedules;
  today date := (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date;
BEGIN
  IF public.is_verified_google_user() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Verified Google sign-in required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO visit FROM public.shared_visit_schedules
  WHERE id = p_id AND owner_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Visit unavailable' USING ERRCODE = '42501';
  END IF;
  IF visit.version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'Visit version changed' USING ERRCODE = '40001';
  END IF;
  IF p_action = 'delete' THEN
    DELETE FROM public.shared_visit_schedules WHERE id = visit.id;
    RETURN visit;
  END IF;
  IF p_action = 'time' AND visit.status <> 'cancelled' THEN
    UPDATE public.shared_visit_schedules
    SET scheduled_start = p_start_time, scheduled_end = p_end_time, version = visit.version + 1
    WHERE id = visit.id RETURNING * INTO visit;
    RETURN visit;
  END IF;
  IF NOT coalesce(
    (p_action = 'start' AND visit.status = 'planned' AND visit.visit_date = today)
    OR (p_action = 'complete' AND visit.status = 'in_progress' AND visit.visit_date <= today)
    OR (p_action = 'cancel' AND visit.status IN ('planned', 'in_progress')), false
  ) THEN
    RAISE EXCEPTION 'Invalid visit action' USING ERRCODE = '22023';
  END IF;
  UPDATE public.shared_visit_schedules
  SET status = CASE p_action WHEN 'start' THEN 'in_progress' WHEN 'complete' THEN 'completed' ELSE 'cancelled' END,
    version = visit.version + 1
  WHERE id = visit.id RETURNING * INTO visit;
  RETURN visit;
END;
$$;

REVOKE ALL ON FUNCTION public.mutate_shared_visit_schedule(uuid,integer,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mutate_shared_visit_schedule(uuid,integer,text,text,text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
