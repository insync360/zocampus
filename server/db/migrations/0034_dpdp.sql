-- Privacy (Prompt 35; PRD CMP-1..CMP-4): consent, rights requests, exports, a retention schedule, and deleting an
-- offboarded school's data. server/README.md "Privacy" is the reference; shared/privacy.ts the contract.
--
--  1. students.erased_at, guardians.erased_at: when an erasure left a row behind (fee and exam records refer to it).
--  2. consent_events: every answer a guardian gave to an optional use (photographs, SMS, WhatsApp, location), in the
--     app or on a signed paper form. APPEND-ONLY evidence: no UPDATE for anyone; rows go only with the student or
--     guardian they are about (an erasure, the seed's reset, the sandbox reset, offboarding).
--  3. privacy_settings: the school's grievance officer and its own target for answering a request.
--  4. privacy_exports: zip files prepared for a family, a student or the whole school, in the file store.
--  5. data_requests: a guardian's request to see, correct or erase data, or a complaint; the school's handling of it.
--     Erasure is two steps by two people, and the database refuses a run by the reviewer (a CHECK).
--  6. retention_rules, retention_runs: the school's periods (absent: keep) and what each nightly run deleted.
--  7. school_offboardings: the platform's record of an offboarded school's export, the agreed deletion date, the dry
--     run and the certificate of deletion. A platform table (platform_app only; no app_user access at all).
--  8. THE OFFBOARDING PURGE. Until now the fee, exam, payroll and leave records of a school in setup, UAT, handover,
--     live, suspended or offboarded could never be deleted, whoever asked: their delete guards let a row go only for
--     the demo school, a training sandbox or a draft school (0017, 0026, 0027, 0029). Prompt 35 requires an offboarded
--     school's data to be deleted on the agreed date, so those guards gain ONE more case, in the same shape as the
--     existing bypass (a transaction-local flag that only stops accidents, and a condition on the school that is the
--     guarantee): offboarding_purge_allowed(school) is true only when ALL hold:
--       (a) the transaction set app.offboarding_purge to that school's id (only offboard_delete_school does),
--       (b) the school is offboarded, and is not the demo school,
--       (c) its school_offboardings row has a finished export, an agreed deletion date that has come by the DATABASE's
--           clock (IST), its files already deleted, and no certificate yet.
--     Nothing else changes: a school that is not offboarded can still never lose such a row, and no trigger is dropped,
--     disabled or made conditional on anything a school user controls. audit_log, platform_audit and the billing
--     tables keep their unconditional guards: offboarding does not delete them.
--     0031's support records (requests to look, sessions, tickets and their messages) go with the school through
--     the same window (their statement-level guard plus a new row-level one), and a support view is shown no
--     consent answer, privacy request or export.
--     0033's archive guards, rollover records, lifecycle history and certificates take their bypass from
--     app_year_purge, which gains the same window (and nothing else).
--  9. offboarding_dry_run(school, platform user): what a deletion would remove and keep, as counts. Read-only.
-- 10. offboard_delete_school(school, platform owner, typed subdomain, request id, now): deletes every row the school
--     has in every table with a school_id (found from the catalogue, so a table added later is covered), except the
--     kept tables; the sign-in accounts that belong to no other school; and clears the contacts on the schools row.
--     Writes the certificate and the platform_audit row in the same transaction.
-- 11. retention_schools(): the schools the nightly retention job works (ids only), like late_fee_schools().
--     delete_unlinked_account(user): removes a sign-in account that is tied to nothing any more (an erased guardian's).
-- 12. message_log.status gains 'suppressed_consent' (a paid message to a guardian who has not agreed to the channel).
-- 13. reset_training_sandbox: the latest function (0033), word for word, plus this migration's rows.
SET LOCAL ROLE migrator;

-- ── 1. What an erasure leaves behind ────────────────────────────────────────────────────────────────────────────────

ALTER TABLE students ADD COLUMN erased_at timestamptz;
ALTER TABLE guardians ADD COLUMN erased_at timestamptz;
-- An erasure that removes a guardian clears the pointer a leave request for another child may still hold to them
-- (the request keeps the name it was applied under).
GRANT UPDATE (applied_by_guardian_id) ON student_leave_requests TO app_user;

-- ── 2. Consent ──────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE consent_events (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  guardian_id uuid NOT NULL,
  -- The child it is about (photographs, location); NULL for the guardian's own channels (sms, whatsapp).
  student_id uuid,
  purpose text NOT NULL CHECK (purpose IN ('photographs', 'sms', 'whatsapp', 'location')),
  decision text NOT NULL CHECK (decision IN ('granted', 'declined', 'withdrawn')),
  -- The notice the guardian was shown (shared/privacy-notice.ts PRIVACY_NOTICES) and the language it was shown in.
  notice_version text NOT NULL CHECK (notice_version ~ '^[a-z0-9][a-z0-9.-]{0,39}$'),
  language text NOT NULL CHECK (language ~ '^[a-z]{2}$'),
  -- 'app': the guardian, signed in with a code sent to their phone. 'paper': a signed form the school uploaded.
  method text NOT NULL CHECK (method IN ('app', 'paper')),
  -- The account that recorded it: the guardian's own (app) or the staff member's (paper).
  recorded_by uuid NOT NULL,
  recorded_by_name text NOT NULL CHECK (btrim(recorded_by_name) <> '' AND length(recorded_by_name) <= 200),
  -- App only: an HMAC of the client address under IP_HASH_SECRET (src/lib/keyed-hash.ts). Never the address itself.
  ip_hash text CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  -- Paper only: the uploaded form and the day it was signed.
  form_key text CHECK (length(form_key) <= 512),
  form_name text CHECK (length(form_name) <= 200),
  form_type text CHECK (form_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  form_size integer CHECK (form_size BETWEEN 1 AND 10485760),
  signed_on date,
  decided_at timestamptz NOT NULL,
  -- The order answers were recorded in. "The consent" is the row with the highest seq for a guardian, purpose and
  -- child: two answers in the same millisecond still have an order, and a clock set back can't reorder them.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  CONSTRAINT consent_events_subject CHECK ((purpose IN ('photographs', 'location')) = (student_id IS NOT NULL)),
  CONSTRAINT consent_events_paper CHECK (
    (method = 'paper') = (form_key IS NOT NULL)
    AND (method = 'paper') = (form_name IS NOT NULL)
    AND (method = 'paper') = (form_type IS NOT NULL)
    AND (method = 'paper') = (form_size IS NOT NULL)
    AND (method = 'paper') = (signed_on IS NOT NULL)
  ),
  CONSTRAINT consent_events_app CHECK (method = 'app' OR ip_hash IS NULL)
);
-- A guardian's latest answer per purpose (and child), and a child's answers across guardians.
CREATE INDEX consent_events_guardian_idx ON consent_events (school_id, guardian_id, purpose, seq DESC);
CREATE INDEX consent_events_student_idx ON consent_events (school_id, student_id, purpose, seq DESC);

-- Evidence: an answer is never changed, only followed by a newer one.
CREATE FUNCTION consent_events_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'consent_events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation', HINT = 'Record a new answer instead.';
END
$$;
REVOKE ALL ON FUNCTION consent_events_append_only() FROM PUBLIC;
CREATE TRIGGER consent_events_no_update BEFORE UPDATE ON consent_events
  FOR EACH STATEMENT EXECUTE FUNCTION consent_events_append_only();
CREATE TRIGGER consent_events_no_truncate BEFORE TRUNCATE ON consent_events
  FOR EACH STATEMENT EXECUTE FUNCTION consent_events_append_only();
ALTER TABLE consent_events ENABLE ALWAYS TRIGGER consent_events_no_update;
ALTER TABLE consent_events ENABLE ALWAYS TRIGGER consent_events_no_truncate;

SELECT enable_school_isolation('consent_events', ARRAY['select', 'insert', 'delete']);
GRANT SELECT, INSERT, DELETE ON consent_events TO app_user;
GRANT SELECT ON consent_events TO platform_app;

-- ── 3. The school's privacy settings ────────────────────────────────────────────────────────────────────────────────

CREATE TABLE privacy_settings (
  school_id uuid PRIMARY KEY REFERENCES schools (id),
  -- The grievance officer parents are shown in Help. All NULL until the school names one.
  officer_name text CHECK (btrim(officer_name) <> '' AND length(officer_name) <= 120),
  officer_email text CHECK (officer_email ~ '^[^@[:space:]]+@[^@[:space:]]+$' AND length(officer_email) <= 254),
  officer_phone text CHECK (officer_phone ~ '^\+[1-9][0-9]{7,14}$'),
  -- The school's own target for answering a request, in days. Not a legal time limit (none is stated in the PRD).
  response_target_days smallint NOT NULL DEFAULT 30 CHECK (response_target_days BETWEEN 1 AND 90),
  updated_by uuid,
  updated_by_name text CHECK (length(updated_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT privacy_settings_officer CHECK (
    officer_name IS NOT NULL OR (officer_email IS NULL AND officer_phone IS NULL)
  )
);
CREATE TRIGGER privacy_settings_updated_at BEFORE UPDATE ON privacy_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
SELECT enable_school_isolation('privacy_settings', ARRAY['select', 'insert', 'update', 'delete']);
GRANT SELECT, INSERT, UPDATE, DELETE ON privacy_settings TO app_user;
GRANT SELECT ON privacy_settings TO platform_app;

-- ── 4. Exports ──────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE privacy_exports (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  -- 'family': a guardian's own children (asked for by the guardian, or by the school for them). 'student': one
  -- student's whole file, for the school. 'school': everything the school has.
  scope text NOT NULL CHECK (scope IN ('family', 'student', 'school')),
  guardian_id uuid,
  student_id uuid,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed', 'expired')),
  -- [{ key, name, sizeBytes }]: the zip files in the file store (schools/<school>/exports/<id>/...).
  parts jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(parts) = 'array' AND pg_column_size(parts) < 65536),
  -- { "<file>.csv": rows, "documents": files }.
  contents jsonb CHECK (jsonb_typeof(contents) = 'object' AND pg_column_size(contents) < 65536),
  problem text CHECK (length(problem) <= 500),
  requested_by uuid NOT NULL,
  requested_by_name text NOT NULL CHECK (btrim(requested_by_name) <> '' AND length(requested_by_name) <= 200),
  requested_at timestamptz NOT NULL,
  started_at timestamptz,
  ready_at timestamptz,
  -- When the nightly job removes the files (shared/privacy.ts EXPORT_KEEP_DAYS after they were ready).
  expires_at timestamptz,
  downloads integer NOT NULL DEFAULT 0 CHECK (downloads >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  CONSTRAINT privacy_exports_subject CHECK (
    (scope = 'family' AND guardian_id IS NOT NULL AND student_id IS NULL)
    OR (scope = 'student' AND student_id IS NOT NULL AND guardian_id IS NULL)
    OR (scope = 'school' AND student_id IS NULL AND guardian_id IS NULL)
  ),
  CONSTRAINT privacy_exports_ready CHECK ((status IN ('ready', 'expired')) = (ready_at IS NOT NULL))
);
CREATE INDEX privacy_exports_school_idx ON privacy_exports (school_id, requested_at DESC);
CREATE INDEX privacy_exports_guardian_idx ON privacy_exports (school_id, guardian_id);
CREATE INDEX privacy_exports_student_idx ON privacy_exports (school_id, student_id);
CREATE INDEX privacy_exports_expiry_idx ON privacy_exports (school_id, expires_at) WHERE status = 'ready';
CREATE TRIGGER privacy_exports_updated_at BEFORE UPDATE ON privacy_exports
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
SELECT enable_school_isolation('privacy_exports', ARRAY['select', 'insert', 'update', 'delete']);
GRANT SELECT, INSERT, UPDATE, DELETE ON privacy_exports TO app_user;
GRANT SELECT ON privacy_exports TO platform_app;

-- ── 5. Requests ─────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE data_requests (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  -- DR-<number>, per school (taken under an advisory lock, src/privacy/requests.ts).
  number integer NOT NULL CHECK (number > 0),
  kind text NOT NULL CHECK (kind IN ('access', 'correction', 'erasure', 'grievance')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'completed', 'rejected', 'withdrawn')),
  -- Who asked, and about which child (NULL: the whole family). Both become NULL when an erasure removes the row.
  guardian_id uuid,
  student_id uuid,
  raised_via text NOT NULL CHECK (raised_via IN ('app', 'school')),
  raised_by uuid NOT NULL,
  raised_by_name text NOT NULL CHECK (btrim(raised_by_name) <> '' AND length(raised_by_name) <= 200),
  raised_at timestamptz NOT NULL,
  -- The school's own target (privacy_settings.response_target_days at the time). Not a legal deadline.
  due_on date NOT NULL,
  details text CHECK (length(details) <= 2000),
  response text CHECK (length(response) <= 2000),
  handled_by uuid,
  handled_by_name text CHECK (length(handled_by_name) <= 200),
  closed_at timestamptz,
  export_id uuid,
  -- Erasure: the plan as reviewed, who reviewed it, who ran it, and what was deleted and kept.
  erasure_plan jsonb CHECK (jsonb_typeof(erasure_plan) = 'object' AND pg_column_size(erasure_plan) < 65536),
  -- Set (and committed) before the first file is removed: from then the request can't be withdrawn or rejected,
  -- only run to its end.
  erasure_started_at timestamptz,
  reviewed_by uuid,
  reviewed_by_name text CHECK (length(reviewed_by_name) <= 200),
  reviewed_at timestamptz,
  executed_by uuid,
  executed_by_name text CHECK (length(executed_by_name) <= 200),
  executed_at timestamptz,
  outcome jsonb CHECK (jsonb_typeof(outcome) = 'object' AND pg_column_size(outcome) < 65536),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CONSTRAINT data_requests_number UNIQUE (school_id, number),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, export_id) REFERENCES privacy_exports (school_id, id),
  CONSTRAINT data_requests_closed CHECK ((status IN ('completed', 'rejected', 'withdrawn')) = (closed_at IS NOT NULL)),
  -- An erasure names its student until it has run.
  CONSTRAINT data_requests_erasure_student CHECK (kind <> 'erasure' OR student_id IS NOT NULL OR executed_at IS NOT NULL),
  CONSTRAINT data_requests_review CHECK ((reviewed_at IS NULL) = (reviewed_by IS NULL)),
  -- Two steps by two people: an erasure runs only after a review, and never by the person who reviewed it.
  CONSTRAINT data_requests_two_people CHECK (
    (executed_at IS NULL AND executed_by IS NULL AND outcome IS NULL)
    OR (kind = 'erasure' AND executed_at IS NOT NULL AND executed_by IS NOT NULL AND outcome IS NOT NULL
        AND reviewed_by IS NOT NULL AND reviewed_by <> executed_by)
  ),
  -- An erasure is completed by running it, not by a status change.
  CONSTRAINT data_requests_erasure_done CHECK (kind <> 'erasure' OR status <> 'completed' OR executed_at IS NOT NULL)
);
CREATE INDEX data_requests_status_idx ON data_requests (school_id, status, raised_at DESC);
CREATE INDEX data_requests_guardian_idx ON data_requests (school_id, guardian_id);
CREATE INDEX data_requests_student_idx ON data_requests (school_id, student_id);
CREATE INDEX data_requests_export_idx ON data_requests (school_id, export_id);
CREATE TRIGGER data_requests_updated_at BEFORE UPDATE ON data_requests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
SELECT enable_school_isolation('data_requests', ARRAY['select', 'insert', 'update', 'delete']);
GRANT SELECT, INSERT, UPDATE, DELETE ON data_requests TO app_user;
GRANT SELECT ON data_requests TO platform_app;

-- ── 6. Retention ────────────────────────────────────────────────────────────────────────────────────────────────────

-- The school's own periods. No row, or months NULL: keep (the default wherever the PRD gives no period).
CREATE TABLE retention_rules (
  school_id uuid NOT NULL REFERENCES schools (id),
  category text NOT NULL CHECK (category IN ('former_students', 'notifications', 'import_files')),
  months smallint CHECK (months BETWEEN 1 AND 300),
  -- The school's own note on why it chose the period.
  note text CHECK (length(note) <= 500),
  updated_by uuid NOT NULL,
  updated_by_name text NOT NULL CHECK (btrim(updated_by_name) <> '' AND length(updated_by_name) <= 200),
  -- A period for 'former_students' erases students' records, so like a single erasure it takes two people: the job
  -- acts on it only once a second leader has confirmed it. Changing the period clears the confirmation.
  confirmed_by uuid,
  confirmed_by_name text CHECK (length(confirmed_by_name) <= 200),
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, category),
  CONSTRAINT retention_rules_confirmed CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL)
    AND (confirmed_by IS NULL) = (confirmed_by_name IS NULL) AND (confirmed_by IS NULL OR months IS NOT NULL)),
  CONSTRAINT retention_rules_two_people CHECK (confirmed_by IS NULL OR confirmed_by <> updated_by)
);
CREATE TRIGGER retention_rules_updated_at BEFORE UPDATE ON retention_rules
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
SELECT enable_school_isolation('retention_rules', ARRAY['select', 'insert', 'update', 'delete']);
GRANT SELECT, INSERT, UPDATE, DELETE ON retention_rules TO app_user;
GRANT SELECT ON retention_rules TO platform_app;

-- What each nightly run deleted (counts only). A dry run writes nothing.
CREATE TABLE retention_runs (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  ran_at timestamptz NOT NULL,
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object' AND pg_column_size(result) < 16384),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id)
);
CREATE INDEX retention_runs_school_idx ON retention_runs (school_id, ran_at DESC);
SELECT enable_school_isolation('retention_runs', ARRAY['select', 'insert', 'delete']);
GRANT SELECT, INSERT, DELETE ON retention_runs TO app_user;
GRANT SELECT ON retention_runs TO platform_app;

-- ── 7. Offboarding: the platform's record ───────────────────────────────────────────────────────────────────────────

CREATE TABLE school_offboardings (
  school_id uuid PRIMARY KEY REFERENCES schools (id),
  status text NOT NULL DEFAULT 'started'
    CHECK (status IN ('started', 'export_running', 'export_ready', 'scheduled', 'deleting', 'deleted')),
  started_by uuid NOT NULL REFERENCES platform_users (id),
  started_at timestamptz NOT NULL,
  -- The export: the run in progress (a newer run supersedes an older one), its files and what they hold.
  export_run uuid,
  export_started_at timestamptz,
  export_ready_at timestamptz,
  export_problem text CHECK (length(export_problem) <= 500),
  export_parts jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(export_parts) = 'array' AND pg_column_size(export_parts) < 65536),
  export_contents jsonb CHECK (jsonb_typeof(export_contents) = 'object' AND pg_column_size(export_contents) < 65536),
  -- The date agreed with the school (IST), and the note recording the agreement.
  delete_on date,
  agreed_note text CHECK (length(agreed_note) <= 500),
  scheduled_by uuid REFERENCES platform_users (id),
  scheduled_at timestamptz,
  dry_run jsonb CHECK (jsonb_typeof(dry_run) = 'object' AND pg_column_size(dry_run) < 65536),
  dry_run_at timestamptz,
  -- The school's files (schools/<school>/ in the file store) go first; the rows only afterwards.
  files_deleted_at timestamptz,
  files_deleted integer CHECK (files_deleted >= 0),
  -- The deletion runs after the request that started it has answered: when it began, and why it stopped if it did
  -- (status stays 'deleting': no new export and no new date under a deletion; it is simply run again).
  delete_started_at timestamptz,
  delete_problem text CHECK (length(delete_problem) <= 500),
  -- Written only by offboard_delete_school.
  deleted_at timestamptz,
  deleted_by uuid REFERENCES platform_users (id),
  certificate jsonb CHECK (jsonb_typeof(certificate) = 'object' AND pg_column_size(certificate) < 131072),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT school_offboardings_schedule CHECK ((delete_on IS NULL) = (scheduled_by IS NULL)
    AND (delete_on IS NULL) = (scheduled_at IS NULL) AND (delete_on IS NULL OR agreed_note IS NOT NULL)),
  CONSTRAINT school_offboardings_deleted CHECK (
    (status = 'deleted') = (deleted_at IS NOT NULL)
    AND (deleted_at IS NULL) = (deleted_by IS NULL)
    AND (deleted_at IS NULL) = (certificate IS NULL)
    AND (deleted_at IS NULL OR (files_deleted_at IS NOT NULL AND delete_on IS NOT NULL AND export_ready_at IS NOT NULL))
  )
);
CREATE INDEX school_offboardings_started_by_idx ON school_offboardings (started_by);
CREATE INDEX school_offboardings_scheduled_by_idx ON school_offboardings (scheduled_by) WHERE scheduled_by IS NOT NULL;
CREATE INDEX school_offboardings_deleted_by_idx ON school_offboardings (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE TRIGGER school_offboardings_updated_at BEFORE UPDATE ON school_offboardings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- A certificate is never changed or removed, and a deleted school's record never goes back.
CREATE FUNCTION school_offboardings_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'school_offboardings is a permanent record: % is not allowed', TG_OP
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'school_offboardings: the school''s data is deleted; its record can''t change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION school_offboardings_guard() FROM PUBLIC;
CREATE TRIGGER school_offboardings_guard BEFORE UPDATE OR DELETE ON school_offboardings
  FOR EACH ROW EXECUTE FUNCTION school_offboardings_guard();
CREATE TRIGGER school_offboardings_no_truncate BEFORE TRUNCATE ON school_offboardings
  FOR EACH STATEMENT EXECUTE FUNCTION school_offboardings_guard();
ALTER TABLE school_offboardings ENABLE ALWAYS TRIGGER school_offboardings_guard;
ALTER TABLE school_offboardings ENABLE ALWAYS TRIGGER school_offboardings_no_truncate;

ALTER TABLE school_offboardings ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_offboardings FORCE ROW LEVEL SECURITY;
CREATE POLICY school_offboardings_platform_all ON school_offboardings FOR ALL TO platform_app
  USING (true) WITH CHECK (true);
CREATE POLICY school_offboardings_migrator_all ON school_offboardings FOR ALL TO migrator
  USING (true) WITH CHECK (true);
-- platform_app starts the record and moves it up to 'scheduled'. The deletion's own columns (files aside) are written
-- only by offboard_delete_school, so the API's role can't mark a school deleted or write a certificate.
GRANT SELECT, INSERT ON school_offboardings TO platform_app;
GRANT UPDATE (status, export_run, export_started_at, export_ready_at, export_problem, export_parts, export_contents,
              delete_on, agreed_note, scheduled_by, scheduled_at, dry_run, dry_run_at, files_deleted_at, files_deleted,
              delete_started_at, delete_problem)
  ON school_offboardings TO platform_app;

-- ── 8. The offboarding purge ────────────────────────────────────────────────────────────────────────────────────────

-- See the header (8). plpgsql, so the flag is checked before school_offboardings is read: a caller who never set the
-- flag (every delete the app makes) never touches that table, which app_user may not read.
CREATE FUNCTION offboarding_purge_allowed(p_school_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE
AS $$
BEGIN
  IF p_school_id IS NULL OR current_setting('app.offboarding_purge', true) IS DISTINCT FROM p_school_id::text THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
      FROM schools s
      JOIN school_offboardings o ON o.school_id = s.id
     WHERE s.id = p_school_id
       AND s.lifecycle_state = 'offboarded'
       AND NOT s.is_demo
       AND o.export_ready_at IS NOT NULL
       AND o.files_deleted_at IS NOT NULL
       AND o.deleted_at IS NULL
       AND o.delete_on IS NOT NULL
       AND o.delete_on <= (now() AT TIME ZONE 'Asia/Kolkata')::date
  );
END
$$;

-- 0017's guard, plus the offboarding case.
CREATE OR REPLACE FUNCTION fee_records_guard_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (current_setting('app.ledger_purge', true) IS DISTINCT FROM OLD.school_id::text
      OR NOT EXISTS (
        SELECT 1 FROM schools s
         WHERE s.id = OLD.school_id AND (s.is_demo OR s.is_training OR s.lifecycle_state = 'draft')
      ))
     AND NOT offboarding_purge_allowed(OLD.school_id) THEN
    RAISE EXCEPTION '% is a financial record: DELETE is not allowed', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation', HINT = 'Record a new version or a reversal entry instead.';
  END IF;
  RETURN OLD;
END
$$;

-- 0026's helper, plus the offboarding case.
CREATE OR REPLACE FUNCTION exam_purge_allowed(p_school_id uuid) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT (current_setting('app.exam_purge', true) IS NOT DISTINCT FROM p_school_id::text
          AND EXISTS (SELECT 1 FROM schools s
                       WHERE s.id = p_school_id AND (s.is_demo OR s.is_training OR s.lifecycle_state = 'draft')))
      OR offboarding_purge_allowed(p_school_id)
$$;

-- 0029's helper, plus the offboarding case.
CREATE OR REPLACE FUNCTION payroll_purge_allowed(p_school_id uuid) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT (current_setting('app.payroll_purge', true) IS NOT DISTINCT FROM p_school_id::text
          AND EXISTS (SELECT 1 FROM schools s
                       WHERE s.id = p_school_id AND (s.is_demo OR s.is_training OR s.lifecycle_state = 'draft')))
      OR offboarding_purge_allowed(p_school_id)
$$;

-- 0027's guard, plus the offboarding case.
CREATE OR REPLACE FUNCTION hr_records_guard_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schools s
     WHERE s.id = OLD.school_id AND (s.is_demo OR s.is_training OR s.lifecycle_state = 'draft')
  ) AND NOT offboarding_purge_allowed(OLD.school_id) THEN
    RAISE EXCEPTION '% is a permanent record: DELETE is not allowed', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation', HINT = 'Post a reversal entry, cancel the request or reject the claim instead.';
  END IF;
  RETURN OLD;
END
$$;

-- 0031's support records (who asked to look at the school, the sessions, the school's tickets and their messages) are
-- the school's too, and go with it. Their delete guard is a statement-level trigger, which can't see whose rows a
-- statement removes, so it gets the offboarding case in two parts: the statement is let through only inside an
-- offboarding window, for these four tables only; and a new row-level trigger on each lets a row go only if it
-- belongs to the school that window is for. Outside the window nothing changes: every DELETE is refused, for everyone.
CREATE OR REPLACE FUNCTION support_records_are_kept() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_school text := current_setting('app.offboarding_purge', true);
BEGIN
  IF TG_OP = 'DELETE'
     AND TG_TABLE_NAME IN ('support_grants', 'support_sessions', 'support_tickets', 'support_ticket_messages')
     AND v_school ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND offboarding_purge_allowed(v_school::uuid) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION '% is a permanent record: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END
$$;

CREATE FUNCTION offboarding_rows_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT offboarding_purge_allowed(OLD.school_id) THEN
    RAISE EXCEPTION '% is a permanent record: DELETE is not allowed', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END
$$;
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['support_grants', 'support_sessions', 'support_tickets', 'support_ticket_messages'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION offboarding_rows_only()',
      t || '_offboarding_only', t
    );
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_offboarding_only');
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION offboarding_rows_only() FROM PUBLIC;

-- A support view (0031) never reads a consent answer, a privacy request or an export: the same RESTRICTIVE policy
-- 0031 put on the other private records. (It can't write them either: app_school_writable() is false in a view, and
-- none of the privacy routes is on the support allowlist.)
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['consent_events', 'data_requests', 'privacy_exports'] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON %I AS RESTRICTIVE FOR SELECT TO app_user USING (NOT (SELECT app_support_view()))',
      t || '_hidden_in_support_view', t
    );
  END LOOP;
END
$$;

-- ── 9, 10. The dry run and the deletion ─────────────────────────────────────────────────────────────────────────────

-- The tables the platform keeps (shared/privacy.ts OFFBOARDING_KEPT, without the schools row itself).
CREATE FUNCTION offboarding_kept_tables() RETURNS text[]
LANGUAGE sql IMMUTABLE
AS $$ SELECT ARRAY['audit_log', 'platform_audit', 'billing_invoices', 'usage_daily', 'school_offboardings'] $$;

-- The tables a deletion empties for the school: every table of this schema with a school_id column, except the ones
-- the platform keeps (shared/privacy.ts OFFBOARDING_KEPT).
CREATE FUNCTION offboarding_tables() RETURNS TABLE (name text)
LANGUAGE sql STABLE
AS $$
  SELECT c.relname::text
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
   -- The schema this function's own tables live in (its search_path puts pg_catalog first, so current_schema()
   -- would not name it).
   WHERE c.relnamespace = (SELECT s.relnamespace FROM pg_class s WHERE s.oid = 'schools'::regclass)
     AND c.relkind IN ('r', 'p')
     AND a.attname = 'school_id' AND a.attnum > 0 AND NOT a.attisdropped
     AND c.relname <> ALL (offboarding_kept_tables())
   ORDER BY c.relname
$$;

-- The sign-in accounts tied to a school that hold no role anywhere else.
CREATE FUNCTION offboarding_accounts(p_school_id uuid) RETURNS TABLE (id uuid)
LANGUAGE sql STABLE
AS $$
  SELECT u.id
    FROM users u
   WHERE (EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.school_id = p_school_id)
          OR EXISTS (SELECT 1 FROM staff st WHERE st.user_id = u.id AND st.school_id = p_school_id)
          OR EXISTS (SELECT 1 FROM sessions se WHERE se.user_id = u.id AND se.school_id = p_school_id))
     AND NOT EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.school_id <> p_school_id)
     AND NOT EXISTS (SELECT 1 FROM staff st WHERE st.user_id = u.id AND st.school_id <> p_school_id)
$$;

CREATE FUNCTION offboarding_dry_run(p_school_id uuid, p_platform_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
AS $$
DECLARE
  t text;
  n bigint;
  v_tables jsonb := '{}'::jsonb;
  v_kept jsonb := '{}'::jsonb;
  v_rows bigint := 0;
  v_accounts bigint;
BEGIN
  IF p_platform_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM platform_users u WHERE u.id = p_platform_user_id AND u.disabled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'offboarding_dry_run: an enabled platform user is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM schools s WHERE s.id = p_school_id) THEN
    RAISE EXCEPTION 'offboarding_dry_run: no such school' USING ERRCODE = 'foreign_key_violation';
  END IF;
  FOR t IN SELECT name FROM offboarding_tables() LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE school_id = $1', t) INTO n USING p_school_id;
    IF n > 0 THEN
      v_tables := v_tables || jsonb_build_object(t, n);
      v_rows := v_rows + n;
    END IF;
  END LOOP;
  FOREACH t IN ARRAY offboarding_kept_tables() LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE school_id = $1', t) INTO n USING p_school_id;
    v_kept := v_kept || jsonb_build_object(t, n);
  END LOOP;
  v_kept := v_kept || jsonb_build_object('schools', 1);
  SELECT count(*) INTO v_accounts FROM offboarding_accounts(p_school_id);
  RETURN jsonb_build_object('tables', v_tables, 'rows', v_rows, 'accounts', v_accounts, 'kept', v_kept);
END
$$;

-- Deletes the school's data. Errors:
--   42501  not an enabled platform owner
--   23503  no such school
--   OF001  the school is not offboarded          OF002  the demo school
--   OF003  no export yet, no agreed date, or the date has not come (by the API's clock or the database's)
--   OF004  already deleted                       OF005  the typed subdomain is wrong
--   OF006  the school's files are not deleted yet
--   OF007  a table could not be emptied (a foreign key from data that is kept)
CREATE FUNCTION offboard_delete_school(
  p_school_id uuid, p_platform_user_id uuid, p_confirm text, p_request_id text, p_now timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_school schools%ROWTYPE;
  v_off school_offboardings%ROWTYPE;
  v_owner text;
  v_today date;
  v_pending text[];
  v_next text[];
  v_tables jsonb := '{}'::jsonb;
  v_kept jsonb := '{}'::jsonb;
  v_kept_list jsonb;
  v_rows bigint := 0;
  v_accounts uuid[];
  v_accounts_deleted int := 0;
  v_user uuid;
  v_cert jsonb;
  t text;
  n bigint;
  v_progress boolean;
BEGIN
  IF p_platform_user_id IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'offboard_delete_school: an enabled platform owner is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT u.name INTO v_owner FROM platform_users u
   WHERE u.id = p_platform_user_id AND u.disabled_at IS NULL AND u.role = 'owner';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'offboard_delete_school: an enabled platform owner is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- One deletion of a school at a time, whatever else holds its row.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'offboarding:' || ('school_offboardings'::regclass::oid)::text || ':' || p_school_id::text, 0));
  SELECT * INTO v_school FROM schools s WHERE s.id = p_school_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'offboard_delete_school: no such school' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_school.is_demo THEN
    RAISE EXCEPTION 'offboard_delete_school: the demo school is permanent' USING ERRCODE = 'OF002';
  END IF;
  IF v_school.lifecycle_state <> 'offboarded' THEN
    RAISE EXCEPTION 'offboard_delete_school: the school is %, not offboarded', v_school.lifecycle_state
      USING ERRCODE = 'OF001';
  END IF;
  SELECT * INTO v_off FROM school_offboardings o WHERE o.school_id = p_school_id FOR UPDATE;
  IF FOUND AND v_off.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'offboard_delete_school: already deleted' USING ERRCODE = 'OF004';
  END IF;
  v_today := (p_now AT TIME ZONE 'Asia/Kolkata')::date;
  IF NOT FOUND OR v_off.export_ready_at IS NULL OR v_off.delete_on IS NULL OR v_off.delete_on > v_today
     OR v_off.delete_on > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'offboard_delete_school: the export, the agreed date or the date itself is not there yet'
      USING ERRCODE = 'OF003';
  END IF;
  IF lower(btrim(coalesce(p_confirm, ''))) <> v_school.subdomain THEN
    RAISE EXCEPTION 'offboard_delete_school: the subdomain typed to confirm is wrong' USING ERRCODE = 'OF005';
  END IF;
  IF v_off.files_deleted_at IS NULL THEN
    RAISE EXCEPTION 'offboard_delete_school: the school''s files are not deleted yet' USING ERRCODE = 'OF006';
  END IF;

  -- The accounts to consider, before their role rows go.
  SELECT coalesce(array_agg(a.id), '{}'::uuid[]) INTO v_accounts FROM offboarding_accounts(p_school_id) a;

  -- The four windows, each for this school only and only while offboarding_purge_allowed holds (header, 8).
  PERFORM set_config('app.offboarding_purge', p_school_id::text, true);

  -- The schools row keeps no pointer to an account.
  UPDATE schools SET handover_signed_at = NULL, handover_signed_by = NULL WHERE id = p_school_id;

  -- Every table, children before parents without a hand-kept order: a table whose rows are still referenced is tried
  -- again on the next pass, until a pass deletes nothing more.
  SELECT coalesce(array_agg(o.name), '{}'::text[]) INTO v_pending FROM offboarding_tables() o;
  -- The school's core tables must be among them: a deletion that found nothing to empty must fail, never "succeed".
  IF NOT (ARRAY['students', 'guardians', 'staff', 'ledger_entries', 'sessions', 'support_tickets'] <@ v_pending) THEN
    RAISE EXCEPTION 'offboard_delete_school: the school tables were not found' USING ERRCODE = 'OF007';
  END IF;
  LOOP
    v_progress := false;
    v_next := '{}'::text[];
    FOREACH t IN ARRAY v_pending LOOP
      BEGIN
        EXECUTE format('DELETE FROM %I WHERE school_id = $1', t) USING p_school_id;
        GET DIAGNOSTICS n = ROW_COUNT;
        v_progress := true;
        IF n > 0 THEN
          v_tables := v_tables || jsonb_build_object(t, n);
          v_rows := v_rows + n;
        END IF;
      EXCEPTION WHEN foreign_key_violation THEN
        v_next := v_next || t;
      END;
    END LOOP;
    EXIT WHEN cardinality(v_next) = 0;
    IF NOT v_progress THEN
      RAISE EXCEPTION 'offboard_delete_school: could not empty %', array_to_string(v_next, ', ') USING ERRCODE = 'OF007';
    END IF;
    v_pending := v_next;
  END LOOP;
  PERFORM set_config('app.offboarding_purge', '', true);

  -- Accounts that belong to no other school. One still referenced elsewhere (an invite it created at another school)
  -- stays, and is not counted.
  FOREACH v_user IN ARRAY v_accounts LOOP
    BEGIN
      DELETE FROM otp_challenges c WHERE c.ticket_user_id = v_user;
      DELETE FROM user_credentials c WHERE c.user_id = v_user;
      DELETE FROM users u WHERE u.id = v_user;
      v_accounts_deleted := v_accounts_deleted + 1;
    EXCEPTION WHEN foreign_key_violation THEN
      NULL;
    END;
  END LOOP;

  -- The schools row stays for the tax invoices that name it: its name, address, GSTIN, plan and dates. Its contacts,
  -- its own settings and its test whitelist (phones and emails) are cleared.
  UPDATE schools
     SET settings = '{}'::jsonb,
         uat_whitelist = '{"phones": [], "emails": []}'::jsonb,
         billing_email = NULL,
         logo_key = NULL
   WHERE id = p_school_id;

  FOREACH t IN ARRAY offboarding_kept_tables() LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE school_id = $1', t) INTO n USING p_school_id;
    v_kept := v_kept || jsonb_build_object(t, n);
  END LOOP;
  v_kept := v_kept || jsonb_build_object('schools', 1);

  v_cert := jsonb_build_object(
    'number', 'DEL-' || to_char(v_today, 'YYYYMMDD') || '-' || upper(left(replace(p_school_id::text, '-', ''), 8)),
    'school', jsonb_build_object('id', p_school_id, 'name', v_school.name, 'subdomain', v_school.subdomain),
    'offboardedOn', (v_school.lifecycle_changed_at AT TIME ZONE 'Asia/Kolkata')::date,
    'exportReadyAt', v_off.export_ready_at,
    'agreedDeleteOn', v_off.delete_on,
    'deletedAt', p_now,
    'deletedBy', v_owner,
    'counts', jsonb_build_object(
      'tables', v_tables, 'rows', v_rows, 'files', coalesce(v_off.files_deleted, 0),
      'accounts', v_accounts_deleted, 'kept', v_kept
    )
  );
  v_cert := v_cert || jsonb_build_object('digest', encode(sha256(convert_to(v_cert::text, 'UTF8')), 'hex'));

  UPDATE school_offboardings
     SET status = 'deleted', deleted_at = p_now, deleted_by = p_platform_user_id, certificate = v_cert
   WHERE school_id = p_school_id;

  INSERT INTO platform_audit (
    id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, before, after, request_id
  ) VALUES (
    gen_random_uuid(), 'platform', 'platform', p_platform_user_id, 'school.data_deleted', 'school', p_school_id,
    p_school_id, jsonb_build_object('rows', v_rows, 'tables', v_tables),
    jsonb_build_object('certificate', v_cert ->> 'number', 'digest', v_cert ->> 'digest',
                       'files', coalesce(v_off.files_deleted, 0), 'accounts', v_accounts_deleted, 'kept', v_kept),
    left(p_request_id, 128)
  );
  RETURN v_cert;
END
$$;

-- ── 11. The nightly retention job's schools ─────────────────────────────────────────────────────────────────────────

-- Ids only. Schools that take writes: a suspended or offboarded school is read-only, a draft has no data.
CREATE FUNCTION retention_schools() RETURNS TABLE (id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT s.id FROM schools s WHERE s.lifecycle_state IN ('setup', 'uat', 'handover', 'live') ORDER BY s.id
$$;

-- An erased guardian's sign-in account (src/auth/erase-account.ts). app_user may not delete from users; this removes
-- one account, and only one that is tied to nothing any more: no role at any school, no staff record, and no guardian
-- record with its phone anywhere. Such an account can't sign in to anything, so removing it takes nothing from
-- anyone. Returns whether it was removed.
CREATE FUNCTION delete_unlinked_account(p_user_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
AS $$
BEGIN
  IF p_user_id IS NULL
     OR EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = p_user_id)
     OR EXISTS (SELECT 1 FROM staff st WHERE st.user_id = p_user_id)
     OR EXISTS (SELECT 1 FROM users u JOIN guardians g ON g.phone = u.phone
                 WHERE u.id = p_user_id AND g.erased_at IS NULL) THEN
    RETURN false;
  END IF;
  DELETE FROM notifications n WHERE n.user_id = p_user_id;
  DELETE FROM push_subscriptions p WHERE p.user_id = p_user_id;
  DELETE FROM sessions se WHERE se.user_id = p_user_id;
  DELETE FROM otp_challenges c WHERE c.ticket_user_id = p_user_id;
  DELETE FROM user_credentials c WHERE c.user_id = p_user_id;
  DELETE FROM users u WHERE u.id = p_user_id;
  RETURN FOUND;
EXCEPTION WHEN foreign_key_violation THEN
  -- Still referenced (an invite it accepted, a setup step it completed): it stays.
  RETURN false;
END
$$;

-- 0033's archive guards, the rollover's records, the lifecycle history and the certificates all take their one bypass
-- from app_year_purge: 0033's text, word for word, plus the offboarding window (the same shape as the guards above).
CREATE OR REPLACE FUNCTION app_year_purge(p_school_id uuid) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT (coalesce(current_setting('app.year_purge', true), '') = p_school_id::text
     AND EXISTS (
       SELECT 1 FROM schools s
        WHERE s.id = p_school_id AND (s.is_demo OR s.is_training OR s.lifecycle_state = 'draft')
     ))
      OR offboarding_purge_allowed(p_school_id)
$$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'offboarding_purge_allowed(uuid)', 'fee_records_guard_delete()', 'exam_purge_allowed(uuid)', 'app_year_purge(uuid)',
    'payroll_purge_allowed(uuid)', 'hr_records_guard_delete()', 'offboarding_tables()', 'offboarding_kept_tables()',
    'support_records_are_kept()', 'offboarding_rows_only()',
    'offboarding_accounts(uuid)', 'offboarding_dry_run(uuid, uuid)',
    'offboard_delete_school(uuid, uuid, text, text, timestamptz)', 'retention_schools()',
    'delete_unlinked_account(uuid)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, %I, pg_temp', f, current_schema());
  END LOOP;
END
$$;

REVOKE ALL ON FUNCTION offboarding_purge_allowed(uuid), offboarding_tables(), offboarding_kept_tables(),
  offboarding_accounts(uuid), offboarding_dry_run(uuid, uuid),
  offboard_delete_school(uuid, uuid, text, text, timestamptz), retention_schools(),
  delete_unlinked_account(uuid) FROM PUBLIC;
-- The delete guards call it as whoever deletes (SECURITY INVOKER), like exam_purge_allowed and payroll_purge_allowed.
GRANT EXECUTE ON FUNCTION offboarding_purge_allowed(uuid) TO app_user, platform_app;
GRANT EXECUTE ON FUNCTION offboarding_dry_run(uuid, uuid),
  offboard_delete_school(uuid, uuid, text, text, timestamptz) TO platform_app;
GRANT EXECUTE ON FUNCTION retention_schools(), delete_unlinked_account(uuid) TO app_user;

-- ── 12. message_log: a paid message held back for want of consent ───────────────────────────────────────────────────
-- The list is rebuilt from the constraint as it stands (whatever earlier migrations added), plus the new status.

DO $$
DECLARE
  v_def text;
  v_values text[];
  v_list text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
    FROM pg_constraint c
   WHERE c.conname = 'message_log_status_check' AND c.conrelid = 'message_log'::regclass;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('delivered' = ANY (v_values)) THEN
    RAISE EXCEPTION '0034: could not read the values of message_log_status_check from %', v_def;
  END IF;
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || ARRAY['suppressed_consent']) AS t(v)) x;
  ALTER TABLE message_log DROP CONSTRAINT message_log_status_check;
  EXECUTE format(
    'ALTER TABLE message_log ADD CONSTRAINT message_log_status_check CHECK (status IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE message_log VALIDATE CONSTRAINT message_log_status_check;
END
$$;

-- ── 13. The training sandbox's reset deletes the privacy records too ────────────────────────────────────────────────
-- 0033's function (the latest), word for word, plus the block marked 0034 (after push_subscriptions, before anything
-- that names a student or a guardian). The app.year_purge, app.exam_purge, app.ledger_purge and app.payroll_purge
-- sections are untouched. CREATE OR REPLACE keeps the owner and the grants; the search_path setting is set again below (a replaced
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
