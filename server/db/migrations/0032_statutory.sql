-- 0032: statutory deductions and exports (Prompt 30; PRD HR-5).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Money is integer paise. No rate, wage ceiling or slab is a constant in the code: each is a field of a RULE, a rule
-- is a row here in force from a payroll month, and shared/statutory-rules.ts only applies the rule it is handed.
--
-- 1. platform_statutory_rules: the platform's dated defaults for every school (EPF, ESI) or every school of a state
--    (professional tax). Append-only for every writer: a rule is never rewritten, a change is a new dated row. Seeded
--    below with the figures Prompt 30 names; `source` says where each figure came from and what was NOT given.
-- 2. statutory_rules: a school's own dated rule of a kind (its own slabs, a rate it was told to use, the scheme
--    switched off). The rule in force in a payroll month is the one with the latest effective month at or before it,
--    the school's winning a tie. Like a salary structure, a rule in force in a LOCKED month can never be inserted,
--    changed or deleted (statutory_dated_guard), so a change always takes effect from a later month.
-- 3. school_statutory_settings: the school's own registrations that a file carries (its TAN on the TDS files, its
--    professional tax registration on the PT statement). Not secrets; the school enters them. (The EPF and ESI files
--    carry no employer code: each is uploaded under the establishment's own sign-in.)
-- 4. staff_statutory_ids: a person's PAN, UAN and ESI insured-person number. Each is sealed by the application
--    (AES-256-GCM, the helper that seals salary account numbers) before it reaches the database; only the last four
--    characters are in clear. Never in a list; opened for one audited "show" and for the audited files.
-- 5. staff_tds_entries: TDS entered by hand for one person for one month (Prompt 30: "TDS entered by hand per
--    employee per month"). A month without an entry takes the standing monthly amount on the person's structure
--    (0029). An entry for a locked month never changes.
-- 6. payroll_runs.statutory: the rules a run was calculated with, kept on the run. A locked month's rules are the
--    ones it was locked with whatever is entered afterwards, and a later run that returns pay for the month works its
--    contributions out by them.
-- 7. payslip_statutory: what each payslip's month comes to under the rules: the wages each contribution was worked
--    out on, the employee's deductions (the same paise as the payslip's pf / esi / pt / tds lines: checked when the
--    run locks) and the EMPLOYER's contributions, which are on no payslip line. One row for the payslip's own month
--    and one per earlier locked month it returns pay for. Written with the payslips, frozen with them (the same
--    guard): the statutory files are made from these rows of LOCKED runs and from nothing else.
-- 8. reset_training_sandbox: the latest function, plus this migration's rows that name the staff it deletes.
-- 9. Every school table here is hidden from a support view (0031), like the payroll tables.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys with an index each, forced RLS
-- through enable_school_isolation (with 0006's read-only policies for suspended schools), explicit grants.
SET LOCAL ROLE migrator;

-- ── 1. The platform's dated defaults ────────────────────────────────────────────────────────────────────────────────

CREATE TABLE platform_statutory_rules (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('epf', 'esi', 'pt')),
  -- Professional tax is a state's: the state whose slabs these are (schools.state). NULL for EPF and ESI.
  state text CHECK (state IS NULL OR (btrim(state) <> '' AND length(state) <= 60)),
  -- "2026-04": the first payroll month the rule applies to.
  effective_month text NOT NULL CHECK (effective_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- shared/statutory-rules.ts EpfRule / EsiRule / PtRule.
  rule jsonb NOT NULL CHECK (jsonb_typeof(rule) = 'object'),
  -- Where every figure in the rule came from, and what it leaves for the school to enter.
  source text NOT NULL CHECK (btrim(source) <> '' AND length(source) <= 1200),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'pt') = (state IS NOT NULL))
);
CREATE UNIQUE INDEX platform_statutory_rules_one_per_month
  ON platform_statutory_rules (kind, coalesce(state, ''), effective_month);

CREATE FUNCTION platform_statutory_rules_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'platform_statutory_rules is append-only: a rule is never rewritten, add a new dated row'
    USING ERRCODE = 'restrict_violation';
END
$$;
REVOKE ALL ON FUNCTION platform_statutory_rules_append_only() FROM PUBLIC;
CREATE TRIGGER platform_statutory_rules_append_only BEFORE UPDATE OR DELETE ON platform_statutory_rules
  FOR EACH ROW EXECUTE FUNCTION platform_statutory_rules_append_only();
CREATE TRIGGER platform_statutory_rules_no_truncate BEFORE TRUNCATE ON platform_statutory_rules
  FOR EACH STATEMENT EXECUTE FUNCTION platform_statutory_rules_append_only();
ALTER TABLE platform_statutory_rules ENABLE ALWAYS TRIGGER platform_statutory_rules_append_only;
ALTER TABLE platform_statutory_rules ENABLE ALWAYS TRIGGER platform_statutory_rules_no_truncate;

-- No school data and no school_id: every school reads the same rows. Written by migrations only.
GRANT SELECT ON platform_statutory_rules TO app_user, platform_app;

-- In force from April 2026: the first month of the 2026-27 financial year, before any month School OS runs.
-- Every figure below is named by Prompt 30 unless its `source` says otherwise. What the prompt does not give is NOT
-- filled in from memory: it is left for the school to enter (HR → Statutory), and the source says so.
INSERT INTO platform_statutory_rules (id, kind, state, effective_month, rule, source) VALUES
  ('019d4657-3000-7000-8000-000000000001', 'epf', NULL, '2026-04',
   '{"enabled": true, "employeeBp": 1200, "employerBp": 1200, "epsBp": null, "wageCeilingPaise": 1500000,
     "wageCodes": ["basic"], "rounding": "nearest_rupee", "dueDay": 15}'::jsonb,
   'Prompt 30: "EPF (12% of wages capped at ₹15,000)". Not from the prompt: the employer''s share (equal to the employee''s, as the mock''s Statutory tab shows it), PF wages = basic pay and rounding to the nearest rupee (as Prompt 29 and the mock worked PF out), and the due day (the mock''s "Due by 15"). The pension (EPS) share of the employer''s contribution is named nowhere: it is not set, and the ECR file can''t be made until the school enters it. Administration and EDLI charges are not worked out.'),
  ('019d4657-3000-7000-8000-000000000002', 'esi', NULL, '2026-04',
   '{"enabled": false, "employeeBp": 75, "employerBp": 325, "wageCeilingPaise": 2100000, "rounding": "up_rupee",
     "dueDay": 15}'::jsonb,
   'Prompt 30: "ESI (0.75% and 3.25% for wages up to ₹21,000)". SWITCHED OFF until the school says it is covered: whether a school is under ESI depends on its state and its registration, and nothing may be taken from pay on a guess; the school switches it on under HR → Statutory. Not from the prompt: rounding up to the next rupee (as the mock worked the employee''s share out; applied to the employer''s share too, person by person) and the due day (the mock''s "Due by 15"). Contribution periods (cover that continues to the end of a half-year after pay crosses the ceiling) are not worked out.'),
  ('019d4657-3000-7000-8000-000000000003', 'pt', 'Karnataka', '2026-04',
   '{"enabled": true, "state": "Karnataka", "slabs": [{"fromPaise": 0, "amountPaise": 0},
     {"fromPaise": 2500000, "amountPaise": 20000}], "dueDay": 20}'::jsonb,
   'Prompt 30 names Karnataka and "slabs as data" but gives no figure. The slab is the mock''s and Prompt 29''s: ₹200 a month when the month''s gross pay is ₹25,000 or more, nothing below it; the due day is the mock''s "Due by 20". No month has a different amount here (a slab can carry one). To be confirmed against the state''s current schedule before a school files.');

-- ── 2. A school's own dated rules ───────────────────────────────────────────────────────────────────────────────────

CREATE TABLE statutory_rules (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  kind text NOT NULL CHECK (kind IN ('epf', 'esi', 'pt')),
  effective_month text NOT NULL CHECK (effective_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- shared/statutory-rules.ts, validated by the API (ruleProblem).
  rule jsonb NOT NULL CHECK (jsonb_typeof(rule) = 'object'),
  -- Why: the notification, the accountant's advice.
  note text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 300)),
  -- Accounts are users.id without a foreign key (users are platform-level, and the row outlives an account).
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> '' AND length(created_by_name) <= 200),
  created_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  -- One rule of a kind per month. Leads with school_id.
  CONSTRAINT statutory_rules_one_per_month UNIQUE (school_id, kind, effective_month)
);

-- ── 3. The school's registrations ───────────────────────────────────────────────────────────────────────────────────

CREATE TABLE school_statutory_settings (
  school_id uuid PRIMARY KEY REFERENCES schools (id),
  -- TAN: four letters, five digits, a letter.
  tan text CHECK (tan ~ '^[A-Z]{4}[0-9]{5}[A-Z]$'),
  -- As the registration certificate writes it (the shape varies by state): copied into the statement, not checked
  -- against any portal.
  pt_registration text CHECK (pt_registration ~ '^[A-Z0-9/-]{5,25}$'),
  updated_by uuid,
  updated_by_name text CHECK (updated_by_name IS NULL OR (btrim(updated_by_name) <> '' AND length(updated_by_name) <= 200)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ── 4. A person's identifiers ───────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE staff_statutory_ids (
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  -- Each: 'v1:<key id>:<iv>:<ciphertext>:<tag>' (src/auth/crypto.ts encryptSecret), never the value itself; the
  -- value's last four characters in clear; and a keyed hash of the value within the school (HMAC under a key derived
  -- from AUTH_SECRET), so the same number can't be put on two people without anything being opened.
  pan_sealed text CHECK (pan_sealed LIKE 'v1:%' AND length(pan_sealed) <= 400),
  pan_last4 text CHECK (pan_last4 ~ '^[0-9A-Z]{4}$'),
  pan_fingerprint text CHECK (pan_fingerprint ~ '^[0-9a-f]{64}$'),
  uan_sealed text CHECK (uan_sealed LIKE 'v1:%' AND length(uan_sealed) <= 400),
  uan_last4 text CHECK (uan_last4 ~ '^[0-9]{4}$'),
  uan_fingerprint text CHECK (uan_fingerprint ~ '^[0-9a-f]{64}$'),
  esi_ip_sealed text CHECK (esi_ip_sealed LIKE 'v1:%' AND length(esi_ip_sealed) <= 400),
  esi_ip_last4 text CHECK (esi_ip_last4 ~ '^[0-9]{4}$'),
  esi_ip_fingerprint text CHECK (esi_ip_fingerprint ~ '^[0-9a-f]{64}$'),
  updated_by uuid,
  updated_by_name text CHECK (updated_by_name IS NULL OR (btrim(updated_by_name) <> '' AND length(updated_by_name) <= 200)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- One row per person. Leads with school_id; also the index for the staff foreign key.
  PRIMARY KEY (school_id, staff_id),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  CHECK ((pan_sealed IS NULL) = (pan_last4 IS NULL) AND (pan_sealed IS NULL) = (pan_fingerprint IS NULL)),
  CHECK ((uan_sealed IS NULL) = (uan_last4 IS NULL) AND (uan_sealed IS NULL) = (uan_fingerprint IS NULL)),
  CHECK ((esi_ip_sealed IS NULL) = (esi_ip_last4 IS NULL) AND (esi_ip_sealed IS NULL) = (esi_ip_fingerprint IS NULL))
);
-- One person per PAN, UAN and insured-person number in a school: a number typed onto a second person is refused.
CREATE UNIQUE INDEX staff_statutory_ids_one_pan ON staff_statutory_ids (school_id, pan_fingerprint)
  WHERE pan_fingerprint IS NOT NULL;
CREATE UNIQUE INDEX staff_statutory_ids_one_uan ON staff_statutory_ids (school_id, uan_fingerprint)
  WHERE uan_fingerprint IS NOT NULL;
CREATE UNIQUE INDEX staff_statutory_ids_one_esi_ip ON staff_statutory_ids (school_id, esi_ip_fingerprint)
  WHERE esi_ip_fingerprint IS NOT NULL;

-- ── 5. TDS by hand, per person per month ────────────────────────────────────────────────────────────────────────────

CREATE TABLE staff_tds_entries (
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  month text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- Zero is an entry too: no TDS this month, whatever the structure's standing amount.
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 0 AND 1000000000),
  note text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 200)),
  updated_by uuid,
  updated_by_name text NOT NULL CHECK (btrim(updated_by_name) <> '' AND length(updated_by_name) <= 200),
  updated_at timestamptz NOT NULL,
  -- One entry per person per month. Leads with school_id; also the index for the staff foreign key.
  PRIMARY KEY (school_id, staff_id, month),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id)
);

-- ── 6, 7. What a run was calculated with, and what each payslip came to ─────────────────────────────────────────────

-- { "rules": StatutoryRules, "origins": { epf, esi, pt: { origin, effectiveMonth } | null } }. NULL: a run from before
-- this migration, or a history run (paid before School OS: nothing was calculated here).
ALTER TABLE payroll_runs ADD COLUMN statutory jsonb CHECK (statutory IS NULL OR jsonb_typeof(statutory) = 'object');
GRANT UPDATE (statutory) ON payroll_runs TO app_user;

CREATE TABLE payslip_statutory (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  payslip_id uuid NOT NULL,
  run_id uuid NOT NULL,
  staff_id uuid NOT NULL,
  -- The payslip's own month, or an earlier locked month it returns pay for.
  for_month text NOT NULL CHECK (for_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- Whether the row is the payslip's own month (the one row that carries TDS, the days and the basis below).
  own boolean NOT NULL,
  pf_applies boolean NOT NULL,
  esi_applies boolean NOT NULL,
  pt_applies boolean NOT NULL,
  -- The month's gross pay from the structure (own), or the pay returned for the month (an earlier one).
  gross_wages_paise bigint NOT NULL CHECK (gross_wages_paise >= 0),
  pf_wages_paise bigint NOT NULL CHECK (pf_wages_paise >= 0),
  eps_wages_paise bigint NOT NULL CHECK (eps_wages_paise >= 0),
  edli_wages_paise bigint NOT NULL CHECK (edli_wages_paise >= 0),
  pf_employee_paise bigint NOT NULL CHECK (pf_employee_paise >= 0),
  -- The employer's share, on no payslip line: to the pension scheme, and to the provident fund.
  eps_employer_paise bigint NOT NULL CHECK (eps_employer_paise >= 0),
  epf_employer_paise bigint NOT NULL CHECK (epf_employer_paise >= 0),
  esi_wages_paise bigint NOT NULL CHECK (esi_wages_paise >= 0),
  esi_employee_paise bigint NOT NULL CHECK (esi_employee_paise >= 0),
  esi_employer_paise bigint NOT NULL CHECK (esi_employer_paise >= 0),
  pt_paise bigint NOT NULL CHECK (pt_paise >= 0),
  tds_paise bigint NOT NULL DEFAULT 0 CHECK (tds_paise >= 0),
  -- Whole days of loss of pay in the month (the ECR's non-contributing days).
  ncp_days smallint NOT NULL DEFAULT 0 CHECK (ncp_days BETWEEN 0 AND 31),
  -- The full-month amounts (paise) of the PF wage components: what a later run settles this month's PF wages from.
  pf_full jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(pf_full) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One row per payslip per month it is for.
  CONSTRAINT payslip_statutory_one_per_month UNIQUE (school_id, payslip_id, for_month),
  -- ON DELETE CASCADE: the previous release recalculates and discards an OPEN run by deleting its payslips, knowing
  -- nothing of this table; the rows go with them. A locked run's payslips can't be deleted at all (0029's guard), and
  -- the cascaded delete of a row meets this table's own guard too.
  FOREIGN KEY (school_id, payslip_id, run_id) REFERENCES payslips (school_id, id, run_id) ON DELETE CASCADE,
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  CHECK (own OR (tds_paise = 0 AND ncp_days = 0)),
  CHECK (pf_wages_paise >= eps_wages_paise AND pf_wages_paise >= edli_wages_paise)
);
-- A run's rows (the files read a locked run's, a page at a time). Also what a month has been contributed for so far.
CREATE INDEX payslip_statutory_run_idx ON payslip_statutory (school_id, run_id, for_month);
CREATE INDEX payslip_statutory_staff_idx ON payslip_statutory (school_id, staff_id, for_month);
-- The index for the payslip foreign key (school, payslip, run).
CREATE INDEX payslip_statutory_payslip_idx ON payslip_statutory (school_id, payslip_id, run_id);
-- Exactly one own row per payslip.
CREATE UNIQUE INDEX payslip_statutory_one_own ON payslip_statutory (school_id, payslip_id) WHERE own;

-- ── Guards ──────────────────────────────────────────────────────────────────────────────────────────────────────────

-- A school's rule in force in a locked month, and a TDS entry for one, are history: they never change. TG_ARGV[0] is
-- the row's month column.
CREATE FUNCTION statutory_dated_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_school uuid;
  v_locked text;
  v_new text;
  v_old text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF payroll_purge_allowed(OLD.school_id) THEN
      RETURN OLD;
    END IF;
    v_school := OLD.school_id;
  ELSE
    v_school := NEW.school_id;
    v_new := to_jsonb(NEW) ->> TG_ARGV[0];
  END IF;
  IF TG_OP <> 'INSERT' THEN
    v_old := to_jsonb(OLD) ->> TG_ARGV[0];
  END IF;
  v_locked := payroll_last_locked_month(v_school);
  IF v_locked IS NOT NULL AND ((v_new IS NOT NULL AND v_new <= v_locked) OR (v_old IS NOT NULL AND v_old <= v_locked)) THEN
    RAISE EXCEPTION 'payroll is locked up to %: what a locked month was worked out with never changes', v_locked
      USING ERRCODE = 'PR002', HINT = 'Make the change effective from a later month.';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.school_id <> OLD.school_id OR v_new <> v_old) THEN
    RAISE EXCEPTION '% rows keep their school and month', TG_TABLE_NAME USING ERRCODE = 'PR001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;

-- When a run locks: every payslip has its own-month row, and the employee's side of the rows is to the paisa what
-- the payslip's lines took (pf, esi, pt, tds). A run with no rows at all is one from before this migration, or a
-- history run loaded without them: nothing to check, and no statutory file can be made from it.
CREATE FUNCTION payroll_runs_statutory_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.statutory IS NULL
     AND NOT EXISTS (SELECT 1 FROM payslip_statutory s WHERE s.school_id = NEW.school_id AND s.run_id = NEW.id) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1 FROM payslips p
     WHERE p.school_id = NEW.school_id AND p.run_id = NEW.id
       AND NOT EXISTS (SELECT 1 FROM payslip_statutory s
                        WHERE s.school_id = p.school_id AND s.payslip_id = p.id AND s.own AND s.for_month = p.month
                          AND s.staff_id = p.staff_id)
  ) OR EXISTS (
    SELECT 1 FROM payslip_statutory s
     WHERE s.school_id = NEW.school_id AND s.run_id = NEW.id
       AND ((s.own AND s.for_month <> NEW.month) OR (NOT s.own AND s.for_month >= NEW.month))
  ) THEN
    RAISE EXCEPTION 'a payslip of the payroll run for % has no statutory record of its own month', NEW.month
      USING ERRCODE = 'PR001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM payslips p
      LEFT JOIN (SELECT l.payslip_id,
                        coalesce(sum(l.amount_paise) FILTER (WHERE l.code = 'pf'), 0) AS pf,
                        coalesce(sum(l.amount_paise) FILTER (WHERE l.code = 'esi'), 0) AS esi,
                        coalesce(sum(l.amount_paise) FILTER (WHERE l.code = 'pt'), 0) AS pt,
                        coalesce(sum(l.amount_paise) FILTER (WHERE l.code = 'tds'), 0) AS tds
                   FROM payslip_lines l
                  WHERE l.school_id = NEW.school_id AND l.run_id = NEW.id AND l.kind = 'deduction'
                  GROUP BY l.payslip_id) l ON l.payslip_id = p.id
      LEFT JOIN (SELECT s.payslip_id, sum(s.pf_employee_paise) AS pf, sum(s.esi_employee_paise) AS esi,
                        sum(s.pt_paise) AS pt, sum(s.tds_paise) AS tds
                   FROM payslip_statutory s WHERE s.school_id = NEW.school_id AND s.run_id = NEW.id
                  GROUP BY s.payslip_id) s ON s.payslip_id = p.id
     WHERE p.school_id = NEW.school_id AND p.run_id = NEW.id
       AND (coalesce(l.pf, 0) <> coalesce(s.pf, 0) OR coalesce(l.esi, 0) <> coalesce(s.esi, 0)
            OR coalesce(l.pt, 0) <> coalesce(s.pt, 0) OR coalesce(l.tds, 0) <> coalesce(s.tds, 0))
  ) THEN
    RAISE EXCEPTION 'a payslip of the payroll run for % does not take what its statutory record says', NEW.month
      USING ERRCODE = 'PR001';
  END IF;
  RETURN NEW;
END
$$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['statutory_dated_guard()', 'payroll_runs_statutory_guard()'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, %I, pg_temp', f, current_schema());
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;

CREATE TRIGGER statutory_rules_guard BEFORE INSERT OR UPDATE OR DELETE ON statutory_rules
  FOR EACH ROW EXECUTE FUNCTION statutory_dated_guard('effective_month');
CREATE TRIGGER staff_tds_entries_guard BEFORE INSERT OR UPDATE OR DELETE ON staff_tds_entries
  FOR EACH ROW EXECUTE FUNCTION statutory_dated_guard('month');
-- Frozen with its run, by the guard that freezes payslips and their lines (0029): no insert, update or delete once
-- the run is locked, whoever asks; never an update at all.
CREATE TRIGGER payslip_statutory_guard BEFORE INSERT OR UPDATE OR DELETE ON payslip_statutory
  FOR EACH ROW EXECUTE FUNCTION payslips_guard();
-- Named to run after payroll_runs_guard (triggers fire in name order) and before payroll_runs_updated_at.
CREATE TRIGGER payroll_runs_statutory_guard BEFORE UPDATE ON payroll_runs
  FOR EACH ROW WHEN (NEW.status = 'locked' AND OLD.status = 'calculated')
  EXECUTE FUNCTION payroll_runs_statutory_guard();
-- Identifiers and registrations are kept: DELETE only under the purge (0029's guard).
CREATE TRIGGER staff_statutory_ids_no_delete BEFORE DELETE ON staff_statutory_ids
  FOR EACH ROW EXECUTE FUNCTION payroll_records_guard_delete();
CREATE TRIGGER school_statutory_settings_no_delete BEFORE DELETE ON school_statutory_settings
  FOR EACH ROW EXECUTE FUNCTION payroll_records_guard_delete();

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['statutory_rules', 'school_statutory_settings', 'staff_statutory_ids', 'staff_tds_entries',
                           'payslip_statutory'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION payroll_no_truncate()',
                   t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
END
$$;
ALTER TABLE statutory_rules ENABLE ALWAYS TRIGGER statutory_rules_guard;
ALTER TABLE staff_tds_entries ENABLE ALWAYS TRIGGER staff_tds_entries_guard;
ALTER TABLE payslip_statutory ENABLE ALWAYS TRIGGER payslip_statutory_guard;
ALTER TABLE payroll_runs ENABLE ALWAYS TRIGGER payroll_runs_statutory_guard;
ALTER TABLE staff_statutory_ids ENABLE ALWAYS TRIGGER staff_statutory_ids_no_delete;
ALTER TABLE school_statutory_settings ENABLE ALWAYS TRIGGER school_statutory_settings_no_delete;

-- ── updated_at, isolation, grants ───────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER school_statutory_settings_updated_at BEFORE UPDATE ON school_statutory_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER staff_statutory_ids_updated_at BEFORE UPDATE ON staff_statutory_ids
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation('statutory_rules');
SELECT enable_school_isolation('school_statutory_settings');
SELECT enable_school_isolation('staff_statutory_ids');
SELECT enable_school_isolation('staff_tds_entries');
SELECT enable_school_isolation('payslip_statutory', ARRAY['select', 'insert', 'delete']);

-- A support view (0031) never reads a row of these: they are pay and identifiers, like the payroll tables 0031 hides
-- (its RESTRICTIVE policy, table by table: "any future table with secrets must be added to the hidden list"). Writes
-- are already refused in a support view by 0031's app_school_writable() for every school table.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['statutory_rules', 'school_statutory_settings', 'staff_statutory_ids', 'staff_tds_entries',
                           'payslip_statutory'] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON %I AS RESTRICTIVE FOR SELECT TO app_user USING (NOT (SELECT app_support_view()))',
      t || '_hidden_in_support_view', t
    );
  END LOOP;
END
$$;

-- DELETE: a rule or a TDS entry not yet in a locked month, an open run's statutory rows (discard, recalculate), and
-- the seed's --reset (through the guards above).
GRANT SELECT, INSERT, DELETE ON statutory_rules, school_statutory_settings, staff_statutory_ids, staff_tds_entries,
  payslip_statutory TO app_user;
GRANT UPDATE (rule, note, created_by, created_by_name, created_at) ON statutory_rules TO app_user;
GRANT UPDATE (tan, pt_registration, updated_by, updated_by_name) ON school_statutory_settings TO app_user;
GRANT UPDATE (pan_sealed, pan_last4, pan_fingerprint, uan_sealed, uan_last4, uan_fingerprint, esi_ip_sealed, esi_ip_last4,
              esi_ip_fingerprint, updated_by, updated_by_name)
  ON staff_statutory_ids TO app_user;
GRANT UPDATE (amount_paise, note, updated_by, updated_by_name, updated_at) ON staff_tds_entries TO app_user;
-- payslip_statutory is never updated: calculating again replaces the rows.
GRANT SELECT ON statutory_rules, school_statutory_settings, staff_statutory_ids, staff_tds_entries, payslip_statutory
  TO platform_app;

-- ── 8. The training sandbox’s reset deletes the statutory rows too ────────────────────────────────────────────────
-- 0029’s function (the latest), word for word, plus the three deletes marked 0032, all inside its app.payroll_purge
-- section: payslip_statutory first (before the payslip lines and payslips), and staff_tds_entries and
-- staff_statutory_ids after the bank accounts (before the staff they name). The app.ledger_purge and app.exam_purge
-- sections are untouched. CREATE OR REPLACE keeps the owner and the grants; the search_path setting is set again below
-- (a replaced function loses its SET clauses).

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
