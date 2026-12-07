BEGIN;

-- False keeps the recipient's legacy schedule defaults. True with NULL times
-- explicitly schedules this date without a time.
ALTER TABLE public.visit_sessions
  ADD COLUMN has_schedule_time boolean NOT NULL DEFAULT false,
  ADD COLUMN scheduled_start text,
  ADD COLUMN scheduled_end text,
  ADD CONSTRAINT visit_sessions_schedule_time_check CHECK (
    (scheduled_start IS NULL OR (
      has_schedule_time AND scheduled_start COLLATE "C" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    ))
    AND (scheduled_end IS NULL OR (
      scheduled_start IS NOT NULL
      AND scheduled_end COLLATE "C" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      AND scheduled_end COLLATE "C" > scheduled_start COLLATE "C"
    ))
  );

CREATE FUNCTION public.save_visit_schedule(
  p_recipient_id uuid,
  p_visit_date date,
  p_start_time text,
  p_end_time text,
  p_expected_version integer
) RETURNS public.visit_sessions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  recipient_owner uuid;
  session public.visit_sessions;
  previous jsonb;
BEGIN
  -- Match the transition's lock order. Apply the RLS owner predicate even for
  -- privileged callers, including its live verified-account check.
  SELECT owner_id INTO recipient_owner
  FROM public.recipients WHERE id = p_recipient_id FOR UPDATE;
  IF NOT FOUND OR public.can_access_owner(recipient_owner) IS NOT TRUE THEN
    RAISE EXCEPTION 'Recipient access denied' USING ERRCODE = '42501';
  END IF;

  IF p_visit_date IS NULL OR NOT isfinite(p_visit_date)
     OR p_expected_version IS NULL OR p_expected_version < 0 THEN
    RAISE EXCEPTION 'Invalid schedule arguments' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO session FROM public.visit_sessions
  WHERE recipient_id = p_recipient_id AND visit_date = p_visit_date FOR UPDATE;
  IF FOUND AND public.can_access_owner(session.owner_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Session access denied' USING ERRCODE = '42501';
  END IF;
  IF coalesce(session.version, 0) <> p_expected_version THEN
    RAISE EXCEPTION 'Stale visit session version: expected %, actual %',
      p_expected_version, coalesce(session.version, 0) USING ERRCODE = '40001';
  END IF;

  IF session.id IS NULL OR session.status = 'cancelled' THEN
    session := public.transition_visit_session(
      p_recipient_id, p_visit_date, 'planned', session.memo,
      p_expected_version => p_expected_version
    );
  END IF;

  previous := to_jsonb(session);
  UPDATE public.visit_sessions
  SET scheduled_start = p_start_time, scheduled_end = p_end_time,
      has_schedule_time = true, version = session.version + 1,
      updated_at = statement_timestamp()
  WHERE id = session.id
  RETURNING * INTO session;

  -- The existing audit trigger assigns the session owner and authenticated actor.
  INSERT INTO public.visit_session_events(
    session_id, reason, from_status, to_status, before_state, after_state, request_id
  ) VALUES (
    session.id, '일정 시간 변경', session.status, session.status,
    previous, to_jsonb(session), gen_random_uuid()
  );
  RETURN session;
END;
$$;

REVOKE ALL ON FUNCTION public.save_visit_schedule(uuid,date,text,text,integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_visit_schedule(uuid,date,text,text,integer)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
