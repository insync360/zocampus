-- 0027: staff leave, the holiday list's editing and reimbursement claims (Prompt 28; PRD HR-1, HR-2).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Prompt 14 (0015) made student_leave_requests (a parent applies for a child, the class teacher decides) and
-- staff_attendance; it made no staff leave table. Staff leave is a different record (a type, a balance, an approver
-- who is not the class teacher, pay), so it gets its own tables here; student_leave_requests and staff_attendance are
-- left exactly as they are and every row in them stays valid. An approved staff leave shows in staff attendance by
-- being READ with it (src/attendance/staff-days.ts joins staff_leave_days), never by copying rows into it.
--
-- 1. leave_types: the school's leave types (CL, SL, EL, leave without pay): paid or not, the yearly quota in HALF
--    DAYS (integers: a balance is never a fraction), and how much carries into the next year. A school with no rows
--    has the defaults of shared/hr.ts; the API writes them the first time the school writes leave.
-- 2. staff_leave_requests: a staff member's request (pending → approved or rejected; cancelled). Nobody decides their
--    own: a CHECK on the row, besides the route's rule.
-- 3. staff_leave_days: one row per working day of an APPROVED request, counted on the school's calendar when it was
--    approved (weekly offs and holidays left out). Its primary key (school, staff, date) means a person is never on
--    two approved leaves on one day, whatever the API does. Payroll reads its unpaid rows for loss of pay; staff
--    attendance and the timetable's "away" read all of them. Rows go when the leave is cancelled or a holiday is
--    declared on the day.
-- 4. leave_balance_entries: the APPEND-ONLY ledger a balance is the sum of: the year's grant (one per person, type
--    and year), a carry-forward, HR's adjustments (with a reason), an approved request's debit, and the credits that
--    reverse or recount it. No running total is stored anywhere. UPDATE and TRUNCATE are refused for every role;
--    DELETE only for a school whose data is not real (the demo, a training sandbox, a draft school), for the seed's
--    reset and reset_training_sandbox.
-- 5. staff_claims: a reimbursement claim (submitted → approved or rejected → paid), in integer paise, with its bill
--    in the private file store under schools/<school>/claims/... (a CHECK keeps the key inside the school's prefix).
--    What was claimed never changes: app_user may update only the decision, the payout and the payment columns.
--    An approved claim with payout 'payroll' and a payroll_month is ready for that payroll run (Prompt 29).
-- 6. holidays (0008): HR → Holidays edits the one list, so app_user gets UPDATE (dates, name, kind).
-- 7. notifications.title_key and message_log.purpose gain this prompt's values. Each new list is built from the
--    constraint as it stands (every existing value kept) plus the new ones, so it is right whichever migrations ran
--    before this one.
-- 8. reset_training_sandbox: 0026's function (the latest), plus this migration's leave and claim rows (deleted before the
--    staff they name, outside the fee ledger's purge). leave_types stay, like holidays: they are structure.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys with an index each, forced RLS
-- through enable_school_isolation (with 0006's read-only policies for suspended schools), explicit grants.
SET LOCAL ROLE migrator;

-- ── 1. Leave types ──────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE leave_types (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  -- "CL": the type's identity in the API (shared/hr.ts LEAVE_TYPE_CODE).
  code text NOT NULL CHECK (code ~ '^[A-Z]{2,5}$'),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 60),
  -- Unpaid leave is loss of pay.
  paid boolean NOT NULL,
  -- Half days a year; NULL: no quota (leave without pay).
  quota_half_days smallint CHECK (quota_half_days BETWEEN 1 AND 730),
  carry_forward_max_half_days smallint NOT NULL DEFAULT 0 CHECK (carry_forward_max_half_days BETWEEN 0 AND 730),
  sort_order smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CONSTRAINT leave_types_one_per_code UNIQUE (school_id, code),
  -- Nothing carries forward from a type without a quota.
  CHECK (quota_half_days IS NOT NULL OR carry_forward_max_half_days = 0)
);

-- ── 2. Staff leave requests ─────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE staff_leave_requests (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  -- The year whose balance it takes from. A request never spans two years.
  academic_year_id uuid NOT NULL,
  from_date date NOT NULL,
  to_date date NOT NULL,
  half_day boolean NOT NULL DEFAULT false,
  -- The working days it takes, in half days: counted when applied, again when approved, and when a holiday changes.
  half_days smallint NOT NULL CHECK (half_days BETWEEN 0 AND 200),
  -- The type's, as it was when applied.
  paid boolean NOT NULL,
  reason text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  -- Accounts are users.id without a foreign key (users are platform-level, and the row outlives an account).
  applied_by uuid,
  applied_at timestamptz NOT NULL,
  decided_by uuid,
  decided_by_staff_id uuid,
  decided_by_name text CHECK (decided_by_name IS NULL OR (btrim(decided_by_name) <> '' AND length(decided_by_name) <= 200)),
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR (btrim(decision_note) <> '' AND length(decision_note) <= 200)),
  cancelled_by uuid,
  cancelled_by_name text CHECK (cancelled_by_name IS NULL OR (btrim(cancelled_by_name) <> '' AND length(cancelled_by_name) <= 200)),
  cancelled_at timestamptz,
  cancel_reason text CHECK (cancel_reason IS NULL OR (btrim(cancel_reason) <> '' AND length(cancel_reason) <= 200)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  FOREIGN KEY (school_id, leave_type_id) REFERENCES leave_types (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, decided_by_staff_id) REFERENCES staff (school_id, id),
  -- shared/hr.ts STAFF_LEAVE_MAX_SPAN_DAYS.
  CHECK (to_date >= from_date AND to_date - from_date <= 92),
  CHECK (NOT half_day OR from_date = to_date),
  -- Nobody decides their own request: not by their staff record, not by their account.
  CONSTRAINT staff_leave_requests_not_own_decision CHECK (
    (decided_by_staff_id IS NULL OR decided_by_staff_id <> staff_id)
    AND (decided_by IS NULL OR applied_by IS NULL OR decided_by <> applied_by)
  ),
  -- A pending request has no decision; a decided one says who and when. A cancelled request keeps the decision it had
  -- (an approved leave cancelled later) or has none (a pending one withdrawn).
  CHECK (status <> 'pending' OR (decided_at IS NULL AND cancelled_at IS NULL)),
  CHECK (status NOT IN ('approved', 'rejected') OR (decided_at IS NOT NULL AND decided_by_name IS NOT NULL AND cancelled_at IS NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK (status <> 'cancelled' OR cancelled_by_name IS NOT NULL),
  CHECK ((decided_at IS NULL) = (decided_by_name IS NULL))
);
-- A person's requests by date (their own list, the overlap check), and the staff foreign key.
CREATE INDEX staff_leave_requests_staff_idx ON staff_leave_requests (school_id, staff_id, from_date);
-- The queue (pending first) and the year's list.
CREATE INDEX staff_leave_requests_status_idx ON staff_leave_requests (school_id, status, from_date);
CREATE INDEX staff_leave_requests_type_idx ON staff_leave_requests (school_id, leave_type_id);
CREATE INDEX staff_leave_requests_year_idx ON staff_leave_requests (school_id, academic_year_id);
CREATE INDEX staff_leave_requests_decider_idx ON staff_leave_requests (school_id, decided_by_staff_id);

-- ── 3. The days of approved leave ───────────────────────────────────────────────────────────────────────────────────

CREATE TABLE staff_leave_days (
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  leave_date date NOT NULL,
  leave_request_id uuid NOT NULL,
  -- 2: the whole day; 1: half of it.
  half_days smallint NOT NULL CHECK (half_days IN (1, 2)),
  paid boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- One approved leave per person per day. Leads with school_id; also the index for the staff foreign key.
  PRIMARY KEY (school_id, staff_id, leave_date),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  FOREIGN KEY (school_id, leave_request_id) REFERENCES staff_leave_requests (school_id, id)
);
CREATE INDEX staff_leave_days_request_idx ON staff_leave_days (school_id, leave_request_id);
-- Who is away on a date (the timetable, the who's-away calendar), and a month's unpaid days (payroll).
CREATE INDEX staff_leave_days_date_idx ON staff_leave_days (school_id, leave_date);

-- ── 4. The balance ledger ───────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE leave_balance_entries (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  -- shared/hr.ts LEAVE_ENTRY_KINDS.
  kind text NOT NULL CHECK (kind IN ('grant', 'carry_forward', 'adjustment', 'leave', 'leave_reversal', 'leave_recount')),
  -- Signed half days: a credit is positive, a debit negative.
  half_days smallint NOT NULL CHECK (half_days <> 0 AND half_days BETWEEN -730 AND 730),
  leave_request_id uuid,
  reason text CHECK (reason IS NULL OR (btrim(reason) <> '' AND length(reason) <= 200)),
  -- Who posted it: an account (null: the system, for a grant), and the name as it was.
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  FOREIGN KEY (school_id, leave_type_id) REFERENCES leave_types (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, leave_request_id) REFERENCES staff_leave_requests (school_id, id),
  CHECK (kind NOT IN ('grant', 'carry_forward', 'leave_reversal') OR half_days > 0),
  CHECK (kind <> 'leave' OR half_days < 0),
  -- A leave entry names its request; nothing else does.
  CHECK ((kind IN ('leave', 'leave_reversal', 'leave_recount')) = (leave_request_id IS NOT NULL)),
  -- HR's adjustment says why.
  CHECK (kind <> 'adjustment' OR reason IS NOT NULL)
);
-- A balance: one person's entries for a year, by type. Also the index for the staff foreign key.
CREATE INDEX leave_balance_entries_balance_idx
  ON leave_balance_entries (school_id, staff_id, academic_year_id, leave_type_id);
CREATE INDEX leave_balance_entries_type_idx ON leave_balance_entries (school_id, leave_type_id);
CREATE INDEX leave_balance_entries_year_idx ON leave_balance_entries (school_id, academic_year_id);
CREATE INDEX leave_balance_entries_request_idx ON leave_balance_entries (school_id, leave_request_id);
-- The year's grant, and its carry-forward, are posted once per person and type: two requests at once can't both post.
CREATE UNIQUE INDEX leave_balance_entries_one_grant
  ON leave_balance_entries (school_id, staff_id, leave_type_id, academic_year_id, kind)
  WHERE kind IN ('grant', 'carry_forward');
-- A request is debited once and reversed once: two approvals at once can't both debit.
CREATE UNIQUE INDEX leave_balance_entries_one_debit
  ON leave_balance_entries (school_id, leave_request_id, kind)
  WHERE kind IN ('leave', 'leave_reversal');

-- ── 5. Claims ───────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE staff_claims (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  -- The school's running number: "CLM-0037" (shared/hr.ts claimNumber).
  claim_no integer NOT NULL CHECK (claim_no >= 1),
  staff_id uuid NOT NULL,
  claim_type text NOT NULL CHECK (claim_type IN ('travel', 'other')),
  -- shared/hr.ts CLAIM_MAX_PAISE.
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 100000000),
  expense_date date NOT NULL,
  description text NOT NULL CHECK (btrim(description) <> '' AND length(description) <= 300),
  -- The bill in the private file store; NULL: no bill attached.
  receipt_key text,
  receipt_name text CHECK (receipt_name IS NULL OR (btrim(receipt_name) <> '' AND length(receipt_name) <= 120)),
  receipt_type text CHECK (receipt_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  receipt_size bigint CHECK (receipt_size BETWEEN 1 AND 10485760),
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected', 'paid')),
  submitted_by uuid,
  submitted_at timestamptz NOT NULL,
  decided_by uuid,
  decided_by_staff_id uuid,
  decided_by_name text CHECK (decided_by_name IS NULL OR (btrim(decided_by_name) <> '' AND length(decided_by_name) <= 200)),
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR (btrim(decision_note) <> '' AND length(decision_note) <= 200)),
  -- How an approved claim is paid: with a month's salary, or separately.
  payout text CHECK (payout IN ('payroll', 'separate')),
  payroll_month text CHECK (payroll_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  payout_set_by uuid,
  payout_set_by_name text CHECK (payout_set_by_name IS NULL OR (btrim(payout_set_by_name) <> '' AND length(payout_set_by_name) <= 200)),
  payout_set_at timestamptz,
  paid_on date,
  paid_reference text CHECK (paid_reference IS NULL OR (btrim(paid_reference) <> '' AND length(paid_reference) <= 60)),
  paid_by uuid,
  paid_by_name text CHECK (paid_by_name IS NULL OR (btrim(paid_by_name) <> '' AND length(paid_by_name) <= 200)),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CONSTRAINT staff_claims_one_number UNIQUE (school_id, claim_no),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  FOREIGN KEY (school_id, decided_by_staff_id) REFERENCES staff (school_id, id),
  -- A bill has all four parts or none, and its key is inside this school's claims prefix.
  CHECK ((receipt_key IS NULL) = (receipt_name IS NULL)
     AND (receipt_key IS NULL) = (receipt_type IS NULL)
     AND (receipt_key IS NULL) = (receipt_size IS NULL)),
  CONSTRAINT staff_claims_receipt_in_school CHECK (
    receipt_key IS NULL
    OR (left(receipt_key, length('schools/' || school_id::text || '/claims/')) = 'schools/' || school_id::text || '/claims/'
        AND receipt_key !~ '(^|/)\.\.?(/|$)' AND length(receipt_key) <= 400)
  ),
  -- Nobody decides their own claim.
  CONSTRAINT staff_claims_not_own_decision CHECK (
    (decided_by_staff_id IS NULL OR decided_by_staff_id <> staff_id)
    AND (decided_by IS NULL OR submitted_by IS NULL OR decided_by <> submitted_by)
  ),
  CHECK ((status = 'submitted') = (decided_at IS NULL)),
  CHECK ((decided_at IS NULL) = (decided_by_name IS NULL)),
  -- Only an approved claim gets a payout; a payroll payout names its month; a paid claim says how and when.
  CHECK (payout IS NULL OR status IN ('approved', 'paid')),
  CHECK ((payout IS NOT DISTINCT FROM 'payroll') = (payroll_month IS NOT NULL)),
  CHECK ((payout IS NULL) = (payout_set_at IS NULL)),
  CHECK ((status = 'paid') = (paid_on IS NOT NULL)),
  CHECK (status <> 'paid' OR (payout IS NOT NULL AND paid_at IS NOT NULL AND paid_by_name IS NOT NULL))
);
-- A person's claims, newest first (Me → Claims), and the staff foreign key.
CREATE INDEX staff_claims_staff_idx ON staff_claims (school_id, staff_id, submitted_at);
-- HR's queue by status.
CREATE INDEX staff_claims_status_idx ON staff_claims (school_id, status, submitted_at);
CREATE INDEX staff_claims_decider_idx ON staff_claims (school_id, decided_by_staff_id);
-- What a payroll run pays: approved claims set for its month.
CREATE INDEX staff_claims_payroll_idx ON staff_claims (school_id, payroll_month) WHERE payout = 'payroll';
-- One bill backs one claim: the same upload can't be attached twice.
CREATE UNIQUE INDEX staff_claims_one_receipt ON staff_claims (school_id, receipt_key) WHERE receipt_key IS NOT NULL;

-- ── Append-only and delete guards ───────────────────────────────────────────────────────────────────────────────────

-- The ledger is append-only for every role: UPDATE and TRUNCATE are refused (statement-level, so they refuse even
-- when the statement matches no rows). A wrong entry is corrected by another entry. (The same function refuses
-- TRUNCATE on the requests and the claims below: TRUNCATE would skip their row-level delete guard.)
CREATE FUNCTION leave_ledger_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation', HINT = 'Post an adjustment or a reversal entry instead.';
END
$$;
REVOKE ALL ON FUNCTION leave_ledger_append_only() FROM PUBLIC;

-- The ledger's entries and claims are never deleted at a school whose data is real. Only the demo school, a training
-- sandbox or a draft school that has not started setup can lose them (the seed's reset, the demo reset and
-- reset_training_sandbox); a school in setup, UAT, handover, live, suspended or offboarded never can, whoever asks.
CREATE FUNCTION hr_records_guard_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schools s
     WHERE s.id = OLD.school_id AND (s.is_demo OR s.is_training OR s.lifecycle_state = 'draft')
  ) THEN
    RAISE EXCEPTION '% is a permanent record: DELETE is not allowed', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation', HINT = 'Post a reversal entry, cancel the request or reject the claim instead.';
  END IF;
  RETURN OLD;
END
$$;
DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION hr_records_guard_delete() SET search_path = pg_catalog, %I, pg_temp', current_schema()
  );
END
$$;
REVOKE ALL ON FUNCTION hr_records_guard_delete() FROM PUBLIC;

CREATE TRIGGER leave_balance_entries_no_update BEFORE UPDATE ON leave_balance_entries
  FOR EACH STATEMENT EXECUTE FUNCTION leave_ledger_append_only();
CREATE TRIGGER leave_balance_entries_no_truncate BEFORE TRUNCATE ON leave_balance_entries
  FOR EACH STATEMENT EXECUTE FUNCTION leave_ledger_append_only();
CREATE TRIGGER leave_balance_entries_no_delete BEFORE DELETE ON leave_balance_entries
  FOR EACH ROW EXECUTE FUNCTION hr_records_guard_delete();
CREATE TRIGGER staff_claims_no_truncate BEFORE TRUNCATE ON staff_claims
  FOR EACH STATEMENT EXECUTE FUNCTION leave_ledger_append_only();
CREATE TRIGGER staff_claims_no_delete BEFORE DELETE ON staff_claims
  FOR EACH ROW EXECUTE FUNCTION hr_records_guard_delete();
-- A leave request is a permanent record too (a pending or rejected one has no ledger entry to hold it): it is
-- cancelled, never deleted. Its day rows (staff_leave_days) are the one thing the API deletes: a cancelled leave, or
-- a day that became a holiday.
CREATE TRIGGER staff_leave_requests_no_truncate BEFORE TRUNCATE ON staff_leave_requests
  FOR EACH STATEMENT EXECUTE FUNCTION leave_ledger_append_only();
CREATE TRIGGER staff_leave_requests_no_delete BEFORE DELETE ON staff_leave_requests
  FOR EACH ROW EXECUTE FUNCTION hr_records_guard_delete();
ALTER TABLE staff_leave_requests ENABLE ALWAYS TRIGGER staff_leave_requests_no_truncate;
ALTER TABLE staff_leave_requests ENABLE ALWAYS TRIGGER staff_leave_requests_no_delete;
ALTER TABLE leave_balance_entries ENABLE ALWAYS TRIGGER leave_balance_entries_no_update;
ALTER TABLE leave_balance_entries ENABLE ALWAYS TRIGGER leave_balance_entries_no_truncate;
ALTER TABLE leave_balance_entries ENABLE ALWAYS TRIGGER leave_balance_entries_no_delete;
ALTER TABLE staff_claims ENABLE ALWAYS TRIGGER staff_claims_no_truncate;
ALTER TABLE staff_claims ENABLE ALWAYS TRIGGER staff_claims_no_delete;

-- ── updated_at, isolation, grants ───────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER leave_types_updated_at BEFORE UPDATE ON leave_types FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER staff_leave_requests_updated_at BEFORE UPDATE ON staff_leave_requests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER staff_claims_updated_at BEFORE UPDATE ON staff_claims FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation('leave_types', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('staff_leave_requests');
SELECT enable_school_isolation('staff_leave_days', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('leave_balance_entries', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('staff_claims');

-- app_user gets DELETE on the requests, the ledger, the claims and the types only for the seed's --reset (which
-- deletes a school's rows as app_user, through RLS, and only where the guards above allow); no route deletes them.
-- staff_leave_days rows are deleted by the API: a cancelled leave, or a day that became a holiday.
GRANT SELECT, INSERT, DELETE ON leave_types, staff_leave_requests, staff_leave_days, leave_balance_entries, staff_claims
  TO app_user;
-- A request changes by being decided, cancelled, or counted again. Whose it is, its type and its dates never change.
GRANT UPDATE (status, half_days, decided_by, decided_by_staff_id, decided_by_name, decided_at, decision_note,
              cancelled_by, cancelled_by_name, cancelled_at, cancel_reason)
  ON staff_leave_requests TO app_user;
-- A claim changes by being decided, given a payout, and paid. Whose it is, the amount and the bill never change.
GRANT UPDATE (status, decided_by, decided_by_staff_id, decided_by_name, decided_at, decision_note, payout,
              payroll_month, payout_set_by, payout_set_by_name, payout_set_at, paid_on, paid_reference, paid_by,
              paid_by_name, paid_at)
  ON staff_claims TO app_user;
GRANT SELECT ON leave_types, staff_leave_requests, staff_leave_days, leave_balance_entries, staff_claims TO platform_app;

-- ── 6. HR edits the holiday list ────────────────────────────────────────────────────────────────────────────────────
-- 0008 made holidays read-only for app_user; 0011 added DELETE (the seed's reset) and 0018 INSERT (a holiday added on
-- the calendar). HR → Holidays also changes one: its dates, name and kind (never its school or year).
CREATE POLICY holidays_school_update ON holidays FOR UPDATE TO app_user
  USING (school_id = (SELECT app_school_id())) WITH CHECK (school_id = (SELECT app_school_id()));
SELECT add_school_writable_policies('holidays'::regclass, ARRAY['update']);
GRANT UPDATE (starts_on, ends_on, name, kind) ON holidays TO app_user;

-- ── 7. notifications and message_log ────────────────────────────────────────────────────────────────────────────────
-- Every value the constraint allows today is kept; this prompt's are added. Built from the constraint itself rather
-- than from a list written here, so nothing another migration added before this one ran can be dropped.

DO $$
DECLARE
  v_def text;
  v_values text[];
  v_new text[];
  v_list text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
    FROM pg_constraint c
   WHERE c.conname = 'notifications_title_key_check' AND c.conrelid = 'notifications'::regclass;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('notice.absent' = ANY (v_values)) THEN
    RAISE EXCEPTION '0027: could not read the values of notifications_title_key_check from %', v_def;
  END IF;
  v_new := ARRAY['notice.leave', 'notice.leaveApproved', 'notice.leaveRejected', 'notice.leaveCancelled',
                 'notice.claim', 'notice.claimApproved', 'notice.claimRejected', 'notice.claimPaid'];
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || v_new) AS t(v)) x;
  ALTER TABLE notifications DROP CONSTRAINT notifications_title_key_check;
  EXECUTE format(
    'ALTER TABLE notifications ADD CONSTRAINT notifications_title_key_check CHECK (title_key IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE notifications VALIDATE CONSTRAINT notifications_title_key_check;

  SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
    FROM pg_constraint c
   WHERE c.conname = 'message_log_purpose_check' AND c.conrelid = 'message_log'::regclass;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('sign_in_code' = ANY (v_values)) THEN
    RAISE EXCEPTION '0027: could not read the values of message_log_purpose_check from %', v_def;
  END IF;
  v_new := ARRAY['staff_leave', 'staff_claim'];
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || v_new) AS t(v)) x;
  ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
  EXECUTE format(
    'ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (purpose IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;
END
$$;

-- ── 8. The training sandbox's reset deletes staff leave and claims too ──────────────────────────────────────────────
-- 0026's function, word for word, plus the four deletes marked 0027 (after staff_attendance, before the staff they
-- name). Every fee delete stays inside the app.ledger_purge section, untouched. CREATE OR REPLACE keeps the owner and
-- the grants; the search_path setting is set again below (a replaced function loses its SET clauses).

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
