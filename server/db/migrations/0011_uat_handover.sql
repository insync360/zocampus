-- 0011: UAT, the training sandbox and the handover (Prompt 11; PRD PLAT-3, PLAT-6, PLAT-7, COM-5).
-- Forward-only: never edit this file once merged; add a new numbered migration instead. (After 0009_platform_enrolment
-- and 0010_imports.)
--
-- 1. schools gets:
--    - is_training / training_of: a training sandbox and the school it trains for (one per school). Set only by
--      create_training_sandbox (below); platform_app has no UPDATE on them. A sandbox is never the demo school, never
--      has a plan or a price, never a billing start, and never reaches handover, live or suspended (CHECKs here, LC005
--      in the lifecycle move, and shared/lifecycle.ts).
--    - payment_mode: the payment gateway mode the platform configures (test until the school is live), and
--      payment_mode_effective, a generated column the database computes from it, the lifecycle state, the training
--      flag and the sign-off: 'live' only for a real school that is live or suspended after its handover was signed
--      (or the demo school). Prompt 18 reads the effective column, never the
--      configured one (shared/uat.ts effectivePaymentMode mirrors it; a test compares the two). UAT forces test mode.
--    - billing_starts_on: set by the move Handover → Live (in IST), which the school admin's sign-off makes.
--    - handover_signed_at / handover_signed_by: the admin's sign-off (PLAT-6), set only by sign_off_handover.
-- 2. The lifecycle move is factored out of transition_school into school_lifecycle_move(...) (no EXECUTE for anyone:
--    only the SECURITY DEFINER functions below, which run as its owner, call it), so the platform's transition_school
--    and the school admin's sign_off_handover go through the same checks and the same platform_audit row.
--    New refusals: LC005 a training sandbox towards handover or live; LC006 Handover → Live before the sign-off.
-- 3. handover_checklist: the go-live checklist, one row per item per school, ticked by the platform team through
--    set_handover_item (platform_app, an enabled owner; each change audited in platform_audit). A school table with
--    forced RLS: the school reads its own checklist, nobody writes it directly.
-- 4. sign_off_handover(...): SECURITY DEFINER, app_user only, for the transaction's own school (app.school_id). It
--    checks the signer is an enabled admin of the school, the school is in Handover with the whole checklist ticked
--    and not yet signed, records the date and signer, and moves the school to Live (which sets go_live_on and
--    billing_starts_on), all under the school's row lock.
-- 5. message_log: every outbound message the gateway handled (server/src/messaging), with the recipient masked and
--    no content: delivered, suppressed (UAT, channel off, monthly cap) or failed. Append-only for app_user (SELECT, INSERT), and like audit_log
--    it stays writable at a suspended school (people still sign in there, read-only).
-- 6. create_training_sandbox(...) / reset_training_sandbox(...): SECURITY DEFINER, platform_app only (an enabled
--    owner). create makes `<subdomain>-training` through create_school with the parent's settings (never its
--    profile: the office's phone and email may be a person's) and fake people the API generates; reset deletes the
--    sandbox's people (keeping trainees who have signed in, and their roles) and loads new fake people. Both refuse
--    any school that isn't a sandbox (reset) or can't have one (create).
-- 7. The seed's reset (db:seed -- --reset, and the platform's demo-school reset, which reuses it) deletes a school's
--    rows as app_user through RLS, but 0008's tables had no DELETE for app_user, so a reset of a school with holidays
--    failed (academic_years is still referenced by them). app_user gets DELETE on holidays, message_templates and
--    school_setup_steps, through the same school and read-only policies as every other table (as 0007 did for the
--    student file). Never on number_series: the gapless counters survive a reset. No route deletes them; seed.test.ts checks every school table is
--    either reset or deliberately kept.
SET LOCAL ROLE migrator;

-- ── 1. schools ──────────────────────────────────────────────────────────────────────────────────────────────────────

ALTER TABLE schools
  ADD COLUMN is_training boolean NOT NULL DEFAULT false,
  ADD COLUMN training_of uuid REFERENCES schools (id),
  ADD COLUMN payment_mode text NOT NULL DEFAULT 'test' CHECK (payment_mode IN ('test', 'live')),
  ADD COLUMN billing_starts_on date,
  ADD COLUMN handover_signed_at timestamptz,
  ADD COLUMN handover_signed_by uuid REFERENCES users (id),
  ADD CONSTRAINT schools_training_of_set CHECK (is_training = (training_of IS NOT NULL)),
  ADD CONSTRAINT schools_training_not_self CHECK (training_of <> id),
  ADD CONSTRAINT schools_training_never_live CHECK (
    NOT is_training OR (
      NOT is_demo AND plan IS NULL AND monthly_price_paise IS NULL AND billing_starts_on IS NULL
      AND handover_signed_at IS NULL AND lifecycle_state NOT IN ('handover', 'live', 'suspended')
    )
  ),
  ADD CONSTRAINT schools_handover_signer CHECK ((handover_signed_at IS NULL) = (handover_signed_by IS NULL));

-- shared/uat.ts effectivePaymentMode: live only for a real school that is live (or suspended), went live through the
-- admin's handover sign-off (or is the demo school, seeded live), and is configured live. A school row inserted live
-- some other way (platform_app keeps INSERT for the seed) therefore never takes real money.
ALTER TABLE schools ADD COLUMN payment_mode_effective text GENERATED ALWAYS AS (
  CASE WHEN NOT is_training AND lifecycle_state IN ('live', 'suspended')
            AND (handover_signed_at IS NOT NULL OR is_demo) THEN payment_mode ELSE 'test' END
) STORED;

-- One open sandbox per school (an offboarded one frees the slot); the second index serves the foreign key.
CREATE UNIQUE INDEX schools_training_of_idx ON schools (training_of)
  WHERE training_of IS NOT NULL AND lifecycle_state <> 'offboarded';
CREATE INDEX schools_training_of_fk_idx ON schools (training_of) WHERE training_of IS NOT NULL;
CREATE INDEX schools_handover_signed_by_idx ON schools (handover_signed_by) WHERE handover_signed_by IS NOT NULL;

-- The configured mode is the platform's to change; the effective one only the database computes.
GRANT UPDATE (payment_mode) ON schools TO platform_app;

-- platform_app keeps 0002's table-wide INSERT on schools (the seed creates the demo school live), so a new row could
-- otherwise arrive already a sandbox, in Handover, signed, billed or paid live, skipping the functions below. Only
-- their owner (migrator, which the SECURITY DEFINER functions run as) may write those columns on insert.
CREATE FUNCTION schools_insert_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_user <> 'migrator' AND (
    NEW.is_training OR NEW.training_of IS NOT NULL OR NEW.handover_signed_at IS NOT NULL
    OR NEW.handover_signed_by IS NOT NULL OR NEW.billing_starts_on IS NOT NULL OR NEW.payment_mode <> 'test'
    OR NEW.lifecycle_state = 'handover'
  ) THEN
    RAISE EXCEPTION 'schools: a new school starts unsigned, unbilled, in test mode and not a sandbox'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION schools_insert_guard() FROM PUBLIC;
CREATE TRIGGER schools_insert_guard BEFORE INSERT ON schools FOR EACH ROW EXECUTE FUNCTION schools_insert_guard();

-- ── 2. The lifecycle move, shared by transition_school and sign_off_handover ────────────────────────────────────────

-- Moves one school under its row lock and writes the platform_audit row. Called only from SECURITY DEFINER functions
-- (as their owner); nobody else may execute it. The actor is the platform user ('platform') or, for the handover
-- sign-off, the school's admin ('user'). Errors as transition_school's, plus:
--   LC005  a training sandbox towards handover or live (never billed, never live)
--   LC006  Handover → Live before the school admin signed the handover
CREATE FUNCTION school_lifecycle_move(
  p_school_id uuid, p_from text, p_to text, p_actor_type text, p_actor_id uuid, p_reason text, p_request_id text,
  p_now timestamptz
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_current text;
  v_demo boolean;
  v_training boolean;
  v_signed timestamptz;
  v_cleared int;
  v_reason text := nullif(btrim(p_reason), '');
BEGIN
  IF p_now IS NULL OR p_actor_id IS NULL OR p_actor_type NOT IN ('platform', 'user') THEN
    RAISE EXCEPTION 'school_lifecycle_move: an actor and a time are required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The row lock serialises moves of one school: a second caller waits here and then sees the new state.
  SELECT s.lifecycle_state, s.is_demo, s.is_training, s.handover_signed_at
    INTO v_current, v_demo, v_training, v_signed
    FROM schools s WHERE s.id = p_school_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'school_lifecycle_move: no such school' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_current IS DISTINCT FROM p_from THEN
    RAISE EXCEPTION 'school_lifecycle_move: the school is %, not %', v_current, p_from USING ERRCODE = 'LC001';
  END IF;
  IF NOT lifecycle_transition_allowed(v_current, p_to) THEN
    RAISE EXCEPTION 'school_lifecycle_move: % → % is not allowed', v_current, p_to USING ERRCODE = 'LC002';
  END IF;
  IF v_demo AND p_to = 'offboarded' THEN
    RAISE EXCEPTION 'school_lifecycle_move: the demo school is permanent' USING ERRCODE = 'LC004';
  END IF;
  IF v_training AND p_to IN ('handover', 'live') THEN
    RAISE EXCEPTION 'school_lifecycle_move: a training sandbox never goes live' USING ERRCODE = 'LC005';
  END IF;
  IF v_current = 'handover' AND p_to = 'live' AND v_signed IS NULL THEN
    RAISE EXCEPTION 'school_lifecycle_move: the school admin has not signed the handover' USING ERRCODE = 'LC006';
  END IF;
  IF p_to IN ('suspended', 'offboarded') AND v_reason IS NULL THEN
    RAISE EXCEPTION 'school_lifecycle_move: % needs a reason', p_to USING ERRCODE = 'LC003';
  END IF;

  UPDATE schools s
     SET lifecycle_state = p_to,
         lifecycle_changed_at = p_now,
         -- Going live from Handover, in IST. A resume (Suspended → Live) never sets or moves it.
         go_live_on = CASE WHEN v_current = 'handover' AND p_to = 'live' AND s.go_live_on IS NULL
                           THEN (p_now AT TIME ZONE 'Asia/Kolkata')::date ELSE s.go_live_on END,
         -- Billing starts on the handover date (spec §5), set once.
         billing_starts_on = CASE WHEN v_current = 'handover' AND p_to = 'live' AND s.billing_starts_on IS NULL
                                  THEN (p_now AT TIME ZONE 'Asia/Kolkata')::date ELSE s.billing_starts_on END
   WHERE s.id = p_school_id;

  INSERT INTO platform_audit (
    id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, before, after, reason, request_id
  ) VALUES (
    gen_random_uuid(), 'platform', p_actor_type, p_actor_id, 'school.lifecycle_changed', 'school', p_school_id,
    p_school_id, jsonb_build_object('state', v_current), jsonb_build_object('state', p_to), v_reason,
    left(p_request_id, 128)
  );

  -- A step back (Handover -> UAT, UAT -> Setup) means data is being fixed: the go-live checklist starts again, so a
  -- sign-off can never rest on ticks given before the fix. Every tick stays in platform_audit.
  IF (v_current = 'handover' AND p_to = 'uat') OR (v_current = 'uat' AND p_to = 'setup') THEN
    DELETE FROM handover_checklist c WHERE c.school_id = p_school_id;
    GET DIAGNOSTICS v_cleared = ROW_COUNT;
    IF v_cleared > 0 THEN
      INSERT INTO platform_audit (
        id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, before, request_id
      ) VALUES (
        gen_random_uuid(), 'platform', p_actor_type, p_actor_id, 'school.handover_checklist_cleared', 'school',
        p_school_id, p_school_id, jsonb_build_object('items', v_cleared), left(p_request_id, 128)
      );
    END IF;
  END IF;
END
$$;

-- transition_school keeps its signature, grant and contract (0006); its body is now the owner check and the move.
CREATE OR REPLACE FUNCTION transition_school(
  p_school_id uuid, p_from text, p_to text, p_platform_user_id uuid, p_reason text, p_request_id text,
  p_now timestamptz
)
RETURNS TABLE (lifecycle_state text, lifecycle_changed_at timestamptz, go_live_on date)
LANGUAGE plpgsql SECURITY DEFINER
AS $$
#variable_conflict use_column
BEGIN
  -- Only an enabled owner moves schools; the support role helps schools without changing them (PRD).
  IF p_platform_user_id IS NULL OR p_now IS NULL OR NOT EXISTS (
    SELECT 1 FROM platform_users u WHERE u.id = p_platform_user_id AND u.disabled_at IS NULL AND u.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'transition_school: an enabled platform owner is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM school_lifecycle_move(p_school_id, p_from, p_to, 'platform', p_platform_user_id, p_reason, p_request_id, p_now);
  RETURN QUERY SELECT s.lifecycle_state, s.lifecycle_changed_at, s.go_live_on FROM schools s WHERE s.id = p_school_id;
END
$$;

-- ── 3. The go-live checklist ────────────────────────────────────────────────────────────────────────────────────────

-- shared/handover.ts HANDOVER_ITEMS (handover.test.ts compares the lists).
CREATE FUNCTION handover_items() RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT ARRAY['data_verified', 'fees_reconciled', 'staff_invited', 'gateway_live', 'templates_approved',
               'support_contact']
$$;
REVOKE ALL ON FUNCTION handover_items() FROM PUBLIC;

CREATE TABLE handover_checklist (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  item text NOT NULL CHECK (item = ANY (handover_items())),
  ticked boolean NOT NULL,
  -- Who changed it last, and when (the platform_audit rows keep every change).
  changed_by uuid NOT NULL REFERENCES platform_users (id),
  changed_at timestamptz NOT NULL,
  note text CHECK (btrim(note) <> '' AND length(note) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One row per item; also the school_id-leading index.
  UNIQUE (school_id, item)
);
CREATE INDEX handover_checklist_changed_by_idx ON handover_checklist (changed_by);
CREATE TRIGGER handover_checklist_updated_at BEFORE UPDATE ON handover_checklist
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
SELECT enable_school_isolation('handover_checklist', ARRAY['select']);
GRANT SELECT ON handover_checklist TO app_user, platform_app;

-- set_handover_item(school, item, ticked, note, platform user, request id, now): ticks or unticks one item, in UAT or
-- Handover only and never after the sign-off, and audits the change (school.handover_item_changed: the tick before
-- and after, and whether there is a note; the note itself may name a person, so it stays in the table).
-- Errors: 42501 no enabled owner; 23503 no such school; 22023 an unknown item; HO002 already signed;
-- HO004 the school isn't in UAT or Handover, or is a training sandbox.
CREATE FUNCTION set_handover_item(
  p_school_id uuid, p_item text, p_ticked boolean, p_note text, p_platform_user_id uuid, p_request_id text,
  p_now timestamptz
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_state text;
  v_training boolean;
  v_signed timestamptz;
  v_before boolean;
  v_note text := nullif(btrim(p_note), '');
BEGIN
  IF p_platform_user_id IS NULL OR p_now IS NULL OR p_ticked IS NULL OR NOT EXISTS (
    SELECT 1 FROM platform_users u WHERE u.id = p_platform_user_id AND u.disabled_at IS NULL AND u.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'set_handover_item: an enabled platform owner is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_item IS NULL OR NOT (p_item = ANY (handover_items())) THEN
    RAISE EXCEPTION 'set_handover_item: unknown item %', p_item USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT s.lifecycle_state, s.is_training, s.handover_signed_at INTO v_state, v_training, v_signed
    FROM schools s WHERE s.id = p_school_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'set_handover_item: no such school' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_signed IS NOT NULL THEN
    RAISE EXCEPTION 'set_handover_item: the handover is signed' USING ERRCODE = 'HO002';
  END IF;
  IF v_training OR v_state NOT IN ('uat', 'handover') THEN
    RAISE EXCEPTION 'set_handover_item: the school is %', v_state USING ERRCODE = 'HO004';
  END IF;

  SELECT c.ticked INTO v_before FROM handover_checklist c WHERE c.school_id = p_school_id AND c.item = p_item;
  INSERT INTO handover_checklist (id, school_id, item, ticked, changed_by, changed_at, note)
  VALUES (gen_random_uuid(), p_school_id, p_item, p_ticked, p_platform_user_id, p_now, v_note)
  ON CONFLICT (school_id, item) DO UPDATE
    SET ticked = excluded.ticked, changed_by = excluded.changed_by, changed_at = excluded.changed_at,
        note = excluded.note;

  INSERT INTO platform_audit (
    id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, before, after, request_id
  ) VALUES (
    gen_random_uuid(), 'platform', 'platform', p_platform_user_id, 'school.handover_item_changed', 'school',
    p_school_id, p_school_id, jsonb_build_object('item', p_item, 'ticked', coalesce(v_before, false)),
    jsonb_build_object('item', p_item, 'ticked', p_ticked, 'hasNote', v_note IS NOT NULL), left(p_request_id, 128)
  );
END
$$;

-- ── 4. The school admin's sign-off ──────────────────────────────────────────────────────────────────────────────────

-- sign_off_handover(school, user, request id, now): for the transaction's own school only. Errors the API maps
-- (src/settings/handover.ts): 42501 not an enabled admin of this school (or another school than the transaction's);
-- HO001 the school isn't in Handover; HO002 already signed; HO003 the checklist isn't complete; LC005 a sandbox.
CREATE FUNCTION sign_off_handover(p_school_id uuid, p_user_id uuid, p_request_id text, p_now timestamptz)
RETURNS TABLE (signed_at timestamptz, go_live_on date, billing_starts_on date)
LANGUAGE plpgsql SECURITY DEFINER
AS $$
#variable_conflict use_column
DECLARE
  v_state text;
  v_training boolean;
  v_signed timestamptz;
  v_ticked int;
BEGIN
  -- Only for the school the calling transaction is in (withSchool), so a request can never sign another school.
  IF p_school_id IS NULL OR p_school_id IS DISTINCT FROM app_school_id() OR p_user_id IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'sign_off_handover: not this school' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM user_roles ur JOIN users u ON u.id = ur.user_id
     WHERE ur.school_id = p_school_id AND ur.user_id = p_user_id AND ur.role = 'admin' AND u.disabled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'sign_off_handover: only the school''s admin signs' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.lifecycle_state, s.is_training, s.handover_signed_at INTO v_state, v_training, v_signed
    FROM schools s WHERE s.id = p_school_id FOR UPDATE;
  IF v_signed IS NOT NULL THEN
    RAISE EXCEPTION 'sign_off_handover: already signed' USING ERRCODE = 'HO002';
  END IF;
  IF v_training THEN
    RAISE EXCEPTION 'sign_off_handover: a training sandbox never goes live' USING ERRCODE = 'LC005';
  END IF;
  IF v_state IS DISTINCT FROM 'handover' THEN
    RAISE EXCEPTION 'sign_off_handover: the school is %', v_state USING ERRCODE = 'HO001';
  END IF;
  SELECT count(*) INTO v_ticked FROM handover_checklist c
   WHERE c.school_id = p_school_id AND c.ticked AND c.item = ANY (handover_items());
  IF v_ticked < cardinality(handover_items()) THEN
    RAISE EXCEPTION 'sign_off_handover: % of % checklist items ticked', v_ticked, cardinality(handover_items())
      USING ERRCODE = 'HO003';
  END IF;

  UPDATE schools s SET handover_signed_at = p_now, handover_signed_by = p_user_id WHERE s.id = p_school_id;
  INSERT INTO platform_audit (
    id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, after, request_id
  ) VALUES (
    gen_random_uuid(), 'platform', 'user', p_user_id, 'school.handover_signed', 'school', p_school_id, p_school_id,
    jsonb_build_object('signedAt', p_now), left(p_request_id, 128)
  );
  PERFORM school_lifecycle_move(
    p_school_id, 'handover', 'live', 'user', p_user_id, 'Handover signed by the school admin', p_request_id, p_now
  );
  RETURN QUERY SELECT s.handover_signed_at, s.go_live_on, s.billing_starts_on FROM schools s WHERE s.id = p_school_id;
END
$$;

-- ── 5. The outbound message log ─────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE message_log (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  created_at timestamptz NOT NULL,
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'email', 'push')),
  -- shared/uat.ts MESSAGE_PURPOSES.
  purpose text NOT NULL CHECK (purpose IN ('sign_in_code', 'reset_code', 'invite', 'test_message')),
  -- Masked like the audit log (••••2187, s•••@gmail.com): enough to tell who, never the address itself.
  recipient_masked text NOT NULL CHECK (btrim(recipient_masked) <> '' AND length(recipient_masked) <= 80),
  -- suppressed_channel_off: a school message on a paid channel the school switched off (no email to fall back to);
  -- suppressed_cap: a paid school message past the school's monthly cap.
  status text NOT NULL CHECK (status IN ('delivered', 'suppressed_uat', 'suppressed_channel_off', 'suppressed_cap', 'failed')),
  -- The school's test mode when it was handled (NULL: not in test mode). Only a test-mode school suppresses.
  test_mode text CHECK (test_mode IN ('uat', 'handover', 'training')),
  -- The messages of one send (the platform's test message), to count and list them together.
  batch_id uuid,
  UNIQUE (school_id, id),
  CHECK (status <> 'suppressed_uat' OR test_mode IS NOT NULL)
);
CREATE INDEX message_log_school_time_idx ON message_log (school_id, created_at DESC, id DESC);
CREATE INDEX message_log_batch_idx ON message_log (school_id, batch_id) WHERE batch_id IS NOT NULL;
SELECT enable_school_isolation('message_log', ARRAY['select', 'insert']);
-- Like audit_log: what happened at a suspended school (its people still sign in, read-only) is still recorded.
DROP POLICY message_log_school_writable_insert ON message_log;
GRANT SELECT, INSERT ON message_log TO app_user;
GRANT SELECT ON message_log TO platform_app;

-- ── 6. Training sandboxes ───────────────────────────────────────────────────────────────────────────────────────────

-- Inserts generated fake people into a school's current year (the API builds them: server/src/db/seed/training.ts).
-- p_people: { staff: [{ id, employee_id, name, staff_type, designation, department, phone, email, joining_date }],
--             students: [{ id, admission_no, first_name, last_name, dob, gender }],
--             guardians: [{ id, name, phone, email, language, has_whatsapp }],
--             links: [{ student_id, guardian_id, relation, is_primary }],
--             enrolments: [{ id, student_id, section_id, roll_no }],
--             class_teachers: [{ section_id, staff_id }] }
-- Returns the counts. Called only by the two functions below (no EXECUTE for anyone else).
CREATE FUNCTION training_people_insert(p_school_id uuid, p_people jsonb)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_year uuid;
  v_starts date;
  n_staff int;
  n_students int;
  n_guardians int;
BEGIN
  SELECT y.id, y.starts_on INTO v_year, v_starts FROM academic_years y WHERE y.school_id = p_school_id AND y.is_current;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'training_people_insert: the school has no current academic year' USING ERRCODE = 'TS004';
  END IF;

  INSERT INTO staff (id, school_id, employee_id, name, staff_type, designation, department, phone, email, joining_date)
  SELECT s.id, p_school_id, s.employee_id, s.name, s.staff_type, s.designation, s.department, s.phone, s.email,
         s.joining_date
    FROM jsonb_to_recordset(p_people -> 'staff') AS s(
      id uuid, employee_id text, name text, staff_type text, designation text, department text, phone text,
      email text, joining_date date);
  GET DIAGNOSTICS n_staff = ROW_COUNT;

  INSERT INTO students (id, school_id, admission_no, first_name, last_name, dob, gender)
  SELECT s.id, p_school_id, s.admission_no, s.first_name, s.last_name, s.dob, s.gender
    FROM jsonb_to_recordset(p_people -> 'students') AS s(
      id uuid, admission_no text, first_name text, last_name text, dob date, gender text);
  GET DIAGNOSTICS n_students = ROW_COUNT;

  INSERT INTO guardians (id, school_id, name, phone, email, language, has_whatsapp)
  SELECT g.id, p_school_id, g.name, g.phone, g.email, g.language, g.has_whatsapp
    FROM jsonb_to_recordset(p_people -> 'guardians') AS g(
      id uuid, name text, phone text, email text, language text, has_whatsapp boolean);
  GET DIAGNOSTICS n_guardians = ROW_COUNT;

  INSERT INTO student_guardians (school_id, student_id, guardian_id, relation, is_primary)
  SELECT p_school_id, l.student_id, l.guardian_id, l.relation, l.is_primary
    FROM jsonb_to_recordset(p_people -> 'links') AS l(student_id uuid, guardian_id uuid, relation text, is_primary boolean);

  -- The section must be one of the current year's (the composite foreign key refuses any other).
  INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on)
  SELECT e.id, p_school_id, e.student_id, v_year, e.section_id, e.roll_no, 'active', v_starts
    FROM jsonb_to_recordset(p_people -> 'enrolments') AS e(id uuid, student_id uuid, section_id uuid, roll_no smallint);

  UPDATE sections sec SET class_teacher_id = ct.staff_id
    FROM jsonb_to_recordset(p_people -> 'class_teachers') AS ct(section_id uuid, staff_id uuid)
   WHERE sec.school_id = p_school_id AND sec.id = ct.section_id;

  RETURN jsonb_build_object('staff', n_staff, 'students', n_students, 'guardians', n_guardians);
END
$$;

-- create_training_sandbox(parent, sandbox id, platform user, request id, seed, people): the parent's training sandbox
-- at <subdomain>-training, in Draft (the API moves it to Setup). Returns true when it created it, false when this id
-- already is the parent's sandbox (an idempotent retry). Errors: 42501 no enabled owner; 23503 no such school;
-- TS001 the school can't have a sandbox (a sandbox itself, the demo school, offboarded); TS002 it already has another
-- one; 23505 the subdomain is taken; OB001 the id is another school.
CREATE FUNCTION create_training_sandbox(
  p_parent_id uuid, p_sandbox_id uuid, p_platform_user_id uuid, p_request_id text, p_seed jsonb, p_people jsonb
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_parent schools%ROWTYPE;
  v_existing uuid;
  v_school jsonb;
  v_counts jsonb;
BEGIN
  IF p_platform_user_id IS NULL OR p_sandbox_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM platform_users u WHERE u.id = p_platform_user_id AND u.disabled_at IS NULL AND u.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'create_training_sandbox: an enabled platform owner is required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_parent FROM schools s WHERE s.id = p_parent_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'create_training_sandbox: no such school' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_parent.is_training OR v_parent.is_demo OR v_parent.lifecycle_state = 'offboarded' THEN
    RAISE EXCEPTION 'create_training_sandbox: this school can''t have a sandbox' USING ERRCODE = 'TS001';
  END IF;
  SELECT s.id INTO v_existing FROM schools s
   WHERE s.training_of = p_parent_id AND s.lifecycle_state <> 'offboarded';
  IF FOUND THEN
    IF v_existing = p_sandbox_id THEN
      RETURN false;
    END IF;
    RAISE EXCEPTION 'create_training_sandbox: the school already has a sandbox' USING ERRCODE = 'TS002';
  END IF;
  IF EXISTS (SELECT 1 FROM schools s WHERE s.id = p_sandbox_id) THEN
    RAISE EXCEPTION 'create_training_sandbox: that id is another school' USING ERRCODE = 'OB001';
  END IF;

  -- The parent's settings, never its contact profile (the office's phone and email may be a person's), no GSTIN, no
  -- plan or price: a sandbox is never billed.
  v_school := jsonb_build_object(
    'name', left(v_parent.name, 188) || ' (Training)',
    'subdomain', v_parent.subdomain || '-training',
    'board', v_parent.board,
    'city', v_parent.city,
    'state', v_parent.state,
    'address', NULL,
    'gstin', NULL,
    'plan', NULL,
    'monthly_price_paise', NULL,
    'annual_discount_pct', 0,
    'grading_scheme', v_parent.grading_scheme,
    'settings', v_parent.settings - 'profile'
  );
  PERFORM create_school(p_sandbox_id, p_platform_user_id, p_request_id, v_school, p_seed);

  UPDATE schools s
     SET is_training = true,
         training_of = p_parent_id,
         brand_accent = v_parent.brand_accent,
         number_formats = v_parent.number_formats,
         languages = v_parent.languages,
         messaging_channels = v_parent.messaging_channels,
         messaging_cap_paise = v_parent.messaging_cap_paise,
         messaging_markup_pct = v_parent.messaging_markup_pct,
         uat_whitelist = v_parent.uat_whitelist,
         payment_mode = 'test'
   WHERE s.id = p_sandbox_id;

  v_counts := training_people_insert(p_sandbox_id, p_people);

  INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, after, request_id)
  VALUES
    (gen_random_uuid(), 'platform', 'platform', p_platform_user_id, 'school.training_sandbox_created', 'school',
     p_sandbox_id, p_parent_id, jsonb_build_object('sandbox', p_sandbox_id, 'subdomain', v_parent.subdomain || '-training'),
     left(p_request_id, 128)),
    (gen_random_uuid(), 'platform', 'platform', p_platform_user_id, 'school.training_people_loaded', 'school',
     p_sandbox_id, p_sandbox_id, v_counts, left(p_request_id, 128));
  RETURN true;
END
$$;

-- reset_training_sandbox(sandbox, platform user, request id, people, now): deletes the sandbox's people and loads new
-- fake ones. Kept: the structure (years, classes, sections, subjects, bell periods, holidays, templates, number
-- series), the permission table, the logs (audit_log, message_log), and trainees who have signed in (staff rows
-- linked to an account, their accepted invites and every user_roles row), so a reset doesn't lock trainees out.
-- Deleted: import history (batches, rows, records), students and their file rows, guardians, enrolments, staff who never signed in and their document rows,
-- pending or revoked invites, and setup progress. Uploaded files themselves are not deleted (the bucket lifecycle
-- rule, an infrastructure follow-up, expires unreferenced keys). An offboarded sandbox is never reset (TS003). Errors: 42501 no enabled owner; 23503 no such school; TS003 not a sandbox.
-- training.test.ts checks every school table is either reset or deliberately kept.
CREATE FUNCTION reset_training_sandbox(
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

-- ── 7. The seed's reset: DELETE on 0008's tables ─────────────────────────────────────────────────────────────────

DO $$
DECLARE
  t text;
BEGIN
  -- Never number_series: its counters keep receipt, TC and invoice numbers gapless, so nothing may delete them.
  FOREACH t IN ARRAY ARRAY['holidays', 'message_templates', 'school_setup_steps'] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR DELETE TO app_user USING (school_id = (SELECT app_school_id()))', t || '_school_delete', t
    );
    PERFORM add_school_writable_policies(t::regclass, ARRAY['delete']);
    EXECUTE format('GRANT DELETE ON %I TO app_user', t);
  END LOOP;
END
$$;

-- ── 8. The schools a person holds a role in ─────────────────────────────────────────────────────────────────────────
-- For a password reset asked for at the root address, where no school can be named: the gateway checks the code
-- against each of these schools (any that would deliver it), like a parent's code. SECURITY DEFINER because user_roles
-- is school data under RLS; app_user only; ids of schools people can sign in to, nothing else.
CREATE FUNCTION schools_for_user(p_user_id uuid) RETURNS TABLE (id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT DISTINCT s.id
    FROM user_roles ur JOIN schools s ON s.id = ur.school_id
   WHERE ur.user_id = p_user_id AND s.lifecycle_state IN ('setup', 'uat', 'handover', 'live', 'suspended')
$$;

-- ── Function settings and grants ────────────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION school_lifecycle_move(uuid, text, text, text, uuid, text, text, timestamptz) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
  EXECUTE format(
    'ALTER FUNCTION transition_school(uuid, text, text, uuid, text, text, timestamptz) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
  EXECUTE format(
    'ALTER FUNCTION set_handover_item(uuid, text, boolean, text, uuid, text, timestamptz) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
  EXECUTE format(
    'ALTER FUNCTION sign_off_handover(uuid, uuid, text, timestamptz) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
  EXECUTE format(
    'ALTER FUNCTION training_people_insert(uuid, jsonb) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
  EXECUTE format(
    'ALTER FUNCTION create_training_sandbox(uuid, uuid, uuid, text, jsonb, jsonb) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
  EXECUTE format(
    'ALTER FUNCTION reset_training_sandbox(uuid, uuid, text, jsonb, timestamptz) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
  EXECUTE format('ALTER FUNCTION schools_for_user(uuid) SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;

REVOKE ALL ON FUNCTION school_lifecycle_move(uuid, text, text, text, uuid, text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION training_people_insert(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION set_handover_item(uuid, text, boolean, text, uuid, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION sign_off_handover(uuid, uuid, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION create_training_sandbox(uuid, uuid, uuid, text, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION reset_training_sandbox(uuid, uuid, text, jsonb, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_handover_item(uuid, text, boolean, text, uuid, text, timestamptz) TO platform_app;
GRANT EXECUTE ON FUNCTION create_training_sandbox(uuid, uuid, uuid, text, jsonb, jsonb) TO platform_app;
GRANT EXECUTE ON FUNCTION reset_training_sandbox(uuid, uuid, text, jsonb, timestamptz) TO platform_app;
GRANT EXECUTE ON FUNCTION sign_off_handover(uuid, uuid, text, timestamptz) TO app_user;
REVOKE ALL ON FUNCTION schools_for_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schools_for_user(uuid) TO app_user;
