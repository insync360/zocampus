-- 0022: concessions, late fees, refunds and credits (Prompt 18; PRD FEE-6, FEE-7).
-- Forward-only: never edit this file once merged; add a new numbered migration instead. Numbered 0022 on its branch
-- (0021 is homework's).
--
-- 1. concession_requests: a request for a concession on a student's account this year, naming the rule version asked
--    for, the amount (worked out from the rule, or asked for under a discretionary rule) and why. The request's
--    Idempotency-Key is kept on the row (unique per school), as on fee_payments.
-- 2. concession_decisions: approving or rejecting a request is a row of its own, once per request (a unique key):
--    who, when, a note, and for an approval what came off the account (applied_paise: never more than was unpaid).
--    The approval's concession entries go to the ledger in the same transaction, one per instalment, the latest
--    unpaid instalment first (shared/fee-adjustments.ts allocateConcession), each naming the request (a composite key:
--    the same account).
-- 3. late_fee_rules: the school's late-fee rule for a year, versioned like concession_rules (a change is a new
--    version): a fixed amount or a percentage of what is still owed, per day or per week, after grace days, up to a cap
--    per instalment, on or off, from the day it took effect. The daily job (src/fees/late-fees.ts) writes 'late_fee'
--    ledger entries naming the version and the period they are for; a unique key on (account, instalment, period)
--    means a period is never charged twice, whatever runs twice.
-- 4. fee_refunds: money handed back to a family, asked for against the receipt it came in on (the receipt, its payment
--    and its account tied together by composite keys), with the amount, how it is handed back and why. Covers cash,
--    UPI and card handed back after the day was closed (a receipt can no longer be cancelled then: 0019). The request's
--    Idempotency-Key is kept on the row.
-- 5. fee_refund_decisions: approving or rejecting a refund, once per refund. An approval writes one 'refund' ledger
--    entry (positive: what the family was given back is owed again or comes out of their credit), naming the refund.
-- 6. ledger_entries gets the 'late_fee' and 'refund' types (and reversals may cancel them), and the columns naming a
--    concession's request, a late fee's rule and period, and a refund.
-- 7. fee_payments gets who paid: payer_guardian_id (one of the student's guardians, checked by the API) and the name as
--    it was then. Two guardians may each pay part of one instalment; the account shows each payer's share.
-- 8. fee_receipts.balance_after_paise may be negative: a payment beyond what is owed is held as credit (an advance;
--    the counter no longer refuses it), so the balance after it is a credit.
-- 9. late_fee_schools(): SECURITY DEFINER, app_user only (on the leak suite's allowlist): the ids of the schools whose
--    current year has an active late-fee rule and that bill (setup, UAT, handover, live; never draft, suspended or
--    offboarded). Ids only, for the daily job, which then works each school in its own withSchool transaction.
--
-- Every new table is a financial record and append-only exactly as 0017's and 0019's are: statement-level triggers
-- refuse UPDATE and TRUNCATE, 0017's row-level guard refuses DELETE outside the documented purge bypass (the demo, a
-- training sandbox, a draft school), all ENABLE ALWAYS; app_user has SELECT, INSERT and DELETE (for the resets) only.
-- Forced RLS through enable_school_isolation, a school_id-leading index for every foreign key, explicit grants.
--
-- 10. reset_training_sandbox: 0021's function (fees, circulars, the counter's records, threads, homework, syllabus),
--     plus this migration's tables deleted right after the ledger (which names them) and before the receipts, payments,
--     accounts, rules and the year they name, under the same purge.
SET LOCAL ROLE migrator;

-- ── 1–2. Concession requests and decisions ─────────────────────────────────────────────────────────────────────────

CREATE TABLE concession_requests (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  account_id uuid NOT NULL,
  -- The rule version asked for.
  rule_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 1000000000),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 5 AND length(reason) <= 500),
  requested_on date NOT NULL,
  requested_at timestamptz NOT NULL,
  requested_by uuid,
  requested_by_name text NOT NULL CHECK (btrim(requested_by_name) <> '' AND length(requested_by_name) <= 200),
  idempotency_key uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- The ledger's concession entries name the request of the same account.
  UNIQUE (school_id, id, account_id),
  CONSTRAINT concession_requests_one_per_key UNIQUE (school_id, idempotency_key),
  FOREIGN KEY (school_id, account_id) REFERENCES fee_accounts (school_id, id),
  FOREIGN KEY (school_id, rule_id) REFERENCES concession_rules (school_id, id)
);
CREATE INDEX concession_requests_account_idx ON concession_requests (school_id, account_id);
CREATE INDEX concession_requests_rule_idx ON concession_requests (school_id, rule_id);

CREATE TABLE concession_decisions (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  request_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  -- Approved: what came off the account (the request's amount, or less when less was unpaid).
  applied_paise bigint CHECK (applied_paise BETWEEN 1 AND 1000000000),
  note text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 300)),
  decided_on date NOT NULL,
  decided_at timestamptz NOT NULL,
  decided_by uuid,
  decided_by_name text NOT NULL CHECK (btrim(decided_by_name) <> '' AND length(decided_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- A request is decided once; also the index for the request foreign key.
  CONSTRAINT concession_decisions_once UNIQUE (school_id, request_id),
  FOREIGN KEY (school_id, request_id) REFERENCES concession_requests (school_id, id),
  CHECK ((decision = 'approved') = (applied_paise IS NOT NULL))
);

-- ── 3. Late-fee rules (versioned per year) ──────────────────────────────────────────────────────────────────────────

CREATE TABLE late_fee_rules (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 100000),
  kind text NOT NULL CHECK (kind IN ('fixed', 'percent')),
  -- fixed: paise per period; percent: basis points (100 = 1%) of what is still owed on the instalment, per period.
  amount_paise bigint CHECK (amount_paise BETWEEN 1 AND 1000000000),
  percent_bp integer CHECK (percent_bp BETWEEN 1 AND 10000),
  per text NOT NULL CHECK (per IN ('day', 'week')),
  grace_days integer NOT NULL CHECK (grace_days BETWEEN 0 AND 365),
  -- The most one instalment's late fees may add up to; null: no cap.
  cap_paise bigint CHECK (cap_paise BETWEEN 1 AND 1000000000),
  active boolean NOT NULL,
  -- No period before this day is charged under this version.
  effective_from date NOT NULL,
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One row per version. Leads with school_id; also the index for the year foreign key.
  CONSTRAINT late_fee_rules_one_version UNIQUE (school_id, academic_year_id, version),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  CHECK ((kind = 'fixed') = (amount_paise IS NOT NULL)),
  CHECK ((kind = 'percent') = (percent_bp IS NOT NULL))
);

-- ── 4–5. Refunds and their decisions ────────────────────────────────────────────────────────────────────────────────

-- A refund names its receipt and the receipt's payment, and the payment's account (composite keys tie them).
ALTER TABLE fee_receipts ADD CONSTRAINT fee_receipts_payment_key UNIQUE (school_id, id, payment_id);

CREATE TABLE fee_refunds (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  account_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 1000000000),
  -- How the money is handed back.
  mode text NOT NULL CHECK (mode IN ('cash', 'upi', 'card', 'cheque', 'netbanking')),
  reference text CHECK (reference IS NULL OR (btrim(reference) <> '' AND length(reference) <= 30)),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 5 AND length(reason) <= 500),
  requested_on date NOT NULL,
  requested_at timestamptz NOT NULL,
  requested_by uuid,
  requested_by_name text NOT NULL CHECK (btrim(requested_by_name) <> '' AND length(requested_by_name) <= 200),
  idempotency_key uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- The ledger's refund entry names the refund of the same account.
  UNIQUE (school_id, id, account_id),
  CONSTRAINT fee_refunds_one_per_key UNIQUE (school_id, idempotency_key),
  FOREIGN KEY (school_id, account_id) REFERENCES fee_accounts (school_id, id),
  FOREIGN KEY (school_id, receipt_id, payment_id) REFERENCES fee_receipts (school_id, id, payment_id),
  FOREIGN KEY (school_id, payment_id, account_id) REFERENCES fee_payments (school_id, id, account_id)
);
CREATE INDEX fee_refunds_account_idx ON fee_refunds (school_id, account_id);
CREATE INDEX fee_refunds_receipt_idx ON fee_refunds (school_id, receipt_id, payment_id);
CREATE INDEX fee_refunds_payment_idx ON fee_refunds (school_id, payment_id, account_id);

CREATE TABLE fee_refund_decisions (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  refund_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  note text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 300)),
  decided_on date NOT NULL,
  decided_at timestamptz NOT NULL,
  decided_by uuid,
  decided_by_name text NOT NULL CHECK (btrim(decided_by_name) <> '' AND length(decided_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- A refund is decided once; also the index for the refund foreign key.
  CONSTRAINT fee_refund_decisions_once UNIQUE (school_id, refund_id),
  FOREIGN KEY (school_id, refund_id) REFERENCES fee_refunds (school_id, id)
);

-- ── 6. The ledger's new entries ─────────────────────────────────────────────────────────────────────────────────────

ALTER TABLE ledger_entries
  ADD COLUMN concession_request_id uuid,
  ADD COLUMN late_fee_rule_id uuid,
  ADD COLUMN late_fee_period date,
  ADD COLUMN refund_id uuid;
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_entry_type_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_entry_type_check
  CHECK (entry_type IN ('charge', 'concession', 'opening_balance', 'imported_payment', 'payment', 'late_fee', 'refund',
                        'reversal'));
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_reversed_entry_type_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_reversed_entry_type_check
  CHECK (reversed_entry_type IN ('charge', 'concession', 'opening_balance', 'imported_payment', 'payment', 'late_fee',
                                 'refund'));
ALTER TABLE ledger_entries
  -- A concession approved from a request names it (generation-time concessions name none).
  ADD CONSTRAINT ledger_entries_request_only CHECK (concession_request_id IS NULL OR entry_type = 'concession'),
  ADD CONSTRAINT ledger_entries_request_fk FOREIGN KEY (school_id, concession_request_id, account_id)
    REFERENCES concession_requests (school_id, id, account_id),
  -- A late fee: positive, on one instalment, for one period, naming its rule version.
  ADD CONSTRAINT ledger_entries_late_fee_shape CHECK (
    entry_type <> 'late_fee'
    OR (amount_paise > 0 AND instalment_id IS NOT NULL AND late_fee_rule_id IS NOT NULL AND late_fee_period IS NOT NULL)
  ),
  ADD CONSTRAINT ledger_entries_late_fee_only CHECK (
    (late_fee_rule_id IS NULL AND late_fee_period IS NULL) OR entry_type = 'late_fee'
  ),
  ADD CONSTRAINT ledger_entries_late_fee_rule_fk FOREIGN KEY (school_id, late_fee_rule_id)
    REFERENCES late_fee_rules (school_id, id),
  -- A refund: positive, naming its refund (of the same account), on no instalment.
  ADD CONSTRAINT ledger_entries_refund_shape CHECK (
    entry_type <> 'refund' OR (amount_paise > 0 AND refund_id IS NOT NULL AND instalment_id IS NULL)
  ),
  ADD CONSTRAINT ledger_entries_refund_only CHECK (refund_id IS NULL OR entry_type = 'refund'),
  ADD CONSTRAINT ledger_entries_refund_fk FOREIGN KEY (school_id, refund_id, account_id)
    REFERENCES fee_refunds (school_id, id, account_id);
-- Never twice for the same instalment and period (a waived late fee is reversed, and its period stays charged).
CREATE UNIQUE INDEX ledger_entries_late_fee_once ON ledger_entries (school_id, account_id, instalment_id, late_fee_period)
  WHERE entry_type = 'late_fee';
-- One ledger entry per approved refund.
CREATE UNIQUE INDEX ledger_entries_refund_once ON ledger_entries (school_id, refund_id) WHERE refund_id IS NOT NULL;
CREATE INDEX ledger_entries_request_idx ON ledger_entries (school_id, concession_request_id, account_id);
CREATE INDEX ledger_entries_late_fee_rule_idx ON ledger_entries (school_id, late_fee_rule_id);
CREATE INDEX ledger_entries_refund_idx ON ledger_entries (school_id, refund_id, account_id);

-- ── 7. Who paid ─────────────────────────────────────────────────────────────────────────────────────────────────────

ALTER TABLE fee_payments
  ADD COLUMN payer_guardian_id uuid,
  ADD COLUMN payer_name text CHECK (payer_name IS NULL OR (btrim(payer_name) <> '' AND length(payer_name) <= 200)),
  ADD CONSTRAINT fee_payments_payer_fk FOREIGN KEY (school_id, payer_guardian_id) REFERENCES guardians (school_id, id),
  ADD CONSTRAINT fee_payments_payer_named CHECK ((payer_guardian_id IS NULL) = (payer_name IS NULL));
CREATE INDEX fee_payments_payer_idx ON fee_payments (school_id, payer_guardian_id);

-- ── 8. A receipt's balance after it may be a credit ─────────────────────────────────────────────────────────────────

ALTER TABLE fee_receipts DROP CONSTRAINT fee_receipts_balance_after_paise_check;
ALTER TABLE fee_receipts ADD CONSTRAINT fee_receipts_balance_after_paise_check
  CHECK (balance_after_paise BETWEEN -1000000000 AND 1000000000);

-- ── Append-only, as the ledger (0017) and the counter (0019) ────────────────────────────────────────────────────────

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'concession_requests', 'concession_decisions', 'late_fee_rules', 'fee_refunds', 'fee_refund_decisions'
  ] LOOP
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

SELECT enable_school_isolation('concession_requests', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('concession_decisions', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('late_fee_rules', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('fee_refunds', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('fee_refund_decisions', ARRAY['select', 'insert', 'delete']);

-- Written once, never updated. DELETE is for the seed's --reset and the demo reset only (the guard refuses it for
-- every school whose fee data is real money).
GRANT SELECT, INSERT, DELETE ON concession_requests, concession_decisions, late_fee_rules, fee_refunds,
  fee_refund_decisions TO app_user;
GRANT SELECT ON concession_requests, concession_decisions, late_fee_rules, fee_refunds, fee_refund_decisions
  TO platform_app;

-- ── 9. The schools the daily late-fee job works ─────────────────────────────────────────────────────────────────────
-- Ids only. Runs as its owner (migrator, whose all-rows policies cover these tables), with a fixed search_path.

CREATE FUNCTION late_fee_schools() RETURNS TABLE (id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT s.id
    FROM schools s
   WHERE s.lifecycle_state IN ('setup', 'uat', 'handover', 'live')
     AND EXISTS (
       SELECT 1
         FROM academic_years y
         JOIN LATERAL (
           SELECT r.active FROM late_fee_rules r
            WHERE r.school_id = s.id AND r.academic_year_id = y.id
            ORDER BY r.version DESC LIMIT 1
         ) latest ON true
        WHERE y.school_id = s.id AND y.is_current AND latest.active
     )
   ORDER BY s.id
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION late_fee_schools() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION late_fee_schools() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION late_fee_schools() TO app_user;

-- ── 10. The training sandbox's reset deletes this migration's records too ───────────────────────────────────────────
-- 0021's function unchanged, plus the refunds' decisions, the refunds, the concession requests' decisions, the
-- requests and the late-fee rules, deleted right after the ledger (which names them) and before the receipts,
-- payments, accounts, concession rules and year they name, under the same purge. CREATE OR REPLACE keeps the owner and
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
