-- 0015: attendance for the office and the parents, student leave and staff check-ins (Prompt 14; PRD ATT-4, ATT-5,
-- ATT-6). Forward-only: never edit this file once merged; add a new numbered migration instead. (Numbered by the main
-- session at merge.)
--
-- 1. section_headcounts: a section still on paper (no students on School OS) records the day's morning head count
--    instead of a register: present of total, who recorded it and when. One per section and date (a re-count replaces
--    it, audited by the API).
-- 2. student_leave_requests: a parent applies for a child's leave (pending); the class teacher approves or declines
--    it. Approved leave starts a register's students as on leave (ATT-2) and shows on the parent's calendar.
-- 3. staff_attendance: one row per staff member per day: present, late, half day, absent or on leave, with the
--    check-in and check-out times and where they came from (the app, a device, or a manual entry by the office, which
--    carries its reason).
-- 4. attendance_corrections (0013): a correction recorded without an account (the demo's history, loaded by the seed)
--    names only the staff member who made it, like a register.
--
-- Who did something: their account (users.id, no foreign key: users are platform-level, and the row outlives an
-- account), their staff record here when they have one, and their name as it was, for display. Seeded rows have no
-- account.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys, an index for each foreign key,
-- forced RLS through enable_school_isolation, explicit grants. app_user gets DELETE only for the seed's --reset, which
-- deletes a school's rows as app_user (through RLS); no route deletes these rows.
--
-- 5. reset_training_sandbox (as 0014 left it) also deletes the sandbox's head counts, leave requests and staff
--    attendance, which refer to the sections, students, guardians and staff it deletes.
SET LOCAL ROLE migrator;

-- ── 1. Head counts ──────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE section_headcounts (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  section_id uuid NOT NULL,
  headcount_date date NOT NULL,
  present smallint NOT NULL CHECK (present >= 0),
  total smallint NOT NULL CHECK (total BETWEEN 1 AND 500),
  recorded_by uuid,
  recorded_by_staff_id uuid,
  recorded_by_name text NOT NULL CHECK (btrim(recorded_by_name) <> '' AND length(recorded_by_name) <= 200),
  recorded_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One head count per section and date. Leads with school_id; also the index for the section foreign key.
  CONSTRAINT section_headcounts_one_per_day UNIQUE (school_id, section_id, headcount_date),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, recorded_by_staff_id) REFERENCES staff (school_id, id),
  CHECK (present <= total)
);
-- The whole school's head counts on a date (the console's Today).
CREATE INDEX section_headcounts_date_idx ON section_headcounts (school_id, headcount_date);
CREATE INDEX section_headcounts_staff_idx ON section_headcounts (school_id, recorded_by_staff_id);

-- ── 2. Student leave ────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE student_leave_requests (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  student_id uuid NOT NULL,
  from_date date NOT NULL,
  to_date date NOT NULL,
  reason text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 60),
  note text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 500)),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  applied_by uuid,
  applied_by_guardian_id uuid,
  applied_by_name text NOT NULL CHECK (btrim(applied_by_name) <> '' AND length(applied_by_name) <= 200),
  applied_at timestamptz NOT NULL,
  decided_by uuid,
  decided_by_staff_id uuid,
  decided_by_name text CHECK (decided_by_name IS NULL OR (btrim(decided_by_name) <> '' AND length(decided_by_name) <= 200)),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, applied_by_guardian_id) REFERENCES guardians (school_id, id),
  FOREIGN KEY (school_id, decided_by_staff_id) REFERENCES staff (school_id, id),
  -- At most a month at a time.
  CHECK (to_date >= from_date AND to_date - from_date <= 31),
  -- A decision has who and when; a pending request has neither.
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  CHECK (status = 'pending' OR decided_by_name IS NOT NULL)
);
-- A student's requests by date (the parent's list, the register's pre-fill), and the student foreign key.
CREATE INDEX student_leave_requests_student_idx ON student_leave_requests (school_id, student_id, from_date);
CREATE INDEX student_leave_requests_guardian_idx ON student_leave_requests (school_id, applied_by_guardian_id);
CREATE INDEX student_leave_requests_staff_idx ON student_leave_requests (school_id, decided_by_staff_id);
-- Approved leave covering a date (the register's pre-fill for a whole section).
CREATE INDEX student_leave_requests_dates_idx ON student_leave_requests (school_id, from_date, to_date)
  WHERE status = 'approved';

-- ── 3. Staff attendance ─────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE staff_attendance (
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  attendance_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('present', 'late', 'halfday', 'absent', 'leave')),
  check_in time(0),
  check_out time(0),
  -- app: the staff member's own check-in; device: a biometric device; manual: the office, with a reason.
  source text NOT NULL CHECK (source IN ('app', 'device', 'manual')),
  reason text CHECK (reason IS NULL OR (btrim(reason) <> '' AND length(reason) <= 200)),
  recorded_by uuid,
  recorded_by_name text CHECK (recorded_by_name IS NULL OR (btrim(recorded_by_name) <> '' AND length(recorded_by_name) <= 200)),
  recorded_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- One row per person per day. Leads with school_id; also the index for the staff foreign key.
  PRIMARY KEY (school_id, staff_id, attendance_date),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  CHECK (check_out IS NULL OR (check_in IS NOT NULL AND check_out >= check_in)),
  -- Someone who was away has no times.
  CHECK (status NOT IN ('absent', 'leave') OR (check_in IS NULL AND check_out IS NULL)),
  -- A manual entry says why and who.
  CHECK (source <> 'manual' OR (reason IS NOT NULL AND recorded_by_name IS NOT NULL))
);
-- The whole staff on a date (the console's Staff tab).
CREATE INDEX staff_attendance_date_idx ON staff_attendance (school_id, attendance_date);

-- ── 4. Corrections the seed loads (no account) ──────────────────────────────────────────────────────────────────────

ALTER TABLE attendance_corrections ALTER COLUMN corrected_by DROP NOT NULL;
ALTER TABLE attendance_corrections
  ADD CONSTRAINT attendance_corrections_who CHECK (corrected_by IS NOT NULL OR corrected_by_staff_id IS NOT NULL);

-- ── 5. updated_at, isolation, grants ────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER section_headcounts_updated_at BEFORE UPDATE ON section_headcounts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER student_leave_requests_updated_at BEFORE UPDATE ON student_leave_requests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER staff_attendance_updated_at BEFORE UPDATE ON staff_attendance
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation('section_headcounts');
SELECT enable_school_isolation('student_leave_requests');
SELECT enable_school_isolation('staff_attendance');

GRANT SELECT, INSERT, DELETE ON section_headcounts, student_leave_requests, staff_attendance TO app_user;
-- A re-count replaces the numbers and who recorded them; a decision sets the status and who decided; the office's
-- manual entry or a check-in changes the day. Nothing else is ever updated.
GRANT UPDATE (present, total, recorded_by, recorded_by_staff_id, recorded_by_name, recorded_at)
  ON section_headcounts TO app_user;
GRANT UPDATE (status, decided_by, decided_by_staff_id, decided_by_name, decided_at) ON student_leave_requests TO app_user;
GRANT UPDATE (status, check_in, check_out, source, reason, recorded_by, recorded_by_name, recorded_at)
  ON staff_attendance TO app_user;
GRANT SELECT ON section_headcounts, student_leave_requests, staff_attendance TO platform_app;

-- ── 6. The training sandbox's reset deletes these too ───────────────────────────────────────────────────────────────
-- As in 0014 (the timetable, attendance, notifications and push subscriptions included), with the head counts, leave
-- requests and staff attendance emptied before the sections, students, guardians and staff they refer to. CREATE OR REPLACE keeps the owner and the
-- grants; the search_path setting is set again below (a replaced function loses its SET clauses).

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
