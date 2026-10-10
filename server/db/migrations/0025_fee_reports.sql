-- 0025: fee reminders (Prompt 20; PRD FEE-9). Reports, defaulters and exports add nothing here: every figure they show
-- is read from the ledger when it is asked for.
-- Forward-only: never edit this file once merged; add a new numbered migration instead. Numbered 0025 on its branch
-- (0023 is exams'; 0024 is online payments').
--
-- 1. fee_reminder_runs: one row per "Send reminders" that reminded anybody: the day (the server's IST date), whether
--    paid channels (WhatsApp, SMS) were asked for, the message_log batch its messages are logged in, the billed estimate
--    shown before it was sent, who sent it, and when its messages were handed to the message gateway (claimed once:
--    dispatched_at) and finished (settled_at). How many accounts it reminded is counted from fee_reminders.
-- 2. fee_reminders: one row per account and due a run reminded about, on a day. A unique key on (account, due, day)
--    is the guard: a reminder is never sent twice for the same instalment on the same day, whoever asks and however
--    many requests race. due_key is the instalment's id (its late fees go with it), or 'brought_forward' (a balance
--    from before School OS) or 'refund' (a refund owed again). channel is how the family's reminder was planned
--    beyond the app: 'whatsapp' or 'sms' (one paid message per family phone), or 'app' (the bell and its push only).
--    Not financial records: nothing here is money. Only the day, the due and the channel are kept; the amount a
--    reminder named is read from the ledger when it is sent, never stored.
-- 3. notifications.title_key gains 'notice.feeReminder' (a guardian's bell item and push); message_log.purpose gains
--    'fee_reminder' (shared/uat.ts MESSAGE_PURPOSES); platform_message_templates.key gains 'fee_reminder', with its
--    three language rows (ids empty until the template is registered with DLT and Meta). Each keeps every earlier
--    value (0024's 'notice.feePaid', 'notice.feePaymentFailed', 'notice.feePaymentHeld' and 'fee_payment' included), and a guard stops this migration if a migration merged before it added a value this list doesn't have.
-- 4. reset_training_sandbox: 0024's function, plus the sandbox's reminders and their runs, deleted inside the fee
--    purge before the accounts and instalments they name.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys, an index for each foreign key,
-- forced RLS through enable_school_isolation, explicit grants. app_user gets DELETE only for the seed's --reset and the
-- demo reset (as app_user, through RLS); no route deletes a reminder.
SET LOCAL ROLE migrator;

-- ── 1. Reminder runs ────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE fee_reminder_runs (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  -- The server's IST date when it was sent.
  sent_on date NOT NULL,
  -- WhatsApp or SMS were asked for too (push and in-app always go).
  paid boolean NOT NULL,
  -- The message_log batch of its paid messages.
  batch_id uuid NOT NULL,
  -- The billed estimate shown before sending (what was really billed is message_log's).
  estimated_paise bigint NOT NULL CHECK (estimated_paise BETWEEN 0 AND 1000000000),
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL,
  -- Its messages handed to the gateway: claimed once, so a retried job never sends twice.
  dispatched_at timestamptz,
  settled_at timestamptz,
  UNIQUE (school_id, id)
);
CREATE INDEX fee_reminder_runs_day_idx ON fee_reminder_runs (school_id, sent_on);

-- ── 2. Reminders ────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE fee_reminders (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  run_id uuid NOT NULL,
  account_id uuid NOT NULL,
  due_key text NOT NULL CHECK (
    due_key IN ('brought_forward', 'refund')
    OR due_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  instalment_id uuid,
  sent_on date NOT NULL,
  channel text NOT NULL CHECK (channel IN ('app', 'whatsapp', 'sms')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- Never twice for the same instalment on the same day. Leads with school_id; also the index for the account key.
  CONSTRAINT fee_reminders_once_a_day UNIQUE (school_id, account_id, due_key, sent_on),
  FOREIGN KEY (school_id, run_id) REFERENCES fee_reminder_runs (school_id, id),
  FOREIGN KEY (school_id, account_id) REFERENCES fee_accounts (school_id, id),
  FOREIGN KEY (school_id, instalment_id) REFERENCES instalments (school_id, id),
  -- An instalment's reminder names it, and its key is that id; the other two name none.
  CHECK ((instalment_id IS NULL) = (due_key IN ('brought_forward', 'refund'))),
  CHECK (instalment_id IS NULL OR due_key = instalment_id::text)
);
CREATE INDEX fee_reminders_run_idx ON fee_reminders (school_id, run_id);
CREATE INDEX fee_reminders_instalment_idx ON fee_reminders (school_id, instalment_id);
-- The defaulters list's "last reminder" per account.
CREATE INDEX fee_reminders_latest_idx ON fee_reminders (school_id, account_id, sent_on DESC);

SELECT enable_school_isolation('fee_reminder_runs');
SELECT enable_school_isolation('fee_reminders', ARRAY['select', 'insert', 'delete']);

GRANT SELECT, INSERT, DELETE ON fee_reminder_runs, fee_reminders TO app_user;
-- The dispatch claims a run once and marks it finished; nothing else about a run ever changes.
GRANT UPDATE (dispatched_at, settled_at) ON fee_reminder_runs TO app_user;
GRANT SELECT ON fee_reminder_runs, fee_reminders TO platform_app;

-- ── 3. notifications, message_log and the platform's templates ──────────────────────────────────────────────────────
-- Each list below is the one before it plus this migration's value. The guard reads the constraint as it stands and
-- stops the migration if it holds a value the new list lacks (a migration merged in between added one): widen the
-- list here to keep it, never drop it.

DO $$
DECLARE
  c record;
  v text;
BEGIN
  FOR c IN
    SELECT * FROM (VALUES
      ('notifications', 'notifications_title_key_check',
       ARRAY['notice.absent', 'notice.messagingCap', 'notice.circular', 'notice.message', 'notice.homework',
             'notice.syllabusNudge', 'notice.feePaid', 'notice.feePaymentFailed', 'notice.feePaymentHeld',
                       'notice.feeReminder']),
      ('message_log', 'message_log_purpose_check',
       ARRAY['sign_in_code', 'reset_code', 'invite', 'test_message', 'substitution', 'absent_alert', 'circular',
             'message', 'homework', 'syllabus_nudge', 'fee_payment', 'fee_reminder']),
      ('platform_message_templates', 'platform_message_templates_key_check',
       ARRAY['otp', 'absent_alert', 'circular', 'test_message', 'fee_reminder'])
    ) AS t(tbl, con, vals)
  LOOP
    FOR v IN
      SELECT m[1]
        FROM pg_constraint k,
             LATERAL regexp_matches(pg_get_constraintdef(k.oid), '''([^'']+)''', 'g') AS m
       WHERE k.conname = c.con AND k.conrelid = to_regclass(c.tbl)
    LOOP
      IF NOT (v = ANY (c.vals)) THEN
        RAISE EXCEPTION '0025: % already allows "%", which this migration''s list would drop. Add it to the list.',
          c.con, v;
      END IF;
    END LOOP;
  END LOOP;
END
$$;

ALTER TABLE notifications DROP CONSTRAINT notifications_title_key_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_title_key_check
  CHECK (title_key IN ('notice.absent', 'notice.messagingCap', 'notice.circular', 'notice.message', 'notice.homework',
                       'notice.syllabusNudge', 'notice.feePaid', 'notice.feePaymentFailed', 'notice.feePaymentHeld',
                       'notice.feeReminder')) NOT VALID;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_title_key_check;

ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (
  purpose IN ('sign_in_code', 'reset_code', 'invite', 'test_message', 'substitution', 'absent_alert', 'circular',
              'message', 'homework', 'syllabus_nudge', 'fee_payment', 'fee_reminder')
) NOT VALID;
ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;

ALTER TABLE platform_message_templates DROP CONSTRAINT platform_message_templates_key_check;
ALTER TABLE platform_message_templates ADD CONSTRAINT platform_message_templates_key_check
  CHECK (key IN ('otp', 'absent_alert', 'circular', 'test_message', 'fee_reminder'));

-- One message per family: the children it is about, the total overdue, and where to pay. The Hindi and Kannada are
-- machine-written and need a native speaker's review before they are registered (CLAUDE.md). Kannada never puts a
-- case ending straight after a placeholder, so the names come after a colon.
INSERT INTO platform_message_templates (id, key, language, body, variables) VALUES
  (gen_random_uuid(), 'fee_reminder', 'en',
   '{school}: school fees of {amount} for {students} are overdue. Please pay in the app or at the school office: {link}',
   '{school,amount,students,link}'),
  (gen_random_uuid(), 'fee_reminder', 'hi',
   '{school}: {students} की {amount} की स्कूल फ़ीस बकाया है। कृपया ऐप में या स्कूल कार्यालय में भुगतान करें: {link}',
   '{school,students,amount,link}'),
  (gen_random_uuid(), 'fee_reminder', 'kn',
   '{school}: ಶಾಲಾ ಶುಲ್ಕ {amount} ಬಾಕಿ ಇದೆ: {students}. ದಯವಿಟ್ಟು ಆ್ಯಪ್‌ನಲ್ಲಿ ಅಥವಾ ಶಾಲಾ ಕಚೇರಿಯಲ್ಲಿ ಪಾವತಿಸಿ: {link}',
   '{school,amount,students,link}');

-- ── 4. The training sandbox's reset deletes reminders too ───────────────────────────────────────────────────────────
-- 0024's function, with the reminders and their runs emptied inside the fee purge, before the accounts and instalments
-- they name (marked 0025 below); everything else is unchanged. CREATE OR REPLACE keeps the owner and the grants; the
-- search_path setting is set again below.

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

  -- 0023: marks (they name the students deleted below), then their papers and exams (the sections, subjects and staff);
  -- last year's marks name the students and subjects.
  DELETE FROM marks WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('marks', n);
  DELETE FROM exam_papers WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('exam_papers', n);
  DELETE FROM exams WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('exams', n);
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
