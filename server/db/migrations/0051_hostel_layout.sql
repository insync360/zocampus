-- 0051: Hostel, step 1: the layout, the warden role and the Hostel permissions (Dec 2026;
-- docs/superpowers/specs/2026-12-16-hostel-design.md).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Expand only: the release before this one keeps working unchanged (it never writes the new role, scope or module,
-- and never reads the new tables; the new permission cells are rows it does not ask for).
--   1. The warden role: every role CHECK learns it (sessions, an app session's roles, user_roles, staff invites), and
--      user_roles.scope learns own_hostel (the buildings the person is listed against in hostel_wardens).
--   2. The Hostel module (hos) in the school's permission table: the module CHECK learns it, write_default_permissions
--      writes its cells (shared/permissions.ts DEFAULT_PERMISSIONS: admin view and edit; principal and accountant
--      view; the others nothing; front office and the warden have fixed levels, not table rows), and every existing
--      school gets them (missing cells only: a school's own choices stay).
--   3. hostel_buildings, hostel_floors, hostel_rooms, hostel_beds, hostel_wardens: school tables with forced RLS.
--      Nothing that has history is deleted: a room or bed is retired (retired_at) and stays for past allotments. The
--      layout's rows may be deleted only by a demo, training or draft school's reset (a guard, as 0046).
--   4. The training sandbox's reset deletes the new tables' rows.
SET LOCAL ROLE migrator;

-- See 0040: a lock wait gives up after 5 s (the deploy retries); each CHECK is added NOT VALID and then VALIDATEd.
SET lock_timeout = '5s';

-- ── 1. The warden role and the own_hostel scope ─────────────────────────────────────────────────────────────────────
ALTER TABLE sessions DROP CONSTRAINT sessions_active_role_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_active_role_check CHECK (
  active_role IN ('parent', 'teacher', 'principal', 'staff', 'admin', 'accountant', 'front_office', 'counsellor',
                  'sales_executive', 'warden')
) NOT VALID;
ALTER TABLE sessions VALIDATE CONSTRAINT sessions_active_role_check;

-- The warden takes the roll call on the phone: an app role (shared/app-auth.ts APP_ROLES).
ALTER TABLE sessions DROP CONSTRAINT sessions_client_shape;
ALTER TABLE sessions ADD CONSTRAINT sessions_client_shape CHECK (
  (client = 'web' AND access_expires_at IS NULL AND device_id IS NULL)
  OR (client = 'app' AND access_expires_at IS NOT NULL AND device_id IS NOT NULL AND state = 'active'
      AND active_role IN ('parent', 'teacher', 'principal', 'staff', 'sales_executive', 'warden'))
) NOT VALID;
ALTER TABLE sessions VALIDATE CONSTRAINT sessions_client_shape;

ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check CHECK (
  role IN ('parent', 'teacher', 'principal', 'staff', 'admin', 'accountant', 'front_office', 'counsellor',
           'sales_executive', 'warden')
) NOT VALID;
ALTER TABLE user_roles VALIDATE CONSTRAINT user_roles_role_check;

-- 0004's scope CHECK (shared/auth.ts ROLE_SCOPES).
ALTER TABLE user_roles DROP CONSTRAINT user_roles_scope_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_scope_check CHECK (
  scope IN ('school', 'own_sections', 'own_children', 'self', 'own_hostel')
) NOT VALID;
ALTER TABLE user_roles VALIDATE CONSTRAINT user_roles_scope_check;

-- An invite still names 1 to 8 roles (the invite routes' limit); the warden is one more that may be among them.
ALTER TABLE staff_invites DROP CONSTRAINT staff_invites_roles_check;
ALTER TABLE staff_invites ADD CONSTRAINT staff_invites_roles_check CHECK (
  cardinality(roles) BETWEEN 1 AND 8
  AND roles <@ ARRAY['teacher', 'principal', 'staff', 'admin', 'accountant', 'front_office', 'counsellor',
                     'sales_executive', 'warden']::text[]
) NOT VALID;
ALTER TABLE staff_invites VALIDATE CONSTRAINT staff_invites_roles_check;

-- ── 2. The Hostel module in the permission table ────────────────────────────────────────────────────────────────────
ALTER TABLE role_permissions DROP CONSTRAINT role_permissions_module_check;
ALTER TABLE role_permissions ADD CONSTRAINT role_permissions_module_check CHECK (
  module IN ('adm', 'stu', 'att', 'aca', 'fin', 'hr', 'com', 'ops', 'hos', 'rep', 'ai')
) NOT VALID;
ALTER TABLE role_permissions VALIDATE CONSTRAINT role_permissions_module_check;

-- 0005's function word for word, with the hos cells and module added (shared/permissions.ts DEFAULT_PERMISSIONS;
-- server/src/permissions/defaults.ts defaultRows is the TypeScript copy, and db.test.ts compares them). CREATE OR
-- REPLACE keeps the owner and the grants; the search_path setting is set again (a replaced function loses its SET
-- clauses), and the grants are restated.
CREATE OR REPLACE FUNCTION write_default_permissions(p_school_id uuid, p_reset boolean, p_platform_user_id uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
AS $$
BEGIN
  IF p_school_id IS NULL OR NOT EXISTS (SELECT 1 FROM schools WHERE id = p_school_id) THEN
    RAISE EXCEPTION 'write_default_permissions: no such school' USING ERRCODE = 'foreign_key_violation';
  END IF;

  INSERT INTO role_permissions AS rp (school_id, role, module, level, allowed)
  SELECT p_school_id, r.role, m.module, l.level, (r.role, m.module, l.level) IN (VALUES
      ('principal', 'adm', 'view'), ('principal', 'adm', 'approve'), ('principal', 'stu', 'view'), ('principal', 'att', 'view'), ('principal', 'att', 'approve'), ('principal', 'aca', 'view'), ('principal', 'aca', 'approve'), ('principal', 'fin', 'view'), ('principal', 'fin', 'approve'), ('principal', 'hr', 'view'), ('principal', 'hr', 'approve'), ('principal', 'com', 'view'), ('principal', 'com', 'edit'), ('principal', 'com', 'approve'), ('principal', 'ops', 'view'), ('principal', 'hos', 'view'), ('principal', 'rep', 'view'), ('principal', 'ai', 'view'),
      ('admin', 'adm', 'view'), ('admin', 'adm', 'edit'), ('admin', 'adm', 'approve'), ('admin', 'stu', 'view'), ('admin', 'stu', 'edit'), ('admin', 'att', 'view'), ('admin', 'att', 'edit'), ('admin', 'att', 'approve'), ('admin', 'aca', 'view'), ('admin', 'aca', 'edit'), ('admin', 'fin', 'view'), ('admin', 'hr', 'view'), ('admin', 'hr', 'edit'), ('admin', 'com', 'view'), ('admin', 'com', 'edit'), ('admin', 'ops', 'view'), ('admin', 'ops', 'edit'), ('admin', 'hos', 'view'), ('admin', 'hos', 'edit'), ('admin', 'rep', 'view'),
      ('accountant', 'stu', 'view'), ('accountant', 'fin', 'view'), ('accountant', 'fin', 'edit'), ('accountant', 'fin', 'approve'), ('accountant', 'hr', 'view'), ('accountant', 'hr', 'edit'), ('accountant', 'hos', 'view'), ('accountant', 'rep', 'view'),
      ('teacher', 'stu', 'view'), ('teacher', 'att', 'view'), ('teacher', 'att', 'edit'), ('teacher', 'aca', 'view'), ('teacher', 'aca', 'edit'), ('teacher', 'com', 'view'), ('teacher', 'com', 'edit'),
      ('counsellor', 'adm', 'view'), ('counsellor', 'adm', 'edit'), ('counsellor', 'stu', 'view'), ('counsellor', 'com', 'view'), ('counsellor', 'com', 'edit'),
      ('parent', 'stu', 'view'), ('parent', 'att', 'view'), ('parent', 'aca', 'view'), ('parent', 'fin', 'view'), ('parent', 'com', 'view'), ('parent', 'com', 'edit')
    )
  FROM unnest(ARRAY['principal', 'admin', 'accountant', 'teacher', 'counsellor', 'parent']) AS r(role)
  CROSS JOIN unnest(ARRAY['adm', 'stu', 'att', 'aca', 'fin', 'hr', 'com', 'ops', 'hos', 'rep', 'ai']) AS m(module)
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

-- Every school that already exists gets the hos cells (missing cells only; nothing already there changes).
SELECT write_default_permissions(id, false) FROM schools;

-- ── 3. The layout: buildings, floors, rooms, beds, and the wardens of a building ───────────────────────────────────
-- A building ("Boys Block A"): who lives there, whether it is in use, and its place in the list.
CREATE TABLE hostel_buildings (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  gender text NOT NULL CHECK (gender IN ('boys', 'girls', 'any')),
  active boolean NOT NULL DEFAULT true,
  position smallint NOT NULL CHECK (position >= 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (school_id, id)
);
CREATE INDEX hostel_buildings_position_idx ON hostel_buildings (school_id, position);
SELECT enable_school_isolation('hostel_buildings');
GRANT SELECT, INSERT, UPDATE ON hostel_buildings TO app_user;
GRANT SELECT ON hostel_buildings TO platform_app;

-- A floor ("Ground", "1st") of a building, in order. Retired, not deleted, once it has history.
CREATE TABLE hostel_floors (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  building_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  position smallint NOT NULL CHECK (position >= 0),
  retired_at timestamptz,
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, building_id) REFERENCES hostel_buildings (school_id, id)
);
CREATE INDEX hostel_floors_building_idx ON hostel_floors (school_id, building_id, position);
SELECT enable_school_isolation('hostel_floors');
GRANT SELECT, INSERT, UPDATE ON hostel_floors TO app_user;
GRANT SELECT ON hostel_floors TO platform_app;

-- A room on a floor: a bedroom or a non-residential room (warden's room, store, sick room, common room), with its
-- hostel fee category (the foreign key comes with hostel_fee_categories in 0052) and optional facts. One live room per
-- number on a floor; a retired room keeps its number for the history.
CREATE TABLE hostel_rooms (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  floor_id uuid NOT NULL,
  number text NOT NULL CHECK (length(btrim(number)) BETWEEN 1 AND 20),
  kind text NOT NULL CHECK (kind IN ('bedroom', 'warden', 'store', 'sick', 'common')),
  fee_category_id uuid,
  ac boolean NOT NULL DEFAULT false,
  attached_bath boolean NOT NULL DEFAULT false,
  notes text CHECK (length(notes) BETWEEN 1 AND 500),
  status text NOT NULL DEFAULT 'in_use' CHECK (status IN ('in_use', 'repair')),
  retired_at timestamptz,
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, floor_id) REFERENCES hostel_floors (school_id, id)
);
CREATE UNIQUE INDEX hostel_rooms_number_idx ON hostel_rooms (school_id, floor_id, number) WHERE retired_at IS NULL;
-- Every room of a floor, retired ones too (the foreign key's lookups and the history).
CREATE INDEX hostel_rooms_floor_idx ON hostel_rooms (school_id, floor_id);
CREATE INDEX hostel_rooms_fee_category_idx ON hostel_rooms (school_id, fee_category_id)
  WHERE fee_category_id IS NOT NULL;
SELECT enable_school_isolation('hostel_rooms');
GRANT SELECT, INSERT, UPDATE ON hostel_rooms TO app_user;
GRANT SELECT ON hostel_rooms TO platform_app;

-- A bed in a room ("A", "B" or "1", "2"), in order. One live bed per label in a room.
CREATE TABLE hostel_beds (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  room_id uuid NOT NULL,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 10),
  status text NOT NULL DEFAULT 'in_use' CHECK (status IN ('in_use', 'out_of_order')),
  position smallint NOT NULL CHECK (position >= 0),
  retired_at timestamptz,
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, room_id) REFERENCES hostel_rooms (school_id, id)
);
CREATE UNIQUE INDEX hostel_beds_label_idx ON hostel_beds (school_id, room_id, label) WHERE retired_at IS NULL;
CREATE INDEX hostel_beds_room_idx ON hostel_beds (school_id, room_id, position);
SELECT enable_school_isolation('hostel_beds');
GRANT SELECT, INSERT, UPDATE ON hostel_beds TO app_user;
GRANT SELECT ON hostel_beds TO platform_app;

-- Who is warden of a building (the own_hostel scope, and Principal.hostelBuildingIds for anyone on the staff listed
-- here). Removing a warden deletes the row (the audit log keeps who and when), so app_user may delete.
CREATE TABLE hostel_wardens (
  school_id uuid NOT NULL REFERENCES schools (id),
  building_id uuid NOT NULL,
  staff_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (school_id, building_id, staff_id),
  FOREIGN KEY (school_id, building_id) REFERENCES hostel_buildings (school_id, id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id)
);
-- A person's buildings (the principal loader, by staff id).
CREATE INDEX hostel_wardens_staff_idx ON hostel_wardens (school_id, staff_id);
SELECT enable_school_isolation('hostel_wardens', ARRAY['select', 'insert', 'delete']);
GRANT SELECT, INSERT, DELETE ON hostel_wardens TO app_user;
GRANT SELECT ON hostel_wardens TO platform_app;

-- The demo school's reset (src/db/seed/load.ts deleteSchoolRows, which runs as app_user through RLS) empties the
-- layout too, so app_user may delete it, but only there: like 0046's admissions tables, a delete goes through only
-- under 0033's one bypass (the transaction set app.year_purge to the row's school, and that school is the demo school,
-- a training sandbox or a draft school). Anywhere else a room or bed is retired, never deleted. hostel_wardens is not
-- guarded: removing a warden is an ordinary write.
CREATE FUNCTION hostel_layout_delete_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT app_year_purge(OLD.school_id) THEN
    RAISE EXCEPTION '% rows are retired, not deleted, except by a reset of a demo, training or draft school',
      TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION hostel_layout_delete_guard() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION hostel_layout_delete_guard() FROM PUBLIC;

CREATE TRIGGER hostel_buildings_delete_guard BEFORE DELETE ON hostel_buildings
  FOR EACH ROW EXECUTE FUNCTION hostel_layout_delete_guard();
CREATE TRIGGER hostel_floors_delete_guard BEFORE DELETE ON hostel_floors
  FOR EACH ROW EXECUTE FUNCTION hostel_layout_delete_guard();
CREATE TRIGGER hostel_rooms_delete_guard BEFORE DELETE ON hostel_rooms
  FOR EACH ROW EXECUTE FUNCTION hostel_layout_delete_guard();
CREATE TRIGGER hostel_beds_delete_guard BEFORE DELETE ON hostel_beds
  FOR EACH ROW EXECUTE FUNCTION hostel_layout_delete_guard();

GRANT DELETE ON hostel_buildings, hostel_floors, hostel_rooms, hostel_beds TO app_user;

-- ── 4. The training sandbox's reset deletes the layout and its wardens ──────────────────────────────────────────────
-- 0043's function (the latest), word for word, plus the block marked 0051 (after the admissions tables, before the
-- staff it names). CREATE OR REPLACE keeps the owner and the grants; the search_path setting is set again below (a
-- replaced function loses its SET clauses).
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
  -- 0041: the app's devices go the same way (they would also fall with their sessions, but the reset says so).
  DELETE FROM push_devices WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('push_devices', n);
  -- 0043: admissions leads, their notes and visits (they name the staff and students deleted below); visits and notes
  -- first. Visit photos in the file store go with the school's files, like every other upload.
  DELETE FROM admission_visits WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('admission_visits', n);
  DELETE FROM admission_lead_notes WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('admission_lead_notes', n);
  DELETE FROM admission_leads WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('admission_leads', n);
  -- 0051: the hostel layout and the wardens listed against it (a warden is one of the staff deleted below); beds,
  -- rooms and floors before the buildings they are in.
  DELETE FROM hostel_wardens WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_wardens', n);
  DELETE FROM hostel_beds WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_beds', n);
  DELETE FROM hostel_rooms WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_rooms', n);
  DELETE FROM hostel_floors WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_floors', n);
  DELETE FROM hostel_buildings WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_buildings', n);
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
