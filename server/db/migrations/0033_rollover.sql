-- 0033: the student lifecycle and the year rollover (Prompt 34; PRD CORE-5, CORE-6).
-- Forward-only: never edit this file once merged; add a new numbered migration instead. (Numbered by the main session
-- at merge.)
--
-- 1. academic_years.archived_at: a year that has been rolled over is ARCHIVED, read-only from then on. An archived
--    year never changes again and can never be the current year; a year is archived only by a committed rollover
--    (rollover_runs); and the current year can't be moved past a year whose students are still in class, so the only
--    way forward from a year with students is the rollover.
-- 2. app_year_id(): the academic year a request works in: the school's current year, or the year named by the
--    transaction's app.view_year (a label, set by withSchool from the X-Academic-Year header, so an archived year can
--    be read with every screen the current year has). Every "this year" read in the API resolves through it.
-- 3. The archive guards: a row of an archived year can't be added, changed or deleted, on every table keyed by the
--    year itself or by one of its sections, fee accounts or exams. They also make the rollover safe against a write
--    racing it: each guard takes a KEY SHARE lock on the year's row, and the commit takes that row FOR UPDATE before it
--    reads anything, so a payment (or any other write) either commits first and is seen, or waits and is refused.
-- 4. The student lifecycle as a state machine: students.status moves only along the allowed transitions (a trigger),
--    and every move has its dated row in student_lifecycle_events from the same transaction: a deferred constraint
--    trigger checks at commit and, for a writer that brought none (the previous release during a rolling deploy),
--    records the event itself, so a status never changes without its history. The history is append-only.
--    fee_payments' key to its gateway payment no longer includes the account: a payment for an order made before a
--    rollover is posted to the student's account in the new year.
-- 5. student_certificates: transfer certificates, numbered from the school's gapless 'tc' series (number_series,
--    0008) inside the write, with what the certificate says frozen in the row. Append-only.
-- 6. rollover_runs, rollover_decisions, rollover_fee_carries: the one rollover a school does from a year (made ready,
--    then committed once, by an admin: a policy checks the transaction's actor), the office's exceptions (detained,
--    leaving, another section), and each balance carried forward with the opening-balance ledger entry it became.
--
-- THE ONE BYPASS, like the fee ledger's (0017): a transaction may change or delete archived-year rows and these
-- records only when it has set app.year_purge to the school's id AND that school is the demo school, a training
-- sandbox or a draft school that never started setup (schools whose records aren't real). The seed's --reset and the
-- demo reset (src/db/seed/load.ts deleteSchoolRows) set it, and reset_training_sandbox below sets it inside the
-- database; a source scan keeps the setting to those places. Any role can set a custom setting, so the setting only
-- stops accidents: the school check is the guarantee.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys, an index for each foreign key,
-- forced RLS through enable_school_isolation (with 0006's read-only policies for suspended schools), explicit grants.
SET LOCAL ROLE migrator;

-- ── 1. Archived years ───────────────────────────────────────────────────────────────────────────────────────────────

ALTER TABLE academic_years ADD COLUMN archived_at timestamptz;
ALTER TABLE academic_years
  ADD CONSTRAINT academic_years_archived_not_current CHECK (NOT (is_current AND archived_at IS NOT NULL));

-- True when this transaction asked to purge the school's archived records and the school's records aren't real.
CREATE FUNCTION app_year_purge(p_school_id uuid) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT coalesce(current_setting('app.year_purge', true), '') = p_school_id::text
     AND EXISTS (
       SELECT 1 FROM schools s
        WHERE s.id = p_school_id AND (s.is_demo OR s.is_training OR s.lifecycle_state = 'draft')
     )
$$;

-- ── 2. The year a request works in ──────────────────────────────────────────────────────────────────────────────────
-- For app_user only: row-level security limits academic_years to the transaction's school, so a label can only ever
-- name one of the school's own years. A label the school doesn't have gives NULL (no rows), never the current year.
CREATE FUNCTION app_year_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT CASE
           WHEN v.label ~ '^[0-9]{4}-[0-9]{2}$' THEN (SELECT y.id FROM academic_years y WHERE y.label = v.label)
           ELSE (SELECT y.id FROM academic_years y WHERE y.is_current ORDER BY y.starts_on DESC LIMIT 1)
         END
    FROM (SELECT coalesce(current_setting('app.view_year', true), '') AS label) AS v
$$;

-- ── 3. The archive guards ───────────────────────────────────────────────────────────────────────────────────────────

-- Refuses the write when the year is archived. FOR KEY SHARE: the rollover's commit holds the row FOR UPDATE from
-- before it reads a balance until it commits, so a write to the year waits here and then sees the year archived.
CREATE FUNCTION year_archive_check(p_school_id uuid, p_year_id uuid, p_table text) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_archived timestamptz;
BEGIN
  IF p_year_id IS NULL THEN
    RETURN;
  END IF;
  SELECT y.archived_at INTO v_archived FROM academic_years y WHERE y.id = p_year_id FOR KEY SHARE;
  IF v_archived IS NOT NULL AND NOT app_year_purge(p_school_id) THEN
    RAISE EXCEPTION '%: the academic year is archived and read-only', p_table
      USING ERRCODE = 'YA001', HINT = 'An archived year can be read, never changed.';
  END IF;
END
$$;

-- A table with the year on the row.
CREATE FUNCTION year_guard_direct() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM year_archive_check(OLD.school_id, OLD.academic_year_id, TG_TABLE_NAME);
  END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.academic_year_id IS DISTINCT FROM OLD.academic_year_id) THEN
    PERFORM year_archive_check(NEW.school_id, NEW.academic_year_id, TG_TABLE_NAME);
  END IF;
  RETURN coalesce(NEW, OLD);
END
$$;

-- A table whose rows belong to a section (the section is of one year).
CREATE FUNCTION year_guard_section() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM year_archive_check(OLD.school_id,
      (SELECT s.academic_year_id FROM sections s WHERE s.id = OLD.section_id), TG_TABLE_NAME);
  END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.section_id IS DISTINCT FROM OLD.section_id) THEN
    PERFORM year_archive_check(NEW.school_id,
      (SELECT s.academic_year_id FROM sections s WHERE s.id = NEW.section_id), TG_TABLE_NAME);
  END IF;
  RETURN coalesce(NEW, OLD);
END
$$;

-- A table whose rows belong to a fee account (the account is of one year).
CREATE FUNCTION year_guard_account() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM year_archive_check(OLD.school_id,
      (SELECT a.academic_year_id FROM fee_accounts a WHERE a.id = OLD.account_id), TG_TABLE_NAME);
  END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.account_id IS DISTINCT FROM OLD.account_id) THEN
    PERFORM year_archive_check(NEW.school_id,
      (SELECT a.academic_year_id FROM fee_accounts a WHERE a.id = NEW.account_id), TG_TABLE_NAME);
  END IF;
  RETURN coalesce(NEW, OLD);
END
$$;

-- A table whose rows belong to an exam (the exam is of one year).
CREATE FUNCTION year_guard_exam() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM year_archive_check(OLD.school_id,
      (SELECT e.academic_year_id FROM exams e WHERE e.id = OLD.exam_id), TG_TABLE_NAME);
  END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.exam_id IS DISTINCT FROM OLD.exam_id) THEN
    PERFORM year_archive_check(NEW.school_id,
      (SELECT e.academic_year_id FROM exams e WHERE e.id = NEW.exam_id), TG_TABLE_NAME);
  END IF;
  RETURN coalesce(NEW, OLD);
END
$$;

-- Marks belong to a paper, the paper to an exam.
CREATE FUNCTION year_guard_paper() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM year_archive_check(OLD.school_id,
      (SELECT e.academic_year_id FROM exam_papers p JOIN exams e ON e.id = p.exam_id WHERE p.id = OLD.paper_id),
      TG_TABLE_NAME);
  END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.paper_id IS DISTINCT FROM OLD.paper_id) THEN
    PERFORM year_archive_check(NEW.school_id,
      (SELECT e.academic_year_id FROM exam_papers p JOIN exams e ON e.id = p.exam_id WHERE p.id = NEW.paper_id),
      TG_TABLE_NAME);
  END IF;
  RETURN coalesce(NEW, OLD);
END
$$;

-- Attendance marks belong to a register, the register to a section.
CREATE FUNCTION year_guard_register() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM year_archive_check(OLD.school_id,
      (SELECT s.academic_year_id FROM attendance_registers r JOIN sections s ON s.id = r.section_id
        WHERE r.id = OLD.register_id),
      TG_TABLE_NAME);
  END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.register_id IS DISTINCT FROM OLD.register_id) THEN
    PERFORM year_archive_check(NEW.school_id,
      (SELECT s.academic_year_id FROM attendance_registers r JOIN sections s ON s.id = r.section_id
        WHERE r.id = NEW.register_id),
      TG_TABLE_NAME);
  END IF;
  RETURN coalesce(NEW, OLD);
END
$$;

-- Syllabus chapters belong to a plan, the plan to a section.
CREATE FUNCTION year_guard_plan() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM year_archive_check(OLD.school_id,
      (SELECT s.academic_year_id FROM syllabus_plans p JOIN sections s ON s.id = p.section_id WHERE p.id = OLD.plan_id),
      TG_TABLE_NAME);
  END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.plan_id IS DISTINCT FROM OLD.plan_id) THEN
    PERFORM year_archive_check(NEW.school_id,
      (SELECT s.academic_year_id FROM syllabus_plans p JOIN sections s ON s.id = p.section_id WHERE p.id = NEW.plan_id),
      TG_TABLE_NAME);
  END IF;
  RETURN coalesce(NEW, OLD);
END
$$;

DO $$
DECLARE
  t text;
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['app_year_purge(uuid)', 'app_year_id()', 'year_archive_check(uuid, uuid, text)',
    'year_guard_direct()', 'year_guard_section()', 'year_guard_account()', 'year_guard_exam()', 'year_guard_paper()',
    'year_guard_register()', 'year_guard_plan()']
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, %I, pg_temp', fn, current_schema());
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
  END LOOP;

  -- The year is on the row.
  FOREACH t IN ARRAY ARRAY[
    'sections', 'enrolments', 'holidays', 'timetable_settings', 'timetable_slots', 'substitutions', 'fee_structures',
    'route_fees', 'student_routes', 'one_time_heads', 'concession_rules', 'fee_accounts', 'late_fee_rules', 'exams',
    'staff_leave_requests', 'leave_balance_entries'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION year_guard_direct()',
      t || '_year_archived', t
    );
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_year_archived');
  END LOOP;
  -- Through the section.
  FOREACH t IN ARRAY ARRAY['attendance_registers', 'section_headcounts', 'subject_teachers', 'homework', 'syllabus_plans']
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION year_guard_section()',
      t || '_year_archived', t
    );
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_year_archived');
  END LOOP;
  -- Through the fee account: the ledger, the money taken, and what is asked of an account.
  FOREACH t IN ARRAY ARRAY['ledger_entries', 'fee_payments', 'concession_requests', 'fee_refunds'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION year_guard_account()',
      t || '_year_archived', t
    );
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_year_archived');
  END LOOP;
  -- Through the exam.
  FOREACH t IN ARRAY ARRAY['exam_papers', 'report_cards'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION year_guard_exam()',
      t || '_year_archived', t
    );
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_year_archived');
  END LOOP;
  CREATE TRIGGER marks_year_archived BEFORE INSERT OR UPDATE OR DELETE ON marks
    FOR EACH ROW EXECUTE FUNCTION year_guard_paper();
  ALTER TABLE marks ENABLE ALWAYS TRIGGER marks_year_archived;
  CREATE TRIGGER attendance_marks_year_archived BEFORE INSERT OR UPDATE OR DELETE ON attendance_marks
    FOR EACH ROW EXECUTE FUNCTION year_guard_register();
  ALTER TABLE attendance_marks ENABLE ALWAYS TRIGGER attendance_marks_year_archived;
  -- The moderation trail belongs to a paper, like the marks it changes; a syllabus chapter to its plan.
  CREATE TRIGGER mark_moderations_year_archived BEFORE INSERT OR UPDATE OR DELETE ON mark_moderations
    FOR EACH ROW EXECUTE FUNCTION year_guard_paper();
  ALTER TABLE mark_moderations ENABLE ALWAYS TRIGGER mark_moderations_year_archived;
  CREATE TRIGGER syllabus_chapters_year_archived BEFORE INSERT OR UPDATE OR DELETE ON syllabus_chapters
    FOR EACH ROW EXECUTE FUNCTION year_guard_plan();
  ALTER TABLE syllabus_chapters ENABLE ALWAYS TRIGGER syllabus_chapters_year_archived;
  -- A report card's remarks belong to an exam; an attendance correction to a register.
  CREATE TRIGGER report_card_notes_year_archived BEFORE INSERT OR UPDATE OR DELETE ON report_card_notes
    FOR EACH ROW EXECUTE FUNCTION year_guard_exam();
  ALTER TABLE report_card_notes ENABLE ALWAYS TRIGGER report_card_notes_year_archived;
  CREATE TRIGGER attendance_corrections_year_archived BEFORE INSERT OR UPDATE OR DELETE ON attendance_corrections
    FOR EACH ROW EXECUTE FUNCTION year_guard_register();
  ALTER TABLE attendance_corrections ENABLE ALWAYS TRIGGER attendance_corrections_year_archived;
END
$$;
GRANT EXECUTE ON FUNCTION app_year_id() TO app_user;
-- The guards run as whoever writes the row.
GRANT EXECUTE ON FUNCTION app_year_purge(uuid), year_archive_check(uuid, uuid, text) TO app_user, platform_app;

-- ── 4. The student lifecycle ────────────────────────────────────────────────────────────────────────────────────────

-- The one rollover a school does from a year (section 6 fills it in; the lifecycle's events name it).
CREATE TABLE rollover_runs (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  from_year_id uuid NOT NULL,
  to_year_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'committed')),
  -- What was committed: the plan's hash, its figures, and the warnings the person ticked.
  plan_hash text CHECK (plan_hash ~ '^[0-9a-f]{64}$'),
  summary jsonb CHECK (summary IS NULL OR jsonb_typeof(summary) = 'object'),
  acknowledged text[] NOT NULL DEFAULT '{}',
  prepared_by uuid,
  prepared_by_name text NOT NULL CHECK (btrim(prepared_by_name) <> '' AND length(prepared_by_name) <= 200),
  prepared_at timestamptz NOT NULL DEFAULT now(),
  committed_by uuid,
  committed_by_name text CHECK (committed_by_name IS NULL OR (btrim(committed_by_name) <> '' AND length(committed_by_name) <= 200)),
  committed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- A year is rolled over once, into one year. Both lead with school_id; also the indexes for the year foreign keys.
  CONSTRAINT rollover_runs_one_per_year UNIQUE (school_id, from_year_id),
  CONSTRAINT rollover_runs_one_into_year UNIQUE (school_id, to_year_id),
  FOREIGN KEY (school_id, from_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, to_year_id) REFERENCES academic_years (school_id, id),
  CHECK (from_year_id <> to_year_id),
  CHECK (
    (status = 'committed')
    = (committed_at IS NOT NULL AND committed_by IS NOT NULL AND committed_by_name IS NOT NULL
       AND plan_hash IS NOT NULL AND summary IS NOT NULL)
  ),
  CHECK (status = 'committed' OR (committed_at IS NULL AND committed_by IS NULL AND committed_by_name IS NULL))
);

CREATE TABLE student_lifecycle_events (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  -- The order events were recorded in (assigned at insert, like the ledger's entry_no): "the latest leaving" means
  -- the highest event_no, whatever the clocks or the dates say.
  event_no bigint GENERATED ALWAYS AS IDENTITY,
  student_id uuid NOT NULL,
  -- shared/student-lifecycle.ts LIFECYCLE_EVENT_KINDS.
  kind text NOT NULL
    CHECK (kind IN ('admitted', 'section_changed', 'withdrawn', 'reinstated', 'promoted', 'detained', 'graduated')),
  -- The day it took effect (a withdrawal's last day), which the office may date a little back.
  effective_on date NOT NULL,
  from_status text CHECK (from_status IN ('active', 'withdrawn', 'graduated')),
  to_status text NOT NULL CHECK (to_status IN ('active', 'withdrawn', 'graduated')),
  -- The year it happened in, and the places in class it closed and opened.
  academic_year_id uuid,
  from_enrolment_id uuid,
  to_enrolment_id uuid,
  -- A withdrawal says why (shared/student-lifecycle.ts WITHDRAWAL_REASONS).
  reason_code text CHECK (reason_code IN ('transfer', 'relocation', 'financial', 'medical', 'year_end', 'other')),
  note text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 500)),
  -- Written by the year rollover.
  rollover_run_id uuid,
  -- The transaction that wrote it (stamped by a trigger): a change of status needs its event from the SAME one.
  txid bigint NOT NULL,
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, from_enrolment_id) REFERENCES enrolments (school_id, id),
  FOREIGN KEY (school_id, to_enrolment_id) REFERENCES enrolments (school_id, id),
  FOREIGN KEY (school_id, rollover_run_id) REFERENCES rollover_runs (school_id, id),
  -- What each kind does to the status (shared/student-lifecycle.ts EVENT_STATUS).
  CHECK (
    CASE kind
      WHEN 'admitted' THEN from_status IS NULL AND to_status = 'active'
      WHEN 'withdrawn' THEN from_status = 'active' AND to_status = 'withdrawn'
      WHEN 'graduated' THEN from_status = 'active' AND to_status = 'graduated'
      WHEN 'reinstated' THEN from_status IN ('withdrawn', 'graduated') AND to_status = 'active'
      ELSE from_status = 'active' AND to_status = 'active'
    END
  ),
  CHECK ((kind = 'withdrawn') = (reason_code IS NOT NULL)),
  CHECK (kind NOT IN ('promoted', 'detained') OR rollover_run_id IS NOT NULL)
);
-- A student's history, newest first. Also the index for the student foreign key.
CREATE INDEX student_lifecycle_events_student_idx
  ON student_lifecycle_events (school_id, student_id, effective_on DESC, event_no DESC);
CREATE INDEX student_lifecycle_events_year_idx ON student_lifecycle_events (school_id, academic_year_id);
CREATE INDEX student_lifecycle_events_from_idx ON student_lifecycle_events (school_id, from_enrolment_id);
CREATE INDEX student_lifecycle_events_to_idx ON student_lifecycle_events (school_id, to_enrolment_id);
CREATE INDEX student_lifecycle_events_run_idx ON student_lifecycle_events (school_id, rollover_run_id);

CREATE FUNCTION student_lifecycle_events_stamp() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.txid := txid_current();
  RETURN NEW;
END
$$;
CREATE TRIGGER student_lifecycle_events_stamp BEFORE INSERT ON student_lifecycle_events
  FOR EACH ROW EXECUTE FUNCTION student_lifecycle_events_stamp();
ALTER TABLE student_lifecycle_events ENABLE ALWAYS TRIGGER student_lifecycle_events_stamp;

-- The state machine (shared/student-lifecycle.ts STATUS_TRANSITIONS): a student leaves (withdrawn or graduated) from
-- active only, and comes back to active only. Withdrawn never becomes graduated, nor the other way round.
CREATE FUNCTION students_status_transition() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT (
    (OLD.status = 'active' AND NEW.status IN ('withdrawn', 'graduated'))
    OR (OLD.status IN ('withdrawn', 'graduated') AND NEW.status = 'active')
  ) THEN
    RAISE EXCEPTION 'a student can''t go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'SL001', HINT = 'Withdrawn and graduated students come back through a reinstatement.';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER students_status_transition BEFORE UPDATE OF status ON students
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION students_status_transition();
ALTER TABLE students ENABLE ALWAYS TRIGGER students_status_transition;

-- Every change of status has its event from the same transaction (checked when it commits, so the order of the two
-- writes doesn't matter). A writer that brought none gets one written for it here, dated today: the API always brings
-- its own (with the reason, the last day and who did it); this is for anything else, above all the previous release
-- still running while this migration is already applied (expand first: its status changes must keep working).
CREATE FUNCTION students_status_needs_event() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM student_lifecycle_events e
     WHERE e.school_id = NEW.school_id AND e.student_id = NEW.id AND e.from_status = OLD.status
       AND e.to_status = NEW.status AND e.txid = txid_current()
  ) THEN
    INSERT INTO student_lifecycle_events (id, school_id, student_id, kind, effective_on, from_status, to_status,
                                          reason_code, note, txid, created_by_name)
    VALUES (gen_random_uuid(), NEW.school_id, NEW.id,
            CASE NEW.status WHEN 'withdrawn' THEN 'withdrawn' WHEN 'graduated' THEN 'graduated' ELSE 'reinstated' END,
            (now() AT TIME ZONE 'Asia/Kolkata')::date, OLD.status, NEW.status,
            CASE NEW.status WHEN 'withdrawn' THEN 'other' END,
            'Recorded by the database: the change came without its event', 0, 'School OS');
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER students_status_needs_event AFTER UPDATE OF status ON students
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION students_status_needs_event();
ALTER TABLE students ENABLE ALWAYS TRIGGER students_status_needs_event;

-- Students who left before this migration get the event their status implies, so their history starts with it and a
-- transfer certificate can name it: dated by the enrolment it closed (else the day the record last changed).
INSERT INTO student_lifecycle_events (id, school_id, student_id, kind, effective_on, from_status, to_status,
                                      academic_year_id, from_enrolment_id, reason_code, note, txid, created_by_name)
SELECT gen_random_uuid(), s.id_school, s.id, CASE s.status WHEN 'graduated' THEN 'graduated' ELSE 'withdrawn' END,
       coalesce(e.ends_on, (s.updated_at AT TIME ZONE 'Asia/Kolkata')::date), 'active', s.status,
       e.academic_year_id, e.id, CASE s.status WHEN 'withdrawn' THEN 'other' END,
       'Recorded before the lifecycle history began', txid_current(), 'School OS'
  FROM (SELECT st.id, st.school_id AS id_school, st.status, st.updated_at FROM students st
         WHERE st.status IN ('withdrawn', 'graduated')) s
  LEFT JOIN LATERAL (
    SELECT en.id, en.academic_year_id, en.ends_on FROM enrolments en
     WHERE en.school_id = s.id_school AND en.student_id = s.id AND en.status <> 'active'
     ORDER BY en.ends_on DESC NULLS LAST, en.created_at DESC LIMIT 1
  ) e ON true;

-- ── 5. Certificates ─────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE student_certificates (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  student_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('transfer')),
  -- "2026-27": the series (number_series.financial_year) it was numbered from, and its number there.
  financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  -- As printed: the school's format (schools.number_formats.tc) with the year and the number.
  certificate_no text NOT NULL CHECK (btrim(certificate_no) <> '' AND length(certificate_no) <= 60),
  -- The leaving it certifies (a withdrawal or a graduation): one certificate each.
  lifecycle_event_id uuid NOT NULL,
  issued_on date NOT NULL,
  -- What the certificate says, frozen (shared/student-lifecycle.ts TransferCertificateData).
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object' AND pg_column_size(data) < 16384),
  issued_by uuid,
  issued_by_name text NOT NULL CHECK (btrim(issued_by_name) <> '' AND length(issued_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CONSTRAINT student_certificates_one_number UNIQUE (school_id, kind, financial_year, seq),
  CONSTRAINT student_certificates_one_no UNIQUE (school_id, kind, certificate_no),
  CONSTRAINT student_certificates_one_per_leaving UNIQUE (school_id, lifecycle_event_id, kind),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, lifecycle_event_id) REFERENCES student_lifecycle_events (school_id, id)
);
CREATE INDEX student_certificates_student_idx ON student_certificates (school_id, student_id, issued_on DESC);

-- Gapless: a certificate carries the number its own transaction just took from the series (the row is locked from
-- the taking to the commit), so a number is never skipped, reused or made up. An AFTER trigger: row-level security
-- has already refused a row for another school by the time it looks the series up.
CREATE FUNCTION student_certificates_number() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.kind = 'transfer' AND NOT EXISTS (
    SELECT 1 FROM number_series n
     WHERE n.school_id = NEW.school_id AND n.kind = 'tc' AND n.financial_year = NEW.financial_year
       AND n.next_value = NEW.seq + 1
  ) THEN
    RAISE EXCEPTION 'a certificate takes the next number of its series'
      USING ERRCODE = 'SL003', HINT = 'Take the number from number_series in the same transaction.';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER student_certificates_number AFTER INSERT ON student_certificates
  FOR EACH ROW EXECUTE FUNCTION student_certificates_number();
ALTER TABLE student_certificates ENABLE ALWAYS TRIGGER student_certificates_number;

-- ── 6. The rollover's records ───────────────────────────────────────────────────────────────────────────────────────

-- The office's exceptions to the usual path (promoted to the next class, same section letter), kept with the run.
CREATE TABLE rollover_decisions (
  school_id uuid NOT NULL REFERENCES schools (id),
  run_id uuid NOT NULL,
  student_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('promote', 'detain', 'leave')),
  -- Another section of the new year than the usual one (never for a student who leaves).
  to_section_id uuid,
  note text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 300)),
  decided_by uuid,
  decided_by_name text NOT NULL CHECK (btrim(decided_by_name) <> '' AND length(decided_by_name) <= 200),
  decided_at timestamptz NOT NULL DEFAULT now(),
  -- Leads with school_id; also the index for the run foreign key.
  PRIMARY KEY (school_id, run_id, student_id),
  FOREIGN KEY (school_id, run_id) REFERENCES rollover_runs (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, to_section_id) REFERENCES sections (school_id, id),
  CHECK (action <> 'leave' OR to_section_id IS NULL),
  -- "Promote" is the usual path: it is only an exception with another section.
  CHECK (action <> 'promote' OR to_section_id IS NOT NULL)
);
CREATE INDEX rollover_decisions_student_idx ON rollover_decisions (school_id, student_id);
CREATE INDEX rollover_decisions_section_idx ON rollover_decisions (school_id, to_section_id);

-- Each balance carried forward: the old account, the new one, and the opening-balance entry it became (the composite
-- key ties the row to an opening_balance entry of exactly that amount on the new account).
CREATE TABLE rollover_fee_carries (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  run_id uuid NOT NULL,
  student_id uuid NOT NULL,
  from_account_id uuid NOT NULL,
  to_account_id uuid NOT NULL,
  -- Signed, like the ledger: positive is owed, negative is credit held.
  amount_paise bigint NOT NULL CHECK (amount_paise <> 0 AND amount_paise BETWEEN -1000000000 AND 1000000000),
  ledger_entry_id uuid NOT NULL,
  entry_type text NOT NULL DEFAULT 'opening_balance' CHECK (entry_type = 'opening_balance'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- An account's balance is carried once.
  CONSTRAINT rollover_fee_carries_once UNIQUE (school_id, from_account_id),
  CONSTRAINT rollover_fee_carries_entry UNIQUE (school_id, ledger_entry_id),
  FOREIGN KEY (school_id, run_id) REFERENCES rollover_runs (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, from_account_id) REFERENCES fee_accounts (school_id, id),
  FOREIGN KEY (school_id, to_account_id, ledger_entry_id, amount_paise, entry_type)
    REFERENCES ledger_entries (school_id, account_id, id, amount_paise, entry_type),
  CHECK (from_account_id <> to_account_id)
);
CREATE INDEX rollover_fee_carries_run_idx ON rollover_fee_carries (school_id, run_id);
CREATE INDEX rollover_fee_carries_student_idx ON rollover_fee_carries (school_id, student_id);
CREATE INDEX rollover_fee_carries_to_idx
  ON rollover_fee_carries (school_id, to_account_id, ledger_entry_id, amount_paise, entry_type);

-- Who may commit: the route requires rollover.commit, and Postgres checks again that the transaction's actor (set by
-- withSchool) is an enabled person who holds admin in this school, as for the permission table (0005). It defends
-- against code that forgets its check or runs the write as the wrong person, not against a compromised app_user.
CREATE FUNCTION app_may_commit_rollover() RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT coalesce(app_actor_role() = 'admin', false) AND EXISTS (
    SELECT 1 FROM user_roles ur JOIN users u ON u.id = ur.user_id
    WHERE ur.school_id = app_school_id() AND ur.user_id = app_actor_id() AND ur.role = app_actor_role()
      AND u.disabled_at IS NULL
  )
$$;

-- A run: the year after its own, draft to committed once, and nothing about it changes after that.
CREATE FUNCTION rollover_runs_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT app_year_purge(OLD.school_id) THEN
      RAISE EXCEPTION 'a rollover is a permanent record: DELETE is not allowed' USING ERRCODE = 'YA002';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'a rollover starts as a draft' USING ERRCODE = 'YA002';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'committed' AND NOT app_year_purge(OLD.school_id) THEN
    RAISE EXCEPTION 'a committed rollover can''t change' USING ERRCODE = 'YA002';
  END IF;
  IF NEW.from_year_id <> OLD.from_year_id OR NEW.to_year_id <> OLD.to_year_id THEN
    RAISE EXCEPTION 'a rollover''s years can''t change' USING ERRCODE = 'YA002';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER rollover_runs_guard BEFORE INSERT OR UPDATE OR DELETE ON rollover_runs
  FOR EACH ROW EXECUTE FUNCTION rollover_runs_guard();
ALTER TABLE rollover_runs ENABLE ALWAYS TRIGGER rollover_runs_guard;

-- From a year to the year right after it, neither archived. An AFTER trigger: row-level security has already
-- refused a row for another school by the time it looks the years up.
CREATE FUNCTION rollover_runs_years() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM academic_years f JOIN academic_years t ON t.school_id = f.school_id
     WHERE f.id = NEW.from_year_id AND t.id = NEW.to_year_id AND f.school_id = NEW.school_id
       AND t.starts_on = (f.starts_on + interval '1 year')::date AND f.archived_at IS NULL AND t.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'a rollover goes from a year to the year right after it' USING ERRCODE = 'YA002';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER rollover_runs_years AFTER INSERT ON rollover_runs
  FOR EACH ROW EXECUTE FUNCTION rollover_runs_years();
ALTER TABLE rollover_runs ENABLE ALWAYS TRIGGER rollover_runs_years;
CREATE TRIGGER rollover_runs_updated_at BEFORE UPDATE ON rollover_runs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Exceptions change only while their run is a draft; afterwards they are the record of what was decided.
CREATE FUNCTION rollover_decisions_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_run uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.run_id ELSE NEW.run_id END;
  v_school uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.school_id ELSE NEW.school_id END;
BEGIN
  IF EXISTS (SELECT 1 FROM rollover_runs r WHERE r.id = v_run AND r.status = 'committed')
     AND NOT app_year_purge(v_school) THEN
    RAISE EXCEPTION 'the rollover is committed: its decisions can''t change' USING ERRCODE = 'YA002';
  END IF;
  RETURN coalesce(NEW, OLD);
END
$$;
CREATE TRIGGER rollover_decisions_guard BEFORE INSERT OR UPDATE OR DELETE ON rollover_decisions
  FOR EACH ROW EXECUTE FUNCTION rollover_decisions_guard();
ALTER TABLE rollover_decisions ENABLE ALWAYS TRIGGER rollover_decisions_guard;

-- The year's own row: an archived year never changes; a year is archived only by its committed rollover; and the
-- current year can't move past an earlier year whose students are still in class (that is what the rollover is for).
CREATE FUNCTION academic_years_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.archived_at IS NOT NULL AND NOT app_year_purge(OLD.school_id) THEN
      RAISE EXCEPTION 'academic_years: the academic year is archived and read-only' USING ERRCODE = 'YA001';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'a year is archived by its rollover, never created archived' USING ERRCODE = 'YA002';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.archived_at IS NOT NULL THEN
    IF app_year_purge(OLD.school_id) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'academic_years: the academic year is archived and read-only' USING ERRCODE = 'YA001';
  END IF;
  IF NEW.archived_at IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM rollover_runs r
     WHERE r.school_id = NEW.school_id AND r.from_year_id = NEW.id AND r.status = 'committed'
  ) THEN
    RAISE EXCEPTION 'a year is archived only by its committed rollover' USING ERRCODE = 'YA002';
  END IF;
  IF NEW.is_current AND NOT OLD.is_current AND EXISTS (
    SELECT 1 FROM academic_years y
     WHERE y.school_id = NEW.school_id AND y.id <> NEW.id AND y.archived_at IS NULL AND y.starts_on < NEW.starts_on
       AND EXISTS (
         SELECT 1 FROM enrolments e
          WHERE e.school_id = y.school_id AND e.academic_year_id = y.id AND e.status = 'active'
       )
  ) THEN
    RAISE EXCEPTION 'an earlier year still has students in class: move to the next year with the year rollover'
      USING ERRCODE = 'YA003';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER academic_years_guard BEFORE INSERT OR UPDATE OR DELETE ON academic_years
  FOR EACH ROW EXECUTE FUNCTION academic_years_guard();
ALTER TABLE academic_years ENABLE ALWAYS TRIGGER academic_years_guard;

-- Append-only: the lifecycle's history, certificates and the carried balances are never changed (UPDATE and TRUNCATE
-- refused for every role), and deleted only under the purge above.
CREATE FUNCTION lifecycle_records_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation', HINT = 'Record a new entry instead.';
END
$$;
CREATE FUNCTION lifecycle_records_guard_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT app_year_purge(OLD.school_id) THEN
    RAISE EXCEPTION '% is a permanent record: DELETE is not allowed', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation', HINT = 'Record a new entry instead.';
  END IF;
  RETURN OLD;
END
$$;
DO $$
DECLARE
  t text;
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['students_status_needs_event()', 'student_certificates_number()',
    'app_may_commit_rollover()', 'rollover_runs_guard()', 'rollover_runs_years()', 'rollover_decisions_guard()',
    'academic_years_guard()', 'lifecycle_records_guard_delete()']
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, %I, pg_temp', fn, current_schema());
  END LOOP;
  FOREACH fn IN ARRAY ARRAY['student_lifecycle_events_stamp()', 'students_status_transition()',
    'students_status_needs_event()', 'student_certificates_number()', 'app_may_commit_rollover()',
    'rollover_runs_guard()', 'rollover_runs_years()', 'rollover_decisions_guard()', 'academic_years_guard()',
    'lifecycle_records_append_only()', 'lifecycle_records_guard_delete()']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['student_lifecycle_events', 'student_certificates', 'rollover_fee_carries'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION lifecycle_records_append_only()',
      t || '_no_update', t
    );
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION lifecycle_records_append_only()',
      t || '_no_truncate', t
    );
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION lifecycle_records_guard_delete()',
      t || '_no_delete', t
    );
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_update');
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_delete');
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION app_may_commit_rollover() TO app_user;

-- A fee payment still names its gateway payment (one each), but no longer has to sit on the gateway payment's own
-- account: when the order was made before a rollover, that account is of the archived year (its ledger closed, its
-- balance carried forward) and the money is posted to the same student's account in the new year.
ALTER TABLE fee_payments
  DROP CONSTRAINT fee_payments_gateway_payment_fk,
  ADD CONSTRAINT fee_payments_gateway_payment_fk FOREIGN KEY (school_id, gateway_payment_id)
    REFERENCES gateway_payments (school_id, id);

-- An account that holds no charges (opened by the rollover for someone who wasn't coming back, or for a late payment)
-- is a placeholder: when its student has a class again, Fees bills it in place, as a new account would be, which
-- means setting the structure, route and sibling rule it is billed under. Nothing else about an account ever
-- changes, and an account that has charges never changes at all (its ledger's keys to its structure refuse it too).
CREATE FUNCTION fee_accounts_rebase_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.school_id <> OLD.school_id OR NEW.student_id <> OLD.student_id
     OR NEW.academic_year_id <> OLD.academic_year_id OR NEW.created_at <> OLD.created_at
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_by_name <> OLD.created_by_name THEN
    RAISE EXCEPTION 'fee_accounts: only the structure, route and sibling rule of an account can be set'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF EXISTS (
    SELECT 1 FROM ledger_entries l
     WHERE l.school_id = OLD.school_id AND l.account_id = OLD.id AND l.entry_type IN ('charge', 'concession', 'late_fee')
  ) THEN
    RAISE EXCEPTION 'fee_accounts: an account that has been billed never changes'
      USING ERRCODE = 'restrict_violation', HINT = 'Only an account that holds no charges can be billed in place.';
  END IF;
  RETURN NEW;
END
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION fee_accounts_rebase_guard() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION fee_accounts_rebase_guard() FROM PUBLIC;
CREATE TRIGGER fee_accounts_rebase_guard BEFORE UPDATE ON fee_accounts
  FOR EACH ROW EXECUTE FUNCTION fee_accounts_rebase_guard();
ALTER TABLE fee_accounts ENABLE ALWAYS TRIGGER fee_accounts_rebase_guard;
-- (0017's enable_school_isolation already gave fee_accounts its UPDATE policies; only the grant was missing.)
GRANT UPDATE (structure_id, route_fee_id, transport_paise, sibling_rule_id) ON fee_accounts TO app_user;

-- ── 7. Isolation and grants ─────────────────────────────────────────────────────────────────────────────────────────

SELECT enable_school_isolation('student_lifecycle_events', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('student_certificates', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('rollover_runs');
SELECT enable_school_isolation('rollover_decisions');
SELECT enable_school_isolation('rollover_fee_carries', ARRAY['select', 'insert', 'delete']);

-- Committing is an admin's act, checked against the transaction's actor (see app_may_commit_rollover).
CREATE POLICY rollover_runs_commit_update ON rollover_runs AS RESTRICTIVE FOR UPDATE TO app_user
  WITH CHECK (status = 'draft' OR (SELECT app_may_commit_rollover()));

-- DELETE is for the seed's --reset and the demo reset only (no route deletes; the guards refuse it outside the purge).
GRANT SELECT, INSERT, DELETE ON student_lifecycle_events, student_certificates, rollover_fee_carries TO app_user;
GRANT SELECT, INSERT, DELETE ON rollover_runs TO app_user;
GRANT UPDATE (status, plan_hash, summary, acknowledged, committed_by, committed_by_name, committed_at)
  ON rollover_runs TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON rollover_decisions TO app_user;
GRANT SELECT ON student_lifecycle_events, student_certificates, rollover_runs, rollover_decisions, rollover_fee_carries
  TO platform_app;

-- ── 8. The training sandbox's reset deletes the lifecycle's records too ──────────────────────────────────────────────
-- 0032's function (the latest), word for word, plus the lines marked 0033: the year purge around the deletes, the
-- carried balances before the ledger, and certificates, lifecycle events and rollover decisions before the students.
-- The app.ledger_purge, app.exam_purge and app.payroll_purge sections (0032's statutory deletes included) are untouched. CREATE OR REPLACE keeps the owner
-- and the grants; the search_path setting is set again below (a replaced function loses its SET clauses).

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
