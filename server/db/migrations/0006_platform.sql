-- 0006: the platform console and the school lifecycle (Prompt 7; PRD PLAT-2, PLAT-3, PLAT-8, PLAT-9).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- 1. schools gets the platform's own columns: is_demo (exactly one, Aarambh), plan and monthly price, the go-live date
--    and when the lifecycle last changed. None is granted to app_user; platform_app may set them when it creates a
--    school (its INSERT grant) but never changes is_demo or the lifecycle afterwards.
-- 2. The lifecycle moves only through transition_school(...), a SECURITY DEFINER function platform_app may call (on
--    the leak suite's allowlist). It locks the school row, re-checks the pair against the state machine (mirrored here
--    from shared/lifecycle.ts; a test compares the two), refuses if the school is no longer in the state the caller
--    checked its preconditions against, and writes the platform_audit row in the same transaction. The API checks the
--    preconditions (facts such as "an admin exists") inside that same transaction, after taking the same row lock
--    (src/platform/schools.ts), so the facts and the move are consistent. platform_app loses its direct UPDATE on
--    lifecycle_state.
-- 3. History: platform_audit is the timeline (action school.lifecycle_changed, school_id, before/after state, reason).
--    It is already append-only (0004's triggers), already what the console's audit page reads, and one source of truth
--    is better than a second history table that could disagree with it. It gets school_id, before, after and reason.
-- 4. Suspended and offboarded schools are read-only for app_user: a RESTRICTIVE policy on every write to every school
--    table (except audit_log: sign-ins at a suspended school are still recorded), keyed on app_school_writable(),
--    which reads the school's own row once per statement (an InitPlan, one primary-key lookup). The API refuses writes
--    first with 423 school_suspended; this catches a route that forgot, and the race between that check and the write.
--    enable_school_isolation adds the same policies to every school table created later.
-- 5. v1.1 modules: a CHECK keeps schools.settings.modules from switching admissions, operations or Ask AI on outside
--    the demo school.
-- 6. school_activity(since): per-school active people and last activity from sessions, for the schools list
--    (platform_app has no access to sessions; this returns counts and times only).
-- 7. Sign-in is allowed at a suspended school (read-only), so the parent's school picker lists suspended schools too.
SET LOCAL ROLE migrator;

-- ── 1. The platform's columns on schools ────────────────────────────────────────────────────────────────────────────

ALTER TABLE schools
  ADD COLUMN is_demo boolean NOT NULL DEFAULT false,
  ADD COLUMN plan text CHECK (plan IN ('monthly', 'annual')),
  ADD COLUMN monthly_price_paise integer CHECK (monthly_price_paise >= 0),
  ADD COLUMN go_live_on date,
  ADD COLUMN lifecycle_changed_at timestamptz;

-- The demo school is the permanent tenant Aarambh (PLAT-8): at most one.
CREATE UNIQUE INDEX schools_one_demo_idx ON schools ((true)) WHERE is_demo;
UPDATE schools SET is_demo = true WHERE subdomain = 'aarambh';
-- The demo school is seeded live: its go-live date is the start of its academic year (the seed sets the same).
UPDATE schools SET go_live_on = DATE '2026-04-01'
 WHERE is_demo AND lifecycle_state = 'live' AND go_live_on IS NULL;

-- v1.1 modules (admissions, operations, Ask AI; shared/modules.ts V1_1_MODULES) can't be on outside the demo school.
ALTER TABLE schools ADD CONSTRAINT schools_v1_1_modules_demo_only CHECK (
  is_demo OR (
    settings #> '{modules,adm}' IS DISTINCT FROM 'true'::jsonb
    AND settings #> '{modules,ops}' IS DISTINCT FROM 'true'::jsonb
    AND settings #> '{modules,ai}' IS DISTINCT FROM 'true'::jsonb
  )
);

-- Only through transition_school from now on. The plan and price are the platform's to change (the contract).
REVOKE UPDATE (lifecycle_state) ON schools FROM platform_app;
GRANT UPDATE (plan, monthly_price_paise) ON schools TO platform_app;
-- Creating a school keeps platform_app's table-wide INSERT for now: the seed creates Aarambh live, and Drizzle lists
-- every column (DEFAULT included), so a column list would have to include them all anyway. Onboarding (Prompt 8)
-- should create schools in Draft only (an open item there).

-- ── 2. platform_audit: the school, before, after and the reason ─────────────────────────────────────────────────────

ALTER TABLE platform_audit
  ADD COLUMN school_id uuid REFERENCES schools (id),
  ADD COLUMN before jsonb CHECK (before IS NULL OR pg_column_size(before) < 8192),
  ADD COLUMN after jsonb CHECK (after IS NULL OR pg_column_size(after) < 8192),
  ADD COLUMN reason text CHECK (btrim(reason) <> '' AND length(reason) <= 500);
-- A school's timeline, and the audit page's pages (newest first, by (occurred_at, id)).
CREATE INDEX platform_audit_school_time_idx ON platform_audit (school_id, occurred_at DESC, id DESC)
  WHERE school_id IS NOT NULL;
CREATE INDEX platform_audit_time_id_idx ON platform_audit (occurred_at DESC, id DESC);
-- app_user adds school-realm entries before a school is known; it never says which school (only the platform does).
CREATE POLICY platform_audit_app_no_school ON platform_audit AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (school_id IS NULL);

-- ── 3. The state machine and transition_school ──────────────────────────────────────────────────────────────────────

-- The allowed pairs: shared/lifecycle.ts TRANSITIONS (lifecycle.test.ts compares all 49 pairs).
CREATE FUNCTION lifecycle_transition_allowed(p_from text, p_to text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (p_from, p_to) IN (VALUES
    ('draft', 'setup'), ('setup', 'uat'), ('uat', 'setup'), ('uat', 'handover'), ('handover', 'uat'),
    ('handover', 'live'), ('live', 'suspended'), ('suspended', 'live'),
    ('draft', 'offboarded'), ('setup', 'offboarded'), ('uat', 'offboarded'), ('handover', 'offboarded'),
    ('live', 'offboarded'), ('suspended', 'offboarded')
  )
$$;
REVOKE ALL ON FUNCTION lifecycle_transition_allowed(text, text) FROM PUBLIC;

-- transition_school(school, expected current state, new state, platform user, reason, request id, now).
-- `now` is the API's injected clock (CLAUDE.md "Time"): it stamps lifecycle_changed_at and, in IST, go_live_on. The
-- platform_audit row keeps the database's own time (its trigger), like every audit entry.
-- SECURITY DEFINER (runs as migrator, whose all-rows policies cover schools and platform_audit), fixed search_path,
-- EXECUTE for platform_app only. Error codes the API maps (src/platform/schools.ts):
--   LC001  the school is no longer in p_from (someone moved it meanwhile)     → 409 conflict
--   LC002  the state machine doesn't allow p_from → p_to                       → 409 transition_not_allowed
--   LC003  suspending or offboarding without a reason                           → 400 validation_failed
--   LC004  offboarding the demo school (a permanent tenant; suspending it is reversible) → 409 transition_blocked
--   42501  no enabled platform owner (support may not move schools);  23503  no such school
CREATE FUNCTION transition_school(
  p_school_id uuid, p_from text, p_to text, p_platform_user_id uuid, p_reason text, p_request_id text,
  p_now timestamptz
)
RETURNS TABLE (lifecycle_state text, lifecycle_changed_at timestamptz, go_live_on date)
LANGUAGE plpgsql SECURITY DEFINER
AS $$
#variable_conflict use_column
DECLARE
  v_current text;
  v_demo boolean;
  v_reason text := nullif(btrim(p_reason), '');
BEGIN
  -- Only an enabled owner moves schools; the support role helps schools without changing them (PRD).
  IF p_platform_user_id IS NULL OR p_now IS NULL OR NOT EXISTS (
    SELECT 1 FROM platform_users u WHERE u.id = p_platform_user_id AND u.disabled_at IS NULL AND u.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'transition_school: an enabled platform owner is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The row lock serialises transitions of one school: a second caller waits here and then sees the new state.
  SELECT s.lifecycle_state, s.is_demo INTO v_current, v_demo FROM schools s WHERE s.id = p_school_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'transition_school: no such school' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_current IS DISTINCT FROM p_from THEN
    RAISE EXCEPTION 'transition_school: the school is %, not %', v_current, p_from USING ERRCODE = 'LC001';
  END IF;
  IF NOT lifecycle_transition_allowed(v_current, p_to) THEN
    RAISE EXCEPTION 'transition_school: % → % is not allowed', v_current, p_to USING ERRCODE = 'LC002';
  END IF;
  IF v_demo AND p_to = 'offboarded' THEN
    RAISE EXCEPTION 'transition_school: the demo school is permanent' USING ERRCODE = 'LC004';
  END IF;
  IF p_to IN ('suspended', 'offboarded') AND v_reason IS NULL THEN
    RAISE EXCEPTION 'transition_school: % needs a reason', p_to USING ERRCODE = 'LC003';
  END IF;

  UPDATE schools s
     SET lifecycle_state = p_to,
         lifecycle_changed_at = p_now,
         -- Going live from Handover, in IST. A resume (Suspended → Live) never sets or moves it, so a school seeded
         -- live (the demo school) doesn't get one invented.
         go_live_on = CASE WHEN v_current = 'handover' AND p_to = 'live' AND s.go_live_on IS NULL
                           THEN (p_now AT TIME ZONE 'Asia/Kolkata')::date ELSE s.go_live_on END
   WHERE s.id = p_school_id;

  INSERT INTO platform_audit (
    id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, before, after, reason, request_id
  ) VALUES (
    gen_random_uuid(), 'platform', 'platform', p_platform_user_id, 'school.lifecycle_changed', 'school', p_school_id,
    p_school_id, jsonb_build_object('state', v_current), jsonb_build_object('state', p_to), v_reason,
    left(p_request_id, 128)
  );

  RETURN QUERY SELECT s.lifecycle_state, s.lifecycle_changed_at, s.go_live_on FROM schools s WHERE s.id = p_school_id;
END
$$;

-- ── 4. Read-only schools ────────────────────────────────────────────────────────────────────────────────────────────

-- Whether the transaction's school takes writes: false when suspended or offboarded, and when there is no school.
-- SECURITY INVOKER: app_user reads its own school's row through RLS.
CREATE FUNCTION app_school_writable() RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT coalesce(
    (SELECT s.lifecycle_state NOT IN ('suspended', 'offboarded') FROM schools s WHERE s.id = app_school_id()),
    false
  )
$$;

-- The policies for one table: WITH CHECK on INSERT and UPDATE (so a write is refused with an error, not silently
-- matched to nothing), USING on DELETE (the only clause DELETE has: nothing is deleted).
CREATE FUNCTION add_school_writable_policies(tbl regclass, commands text[]) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  tbl_name text := (SELECT relname FROM pg_class WHERE oid = tbl);
  cmd text;
BEGIN
  FOREACH cmd IN ARRAY commands LOOP
    CONTINUE WHEN cmd NOT IN ('insert', 'update', 'delete');
    EXECUTE format(
      'CREATE POLICY %I ON %s AS RESTRICTIVE FOR %s TO app_user %s',
      tbl_name || '_school_writable_' || cmd,
      tbl,
      upper(cmd),
      CASE cmd WHEN 'delete' THEN 'USING ((SELECT app_school_writable()))'
               ELSE 'WITH CHECK ((SELECT app_school_writable()))' END
    );
  END LOOP;
END
$$;

DO $$
DECLARE
  t record;
BEGIN
  EXECUTE format('ALTER FUNCTION app_school_writable() SET search_path = pg_catalog, %I, pg_temp', current_schema());
  -- Every school table there is now (RLS on, a school_id column), with the writes app_user may do. audit_log stays
  -- writable: the record of what happened at a suspended school (sign-ins) must still go in.
  FOR t IN
    SELECT c.oid::regclass AS tbl,
           array_remove(ARRAY[
             -- Column-level grants count (0005 grants UPDATE (allowed) only on the permission tables).
             CASE WHEN has_any_column_privilege('app_user', c.oid, 'INSERT') THEN 'insert' END,
             CASE WHEN has_any_column_privilege('app_user', c.oid, 'UPDATE') THEN 'update' END,
             CASE WHEN has_table_privilege('app_user', c.oid, 'DELETE') THEN 'delete' END
           ], NULL) AS commands
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relrowsecurity
       AND c.relname NOT IN ('audit_log', 'platform_audit', 'schools')
       AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'school_id' AND NOT a.attisdropped)
  LOOP
    PERFORM add_school_writable_policies(t.tbl, t.commands);
  END LOOP;
END
$$;
-- The school's own profile and settings (UPDATE is the only write app_user has on schools).
CREATE POLICY schools_school_writable_update ON schools AS RESTRICTIVE FOR UPDATE TO app_user
  WITH CHECK ((SELECT app_school_writable()));

-- New school tables get the same policies from enable_school_isolation (0002's body, plus the last statement).
CREATE OR REPLACE FUNCTION enable_school_isolation(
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
  -- Read-only while the school is suspended or offboarded (0006).
  PERFORM add_school_writable_policies(tbl, commands);
END
$$;

REVOKE ALL ON FUNCTION add_school_writable_policies(regclass, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_school_writable() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_school_writable() TO app_user;

-- ── 5. Activity per school, for the schools list ────────────────────────────────────────────────────────────────────

-- People with a session at the school seen since p_since, and the latest time any session there was seen; every school,
-- or one (p_school_id, for the detail page: the function isn't inlined, so the filter goes in here). Counts and times
-- only: no token hashes, no user ids. SECURITY DEFINER because platform_app can't read sessions.
CREATE FUNCTION school_activity(p_since timestamptz, p_school_id uuid DEFAULT NULL)
RETURNS TABLE (school_id uuid, active_users bigint, last_activity timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT s.school_id,
         count(DISTINCT s.user_id) FILTER (WHERE s.last_seen_at >= p_since),
         max(s.last_seen_at)
    FROM sessions s
   WHERE p_school_id IS NULL OR s.school_id = p_school_id
   GROUP BY s.school_id
$$;
-- Serves the aggregate (sessions_school_idx alone would need a heap visit per row).
CREATE INDEX sessions_school_seen_idx ON sessions (school_id, last_seen_at, user_id);

-- ── 7. Sign-in at a suspended school (read-only): the parent's picker lists it too ──────────────────────────────────
CREATE OR REPLACE FUNCTION schools_for_phone(p_phone text)
RETURNS TABLE (id uuid, name text, subdomain text)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT DISTINCT s.id, s.name, s.subdomain
  FROM guardians g JOIN schools s ON s.id = g.school_id
  WHERE g.phone = p_phone AND s.lifecycle_state IN ('setup', 'uat', 'handover', 'live', 'suspended')
$$;

DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION transition_school(uuid, text, text, uuid, text, text, timestamptz) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
  EXECUTE format('ALTER FUNCTION school_activity(timestamptz, uuid) SET search_path = pg_catalog, %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION schools_for_phone(text) SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION transition_school(uuid, text, text, uuid, text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION school_activity(timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transition_school(uuid, text, text, uuid, text, text, timestamptz) TO platform_app;
GRANT EXECUTE ON FUNCTION school_activity(timestamptz, uuid) TO platform_app;
