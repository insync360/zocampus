-- 0019: the fee counter, gapless receipts and day-end (Prompt 17; PRD FEE-2, FEE-3, FEE-4, FEE-5).
-- Forward-only: never edit this file once merged; add a new numbered migration instead. (Numbered by the main session
-- at merge: 0018 is the circulars branch's.)
--
-- 1. fee_payments: one row per payment taken (the counter now; online payments, Prompt 19, add their channel). The
--    mode, the reference and bank a cheque, DD, UPI or card payment carries, the remarks, who took it and the IST day.
--    The request's Idempotency-Key is kept on the row (unique per school), so a retry after the key store has forgotten
--    the key still finds the first payment instead of taking the money twice.
-- 2. ledger_entries gets the 'payment' type: a payment's share of one due (an instalment, or the brought-forward
--    balance), negative, naming the payment (same account: a composite foreign key). A payment is split over the
--    oldest dues first when it is taken (shared/fee-ledger.ts allocatePayment); one entry per part. Reversals may now
--    cancel a payment entry (a cancelled receipt).
-- 3. fee_receipts: the receipt of a payment, numbered from the school's series for the financial year (April–March)
--    the payment's day falls in: AY26-0001 ... The number is taken from number_series (0008: one row per school, kind
--    and financial year, "the next number to give") under SELECT ... FOR UPDATE inside the payment's own transaction,
--    so numbers are gapless and never repeat: a collection that fails rolls back its increment with everything else.
--    The receipt keeps what it said when issued (its lines, the balance after it).
-- 4. fee_receipt_cancellations: cancelling a receipt is a new row (who, why, when), never a change to the receipt:
--    the receipt stays, shown as cancelled, and its number is never given again. The reversal entries go to the
--    ledger in the same transaction, so the account's balance is restored.
-- 5. day_closings: the counter's day closed, one row per school per day, with the day's totals frozen (by mode,
--    expected cash, cheques and DDs to deposit, digital). Its existence locks the counter for that day: no more
--    collections. The deposit slip is the closing's (DS-YYMMDD).
-- 6. bank_deposits: money paid into the bank, each matched to the closing it deposits.
--
-- No state is ever updated. Every change of state (cancelled, closed, deposited, a cheque deposited and in clearing)
-- is a row appended to its own table, so all five tables are append-only exactly as the ledger is (0017's pattern):
-- statement-level triggers refuse UPDATE and TRUNCATE, a row-level trigger refuses DELETE outside 0017's documented
-- purge bypass (demo, training sandbox, draft school), all ENABLE ALWAYS, and app_user has no UPDATE grant on them.
--
-- 7. number_series, the one counter that does change: app_user gets UPDATE (next_value) only, and a trigger (ENABLE
--    ALWAYS) lets a row move only one step forward (next_value + 1, nothing else changed), so no role can rewind a
--    series and reissue a number, or skip numbers. app_user may INSERT a series row (the first receipt of a new
--    financial year opens its series at 1); a restrictive policy keeps a series that starts anywhere but 1 to the demo,
--    a sandbox or a draft school (continuing a series loaded with the school's records). Never deleted (0011): a reset
--    leaves the counters alone.
-- 8. reset_training_sandbox (as 0018 left it: 0017's fees plus the circulars) also deletes the sandbox's payments,
--    receipts, cancellations, closings and deposits, right after the ledger, under the same purge bypass.
SET LOCAL ROLE migrator;

-- ── 1. Payments ─────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE fee_payments (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  account_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 1000000000),
  mode text NOT NULL CHECK (mode IN ('cash', 'cheque', 'dd', 'upi', 'card', 'netbanking')),
  channel text NOT NULL CHECK (channel IN ('counter', 'online')),
  -- Cheque or DD number, UPI transaction id, card approval code.
  reference text CHECK (reference IS NULL OR (btrim(reference) <> '' AND length(reference) <= 30)),
  bank text CHECK (bank IS NULL OR (btrim(bank) <> '' AND length(bank) <= 40)),
  remarks text CHECK (remarks IS NULL OR (btrim(remarks) <> '' AND length(remarks) <= 200)),
  -- The day it was taken, in India: the day-end it belongs to and the financial year that numbers its receipt.
  paid_on date NOT NULL,
  collected_at timestamptz NOT NULL,
  collected_by uuid,
  collected_by_name text NOT NULL CHECK (btrim(collected_by_name) <> '' AND length(collected_by_name) <= 200),
  -- The request's Idempotency-Key (a UUID): one payment per key.
  idempotency_key uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- The ledger's payment entries name the payment and its account.
  UNIQUE (school_id, id, account_id),
  CONSTRAINT fee_payments_one_per_key UNIQUE (school_id, idempotency_key),
  FOREIGN KEY (school_id, account_id) REFERENCES fee_accounts (school_id, id),
  -- The counter takes cash, cheques, DDs, UPI and cards.
  CHECK (channel <> 'counter' OR mode IN ('cash', 'cheque', 'dd', 'upi', 'card')),
  -- What each mode carries (shared/fee-counter.ts COUNTER_MODE_NEEDS).
  CHECK (mode NOT IN ('cheque', 'dd') OR (reference IS NOT NULL AND bank IS NOT NULL)),
  CHECK (channel <> 'counter' OR mode NOT IN ('upi', 'card') OR reference IS NOT NULL),
  CHECK (bank IS NULL OR mode IN ('cheque', 'dd')),
  CHECK (channel <> 'counter' OR mode <> 'cash' OR reference IS NULL)
);
CREATE INDEX fee_payments_account_idx ON fee_payments (school_id, account_id);
-- A day's payments (day-end, the counter's "Today's receipts").
CREATE INDEX fee_payments_day_idx ON fee_payments (school_id, paid_on);

-- ── 2. The ledger's payment entries ─────────────────────────────────────────────────────────────────────────────────

ALTER TABLE ledger_entries ADD COLUMN payment_id uuid;
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_entry_type_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_entry_type_check
  CHECK (entry_type IN ('charge', 'concession', 'opening_balance', 'imported_payment', 'payment', 'reversal'));
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_reversed_entry_type_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_reversed_entry_type_check
  CHECK (reversed_entry_type IN ('charge', 'concession', 'opening_balance', 'imported_payment', 'payment'));
ALTER TABLE ledger_entries
  -- A payment entry pays (part of) one due: negative, naming its payment (of the same account).
  ADD CONSTRAINT ledger_entries_payment_shape CHECK (entry_type <> 'payment' OR (amount_paise < 0 AND payment_id IS NOT NULL)),
  ADD CONSTRAINT ledger_entries_payment_only CHECK (payment_id IS NULL OR entry_type = 'payment'),
  ADD CONSTRAINT ledger_entries_payment_fk FOREIGN KEY (school_id, payment_id, account_id)
    REFERENCES fee_payments (school_id, id, account_id);
CREATE INDEX ledger_entries_payment_idx ON ledger_entries (school_id, payment_id, account_id);

-- ── 3. Receipts ─────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE fee_receipts (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  payment_id uuid NOT NULL,
  -- "2026-27": the series (number_series.financial_year) it was numbered from.
  financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  -- As printed: the school's format (schools.number_formats.receipt) with the year and the number.
  receipt_no text NOT NULL CHECK (btrim(receipt_no) <> '' AND length(receipt_no) <= 40),
  issued_on date NOT NULL,
  -- What it paid, as issued: [{ "label": "Term 3", "amountPaise": 2000000 }, ...].
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) BETWEEN 1 AND 20),
  head text NOT NULL CHECK (btrim(head) <> '' AND length(head) <= 200),
  -- Still owed on the account right after it.
  balance_after_paise bigint NOT NULL CHECK (balance_after_paise BETWEEN 0 AND 1000000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One receipt per payment; also the index for the payment foreign key.
  CONSTRAINT fee_receipts_one_per_payment UNIQUE (school_id, payment_id),
  -- A number is given once in its series, and once as printed within the year (a school's format may leave the year
  -- out, "R-{SEQ4}": the series starts again at 1 each April, so the printed number repeats across years).
  CONSTRAINT fee_receipts_one_per_number UNIQUE (school_id, financial_year, seq),
  CONSTRAINT fee_receipts_one_per_receipt_no UNIQUE (school_id, financial_year, receipt_no),
  FOREIGN KEY (school_id, payment_id) REFERENCES fee_payments (school_id, id)
);
CREATE INDEX fee_receipts_day_idx ON fee_receipts (school_id, issued_on);

-- ── 4. Cancellations ────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE fee_receipt_cancellations (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  receipt_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) >= 5 AND length(reason) <= 500),
  cancelled_on date NOT NULL,
  cancelled_at timestamptz NOT NULL,
  cancelled_by uuid,
  cancelled_by_name text NOT NULL CHECK (btrim(cancelled_by_name) <> '' AND length(cancelled_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- A receipt is cancelled once; also the index for the receipt foreign key.
  CONSTRAINT fee_receipt_cancellations_once UNIQUE (school_id, receipt_id),
  FOREIGN KEY (school_id, receipt_id) REFERENCES fee_receipts (school_id, id)
);

-- ── 5. Day closings ─────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE day_closings (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  closed_on date NOT NULL,
  closed_at timestamptz NOT NULL,
  closed_by uuid,
  closed_by_name text NOT NULL CHECK (btrim(closed_by_name) <> '' AND length(closed_by_name) <= 200),
  slip_no text NOT NULL CHECK (btrim(slip_no) <> '' AND length(slip_no) <= 40),
  -- The day's totals, frozen at closing (cancelled receipts don't count).
  receipt_count integer NOT NULL CHECK (receipt_count >= 0),
  total_paise bigint NOT NULL CHECK (total_paise >= 0),
  cash_paise bigint NOT NULL CHECK (cash_paise >= 0),
  cash_count integer NOT NULL CHECK (cash_count >= 0),
  instruments_paise bigint NOT NULL CHECK (instruments_paise >= 0),
  instrument_count integer NOT NULL CHECK (instrument_count >= 0),
  digital_paise bigint NOT NULL CHECK (digital_paise >= 0),
  -- [{ "mode": "cash", "count": 3, "amountPaise": 4500000 }, ...]
  by_mode jsonb NOT NULL CHECK (jsonb_typeof(by_mode) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One closing per day: its existence locks the counter for the day.
  CONSTRAINT day_closings_one_per_day UNIQUE (school_id, closed_on),
  CHECK (total_paise = cash_paise + instruments_paise + digital_paise)
);

-- ── 6. Bank deposits ────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE bank_deposits (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  closing_id uuid NOT NULL,
  deposited_on date NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 1000000000),
  -- The bank's slip or challan number.
  reference text NOT NULL CHECK (btrim(reference) <> '' AND length(reference) <= 40),
  note text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 200)),
  recorded_by uuid,
  recorded_by_name text NOT NULL CHECK (btrim(recorded_by_name) <> '' AND length(recorded_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, closing_id) REFERENCES day_closings (school_id, id)
);
CREATE INDEX bank_deposits_closing_idx ON bank_deposits (school_id, closing_id);

-- ── Append-only, as the ledger (0017) ───────────────────────────────────────────────────────────────────────────────

CREATE FUNCTION fee_records_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation', HINT = 'Record a new row (a cancellation, a closing, a deposit) instead.';
END
$$;
REVOKE ALL ON FUNCTION fee_records_append_only() FROM PUBLIC;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'fee_payments', 'fee_receipts', 'fee_receipt_cancellations', 'day_closings', 'bank_deposits'
  ] LOOP
    -- UPDATE and TRUNCATE: statement-level, so they refuse even when the statement matches no rows.
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION fee_records_append_only()',
      t || '_no_update', t
    );
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION fee_records_append_only()',
      t || '_no_truncate', t
    );
    -- DELETE: 0017's guard (the purge bypass for the demo, a sandbox or a draft school only).
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION fee_records_guard_delete()', t || '_no_delete', t
    );
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_update');
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_delete');
  END LOOP;
END
$$;

SELECT enable_school_isolation('fee_payments', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('fee_receipts', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('fee_receipt_cancellations', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('day_closings', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('bank_deposits', ARRAY['select', 'insert', 'delete']);

-- Written once, never updated. DELETE is for the seed's --reset and the demo reset only (the guard refuses it for
-- every school whose fee data is real money).
GRANT SELECT, INSERT, DELETE ON fee_payments, fee_receipts, fee_receipt_cancellations, day_closings, bank_deposits
  TO app_user;
GRANT SELECT ON fee_payments, fee_receipts, fee_receipt_cancellations, day_closings, bank_deposits TO platform_app;

-- ── 7. The receipt counter ──────────────────────────────────────────────────────────────────────────────────────────
-- The counter takes the series row FOR UPDATE (which needs an UPDATE grant) and moves it one step. The grant is one
-- column; the trigger below is what makes it safe: a series only ever moves forward by exactly one, for every role.

CREATE FUNCTION number_series_one_step() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.next_value IS DISTINCT FROM OLD.next_value + 1
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.school_id IS DISTINCT FROM OLD.school_id
     OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.financial_year IS DISTINCT FROM OLD.financial_year THEN
    RAISE EXCEPTION 'number_series only moves forward one number at a time'
      USING ERRCODE = 'restrict_violation', HINT = 'A number once given is never given again, and none is skipped.';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION number_series_one_step() FROM PUBLIC;
CREATE TRIGGER number_series_one_step BEFORE UPDATE ON number_series
  FOR EACH ROW EXECUTE FUNCTION number_series_one_step();
ALTER TABLE number_series ENABLE ALWAYS TRIGGER number_series_one_step;

-- 0008 gave app_user SELECT only (and a select policy). The counter's writes, for its own school, while it is
-- writable (not suspended or offboarded).
CREATE POLICY number_series_school_insert ON number_series FOR INSERT TO app_user
  WITH CHECK (school_id = (SELECT app_school_id()));
CREATE POLICY number_series_school_update ON number_series FOR UPDATE TO app_user
  USING (school_id = (SELECT app_school_id())) WITH CHECK (school_id = (SELECT app_school_id()));
SELECT add_school_writable_policies('number_series', ARRAY['insert', 'update']);
-- A series app_user opens starts at 1 (the first receipt of a new financial year). One continued from a school's
-- records starts where they left off: only for schools whose money isn't real (the demo, a sandbox) or while
-- onboarding (a draft school; create_school writes onboarding's series itself).
CREATE POLICY number_series_starts_at_one ON number_series AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (
    next_value = 1
    OR EXISTS (
      SELECT 1 FROM schools s
       WHERE s.id = number_series.school_id AND (s.is_demo OR s.is_training OR s.lifecycle_state = 'draft')
    )
  );
GRANT INSERT ON number_series TO app_user;
GRANT UPDATE (next_value) ON number_series TO app_user;

-- ── 8. The training sandbox's reset deletes the counter's records too ───────────────────────────────────────────────
-- 0018's function unchanged, plus the receipts' cancellations, the receipts, the deposits, the closings and the payments
-- deleted after the ledger (which names the payments) and before the accounts (which the payments name).
-- number_series stays.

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
  -- The counter's records (0019), under the same purge: what the ledger names, before the accounts they name.
  DELETE FROM fee_receipt_cancellations WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_receipt_cancellations', n);
  DELETE FROM fee_receipts WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_receipts', n);
  DELETE FROM bank_deposits WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('bank_deposits', n);
  DELETE FROM day_closings WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('day_closings', n);
  DELETE FROM fee_payments WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_payments', n);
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
