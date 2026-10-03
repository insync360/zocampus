-- 0013: student attendance registers (Prompt 13; PRD ATT-1, ATT-2, ATT-3).
-- Forward-only: never edit this file once merged; add a new numbered migration instead. (Numbered by the main session
-- at merge: 0012 and 0014 belong to branches built at the same time.)
--
-- 1. attendance_registers: one section's register on one date, the morning (daily) register (period NULL) or one
--    period's. A register is submitted once: UNIQUE NULLS NOT DISTINCT (school, section, date, period) refuses a
--    second one, so two phones marking the same register can't both write it. submission_key is the submission's
--    Idempotency-Key, kept with the register: a phone that resends its queued submission after the 24-hour key store
--    has forgotten it still gets its own register back instead of a duplicate (or a refusal).
-- 2. attendance_marks: one mark per student per register (the primary key). Its status changes only through a
--    correction, which the API writes with the mark in the same transaction.
-- 3. attendance_corrections: append-only (no UPDATE for anyone): who changed which marks, from what to what, and why.
--    The API also writes an audit_log entry for each one (ATT-3).
--
-- Who submitted or corrected: the person's account (users.id, no foreign key: users are platform-level, and a register
-- outlives an account), their staff record here when they have one, and their name as it was, for display. The seed's
-- registers have no account (NULL), only the staff record and name.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys (a register can never point at
-- another school's section, student or staff), an index for each foreign key, forced RLS through
-- enable_school_isolation (with the read-only-when-suspended write policies of 0006; the leak suite finds the tables
-- by their school_id column), explicit grants. app_user gets DELETE only for the seed's --reset, which deletes a
-- school's rows as app_user (through RLS); no route deletes attendance.
--
-- 4. reset_training_sandbox (as 0012 left it) also deletes the sandbox's attendance, which refers to the students it
--    deletes.
SET LOCAL ROLE migrator;

-- ── 1. Registers ────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE attendance_registers (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  section_id uuid NOT NULL,
  register_date date NOT NULL,
  -- NULL: the morning (daily) register. Matches bell_periods.period (1–20).
  period smallint CHECK (period BETWEEN 1 AND 20),
  submitted_by uuid,
  submitted_by_staff_id uuid,
  submitted_by_name text NOT NULL CHECK (btrim(submitted_by_name) <> '' AND length(submitted_by_name) <= 200),
  submitted_at timestamptz NOT NULL,
  submission_key uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One register per section, date and period (the morning register's NULL period counts as one value). Leads with
  -- school_id; also the index for the section foreign key and a section's history.
  CONSTRAINT attendance_registers_one_per_slot UNIQUE NULLS NOT DISTINCT (school_id, section_id, register_date, period),
  -- A person's submission, by its Idempotency-Key (NULL keys, the seed's, don't collide).
  CONSTRAINT attendance_registers_submission_key UNIQUE (school_id, submitted_by, submission_key),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, submitted_by_staff_id) REFERENCES staff (school_id, id),
  CHECK (submission_key IS NULL OR submitted_by IS NOT NULL),
  CHECK (submitted_by IS NOT NULL OR submitted_by_staff_id IS NOT NULL)
);
-- The whole school's registers on a date or over a range (history, the console).
CREATE INDEX attendance_registers_date_idx ON attendance_registers (school_id, register_date);
-- Registers someone submitted (a teacher's own period registers in other sections), and the staff foreign key.
CREATE INDEX attendance_registers_staff_idx ON attendance_registers (school_id, submitted_by_staff_id, register_date);

-- ── 2. Marks ────────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE attendance_marks (
  school_id uuid NOT NULL REFERENCES schools (id),
  register_id uuid NOT NULL,
  student_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('present', 'absent', 'late', 'halfday', 'leave')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- One mark per student per register. Leads with school_id; also the index for the register foreign key.
  PRIMARY KEY (school_id, register_id, student_id),
  FOREIGN KEY (school_id, register_id) REFERENCES attendance_registers (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id)
);
-- A student's marks (the parent's calendar, Prompt 14), and the student foreign key.
CREATE INDEX attendance_marks_student_idx ON attendance_marks (school_id, student_id);

-- ── 3. Corrections ──────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE attendance_corrections (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  register_id uuid NOT NULL,
  reason text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 200),
  -- [{ "studentId": "...", "from": "present", "to": "absent" }, ...]: only marks that really changed.
  changes jsonb NOT NULL CHECK (jsonb_typeof(changes) = 'array' AND jsonb_array_length(changes) BETWEEN 1 AND 200),
  corrected_by uuid NOT NULL,
  corrected_by_staff_id uuid,
  corrected_by_name text NOT NULL CHECK (btrim(corrected_by_name) <> '' AND length(corrected_by_name) <= 200),
  corrected_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, register_id) REFERENCES attendance_registers (school_id, id),
  FOREIGN KEY (school_id, corrected_by_staff_id) REFERENCES staff (school_id, id)
);
-- A register's corrections, oldest first (and the register foreign key).
CREATE INDEX attendance_corrections_register_idx ON attendance_corrections (school_id, register_id, corrected_at);
CREATE INDEX attendance_corrections_staff_idx ON attendance_corrections (school_id, corrected_by_staff_id);

-- ── 4. updated_at, isolation, grants ────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER attendance_registers_updated_at BEFORE UPDATE ON attendance_registers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER attendance_marks_updated_at BEFORE UPDATE ON attendance_marks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Registers and corrections are never updated (a correction is a new row); a mark's status changes with a correction.
SELECT enable_school_isolation('attendance_registers', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('attendance_marks', ARRAY['select', 'insert', 'update', 'delete']);
SELECT enable_school_isolation('attendance_corrections', ARRAY['select', 'insert', 'delete']);

GRANT SELECT, INSERT, DELETE ON attendance_registers, attendance_marks, attendance_corrections TO app_user;
GRANT UPDATE (status) ON attendance_marks TO app_user;
GRANT SELECT ON attendance_registers, attendance_marks, attendance_corrections TO platform_app;

-- ── 5. The training sandbox's reset deletes its attendance too ──────────────────────────────────────────────────────
-- As in 0012 (0011's, plus the timetable's lessons, subject teachers and substitutions; the settings kept), with the
-- three attendance tables emptied before the students they refer to. CREATE OR REPLACE keeps the
-- owner and the grants; the search_path setting is set again below (a replaced function loses its SET clauses).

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
