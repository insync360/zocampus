-- 0014: web push and the notification centre (Prompt 15; PRD COM-2, ATT-8).
-- Forward-only: never edit this file once merged; add a new numbered migration instead. (0012 and 0013 are taken by
-- parallel branches; the main session renumbers at merge if needed.)
--
-- 1. push_subscriptions: one row per signed-in device that allowed notifications (the browser's PushSubscription:
--    endpoint and keys), for one person at one school, tied to the session it was made in. Signing out deletes the
--    session's rows, and a session that ends any other way (expired, revoked by a password reset) stops receiving at
--    once: the sender only uses rows whose session is still live (src/auth/push-recipients.ts), and the hourly auth
--    cleanup deleting the session deletes its rows (ON DELETE CASCADE). The endpoint is a browser push service's URL
--    only (shared/notifications.ts isPushEndpoint, checked by the API; https here): the server POSTs to it. A device
--    belongs to one person at a time: subscribing again from the same browser moves the row (UNIQUE (school_id,
--    endpoint)). A dead subscription (the push service answers 404 or 410) is deleted when the gateway reports it.
-- 2. notifications: the bell's items, one row per person. The title is a translation key plus values (titleKey /
--    titleVars, shared/notifications.ts NOTIFICATION_KEYS), translated by the reader; params are ids; link is an app
--    path (a CHECK refuses anything that could leave the app). language is the person's language for the push text.
--    dedupe_key makes a job's write idempotent per person (absent alerts: one per student per day). pushed_at: the
--    push for this item has been handed to the gateway (a retried job never sends it twice). Each person sees and
--    marks only their own items: the API filters by the session's user, and a RESTRICTIVE policy does the same
--    whenever the transaction names its actor (jobs, which name none, write for many people).
-- 3. message_log.purpose gets 'absent_alert' (shared/uat.ts MESSAGE_PURPOSES), keeping 0012's 'substitution'.
-- 4. reset_training_sandbox also empties both tables (training.test.ts lists every school table). The seed's reset
--    (server/src/db/seed/load.ts RESET_ORDER) deletes them as app_user through RLS.
SET LOCAL ROLE migrator;

-- ── 1. push_subscriptions ───────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  user_id uuid NOT NULL REFERENCES users (id),
  -- The session the device subscribed in: its end ends the subscription (see above).
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  -- shared/notifications.ts isPushEndpoint: one of the browsers' push services, https, no user info or port.
  endpoint text NOT NULL CHECK (
    endpoint ~* '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|wns2-[a-z0-9-]+\.notify\.windows\.com)/[!-~]*$'
    AND length(endpoint) <= 1024
  ),
  -- base64url, unpadded: the browser's P-256 key (65 bytes) and auth secret (16 bytes).
  p256dh text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{86,88}$'),
  auth text NOT NULL CHECK (auth ~ '^[A-Za-z0-9_-]{22,24}$'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  UNIQUE (school_id, endpoint)
);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (school_id, user_id);
CREATE INDEX push_subscriptions_user_fk_idx ON push_subscriptions (user_id);
CREATE INDEX push_subscriptions_session_idx ON push_subscriptions (session_id);
SELECT enable_school_isolation('push_subscriptions');
GRANT SELECT, INSERT, UPDATE, DELETE ON push_subscriptions TO app_user;
GRANT SELECT ON push_subscriptions TO platform_app;
-- A person's own devices only, whenever the transaction names its actor (listing and unsubscribing do). Saving a
-- subscription runs without an actor: the same browser signing in as someone else takes its row over, which the API
-- allows only when the browser's keys match (src/notifications/store.ts saveSubscription).
CREATE POLICY push_subscriptions_own_select ON push_subscriptions AS RESTRICTIVE FOR SELECT TO app_user
  USING ((SELECT app_actor_id()) IS NULL OR user_id = (SELECT app_actor_id()));
CREATE POLICY push_subscriptions_own_delete ON push_subscriptions AS RESTRICTIVE FOR DELETE TO app_user
  USING ((SELECT app_actor_id()) IS NULL OR user_id = (SELECT app_actor_id()));

-- ── 2. notifications ────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE notifications (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  user_id uuid NOT NULL REFERENCES users (id),
  -- shared/notifications.ts NOTIFICATION_KEYS.
  title_key text NOT NULL CHECK (title_key IN ('notice.absent')),
  title_vars jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(title_vars) = 'object'),
  params jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(params) = 'object'),
  -- An app path: one leading slash and no second slash or backslash (another host), no control characters.
  link text NOT NULL CHECK (
    link ~ '^/([^/\\]|$)' AND link !~ '[[:cntrl:]\\]' AND link !~* '^/[a-z][a-z0-9+.-]*:' AND length(link) <= 512
  ),
  -- The module colour and icon in the bell (shared/modules.ts keys).
  module text NOT NULL CHECK (module ~ '^[a-z]{2,4}$'),
  -- The person's language for the push text (shared/notifications.ts PUSH_LANGUAGES).
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi', 'kn')),
  dedupe_key text CHECK (btrim(dedupe_key) <> '' AND length(dedupe_key) <= 200),
  created_at timestamptz NOT NULL,
  read_at timestamptz,
  pushed_at timestamptz,
  UNIQUE (school_id, id)
);
-- The bell: a person's items, newest first (keyset pages over created_at, id).
CREATE INDEX notifications_user_time_idx ON notifications (school_id, user_id, created_at DESC, id DESC);
-- The unread count.
CREATE INDEX notifications_unread_idx ON notifications (school_id, user_id) WHERE read_at IS NULL;
CREATE UNIQUE INDEX notifications_dedupe_idx ON notifications (school_id, user_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;
CREATE INDEX notifications_user_fk_idx ON notifications (user_id);
SELECT enable_school_isolation('notifications');
-- Read and pushed are the only things that change; the item itself never does.
GRANT SELECT, INSERT, DELETE ON notifications TO app_user;
GRANT UPDATE (read_at, pushed_at) ON notifications TO app_user;
GRANT SELECT ON notifications TO platform_app;
-- A person's own items only, whenever the transaction names its actor (every request does).
CREATE POLICY notifications_own_select ON notifications AS RESTRICTIVE FOR SELECT TO app_user
  USING ((SELECT app_actor_id()) IS NULL OR user_id = (SELECT app_actor_id()));
CREATE POLICY notifications_own_update ON notifications AS RESTRICTIVE FOR UPDATE TO app_user
  USING ((SELECT app_actor_id()) IS NULL OR user_id = (SELECT app_actor_id()))
  WITH CHECK ((SELECT app_actor_id()) IS NULL OR user_id = (SELECT app_actor_id()));

-- ── 3. message_log: the absent alert ────────────────────────────────────────────────────────────────────────────────

ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
-- NOT VALID, then VALIDATE. In one migration transaction the ACCESS EXCLUSIVE lock still lasts through the scan;
-- message_log is young and small, so that is brief. A large table would validate in a later migration.
ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check
  CHECK (purpose IN ('sign_in_code', 'reset_code', 'invite', 'test_message', 'substitution', 'absent_alert')) NOT VALID;
ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;

-- ── 4. reset_training_sandbox: also notifications and push subscriptions ────────────────────────────────────────────

-- 0013's function (0011's, plus 0012's timetable and 0013's attendance deletes) with two more DELETEs (marked below);
-- everything else is unchanged. CREATE OR REPLACE keeps the
-- owner and the grants; the search_path setting is set again at the end.
CREATE OR REPLACE FUNCTION reset_training_sandbox(
  p_school_id uuid, p_platform_user_id uuid, p_request_id text, p_people jsonb, p_now timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_training boolean;
  v_state text;
  v_deleted jsonb := '{}'::jsonb;
  v_counts jsonb;
  n int;
BEGIN
  IF p_platform_user_id IS NULL OR p_now IS NULL OR NOT EXISTS (
    SELECT 1 FROM platform_users u WHERE u.id = p_platform_user_id AND u.disabled_at IS NULL AND u.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'reset_training_sandbox: an enabled platform owner is required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.is_training, s.lifecycle_state INTO v_training, v_state FROM schools s WHERE s.id = p_school_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reset_training_sandbox: no such school' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NOT v_training OR v_state = 'offboarded' THEN
    RAISE EXCEPTION 'reset_training_sandbox: not a training sandbox' USING ERRCODE = 'TS003';
  END IF;
  -- Not while an import is running: its job would write records for people this reset deletes.
  IF EXISTS (SELECT 1 FROM import_batches b WHERE b.school_id = p_school_id
              AND b.status IN ('uploading', 'inspecting', 'validating', 'committing')) THEN
    RAISE EXCEPTION 'reset_training_sandbox: an import is running' USING ERRCODE = 'TS005';
  END IF;

  -- 0014: the bell's items are about the people deleted below, and the devices subscribe again at the next sign-in.
  DELETE FROM notifications WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('notifications', n);
  DELETE FROM push_subscriptions WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('push_subscriptions', n);

  -- Import history goes with the people it created (0010): a batch whose records are deleted here must never be
  -- undone afterwards, so the batch itself goes too.
  DELETE FROM import_records WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('import_records', n);
  DELETE FROM import_rows WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('import_rows', n);
  DELETE FROM import_batches WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('import_batches', n);
  -- The timetable (0012) names the staff deleted below.
  DELETE FROM substitutions WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('substitutions', n);
  DELETE FROM timetable_slots WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('timetable_slots', n);
  DELETE FROM subject_teachers WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('subject_teachers', n);
  -- Attendance (0013) goes with the students it marks: corrections and marks first, then their registers.
  DELETE FROM attendance_corrections WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('attendance_corrections', n);
  DELETE FROM attendance_marks WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('attendance_marks', n);
  DELETE FROM attendance_registers WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('attendance_registers', n);
  DELETE FROM student_notes WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('student_notes', n);
  DELETE FROM student_health WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('student_health', n);
  DELETE FROM student_documents WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('student_documents', n);
  DELETE FROM enrolments WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('enrolments', n);
  DELETE FROM student_guardians WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('student_guardians', n);
  DELETE FROM students WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('students', n);
  DELETE FROM guardians WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('guardians', n);
  DELETE FROM school_setup_steps WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('school_setup_steps', n);

  -- Staff who never signed in go; trainees (a staff row linked to an account) stay with their accepted invites.
  DELETE FROM staff_invites i
   WHERE i.school_id = p_school_id
     AND (i.accepted_at IS NULL OR i.staff_id IN (SELECT st.id FROM staff st WHERE st.school_id = p_school_id AND st.user_id IS NULL));
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_invites', n);
  DELETE FROM staff_documents d
   WHERE d.school_id = p_school_id
     AND d.staff_id IN (SELECT st.id FROM staff st WHERE st.school_id = p_school_id AND st.user_id IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_documents', n);
  UPDATE sections SET class_teacher_id = NULL
   WHERE school_id = p_school_id
     AND class_teacher_id IN (SELECT st.id FROM staff st WHERE st.school_id = p_school_id AND st.user_id IS NULL);
  UPDATE staff SET reporting_to_id = NULL
   WHERE school_id = p_school_id
     AND reporting_to_id IN (SELECT st.id FROM staff st WHERE st.school_id = p_school_id AND st.user_id IS NULL);
  DELETE FROM staff WHERE school_id = p_school_id AND user_id IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff', n);

  v_counts := training_people_insert(p_school_id, p_people);

  INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, before, after, request_id)
  VALUES (gen_random_uuid(), 'platform', 'platform', p_platform_user_id, 'school.training_sandbox_reset', 'school',
          p_school_id, p_school_id, v_deleted, v_counts, left(p_request_id, 128));
  RETURN jsonb_build_object('deleted', v_deleted, 'loaded', v_counts);
END
$$;

DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION reset_training_sandbox(uuid, uuid, text, jsonb, timestamptz) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
END
$$;
REVOKE ALL ON FUNCTION reset_training_sandbox(uuid, uuid, text, jsonb, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reset_training_sandbox(uuid, uuid, text, jsonb, timestamptz) TO platform_app;
