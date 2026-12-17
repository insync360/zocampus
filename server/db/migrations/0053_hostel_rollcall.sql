-- 0053: Hostel, step 3: the night roll call (Dec 2026; docs/superpowers/specs/2026-12-16-hostel-design.md "Night roll
-- call"; shared/hostel-rollcall.ts).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Expand only: the release before this one never reads or writes the new tables or values.
--   1. hostel_rollcalls: one register per building per night (the night is named by its evening's date: before 06:00
--      IST counts as the night before). open while the warden is taking it, submitted once sent (it stays submitted;
--      the warden may change marks until 06:00 the next morning, the admin after that).
--   2. hostel_rollcall_marks: one mark per boarder per roll call: present, absent, on_leave (only the server sets it,
--      from approved student leave) or away_permitted ("Away with permission", with a note). marked_at is when the
--      mark was made: the phone's recorded time for an offline write, so a late sync never replaces a newer mark.
--   3. hostel_rollcall_corrections: the admin's changes to a roll call (one row per boarder changed): who, when, the
--      reason, the mark before and after. Append-only.
--   4. hostel_rollcall_submissions: each write the phone sent, by its clientId (unique per school), so a write resent
--      by the outbox with a new key changes nothing the second time; who sent it, when it was recorded on the phone
--      and when it arrived.
--   5. Rows are deleted only by a reset of a demo, training or draft school (0033's year purge) or, for a boarder's
--      marks and corrections, by the privacy erasure of a student who has left (app.erase_student, as 0052).
--   6. A boarder marked absent: the parents get a bell item and a push (shared/notifications.ts notice.hostelAbsent,
--      message purpose hostel_absent): both CHECKs learn them, built from the constraints themselves as 0047 did.
--   7. The training sandbox's reset deletes the new tables' rows.
SET LOCAL ROLE migrator;

-- See 0040: a lock wait gives up after 5 s (the deploy retries).
SET lock_timeout = '5s';

-- ── 1. Roll calls ───────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE hostel_rollcalls (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  building_id uuid NOT NULL,
  -- The night, by its evening's date (IST).
  night date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'submitted')),
  submitted_by uuid REFERENCES users (id),
  submitted_by_name text CHECK (length(submitted_by_name) BETWEEN 1 AND 200),
  submitted_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  CONSTRAINT hostel_rollcalls_night_key UNIQUE (school_id, building_id, night),
  FOREIGN KEY (school_id, building_id) REFERENCES hostel_buildings (school_id, id),
  CONSTRAINT hostel_rollcalls_submitted CHECK ((status = 'submitted') = (submitted_at IS NOT NULL))
);
CREATE INDEX hostel_rollcalls_night_idx ON hostel_rollcalls (school_id, night);
CREATE INDEX hostel_rollcalls_submitted_by_idx ON hostel_rollcalls (submitted_by) WHERE submitted_by IS NOT NULL;
SELECT enable_school_isolation('hostel_rollcalls');
GRANT SELECT, INSERT ON hostel_rollcalls TO app_user;
GRANT UPDATE (status, submitted_by, submitted_by_name, submitted_at, updated_at) ON hostel_rollcalls TO app_user;
GRANT SELECT ON hostel_rollcalls TO platform_app;

-- Submitted stays submitted: a register is never reopened as a draft.
CREATE FUNCTION hostel_rollcalls_update_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'submitted' AND NEW.status <> 'submitted' THEN
    RAISE EXCEPTION 'hostel_rollcalls: a submitted roll call stays submitted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

-- ── 2. Marks ────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE hostel_rollcall_marks (
  school_id uuid NOT NULL REFERENCES schools (id),
  rollcall_id uuid NOT NULL,
  student_id uuid NOT NULL,
  mark text NOT NULL CHECK (mark IN ('present', 'absent', 'on_leave', 'away_permitted')),
  note text CHECK (length(note) BETWEEN 1 AND 200),
  marked_by uuid REFERENCES users (id),
  -- When the mark was made (an offline phone's recorded time), not when it arrived.
  marked_at timestamptz NOT NULL,
  PRIMARY KEY (school_id, rollcall_id, student_id),
  FOREIGN KEY (school_id, rollcall_id) REFERENCES hostel_rollcalls (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  CONSTRAINT hostel_rollcall_marks_away_note CHECK (mark <> 'away_permitted' OR note IS NOT NULL)
);
CREATE INDEX hostel_rollcall_marks_student_idx ON hostel_rollcall_marks (school_id, student_id);
CREATE INDEX hostel_rollcall_marks_marked_by_idx ON hostel_rollcall_marks (marked_by) WHERE marked_by IS NOT NULL;
SELECT enable_school_isolation('hostel_rollcall_marks');
GRANT SELECT, INSERT ON hostel_rollcall_marks TO app_user;
GRANT UPDATE (mark, note, marked_by, marked_at) ON hostel_rollcall_marks TO app_user;
GRANT SELECT ON hostel_rollcall_marks TO platform_app;

-- ── 3. The admin's corrections (append-only) ────────────────────────────────────────────────────────────────────────
CREATE TABLE hostel_rollcall_corrections (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  rollcall_id uuid NOT NULL,
  student_id uuid NOT NULL,
  before_mark text CHECK (before_mark IN ('present', 'absent', 'on_leave', 'away_permitted')),
  before_note text,
  after_mark text NOT NULL CHECK (after_mark IN ('present', 'absent', 'on_leave', 'away_permitted')),
  after_note text,
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  corrected_by uuid REFERENCES users (id),
  corrected_by_name text NOT NULL CHECK (length(corrected_by_name) BETWEEN 1 AND 200),
  corrected_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, rollcall_id) REFERENCES hostel_rollcalls (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id)
);
CREATE INDEX hostel_rollcall_corrections_rollcall_idx ON hostel_rollcall_corrections (school_id, rollcall_id);
CREATE INDEX hostel_rollcall_corrections_student_idx ON hostel_rollcall_corrections (school_id, student_id);
CREATE INDEX hostel_rollcall_corrections_by_idx ON hostel_rollcall_corrections (corrected_by)
  WHERE corrected_by IS NOT NULL;
SELECT enable_school_isolation('hostel_rollcall_corrections');
GRANT SELECT, INSERT ON hostel_rollcall_corrections TO app_user;
GRANT SELECT ON hostel_rollcall_corrections TO platform_app;

-- ── 4. The phone's writes, by clientId ──────────────────────────────────────────────────────────────────────────────
CREATE TABLE hostel_rollcall_submissions (
  school_id uuid NOT NULL REFERENCES schools (id),
  client_id uuid NOT NULL,
  rollcall_id uuid NOT NULL,
  user_id uuid REFERENCES users (id),
  -- When the phone recorded the marks (NULL: sent online), and when they arrived.
  recorded_at timestamptz,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (school_id, client_id),
  FOREIGN KEY (school_id, rollcall_id) REFERENCES hostel_rollcalls (school_id, id)
);
CREATE INDEX hostel_rollcall_submissions_rollcall_idx ON hostel_rollcall_submissions (school_id, rollcall_id);
CREATE INDEX hostel_rollcall_submissions_user_idx ON hostel_rollcall_submissions (user_id) WHERE user_id IS NOT NULL;
SELECT enable_school_isolation('hostel_rollcall_submissions');
GRANT SELECT, INSERT ON hostel_rollcall_submissions TO app_user;
GRANT SELECT ON hostel_rollcall_submissions TO platform_app;

-- ── 5. Deleting ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- The demo school's reset (src/db/seed/load.ts deleteSchoolRows, as app_user through RLS) empties them under 0033's
-- year purge, like 0051's layout. The privacy erasure of a student who has left deletes that student's marks and
-- corrections: it names the student in app.erase_student for its transaction (src/privacy/erasure.ts). Anything else
-- is refused: a roll call is a record of who was where at night.
CREATE FUNCTION hostel_rollcall_delete_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF app_year_purge(OLD.school_id) THEN
    RETURN OLD;
  END IF;
  IF TG_TABLE_NAME IN ('hostel_rollcall_marks', 'hostel_rollcall_corrections')
     AND coalesce(current_setting('app.erase_student', true), '') = (to_jsonb(OLD) ->> 'student_id')
     AND EXISTS (SELECT 1 FROM students s
                  WHERE s.school_id = OLD.school_id AND s.id::text = (to_jsonb(OLD) ->> 'student_id')
                    AND s.status <> 'active') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% rows are a record of the night, deleted only by a reset of a demo, training or draft school or the erasure of a student who left',
    TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION hostel_rollcalls_update_guard() SET search_path = pg_catalog, %I, pg_temp',
                 current_schema());
  EXECUTE format('ALTER FUNCTION hostel_rollcall_delete_guard() SET search_path = pg_catalog, %I, pg_temp',
                 current_schema());
END
$$;
REVOKE ALL ON FUNCTION hostel_rollcalls_update_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION hostel_rollcall_delete_guard() FROM PUBLIC;

CREATE TRIGGER hostel_rollcalls_update_guard BEFORE UPDATE ON hostel_rollcalls
  FOR EACH ROW EXECUTE FUNCTION hostel_rollcalls_update_guard();
CREATE TRIGGER hostel_rollcalls_delete_guard BEFORE DELETE ON hostel_rollcalls
  FOR EACH ROW EXECUTE FUNCTION hostel_rollcall_delete_guard();
CREATE TRIGGER hostel_rollcall_marks_delete_guard BEFORE DELETE ON hostel_rollcall_marks
  FOR EACH ROW EXECUTE FUNCTION hostel_rollcall_delete_guard();
CREATE TRIGGER hostel_rollcall_corrections_delete_guard BEFORE DELETE ON hostel_rollcall_corrections
  FOR EACH ROW EXECUTE FUNCTION hostel_rollcall_delete_guard();
CREATE TRIGGER hostel_rollcall_submissions_delete_guard BEFORE DELETE ON hostel_rollcall_submissions
  FOR EACH ROW EXECUTE FUNCTION hostel_rollcall_delete_guard();

GRANT DELETE ON hostel_rollcalls, hostel_rollcall_marks, hostel_rollcall_corrections, hostel_rollcall_submissions
  TO app_user;

-- ── 6. The parents' notice (as 0047) ────────────────────────────────────────────────────────────────────────────────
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
  IF v_values IS NULL OR NOT ('notice.studentLeaveApproved' = ANY (v_values)) THEN
    RAISE EXCEPTION '0053: could not read the values of notifications_title_key_check from %', v_def;
  END IF;
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || ARRAY['notice.hostelAbsent']) AS t(v)) x;
  ALTER TABLE notifications DROP CONSTRAINT notifications_title_key_check;
  EXECUTE format(
    'ALTER TABLE notifications ADD CONSTRAINT notifications_title_key_check CHECK (title_key IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE notifications VALIDATE CONSTRAINT notifications_title_key_check;

  SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
    FROM pg_constraint c
   WHERE c.conname = 'message_log_purpose_check' AND c.conrelid = 'message_log'::regclass;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('student_leave' = ANY (v_values)) THEN
    RAISE EXCEPTION '0053: could not read the values of message_log_purpose_check from %', v_def;
  END IF;
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || ARRAY['hostel_absent']) AS t(v)) x;
  ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
  EXECUTE format(
    'ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (purpose IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;
END
$$;

-- ── 7. The training sandbox's reset deletes the roll calls ──────────────────────────────────────────────────────────
-- 0052's function, word for word, plus the block marked 0053 (before the allotments, the layout and the students it
-- names). CREATE OR REPLACE keeps the owner and the grants; the search_path setting is set again below (a replaced
-- function loses its SET clauses).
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
  v_ptm_events uuid[];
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

  -- 0033: a sandbox that was rolled over has an archived year, whose rows (and the lifecycle's permanent records) are
  -- deleted under their own documented bypass (this is a training sandbox, whose records are not real).
  PERFORM set_config('app.year_purge', p_school_id::text, true);

  -- 0014: the bell's items are about the people deleted below, and the devices subscribe again at the next sign-in.
  DELETE FROM notifications WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('notifications', n);
  DELETE FROM push_subscriptions WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('push_subscriptions', n);
  -- 0041: the app's devices go the same way (they would also fall with their sessions, but the reset says so).
  DELETE FROM push_devices WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('push_devices', n);
  -- 0043: admissions leads, their notes and visits (they name the staff and students deleted below); visits and notes
  -- first. Visit photos in the file store go with the school's files, like every other upload.
  DELETE FROM admission_visits WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('admission_visits', n);
  DELETE FROM admission_lead_notes WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('admission_lead_notes', n);
  DELETE FROM admission_leads WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('admission_leads', n);
  -- 0053: the night roll calls name the buildings, students and staff deleted below; corrections, marks and the
  -- phone's submissions before the roll calls they are of.
  DELETE FROM hostel_rollcall_corrections WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_rollcall_corrections', n);
  DELETE FROM hostel_rollcall_marks WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_rollcall_marks', n);
  DELETE FROM hostel_rollcall_submissions WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_rollcall_submissions', n);
  DELETE FROM hostel_rollcalls WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_rollcalls', n);
  -- 0052: hostel allotments name the students and the beds deleted below, so they go first.
  DELETE FROM hostel_allotments WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_allotments', n);
  -- 0051: the hostel layout and the wardens listed against it (a warden is one of the staff deleted below); beds,
  -- rooms and floors before the buildings they are in.
  DELETE FROM hostel_wardens WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_wardens', n);
  DELETE FROM hostel_beds WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_beds', n);
  DELETE FROM hostel_rooms WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_rooms', n);
  -- 0052 (Task 7): the hostel fee categories the rooms named.
  DELETE FROM hostel_fee_categories WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_fee_categories', n);
  DELETE FROM hostel_floors WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_floors', n);
  DELETE FROM hostel_buildings WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_buildings', n);
  -- 0034: privacy requests, exports and consent answers name the students and guardians deleted below (a request
  -- names its export, so requests first). The retention job's run history goes with them. The school's privacy
  -- settings and retention periods stay, like its other settings.
  DELETE FROM data_requests WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('data_requests', n);
  DELETE FROM privacy_exports WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('privacy_exports', n);
  DELETE FROM consent_events WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('consent_events', n);
  DELETE FROM retention_runs WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('retention_runs', n);
  -- 0018: circulars name the guardians and staff deleted below (their recipients first).
  DELETE FROM circular_recipients WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('circular_recipients', n);
  DELETE FROM circulars WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('circulars', n);
  -- 0021: homework (its reads and ticks name the students and guardians deleted below) and syllabus plans (they name
  -- the staff deleted below), chapters first.
  DELETE FROM homework_done WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('homework_done', n);
  DELETE FROM homework_reads WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('homework_reads', n);
  DELETE FROM homework WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('homework', n);
  DELETE FROM syllabus_chapters WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('syllabus_chapters', n);
  DELETE FROM syllabus_plans WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('syllabus_plans', n);

  -- 0023, 0026: report cards, their notes and the moderation trail (they name the exams, papers and students), then
  -- the marks, papers and exams (the students, sections, subjects and staff deleted below), all under the exam
  -- records' documented bypass (0026: this is a training sandbox, whose results are not real). Last year's marks name
  -- the students and subjects.
  PERFORM set_config('app.exam_purge', p_school_id::text, true);
  DELETE FROM report_cards WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('report_cards', n);
  DELETE FROM report_card_notes WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('report_card_notes', n);
  DELETE FROM mark_moderations WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('mark_moderations', n);
  DELETE FROM marks WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('marks', n);
  DELETE FROM exam_papers WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('exam_papers', n);
  DELETE FROM exams WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('exams', n);
  PERFORM set_config('app.exam_purge', '', true);
  DELETE FROM past_marks WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('past_marks', n);

  -- 0020: messages, queries and PTM bookings name the students, guardians and staff deleted below (children first).
  DELETE FROM thread_messages WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('thread_messages', n);
  DELETE FROM message_threads WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('message_threads', n);
  DELETE FROM query_messages WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('query_messages', n);
  DELETE FROM parent_queries WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('parent_queries', n);
  DELETE FROM ptm_bookings WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('ptm_bookings', n);
  -- A PTM's calendar event goes with its setup (a PTM with no setup would show on the calendar but take no booking).
  SELECT array_agg(p.event_id) INTO v_ptm_events FROM ptm_setups p WHERE p.school_id = p_school_id;
  DELETE FROM ptm_setups WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('ptm_setups', n);
  DELETE FROM calendar_events WHERE school_id = p_school_id AND id = ANY(coalesce(v_ptm_events, '{}'::uuid[]));
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('ptm_calendar_events', n);

  -- 0033: the balances a rollover carried forward name the ledger entries and accounts deleted next.
  DELETE FROM rollover_fee_carries WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('rollover_fee_carries', n);

  -- Fees (0017) refer to the students, the import batches and the year: the ledger first, deleted wholesale under the
  -- documented bypass (this is a training sandbox, whose fee data is not real money), then what it refers to.
  PERFORM set_config('app.ledger_purge', p_school_id::text, true);
  DELETE FROM ledger_entries WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('ledger_entries', n);
  -- 0022: refunds, concession requests and late-fee rules (the ledger named them), under the same purge, before the
  -- receipts, payments, accounts, rules and year they name.
  DELETE FROM fee_refund_decisions WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_refund_decisions', n);
  DELETE FROM fee_refunds WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_refunds', n);
  DELETE FROM concession_decisions WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('concession_decisions', n);
  DELETE FROM concession_requests WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('concession_requests', n);
  DELETE FROM late_fee_rules WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('late_fee_rules', n);
  -- The counter's records (0019), under the same purge: what the ledger names, before the accounts they name.
  DELETE FROM fee_receipt_cancellations WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_receipt_cancellations', n);
  DELETE FROM fee_receipts WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_receipts', n);
  DELETE FROM bank_deposits WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('bank_deposits', n);
  DELETE FROM day_closings WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('day_closings', n);
  -- 0024: online payments. What the office was shown (a resolution names the fee payment it posted) before the
  -- fee payments.
  DELETE FROM gateway_mismatch_resolutions WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('gateway_mismatch_resolutions', n);
  DELETE FROM gateway_mismatches WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('gateway_mismatches', n);
  DELETE FROM fee_payments WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_payments', n);
  -- 0024: the gateway's records (the fee payments named their gateway payments), before the fee accounts the
  -- orders name; the gateway accounts last.
  DELETE FROM gateway_settlements WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('gateway_settlements', n);
  DELETE FROM gateway_payments WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('gateway_payments', n);
  DELETE FROM gateway_events WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('gateway_events', n);
  DELETE FROM sim_gateway_payments WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('sim_gateway_payments', n);
  DELETE FROM gateway_orders WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('gateway_orders', n);
  DELETE FROM gateway_reconciliation_runs WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('gateway_reconciliation_runs', n);
  DELETE FROM gateway_accounts WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('gateway_accounts', n);
  -- 0052 (Task 7): the office's notes on fee accounts, before the accounts.
  DELETE FROM fee_account_notes WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_account_notes', n);
  -- 0025: fee reminders and their runs name the accounts and instalments deleted next.
  DELETE FROM fee_reminders WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_reminders', n);
  DELETE FROM fee_reminder_runs WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_reminder_runs', n);
  DELETE FROM fee_accounts WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_accounts', n);
  DELETE FROM student_routes WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('student_routes', n);
  DELETE FROM instalments WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('instalments', n);
  DELETE FROM fee_heads WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_heads', n);
  DELETE FROM fee_structures WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_structures', n);
  DELETE FROM route_fees WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('route_fees', n);
  DELETE FROM one_time_heads WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('one_time_heads', n);
  DELETE FROM concession_rules WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('concession_rules', n);
  PERFORM set_config('app.ledger_purge', '', true);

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
  -- Head counts, leave requests and staff attendance (0015) refer to the sections, students, guardians and staff.
  DELETE FROM section_headcounts WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('section_headcounts', n);
  DELETE FROM student_leave_requests WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('student_leave_requests', n);
  DELETE FROM staff_attendance WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_attendance', n);
  -- 0029: payroll names the claims and the staff deleted below: lines first (they name payslips, claims, adjustments
  -- and loans), then payslips, adjustments (they name the run that applied them), runs, loans, each person’s salary
  -- structure and bank account. Locked runs and their payslips are permanent records: deleted under their own
  -- documented bypass (this is a training sandbox, whose payroll is not real pay). Salary templates stay (structure).
  PERFORM set_config('app.payroll_purge', p_school_id::text, true);
  -- 0032: the statutory record of each payslip (it names the payslip and the person), before the payslips.
  DELETE FROM payslip_statutory WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('payslip_statutory', n);
  DELETE FROM payslip_lines WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('payslip_lines', n);
  DELETE FROM payslips WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('payslips', n);
  DELETE FROM payroll_adjustments WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('payroll_adjustments', n);
  DELETE FROM payroll_runs WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('payroll_runs', n);
  DELETE FROM staff_loans WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_loans', n);
  DELETE FROM staff_salary_structures WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_salary_structures', n);
  DELETE FROM staff_bank_accounts WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_bank_accounts', n);
  -- 0032: each person's TDS entries and statutory identifiers name the staff deleted below. The school's own
  -- statutory rules and registrations stay, like its salary templates (structure).
  DELETE FROM staff_tds_entries WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_tds_entries', n);
  DELETE FROM staff_statutory_ids WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_statutory_ids', n);
  PERFORM set_config('app.payroll_purge', '', true);
  -- 0027: staff leave and claims name the staff deleted below: the leave days and the balance ledger first (they
  -- name the requests), then the requests, then the claims. Outside the fee ledger's purge above: these tables have
  -- their own delete guard, which allows a training sandbox. leave_types stay, like holidays (structure).
  DELETE FROM staff_leave_days WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_leave_days', n);
  DELETE FROM leave_balance_entries WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('leave_balance_entries', n);
  DELETE FROM staff_leave_requests WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_leave_requests', n);
  DELETE FROM staff_claims WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_claims', n);
  -- 0033: certificates, the lifecycle's history and a rollover's exceptions name the students and enrolments deleted
  -- below (a certificate names its event). The rollover's own row stays with the years it names (structure).
  DELETE FROM student_certificates WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('student_certificates', n);
  DELETE FROM student_lifecycle_events WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('student_lifecycle_events', n);
  DELETE FROM rollover_decisions WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('rollover_decisions', n);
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

  PERFORM set_config('app.year_purge', '', true);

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
