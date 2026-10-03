-- 0008: onboarding a school and its settings (Prompt 8; PRD PLAT-4, PLAT-5, CORE-7).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- 1. schools gets the platform's per-school settings as its own columns (the rule since 0002: platform-controlled
--    values never go in schools.settings, which the school edits): the annual prepay discount, grading scheme, brand
--    accent (and a logo key for later), number formats, languages, paid messaging channels, the monthly messaging cap
--    (paise), the markup and the UAT whitelist. app_user reads them (its own row); only platform_app may change them.
-- 2. New school tables, each with forced RLS, the read-only-when-suspended policies (enable_school_isolation) and a
--    school_id-leading index: holidays, message_templates, number_series (the counters; Prompt 17 takes them under a
--    row lock) and school_setup_steps (the school's own setup wizard, written by its admin or principal only).
-- 3. Creating a school: create_school(...), SECURITY DEFINER, platform_app only (an enabled owner), on the leak
--    suite's allowlist. platform_app can't write school tables (by design: the leak suite's mutation check fails on
--    any platform_app write policy) and app_user can't create a school, and one transaction can't span both roles'
--    pools, so seeding a new school in one transaction needs one narrow function. It inserts the schools row ALWAYS
--    in Draft and never as the demo school, then the 2026-27 year, classes, sections, subjects, holidays, message
--    templates and number series from a payload the API builds (shared/onboarding.ts buildOnboardingSeed), writes the
--    default permission table (write_default_permissions) and one platform_audit row per step. Calling it again with
--    the same school id and subdomain is a no-op that returns false (an idempotent retry).
-- 4. Inviting the first admin: invite_school_admin(...), SECURITY DEFINER, platform_app only (an enabled owner). It
--    creates (or updates, while nobody has accepted) the admin's staff record and a staff_invites row for the admin
--    role, made by the platform user (staff_invites.created_by_platform; created_by stays for school users), revoking
--    the school's earlier pending platform invites. The token and address hashes are made by the API (src/auth/**),
--    exactly as for a school's own invites, so accepting works the same way.
-- 5. platform_user_enabled(id): SECURITY DEFINER, app_user only: whether a platform user is still an enabled owner, so a
--    platform-made invite stops working once its sender is disabled (as a school inviter's does). A boolean only.
-- 6. platform_app keeps 0002's INSERT on schools for the seed (db:seed creates the demo school live); the API creates
--    schools only through create_school (a source scan in onboarding.test.ts checks nothing else inserts schools).
SET LOCAL ROLE migrator;

-- ── 1. The platform's settings per school ───────────────────────────────────────────────────────────────────────────

ALTER TABLE schools
  ADD COLUMN annual_discount_pct smallint NOT NULL DEFAULT 0 CHECK (annual_discount_pct BETWEEN 0 AND 50),
  ADD COLUMN grading_scheme text NOT NULL DEFAULT 'cbse' CHECK (grading_scheme IN ('cbse', 'icse', 'state')),
  ADD COLUMN brand_accent text NOT NULL DEFAULT 'admin'
    CHECK (brand_accent IN ('admin', 'principal', 'teacher', 'parent', 'accountant')),
  -- The logo's key in the file store, once Prompt 9's FileStore exists (NULL until then; nothing writes it yet).
  ADD COLUMN logo_key text CHECK (btrim(logo_key) <> '' AND length(logo_key) <= 512),
  -- shared/onboarding.ts numberFormatProblem: one {SEQn}, known parts, at most 30 characters.
  ADD COLUMN number_formats jsonb NOT NULL
    DEFAULT '{"receipt": "AY{YY}-{SEQ4}", "tc": "TC/{FY}/{SEQ3}", "invoice": "INV/{FY}/{SEQ4}"}'
    CHECK (
      jsonb_typeof(number_formats) = 'object'
      AND number_formats ?& ARRAY['receipt', 'tc', 'invoice']
      AND number_formats - 'receipt' - 'tc' - 'invoice' = '{}'::jsonb
      AND number_formats ->> 'receipt' ~ '^[A-Z0-9/{}-]{1,30}$'
      AND number_formats ->> 'tc' ~ '^[A-Z0-9/{}-]{1,30}$'
      AND number_formats ->> 'invoice' ~ '^[A-Z0-9/{}-]{1,30}$'
    ),
  ADD COLUMN languages text[] NOT NULL DEFAULT '{en}'
    CHECK (languages <@ ARRAY['en', 'hi', 'kn']::text[] AND 'en' = ANY (languages)),
  ADD COLUMN messaging_channels text[] NOT NULL DEFAULT '{}'
    CHECK (messaging_channels <@ ARRAY['sms', 'whatsapp']::text[]),
  ADD COLUMN messaging_cap_paise bigint NOT NULL DEFAULT 0 CHECK (messaging_cap_paise BETWEEN 0 AND 10000000000),
  ADD COLUMN messaging_markup_pct smallint NOT NULL DEFAULT 20 CHECK (messaging_markup_pct BETWEEN 0 AND 100),
  ADD COLUMN uat_whitelist jsonb NOT NULL DEFAULT '{"phones": [], "emails": []}'
    CHECK (
      jsonb_typeof(uat_whitelist -> 'phones') = 'array'
      AND jsonb_typeof(uat_whitelist -> 'emails') = 'array'
      AND jsonb_array_length(uat_whitelist -> 'phones') <= 50
      AND jsonb_array_length(uat_whitelist -> 'emails') <= 50
      AND pg_column_size(uat_whitelist) < 16384
    );

GRANT UPDATE (
  annual_discount_pct, grading_scheme, brand_accent, number_formats, languages, messaging_channels,
  messaging_cap_paise, messaging_markup_pct, uat_whitelist
) ON schools TO platform_app;

-- ── 2. School tables ────────────────────────────────────────────────────────────────────────────────────────────────

-- The school's holidays in an academic year (HR → Holidays edits them in Prompt 28; read-only for now).
CREATE TABLE holidays (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 100),
  kind text NOT NULL CHECK (kind IN ('national', 'state', 'festival', 'school')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- Also serves the foreign key below and the year's list by date.
  UNIQUE (school_id, academic_year_id, starts_on, name),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  CHECK (ends_on >= starts_on)
);

-- Message templates in English, Hindi and Kannada (Communication → Templates; editing arrives with Prompt 22).
CREATE TABLE message_templates (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  key text NOT NULL CHECK (key ~ '^[a-z0-9-]{1,40}$'),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 80),
  use_note text CHECK (length(use_note) <= 200),
  title text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 120),
  variables text[] NOT NULL DEFAULT '{}' CHECK (cardinality(variables) <= 20),
  bodies jsonb NOT NULL CHECK (
    jsonb_typeof(bodies) = 'object' AND jsonb_typeof(bodies -> 'en') = 'string' AND pg_column_size(bodies) < 16384
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, key)
);

-- Gapless number series per school, kind and financial year: the next number to give. Prompt 17 takes the row FOR
-- UPDATE in the receipt's own transaction; the format is schools.number_formats.
CREATE TABLE number_series (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  kind text NOT NULL CHECK (kind IN ('receipt', 'tc', 'invoice')),
  financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  next_value bigint NOT NULL DEFAULT 1 CHECK (next_value >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, kind, financial_year)
);

-- The school's own setup wizard (/admin/setup): one row per completed step, with what the step saved.
CREATE TABLE school_setup_steps (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  step text NOT NULL CHECK (step IN ('profile', 'year', 'classes', 'staff', 'students', 'fees', 'messages')),
  completed_at timestamptz NOT NULL,
  completed_by uuid REFERENCES users (id),
  data jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(data) = 'object' AND pg_column_size(data) < 16384),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, step)
);
CREATE INDEX school_setup_steps_completed_by_idx ON school_setup_steps (completed_by) WHERE completed_by IS NOT NULL;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['holidays', 'message_templates', 'number_series', 'school_setup_steps'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_updated_at', t
    );
  END LOOP;
END
$$;

SELECT enable_school_isolation('holidays', ARRAY['select']);
SELECT enable_school_isolation('message_templates', ARRAY['select']);
SELECT enable_school_isolation('number_series', ARRAY['select']);
SELECT enable_school_isolation('school_setup_steps', ARRAY['select', 'insert', 'update']);
-- Only the school's admin or principal saves setup steps (the API checks settings.school.edit first; this catches a
-- route that forgot, like the permission tables). WITH CHECK only, so a refused write is an error, not a no-op.
CREATE POLICY school_setup_steps_manage_insert ON school_setup_steps AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK ((SELECT app_may_manage_permissions()));
CREATE POLICY school_setup_steps_manage_update ON school_setup_steps AS RESTRICTIVE FOR UPDATE TO app_user
  WITH CHECK ((SELECT app_may_manage_permissions()));

GRANT SELECT ON holidays, message_templates, number_series, school_setup_steps TO app_user;
GRANT INSERT ON school_setup_steps TO app_user;
GRANT UPDATE (completed_at, completed_by, data) ON school_setup_steps TO app_user;
GRANT SELECT ON holidays, message_templates, number_series, school_setup_steps TO platform_app;

-- ── 3. Invites the platform makes ───────────────────────────────────────────────────────────────────────────────────

ALTER TABLE staff_invites
  ALTER COLUMN created_by DROP NOT NULL,
  ADD COLUMN created_by_platform uuid REFERENCES platform_users (id),
  -- Exactly one inviter: a school user, or a platform user.
  ADD CONSTRAINT staff_invites_one_inviter CHECK ((created_by IS NULL) <> (created_by_platform IS NULL)),
  -- The platform only ever invites a school's first admin.
  ADD CONSTRAINT staff_invites_platform_admin_only
    CHECK (created_by_platform IS NULL OR roles = ARRAY['admin']::text[]);
CREATE INDEX staff_invites_created_by_platform_idx ON staff_invites (created_by_platform)
  WHERE created_by_platform IS NOT NULL;
-- A school's own invite never claims to be the platform's (only invite_school_admin, as the owner, writes those).
CREATE POLICY staff_invites_app_not_platform ON staff_invites AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (created_by_platform IS NULL);

-- An invite never changes after it is made, except being accepted or revoked, once each: who sent it, to whom, its
-- roles, token, address and expiry are fixed (so a revoked or expired link can't be revived or re-pointed by a write
-- that bypassed the API's checks). A new link is a new invite.
CREATE FUNCTION staff_invites_inviter_fixed() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- (Moving a row to another school is refused by row-level security and the composite foreign keys.)
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.staff_id IS DISTINCT FROM OLD.staff_id OR NEW.roles IS DISTINCT FROM OLD.roles
     OR NEW.channel IS DISTINCT FROM OLD.channel OR NEW.sent_to_hash IS DISTINCT FROM OLD.sent_to_hash
     OR NEW.token_hash IS DISTINCT FROM OLD.token_hash OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_by_platform IS DISTINCT FROM OLD.created_by_platform
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR (OLD.accepted_at IS NOT NULL AND (NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
                                          OR NEW.accepted_user_id IS DISTINCT FROM OLD.accepted_user_id))
     OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'staff_invites: an invite only ever gets accepted or revoked'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER staff_invites_inviter_fixed BEFORE UPDATE ON staff_invites
  FOR EACH ROW EXECUTE FUNCTION staff_invites_inviter_fixed();

-- ── 4. create_school ────────────────────────────────────────────────────────────────────────────────────────────────
-- p_school: { name, subdomain, board, city, state, address, gstin, plan, monthly_price_paise, annual_discount_pct,
--             grading_scheme, settings }
-- p_seed:   { academic_year: { id, label, starts_on }, classes: [{ id, name, sort_order }],
--             sections: [{ id, class_id, name }], subjects: [{ id, name, code, short_name }],
--             holidays: [{ id, date, name, kind }], templates: [{ id, key, name, use, title, variables, bodies }],
--             number_series: [{ id, kind, financial_year, next_value }] }
-- Returns true when it created the school, false when this id already is that school (a retry).
-- Errors the API maps (src/platform/onboarding.ts): 42501 no enabled owner; 23505 the subdomain (or the id) is taken;
-- OB001 the id belongs to a different school.
CREATE FUNCTION create_school(
  p_school_id uuid, p_platform_user_id uuid, p_request_id text, p_school jsonb, p_seed jsonb
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_existing text;
  v_year uuid := (p_seed #>> '{academic_year,id}')::uuid;
  v_label text := p_seed #>> '{academic_year,label}';
  v_starts date := (p_seed #>> '{academic_year,starts_on}')::date;
  v_request text := left(p_request_id, 128);
  n_classes int;
  n_sections int;
  n_subjects int;
  n_holidays int;
  n_templates int;
  n_series int;
BEGIN
  IF p_school_id IS NULL OR p_platform_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM platform_users u WHERE u.id = p_platform_user_id AND u.disabled_at IS NULL AND u.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'create_school: an enabled platform owner is required' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT s.subdomain INTO v_existing FROM schools s WHERE s.id = p_school_id;
  IF FOUND THEN
    IF v_existing = p_school ->> 'subdomain' THEN
      RETURN false;
    END IF;
    RAISE EXCEPTION 'create_school: that id is another school' USING ERRCODE = 'OB001';
  END IF;

  -- Always Draft, never the demo school: the lifecycle moves only through transition_school.
  INSERT INTO schools (
    id, name, subdomain, lifecycle_state, is_demo, board, address, city, state, gstin, settings, plan,
    monthly_price_paise, annual_discount_pct, grading_scheme
  ) VALUES (
    p_school_id, p_school ->> 'name', p_school ->> 'subdomain', 'draft', false, p_school ->> 'board',
    p_school ->> 'address', p_school ->> 'city', p_school ->> 'state', nullif(p_school ->> 'gstin', ''),
    coalesce(p_school -> 'settings', '{}'::jsonb), p_school ->> 'plan', (p_school ->> 'monthly_price_paise')::integer,
    coalesce((p_school ->> 'annual_discount_pct')::smallint, 0), coalesce(p_school ->> 'grading_scheme', 'cbse')
  );
  INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, after, request_id)
  VALUES (
    gen_random_uuid(), 'platform', 'platform', p_platform_user_id, 'school.created', 'school', p_school_id, p_school_id,
    jsonb_build_object(
      'name', p_school ->> 'name', 'subdomain', p_school ->> 'subdomain', 'state', 'draft',
      'board', p_school ->> 'board', 'region', p_school ->> 'state', 'plan', p_school ->> 'plan',
      'monthlyPricePaise', (p_school ->> 'monthly_price_paise')::integer,
      'annualDiscountPct', coalesce((p_school ->> 'annual_discount_pct')::int, 0),
      'gradingScheme', coalesce(p_school ->> 'grading_scheme', 'cbse')
    ),
    v_request
  );

  INSERT INTO academic_years (id, school_id, label, starts_on, ends_on, is_current)
  VALUES (v_year, p_school_id, v_label, v_starts, (v_starts + interval '1 year' - interval '1 day')::date, true);

  INSERT INTO classes (id, school_id, name, sort_order)
  SELECT c.id, p_school_id, c.name, c.sort_order
    FROM jsonb_to_recordset(p_seed -> 'classes') AS c(id uuid, name text, sort_order smallint);
  GET DIAGNOSTICS n_classes = ROW_COUNT;

  INSERT INTO sections (id, school_id, academic_year_id, class_id, name)
  SELECT s.id, p_school_id, v_year, s.class_id, s.name
    FROM jsonb_to_recordset(p_seed -> 'sections') AS s(id uuid, class_id uuid, name text);
  GET DIAGNOSTICS n_sections = ROW_COUNT;

  INSERT INTO subjects (id, school_id, name, code, short_name)
  SELECT s.id, p_school_id, s.name, s.code, s.short_name
    FROM jsonb_to_recordset(p_seed -> 'subjects') AS s(id uuid, name text, code text, short_name text);
  GET DIAGNOSTICS n_subjects = ROW_COUNT;

  INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
  SELECT h.id, p_school_id, v_year, h.date, h.date, h.name, h.kind
    FROM jsonb_to_recordset(p_seed -> 'holidays') AS h(id uuid, date date, name text, kind text);
  GET DIAGNOSTICS n_holidays = ROW_COUNT;

  INSERT INTO message_templates (id, school_id, key, name, use_note, title, variables, bodies)
  SELECT t.id, p_school_id, t.key, t.name, t."use", t.title,
         ARRAY(SELECT jsonb_array_elements_text(t.variables)), t.bodies
    FROM jsonb_to_recordset(p_seed -> 'templates')
      AS t(id uuid, key text, name text, "use" text, title text, variables jsonb, bodies jsonb);
  GET DIAGNOSTICS n_templates = ROW_COUNT;

  INSERT INTO number_series (id, school_id, kind, financial_year, next_value)
  SELECT n.id, p_school_id, n.kind, n.financial_year, n.next_value
    FROM jsonb_to_recordset(p_seed -> 'number_series') AS n(id uuid, kind text, financial_year text, next_value bigint);
  GET DIAGNOSTICS n_series = ROW_COUNT;

  PERFORM write_default_permissions(p_school_id, false, p_platform_user_id);

  -- One entry per seeding step, with what it wrote (counts and choices; no personal data).
  INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, after, request_id)
  SELECT gen_random_uuid(), 'platform', 'platform', p_platform_user_id, step.action, 'school', p_school_id,
         p_school_id, step.after, v_request
    FROM (VALUES
      ('school.seeded.academic_year', jsonb_build_object('label', v_label, 'startsOn', v_starts)),
      ('school.seeded.classes', jsonb_build_object('classes', n_classes, 'sections', n_sections)),
      ('school.seeded.subjects', jsonb_build_object('subjects', n_subjects, 'board', p_school ->> 'board')),
      ('school.seeded.grading', jsonb_build_object('scheme', coalesce(p_school ->> 'grading_scheme', 'cbse'))),
      ('school.seeded.holidays', jsonb_build_object('holidays', n_holidays, 'region', p_school ->> 'state')),
      ('school.seeded.templates', jsonb_build_object('templates', n_templates, 'languages', jsonb_build_array('en', 'hi', 'kn'))),
      ('school.seeded.permissions', jsonb_build_object('defaults', true)),
      ('school.seeded.number_series', jsonb_build_object('series', n_series, 'financialYear', v_label))
    ) AS step(action, after);
  RETURN true;
END
$$;

-- ── 5. invite_school_admin ──────────────────────────────────────────────────────────────────────────────────────────
-- Creates (or, while nobody has accepted, updates) the admin's staff record p_staff_id and an admin invite made by the
-- platform user, revoking the school's earlier pending platform invites. Only a school's FIRST admin: refused once the
-- school has an enabled admin. Serialised per school by a row lock on schools (taken first, so two invites at once
-- can't both make a staff record). Errors: 42501 no enabled owner; 23503 no such school; OB002 the school is in Draft
-- (nobody can sign in yet), suspended or offboarded; OB003 that staff record already belongs to someone, or isn't one
-- the platform made; OB004 the school already has an admin.
CREATE FUNCTION invite_school_admin(
  p_school_id uuid, p_platform_user_id uuid, p_request_id text, p_staff_id uuid, p_name text, p_channel text,
  p_phone text, p_email text, p_invite_id uuid, p_sent_to_hash text, p_token_hash bytea, p_now timestamptz,
  p_expires_at timestamptz
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_state text;
  v_user uuid;
  v_found boolean;
  v_revoked int;
BEGIN
  IF p_platform_user_id IS NULL OR p_now IS NULL OR NOT EXISTS (
    SELECT 1 FROM platform_users u WHERE u.id = p_platform_user_id AND u.disabled_at IS NULL AND u.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'invite_school_admin: an enabled platform owner is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.lifecycle_state INTO v_state FROM schools s WHERE s.id = p_school_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invite_school_admin: no such school' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_state IN ('draft', 'offboarded', 'suspended') THEN
    RAISE EXCEPTION 'invite_school_admin: the school is %', v_state USING ERRCODE = 'OB002';
  END IF;
  IF EXISTS (
    SELECT 1 FROM user_roles ur JOIN users u ON u.id = ur.user_id
     WHERE ur.school_id = p_school_id AND ur.role = 'admin' AND u.disabled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'invite_school_admin: the school already has an admin' USING ERRCODE = 'OB004';
  END IF;

  SELECT st.user_id, true INTO v_user, v_found FROM staff st
   WHERE st.school_id = p_school_id AND st.id = p_staff_id FOR UPDATE;
  IF coalesce(v_found, false) THEN
    -- Only a record a platform invite made, and nobody has claimed (never another of the school's staff).
    IF v_user IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM staff_invites i
       WHERE i.school_id = p_school_id AND i.staff_id = p_staff_id AND i.created_by_platform IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'invite_school_admin: that staff record is not the platform''s to change' USING ERRCODE = 'OB003';
    END IF;
    UPDATE staff st SET name = p_name, phone = p_phone, email = p_email
     WHERE st.school_id = p_school_id AND st.id = p_staff_id;
  ELSE
    INSERT INTO staff (id, school_id, employee_id, name, staff_type, designation, phone, email, joining_date)
    VALUES (
      p_staff_id, p_school_id, 'ADM-' || upper(right(replace(p_staff_id::text, '-', ''), 6)), p_name, 'non_teaching',
      'Administrator', p_phone, p_email, (p_now AT TIME ZONE 'Asia/Kolkata')::date
    );
  END IF;

  UPDATE staff_invites i SET revoked_at = p_now
   WHERE i.school_id = p_school_id AND i.created_by_platform IS NOT NULL
     AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  GET DIAGNOSTICS v_revoked = ROW_COUNT;

  INSERT INTO staff_invites (
    id, school_id, staff_id, roles, channel, sent_to_hash, token_hash, created_by, created_by_platform, created_at,
    expires_at
  ) VALUES (
    p_invite_id, p_school_id, p_staff_id, ARRAY['admin'], p_channel, p_sent_to_hash, p_token_hash, NULL,
    p_platform_user_id, p_now, p_expires_at
  );

  INSERT INTO platform_audit (
    id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, after, request_id
  ) VALUES (
    gen_random_uuid(), 'platform', 'platform', p_platform_user_id, 'school.admin_invited', 'staff', p_staff_id,
    p_school_id,
    jsonb_build_object('inviteId', p_invite_id, 'channel', p_channel, 'roles', jsonb_build_array('admin'),
                       'replacedPending', v_revoked, 'expiresAt', p_expires_at),
    left(p_request_id, 128)
  );
END
$$;

-- ── 6. platform_user_enabled ────────────────────────────────────────────────────────────────────────────────────────
-- True while the platform user is an enabled owner (the role that may invite), so demoting or disabling the sender
-- stops their pending invites, like a school inviter who loses the role.
CREATE FUNCTION platform_user_enabled(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT EXISTS (SELECT 1 FROM platform_users u WHERE u.id = p_id AND u.disabled_at IS NULL AND u.role = 'owner')
$$;

DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION create_school(uuid, uuid, text, jsonb, jsonb) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
  EXECUTE format(
    'ALTER FUNCTION invite_school_admin(uuid, uuid, text, uuid, text, text, text, text, uuid, text, bytea, timestamptz, timestamptz) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
  EXECUTE format('ALTER FUNCTION platform_user_enabled(uuid) SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION create_school(uuid, uuid, text, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION invite_school_admin(uuid, uuid, text, uuid, text, text, text, text, uuid, text, bytea, timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform_user_enabled(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION staff_invites_inviter_fixed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_school(uuid, uuid, text, jsonb, jsonb) TO platform_app;
GRANT EXECUTE ON FUNCTION invite_school_admin(uuid, uuid, text, uuid, text, text, text, text, uuid, text, bytea, timestamptz, timestamptz) TO platform_app;
GRANT EXECUTE ON FUNCTION platform_user_enabled(uuid) TO app_user;
