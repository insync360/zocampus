-- 0029: payroll runs and payslips (Prompt 29; PRD HR-3, HR-4, HR-6).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Money is integer paise; days are half days (integers), as in 0027.
--
-- 1. salary_templates and salary_template_versions: the school's salary structures (PGT, TGT …) and their components,
--    each version in force from a month. staff_salary_structures: a person's template, basic pay and monthly TDS, in
--    force from a month. History is kept: a version or structure whose month is at or before the school's latest
--    LOCKED payroll month can never be inserted, changed or deleted (payroll_structure_guard), so a past month's pay
--    can't be rewritten after the fact.
-- 2. staff_bank_accounts: the salary account. The account number is sealed by the application (AES-256-GCM, the
--    helper that seals TOTP and gateway secrets) before it reaches the database; only the last four digits are in
--    clear.
-- 3. staff_loans: a loan or salary advance repaid from pay by instalments. What is still owed is never stored: it is
--    the principal less the loan's lines in locked runs. A loan only ever changes by being cancelled.
-- 4. payroll_adjustments: a one-off earning or deduction waiting for the next run ("a locked run never changes": what
--    was wrong in it is put right here). Pending → applied (by the run that locks with it) or cancelled.
-- 5. payroll_runs: one per school per month (a unique key), one OPEN run per school at a time (a partial unique
--    index), months only forward. draft → calculated → locked → published, enforced by trigger for every writer. A
--    locked run's row changes once more, to be published; nothing else about it ever changes.
-- 6. payslips and payslip_lines: written by calculating, replaced by calculating again, FROZEN once their run is
--    locked (no insert, update or delete, whoever asks). Locking checks, in the database, that every payslip's lines
--    add up to its gross and deductions, that net = gross − deductions, that no payslip pays less than nothing, that
--    the run's totals are the sum of its payslips, and that no loan is recovered beyond its principal.
-- 7. staff_claims (0027) learns payroll: a claim in a locked run's lines can only be marked paid (never moved to
--    another month or paid separately: that would pay it twice), and a claim can't be set for, or settled with, a
--    month whose payroll is locked without it. One claim is in at most one payslip line, ever (a unique index).
-- 8. Deleting: a draft or calculated run and its payslips are working figures and can be discarded. Locked runs,
--    their payslips and lines, loans, adjustments and bank accounts are records: DELETE is refused unless BOTH hold:
--    the transaction set app.payroll_purge to the row's school (transaction-local), and that school is the demo
--    school, a training sandbox or a draft school (the seed's reset and reset_training_sandbox; the shape of 0017's
--    app.ledger_purge and 0026's app.exam_purge). A real school's payslips can never be deleted.
-- 9. notifications.title_key and message_log.purpose gain 'notice.payslip' and 'payslip', each list rebuilt from the
--    constraint as it stands so every existing value is kept.
-- 10. reset_training_sandbox: the latest function, plus this migration's rows (inside app.payroll_purge, before the
--     claims and the staff they name). Salary templates stay, like leave types: they are structure.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys with an index each, forced RLS
-- through enable_school_isolation (with 0006's read-only policies for suspended schools), explicit grants.
SET LOCAL ROLE migrator;

-- ── 1. Salary templates and structures ──────────────────────────────────────────────────────────────────────────────

CREATE TABLE salary_templates (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  -- "tgt": the template's identity in the API (shared/payroll.ts TEMPLATE_KEY).
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_-]{0,23}$'),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 60),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 200),
  basic_min_paise bigint NOT NULL CHECK (basic_min_paise >= 0),
  basic_max_paise bigint NOT NULL CHECK (basic_max_paise >= basic_min_paise AND basic_max_paise <= 1000000000),
  sort_order smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CONSTRAINT salary_templates_one_per_key UNIQUE (school_id, key)
);

CREATE TABLE salary_template_versions (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  template_id uuid NOT NULL,
  -- "2026-10": the first payroll month these components apply to.
  effective_month text NOT NULL CHECK (effective_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- shared/payroll.ts SalaryComponent[], validated by the API (componentsProblem).
  components jsonb NOT NULL CHECK (jsonb_typeof(components) = 'array' AND jsonb_array_length(components) <= 24),
  summary text CHECK (summary IS NULL OR (btrim(summary) <> '' AND length(summary) <= 300)),
  -- Accounts are users.id without a foreign key (users are platform-level, and the row outlives an account).
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  -- Also the index for the template foreign key.
  CONSTRAINT salary_template_versions_one_per_month UNIQUE (school_id, template_id, effective_month),
  FOREIGN KEY (school_id, template_id) REFERENCES salary_templates (school_id, id)
);

CREATE TABLE staff_salary_structures (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  effective_month text NOT NULL CHECK (effective_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- NULL: basic pay only.
  template_id uuid,
  basic_pay_paise bigint NOT NULL CHECK (basic_pay_paise BETWEEN 0 AND 1000000000),
  -- TDS is entered by hand per person (Prompt 30 makes it per month).
  tds_monthly_paise bigint NOT NULL DEFAULT 0 CHECK (tds_monthly_paise BETWEEN 0 AND 1000000000),
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  -- A person's structure in a month is the row with the latest effective_month at or before it. Also the staff index.
  CONSTRAINT staff_salary_structures_one_per_month UNIQUE (school_id, staff_id, effective_month),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  FOREIGN KEY (school_id, template_id) REFERENCES salary_templates (school_id, id)
);
CREATE INDEX staff_salary_structures_template_idx ON staff_salary_structures (school_id, template_id);

-- ── 2. Bank accounts ────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE staff_bank_accounts (
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  holder_name text NOT NULL CHECK (btrim(holder_name) <> '' AND length(holder_name) <= 120),
  bank_name text NOT NULL CHECK (btrim(bank_name) <> '' AND length(bank_name) <= 80),
  ifsc text NOT NULL CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  -- 'v1:<key id>:<iv>:<ciphertext>:<tag>' (src/auth/crypto.ts encryptSecret): never the number itself.
  account_sealed text NOT NULL CHECK (account_sealed LIKE 'v1:%' AND length(account_sealed) <= 400),
  account_last4 text NOT NULL CHECK (account_last4 ~ '^[0-9]{4}$'),
  -- A keyed hash of the number (HMAC under a key derived from AUTH_SECRET): the same number gives the same value, so a
  -- run can tell "the account changed" from "the same account was saved again" without opening either.
  account_fingerprint text NOT NULL CHECK (account_fingerprint ~ '^[0-9a-f]{64}$'),
  updated_by uuid,
  updated_by_name text CHECK (updated_by_name IS NULL OR (btrim(updated_by_name) <> '' AND length(updated_by_name) <= 200)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- One salary account per person. Leads with school_id; also the index for the staff foreign key.
  PRIMARY KEY (school_id, staff_id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id)
);

-- ── 3. Loans and advances ───────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE staff_loans (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('advance', 'loan')),
  description text NOT NULL CHECK (btrim(description) <> '' AND length(description) <= 120),
  principal_paise bigint NOT NULL CHECK (principal_paise BETWEEN 1 AND 1000000000),
  instalment_paise bigint NOT NULL CHECK (instalment_paise >= 1),
  -- The first payroll month it is repaid in.
  start_month text NOT NULL CHECK (start_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL,
  cancelled_by uuid,
  cancelled_by_name text CHECK (cancelled_by_name IS NULL OR (btrim(cancelled_by_name) <> '' AND length(cancelled_by_name) <= 200)),
  cancelled_at timestamptz,
  cancel_reason text CHECK (cancel_reason IS NULL OR (btrim(cancel_reason) <> '' AND length(cancel_reason) <= 200)),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  CHECK (instalment_paise <= principal_paise),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK (status <> 'cancelled' OR (cancelled_by_name IS NOT NULL AND cancel_reason IS NOT NULL))
);
CREATE INDEX staff_loans_staff_idx ON staff_loans (school_id, staff_id);

-- ── 5. Runs (before the adjustments, which name the run that applied them) ──────────────────────────────────────────

CREATE TABLE payroll_runs (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  month text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- run: calculated here. history: payslips from before School OS, loaded as they were paid.
  origin text NOT NULL DEFAULT 'run' CHECK (origin IN ('run', 'history')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'calculated', 'locked', 'published')),
  month_days smallint NOT NULL CHECK (month_days BETWEEN 28 AND 31),
  working_days smallint NOT NULL DEFAULT 0 CHECK (working_days BETWEEN 0 AND 31),
  -- The weekdays the school worked when the month was calculated (1 = Monday … 6 = Saturday). A later run settles
  -- this month on these, so changing the working week afterwards never rewrites a locked month's loss of pay.
  working_weekdays smallint[] CHECK (working_weekdays <@ ARRAY[1, 2, 3, 4, 5, 6]::smallint[]),
  -- shared/payroll.ts ApiNotOnPayroll[]: who the run does not pay and why, as the reviewer was shown.
  not_on_payroll jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(not_on_payroll) = 'array'),
  -- The school's day the figures were worked out on.
  as_of date,
  -- Salary day, set when the run is locked.
  pay_date date,
  -- sha256 of what was calculated: locking works the month out again and refuses if it no longer matches.
  calc_digest text CHECK (calc_digest IS NULL OR calc_digest ~ '^[0-9a-f]{64}$'),
  headcount integer NOT NULL DEFAULT 0 CHECK (headcount >= 0),
  gross_paise bigint NOT NULL DEFAULT 0 CHECK (gross_paise >= 0),
  deductions_paise bigint NOT NULL DEFAULT 0 CHECK (deductions_paise >= 0),
  net_paise bigint NOT NULL DEFAULT 0,
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL,
  calculated_by uuid,
  calculated_by_name text CHECK (calculated_by_name IS NULL OR (btrim(calculated_by_name) <> '' AND length(calculated_by_name) <= 200)),
  calculated_at timestamptz,
  locked_by uuid,
  locked_by_name text CHECK (locked_by_name IS NULL OR (btrim(locked_by_name) <> '' AND length(locked_by_name) <= 200)),
  locked_at timestamptz,
  published_by uuid,
  published_by_name text CHECK (published_by_name IS NULL OR (btrim(published_by_name) <> '' AND length(published_by_name) <= 200)),
  published_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- For payslips, which carry their run's month.
  UNIQUE (school_id, id, month),
  -- One run per school per month: the same month can never be paid twice.
  CONSTRAINT payroll_runs_one_per_month UNIQUE (school_id, month),
  CHECK (net_paise = gross_paise - deductions_paise),
  CHECK (status = 'draft' OR (calculated_at IS NOT NULL AND calculated_by_name IS NOT NULL AND as_of IS NOT NULL
                              AND calc_digest IS NOT NULL)),
  -- A month calculated here records the working week it was counted on (a history run was never counted here).
  CHECK (status = 'draft' OR origin = 'history' OR working_weekdays IS NOT NULL),
  CHECK (status NOT IN ('locked', 'published')
         OR (locked_at IS NOT NULL AND locked_by_name IS NOT NULL AND pay_date IS NOT NULL)),
  CHECK (status IN ('locked', 'published') OR (locked_at IS NULL AND locked_by IS NULL AND locked_by_name IS NULL)),
  CHECK ((status = 'published') = (published_at IS NOT NULL)),
  CHECK (status <> 'published' OR published_by_name IS NOT NULL)
);
-- One open run per school: the next month can't be started while this one is still being worked on.
CREATE UNIQUE INDEX payroll_runs_one_open ON payroll_runs (school_id) WHERE status IN ('draft', 'calculated');

-- ── 4. Adjustments ──────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE payroll_adjustments (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('earning', 'deduction')),
  -- What the payslip line says.
  label text NOT NULL CHECK (btrim(label) <> '' AND length(label) <= 80),
  reason text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 200),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 1000000000),
  -- The locked month it corrects, when it corrects one.
  for_month text CHECK (for_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'cancelled')),
  applied_run_id uuid,
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL,
  cancelled_by uuid,
  cancelled_by_name text CHECK (cancelled_by_name IS NULL OR (btrim(cancelled_by_name) <> '' AND length(cancelled_by_name) <= 200)),
  cancelled_at timestamptz,
  cancel_reason text CHECK (cancel_reason IS NULL OR (btrim(cancel_reason) <> '' AND length(cancel_reason) <= 200)),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  FOREIGN KEY (school_id, applied_run_id) REFERENCES payroll_runs (school_id, id),
  CHECK ((status = 'applied') = (applied_run_id IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK (status <> 'cancelled' OR (cancelled_by_name IS NOT NULL AND cancel_reason IS NOT NULL))
);
-- What waits for the next run, per person. Also the index for the staff foreign key.
CREATE INDEX payroll_adjustments_staff_idx ON payroll_adjustments (school_id, staff_id, status);
CREATE INDEX payroll_adjustments_run_idx ON payroll_adjustments (school_id, applied_run_id) WHERE applied_run_id IS NOT NULL;

-- ── 6. Payslips and their lines ─────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE payslips (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  run_id uuid NOT NULL,
  staff_id uuid NOT NULL,
  month text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- The person as they were when the payslip was made.
  employee_id text NOT NULL CHECK (btrim(employee_id) <> ''),
  staff_name text NOT NULL CHECK (btrim(staff_name) <> ''),
  designation text,
  department text,
  joining_date date NOT NULL,
  template_name text,
  month_days smallint NOT NULL CHECK (month_days BETWEEN 28 AND 31),
  paid_half_days smallint NOT NULL CHECK (paid_half_days BETWEEN 0 AND 62),
  lop_half_days smallint NOT NULL CHECK (lop_half_days BETWEEN 0 AND 62),
  -- Of the loss of pay: from approved leave without pay, and from staff attendance.
  lop_leave_half_days smallint NOT NULL CHECK (lop_leave_half_days >= 0),
  lop_attendance_half_days smallint NOT NULL CHECK (lop_attendance_half_days >= 0),
  -- Half days of the month before joining or after the last working day.
  not_employed_half_days smallint NOT NULL CHECK (not_employed_half_days BETWEEN 0 AND 62),
  -- shared/payroll.ts LopDay[] and PayrollException[]: what the reviewer was shown.
  lop_days jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(lop_days) = 'array'),
  -- The structure's fixed monthly earnings before any pro-rating (paise, one per earning). What a later run settles
  -- this month from; kept here because a month that paid nothing has no earning lines to read them from.
  full_earnings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(full_earnings) = 'array'),
  exceptions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(exceptions) = 'array'),
  gross_paise bigint NOT NULL CHECK (gross_paise >= 0),
  deductions_paise bigint NOT NULL CHECK (deductions_paise >= 0),
  net_paise bigint NOT NULL,
  -- The account it is paid to, as it was when calculated (the transfer sheet of a locked run never changes).
  bank_name text,
  bank_ifsc text,
  bank_holder_name text,
  bank_account_last4 text CHECK (bank_account_last4 ~ '^[0-9]{4}$'),
  bank_account_sealed text CHECK (bank_account_sealed LIKE 'v1:%' AND length(bank_account_sealed) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- For the lines, which carry their payslip's run.
  UNIQUE (school_id, id, run_id),
  -- One payslip per person per run, and per month. Both lead with school_id (the run and staff indexes).
  CONSTRAINT payslips_one_per_run UNIQUE (school_id, run_id, staff_id),
  CONSTRAINT payslips_one_per_month UNIQUE (school_id, staff_id, month),
  FOREIGN KEY (school_id, run_id, month) REFERENCES payroll_runs (school_id, id, month),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  CHECK (net_paise = gross_paise - deductions_paise),
  CHECK (paid_half_days + lop_half_days + not_employed_half_days = month_days * 2),
  CHECK (lop_leave_half_days + lop_attendance_half_days = lop_half_days),
  CHECK ((bank_name IS NULL) = (bank_account_sealed IS NULL)
     AND (bank_name IS NULL) = (bank_ifsc IS NULL)
     AND (bank_name IS NULL) = (bank_holder_name IS NULL)
     AND (bank_name IS NULL) = (bank_account_last4 IS NULL))
);

-- The index for the run foreign key (school, run, month).
CREATE INDEX payslips_run_month_idx ON payslips (school_id, run_id, month);

CREATE TABLE payslip_lines (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  payslip_id uuid NOT NULL,
  run_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('earning', 'deduction')),
  -- basic, a component's code, tds, claim, adjustment, loan or lop_trueup (shared/payroll.ts PayLine).
  code text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{0,23}$'),
  label text NOT NULL CHECK (btrim(label) <> '' AND length(label) <= 120),
  -- A line with nothing to pay or take is never written.
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 100000000000),
  -- A pro-rated earning's monthly amount before pro-rating.
  full_paise bigint CHECK (full_paise IS NULL OR full_paise >= amount_paise),
  sort smallint NOT NULL,
  claim_id uuid,
  adjustment_id uuid,
  loan_id uuid,
  -- lop_trueup: the locked month it settles, and the change in its loss of pay (signed half days).
  for_month text CHECK (for_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  half_days smallint CHECK (half_days <> 0 AND half_days BETWEEN -62 AND 62),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, payslip_id, run_id) REFERENCES payslips (school_id, id, run_id),
  FOREIGN KEY (school_id, claim_id) REFERENCES staff_claims (school_id, id),
  FOREIGN KEY (school_id, adjustment_id) REFERENCES payroll_adjustments (school_id, id),
  FOREIGN KEY (school_id, loan_id) REFERENCES staff_loans (school_id, id),
  CHECK ((code = 'claim') = (claim_id IS NOT NULL)),
  CHECK ((code = 'adjustment') = (adjustment_id IS NOT NULL)),
  CHECK ((code = 'loan') = (loan_id IS NOT NULL)),
  CHECK ((code = 'lop_trueup') = (for_month IS NOT NULL)),
  CHECK ((for_month IS NULL) = (half_days IS NULL)),
  CHECK (code <> 'claim' OR kind = 'earning'),
  CHECK (code <> 'loan' OR kind = 'deduction')
);
-- A payslip's lines in order. Also the index for the payslip foreign key (school, payslip, run).
CREATE INDEX payslip_lines_payslip_idx ON payslip_lines (school_id, payslip_id, run_id, sort);
CREATE INDEX payslip_lines_run_idx ON payslip_lines (school_id, run_id);
-- A claim is in at most one payslip line, ever: it can never be paid by two runs, or twice by one.
CREATE UNIQUE INDEX payslip_lines_one_per_claim ON payslip_lines (school_id, claim_id) WHERE claim_id IS NOT NULL;
-- So is an adjustment.
CREATE UNIQUE INDEX payslip_lines_one_per_adjustment ON payslip_lines (school_id, adjustment_id)
  WHERE adjustment_id IS NOT NULL;
-- A loan takes one instalment per payslip. Also what a loan has repaid (its lines).
CREATE UNIQUE INDEX payslip_lines_one_per_loan ON payslip_lines (school_id, loan_id, payslip_id) WHERE loan_id IS NOT NULL;
-- One settling line per earlier month per payslip. Also what a month has been settled by so far.
CREATE UNIQUE INDEX payslip_lines_one_trueup ON payslip_lines (school_id, payslip_id, for_month) WHERE for_month IS NOT NULL;

-- ── Guards ──────────────────────────────────────────────────────────────────────────────────────────────────────────

-- Whether this transaction may purge that school's payroll records (the bypass in the header, 8).
CREATE FUNCTION payroll_purge_allowed(p_school_id uuid) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT current_setting('app.payroll_purge', true) IS NOT DISTINCT FROM p_school_id::text
     AND EXISTS (SELECT 1 FROM schools s
                  WHERE s.id = p_school_id AND (s.is_demo OR s.is_training OR s.lifecycle_state = 'draft'))
$$;

-- The school's latest locked (or published) payroll month, or NULL.
CREATE FUNCTION payroll_last_locked_month(p_school_id uuid) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT max(r.month) FROM payroll_runs r WHERE r.school_id = p_school_id AND r.status IN ('locked', 'published')
$$;

CREATE FUNCTION payroll_no_truncate() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% holds payroll records: TRUNCATE is not allowed', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END
$$;

-- A run: months only forward, born a draft; the state machine; a locked run frozen; what locking checks.
CREATE FUNCTION payroll_runs_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_count bigint;
  v_gross bigint;
  v_deductions bigint;
  v_net bigint;
  v_negative bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('draft', 'calculated') OR payroll_purge_allowed(OLD.school_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'the payroll run for % is locked: it is a permanent record', OLD.month
      USING ERRCODE = 'PR002', HINT = 'Correct it with an adjustment in the next run.';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.headcount <> 0 OR NEW.gross_paise <> 0 OR NEW.deductions_paise <> 0 THEN
      RAISE EXCEPTION 'a payroll run starts as an empty draft' USING ERRCODE = 'PR001';
    END IF;
    IF EXISTS (SELECT 1 FROM payroll_runs r WHERE r.school_id = NEW.school_id AND r.month >= NEW.month) THEN
      RAISE EXCEPTION 'payroll for % or a later month already exists', NEW.month
        USING ERRCODE = 'PR001', HINT = 'Payroll months go forward, one run each.';
    END IF;
    -- None skipped: a month left out behind a later one could never be paid.
    IF EXISTS (SELECT 1 FROM payroll_runs r WHERE r.school_id = NEW.school_id)
       AND NEW.month <> (SELECT to_char((max(r.month) || '-01')::date + interval '1 month', 'YYYY-MM')
                           FROM payroll_runs r WHERE r.school_id = NEW.school_id) THEN
      RAISE EXCEPTION 'payroll months are run in order: % is not the month after the latest run', NEW.month
        USING ERRCODE = 'PR001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.school_id <> OLD.school_id OR NEW.month <> OLD.month OR NEW.origin <> OLD.origin
     OR NEW.month_days <> OLD.month_days OR NEW.created_at <> OLD.created_at
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_by_name <> OLD.created_by_name THEN
    RAISE EXCEPTION 'a payroll run''s school, month and origin never change' USING ERRCODE = 'PR001';
  END IF;
  IF OLD.status IN ('locked', 'published') THEN
    -- Frozen. The one change left is publishing a locked run: its status and who published it, nothing else.
    IF OLD.status = 'locked' AND NEW.status = 'published'
       AND (to_jsonb(NEW) - 'status' - 'published_by' - 'published_by_name' - 'published_at' - 'updated_at')
         = (to_jsonb(OLD) - 'status' - 'published_by' - 'published_by_name' - 'published_at' - 'updated_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'the payroll run for % is locked: it never changes', OLD.month
      USING ERRCODE = 'PR002', HINT = 'Correct it with an adjustment in the next run.';
  END IF;
  IF NOT (
    (OLD.status = 'draft' AND NEW.status IN ('draft', 'calculated'))
    OR (OLD.status = 'calculated' AND NEW.status IN ('calculated', 'locked'))
  ) THEN
    RAISE EXCEPTION 'a payroll run cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'PR001', HINT = 'draft → calculated → locked → published.';
  END IF;
  IF NEW.status = 'locked' THEN
    SELECT count(*), coalesce(sum(p.gross_paise), 0), coalesce(sum(p.deductions_paise), 0),
           coalesce(sum(p.net_paise), 0), count(*) FILTER (WHERE p.net_paise < 0)
      INTO v_count, v_gross, v_deductions, v_net, v_negative
      FROM payslips p WHERE p.school_id = NEW.school_id AND p.run_id = NEW.id;
    IF v_count = 0 THEN
      RAISE EXCEPTION 'the payroll run for % has no payslips to lock', NEW.month USING ERRCODE = 'PR001';
    END IF;
    IF v_negative > 0 THEN
      RAISE EXCEPTION 'the payroll run for % has a payslip that pays less than nothing', NEW.month USING ERRCODE = 'PR001';
    END IF;
    IF v_count <> NEW.headcount OR v_gross <> NEW.gross_paise OR v_deductions <> NEW.deductions_paise
       OR v_net <> NEW.net_paise THEN
      RAISE EXCEPTION 'the totals of the payroll run for % are not the sum of its payslips', NEW.month
        USING ERRCODE = 'PR001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM payslips p
        LEFT JOIN (SELECT l.payslip_id,
                          coalesce(sum(l.amount_paise) FILTER (WHERE l.kind = 'earning'), 0) AS earned,
                          coalesce(sum(l.amount_paise) FILTER (WHERE l.kind = 'deduction'), 0) AS taken
                     FROM payslip_lines l WHERE l.school_id = NEW.school_id AND l.run_id = NEW.id
                    GROUP BY l.payslip_id) s ON s.payslip_id = p.id
       WHERE p.school_id = NEW.school_id AND p.run_id = NEW.id
         AND (coalesce(s.earned, 0) <> p.gross_paise OR coalesce(s.taken, 0) <> p.deductions_paise)
    ) THEN
      RAISE EXCEPTION 'a payslip of the payroll run for % does not add up to its lines', NEW.month USING ERRCODE = 'PR001';
    END IF;
    -- Every claim on a payslip is still what the payslip pays: approved, set for this month's payroll, not paid some
    -- other way meanwhile. The rows are locked first, so a payout racing this lock waits and then meets the claim
    -- guard (staff_claims_payroll_guard) instead of paying the claim a second time.
    PERFORM 1 FROM staff_claims c
      WHERE c.school_id = NEW.school_id
        AND c.id IN (SELECT l.claim_id FROM payslip_lines l
                      WHERE l.school_id = NEW.school_id AND l.run_id = NEW.id AND l.claim_id IS NOT NULL)
        FOR UPDATE;
    IF EXISTS (
      SELECT 1 FROM payslip_lines l JOIN staff_claims c ON c.school_id = l.school_id AND c.id = l.claim_id
       WHERE l.school_id = NEW.school_id AND l.run_id = NEW.id
         AND (NEW.origin = 'run' AND (c.status <> 'approved' OR c.payout IS DISTINCT FROM 'payroll'
                                      OR c.payroll_month IS DISTINCT FROM NEW.month)
              OR c.amount_paise <> l.amount_paise)
    ) THEN
      RAISE EXCEPTION 'a claim on a payslip of the payroll run for % is no longer set to be paid with it', NEW.month
        USING ERRCODE = 'PR003';
    END IF;
    -- No loan is ever recovered beyond its principal: this run's instalments with every locked run's before it.
    IF EXISTS (
      SELECT 1 FROM staff_loans ln
       WHERE ln.school_id = NEW.school_id
         AND EXISTS (SELECT 1 FROM payslip_lines l
                      WHERE l.school_id = ln.school_id AND l.loan_id = ln.id AND l.run_id = NEW.id)
         AND (SELECT coalesce(sum(l.amount_paise), 0)
                FROM payslip_lines l JOIN payroll_runs r ON r.school_id = l.school_id AND r.id = l.run_id
               WHERE l.school_id = ln.school_id AND l.loan_id = ln.id
                 AND (r.id = NEW.id OR r.status IN ('locked', 'published'))) > ln.principal_paise
    ) THEN
      RAISE EXCEPTION 'the payroll run for % recovers more of a loan than is owed', NEW.month USING ERRCODE = 'PR001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- Payslips and their lines belong to a run that is still open; once it is locked they are frozen for every writer.
CREATE FUNCTION payslips_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_school uuid;
  v_run uuid;
  v_status text;
  v_staff uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_school := OLD.school_id;
    v_run := OLD.run_id;
    IF payroll_purge_allowed(v_school) THEN
      RETURN OLD;
    END IF;
  ELSE
    v_school := NEW.school_id;
    v_run := NEW.run_id;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '% rows are written once: calculate the run again instead', TG_TABLE_NAME USING ERRCODE = 'PR002';
  END IF;
  -- Locks the run's row against a concurrent lock of the run: one of the two waits and then sees the other.
  SELECT r.status INTO v_status FROM payroll_runs r WHERE r.school_id = v_school AND r.id = v_run FOR SHARE;
  IF NOT FOUND THEN
    -- No run this role can see: row-level security or the foreign key refuses the row next (a row of another school,
    -- or of no run). Nothing is decided here.
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  IF v_status IN ('locked', 'published') THEN
    RAISE EXCEPTION 'this payroll run is locked: its payslips never change' USING ERRCODE = 'PR002',
      HINT = 'Correct it with an adjustment in the next run.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  -- A line's claim, adjustment or loan is the payslip's own person's.
  IF TG_TABLE_NAME = 'payslip_lines' THEN
    SELECT p.staff_id INTO v_staff FROM payslips p WHERE p.school_id = NEW.school_id AND p.id = NEW.payslip_id;
    IF (NEW.claim_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM staff_claims c
          WHERE c.school_id = NEW.school_id AND c.id = NEW.claim_id AND c.staff_id = v_staff
            AND c.amount_paise = NEW.amount_paise))
       OR (NEW.adjustment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payroll_adjustments a
          WHERE a.school_id = NEW.school_id AND a.id = NEW.adjustment_id AND a.staff_id = v_staff
            AND a.status = 'pending' AND a.amount_paise = NEW.amount_paise AND a.kind = NEW.kind))
       OR (NEW.loan_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM staff_loans ln
          WHERE ln.school_id = NEW.school_id AND ln.id = NEW.loan_id AND ln.staff_id = v_staff AND ln.status = 'active'))
    THEN
      RAISE EXCEPTION 'a payslip line names a claim, adjustment or loan that is not this person''s, or not as recorded'
        USING ERRCODE = 'PR001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- A template version or a person's structure in force in a locked month is history: it never changes.
CREATE FUNCTION payroll_structure_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_school uuid;
  v_locked text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF payroll_purge_allowed(OLD.school_id) THEN
      RETURN OLD;
    END IF;
    v_school := OLD.school_id;
  ELSE
    v_school := NEW.school_id;
  END IF;
  v_locked := payroll_last_locked_month(v_school);
  IF v_locked IS NOT NULL AND (
       (TG_OP <> 'DELETE' AND NEW.effective_month <= v_locked) OR (TG_OP <> 'INSERT' AND OLD.effective_month <= v_locked)
     ) THEN
    RAISE EXCEPTION 'payroll is locked up to %: a salary structure in force then never changes', v_locked
      USING ERRCODE = 'PR002', HINT = 'Make the change effective from a later month.';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.school_id <> OLD.school_id OR NEW.effective_month <> OLD.effective_month) THEN
    RAISE EXCEPTION 'a salary structure''s school and month never change' USING ERRCODE = 'PR001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;

-- A loan only ever changes by being cancelled; an adjustment by being applied by a locked run that has it, or cancelled.
CREATE FUNCTION payroll_entries_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF payroll_purge_allowed(OLD.school_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION '% is a permanent record: DELETE is not allowed', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation', HINT = 'Cancel it instead.';
  END IF;
  IF OLD.status <> (CASE TG_TABLE_NAME WHEN 'staff_loans' THEN 'active' ELSE 'pending' END) THEN
    RAISE EXCEPTION 'this % is closed: it never changes', TG_TABLE_NAME USING ERRCODE = 'PR002';
  END IF;
  IF TG_TABLE_NAME = 'staff_loans' THEN
    IF NEW.status <> 'cancelled'
       OR (to_jsonb(NEW) - 'status' - 'cancelled_by' - 'cancelled_by_name' - 'cancelled_at' - 'cancel_reason')
       <> (to_jsonb(OLD) - 'status' - 'cancelled_by' - 'cancelled_by_name' - 'cancelled_at' - 'cancel_reason') THEN
      RAISE EXCEPTION 'a loan only changes by being cancelled' USING ERRCODE = 'PR001';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'applied_run_id' - 'cancelled_by' - 'cancelled_by_name' - 'cancelled_at' - 'cancel_reason')
     <> (to_jsonb(OLD) - 'status' - 'applied_run_id' - 'cancelled_by' - 'cancelled_by_name' - 'cancelled_at' - 'cancel_reason') THEN
    RAISE EXCEPTION 'an adjustment only changes by being applied or cancelled' USING ERRCODE = 'PR001';
  END IF;
  IF NEW.status = 'applied' THEN
    IF NOT EXISTS (
      SELECT 1 FROM payslip_lines l JOIN payroll_runs r ON r.school_id = l.school_id AND r.id = l.run_id
       WHERE l.school_id = NEW.school_id AND l.adjustment_id = NEW.id AND r.id = NEW.applied_run_id
         AND r.status IN ('locked', 'published')
    ) THEN
      RAISE EXCEPTION 'an adjustment is applied only by a locked run that has it' USING ERRCODE = 'PR001';
    END IF;
  ELSIF NEW.status = 'cancelled' THEN
    -- Not while a run is carrying it: discard or recalculate that run first.
    IF EXISTS (SELECT 1 FROM payslip_lines l WHERE l.school_id = NEW.school_id AND l.adjustment_id = NEW.id) THEN
      RAISE EXCEPTION 'this adjustment is in a payroll run' USING ERRCODE = 'PR002';
    END IF;
  ELSE
    RAISE EXCEPTION 'an adjustment only changes by being applied or cancelled' USING ERRCODE = 'PR001';
  END IF;
  RETURN NEW;
END
$$;

-- Bank accounts and templates are kept: DELETE only under the purge.
CREATE FUNCTION payroll_records_guard_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF payroll_purge_allowed(OLD.school_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is a payroll record: DELETE is not allowed', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END
$$;

-- Claims and payroll (header, 7).
CREATE FUNCTION staff_claims_payroll_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_month text;
BEGIN
  SELECT r.month INTO v_month
    FROM payslip_lines l JOIN payroll_runs r ON r.school_id = l.school_id AND r.id = l.run_id
   WHERE l.school_id = OLD.school_id AND l.claim_id = OLD.id AND r.status IN ('locked', 'published');
  IF FOUND THEN
    IF (to_jsonb(NEW) - 'updated_at') = (to_jsonb(OLD) - 'updated_at') THEN
      RETURN NEW;
    END IF;
    -- The one change: the run's own settlement.
    IF OLD.status = 'approved' AND NEW.status = 'paid' AND NEW.payout = 'payroll' AND OLD.payout = 'payroll'
       AND NEW.payroll_month = OLD.payroll_month AND NEW.payroll_month = v_month THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'this claim is in the locked payroll of %: it is paid with it, and no other way', v_month
      USING ERRCODE = 'PR003';
  END IF;
  -- Not in a locked run. It can't be set for a month whose payroll is locked, nor marked paid with it.
  IF NEW.payout = 'payroll' AND NEW.payroll_month IS NOT NULL
     AND (OLD.payout IS DISTINCT FROM 'payroll' OR OLD.payroll_month IS DISTINCT FROM NEW.payroll_month
          OR (OLD.status = 'approved' AND NEW.status = 'paid'))
     AND EXISTS (SELECT 1 FROM payroll_runs r
                  WHERE r.school_id = NEW.school_id AND r.month = NEW.payroll_month
                    AND r.status IN ('locked', 'published')) THEN
    RAISE EXCEPTION 'the payroll of % is locked without this claim', NEW.payroll_month
      USING ERRCODE = 'PR003', HINT = 'Choose a later month, or pay it separately.';
  END IF;
  RETURN NEW;
END
$$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['payroll_purge_allowed(uuid)', 'payroll_last_locked_month(uuid)', 'payroll_runs_guard()',
                           'payslips_guard()', 'payroll_structure_guard()', 'payroll_entries_guard()',
                           'payroll_records_guard_delete()', 'staff_claims_payroll_guard()'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, %I, pg_temp', f, current_schema());
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION payroll_no_truncate() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payroll_purge_allowed(uuid), payroll_last_locked_month(uuid) TO app_user, platform_app;

CREATE TRIGGER payroll_runs_guard BEFORE INSERT OR UPDATE OR DELETE ON payroll_runs
  FOR EACH ROW EXECUTE FUNCTION payroll_runs_guard();
CREATE TRIGGER payslips_guard BEFORE INSERT OR UPDATE OR DELETE ON payslips
  FOR EACH ROW EXECUTE FUNCTION payslips_guard();
CREATE TRIGGER payslip_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON payslip_lines
  FOR EACH ROW EXECUTE FUNCTION payslips_guard();
CREATE TRIGGER salary_template_versions_guard BEFORE INSERT OR UPDATE OR DELETE ON salary_template_versions
  FOR EACH ROW EXECUTE FUNCTION payroll_structure_guard();
CREATE TRIGGER staff_salary_structures_guard BEFORE INSERT OR UPDATE OR DELETE ON staff_salary_structures
  FOR EACH ROW EXECUTE FUNCTION payroll_structure_guard();
CREATE TRIGGER staff_loans_guard BEFORE UPDATE OR DELETE ON staff_loans
  FOR EACH ROW EXECUTE FUNCTION payroll_entries_guard();
CREATE TRIGGER payroll_adjustments_guard BEFORE UPDATE OR DELETE ON payroll_adjustments
  FOR EACH ROW EXECUTE FUNCTION payroll_entries_guard();
CREATE TRIGGER staff_bank_accounts_no_delete BEFORE DELETE ON staff_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION payroll_records_guard_delete();
CREATE TRIGGER salary_templates_no_delete BEFORE DELETE ON salary_templates
  FOR EACH ROW EXECUTE FUNCTION payroll_records_guard_delete();
CREATE TRIGGER staff_claims_payroll_guard BEFORE UPDATE ON staff_claims
  FOR EACH ROW EXECUTE FUNCTION staff_claims_payroll_guard();

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['salary_templates', 'salary_template_versions', 'staff_salary_structures',
                           'staff_bank_accounts', 'staff_loans', 'payroll_adjustments', 'payroll_runs', 'payslips',
                           'payslip_lines'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION payroll_no_truncate()',
                   t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
END
$$;
ALTER TABLE payroll_runs ENABLE ALWAYS TRIGGER payroll_runs_guard;
ALTER TABLE payslips ENABLE ALWAYS TRIGGER payslips_guard;
ALTER TABLE payslip_lines ENABLE ALWAYS TRIGGER payslip_lines_guard;
ALTER TABLE salary_template_versions ENABLE ALWAYS TRIGGER salary_template_versions_guard;
ALTER TABLE staff_salary_structures ENABLE ALWAYS TRIGGER staff_salary_structures_guard;
ALTER TABLE staff_loans ENABLE ALWAYS TRIGGER staff_loans_guard;
ALTER TABLE payroll_adjustments ENABLE ALWAYS TRIGGER payroll_adjustments_guard;
ALTER TABLE staff_bank_accounts ENABLE ALWAYS TRIGGER staff_bank_accounts_no_delete;
ALTER TABLE salary_templates ENABLE ALWAYS TRIGGER salary_templates_no_delete;
ALTER TABLE staff_claims ENABLE ALWAYS TRIGGER staff_claims_payroll_guard;

-- ── updated_at, isolation, grants ───────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER salary_templates_updated_at BEFORE UPDATE ON salary_templates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER staff_bank_accounts_updated_at BEFORE UPDATE ON staff_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
-- Named to run after payroll_runs_guard (triggers fire in name order), which compares the row before this stamps it.
CREATE TRIGGER payroll_runs_updated_at BEFORE UPDATE ON payroll_runs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation('salary_templates');
SELECT enable_school_isolation('salary_template_versions');
SELECT enable_school_isolation('staff_salary_structures');
SELECT enable_school_isolation('staff_bank_accounts');
SELECT enable_school_isolation('staff_loans');
SELECT enable_school_isolation('payroll_adjustments');
SELECT enable_school_isolation('payroll_runs');
SELECT enable_school_isolation('payslips', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('payslip_lines', ARRAY['select', 'insert', 'delete']);

-- DELETE: a draft or calculated run and its payslips (discard, recalculate), a structure or version not yet in a
-- locked month, and the seed's --reset (through the guards above). Nothing else is ever deleted.
GRANT SELECT, INSERT, DELETE ON salary_templates, salary_template_versions, staff_salary_structures, staff_bank_accounts,
  staff_loans, payroll_adjustments, payroll_runs, payslips, payslip_lines TO app_user;
GRANT UPDATE (name, description, basic_min_paise, basic_max_paise, sort_order) ON salary_templates TO app_user;
GRANT UPDATE (components, summary, created_by, created_by_name, created_at) ON salary_template_versions TO app_user;
GRANT UPDATE (template_id, basic_pay_paise, tds_monthly_paise, created_by, created_by_name, created_at)
  ON staff_salary_structures TO app_user;
GRANT UPDATE (holder_name, bank_name, ifsc, account_sealed, account_last4, account_fingerprint, updated_by,
              updated_by_name)
  ON staff_bank_accounts TO app_user;
GRANT UPDATE (status, cancelled_by, cancelled_by_name, cancelled_at, cancel_reason) ON staff_loans TO app_user;
GRANT UPDATE (status, applied_run_id, cancelled_by, cancelled_by_name, cancelled_at, cancel_reason)
  ON payroll_adjustments TO app_user;
GRANT UPDATE (status, working_days, working_weekdays, not_on_payroll, as_of, pay_date, calc_digest, headcount, gross_paise, deductions_paise, net_paise,
              calculated_by, calculated_by_name, calculated_at, locked_by, locked_by_name, locked_at, published_by,
              published_by_name, published_at)
  ON payroll_runs TO app_user;
-- Payslips and their lines are never updated: calculating again replaces them.
GRANT SELECT ON salary_templates, salary_template_versions, staff_salary_structures, staff_bank_accounts, staff_loans,
  payroll_adjustments, payroll_runs, payslips, payslip_lines TO platform_app;

-- ── 9. notifications and message_log ────────────────────────────────────────────────────────────────────────────────
-- Every value each constraint allows today is kept; this prompt's are added (built from the constraint itself).

DO $$
DECLARE
  v_def text;
  v_values text[];
  v_list text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
    FROM pg_constraint c
   WHERE c.conname = 'notifications_title_key_check' AND c.conrelid = 'notifications'::regclass;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('notice.absent' = ANY (v_values)) OR NOT ('notice.claimPaid' = ANY (v_values)) THEN
    RAISE EXCEPTION '0029: could not read the values of notifications_title_key_check from %', v_def;
  END IF;
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || ARRAY['notice.payslip']) AS t(v)) x;
  ALTER TABLE notifications DROP CONSTRAINT notifications_title_key_check;
  EXECUTE format(
    'ALTER TABLE notifications ADD CONSTRAINT notifications_title_key_check CHECK (title_key IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE notifications VALIDATE CONSTRAINT notifications_title_key_check;

  SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
    FROM pg_constraint c
   WHERE c.conname = 'message_log_purpose_check' AND c.conrelid = 'message_log'::regclass;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('sign_in_code' = ANY (v_values)) OR NOT ('staff_claim' = ANY (v_values)) THEN
    RAISE EXCEPTION '0029: could not read the values of message_log_purpose_check from %', v_def;
  END IF;
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || ARRAY['payslip']) AS t(v)) x;
  ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
  EXECUTE format(
    'ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (purpose IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;
END
$$;

-- ── 10. The training sandbox’s reset deletes payroll too ─────────────────────────────────────────────────────────
-- 0027’s function (the latest), word for word, plus the block marked 0029 (after staff_attendance, before the leave
-- and claims it names). The app.ledger_purge and app.exam_purge sections are untouched. CREATE OR REPLACE keeps the
-- owner and the grants; the search_path setting is set again below (a replaced function loses its SET clauses).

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
  -- 0029: payroll names the claims and the staff deleted below: lines first (they name payslips, claims, adjustments
  -- and loans), then payslips, adjustments (they name the run that applied them), runs, loans, each person’s salary
  -- structure and bank account. Locked runs and their payslips are permanent records: deleted under their own
  -- documented bypass (this is a training sandbox, whose payroll is not real pay). Salary templates stay (structure).
  PERFORM set_config('app.payroll_purge', p_school_id::text, true);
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
