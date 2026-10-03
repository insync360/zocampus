-- 0018: circulars, templates and the school calendar (Prompt 22; PRD COM-1, COM-7).
-- Forward-only: never edit this file once merged; add a new numbered migration instead. (0017 is the fees
-- migration landing in parallel; the main session renumbers at merge if needed.)
--
-- 1. circulars: one row per circular the school sends (or schedules): its text, its audience (kind, value and the
--    label people read), its channels (push always; WhatsApp and SMS optional), an optional attachment in the private
--    file store (the key is made by the API from the upload, never taken from a request), the message template it was
--    written from with its fixed values (so parents can "Translate" it), and its lifecycle: scheduled (a pg-boss job
--    sends it at scheduled_for), sent, or cancelled. dispatch_settled_at: every paid message and push has been handed
--    to the gateway (each recipient's paid message is claimed once, circular_recipients.paid_dispatched_at, so a
--    retried job finishes the rest and never sends twice); resend_settled_at: the latest resend has been, too ("Resend to
--    failed" waits for both). dispatched_at: its paid messages and pushes were first handed to the
--    gateway (claimed once, so a retried job never sends twice). batch_ids: the message_log batches it went out in
--    (the first send, then each resend), which the delivered figures are read from. custom_phones: a custom list's
--    numbers, kept until it is sent. extra_*: the demo seed's whole-school figures for families outside its sample
--    sections (0 for every real circular).
-- 2. circular_recipients: who a sent circular went to, resolved when it was sent: one row per guardian (however many of
--    their children the audience covers; student_ids lists them), per staff member, or per number of a custom list.
--    user_id: the account it reached in the app (null: no account then). channel: the paid channel it went on, if any.
--    recipient_hash: the HMAC of the number it went to (message_log.recipient_hash, Prompt 21), so the delivered figure
--    matches each person's paid message. read_at: they opened it in the app. resent_at, resend_batch and
--    resend_dispatched_at: "Resend to failed" sent it again by SMS, in that message_log batch.
-- 3. calendar_events: the school calendar's own events (exams, PTMs, events, fee dates). Holidays are NOT here: the
--    calendar reads them from the one holiday list (holidays, 0008), which HR edits and attendance skips. A holiday
--    added in Communication → Calendar goes into holidays, so app_user gets INSERT there.
-- 4. message_templates (0008) becomes editable: app_user may UPDATE a template's title and bodies, only as the
--    school's admin or principal (a RESTRICTIVE policy on the transaction's actor, like the permission tables), and
--    INSERT for the seed, which loads the demo school's templates as app_user.
-- 5. notifications.title_key gains 'notice.circular' (the bell item and push for a circular) and message_log.purpose
--    gains 'circular' (shared/uat.ts MESSAGE_PURPOSES).
-- 6. reset_training_sandbox: 0017's function (fees included, the ledger purged inside its app.ledger_purge flag) plus
--    the sandbox's circulars and their recipients (they name the guardians and staff it deletes). Calendar events are
--    kept, like holidays (structure).
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys, an index for each foreign key,
-- forced RLS through enable_school_isolation, explicit grants. app_user gets DELETE only for the seed's --reset, which
-- deletes a school's rows as app_user (through RLS); no route deletes these rows.
SET LOCAL ROLE migrator;

-- ── 1. Circulars ────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE circulars (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  title text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 120),
  body text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 4000),
  -- shared/circulars.ts AUDIENCE_KINDS. value: the class name, "10-A", "6-10" or the route's id; none for the rest.
  audience_kind text NOT NULL
    CHECK (audience_kind IN ('all_parents', 'all_staff', 'class', 'section', 'class_range', 'route', 'custom')),
  audience_value text CHECK (btrim(audience_value) <> '' AND length(audience_value) <= 60),
  audience_label text NOT NULL CHECK (btrim(audience_label) <> '' AND length(audience_label) <= 120),
  custom_phones text[] CHECK (cardinality(custom_phones) BETWEEN 1 AND 500),
  channels text[] NOT NULL CHECK (channels <@ ARRAY['push', 'whatsapp', 'sms']::text[] AND 'push' = ANY (channels)),
  template_id uuid,
  template_vars jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(template_vars) = 'object' AND pg_column_size(template_vars) < 4096),
  -- The file in the private store: schools/<school>/circulars/<upload>/<name> (server/src/circulars/attachments.ts).
  attachment_name text CHECK (btrim(attachment_name) <> '' AND length(attachment_name) <= 200),
  attachment_key text CHECK (length(attachment_key) <= 512),
  attachment_type text CHECK (attachment_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  attachment_size integer CHECK (attachment_size BETWEEN 1 AND 10485760),
  status text NOT NULL CHECK (status IN ('scheduled', 'sent', 'cancelled')),
  scheduled_for timestamptz,
  sent_at timestamptz,
  dispatched_at timestamptz,
  dispatch_settled_at timestamptz,
  resent_at timestamptz,
  resend_settled_at timestamptz,
  batch_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(batch_ids) <= 50),
  -- The account that composed it (no foreign key: users are platform-level and the row outlives an account); the name
  -- people see ("Meera Nair", "Office").
  created_by uuid,
  sent_by_name text NOT NULL CHECK (btrim(sent_by_name) <> '' AND length(sent_by_name) <= 200),
  extra_recipients integer NOT NULL DEFAULT 0 CHECK (extra_recipients >= 0),
  extra_delivered integer NOT NULL DEFAULT 0 CHECK (extra_delivered BETWEEN 0 AND extra_recipients),
  extra_read integer NOT NULL DEFAULT 0 CHECK (extra_read BETWEEN 0 AND extra_delivered),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, template_id) REFERENCES message_templates (school_id, id),
  -- A file has its type and size; a seeded circular may name a file without one.
  CHECK (attachment_key IS NULL OR (attachment_name IS NOT NULL AND attachment_type IS NOT NULL
                                    AND attachment_size IS NOT NULL)),
  CHECK ((audience_kind = 'custom') = (custom_phones IS NOT NULL)),
  CHECK (audience_kind IN ('all_parents', 'all_staff', 'custom') OR audience_value IS NOT NULL),
  CHECK (status <> 'scheduled' OR scheduled_for IS NOT NULL),
  CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
  CHECK (dispatched_at IS NULL OR status = 'sent'),
  CHECK (dispatch_settled_at IS NULL OR dispatched_at IS NOT NULL)
);
-- Sent, newest first (the console's list), and what is waiting to go.
CREATE INDEX circulars_sent_idx ON circulars (school_id, sent_at DESC, id DESC) WHERE status = 'sent';
CREATE INDEX circulars_scheduled_idx ON circulars (school_id, scheduled_for) WHERE status = 'scheduled';
CREATE INDEX circulars_template_idx ON circulars (school_id, template_id) WHERE template_id IS NOT NULL;

-- ── 2. Recipients ───────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE circular_recipients (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  circular_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('parent', 'staff', 'number')),
  guardian_id uuid,
  staff_id uuid,
  -- A custom list's number (E.164, India); parents' and staff numbers stay on their own records.
  phone text CHECK (phone ~ '^\+91[6-9][0-9]{9}$'),
  -- The children the circular reached this guardian through (no foreign key on an array; ids only).
  student_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(student_ids) <= 20),
  user_id uuid,
  channel text NOT NULL CHECK (channel IN ('app', 'whatsapp', 'sms')),
  recipient_hash text CHECK (recipient_hash ~ '^[0-9a-f]{64}$'),
  -- Known delivered when written: in their app (an account), or, for the demo seed's history, delivered before the
  -- school was on School OS. Paid deliveries are read from message_log instead.
  delivered_at timestamptz,
  read_at timestamptz,
  -- "Resend to failed": when it was asked for, the message_log batch it goes in, and when that batch was handed to the
  -- gateway (claimed once, so a retried job never sends it twice).
  resent_at timestamptz,
  resend_batch uuid,
  resend_dispatched_at timestamptz,
  -- Its first paid message was claimed for a batch (once per recipient), and that batch came back from the gateway.
  -- A circular settles only when no claimed batch is still with the gateway (another run may be sending it). A run that
  -- crashed between the two leaves its claims open: the circular then counts as settled an hour after it was first
  -- dispatched (server/src/circulars/store.ts SETTLE_STALE_MS), and those recipients count as failed.
  paid_dispatched_at timestamptz,
  paid_handed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, circular_id) REFERENCES circulars (school_id, id),
  CHECK ((resent_at IS NULL) = (resend_batch IS NULL)),
  CHECK (resend_dispatched_at IS NULL OR resend_batch IS NOT NULL),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  -- A parent row is a guardian; a number may be one (a guardian's own number on a custom list); staff never are.
  CHECK (kind <> 'parent' OR guardian_id IS NOT NULL),
  CHECK (kind <> 'staff' OR guardian_id IS NULL),
  CHECK ((kind = 'staff') = (staff_id IS NOT NULL)),
  CHECK ((kind = 'number') = (phone IS NOT NULL))
);
-- One copy per person per circular. Each leads with school_id and serves the circular foreign key or a person's inbox.
CREATE UNIQUE INDEX circular_recipients_guardian_idx ON circular_recipients (school_id, circular_id, guardian_id)
  WHERE guardian_id IS NOT NULL;
CREATE UNIQUE INDEX circular_recipients_staff_idx ON circular_recipients (school_id, circular_id, staff_id)
  WHERE staff_id IS NOT NULL;
CREATE UNIQUE INDEX circular_recipients_phone_idx ON circular_recipients (school_id, circular_id, phone)
  WHERE phone IS NOT NULL;
CREATE INDEX circular_recipients_circular_idx ON circular_recipients (school_id, circular_id);
-- A person's inbox: their guardian records (a parent) or staff record.
CREATE INDEX circular_recipients_inbox_guardian_idx ON circular_recipients (school_id, guardian_id, circular_id)
  WHERE guardian_id IS NOT NULL;
CREATE INDEX circular_recipients_inbox_staff_idx ON circular_recipients (school_id, staff_id, circular_id)
  WHERE staff_id IS NOT NULL;

-- ── 3. Calendar events ──────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE calendar_events (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  title text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 120),
  -- shared/circulars.ts CALENDAR_EVENT_TYPES without 'holiday' (holidays live in the holiday list).
  event_type text NOT NULL CHECK (event_type IN ('exam', 'ptm', 'event', 'fee_due')),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  audience text NOT NULL CHECK (btrim(audience) <> '' AND length(audience) <= 60),
  -- Added in the console by this account (null: seeded).
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CHECK (ends_on >= starts_on AND ends_on - starts_on <= 60)
);
CREATE INDEX calendar_events_date_idx ON calendar_events (school_id, starts_on);

-- ── updated_at, isolation, grants ───────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER circulars_updated_at BEFORE UPDATE ON circulars FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER calendar_events_updated_at BEFORE UPDATE ON calendar_events
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation('circulars');
SELECT enable_school_isolation('circular_recipients');
SELECT enable_school_isolation('calendar_events', ARRAY['select', 'insert', 'delete']);

GRANT SELECT, INSERT, DELETE ON circulars, circular_recipients, calendar_events TO app_user;
-- What changes after a circular is written: sending it (or cancelling a scheduled one), the dispatch claim, a resend
-- and its batch. The text, audience and attachment never change.
GRANT UPDATE (status, sent_at, dispatched_at, dispatch_settled_at, resent_at, resend_settled_at, batch_ids)
  ON circulars TO app_user;
-- A recipient is opened (read_at), or resent to (its batch and claim, and the number it went to).
GRANT UPDATE (read_at, resent_at, resend_batch, resend_dispatched_at, paid_dispatched_at, paid_handed_at, recipient_hash,
               channel)
  ON circular_recipients TO app_user;
GRANT SELECT ON circulars, circular_recipients, calendar_events TO platform_app;

-- ── 4. Holidays and templates the console writes ────────────────────────────────────────────────────────────────────

-- A holiday added in Communication → Calendar joins the one list (HR's, which attendance reads).
CREATE POLICY holidays_school_insert ON holidays FOR INSERT TO app_user
  WITH CHECK (school_id = (SELECT app_school_id()));
SELECT add_school_writable_policies('holidays'::regclass, ARRAY['insert']);
GRANT INSERT ON holidays TO app_user;

-- Communication → Templates: the title and the three bodies, by the school's admin or principal only.
CREATE POLICY message_templates_school_update ON message_templates FOR UPDATE TO app_user
  USING (school_id = (SELECT app_school_id())) WITH CHECK (school_id = (SELECT app_school_id()));
SELECT add_school_writable_policies('message_templates'::regclass, ARRAY['update']);
CREATE POLICY message_templates_manage_update ON message_templates AS RESTRICTIVE FOR UPDATE TO app_user
  USING ((SELECT app_may_manage_permissions())) WITH CHECK ((SELECT app_may_manage_permissions()));
GRANT UPDATE (title, bodies) ON message_templates TO app_user;
-- The seed loads the demo school's templates as app_user through RLS (no route inserts templates: onboarding writes a
-- new school's through create_school).
CREATE POLICY message_templates_school_insert ON message_templates FOR INSERT TO app_user
  WITH CHECK (school_id = (SELECT app_school_id()));
SELECT add_school_writable_policies('message_templates'::regclass, ARRAY['insert']);
GRANT INSERT ON message_templates TO app_user;

-- ── 5. notifications and message_log ────────────────────────────────────────────────────────────────────────────────

ALTER TABLE notifications DROP CONSTRAINT notifications_title_key_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_title_key_check
  CHECK (title_key IN ('notice.absent', 'notice.messagingCap', 'notice.circular')) NOT VALID;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_title_key_check;

ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
-- NOT VALID, then VALIDATE (as 0014 and 0016).
ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (
  purpose IN ('sign_in_code', 'reset_code', 'invite', 'test_message', 'substitution', 'absent_alert', 'circular')
) NOT VALID;
ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;

-- ── 6. The training sandbox's reset deletes circulars too ───────────────────────────────────────────────────────────
-- 0017's function, with the circulars and their recipients emptied before the guardians and staff they name (marked
-- below); everything else, the fees and their purge flag included, is unchanged. CREATE OR REPLACE keeps the owner and
-- the grants; the search_path setting is set again below.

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

  -- Fees (0017) refer to the students, the import batches and the year: the ledger first, deleted wholesale under the
  -- documented bypass (this is a training sandbox, whose fee data is not real money), then what it refers to.
  PERFORM set_config('app.ledger_purge', p_school_id::text, true);
  DELETE FROM ledger_entries WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('ledger_entries', n);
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
