-- 0017: fee setup, fee accounts and the fee ledger (Prompt 16; PRD FEE-1, FEE-2, CORE-4 opening balances).
-- Forward-only: never edit this file once merged; add a new numbered migration instead. (Numbered by the main session
-- at merge.)
--
-- Money is integer paise (bigint) everywhere, with CHECKs: never negative where it can't be, never more than ₹1 crore
-- for one amount. The rules that turn a structure into an account are shared/fee-ledger.ts.
--
-- 1. fee_structures: a class's fees for an academic year, versioned. An edit never changes a version: it adds the next
--    one (heads and instalments copied with the change), so "changes apply to new accounts only" holds by
--    construction: an account names the version it was generated from, and its charges are already in the ledger.
-- 2. fee_heads: a structure version's heads (Tuition, Transport, Activities, Exam ...): annual amount, how it is
--    billed (termly, annual, monthly, one time) and a category (tuition for the sibling rule; transport for bus users
--    only).
-- 3. instalments: a structure version's instalment plan (Term 1 on 10 Jun ...).
-- 4. route_fees: a route's annual transport fee for the year (a simple route → amount table: the transport module
--    stays v1.1). student_routes: which students ride which route this year (from the demo's records; real schools'
--    assignment arrives with transport), so accounts charge transport to bus users only.
-- 5. one_time_heads: the year's one-time charges for new admissions (admission fee, caution deposit).
-- 6. concession_rules: versioned per year like structures. The sibling rule (rule_key 'sibling', automatic) is applied
--    when accounts are generated: 10% of tuition capped at ₹3,000 by default, set per school.
-- 7. fee_accounts: one per student per year: the structure version, the transport fee and the sibling rule version it
--    was generated with. Never updated. There is NO balance column: a balance is the sum of the ledger.
-- 8. ledger_entries: the fee ledger, APPEND-ONLY. Charges (per instalment), concessions (per instalment, naming their
--    rule), opening balances (one per student, imported), payments made before School OS (imported with the school's
--    records, never as receipts: receipts are Prompt 17's gapless series), and reversals. A mistake is never edited or
--    deleted: a reversal entry names the entry it cancels (same account, the exact opposite amount: a composite
--    foreign key and CHECKs), with a reason, and an entry can be reversed once.
--
--    Append-only is enforced for every role, the owner and superusers included: statement-level triggers reject
--    UPDATE and TRUNCATE, and a row-level trigger rejects DELETE, all ENABLE ALWAYS (session_replication_role =
--    replica doesn't skip them). app_user has no UPDATE grant at all.
--
--    The other fee tables are financial records too: the same row-level DELETE guard (and a TRUNCATE refusal) is on
--    all of them, so a structure version, a head or an account an entry relies on can't be deleted either.
--
--    THE ONE BYPASS, documented: a DELETE of a row (the ledger or any fee table) is allowed only when BOTH hold:
--      (a) the transaction has set app.ledger_purge to that row's school id (set_config(..., true): transaction-local),
--      (b) that school is the demo school (is_demo), a training sandbox (is_training) or a draft school that has
--          never started setup (lifecycle_state = 'draft'): schools whose fee data is not real money.
--    The demo reset and the seed's --reset (src/db/seed/load.ts deleteSchoolRows) and reset_training_sandbox below
--    set it right before deleting a school's fee data wholesale (the ledger first) and clear it straight after; a source scan keeps the
--    setting to those places. Any role can set a custom setting, so (a) only stops accidents; (b) is the guarantee:
--    a school in setup, UAT, handover, live, suspended or offboarded can never lose a ledger row, whoever asks. DDL
--    (dropping or disabling a trigger) remains possible for the owner, migrator, as for audit_log: we rely on DDL
--    going through reviewed migrations only.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys, an index for each foreign key,
-- forced RLS through enable_school_isolation (with 0006's read-only policies for suspended schools), explicit grants.
-- app_user gets DELETE on these tables only for the seed's --reset and the demo reset; no route deletes fee data.
--
-- 9. reset_training_sandbox (as 0015 left it) also deletes the sandbox's fee data, ledger first (under the bypass).
SET LOCAL ROLE migrator;

-- ── 1–3. Structures, heads, instalments ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE fee_structures (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  class_id uuid NOT NULL,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 100000),
  source text NOT NULL CHECK (source IN ('seed', 'edit', 'copy_previous_year')),
  -- The year a copy came from ("2025-26").
  copied_from text CHECK (copied_from IS NULL OR copied_from ~ '^\d{4}-\d{2}$'),
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- An account's structure must be of the account's year.
  UNIQUE (school_id, academic_year_id, id),
  -- One row per version. Leads with school_id; also the index for the year foreign key.
  CONSTRAINT fee_structures_one_version UNIQUE (school_id, academic_year_id, class_id, version),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  CHECK ((source = 'copy_previous_year') = (copied_from IS NOT NULL))
);
CREATE INDEX fee_structures_class_idx ON fee_structures (school_id, class_id);

CREATE TABLE fee_heads (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  structure_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 20),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 40),
  category text NOT NULL CHECK (category IN ('tuition', 'transport', 'other')),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 1000000000),
  frequency text NOT NULL CHECK (frequency IN ('termly', 'annual', 'monthly', 'one_time')),
  UNIQUE (school_id, id),
  -- In order; leads with school_id; also the index for the structure foreign key.
  CONSTRAINT fee_heads_position UNIQUE (school_id, structure_id, position),
  FOREIGN KEY (school_id, structure_id) REFERENCES fee_structures (school_id, id)
);
CREATE UNIQUE INDEX fee_heads_name_idx ON fee_heads (school_id, structure_id, lower(name));
-- At most one tuition head (the sibling rule's base) and one transport head per structure.
CREATE UNIQUE INDEX fee_heads_one_per_category_idx ON fee_heads (school_id, structure_id, category)
  WHERE category <> 'other';

CREATE TABLE instalments (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  structure_id uuid NOT NULL,
  seq smallint NOT NULL CHECK (seq BETWEEN 1 AND 12),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 40),
  due_date date NOT NULL,
  UNIQUE (school_id, id),
  CONSTRAINT instalments_seq UNIQUE (school_id, structure_id, seq),
  -- A ledger entry's instalment must be of its account's structure (the ledger's key below).
  UNIQUE (school_id, structure_id, id),
  FOREIGN KEY (school_id, structure_id) REFERENCES fee_structures (school_id, id)
);

-- ── 4. Route fees and who rides ─────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE route_fees (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  route_key text NOT NULL CHECK (route_key ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 80),
  area text CHECK (area IS NULL OR (btrim(area) <> '' AND length(area) <= 80)),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 1000000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, academic_year_id, id),
  -- Leads with school_id; also the index for the year foreign key.
  CONSTRAINT route_fees_one_per_route UNIQUE (school_id, academic_year_id, route_key),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id)
);

CREATE TABLE student_routes (
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  student_id uuid NOT NULL,
  route_fee_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- One route per student per year. Leads with school_id; also the index for the year foreign key.
  PRIMARY KEY (school_id, academic_year_id, student_id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  -- The route must be of the same year.
  FOREIGN KEY (school_id, academic_year_id, route_fee_id) REFERENCES route_fees (school_id, academic_year_id, id)
);
CREATE INDEX student_routes_student_idx ON student_routes (school_id, student_id);
CREATE INDEX student_routes_route_idx ON student_routes (school_id, academic_year_id, route_fee_id);

-- ── 5. One-time heads ───────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE one_time_heads (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 20),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 40),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 1000000000),
  refundable boolean NOT NULL DEFAULT false,
  note text CHECK (note IS NULL OR length(note) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- Leads with school_id; also the index for the year foreign key.
  CONSTRAINT one_time_heads_position UNIQUE (school_id, academic_year_id, position),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id)
);

-- ── 6. Concession rules (versioned per year) ────────────────────────────────────────────────────────────────────────

CREATE TABLE concession_rules (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  rule_key text NOT NULL CHECK (rule_key ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 100000),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 60),
  kind text NOT NULL CHECK (kind IN ('percent', 'fixed', 'discretionary')),
  -- percent: basis points (1,000 = 10%); fixed: paise off the annual fee; discretionary: the request says how much.
  percent_bp integer CHECK (percent_bp BETWEEN 1 AND 10000),
  amount_paise bigint CHECK (amount_paise BETWEEN 1 AND 1000000000),
  cap_paise bigint CHECK (cap_paise BETWEEN 1 AND 1000000000),
  applies_to text NOT NULL CHECK (applies_to IN ('tuition', 'all')),
  -- Applied by School OS without a request: 'sibling' when accounts are generated.
  automatic text CHECK (automatic IN ('sibling')),
  eligibility text NOT NULL CHECK (btrim(eligibility) <> '' AND length(eligibility) <= 300),
  approver_role text NOT NULL CHECK (approver_role IN ('accountant', 'principal', 'admin')),
  active boolean NOT NULL,
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- Leads with school_id; also the index for the year foreign key.
  CONSTRAINT concession_rules_one_version UNIQUE (school_id, academic_year_id, rule_key, version),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  CHECK ((kind = 'percent') = (percent_bp IS NOT NULL)),
  CHECK ((kind = 'fixed') = (amount_paise IS NOT NULL)),
  CHECK (cap_paise IS NULL OR kind = 'percent'),
  -- The sibling rule is the rule keyed 'sibling', and it is a percentage.
  CHECK ((rule_key = 'sibling') = (automatic IS NOT DISTINCT FROM 'sibling')),
  CHECK (automatic IS NULL OR kind = 'percent')
);

-- ── 7. Fee accounts ─────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE fee_accounts (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  student_id uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  structure_id uuid NOT NULL,
  -- The route's annual fee when generated (bus users only); null: no transport.
  route_fee_id uuid,
  transport_paise bigint CHECK (transport_paise BETWEEN 1 AND 1000000000),
  -- The sibling rule version applied, if the student got it.
  sibling_rule_id uuid,
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One account per student per year. Leads with school_id; also the index for the student foreign key.
  CONSTRAINT fee_accounts_one_per_year UNIQUE (school_id, student_id, academic_year_id),
  -- A ledger entry for an instalment names the account's structure (the ledger's key below).
  UNIQUE (school_id, id, structure_id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, academic_year_id, structure_id) REFERENCES fee_structures (school_id, academic_year_id, id),
  FOREIGN KEY (school_id, academic_year_id, route_fee_id) REFERENCES route_fees (school_id, academic_year_id, id),
  FOREIGN KEY (school_id, sibling_rule_id) REFERENCES concession_rules (school_id, id),
  CHECK ((route_fee_id IS NULL) = (transport_paise IS NULL))
);
CREATE INDEX fee_accounts_year_idx ON fee_accounts (school_id, academic_year_id, structure_id);
CREATE INDEX fee_accounts_route_idx ON fee_accounts (school_id, academic_year_id, route_fee_id);
CREATE INDEX fee_accounts_rule_idx ON fee_accounts (school_id, sibling_rule_id);

-- ── 8. The ledger (append-only) ─────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE ledger_entries (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  -- The order entries went in (assigned at insert, not at the transaction's start): "since the import" means a
  -- higher entry_no, whatever the clocks say. GENERATED ALWAYS: an insert that names it is refused unless it says
  -- OVERRIDING SYSTEM VALUE, which no code does (a guard against mistakes, not against a compromised app_user).
  entry_no bigint GENERATED ALWAYS AS IDENTITY,
  account_id uuid NOT NULL,
  entry_type text NOT NULL
    CHECK (entry_type IN ('charge', 'concession', 'opening_balance', 'imported_payment', 'reversal')),
  -- Signed: positive is owed, negative is paid, conceded or credited.
  amount_paise bigint NOT NULL CHECK (amount_paise <> 0 AND amount_paise BETWEEN -1000000000 AND 1000000000),
  instalment_id uuid,
  -- Charges and concessions: the account's structure, which the instalment must belong to.
  structure_id uuid,
  concession_rule_id uuid,
  -- The day it counts from: when a charge was raised, a payment made, a balance struck.
  effective_on date NOT NULL,
  description text NOT NULL CHECK (btrim(description) <> '' AND length(description) <= 200),
  note text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 500)),
  -- Imported payments: how it was paid (cash, UPI ...).
  payment_mode text CHECK (payment_mode IN ('upi', 'card', 'netbanking', 'cash', 'cheque', 'dd')),
  -- Reversals: the entry cancelled, its amount (to tie the two together), and why.
  reverses_entry_id uuid,
  reversed_amount_paise bigint,
  -- The cancelled entry's type: never a reversal (a reversal is never reversed).
  reversed_entry_type text CHECK (reversed_entry_type IN ('charge', 'concession', 'opening_balance', 'imported_payment')),
  reason text CHECK (reason IS NULL OR (btrim(reason) <> '' AND length(reason) <= 500)),
  -- Written by an import (opening balances): the batch.
  import_batch_id uuid,
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- The target of a reversal's key: an entry of the same account, with its amount.
  CONSTRAINT ledger_entries_reversal_target UNIQUE (school_id, account_id, id, amount_paise, entry_type),
  -- An entry is reversed at most once.
  CONSTRAINT ledger_entries_reversed_once UNIQUE (school_id, reverses_entry_id),
  FOREIGN KEY (school_id, account_id) REFERENCES fee_accounts (school_id, id),
  FOREIGN KEY (school_id, account_id, structure_id) REFERENCES fee_accounts (school_id, id, structure_id),
  FOREIGN KEY (school_id, structure_id, instalment_id) REFERENCES instalments (school_id, structure_id, id),
  FOREIGN KEY (school_id, concession_rule_id) REFERENCES concession_rules (school_id, id),
  FOREIGN KEY (school_id, import_batch_id) REFERENCES import_batches (school_id, id),
  FOREIGN KEY (school_id, account_id, reverses_entry_id, reversed_amount_paise, reversed_entry_type)
    REFERENCES ledger_entries (school_id, account_id, id, amount_paise, entry_type),
  CHECK ((instalment_id IS NULL) = (structure_id IS NULL)),
  -- What each type of entry is.
  CHECK (entry_type <> 'charge' OR (amount_paise > 0 AND instalment_id IS NOT NULL)),
  CHECK (entry_type <> 'concession' OR (amount_paise < 0 AND instalment_id IS NOT NULL AND concession_rule_id IS NOT NULL)),
  CHECK (entry_type <> 'opening_balance' OR instalment_id IS NULL),
  CHECK (entry_type <> 'imported_payment' OR (amount_paise < 0 AND instalment_id IS NULL AND payment_mode IS NOT NULL)),
  CHECK ((entry_type = 'reversal') = (reverses_entry_id IS NOT NULL)),
  CHECK (
    entry_type <> 'reversal'
    OR (reversed_amount_paise IS NOT NULL AND reversed_entry_type IS NOT NULL AND amount_paise = -reversed_amount_paise
        AND reason IS NOT NULL)
  ),
  CHECK (reversed_amount_paise IS NULL OR entry_type = 'reversal'),
  CHECK (reversed_entry_type IS NULL OR entry_type = 'reversal'),
  CHECK (concession_rule_id IS NULL OR entry_type = 'concession'),
  CHECK (payment_mode IS NULL OR entry_type = 'imported_payment'),
  CHECK (import_batch_id IS NULL OR entry_type IN ('opening_balance', 'reversal'))
);
-- An account's ledger in order (every balance read), and the account foreign key.
CREATE INDEX ledger_entries_account_idx ON ledger_entries (school_id, account_id, created_at);
CREATE INDEX ledger_entries_instalment_idx ON ledger_entries (school_id, structure_id, instalment_id);
CREATE INDEX ledger_entries_entry_no_idx ON ledger_entries (school_id, account_id, entry_no);
CREATE INDEX ledger_entries_structure_idx ON ledger_entries (school_id, account_id, structure_id);
CREATE INDEX ledger_entries_rule_idx ON ledger_entries (school_id, concession_rule_id);
CREATE INDEX ledger_entries_batch_idx ON ledger_entries (school_id, import_batch_id);
CREATE INDEX ledger_entries_reverses_idx
  ON ledger_entries (school_id, account_id, reverses_entry_id, reversed_amount_paise, reversed_entry_type);
-- The school's entries by day (reports, Prompt 20).
CREATE INDEX ledger_entries_effective_idx ON ledger_entries (school_id, effective_on);
-- An account's opening balances (the import allows one that isn't reversed per student).
CREATE INDEX ledger_entries_opening_idx ON ledger_entries (school_id, account_id) WHERE entry_type = 'opening_balance';

-- Append-only, for every role (see the header). UPDATE and TRUNCATE: statement-level, so they refuse even when the
-- statement matches no rows.
CREATE FUNCTION ledger_entries_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation', HINT = 'Record a reversal entry instead.';
END
$$;
CREATE TRIGGER ledger_entries_no_update BEFORE UPDATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_entries_append_only();
CREATE TRIGGER ledger_entries_no_truncate BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_entries_append_only();

-- DELETE: refused unless the transaction asked for its school's fee data to be purged and that data isn't real money
-- (the bypass in the header). Row-level, so it sees each row's school. The same guard is on every fee table (below):
-- structures, heads, instalments, routes, riders, one-time heads, rules and accounts are financial records too.
CREATE FUNCTION fee_records_guard_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('app.ledger_purge', true) IS DISTINCT FROM OLD.school_id::text
     OR NOT EXISTS (
       SELECT 1 FROM schools s
        WHERE s.id = OLD.school_id AND (s.is_demo OR s.is_training OR s.lifecycle_state = 'draft')
     ) THEN
    RAISE EXCEPTION '% is a financial record: DELETE is not allowed', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation', HINT = 'Record a new version or a reversal entry instead.';
  END IF;
  RETURN OLD;
END
$$;
DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION fee_records_guard_delete() SET search_path = pg_catalog, %I, pg_temp', current_schema()
  );
END
$$;
ALTER TABLE ledger_entries ENABLE ALWAYS TRIGGER ledger_entries_no_update;
ALTER TABLE ledger_entries ENABLE ALWAYS TRIGGER ledger_entries_no_truncate;
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ledger_entries', 'fee_accounts', 'student_routes', 'instalments', 'fee_heads', 'fee_structures', 'route_fees',
    'one_time_heads', 'concession_rules'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION fee_records_guard_delete()', t || '_no_delete', t
    );
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_delete');
    -- TRUNCATE skips row triggers: refused outright on every other fee table too.
    IF t <> 'ledger_entries' THEN
      EXECUTE format(
        'CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION ledger_entries_append_only()',
        t || '_no_truncate', t
      );
      EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
    END IF;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION ledger_entries_append_only() FROM PUBLIC;
REVOKE ALL ON FUNCTION fee_records_guard_delete() FROM PUBLIC;

-- ── updated_at, isolation, grants ───────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER route_fees_updated_at BEFORE UPDATE ON route_fees FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation('fee_structures');
SELECT enable_school_isolation('fee_heads');
SELECT enable_school_isolation('instalments');
SELECT enable_school_isolation('route_fees');
SELECT enable_school_isolation('student_routes');
SELECT enable_school_isolation('one_time_heads');
SELECT enable_school_isolation('concession_rules');
SELECT enable_school_isolation('fee_accounts');
SELECT enable_school_isolation('ledger_entries');

-- Structures, heads, instalments, rules, accounts and the ledger are written once and never updated (a change is a
-- new version, a mistake a reversal). DELETE is for the seed's --reset and the demo reset only (no route deletes; the
-- ledger's trigger refuses it outside the bypass).
GRANT SELECT, INSERT, DELETE ON fee_structures, fee_heads, instalments, one_time_heads, concession_rules,
  fee_accounts, ledger_entries, route_fees, student_routes TO app_user;
-- A route's fee changes in place (audited): accounts already generated keep the transport fee they were made with.
GRANT UPDATE (amount_paise) ON route_fees TO app_user;
GRANT SELECT ON fee_structures, fee_heads, instalments, one_time_heads, concession_rules, fee_accounts, ledger_entries,
  route_fees, student_routes TO platform_app;

-- ── 9. The training sandbox's reset deletes fee data too ────────────────────────────────────────────────────────────
-- As in 0015 (notifications, imports, the timetable, attendance, head counts, leave and staff attendance included),
-- with the fee ledger, accounts, routes, rules and structures emptied before the students and import batches they
-- refer to. CREATE OR REPLACE keeps the owner and the grants; the search_path setting is set again below (a replaced
-- function loses its SET clauses).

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
