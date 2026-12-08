-- 0044: Admissions field visits, lane A2 (native app Phase 4; docs/superpowers/specs/2026-12-08-admissions-field-visits-design.md).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Expand only. (1) The office assigning leads tells the new owner, in the bell and on their phone: "New families to visit:
-- N" (shared/notifications.ts notice.admissionsAssigned, pushed with message purpose admissions_assigned). The release
-- before this one never writes either value. Built from the constraints themselves, as 0031 did, so nothing another
-- migration added is dropped. (2) A unique index: one photo belongs to one visit (at the end).
SET LOCAL ROLE migrator;
SET lock_timeout = '5s';

DO $$
DECLARE
  v_def text;
  v_values text[];
  v_list text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
    FROM pg_constraint c
   WHERE c.conname = 'notifications_title_key_check' AND c.conrelid = 'notifications'::regclass;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('notice.absent' = ANY (v_values)) THEN
    RAISE EXCEPTION '0044: could not read the values of notifications_title_key_check from %', v_def;
  END IF;
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || ARRAY['notice.admissionsAssigned']) AS t(v)) x;
  ALTER TABLE notifications DROP CONSTRAINT notifications_title_key_check;
  EXECUTE format(
    'ALTER TABLE notifications ADD CONSTRAINT notifications_title_key_check CHECK (title_key IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE notifications VALIDATE CONSTRAINT notifications_title_key_check;

  SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
    FROM pg_constraint c
   WHERE c.conname = 'message_log_purpose_check' AND c.conrelid = 'message_log'::regclass;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('sign_in_code' = ANY (v_values)) THEN
    RAISE EXCEPTION '0044: could not read the values of message_log_purpose_check from %', v_def;
  END IF;
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || ARRAY['admissions_assigned']) AS t(v)) x;
  ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
  EXECUTE format(
    'ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (purpose IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;
END
$$;

-- One photo, one visit (review m3): the server checks before it inserts, but two visits naming the same upload at once
-- would both pass that check, and retention deleting one visit's photo would take the other's. The table is new in
-- 0043 and small, so a plain (locking) build is fine. school_id leads, as every school index does.
CREATE UNIQUE INDEX admission_visits_photo_uidx ON admission_visits (school_id, photo_key) WHERE photo_key IS NOT NULL;
