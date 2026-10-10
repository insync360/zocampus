-- 0026: moderation, publishing and report cards (Prompt 26; PRD ACA-3, ACA-4, ACA-5).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
-- (0024 is online payments and 0025 fee reminders and reports; nothing here depends on either.)
--
-- 1. exam_papers: who approved a paper, as whom and when (decided_*), the last time it was sent back to the teacher
--    (sent_back_*), and whether a mark was changed in moderation since it was submitted (an approval then reads
--    "moderated" rather than "approved"). The status column already takes every value (0023). A trigger refuses any status change outside the
--    state machine (shared/exams.ts PAPER_TRANSITIONS), whoever asks:
--        draft → submitted → approved | moderated → published
--        submitted → draft (sent back)        approved | moderated → submitted (reopened)
--    and, at commit, a published paper whose exam isn't published.
-- 2. exams: a trigger refuses any status change outside draft → marks_entry ⇄ moderation → published, and publishing
--    an exam that has no papers or a paper that isn't published.
-- 3. marks: the paper's lock moves into the database. A trigger (marks_guard) refuses INSERT, UPDATE and DELETE on a
--    mark unless
--      (a) its paper takes marks (the exam is in marks entry and the paper is a draft): the teacher's and the exam
--          cell's ordinary entry; or
--      (b) the paper is submitted, or published with its exam, the write is an INSERT or UPDATE, and the transaction
--          carries a moderation context (app.marks_moderation: who and why). The trigger then records the change
--          itself in mark_moderations (who, when, old and new value, the reason), so a mark on a locked paper can
--          never change without its trail, by any route or by hand; or
--      (c) the school's exam records are being purged (app.exam_purge, see 6).
--    An approved paper (moderated / approved) takes no marks at all: it is reopened first.
-- 4. mark_moderations: the trail (3b). Append-only: rows arrive only from marks_guard (a direct INSERT is refused),
--    never change, and are deleted only in a purge.
-- 5. report_card_notes: the class teacher's remark and co-scholastic grades for a student's card in an exam, until it
--    is published. report_cards: the frozen card (everything printed on it, as JSON) for each student of a published
--    exam, versioned: publishing writes version 1; a reissue after a correction adds the next and retires the one
--    before (is_current false, superseded_at). A card's content never changes and a card is never deleted (triggers),
--    outside a purge.
-- 6. THE ONE BYPASS, as for the fee ledger (0017): a locked mark, a trail row or a report card is deleted only when
--    BOTH hold: the transaction set app.exam_purge to that row's school id (transaction-local), and that school is the
--    demo school, a training sandbox or a draft school that never started setup. The seed's --reset and the demo reset
--    (src/db/seed/load.ts) and reset_training_sandbox below set it around the exam tables; a source scan keeps it to
--    those. Any role can set a custom setting, so the school's state is the guarantee: a school in setup, UAT,
--    handover, live, suspended or offboarded never loses a published mark, a trail row or a report card.
-- 7. notifications.title_key gains 'notice.results' and message_log.purpose gains 'results' (the bell item and push
--    telling a parent their child's results are out). Each CHECK is rebuilt from the values it has now plus the new
--    one, so values another migration added (0024's fee payment notices, 0025's fee reminder) are kept whatever they are.
-- 8. reset_training_sandbox: 0025's function (the latest: online payments and fee reminders included), plus the sandbox's report cards,
--    notes and trail rows, with every exam table deleted inside the app.exam_purge flag. The fee and payment deletes
--    stay inside app.ledger_purge, unchanged.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys, an index for each foreign key,
-- forced RLS through enable_school_isolation (with 0006's read-only-school policies), explicit grants. No function
-- here is SECURITY DEFINER apart from the replaced reset_training_sandbox (already on the allowlist): the triggers run
-- as whoever writes, under that role's RLS.
SET LOCAL ROLE migrator;

-- ── 1. Papers: who approved, who sent back; the state machine ───────────────────────────────────────────────────────

ALTER TABLE exam_papers
  -- Who approved it: their staff record (when they have one), their account (no foreign key: users are platform-level;
  -- null only for a seeded approval), the role they acted in, and when.
  ADD COLUMN decided_by uuid,
  ADD COLUMN decided_by_user uuid,
  ADD COLUMN decided_by_role text CHECK (decided_by_role IN ('admin', 'principal')),
  ADD COLUMN decided_at timestamptz,
  -- The last time it was sent back to the teacher, and why. Cleared when it is submitted again.
  ADD COLUMN sent_back_by uuid,
  ADD COLUMN sent_back_by_user uuid,
  ADD COLUMN sent_back_at timestamptz,
  ADD COLUMN sent_back_reason text
    CHECK (sent_back_reason IS NULL OR (btrim(sent_back_reason) <> '' AND length(sent_back_reason) <= 300)),
  -- A mark was changed in moderation since the paper was last submitted: its approval then reads "moderated".
  ADD COLUMN changed_in_moderation boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT exam_papers_decided_by_fkey FOREIGN KEY (school_id, decided_by) REFERENCES staff (school_id, id),
  ADD CONSTRAINT exam_papers_sent_back_by_fkey FOREIGN KEY (school_id, sent_back_by) REFERENCES staff (school_id, id),
  -- An approved paper says who approved it, as whom and when; a draft or submitted one has no approval.
  ADD CONSTRAINT exam_papers_decided_check
    CHECK (status NOT IN ('moderated', 'approved') OR (decided_at IS NOT NULL AND decided_by_role IS NOT NULL)),
  ADD CONSTRAINT exam_papers_undecided_check
    CHECK (status NOT IN ('draft', 'submitted')
           OR (decided_at IS NULL AND decided_by IS NULL AND decided_by_user IS NULL AND decided_by_role IS NULL)),
  ADD CONSTRAINT exam_papers_sent_back_check
    CHECK (sent_back_at IS NOT NULL
           OR (sent_back_by IS NULL AND sent_back_by_user IS NULL AND sent_back_reason IS NULL)),
  ADD CONSTRAINT exam_papers_changed_check CHECK (status <> 'draft' OR NOT changed_in_moderation),
  -- "moderated" is an approval after a change in moderation; "approved" one without.
  ADD CONSTRAINT exam_papers_moderated_check
    CHECK ((status <> 'moderated' OR changed_in_moderation) AND (status <> 'approved' OR NOT changed_in_moderation));
CREATE INDEX exam_papers_decided_by_idx ON exam_papers (school_id, decided_by) WHERE decided_by IS NOT NULL;
CREATE INDEX exam_papers_sent_back_by_idx ON exam_papers (school_id, sent_back_by) WHERE sent_back_by IS NOT NULL;

GRANT UPDATE (decided_by, decided_by_user, decided_by_role, decided_at, sent_back_by, sent_back_by_user, sent_back_at,
              sent_back_reason, changed_in_moderation) ON exam_papers TO app_user;

-- A paper's status moves only along the state machine (shared/exams.ts PAPER_TRANSITIONS), for every writer.
CREATE FUNCTION exam_papers_guard_status() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF NOT (
    (OLD.status = 'draft' AND NEW.status = 'submitted')
    OR (OLD.status = 'submitted' AND NEW.status IN ('draft', 'moderated', 'approved'))
    OR (OLD.status IN ('moderated', 'approved') AND NEW.status IN ('submitted', 'published'))
  ) THEN
    RAISE EXCEPTION 'an exam paper cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'EX001', HINT = 'draft → submitted → approved or moderated → published; send back or reopen to go back.';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION exam_papers_guard_status() FROM PUBLIC;
CREATE TRIGGER exam_papers_guard_status BEFORE UPDATE OF status ON exam_papers
  FOR EACH ROW EXECUTE FUNCTION exam_papers_guard_status();
ALTER TABLE exam_papers ENABLE ALWAYS TRIGGER exam_papers_guard_status;

-- At commit: a published paper belongs to a published exam (publishing moves the papers, then the exam, in one
-- transaction; nothing else may leave a paper published on its own).
CREATE FUNCTION exam_papers_published_with_exam() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM exam_papers p JOIN exams e ON e.school_id = p.school_id AND e.id = p.exam_id
     WHERE p.school_id = NEW.school_id AND p.id = NEW.id AND p.status = 'published' AND e.status <> 'published'
  ) THEN
    RAISE EXCEPTION 'exam paper % is published but its exam is not', NEW.id USING ERRCODE = 'EX001';
  END IF;
  RETURN NULL;
END
$$;
DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION exam_papers_published_with_exam() SET search_path = pg_catalog, %I, pg_temp', current_schema()
  );
END
$$;
REVOKE ALL ON FUNCTION exam_papers_published_with_exam() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER exam_papers_published_with_exam AFTER INSERT OR UPDATE OF status ON exam_papers
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION exam_papers_published_with_exam();

-- ── 2. Exams: the state machine ─────────────────────────────────────────────────────────────────────────────────────

CREATE FUNCTION exams_guard_status() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF NOT (
    (OLD.status = 'draft' AND NEW.status = 'marks_entry')
    OR (OLD.status = 'marks_entry' AND NEW.status = 'moderation')
    OR (OLD.status = 'moderation' AND NEW.status IN ('marks_entry', 'published'))
  ) THEN
    RAISE EXCEPTION 'an exam cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'EX002', HINT = 'draft → marks_entry ⇄ moderation → published; a published exam stays published.';
  END IF;
  -- All or nothing: an exam is published only with every one of its papers.
  IF NEW.status = 'published' AND (
    NOT EXISTS (SELECT 1 FROM exam_papers p WHERE p.school_id = NEW.school_id AND p.exam_id = NEW.id)
    OR EXISTS (SELECT 1 FROM exam_papers p
                WHERE p.school_id = NEW.school_id AND p.exam_id = NEW.id AND p.status <> 'published')
  ) THEN
    RAISE EXCEPTION 'exam % cannot be published: it has no papers, or a paper that is not published', NEW.id
      USING ERRCODE = 'EX002';
  END IF;
  RETURN NEW;
END
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION exams_guard_status() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION exams_guard_status() FROM PUBLIC;
CREATE TRIGGER exams_guard_status BEFORE UPDATE OF status ON exams
  FOR EACH ROW EXECUTE FUNCTION exams_guard_status();
ALTER TABLE exams ENABLE ALWAYS TRIGGER exams_guard_status;

-- ── 3 and 4. The marks lock and the moderation trail ────────────────────────────────────────────────────────────────

CREATE TABLE mark_moderations (
  id uuid PRIMARY KEY,
  -- The order the changes were made in (two changes in one request share a time).
  seq bigint GENERATED ALWAYS AS IDENTITY,
  school_id uuid NOT NULL REFERENCES schools (id),
  paper_id uuid NOT NULL,
  student_id uuid NOT NULL,
  -- moderation: on a submitted paper, before results are out. correction: on a published paper (the frozen report
  -- cards stay as issued until the school reissues them).
  kind text NOT NULL CHECK (kind IN ('moderation', 'correction')),
  -- What the mark was (had_mark false: the student had none), and what it became.
  had_mark boolean NOT NULL,
  old_marks numeric(4, 1),
  old_absent boolean,
  new_marks numeric(4, 1),
  new_absent boolean NOT NULL,
  reason text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 300),
  -- Who: the account (no foreign key: users are platform-level) and their staff record, when they have one.
  by_user uuid NOT NULL,
  by_staff uuid,
  at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, paper_id) REFERENCES exam_papers (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, by_staff) REFERENCES staff (school_id, id),
  CHECK (new_absent = (new_marks IS NULL)),
  CHECK (had_mark = (old_absent IS NOT NULL)),
  CHECK (NOT had_mark OR old_absent = (old_marks IS NULL)),
  CHECK (had_mark OR old_marks IS NULL)
);
-- A paper's trail in order (also the index for the paper foreign key).
CREATE INDEX mark_moderations_paper_idx ON mark_moderations (school_id, paper_id, seq);
CREATE INDEX mark_moderations_student_idx ON mark_moderations (school_id, student_id);
CREATE INDEX mark_moderations_by_staff_idx ON mark_moderations (school_id, by_staff) WHERE by_staff IS NOT NULL;

-- Whether this transaction may purge that school's exam records (the bypass in the header, 6).
CREATE FUNCTION exam_purge_allowed(p_school_id uuid) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT current_setting('app.exam_purge', true) IS NOT DISTINCT FROM p_school_id::text
     AND EXISTS (SELECT 1 FROM schools s
                  WHERE s.id = p_school_id AND (s.is_demo OR s.is_training OR s.lifecycle_state = 'draft'))
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION exam_purge_allowed(uuid) SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION exam_purge_allowed(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION exam_purge_allowed(uuid) TO app_user, platform_app;

CREATE FUNCTION marks_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_school uuid;
  v_paper_id uuid;
  v_paper text;
  v_exam text;
  v_kind text;
  v_ctx jsonb;
  v_reason text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_school := OLD.school_id;
    v_paper_id := OLD.paper_id;
  ELSE
    v_school := NEW.school_id;
    v_paper_id := NEW.paper_id;
  END IF;
  -- A mark stays on its paper and student: it is entered, changed or cleared, never moved.
  IF TG_OP = 'UPDATE'
     AND (NEW.school_id, NEW.paper_id, NEW.student_id) IS DISTINCT FROM (OLD.school_id, OLD.paper_id, OLD.student_id) THEN
    RAISE EXCEPTION 'a mark cannot be moved to another paper or student' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- (c) A purge of a demo, training or draft school's exam records.
  IF TG_OP = 'DELETE' AND exam_purge_allowed(v_school) THEN
    RETURN OLD;
  END IF;
  -- The paper is read under a share lock, so a status change in another transaction (a submit, an approval, a
  -- publish: each takes the row FOR UPDATE) can't slip between this check and the write.
  SELECT p.status, e.status INTO v_paper, v_exam
    FROM exam_papers p JOIN exams e ON e.school_id = p.school_id AND e.id = p.exam_id
   WHERE p.school_id = v_school AND p.id = v_paper_id
     FOR SHARE OF p;
  -- A paper this role can't see (another school's, or none): the same answer row-level security gives.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no exam paper to enter these marks on' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- (a) Marks entry: the exam takes marks and the paper is a draft.
  IF v_exam = 'marks_entry' AND v_paper = 'draft' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  -- (b) Moderation (a submitted paper) or a correction (a published one), with who and why; recorded here.
  v_kind := CASE
              WHEN v_paper = 'submitted' AND v_exam IN ('marks_entry', 'moderation') THEN 'moderation'
              WHEN v_paper = 'published' AND v_exam = 'published' THEN 'correction'
            END;
  IF v_kind IS NOT NULL AND TG_OP <> 'DELETE' THEN
    v_ctx := nullif(current_setting('app.marks_moderation', true), '')::jsonb;
    v_reason := btrim(coalesce(v_ctx ->> 'reason', ''));
    IF v_ctx IS NOT NULL AND v_reason <> '' AND (v_ctx ->> 'userId') IS NOT NULL THEN
      -- The same mark again changes nothing at all on a locked paper (not even who entered it).
      IF TG_OP = 'UPDATE' AND (NEW.marks, NEW.absent) IS NOT DISTINCT FROM (OLD.marks, OLD.absent) THEN
        NEW.entered_by := OLD.entered_by;
        RETURN NEW;
      END IF;
      -- An INSERT ... ON CONFLICT DO UPDATE runs this for the INSERT first and then again for the UPDATE it becomes:
      -- the change is recorded once, by the UPDATE, with the old value.
      IF TG_OP = 'INSERT' AND EXISTS (
        SELECT 1 FROM marks m
         WHERE m.school_id = NEW.school_id AND m.paper_id = NEW.paper_id AND m.student_id = NEW.student_id
      ) THEN
        RETURN NEW;
      END IF;
      INSERT INTO mark_moderations (id, school_id, paper_id, student_id, kind, had_mark, old_marks, old_absent,
                                    new_marks, new_absent, reason, by_user, by_staff, at)
      VALUES (gen_random_uuid(), v_school, v_paper_id, NEW.student_id, v_kind, TG_OP = 'UPDATE',
              CASE WHEN TG_OP = 'UPDATE' THEN OLD.marks END, CASE WHEN TG_OP = 'UPDATE' THEN OLD.absent END,
              NEW.marks, NEW.absent, left(v_reason, 300), (v_ctx ->> 'userId')::uuid,
              nullif(v_ctx ->> 'staffId', '')::uuid, coalesce(nullif(v_ctx ->> 'at', '')::timestamptz, now()));
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'the marks of this paper are locked (paper %, exam %)', v_paper, v_exam
    USING ERRCODE = 'EX003',
          HINT = 'A submitted or published paper changes only through moderation, with a reason; an approved one is reopened first.';
END
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION marks_guard() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION marks_guard() FROM PUBLIC;
CREATE TRIGGER marks_guard BEFORE INSERT OR UPDATE OR DELETE ON marks FOR EACH ROW EXECUTE FUNCTION marks_guard();
ALTER TABLE marks ENABLE ALWAYS TRIGGER marks_guard;

-- TRUNCATE skips row triggers: refused outright on marks, the trail and the cards.
CREATE FUNCTION exam_records_no_truncate() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% holds exam records: % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'restrict_violation';
END
$$;
REVOKE ALL ON FUNCTION exam_records_no_truncate() FROM PUBLIC;
CREATE TRIGGER marks_no_truncate BEFORE TRUNCATE ON marks FOR EACH STATEMENT EXECUTE FUNCTION exam_records_no_truncate();
ALTER TABLE marks ENABLE ALWAYS TRIGGER marks_no_truncate;

-- The trail is written only by marks_guard (trigger depth 2 here), never changes, and goes only in a purge.
CREATE FUNCTION mark_moderations_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF pg_trigger_depth() < 2 THEN
      RAISE EXCEPTION 'mark_moderations is written only when a locked mark changes'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' AND exam_purge_allowed(OLD.school_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'mark_moderations is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation', HINT = 'Record another change instead.';
END
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION mark_moderations_guard() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION mark_moderations_guard() FROM PUBLIC;
CREATE TRIGGER mark_moderations_guard BEFORE INSERT OR UPDATE OR DELETE ON mark_moderations
  FOR EACH ROW EXECUTE FUNCTION mark_moderations_guard();
ALTER TABLE mark_moderations ENABLE ALWAYS TRIGGER mark_moderations_guard;
CREATE TRIGGER mark_moderations_no_truncate BEFORE TRUNCATE ON mark_moderations
  FOR EACH STATEMENT EXECUTE FUNCTION exam_records_no_truncate();
ALTER TABLE mark_moderations ENABLE ALWAYS TRIGGER mark_moderations_no_truncate;

-- ── 5. Report cards ─────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE report_card_notes (
  school_id uuid NOT NULL REFERENCES schools (id),
  exam_id uuid NOT NULL,
  student_id uuid NOT NULL,
  remark text NOT NULL DEFAULT '' CHECK (length(remark) <= 400),
  -- [{ "area": "Work education", "grade": "A" }, …]
  co_scholastic jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(co_scholastic) = 'array'),
  -- The account that last wrote it (no foreign key: users are platform-level; null when seeded).
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Leads with school_id and the exam: the foreign key's index, and an exam's notes.
  PRIMARY KEY (school_id, exam_id, student_id),
  FOREIGN KEY (school_id, exam_id) REFERENCES exams (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id)
);
CREATE INDEX report_card_notes_student_idx ON report_card_notes (school_id, student_id);

CREATE TABLE report_cards (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  exam_id uuid NOT NULL,
  student_id uuid NOT NULL,
  -- The class the student sat the exam in (the print run's class, and the rank's).
  section_id uuid NOT NULL,
  -- 1: frozen when the exam was published. A reissue after a correction adds the next version.
  version smallint NOT NULL DEFAULT 1 CHECK (version >= 1),
  is_current boolean NOT NULL DEFAULT true,
  superseded_at timestamptz,
  -- Everything on the card as it was when issued (shared/report-cards.ts ReportCardData).
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  issued_at timestamptz NOT NULL,
  -- The account that published or reissued (no foreign key: users are platform-level; null when seeded).
  issued_by uuid,
  -- Why it was reissued (version 1 has none).
  reason text CHECK (reason IS NULL OR (btrim(reason) <> '' AND length(reason) <= 300)),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- Also the index for the exam foreign key.
  UNIQUE (school_id, exam_id, student_id, version),
  FOREIGN KEY (school_id, exam_id) REFERENCES exams (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  CHECK ((version = 1) = (reason IS NULL)),
  CHECK (is_current = (superseded_at IS NULL))
);
-- One current card per student and exam.
CREATE UNIQUE INDEX report_cards_current_idx ON report_cards (school_id, exam_id, student_id) WHERE is_current;
CREATE INDEX report_cards_student_idx ON report_cards (school_id, student_id);
CREATE INDEX report_cards_section_idx ON report_cards (school_id, section_id, exam_id);

-- A card is frozen: the only change ever made to one is retiring it when the next version is issued.
CREATE FUNCTION report_cards_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF exam_purge_allowed(OLD.school_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'a report card is a frozen record: DELETE is not allowed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.is_current AND NOT NEW.is_current AND NEW.superseded_at IS NOT NULL
     AND (to_jsonb(NEW) - 'is_current' - 'superseded_at') = (to_jsonb(OLD) - 'is_current' - 'superseded_at') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'a report card is a frozen record: it can only be retired by the next version'
    USING ERRCODE = 'restrict_violation', HINT = 'Reissue the card instead.';
END
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION report_cards_guard() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION report_cards_guard() FROM PUBLIC;
CREATE TRIGGER report_cards_guard BEFORE UPDATE OR DELETE ON report_cards
  FOR EACH ROW EXECUTE FUNCTION report_cards_guard();
ALTER TABLE report_cards ENABLE ALWAYS TRIGGER report_cards_guard;
CREATE TRIGGER report_cards_no_truncate BEFORE TRUNCATE ON report_cards
  FOR EACH STATEMENT EXECUTE FUNCTION exam_records_no_truncate();
ALTER TABLE report_cards ENABLE ALWAYS TRIGGER report_cards_no_truncate;

CREATE TRIGGER report_card_notes_updated_at BEFORE UPDATE ON report_card_notes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation('mark_moderations');
SELECT enable_school_isolation('report_card_notes');
SELECT enable_school_isolation('report_cards');

-- The trail and the cards are written once. DELETE is for the seed's --reset and the demo reset only (no route
-- deletes; the triggers refuse it outside the purge). A card's only update is its retirement.
GRANT SELECT, INSERT, DELETE ON mark_moderations, report_card_notes, report_cards TO app_user;
GRANT UPDATE (remark, co_scholastic, updated_by) ON report_card_notes TO app_user;
GRANT UPDATE (is_current, superseded_at) ON report_cards TO app_user;
GRANT SELECT ON mark_moderations, report_card_notes, report_cards TO platform_app;

-- ── 7. notifications and message_log learn "results" ────────────────────────────────────────────────────────────────
-- Each CHECK is rebuilt from the values it holds now (read from the catalogue) plus the new one, so nothing another
-- migration added is lost, whatever order the two were written in.

DO $$
DECLARE
  target record;
  def text;
  vals text[];
BEGIN
  FOR target IN
    SELECT * FROM (VALUES
      ('notifications', 'notifications_title_key_check', 'title_key', 'notice.results'),
      ('message_log', 'message_log_purpose_check', 'purpose', 'results')
    ) AS t(tbl, con, col, val)
  LOOP
    SELECT pg_get_constraintdef(c.oid) INTO def
      FROM pg_constraint c
     WHERE c.conrelid = to_regclass(target.tbl) AND c.conname = target.con AND c.contype = 'c';
    IF def IS NULL THEN
      RAISE EXCEPTION '0026: % has no constraint % to widen', target.tbl, target.con;
    END IF;
    -- Postgres prints "col IN ('a', 'b')" as col = ANY (ARRAY['a'::text, 'b'::text]): one quoted value per element.
    -- (The values are plain keys: no quote or comma in any of them.)
    SELECT array_agg(m[1] ORDER BY ord) INTO vals
      FROM regexp_matches(def, '''([^'']+)''::text', 'g') WITH ORDINALITY AS r(m, ord);
    -- The whole definition must be that one list and nothing else: a CHECK with any other condition is not rebuilt.
    IF vals IS NULL
       OR def !~ ('^CHECK \(\(' || target.col || ' = ANY \(ARRAY\[(''[A-Za-z0-9_.]+''::text(, )?)+\]\)\)\)$') THEN
      RAISE EXCEPTION '0026: could not read the values of % from %', target.con, def;
    END IF;
    IF target.val = ANY (vals) THEN
      CONTINUE;
    END IF;
    vals := vals || target.val;
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', target.tbl, target.con);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%I IN (%s)) NOT VALID', target.tbl, target.con, target.col,
                   (SELECT string_agg(quote_literal(v), ', ' ORDER BY ord) FROM unnest(vals) WITH ORDINALITY AS u(v, ord)));
    EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', target.tbl, target.con);
  END LOOP;
END
$$;

-- ── 8. The training sandbox's reset deletes report cards, notes and the trail too ───────────────────────────────────
-- 0025's function, with the report cards, notes and trail rows deleted before the marks, papers and exams they name,
-- and all six exam tables deleted inside the app.exam_purge flag (marked 0026 below); everything else is unchanged,
-- the fee deletes inside app.ledger_purge included. CREATE OR REPLACE keeps the owner and the grants; the search_path
-- setting is set again below.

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
