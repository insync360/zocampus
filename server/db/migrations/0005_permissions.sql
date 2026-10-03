-- 0005: permissions and the audit log (Prompt 6; PRD AUTH-7, AUTH-8).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- - role_permissions: the school's permission table, one row per role × module × level (view, edit, approve) with
--   `allowed`. Complete for every school (seeded from shared/permissions.ts DEFAULT_PERMISSIONS), so a change is an
--   UPDATE and nothing is ever deleted.
-- - field_permissions: field rules (salaries, fee dues, guardian phones, health notes) per role.
-- Both are school tables with forced RLS (enable_school_isolation), so the leak suite covers them.
--
-- Who may change them: the API checks can(principal, 'settings.permissions.edit') (admin and principal). For
-- app_user the database checks it again with a RESTRICTIVE policy on INSERT and UPDATE: the transaction's actor
-- (app.actor_id and app.actor_role, set by withSchool next to app.school_id) must be an enabled person who holds admin
-- or principal in this school (user_roles). This defends against code bugs (a route that forgets its check, a write
-- run with the wrong actor), not against a compromised app_user, which can set any actor it likes; and it ties the
-- actor to school membership, not to a live session. A grant alone can't express "only admins": the API is one
-- database role for every person. app_user gets no DELETE at all, and may UPDATE only `allowed`.
-- A school's defaults are written only through write_default_permissions(school, reset, platform user), a narrow
-- SECURITY DEFINER function platform_app may call (the seed and onboarding create schools through platform_app). It
-- writes the default table and nothing else; platform_app has no write grant on either table.
--
-- audit_log gets entity_key: which cell of a table an entry is about ("teacher.fin", "fee_dues.teacher"), for
-- entries whose entity has no uuid of its own. Nullable and without a default, so adding it rewrites nothing.
SET LOCAL ROLE migrator;

-- ── 1. The transaction's actor ──────────────────────────────────────────────────────────────────────────────────────
-- Like app_school_id(): read from transaction-local settings that only withSchool sets, NULL when missing or malformed,
-- never an error.
CREATE FUNCTION app_actor_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN s ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN s::uuid
  END
  FROM (SELECT current_setting('app.actor_id', true) AS s) AS setting
$$;

CREATE FUNCTION app_actor_role() RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT nullif(current_setting('app.actor_role', true), '')
$$;

-- Whether this transaction may change the school's permissions: an enabled person acting as admin or principal and
-- really holding that role here. There is no "system" actor for app_user: defaults are platform_app's job.
-- SECURITY INVOKER: it reads user_roles as app_user, through RLS, so only the current school's roles count.
CREATE FUNCTION app_may_manage_permissions() RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT coalesce(app_actor_role() IN ('admin', 'principal'), false) AND EXISTS (
    SELECT 1 FROM user_roles ur JOIN users u ON u.id = ur.user_id
    WHERE ur.school_id = app_school_id() AND ur.user_id = app_actor_id() AND ur.role = app_actor_role()
      AND u.disabled_at IS NULL
  )
$$;

DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION app_may_manage_permissions() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION app_actor_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_actor_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_may_manage_permissions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_actor_id(), app_actor_role(), app_may_manage_permissions() TO app_user;

-- Serves the EXISTS above (user_roles' unique key leads with school_id, user_id, role already: no new index).

-- ── 2. The tables ───────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE role_permissions (
  school_id uuid NOT NULL REFERENCES schools (id),
  role text NOT NULL CHECK (role IN ('principal', 'admin', 'accountant', 'teacher', 'counsellor', 'parent')),
  module text NOT NULL CHECK (module IN ('adm', 'stu', 'att', 'aca', 'fin', 'hr', 'com', 'ops', 'rep', 'ai')),
  level text NOT NULL CHECK (level IN ('view', 'edit', 'approve')),
  allowed boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Leads with school_id: the school_id index every school table needs, and the per-role read (the principal loader).
  PRIMARY KEY (school_id, role, module, level)
);

CREATE TABLE field_permissions (
  school_id uuid NOT NULL REFERENCES schools (id),
  field text NOT NULL CHECK (field IN ('salaries', 'fee_dues', 'guardian_phones', 'health_notes')),
  role text NOT NULL CHECK (role IN ('principal', 'admin', 'accountant', 'teacher', 'counsellor', 'parent')),
  allowed boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, field, role)
);
-- The per-role read (all fields of one role).
CREATE INDEX field_permissions_role_idx ON field_permissions (school_id, role);

-- GET /api/v1/audit pages newest first with a row comparison on (occurred_at, id).
CREATE INDEX audit_log_school_time_id_idx ON audit_log (school_id, occurred_at DESC, id DESC);

CREATE TRIGGER role_permissions_updated_at BEFORE UPDATE ON role_permissions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER field_permissions_updated_at BEFORE UPDATE ON field_permissions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation('role_permissions', ARRAY['select', 'insert', 'update']);
SELECT enable_school_isolation('field_permissions', ARRAY['select', 'insert', 'update']);

-- WITH CHECK only (no USING), so an UPDATE by someone else isn't silently matched to no rows: it is refused.
CREATE POLICY role_permissions_manage_insert ON role_permissions AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK ((SELECT app_may_manage_permissions()));
CREATE POLICY role_permissions_manage_update ON role_permissions AS RESTRICTIVE FOR UPDATE TO app_user
  WITH CHECK ((SELECT app_may_manage_permissions()));
CREATE POLICY field_permissions_manage_insert ON field_permissions AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK ((SELECT app_may_manage_permissions()));
CREATE POLICY field_permissions_manage_update ON field_permissions AS RESTRICTIVE FOR UPDATE TO app_user
  WITH CHECK ((SELECT app_may_manage_permissions()));

GRANT SELECT, INSERT ON role_permissions, field_permissions TO app_user;
GRANT UPDATE (allowed) ON role_permissions, field_permissions TO app_user;
GRANT SELECT ON role_permissions, field_permissions TO platform_app;

-- ── 3. audit_log.entity_key ─────────────────────────────────────────────────────────────────────────────────────────

ALTER TABLE audit_log ADD COLUMN entity_key text CHECK (btrim(entity_key) <> '' AND length(entity_key) <= 200);

-- ── 4. A school's default table ──────────────────────────────────────────────────────────────────────────────────
-- The same cells as shared/permissions.ts DEFAULT_PERMISSIONS and DEFAULT_FIELD_PERMISSIONS (a test compares them).
-- Without rows a school's every role reaches nothing (the table fails closed), so every school gets them: existing
-- schools below, new ones from the seed and onboarding (src/permissions/defaults.ts).
--
-- write_default_permissions(school, reset, platform user): SECURITY DEFINER (it runs as migrator, the owner, whom
-- the policies allow), with a fixed search_path, callable by platform_app only, and on the leak suite's allowlist.
-- It writes exactly the default cells of one existing school: missing cells are added; with reset, every cell is put
-- back to its default and an audit_log entry says so (actor 'platform' with the platform user's id, or 'system' for
-- the seed, which has none: audit_log requires an id for a platform actor).
CREATE FUNCTION write_default_permissions(p_school_id uuid, p_reset boolean, p_platform_user_id uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
AS $$
BEGIN
  IF p_school_id IS NULL OR NOT EXISTS (SELECT 1 FROM schools WHERE id = p_school_id) THEN
    RAISE EXCEPTION 'write_default_permissions: no such school' USING ERRCODE = 'foreign_key_violation';
  END IF;

  INSERT INTO role_permissions AS rp (school_id, role, module, level, allowed)
  SELECT p_school_id, r.role, m.module, l.level, (r.role, m.module, l.level) IN (VALUES
      ('principal', 'adm', 'view'), ('principal', 'adm', 'approve'), ('principal', 'stu', 'view'), ('principal', 'att', 'view'), ('principal', 'att', 'approve'), ('principal', 'aca', 'view'), ('principal', 'aca', 'approve'), ('principal', 'fin', 'view'), ('principal', 'fin', 'approve'), ('principal', 'hr', 'view'), ('principal', 'hr', 'approve'), ('principal', 'com', 'view'), ('principal', 'com', 'edit'), ('principal', 'com', 'approve'), ('principal', 'ops', 'view'), ('principal', 'rep', 'view'), ('principal', 'ai', 'view'),
      ('admin', 'adm', 'view'), ('admin', 'adm', 'edit'), ('admin', 'adm', 'approve'), ('admin', 'stu', 'view'), ('admin', 'stu', 'edit'), ('admin', 'att', 'view'), ('admin', 'att', 'edit'), ('admin', 'att', 'approve'), ('admin', 'aca', 'view'), ('admin', 'aca', 'edit'), ('admin', 'fin', 'view'), ('admin', 'hr', 'view'), ('admin', 'hr', 'edit'), ('admin', 'com', 'view'), ('admin', 'com', 'edit'), ('admin', 'ops', 'view'), ('admin', 'ops', 'edit'), ('admin', 'rep', 'view'),
      ('accountant', 'stu', 'view'), ('accountant', 'fin', 'view'), ('accountant', 'fin', 'edit'), ('accountant', 'fin', 'approve'), ('accountant', 'hr', 'view'), ('accountant', 'hr', 'edit'), ('accountant', 'rep', 'view'),
      ('teacher', 'stu', 'view'), ('teacher', 'att', 'view'), ('teacher', 'att', 'edit'), ('teacher', 'aca', 'view'), ('teacher', 'aca', 'edit'), ('teacher', 'com', 'view'), ('teacher', 'com', 'edit'),
      ('counsellor', 'adm', 'view'), ('counsellor', 'adm', 'edit'), ('counsellor', 'stu', 'view'), ('counsellor', 'com', 'view'), ('counsellor', 'com', 'edit'),
      ('parent', 'stu', 'view'), ('parent', 'att', 'view'), ('parent', 'aca', 'view'), ('parent', 'fin', 'view'), ('parent', 'com', 'view'), ('parent', 'com', 'edit')
    )
  FROM unnest(ARRAY['principal', 'admin', 'accountant', 'teacher', 'counsellor', 'parent']) AS r(role)
  CROSS JOIN unnest(ARRAY['adm', 'stu', 'att', 'aca', 'fin', 'hr', 'com', 'ops', 'rep', 'ai']) AS m(module)
  CROSS JOIN unnest(ARRAY['view', 'edit', 'approve']) AS l(level)
  ON CONFLICT (school_id, role, module, level) DO UPDATE SET allowed = excluded.allowed
    WHERE p_reset AND rp.allowed IS DISTINCT FROM excluded.allowed;

  INSERT INTO field_permissions AS fp (school_id, field, role, allowed)
  SELECT p_school_id, f.field, r.role, (f.field, r.role) IN (VALUES
      ('salaries', 'principal'), ('salaries', 'admin'), ('salaries', 'accountant'),
      ('fee_dues', 'principal'), ('fee_dues', 'admin'), ('fee_dues', 'accountant'), ('fee_dues', 'parent'),
      ('guardian_phones', 'principal'), ('guardian_phones', 'admin'), ('guardian_phones', 'accountant'), ('guardian_phones', 'teacher'), ('guardian_phones', 'counsellor'), ('guardian_phones', 'parent'),
      ('health_notes', 'principal'), ('health_notes', 'admin'), ('health_notes', 'teacher'), ('health_notes', 'counsellor'), ('health_notes', 'parent')
    )
  FROM unnest(ARRAY['salaries', 'fee_dues', 'guardian_phones', 'health_notes']) AS f(field)
  CROSS JOIN unnest(ARRAY['principal', 'admin', 'accountant', 'teacher', 'counsellor', 'parent']) AS r(role)
  ON CONFLICT (school_id, field, role) DO UPDATE SET allowed = excluded.allowed
    WHERE p_reset AND fp.allowed IS DISTINCT FROM excluded.allowed;

  IF p_reset THEN
    INSERT INTO audit_log (id, school_id, actor_type, actor_id, action, entity_type, entity_id)
    VALUES (
      gen_random_uuid(), p_school_id, CASE WHEN p_platform_user_id IS NULL THEN 'system' ELSE 'platform' END,
      p_platform_user_id, 'permissions.reset_to_defaults', 'school', p_school_id
    );
  END IF;
END
$$;

DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION write_default_permissions(uuid, boolean, uuid) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
END
$$;
REVOKE ALL ON FUNCTION write_default_permissions(uuid, boolean, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION write_default_permissions(uuid, boolean, uuid) TO platform_app;

-- Every school that already exists.
SELECT write_default_permissions(id, false) FROM schools;
