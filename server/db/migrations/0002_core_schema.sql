-- 0002: database roles, the core school tables and school isolation (Prompt 4; PRD CORE-1, CORE-2, CORE-3, PLAT-8).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- How isolation works (server/README.md, "School isolation"):
-- - The API connects as app_user (no BYPASSRLS, not a superuser, not an owner). Every request runs in a transaction
--   that starts with set_config('app.school_id', <the session's school>, true) (withSchool in src/db/school-scope.ts).
-- - Every table with a school_id column has row-level security enabled AND forced, with one policy per command for
--   app_user: school_id = app_school_id(). A missing, empty or malformed setting makes app_school_id() NULL, so the
--   policies match no rows and reject every write.
-- - Only platform_app may read across schools: its policies are granted TO platform_app (a role check, not a setting:
--   any role can set a custom setting such as app.platform, so a setting could never be trusted for this).
-- - Every reference between school tables is a composite foreign key (school_id, x_id) -> (school_id, id), so a row
--   can never point at another school's row, even with RLS bypassed.
-- - The tables are owned by migrator. app_user and platform_app own nothing, so FORCE ROW LEVEL SECURITY is not what
--   protects them (RLS always applies to non-owners); it is there so the owner is bound by policies too. migrator gets
--   an explicit all-rows policy, so data migrations and dumps run as migrator (or the RDS master, a member of it) see
--   every school instead of silently matching nothing; as the owner it could drop any policy anyway.
-- - Ids are globally unique (uuid primary keys). A school that already knows an id can learn from a unique-key
--   error that it exists in another school; it can never read or change that row. Accepted, because ids carry no
--   data. Caveats: v7 ids start with a timestamp and seed ids (src/db/seed/ids.ts) are derived from public mock keys,
--   so they are not secrets; nothing may treat knowing an id as permission.
-- - Views and SECURITY DEFINER functions would run with their owner's rights and skip RLS. Views must be created
--   WITH (security_invoker = true); a SECURITY DEFINER function needs an entry on the leak suite's allowlist and a
--   fixed search_path. The leak suite fails on anything else app_user or platform_app can reach.
--
-- Fixed value sets are text columns with a CHECK, never enum types: a CHECK can be replaced in one transaction
-- (adding or retiring a value), while an enum value can't be removed and a new one can't be used in the transaction
-- that adds it. Drizzle mirrors them as text({ enum }).
--
-- Conventions for later migrations:
-- - Start with `SET LOCAL ROLE migrator;` so new objects are owned by migrator (a test checks every table's owner).
-- - A new school table: school_id uuid NOT NULL REFERENCES schools (id), UNIQUE (school_id, id), composite foreign
--   keys, an index for each foreign key, `SELECT enable_school_isolation('<table>');`, and explicit grants. The leak
--   suite discovers it automatically and fails until its fixture has rows for it.
--
-- Unqualified names, so everything lands in the connection's search_path (public in dev, staging and production; a
-- throwaway schema per integration-test run). Roles are cluster-wide, hence the IF NOT EXISTS guards.

-- ── 1. Roles ────────────────────────────────────────────────────────────────────────────────────────────────────────
-- migrator: owns the schema objects; migrations run their DDL as this role (SET ROLE). LOGIN so the infrastructure
--   follow-up can run migrations as migrator directly (IAM on RDS); locally the Docker superuser runs them.
-- app_user: the API and jobs. DML on school tables, always through RLS.
-- platform_app: the platform console (/api/platform/*). Cross-school SELECT, and creates and updates schools.
-- No passwords here (secrets never go in migrations). On RDS the three authenticate with IAM tokens through rds_iam;
-- locally `npm run db:migrate` sets the passwords from the connection URLs in .env (src/db/roles.ts).
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['migrator', 'app_user', 'platform_app'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      BEGIN
        EXECUTE format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', r);
      EXCEPTION WHEN duplicate_object OR unique_violation THEN
        NULL; -- created at the same moment by a migration of another database in this cluster
      END;
    END IF;
  END LOOP;

  -- The roles may predate this migration (they are cluster-wide): refuse to continue if any of them can skip RLS or
  -- create roles or databases, or if an app role belongs to another role (such as migrator, which would make it the
  -- tables' owner). rds_iam is the one membership allowed.
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('migrator', 'app_user', 'platform_app')
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'migrator, app_user and platform_app must not be superusers or have BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m
    JOIN pg_roles member ON member.oid = m.member
    JOIN pg_roles parent ON parent.oid = m.roleid
    WHERE member.rolname IN ('app_user', 'platform_app') AND parent.rolname <> 'rds_iam'
  ) THEN
    RAISE EXCEPTION 'app_user and platform_app must not be members of any role (other than rds_iam)';
  END IF;

  -- RDS: IAM authentication instead of passwords. The rds_iam role exists only on RDS.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    FOREACH r IN ARRAY ARRAY['migrator', 'app_user', 'platform_app'] LOOP
      IF NOT pg_has_role(r, 'rds_iam', 'MEMBER') THEN
        EXECUTE format('GRANT rds_iam TO %I', r);
      END IF;
    END LOOP;
  END IF;

  -- The user running migrations must be able to act as migrator. A superuser (local Docker) already can; the RDS
  -- master user is not a superuser, but it created migrator above, which in Postgres 16 gives it ADMIN OPTION only.
  IF current_user <> 'migrator'
    AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    AND NOT (pg_has_role(current_user, 'migrator', 'USAGE') AND pg_has_role(current_user, 'migrator', 'SET')) THEN
    EXECUTE format('GRANT migrator TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  END IF;

  EXECUTE format('GRANT USAGE, CREATE ON SCHEMA %I TO migrator', current_schema());
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO app_user, platform_app', current_schema());
  -- No temporary tables: a temp table named like a school table would shadow it for the rest of a pooled session.
  -- PUBLIC holds TEMPORARY on every database by default; this database's users are only our roles and the owner.
  -- Postgres 15+ already keeps PUBLIC from creating objects in the public schema; say so explicitly anyway.
  -- Both change one shared catalog row, and runs for different schemas (the integration tests) can run at once:
  -- only when a change is still needed, and then under a database-wide lock held to commit, rechecking under it.
  IF has_database_privilege('public', current_database(), 'TEMPORARY')
    OR has_schema_privilege('public', 'public', 'CREATE') THEN
    PERFORM pg_advisory_xact_lock(734029111);
    IF has_database_privilege('public', current_database(), 'TEMPORARY') THEN
      EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
    END IF;
    IF has_schema_privilege('public', 'public', 'CREATE') THEN
      REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    END IF;
  END IF;
END
$$;

-- Prompt 3's tables, and the runner's own, move to migrator like everything else.
ALTER TABLE schema_migrations OWNER TO migrator;
ALTER TABLE idempotency_keys OWNER TO migrator;
ALTER TABLE rate_limit_counters OWNER TO migrator;

SET LOCAL ROLE migrator;

-- ── 2. Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────

-- The school of the current transaction, or NULL when app.school_id is missing, empty or not a UUID. Never raises,
-- so a bad setting can only ever mean "no rows", not an error path someone might catch and retry around.
CREATE FUNCTION app_school_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN s ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN s::uuid
  END
  FROM (SELECT current_setting('app.school_id', true) AS s) AS setting
$$;
REVOKE ALL ON FUNCTION app_school_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_school_id() TO app_user, platform_app;

-- Enables and forces RLS on a school table and creates its policies: one per command for app_user, keyed on
-- app_school_id() (wrapped in a sub-select so it is evaluated once per statement, not once per row), a cross-school
-- SELECT for platform_app, and all rows for migrator (the owner; see the header). Later migrations call it for every
-- new school table.
CREATE FUNCTION enable_school_isolation(
  tbl regclass,
  commands text[] DEFAULT ARRAY['select', 'insert', 'update', 'delete']
) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  tbl_name text := (SELECT relname FROM pg_class WHERE oid = tbl);
  cmd text;
  same_school constant text := 'school_id = (SELECT app_school_id())';
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(commands) AS c WHERE c NOT IN ('select', 'insert', 'update', 'delete')) THEN
    RAISE EXCEPTION 'enable_school_isolation: commands must be select, insert, update or delete, not %', commands;
  END IF;
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  FOREACH cmd IN ARRAY commands LOOP
    EXECUTE format(
      'CREATE POLICY %I ON %s FOR %s TO app_user %s',
      tbl_name || '_school_' || cmd,
      tbl,
      upper(cmd),
      CASE cmd
        WHEN 'select' THEN format('USING (%s)', same_school)
        WHEN 'delete' THEN format('USING (%s)', same_school)
        WHEN 'insert' THEN format('WITH CHECK (%s)', same_school)
        WHEN 'update' THEN format('USING (%s) WITH CHECK (%s)', same_school, same_school)
      END
    );
  END LOOP;
  EXECUTE format('CREATE POLICY %I ON %s FOR SELECT TO platform_app USING (true)', tbl_name || '_platform_select', tbl);
  EXECUTE format(
    'CREATE POLICY %I ON %s FOR ALL TO migrator USING (true) WITH CHECK (true)', tbl_name || '_migrator_all', tbl
  );
END
$$;
REVOKE ALL ON FUNCTION enable_school_isolation(regclass, text[]) FROM PUBLIC;

-- Keeps updated_at honest without trusting every UPDATE to set it.
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- ── 3. Schools (the tenants; no school_id, the id is the school) ────────────────────────────────────────────────────

CREATE TABLE schools (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  -- <subdomain>.<our domain> picks the school before sign-in (Prompt 5).
  subdomain text NOT NULL UNIQUE
    CHECK (subdomain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$')
    CHECK (subdomain NOT IN ('www', 'api', 'app', 'admin', 'platform', 'static', 'assets', 'mail', 'staging')),
  lifecycle_state text NOT NULL DEFAULT 'draft'
    CHECK (lifecycle_state IN ('draft', 'setup', 'uat', 'handover', 'live', 'suspended', 'offboarded')),
  board text CHECK (btrim(board) <> ''),
  address text,
  city text,
  state text,
  gstin text CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  -- The school's own preferences, editable by the school. Platform-controlled values (plan, caps, markup, flags) must
  -- not go here; they get their own columns, which app_user is not granted.
  settings jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object' AND pg_column_size(settings) < 65536),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ── 4. School structure (CORE-1) ────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE academic_years (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  label text NOT NULL CHECK (label ~ '^[0-9]{4}-[0-9]{2}$'), -- "2026-27"
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  is_current boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, label),
  -- Every year runs exactly 1 April to 31 March, so two years of a school can only overlap by starting on the same
  -- day, which this rules out (no exclusion constraint, and no btree_gist, needed).
  UNIQUE (school_id, starts_on),
  CHECK (extract(month FROM starts_on) = 4 AND extract(day FROM starts_on) = 1),
  CHECK (ends_on = (starts_on + interval '1 year' - interval '1 day')::date),
  CHECK (left(label, 4) = to_char(starts_on, 'YYYY') AND right(label, 2) = to_char(ends_on, 'YY'))
);
-- At most one current year per school.
CREATE UNIQUE INDEX academic_years_one_current_idx ON academic_years (school_id) WHERE is_current;

CREATE TABLE classes (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 40), -- "10", "LKG"
  sort_order smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, name)
);

CREATE TABLE subjects (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 100),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{1,12}$'),
  short_name text CHECK (btrim(short_name) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, code)
);

-- The bell schedule: one row per teaching period.
CREATE TABLE bell_periods (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  period smallint NOT NULL CHECK (period BETWEEN 1 AND 20),
  starts_at time NOT NULL,
  ends_at time NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, period),
  CHECK (ends_at > starts_at)
);

-- ── 5. Staff (CORE-3) ───────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE staff (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  employee_id text NOT NULL CHECK (btrim(employee_id) <> ''), -- "APS-T-001"
  name text NOT NULL CHECK (btrim(name) <> ''),
  staff_type text NOT NULL CHECK (staff_type IN ('teaching', 'non_teaching')),
  department text,
  designation text,
  phone text CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'), -- E.164, no spaces
  email text CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  qualification text,
  joining_date date NOT NULL,
  employment_type text NOT NULL DEFAULT 'permanent' CHECK (employment_type IN ('permanent', 'probation', 'contract')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_probation', 'notice_period', 'left')),
  last_working_day date,
  reporting_to_id uuid,
  basic_pay_paise bigint CHECK (basic_pay_paise >= 0), -- monthly basic pay; salary structures arrive with payroll
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, employee_id),
  FOREIGN KEY (school_id, reporting_to_id) REFERENCES staff (school_id, id),
  CHECK (reporting_to_id <> id),
  CHECK (last_working_day >= joining_date),
  CHECK (status NOT IN ('notice_period', 'left') OR last_working_day IS NOT NULL)
);
CREATE INDEX staff_reporting_to_idx ON staff (school_id, reporting_to_id);

-- Metadata only: the file itself is in the private S3 bucket under file_key (signed URLs only).
CREATE TABLE staff_documents (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  doc_type text NOT NULL CHECK (btrim(doc_type) <> ''), -- "PAN card"
  file_name text NOT NULL CHECK (btrim(file_name) <> ''),
  file_key text CHECK (btrim(file_key) <> ''), -- NULL until uploaded
  content_type text,
  size_bytes bigint CHECK (size_bytes >= 0),
  masked_value text, -- numbers are only ever stored masked: "XXXXX4821X"
  uploaded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  CHECK ((file_key IS NULL) = (uploaded_at IS NULL))
);
CREATE INDEX staff_documents_staff_idx ON staff_documents (school_id, staff_id);

-- A section belongs to one academic year: next year's 10-A is a new row, so this year's history stays as it was.
CREATE TABLE sections (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  class_id uuid NOT NULL,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 20), -- "A"
  room text,
  class_teacher_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- Lets enrolments reference a section of their own year.
  UNIQUE (school_id, academic_year_id, id),
  UNIQUE (school_id, academic_year_id, class_id, name),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, class_teacher_id) REFERENCES staff (school_id, id)
);
CREATE INDEX sections_class_idx ON sections (school_id, class_id);
CREATE INDEX sections_class_teacher_idx ON sections (school_id, class_teacher_id);

-- ── 6. Students and guardians (CORE-2) ──────────────────────────────────────────────────────────────────────────────

CREATE TABLE students (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  admission_no text NOT NULL CHECK (btrim(admission_no) <> ''),
  first_name text NOT NULL CHECK (btrim(first_name) <> ''),
  last_name text,
  dob date NOT NULL CHECK (dob > '1980-01-01'),
  gender text NOT NULL CHECK (gender IN ('M', 'F', 'O')),
  house text,
  apaar_id text CHECK (apaar_id ~ '^[0-9]{12}$'), -- NULL until the student has one
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn', 'graduated')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, admission_no)
);
CREATE UNIQUE INDEX students_apaar_idx ON students (school_id, apaar_id) WHERE apaar_id IS NOT NULL;

CREATE TABLE guardians (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  name text NOT NULL CHECK (btrim(name) <> ''),
  phone text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'), -- E.164; parents sign in with it (Prompt 5)
  email text CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  language text NOT NULL DEFAULT 'en' CHECK (language ~ '^[a-z]{2}$'),
  has_whatsapp boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id)
);
-- Not unique: two parents may share a phone, and one person can have several guardian rows (a sibling admitted
-- later). Sign-in (Prompt 5) links every guardian row with that phone in the school.
CREATE INDEX guardians_phone_idx ON guardians (school_id, phone);

CREATE TABLE student_guardians (
  school_id uuid NOT NULL REFERENCES schools (id),
  student_id uuid NOT NULL,
  guardian_id uuid NOT NULL,
  relation text NOT NULL CHECK (relation IN ('father', 'mother', 'guardian')),
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, student_id, guardian_id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id)
);
CREATE INDEX student_guardians_guardian_idx ON student_guardians (school_id, guardian_id);

-- A student's place in a section for a year. History is kept: a move or a new year closes the old row (status,
-- ends_on) and adds a new one; rows are not deleted.
CREATE TABLE enrolments (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  student_id uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  section_id uuid NOT NULL,
  roll_no smallint CHECK (roll_no > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'transferred', 'withdrawn', 'completed')),
  starts_on date NOT NULL,
  ends_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  -- The section must be one of the enrolment's own year.
  FOREIGN KEY (school_id, academic_year_id, section_id) REFERENCES sections (school_id, academic_year_id, id),
  CHECK (ends_on >= starts_on),
  -- Active rows are open; closed rows (transferred, withdrawn, completed) say when they ended.
  CHECK ((status = 'active') = (ends_on IS NULL))
);
-- One active enrolment per student per year, and one active holder of each roll number in a section.
CREATE UNIQUE INDEX enrolments_one_active_idx ON enrolments (school_id, student_id, academic_year_id)
  WHERE status = 'active';
CREATE UNIQUE INDEX enrolments_roll_idx ON enrolments (school_id, academic_year_id, section_id, roll_no)
  WHERE status = 'active' AND roll_no IS NOT NULL;
-- Foreign-key and history lookups (the partial indexes above can't serve them).
CREATE INDEX enrolments_student_idx ON enrolments (school_id, student_id);
CREATE INDEX enrolments_year_section_idx ON enrolments (school_id, academic_year_id, section_id);

-- ── 7. Audit log (append-only) ──────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE audit_log (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'platform', 'system')),
  actor_id uuid, -- users arrive in Prompt 5; no foreign key, so the log outlives what it describes
  action text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$'), -- "student.update"
  entity_type text NOT NULL CHECK (btrim(entity_type) <> ''),
  entity_id uuid,
  before jsonb,
  after jsonb,
  request_id text,
  CHECK (actor_type = 'system' OR actor_id IS NOT NULL)
);
CREATE INDEX audit_log_school_time_idx ON audit_log (school_id, occurred_at DESC);
CREATE INDEX audit_log_entity_idx ON audit_log (school_id, entity_type, entity_id);
CREATE INDEX audit_log_actor_idx ON audit_log (school_id, actor_id);

-- The database's clock, not the caller's: an entry can't be back- or forward-dated. An ordinary (not ALWAYS)
-- trigger on purpose: logical replication and a data-only restore run with session_replication_role = replica,
-- which skips it, so copied entries keep their original times.
CREATE FUNCTION audit_log_stamp_time() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.occurred_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER audit_log_stamp_time BEFORE INSERT ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_stamp_time();

-- Statement-level, so it fires (and refuses) even when the statement matches no rows. It applies to every role, the
-- owner and superusers included. The triggers are ENABLE ALWAYS, so session_replication_role = replica (which skips
-- ordinary triggers) doesn't get past them either. Only DDL can (disabling or dropping a trigger), which only the
-- owner, migrator, can run: we rely on DDL going through reviewed migrations only.
CREATE FUNCTION audit_log_is_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation', HINT = 'Record a new audit entry instead.';
END
$$;
CREATE TRIGGER audit_log_no_update_delete BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_is_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_is_append_only();
ALTER TABLE audit_log ENABLE ALWAYS TRIGGER audit_log_no_update_delete;
ALTER TABLE audit_log ENABLE ALWAYS TRIGGER audit_log_no_truncate;

-- ── 8. updated_at triggers ──────────────────────────────────────────────────────────────────────────────────────────

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'schools', 'academic_years', 'classes', 'subjects', 'bell_periods', 'staff', 'staff_documents', 'sections',
    'students', 'guardians', 'enrolments'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_updated_at', t
    );
  END LOOP;
END
$$;

-- ── 9. Row-level security ───────────────────────────────────────────────────────────────────────────────────────────

SELECT enable_school_isolation(t::regclass)
FROM unnest(ARRAY[
  'academic_years', 'classes', 'subjects', 'bell_periods', 'staff', 'staff_documents', 'sections', 'students',
  'guardians', 'student_guardians', 'enrolments'
]) AS t;
-- audit_log: app_user may read and add entries for its school, never change them. platform_app may add entries for
-- what the platform does (creating a school, moving its lifecycle), marked as platform actions.
SELECT enable_school_isolation('audit_log', ARRAY['select', 'insert']);
CREATE POLICY audit_log_platform_insert ON audit_log FOR INSERT TO platform_app WITH CHECK (actor_type = 'platform');
-- And a school can't write entries posing as the platform.
CREATE POLICY audit_log_school_actor ON audit_log AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (actor_type IN ('user', 'system'));

-- schools: a school reads (and edits the profile of) its own row; platform_app reads, creates and updates any.
ALTER TABLE schools ENABLE ROW LEVEL SECURITY;
ALTER TABLE schools FORCE ROW LEVEL SECURITY;
CREATE POLICY schools_school_select ON schools FOR SELECT TO app_user USING (id = (SELECT app_school_id()));
CREATE POLICY schools_school_update ON schools FOR UPDATE TO app_user
  USING (id = (SELECT app_school_id())) WITH CHECK (id = (SELECT app_school_id()));
CREATE POLICY schools_platform_select ON schools FOR SELECT TO platform_app USING (true);
CREATE POLICY schools_platform_insert ON schools FOR INSERT TO platform_app WITH CHECK (true);
CREATE POLICY schools_platform_update ON schools FOR UPDATE TO platform_app USING (true) WITH CHECK (true);
CREATE POLICY schools_migrator_all ON schools FOR ALL TO migrator USING (true) WITH CHECK (true);

-- ── 10. Grants (nothing is granted by default; a new table gets explicit grants) ────────────────────────────────────

GRANT SELECT, INSERT, UPDATE, DELETE ON
  academic_years, classes, subjects, bell_periods, staff, staff_documents, sections, students, guardians,
  student_guardians, enrolments
TO app_user;
GRANT SELECT, INSERT ON audit_log TO app_user;
-- A school may edit its profile, not its subdomain or lifecycle state (the platform's job).
GRANT SELECT, UPDATE (name, board, address, city, state, gstin, settings) ON schools TO app_user;
-- Prompt 3's infrastructure tables: no school data in them, so no RLS.
GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_keys, rate_limit_counters TO app_user;
GRANT SELECT ON schema_migrations TO app_user; -- /api/health/ready

GRANT SELECT ON
  schools, academic_years, classes, subjects, bell_periods, staff, staff_documents, sections, students, guardians,
  student_guardians, enrolments, audit_log
TO platform_app;
GRANT INSERT ON audit_log TO platform_app;
GRANT INSERT ON schools TO platform_app;
-- Never the id or created_at (updated_at is set by its trigger).
GRANT UPDATE (name, subdomain, lifecycle_state, board, address, city, state, gstin, settings) ON schools TO platform_app;
