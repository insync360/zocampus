-- 0020: parent ↔ teacher messages, parent queries and PTM booking (Prompt 23; PRD COM-6, COM-7).
-- Forward-only: never edit this file once merged; add a new numbered migration instead. Numbered 0020 on its branch
-- (0019 is the fee counter's, 0021 homework's); the main session renumbers at merge.
--
-- 1. message_threads: one per child per teacher (UNIQUE (school_id, student_id, staff_id)): the family's guardians see
--    it, and the teacher in it. guardian_id: who wrote first. last_message_at / last_from: the newest message (the
--    teacher's "waiting" list is the threads whose parent wrote last). parent_unread / staff_unread: each side's count of
--    messages from the other side it hasn't opened (set to 0 when that side opens it), so unread state is per side.
-- 2. thread_messages: the messages, append-only for app_user (no UPDATE: a sent message is never edited). body is
--    personal data: the API never logs it and audits only metadata (thread, side, length). sent_at is the school's
--    business time (the demo school's fixed clock, 10 September 2026 1:10 PM IST, as the mock stamps; the real clock
--    everywhere else); created_at is the database's.
-- 3. parent_queries: a parent's ticket, numbered per school (UNIQUE (school_id, number); the API takes the next number
--    under a per-school advisory lock in the same transaction, so concurrent raises never share or skip a number). The
--    demo's series continues from Q-1025. raised_at, last_activity_at, first_reply_at and resolved_at are business
--    times: the console's 24 h / 48 h pills are computed from them.
-- 4. query_messages: the parent's messages and the school's replies, append-only for app_user. author_name is what the
--    parent sees ("Accounts office"); author_user_id who wrote it (no foreign key: users are platform-level).
-- 5. ptm_setups: a PTM's times, slot length, teachers and classes, for a calendar event of type ptm (calendar_events,
--    0018: the PTM is on the school calendar once, never copied). teacher_ids and section_ids are arrays (no foreign
--    keys on arrays; the API checks them against staff and this year's sections). invited_at: "Send invites" went
--    (each invite is an ordinary circular through the gateway).
-- 6. ptm_bookings: one family per teacher's slot (UNIQUE (school_id, ptm_id, staff_id, slot_time): of two parents
--    booking the same slot at once, the second insert fails and the API answers 409) and one booking per child per PTM
--    (UNIQUE (school_id, ptm_id, student_id)). booked_by: the parent's account (null: a booking recorded before the
--    school was on School OS, the demo's other families).
-- 7. notifications.title_key gains 'notice.message' and message_log.purpose gains 'message' (shared/uat.ts).
-- 8. reset_training_sandbox: 0019's function (fees, circulars and the counter's records included), plus this migration's
--    tables, emptied before the guardians, students and staff they name, and the PTMs' own calendar events.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys, an index for each foreign key,
-- forced RLS through enable_school_isolation, explicit grants. app_user gets DELETE only for the seed's --reset, which
-- deletes a school's rows as app_user (through RLS); no route deletes these rows.
SET LOCAL ROLE migrator;

-- ── 1. Threads ──────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE message_threads (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  student_id uuid NOT NULL,
  staff_id uuid NOT NULL,
  guardian_id uuid NOT NULL,
  last_message_at timestamptz NOT NULL,
  last_from text NOT NULL CHECK (last_from IN ('parent', 'staff')),
  parent_unread integer NOT NULL DEFAULT 0 CHECK (parent_unread >= 0),
  staff_unread integer NOT NULL DEFAULT 0 CHECK (staff_unread >= 0),
  parent_read_at timestamptz,
  staff_read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One thread per child per teacher; also the index for the student foreign key.
  UNIQUE (school_id, student_id, staff_id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id)
);
-- A teacher's threads, newest first (her waiting list), and the guardian foreign key.
CREATE INDEX message_threads_staff_idx ON message_threads (school_id, staff_id, last_message_at DESC);
CREATE INDEX message_threads_guardian_idx ON message_threads (school_id, guardian_id);

CREATE TABLE thread_messages (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  thread_id uuid NOT NULL,
  sender text NOT NULL CHECK (sender IN ('parent', 'staff')),
  guardian_id uuid,
  staff_id uuid,
  author_user_id uuid,
  body text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 2000),
  sent_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, thread_id) REFERENCES message_threads (school_id, id),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  -- A parent's message names its guardian; a teacher's its staff record; never both.
  CHECK ((sender = 'parent') = (guardian_id IS NOT NULL)),
  CHECK ((sender = 'staff') = (staff_id IS NOT NULL))
);
-- A thread's messages in order (also the thread foreign key's index).
CREATE INDEX thread_messages_thread_idx ON thread_messages (school_id, thread_id, sent_at, created_at, id);
CREATE INDEX thread_messages_guardian_idx ON thread_messages (school_id, guardian_id) WHERE guardian_id IS NOT NULL;
CREATE INDEX thread_messages_staff_idx ON thread_messages (school_id, staff_id) WHERE staff_id IS NOT NULL;

-- ── 2. Parent queries ───────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE parent_queries (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  -- Q-<number>, per school (shared/threads.ts FIRST_QUERY_NUMBER).
  number integer NOT NULL CHECK (number BETWEEN 1 AND 999999999),
  student_id uuid NOT NULL,
  guardian_id uuid NOT NULL,
  category text NOT NULL CHECK (category IN ('Fees', 'Transport', 'Academics', 'Other')),
  status text NOT NULL CHECK (status IN ('open', 'in_progress', 'resolved')),
  assignee_staff_id uuid,
  raised_by uuid,
  raised_at timestamptz NOT NULL,
  last_activity_at timestamptz NOT NULL,
  first_reply_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, number),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id),
  FOREIGN KEY (school_id, assignee_staff_id) REFERENCES staff (school_id, id),
  CHECK ((status = 'resolved') = (resolved_at IS NOT NULL)),
  CHECK (last_activity_at >= raised_at)
);
CREATE INDEX parent_queries_student_idx ON parent_queries (school_id, student_id);
CREATE INDEX parent_queries_guardian_idx ON parent_queries (school_id, guardian_id);
CREATE INDEX parent_queries_assignee_idx ON parent_queries (school_id, assignee_staff_id)
  WHERE assignee_staff_id IS NOT NULL;
-- The console's list, most recently active first.
CREATE INDEX parent_queries_activity_idx ON parent_queries (school_id, last_activity_at DESC, id DESC);

CREATE TABLE query_messages (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  query_id uuid NOT NULL,
  sender text NOT NULL CHECK (sender IN ('parent', 'school')),
  author_name text NOT NULL CHECK (btrim(author_name) <> '' AND length(author_name) <= 200),
  author_user_id uuid,
  body text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 2000),
  sent_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, query_id) REFERENCES parent_queries (school_id, id)
);
CREATE INDEX query_messages_query_idx ON query_messages (school_id, query_id, sent_at, created_at, id);

-- ── 3. PTM setups and bookings ──────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE ptm_setups (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  event_id uuid NOT NULL,
  starts_at time NOT NULL,
  ends_at time NOT NULL,
  slot_minutes smallint NOT NULL CHECK (slot_minutes IN (10, 15, 20)),
  teacher_ids uuid[] NOT NULL CHECK (cardinality(teacher_ids) BETWEEN 1 AND 200),
  section_ids uuid[] NOT NULL CHECK (cardinality(section_ids) BETWEEN 1 AND 200),
  invited_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One setup per PTM event; also the index for the event foreign key.
  UNIQUE (school_id, event_id),
  FOREIGN KEY (school_id, event_id) REFERENCES calendar_events (school_id, id),
  -- Room for at least one slot.
  CHECK (ends_at >= starts_at + make_interval(mins => slot_minutes))
);

CREATE TABLE ptm_bookings (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  ptm_id uuid NOT NULL,
  staff_id uuid NOT NULL,
  slot_time time NOT NULL,
  student_id uuid NOT NULL,
  guardian_id uuid,
  booked_by uuid,
  booked_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- A teacher's slot holds one family (the server's "that slot is taken"); also the ptm foreign key's index.
  CONSTRAINT ptm_bookings_slot_key UNIQUE (school_id, ptm_id, staff_id, slot_time),
  -- One booking per child per PTM.
  CONSTRAINT ptm_bookings_child_key UNIQUE (school_id, ptm_id, student_id),
  FOREIGN KEY (school_id, ptm_id) REFERENCES ptm_setups (school_id, id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id)
);
CREATE INDEX ptm_bookings_staff_idx ON ptm_bookings (school_id, staff_id);
CREATE INDEX ptm_bookings_student_idx ON ptm_bookings (school_id, student_id);
CREATE INDEX ptm_bookings_guardian_idx ON ptm_bookings (school_id, guardian_id) WHERE guardian_id IS NOT NULL;

-- ── updated_at, isolation, grants ───────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER message_threads_updated_at BEFORE UPDATE ON message_threads
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER parent_queries_updated_at BEFORE UPDATE ON parent_queries
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER ptm_setups_updated_at BEFORE UPDATE ON ptm_setups FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation('message_threads');
SELECT enable_school_isolation('thread_messages', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('parent_queries');
SELECT enable_school_isolation('query_messages', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('ptm_setups');
SELECT enable_school_isolation('ptm_bookings', ARRAY['select', 'insert', 'delete']);

GRANT SELECT, INSERT, DELETE ON message_threads, thread_messages, parent_queries, query_messages, ptm_setups,
  ptm_bookings TO app_user;
-- What changes on a thread: its newest message and each side's unread count and read time. Who it is between never.
GRANT UPDATE (last_message_at, last_from, parent_unread, staff_unread, parent_read_at, staff_read_at)
  ON message_threads TO app_user;
-- A query's status, assignee and activity times. Its number, child, family and category never change.
GRANT UPDATE (status, assignee_staff_id, last_activity_at, first_reply_at, resolved_at) ON parent_queries TO app_user;
-- "Send invites" stamps the setup; its times, teachers and classes are fixed once created.
GRANT UPDATE (invited_at) ON ptm_setups TO app_user;
GRANT SELECT ON message_threads, thread_messages, parent_queries, query_messages, ptm_setups, ptm_bookings
  TO platform_app;

-- ── 4. notifications and message_log ────────────────────────────────────────────────────────────────────────────────

ALTER TABLE notifications DROP CONSTRAINT notifications_title_key_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_title_key_check
  CHECK (title_key IN ('notice.absent', 'notice.messagingCap', 'notice.circular', 'notice.message')) NOT VALID;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_title_key_check;

ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (
  purpose IN ('sign_in_code', 'reset_code', 'invite', 'test_message', 'substitution', 'absent_alert', 'circular',
              'message')
) NOT VALID;
ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;

-- ── 5. The training sandbox's reset deletes threads, queries and PTM bookings too ───────────────────────────────────
-- 0019's function (0017's fees, 0018's circulars, 0019's counter records under the ledger purge), with this migration's
-- tables emptied before the guardians, students and staff they name (marked
-- below); everything else is unchanged. The PTM setups go with their bookings (they name staff the reset deletes), and
-- so do the PTMs' own calendar events; the rest of the calendar stays. CREATE OR REPLACE keeps the owner and the grants; the
-- search_path setting is set again below.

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
