-- 0045: Admissions field visits, Phase 4 clean-up (native app Phase 5a, lane C; reviews A2 m4 and m7).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Expand only. A visit a switched-off person sent (captured before their "Admissions visits" switch went off, so it is
-- accepted) now carries the flag 'after_switch_off', so the office sees it on the visit, not only in the audit log. The
-- release before this one never writes the value. The other values are read from the constraint itself, as 0044 did,
-- so nothing another migration added is dropped.
SET LOCAL ROLE migrator;
SET lock_timeout = '5s';

DO $$
DECLARE
  v_name text;
  v_def text;
  v_values text[];
  v_list text;
BEGIN
  SELECT c.conname, pg_get_constraintdef(c.oid) INTO STRICT v_name, v_def
    FROM pg_constraint c
   WHERE c.conrelid = 'admission_visits'::regclass AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%flags%late_upload%';
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('late_upload' = ANY (v_values)) THEN
    RAISE EXCEPTION '0045: could not read the values of % from %', v_name, v_def;
  END IF;
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || ARRAY['after_switch_off']) AS t(v)) x;
  EXECUTE format('ALTER TABLE admission_visits DROP CONSTRAINT %I', v_name);
  EXECUTE format(
    'ALTER TABLE admission_visits ADD CONSTRAINT admission_visits_flags_check CHECK (flags <@ ARRAY[%s]::text[]) NOT VALID',
    v_list
  );
  ALTER TABLE admission_visits VALIDATE CONSTRAINT admission_visits_flags_check;
END
$$;

-- Review A2 m7: anonymising a family (src/admissions/retention.ts) keeps its note rows, so counts stay right, and
-- clears their text instead of deleting them. The API never reads an anonymised lead's notes, so the release before
-- this one is unaffected by a NULL body. The length check still holds for every note that has text.
ALTER TABLE admission_lead_notes ALTER COLUMN body DROP NOT NULL;
GRANT UPDATE (body) ON admission_lead_notes TO app_user;
