-- 0047: parents hear when their child's leave is decided (launch fix, ATT-5).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Expand only. When the class teacher approves or declines a student's leave request, the child's guardians get a bell
-- item and a push (shared/notifications.ts notice.studentLeaveApproved / notice.studentLeaveDeclined, pushed with
-- message purpose student_leave). The release before this one never writes any of these values. Built from the
-- constraints themselves, as 0031 and 0044 did, so nothing another migration added is dropped.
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
    RAISE EXCEPTION '0047: could not read the values of notifications_title_key_check from %', v_def;
  END IF;
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || ARRAY['notice.studentLeaveApproved', 'notice.studentLeaveDeclined']) AS t(v)) x;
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
    RAISE EXCEPTION '0047: could not read the values of message_log_purpose_check from %', v_def;
  END IF;
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || ARRAY['student_leave']) AS t(v)) x;
  ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
  EXECUTE format(
    'ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (purpose IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;
END
$$;
