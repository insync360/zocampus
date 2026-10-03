-- 0021: homework and syllabus plans (Prompt 24; PRD COM-8).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- 1. homework: one row per homework a teacher posts for a class-subject: its text, due date, the school's day it was
--    posted on (the IST date; the demo school's fixed day) and when, and an optional attachment in the private file
--    store (the key is made by the API from the upload, never taken from a request). Never edited after posting.
-- 2. homework_reads: a parent opened it for one child (one row per guardian per child, written once). "Seen by N of M"
--    counts the class's students with at least one row: a family counts once however many parents open it, and a
--    parent opening it twice adds nothing.
-- 3. homework_done: the parent's "Done" tick, per child (the row is the tick; unticking deletes it).
-- 4. syllabus_plans: one per class-subject (a section is one academic year's), with its teacher and the day she last
--    updated progress (set by her updates, and by Create plan; never by the office's inline edits). tracked_*: a
--    class-subject tracked from the teacher's weekly update with no chapter plan on School OS (the demo school's other
--    classes): its last reported figures. Every other plan's figures come from its chapters (shared/learning.ts).
-- 5. syllabus_chapters: a plan's chapters in order, with target dates, progress (0-100), the day it was completed (set
--    exactly when progress is 100) and the teacher's latest note.
-- 6. notifications.title_key gains 'notice.homework' (the parents' bell item and push for new homework) and
--    'notice.syllabusNudge' (a nudge to a teacher); message_log.purpose gains 'homework' and 'syllabus_nudge'
--    (shared/uat.ts MESSAGE_PURPOSES). Both keep every earlier value, 0020's 'notice.message' and 'message' included.
-- 7. reset_training_sandbox: 0020's function (0019's counter tables under the ledger purge, 0020's threads, queries,
--    PTMs and PTM calendar events), plus the sandbox's homework (its reads and ticks first) and syllabus plans (chapters
--    first).
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys, an index for each foreign key,
-- forced RLS through enable_school_isolation (with 0006's read-only-school policies), explicit grants. app_user gets
-- DELETE on homework, reads, plans and chapters only for the seed's --reset (as app_user, through RLS); the only route
-- that deletes is un-ticking "Done" (homework_done).
SET LOCAL ROLE migrator;

-- ── 1. Homework ─────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE homework (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  section_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  teacher_id uuid NOT NULL,
  title text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  due_on date NOT NULL,
  -- The school's day it was posted on, and when (shared/learning.ts: the demo school runs on the mock's fixed day).
  posted_on date NOT NULL,
  posted_at timestamptz NOT NULL,
  -- The file in the private store: schools/<school>/homework/<upload>/<name> (server/src/learning/attachments.ts).
  attachment_name text CHECK (btrim(attachment_name) <> '' AND length(attachment_name) <= 200),
  attachment_key text CHECK (length(attachment_key) <= 512),
  attachment_type text CHECK (attachment_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  attachment_size integer CHECK (attachment_size BETWEEN 1 AND 10485760),
  -- The account that posted it (no foreign key: users are platform-level and the row outlives an account).
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, teacher_id) REFERENCES staff (school_id, id),
  CHECK (due_on >= posted_on),
  -- A file has its type and size; seeded homework may name a file without one.
  CHECK (attachment_key IS NULL OR (attachment_name IS NOT NULL AND attachment_type IS NOT NULL
                                    AND attachment_size IS NOT NULL))
);
-- A section's homework, newest first (also the index for the section foreign key).
CREATE INDEX homework_section_idx ON homework (school_id, section_id, posted_at DESC, id DESC);
CREATE INDEX homework_subject_idx ON homework (school_id, subject_id);
CREATE INDEX homework_teacher_idx ON homework (school_id, teacher_id);

-- ── 2. Reads ────────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE homework_reads (
  school_id uuid NOT NULL REFERENCES schools (id),
  homework_id uuid NOT NULL,
  student_id uuid NOT NULL,
  guardian_id uuid NOT NULL,
  read_at timestamptz NOT NULL,
  -- Leads with school_id and the homework: the foreign key's index, and "seen by" for one homework.
  PRIMARY KEY (school_id, homework_id, student_id, guardian_id),
  FOREIGN KEY (school_id, homework_id) REFERENCES homework (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id)
);
CREATE INDEX homework_reads_student_idx ON homework_reads (school_id, student_id);
CREATE INDEX homework_reads_guardian_idx ON homework_reads (school_id, guardian_id);

-- ── 3. Done ticks ───────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE homework_done (
  school_id uuid NOT NULL REFERENCES schools (id),
  homework_id uuid NOT NULL,
  student_id uuid NOT NULL,
  -- Who ticked it (null: seeded).
  guardian_id uuid,
  done_at timestamptz NOT NULL,
  PRIMARY KEY (school_id, homework_id, student_id),
  FOREIGN KEY (school_id, homework_id) REFERENCES homework (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id)
);
CREATE INDEX homework_done_student_idx ON homework_done (school_id, student_id);
CREATE INDEX homework_done_guardian_idx ON homework_done (school_id, guardian_id) WHERE guardian_id IS NOT NULL;

-- ── 4. Syllabus plans ───────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE syllabus_plans (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  section_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  teacher_id uuid NOT NULL,
  last_updated_on date,
  tracked_expected_pct smallint CHECK (tracked_expected_pct BETWEEN 0 AND 100),
  tracked_actual_pct smallint CHECK (tracked_actual_pct BETWEEN 0 AND 100),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One plan per class-subject (also the index for the section foreign key).
  UNIQUE (school_id, section_id, subject_id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, teacher_id) REFERENCES staff (school_id, id),
  CHECK ((tracked_expected_pct IS NULL) = (tracked_actual_pct IS NULL))
);
CREATE INDEX syllabus_plans_subject_idx ON syllabus_plans (school_id, subject_id);
CREATE INDEX syllabus_plans_teacher_idx ON syllabus_plans (school_id, teacher_id);

-- ── 5. Chapters ─────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE syllabus_chapters (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  plan_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 60),
  title text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 120),
  target_start date NOT NULL,
  target_end date NOT NULL,
  actual_end date,
  progress_pct smallint NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  note text CHECK (btrim(note) <> '' AND length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- A plan's chapters in order (also the index for the plan foreign key).
  UNIQUE (school_id, plan_id, position),
  FOREIGN KEY (school_id, plan_id) REFERENCES syllabus_plans (school_id, id),
  CHECK (target_end >= target_start),
  CHECK ((progress_pct = 100) = (actual_end IS NOT NULL))
);

-- ── updated_at, isolation, grants ───────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER homework_updated_at BEFORE UPDATE ON homework FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER syllabus_plans_updated_at BEFORE UPDATE ON syllabus_plans
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER syllabus_chapters_updated_at BEFORE UPDATE ON syllabus_chapters
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation('homework', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('homework_reads', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('homework_done', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('syllabus_plans');
SELECT enable_school_isolation('syllabus_chapters');

GRANT SELECT, INSERT, DELETE ON homework, homework_reads, homework_done, syllabus_plans, syllabus_chapters TO app_user;
-- A teacher's progress update moves the plan's last update; the office's edits and Recalculate move a chapter's dates
-- and progress. Which class-subject, teacher and figures a plan is for never change.
GRANT UPDATE (last_updated_on) ON syllabus_plans TO app_user;
GRANT UPDATE (target_start, target_end, actual_end, progress_pct, note) ON syllabus_chapters TO app_user;
GRANT SELECT ON homework, homework_reads, homework_done, syllabus_plans, syllabus_chapters TO platform_app;

-- ── 6. notifications and message_log ────────────────────────────────────────────────────────────────────────────────

ALTER TABLE notifications DROP CONSTRAINT notifications_title_key_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_title_key_check
  CHECK (title_key IN ('notice.absent', 'notice.messagingCap', 'notice.circular', 'notice.message', 'notice.homework',
                       'notice.syllabusNudge')) NOT VALID;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_title_key_check;

ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (
  purpose IN ('sign_in_code', 'reset_code', 'invite', 'test_message', 'substitution', 'absent_alert', 'circular',
              'message', 'homework', 'syllabus_nudge')
) NOT VALID;
ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;

-- ── 7. The training sandbox's reset deletes homework and syllabus plans too ─────────────────────────────────────────
-- 0020's function, with the homework (reads and ticks first) and the plans (chapters first) emptied before the
-- students, guardians and staff they name (marked 0021 below); everything else is unchanged. CREATE OR REPLACE keeps
-- the owner and the grants; the search_path setting is set again below.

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

  -- 0014: the bell's items are about the people deleted below, and the devices subscribe again at the next sign-in.
  DELETE FROM notifications WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('notifications', n);
  DELETE FROM push_subscriptions WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('push_subscriptions', n);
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

  -- Fees (0017) refer to the students, the import batches and the year: the ledger first, deleted wholesale under the
  -- documented bypass (this is a training sandbox, whose fee data is not real money), then what it refers to.
  PERFORM set_config('app.ledger_purge', p_school_id::text, true);
  DELETE FROM ledger_entries WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('ledger_entries', n);
  -- The counter's records (0019), under the same purge: what the ledger names, before the accounts they name.
  DELETE FROM fee_receipt_cancellations WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_receipt_cancellations', n);
  DELETE FROM fee_receipts WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_receipts', n);
  DELETE FROM bank_deposits WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('bank_deposits', n);
  DELETE FROM day_closings WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('day_closings', n);
  DELETE FROM fee_payments WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_payments', n);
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
