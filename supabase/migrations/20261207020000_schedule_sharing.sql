BEGIN;

CREATE SCHEMA schedule_sharing_private;
REVOKE ALL ON SCHEMA schedule_sharing_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE schedule_sharing_private.shares (
  code_hash bytea PRIMARY KEY CHECK (octet_length(code_hash) = 32),
  sender_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  snapshot jsonb NOT NULL
);
CREATE INDEX schedule_shares_expiration_idx ON schedule_sharing_private.shares (expires_at);
CREATE INDEX schedule_shares_sender_idx ON schedule_sharing_private.shares (sender_id);

CREATE TABLE schedule_sharing_private.quotas (
  account_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (operation IN ('create', 'redeem')),
  reset_at timestamptz NOT NULL,
  attempts integer NOT NULL,
  PRIMARY KEY (account_id, operation)
);
ALTER TABLE schedule_sharing_private.shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_sharing_private.quotas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON schedule_sharing_private.shares, schedule_sharing_private.quotas
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION schedule_sharing_private.take_quota(p_operation text, p_limit integer)
RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  checked_at timestamptz := clock_timestamp();
BEGIN
  INSERT INTO schedule_sharing_private.quotas AS q (account_id, operation, reset_at, attempts)
  VALUES (auth.uid(), p_operation, checked_at + interval '2 minutes', 1)
  ON CONFLICT (account_id, operation) DO UPDATE
    SET reset_at = CASE WHEN q.reset_at <= checked_at THEN excluded.reset_at ELSE q.reset_at END,
        attempts = CASE WHEN q.reset_at <= checked_at THEN 1 ELSE q.attempts + 1 END
    WHERE q.reset_at <= checked_at OR q.attempts < p_limit;
  RETURN FOUND;
END;
$$;

-- Reclaim expired snapshots in bounded batches during sharing traffic.
CREATE FUNCTION schedule_sharing_private.prune_expired()
RETURNS void LANGUAGE sql SET search_path = pg_catalog AS $$
  WITH expired AS (
    SELECT code_hash
    FROM schedule_sharing_private.shares
    WHERE expires_at <= statement_timestamp()
    ORDER BY expires_at
    LIMIT 100
    FOR UPDATE SKIP LOCKED
  )
  DELETE FROM schedule_sharing_private.shares s
  USING expired
  WHERE s.code_hash = expired.code_hash;
$$;
REVOKE ALL ON FUNCTION schedule_sharing_private.take_quota(text, integer),
  schedule_sharing_private.prune_expired() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.create_schedule_share(p_date_key text, p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  caller uuid := auth.uid();
  selected_date date;
  today date := (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date;
  iso_date constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
  visit_time constant text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
  uuid_format constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  invalid_selection constant jsonb := '{"error":"invalid_selection"}';
  snapshot_rows jsonb;
  alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  random_bytes bytea;
  raw_code text;
  issued_at timestamptz;
  expires_at timestamptz;
BEGIN
  IF public.is_verified_google_user() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Verified Google sign-in required' USING ERRCODE = '42501';
  END IF;
  IF NOT schedule_sharing_private.take_quota('create', 5) THEN
    RETURN '{"error":"rate_limited"}'::jsonb;
  END IF;
  PERFORM schedule_sharing_private.prune_expired();

  IF p_date_key IS NULL OR length(p_date_key) <> 10 OR p_date_key !~ iso_date
     OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR pg_column_size(p_rows) > 32768 THEN
    RETURN invalid_selection;
  END IF;
  BEGIN
    selected_date := p_date_key::date;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
    RETURN invalid_selection;
  END;
  IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 100 THEN
    RETURN invalid_selection;
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) AS input(row)
    WHERE jsonb_typeof(row) IS DISTINCT FROM 'object'
  ) THEN
    RETURN invalid_selection;
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) AS input(row)
    WHERE row - ARRAY['recipientId', 'startTime', 'endTime'] <> '{}'::jsonb
       OR jsonb_typeof(row->'recipientId') IS DISTINCT FROM 'string'
       OR jsonb_typeof(row->'startTime') IS DISTINCT FROM 'string'
       OR jsonb_typeof(row->'endTime') IS DISTINCT FROM 'string'
       OR length(row->>'recipientId') <> 36 OR row->>'recipientId' !~ uuid_format
       OR (row->>'startTime' <> '' AND (length(row->>'startTime') <> 5 OR row->>'startTime' !~ visit_time))
       OR (row->>'endTime' <> '' AND (
         length(row->>'endTime') <> 5 OR row->>'endTime' !~ visit_time
         OR row->>'startTime' = ''
         OR (row->>'endTime') COLLATE "C" <= (row->>'startTime') COLLATE "C"
       ))
  ) THEN
    RETURN invalid_selection;
  END IF;

  -- Check recipient access even for legacy rows. An existing session overrides
  -- notes/recurrence, including a session with a different owner or a cancellation.
  WITH selected AS (
    SELECT (row->>'recipientId')::uuid AS recipient_id,
      row->>'startTime' AS start_time, row->>'endTime' AS end_time, ordinal
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS input(row, ordinal)
  )
  SELECT jsonb_agg(jsonb_build_object(
    'name', r.name,
    'startTime', selected.start_time,
    'endTime', selected.end_time,
    'status', coalesce(s.status, CASE
      WHEN r.last_completed_key = p_date_key AND selected_date <= today THEN 'completed'
      WHEN selected_date = today AND (r.last_visit_started_at AT TIME ZONE 'Asia/Seoul')::date = today THEN 'in_progress'
      ELSE 'planned'
    END)
  ) ORDER BY selected.ordinal) INTO snapshot_rows
  FROM selected
  JOIN public.recipients r ON r.id = selected.recipient_id
  LEFT JOIN public.visit_sessions s ON s.recipient_id = r.id AND s.visit_date = selected_date
  WHERE public.can_access_owner(r.owner_id) IS TRUE
    AND char_length(r.name) BETWEEN 1 AND 150
    AND (
      (s.id IS NOT NULL AND s.owner_id IS NOT DISTINCT FROM r.owner_id
        AND s.status IN ('planned', 'in_progress', 'completed', 'missed'))
      OR (s.id IS NULL AND (
        EXISTS (
          SELECT 1 FROM string_to_table(r.notes, ',') AS notes(token)
          WHERE regexp_replace(token, '^[[:space:]]+|[[:space:]]+$', '', 'g') = p_date_key
        )
        OR EXISTS (
          SELECT 1 FROM string_to_table(r.recurring_weekdays, ',') AS weekdays(token)
          WHERE regexp_replace(token, '^[[:space:]]+|[[:space:]]+$', '', 'g')
            = extract(dow FROM selected_date)::integer::text
        )
      ))
    )
  HAVING count(*) = jsonb_array_length(p_rows)
    AND count(DISTINCT selected.recipient_id) = count(*);

  IF snapshot_rows IS NULL THEN
    RETURN invalid_selection;
  END IF;

  -- Each of 12 cryptographic bytes contributes 5 unbiased bits (60 bits total).
  LOOP
    random_bytes := extensions.gen_random_bytes(12);
    SELECT string_agg(substr(alphabet, (get_byte(random_bytes, i) & 31) + 1, 1), '' ORDER BY i)
      INTO raw_code FROM generate_series(0, 11) AS bytes(i);

    issued_at := clock_timestamp();
    expires_at := issued_at + interval '2 minutes';
    INSERT INTO schedule_sharing_private.shares (code_hash, sender_id, expires_at, snapshot)
    VALUES (
      extensions.digest(raw_code, 'sha256'), caller, expires_at,
      jsonb_build_object('dateKey', p_date_key, 'rows', snapshot_rows)
    )
    ON CONFLICT (code_hash) DO NOTHING;
    EXIT WHEN FOUND;
  END LOOP;

  RETURN jsonb_build_object('code', raw_code, 'expiresAt', expires_at, 'serverNow', clock_timestamp());
END;
$$;

CREATE FUNCTION public.redeem_schedule_share(p_code text)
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
  RETURN share.snapshot;
END;
$$;

CREATE FUNCTION public.cancel_schedule_share(p_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF public.is_verified_google_user() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Verified Google sign-in required' USING ERRCODE = '42501';
  END IF;
  IF p_code IS NULL OR length(p_code) <> 12 OR p_code COLLATE "C" !~ '^[2-9A-HJ-NP-Z]{12}$' THEN
    RETURN;
  END IF;
  DELETE FROM schedule_sharing_private.shares
  WHERE code_hash = extensions.digest(p_code, 'sha256') AND sender_id = auth.uid();
END;
$$;

REVOKE ALL ON FUNCTION public.create_schedule_share(text, jsonb), public.redeem_schedule_share(text),
  public.cancel_schedule_share(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_schedule_share(text, jsonb), public.redeem_schedule_share(text),
  public.cancel_schedule_share(text) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
