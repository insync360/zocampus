-- 0012: the timetable and substitutions (Prompt 12; PRD ATT-7): the builder's settings, who teaches each subject in
-- each section, the weekly lessons, and cover for teachers who are away.
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys (a row can never point at another
-- school's section, subject or teacher), an index for each foreign key, forced RLS through enable_school_isolation
-- (which adds 0006's read-only-school write policies; the leak suite finds the tables by their school_id column),
-- explicit grants. app_user gets DELETE: the builder clears cells and removes substitutions, and the seed's --reset
-- deletes a school's rows as app_user (through RLS).
SET LOCAL ROLE migrator;

-- ── 1. The builder's settings ─────────────────────────────────────────────────────────────────────────────────────
-- One row per school and academic year, written the first time the office saves Timetable → Settings (until then the
-- API answers shared/timetable.ts DEFAULT_TIMETABLE_SETTINGS). The timings shape the builder's grid only; every other
-- screen keeps the school's bell schedule (bell_periods).
CREATE TABLE timetable_settings (
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  periods_per_day smallint NOT NULL CHECK (periods_per_day BETWEEN 1 AND 12),
  -- [{ "period": 1, "startTime": "08:30", "endTime": "09:15" }, ...], one per period (checked by the API).
  bells jsonb NOT NULL CHECK (jsonb_typeof(bells) = 'array' AND jsonb_array_length(bells) = periods_per_day),
  lunch_after smallint NOT NULL,
  lunch_starts time NOT NULL,
  lunch_ends time NOT NULL,
  working_days smallint[] NOT NULL,
  updated_by uuid, -- users.id of the person who saved them (no foreign key: users are platform-level)
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, academic_year_id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  CHECK (lunch_after >= 1 AND lunch_after < periods_per_day),
  CHECK (lunch_ends > lunch_starts),
  CHECK (cardinality(working_days) BETWEEN 1 AND 6 AND working_days <@ ARRAY[1, 2, 3, 4, 5, 6]::smallint[])
);

-- ── 2. Subject teachers ───────────────────────────────────────────────────────────────────────────────────────────
-- Section × subject → teacher (Timetable → Settings). New cells and Auto-fill use it; lessons keep their own teacher.
CREATE TABLE subject_teachers (
  school_id uuid NOT NULL REFERENCES schools (id),
  section_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  teacher_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Leads with school_id: also the index for the section foreign key.
  PRIMARY KEY (school_id, section_id, subject_id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, teacher_id) REFERENCES staff (school_id, id)
);
CREATE INDEX subject_teachers_subject_idx ON subject_teachers (school_id, subject_id);
CREATE INDEX subject_teachers_teacher_idx ON subject_teachers (school_id, teacher_id);

-- ── 3. The weekly lessons ─────────────────────────────────────────────────────────────────────────────────────────
-- One lesson per section, weekday and period; the week repeats. The year is carried so a teacher's clash is checked
-- within one academic year (next year's sections are new rows).
CREATE TABLE timetable_slots (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  section_id uuid NOT NULL,
  day smallint NOT NULL CHECK (day BETWEEN 1 AND 6), -- 1 = Monday … 6 = Saturday
  period smallint NOT NULL CHECK (period BETWEEN 1 AND 12),
  subject_id uuid NOT NULL,
  teacher_id uuid NOT NULL,
  room text CHECK (btrim(room) <> '' AND length(room) <= 60),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One lesson per cell (the section fixes the year). Also the index for the section foreign key.
  UNIQUE (school_id, academic_year_id, section_id, day, period),
  -- A teacher is never in two sections at once. The API refuses a clash with a readable 409 first; this holds it
  -- even for two saves racing each other.
  UNIQUE (school_id, academic_year_id, teacher_id, day, period),
  FOREIGN KEY (school_id, academic_year_id, section_id) REFERENCES sections (school_id, academic_year_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, teacher_id) REFERENCES staff (school_id, id)
);
CREATE INDEX timetable_slots_subject_idx ON timetable_slots (school_id, subject_id);
CREATE INDEX timetable_slots_teacher_idx ON timetable_slots (school_id, teacher_id);

-- ── 4. Substitutions ──────────────────────────────────────────────────────────────────────────────────────────────
-- A teacher covering another teacher's lesson on one date. The subject and the teacher away are the lesson's when it
-- was assigned, so the record stays true if the week is edited later.
CREATE TABLE substitutions (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  on_date date NOT NULL CHECK (extract(isodow FROM on_date) <> 7), -- never a Sunday
  section_id uuid NOT NULL,
  period smallint NOT NULL CHECK (period BETWEEN 1 AND 12),
  subject_id uuid NOT NULL,
  absent_teacher_id uuid NOT NULL,
  substitute_id uuid NOT NULL,
  assigned_at timestamptz NOT NULL,
  assigned_by uuid, -- users.id
  notified_at timestamptz, -- "Notify teachers" sent it
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One substitute per lesson and date.
  UNIQUE (school_id, on_date, section_id, period),
  -- A substitute covers one class at a time. Leads with school_id: also the index for the date's list.
  UNIQUE (school_id, on_date, period, substitute_id),
  CHECK (substitute_id <> absent_teacher_id),
  FOREIGN KEY (school_id, academic_year_id, section_id) REFERENCES sections (school_id, academic_year_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, absent_teacher_id) REFERENCES staff (school_id, id),
  FOREIGN KEY (school_id, substitute_id) REFERENCES staff (school_id, id)
);
CREATE INDEX substitutions_section_idx ON substitutions (school_id, academic_year_id, section_id, on_date);
CREATE INDEX substitutions_subject_idx ON substitutions (school_id, subject_id);
CREATE INDEX substitutions_absent_idx ON substitutions (school_id, absent_teacher_id, on_date);
CREATE INDEX substitutions_substitute_idx ON substitutions (school_id, substitute_id, on_date);

-- ── 5. updated_at, isolation, grants ──────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER timetable_settings_updated_at BEFORE UPDATE ON timetable_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER subject_teachers_updated_at BEFORE UPDATE ON subject_teachers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER timetable_slots_updated_at BEFORE UPDATE ON timetable_slots
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER substitutions_updated_at BEFORE UPDATE ON substitutions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation(t::regclass)
FROM unnest(ARRAY['timetable_settings', 'subject_teachers', 'timetable_slots', 'substitutions']) AS t;

GRANT SELECT, INSERT, UPDATE, DELETE ON timetable_settings, subject_teachers, timetable_slots, substitutions TO app_user;
GRANT SELECT ON timetable_settings, subject_teachers, timetable_slots, substitutions TO platform_app;

-- ── 6. The message log learns a new purpose ───────────────────────────────────────────────────────────────────────
-- "Notify teachers" (Timetable → Substitutions) goes through the message gateway like everything else; its rows are
-- logged as 'substitution' (shared/uat.ts MESSAGE_PURPOSES). Expand only: the old values stay valid.
ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check
  CHECK (purpose IN ('sign_in_code', 'reset_code', 'invite', 'test_message', 'substitution'));

-- ── 7. The training sandbox's reset deletes the timetable with the people it names ─────────────────────────────────
-- 0011's reset_training_sandbox, plus the lessons, subject teachers and substitutions (they refer to staff the reset
-- deletes). The settings stay with the structure (years, classes, sections, subjects, bell periods). Otherwise as 0011.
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

-- CREATE OR REPLACE resets the function's settings: pin its search_path again (as 0011 did), and keep it platform
-- only (the grants survive a replace; restated so the file says so).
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
