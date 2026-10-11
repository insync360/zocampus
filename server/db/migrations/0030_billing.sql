-- 0030: billing and GST invoices (Prompt 32; PRD BILL-3, BILL-4).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- The platform's invoices to schools. Ten tables of the platform's own, for the platform console only: none is a school
-- table. app_user gets no grant and no policy on any of them, so no school session can read or write a row
-- (leak.test.ts and billing.test.ts check it). platform_app has no BYPASSRLS; it reads and writes them through the
-- policies below. This migration adds NO SECURITY DEFINER function: every function here is a trigger or a helper that
-- runs as its caller.
--
--  1. billing_settings: the supplier's own details as they print on an invoice (legal name, address, state, GSTIN,
--     bank details, the SAC codes, payment terms and the grace period). One row, entered by a platform owner in the
--     console and audited there (platform_audit). Every field may be empty; an invoice can't be issued until the
--     required ones are in (the API refuses, and billing_invoices' own CHECKs want them on the invoice).
--  2. schools.billing_email: where a school's invoices and reminders are sent. The platform's to set.
--  3. billing_number_series: the next number of each series (invoice, credit_note) in each financial year (April to
--     March). A row moves only one step forward, for every role (a trigger): a number is never given twice and none is
--     skipped. The API takes the row FOR UPDATE inside the document's own transaction, so a failed issue rolls its
--     number back with everything else: the series is gapless.
--  4. billing_invoice_drafts: a month's invoice prepared for the owner's review. Not a financial record: it has no
--     number, it is rebuilt freely and deleted when it is issued or no longer applies.
--  5. billing_invoices, billing_invoice_lines: an issued tax invoice and its lines. APPEND-ONLY: UPDATE, DELETE and
--     TRUNCATE are refused for every role, the owner (migrator) included, by triggers that are ENABLE ALWAYS. One
--     standing invoice per school per month: UNIQUE (school_id, period_month, revision), and a later revision is
--     accepted only when the one before it has been credited in full. A month can be invoiced only once its usage
--     month is closed (a foreign key to usage_months), and never for the demo school, a training sandbox or a school
--     whose billing has not started (BL001). The triggers also check, in the database:
--       - the number: the financial year of the invoice date, the printed form, taken from the series in this very
--         transaction, the one before it issued on or before this date (BL002);
--       - the GST arithmetic of every line: 18%, as CGST 9% + SGST 9% when the place of supply is the supplier's
--         state and IGST 18% otherwise, each component rounded half up to the paisa on its own (BL005);
--       - that a messaging line is exactly what the closed usage month billed the school on that channel, from the
--         day its billing started (BL005);
--       - that a subscription line never covers a day another standing subscription line of the school already
--         covers, so no day is invoiced twice whatever order months are issued in (BL008);
--       - that the invoice's totals are exactly the sums of its lines, checked when the transaction commits, so a line
--         can never be added to an invoice afterwards (BL004).
--  6. billing_credit_notes, billing_credit_note_lines: the only correction of an issued invoice. Append-only, numbered
--     from their own series. A line credits part of one invoice line: never more than is left on it, with the tax the
--     shared rule gives (shared/billing.ts creditForLine), and crediting everything left credits exactly the tax left,
--     so a full credit reverses the invoice to the paisa (BL006).
--  7. billing_payments, billing_payment_reversals: payments recorded by hand against an invoice (date, mode,
--     reference), and the reversal of one recorded by mistake. Append-only; a payment can't exceed what is outstanding
--     (BL007). It is dated from the invoice date (for a replacement, from the date of the month's first invoice, so a
--     payment made against the invoice it replaces can be recorded again on it with its true date). The balance is always derived: total - credit notes - payments not reversed. Nothing stores it.
--  8. billing_notices: each time an invoice or a reminder was sent to the school (through the message gateway), and
--     whether a real email provider took it or only the logging stub did (live).
--  9. message_log.purpose gains 'platform_invoice' (the platform's own email to a school about its invoice: never
--     billed to the school, shared/uat.ts SYSTEM_PURPOSES).
--
-- reset_training_sandbox is NOT changed: a training sandbox is never invoiced, so it has no billing rows to delete.
SET LOCAL ROLE migrator;

-- ── Helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────────

-- One advisory lock per key, held to the end of the transaction: 'school-month:<school>:<YYYY-MM>' (issuing a month),
-- 'invoice:<id>' (credit notes, payments and reversals of one invoice), 'school-cover:<school>' (a subscription line's
-- check that no other standing line covers its days), 'drafts:<YYYY-MM>' and 'settings' (the API's own). The key includes this schema's
-- billing_invoices table (its oid), so the tests' throwaway schemas in one database don't share locks.
CREATE FUNCTION billing_lock(p_key text) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('billing:' || ('billing_invoices'::regclass::oid)::text || ':' || p_key, 0)
  );
END
$$;

-- The April-March financial year a date falls in: 2026-04-01 -> '2026-27' (shared/billing.ts financialYearOf).
CREATE FUNCTION billing_financial_year(p_day date) RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT y::text || '-' || lpad(((y + 1) % 100)::text, 2, '0')
    FROM (SELECT CASE WHEN extract(month FROM p_day) >= 4 THEN extract(year FROM p_day)::int
                      ELSE extract(year FROM p_day)::int - 1 END AS y) fy
$$;

-- The printed number: INV/26-27/00001, CRN/26-27/00001 (shared/billing.ts billingDocumentNo).
CREATE FUNCTION billing_document_no(p_series text, p_financial_year text, p_seq integer) RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE p_series WHEN 'invoice' THEN 'INV' WHEN 'credit_note' THEN 'CRN' END
         || '/' || substr(p_financial_year, 3) || '/'
         || CASE WHEN p_seq < 100000 THEN lpad(p_seq::text, 5, '0') ELSE p_seq::text END
$$;

-- amount x basis points, rounded half up to the paisa (shared/billing.ts ratePaise).
CREATE FUNCTION billing_rate_paise(p_amount bigint, p_rate_bp integer) RETURNS bigint
LANGUAGE sql IMMUTABLE
AS $$
  SELECT (p_amount * p_rate_bp + 5000) / 10000
$$;

-- Append-only: no UPDATE, DELETE or TRUNCATE, for anyone.
CREATE FUNCTION billing_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation',
          HINT = 'An issued document never changes. Correct an invoice with a credit note; reverse a payment.';
END
$$;

-- ── 1. The supplier's details ───────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE billing_settings (
  -- One row.
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  legal_name text CHECK (btrim(legal_name) <> '' AND length(legal_name) <= 200),
  trade_name text CHECK (btrim(trade_name) <> '' AND length(trade_name) <= 200),
  address text CHECK (btrim(address) <> '' AND length(address) <= 300),
  city text CHECK (btrim(city) <> '' AND length(city) <= 100),
  -- A state's name, as shared/onboarding-catalog.ts INDIAN_STATES has it (the API checks the list).
  state text CHECK (btrim(state) <> '' AND length(state) <= 60),
  pincode text CHECK (pincode ~ '^[1-9][0-9]{5}$'),
  gstin text CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  email text CHECK (email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' AND length(email) <= 254),
  phone text CHECK (btrim(phone) <> '' AND length(phone) <= 20),
  bank_account_name text CHECK (btrim(bank_account_name) <> '' AND length(bank_account_name) <= 200),
  bank_name text CHECK (btrim(bank_name) <> '' AND length(bank_name) <= 100),
  bank_account_number text CHECK (bank_account_number ~ '^[0-9]{6,18}$'),
  bank_ifsc text CHECK (bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  bank_branch text CHECK (btrim(bank_branch) <> '' AND length(bank_branch) <= 100),
  -- Services Accounting Codes (chapter 99), as the owner's accountant confirmed them.
  sac_subscription text CHECK (sac_subscription ~ '^99[0-9]{4}$'),
  sac_messaging text CHECK (sac_messaging ~ '^99[0-9]{4}$'),
  -- Days from the invoice date to the due date; days from the due date to the end of the grace period.
  payment_terms_days smallint NOT NULL DEFAULT 15 CHECK (payment_terms_days BETWEEN 0 AND 90),
  grace_days smallint NOT NULL DEFAULT 7 CHECK (grace_days BETWEEN 0 AND 60),
  updated_by uuid NOT NULL REFERENCES platform_users (id),
  updated_at timestamptz NOT NULL
);
CREATE INDEX billing_settings_updated_by_idx ON billing_settings (updated_by);
CREATE TRIGGER billing_settings_no_truncate BEFORE TRUNCATE ON billing_settings
  FOR EACH STATEMENT EXECUTE FUNCTION billing_append_only();
ALTER TABLE billing_settings ENABLE ALWAYS TRIGGER billing_settings_no_truncate;

-- ── 2. Where a school's invoices go ─────────────────────────────────────────────────────────────────────────────────

ALTER TABLE schools
  ADD COLUMN billing_email text
    CHECK (billing_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' AND length(billing_email) <= 254);
GRANT UPDATE (billing_email) ON schools TO platform_app;

-- ── 3. The series ───────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE billing_number_series (
  series text NOT NULL CHECK (series IN ('invoice', 'credit_note')),
  financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  -- The next number to give.
  next_value integer NOT NULL DEFAULT 1 CHECK (next_value BETWEEN 1 AND 1000000),
  PRIMARY KEY (series, financial_year)
);

CREATE FUNCTION billing_series_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.next_value <> 1 THEN
      RAISE EXCEPTION 'a billing series starts at 1' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.next_value = OLD.next_value + 1
     AND NEW.series = OLD.series
     AND NEW.financial_year = OLD.financial_year THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'billing_number_series only moves forward one number at a time (% refused)', TG_OP
    USING ERRCODE = 'restrict_violation', HINT = 'A number once given is never given again, and none is skipped.';
END
$$;
CREATE TRIGGER billing_series_guard BEFORE INSERT OR UPDATE OR DELETE ON billing_number_series
  FOR EACH ROW EXECUTE FUNCTION billing_series_guard();
CREATE TRIGGER billing_number_series_no_truncate BEFORE TRUNCATE ON billing_number_series
  FOR EACH STATEMENT EXECUTE FUNCTION billing_append_only();
ALTER TABLE billing_number_series ENABLE ALWAYS TRIGGER billing_series_guard;
ALTER TABLE billing_number_series ENABLE ALWAYS TRIGGER billing_number_series_no_truncate;

-- Refuses (BL002) a document whose number isn't the one its series just gave: the financial year of its date, the
-- printed form, and the series row moved to exactly one past it in this transaction.
CREATE FUNCTION billing_assert_number(
  p_series text, p_financial_year text, p_seq integer, p_no text, p_issued_on date, p_issued_at timestamptz
) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_next integer;
BEGIN
  IF p_issued_on <> (p_issued_at AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'billing: a document is dated the day it is issued, in India' USING ERRCODE = 'BL002';
  END IF;
  IF p_financial_year <> billing_financial_year(p_issued_on) THEN
    RAISE EXCEPTION 'billing: % is not the financial year of %', p_financial_year, p_issued_on USING ERRCODE = 'BL002';
  END IF;
  IF p_no <> billing_document_no(p_series, p_financial_year, p_seq) THEN
    RAISE EXCEPTION 'billing: % is not number % of the % series of %', p_no, p_seq, p_series, p_financial_year
      USING ERRCODE = 'BL002';
  END IF;
  SELECT s.next_value INTO v_next FROM billing_number_series s
   WHERE s.series = p_series AND s.financial_year = p_financial_year;
  IF v_next IS DISTINCT FROM p_seq + 1 THEN
    RAISE EXCEPTION 'billing: number % was not taken from the % series of % (its next number is %)',
      p_seq, p_series, p_financial_year, coalesce(v_next::text, 'not open')
      USING ERRCODE = 'BL002';
  END IF;
END
$$;

-- ── 4. Drafts ───────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE billing_invoice_drafts (
  school_id uuid NOT NULL REFERENCES schools (id),
  period_month date NOT NULL REFERENCES usage_months (month),
  -- The document as prepared (shared/billing.ts InvoiceDocument) and the hash that identifies exactly it.
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object' AND pg_column_size(document) < 65536),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  taxable_paise bigint NOT NULL CHECK (taxable_paise BETWEEN 1 AND 10000000000),
  total_paise bigint NOT NULL CHECK (total_paise BETWEEN 1 AND 20000000000),
  -- What stops it being issued, in words ([] when it can be).
  blockers jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(blockers) = 'array'),
  prepared_at timestamptz NOT NULL,
  -- NULL: the nightly job.
  prepared_by uuid REFERENCES platform_users (id),
  PRIMARY KEY (school_id, period_month)
);
CREATE INDEX billing_invoice_drafts_month_idx ON billing_invoice_drafts (period_month, school_id);
CREATE INDEX billing_invoice_drafts_prepared_by_idx ON billing_invoice_drafts (prepared_by)
  WHERE prepared_by IS NOT NULL;

-- ── 5. Invoices ─────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE billing_invoices (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  -- The first day of the IST month invoiced. Only a closed usage month can be invoiced.
  period_month date NOT NULL REFERENCES usage_months (month),
  -- 1, or one more than the invoice it replaces (which must be credited in full).
  revision smallint NOT NULL CHECK (revision BETWEEN 1 AND 99),
  replaces_invoice_id uuid REFERENCES billing_invoices (id),
  financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  seq integer NOT NULL CHECK (seq BETWEEN 1 AND 999999),
  invoice_no text NOT NULL CHECK (length(invoice_no) <= 16 AND invoice_no ~ '^[A-Z0-9/-]+$'),
  -- The invoice date (IST), and when and by whom it was issued.
  issued_on date NOT NULL,
  issued_at timestamptz NOT NULL,
  issued_by uuid NOT NULL REFERENCES platform_users (id),
  due_on date NOT NULL,
  grace_days smallint NOT NULL CHECK (grace_days BETWEEN 0 AND 60),
  regime text NOT NULL CHECK (regime IN ('intra_state', 'inter_state')),
  -- GST state codes: the supplier's, and the place of supply (the school's state).
  supplier_state_code text NOT NULL CHECK (supplier_state_code ~ '^[0-9]{2}$'),
  place_of_supply_code text NOT NULL CHECK (place_of_supply_code ~ '^[0-9]{2}$'),
  supplier_gstin text NOT NULL CHECK (supplier_gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  -- NULL: the school is not registered for GST.
  buyer_gstin text CHECK (buyer_gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  -- As issued: { supplier, bank, buyer, placeOfSupply, paymentTermsDays, notes, trace, replacesInvoiceNo }
  -- (shared/billing.ts InvoiceDocument without its lines and totals, which are the columns and rows here).
  particulars jsonb NOT NULL CHECK (jsonb_typeof(particulars) = 'object' AND pg_column_size(particulars) < 65536),
  taxable_paise bigint NOT NULL CHECK (taxable_paise BETWEEN 1 AND 10000000000),
  cgst_paise bigint NOT NULL CHECK (cgst_paise >= 0),
  sgst_paise bigint NOT NULL CHECK (sgst_paise >= 0),
  igst_paise bigint NOT NULL CHECK (igst_paise >= 0),
  total_paise bigint NOT NULL,
  amount_in_words text NOT NULL CHECK (amount_in_words LIKE 'Rupees % only' AND length(amount_in_words) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- One invoice per school, month and revision; also the index for the school foreign key.
  CONSTRAINT billing_invoices_one_per_month UNIQUE (school_id, period_month, revision),
  -- A number is given once.
  CONSTRAINT billing_invoices_one_per_number UNIQUE (financial_year, seq),
  CONSTRAINT billing_invoices_one_per_invoice_no UNIQUE (invoice_no),
  CONSTRAINT billing_invoices_month_first CHECK (extract(day FROM period_month) = 1),
  CONSTRAINT billing_invoices_due CHECK (due_on >= issued_on AND due_on <= issued_on + 90),
  CONSTRAINT billing_invoices_after_month CHECK (issued_on >= (period_month + interval '1 month')::date),
  CONSTRAINT billing_invoices_total CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise),
  -- CGST + SGST exactly when the place of supply is the supplier's state; IGST otherwise.
  CONSTRAINT billing_invoices_regime CHECK (
    (regime = 'intra_state') = (supplier_state_code = place_of_supply_code)
    AND (regime <> 'intra_state' OR (igst_paise = 0 AND cgst_paise = sgst_paise))
    AND (regime <> 'inter_state' OR (cgst_paise = 0 AND sgst_paise = 0))
  ),
  CONSTRAINT billing_invoices_gstin_states CHECK (
    left(supplier_gstin, 2) = supplier_state_code
    AND (buyer_gstin IS NULL OR left(buyer_gstin, 2) = place_of_supply_code)
  ),
  CONSTRAINT billing_invoices_revision CHECK ((revision = 1) = (replaces_invoice_id IS NULL)),
  -- Not without the supplier's details: who issued it, from where, and where to pay.
  CONSTRAINT billing_invoices_supplier CHECK (
    btrim(coalesce(particulars #>> '{supplier,name}', '')) <> ''
    AND btrim(coalesce(particulars #>> '{supplier,address}', '')) <> ''
    AND btrim(coalesce(particulars #>> '{supplier,state}', '')) <> ''
    AND particulars #>> '{supplier,gstin}' = supplier_gstin
    AND particulars #>> '{supplier,stateCode}' = supplier_state_code
    AND btrim(coalesce(particulars #>> '{bank,accountNumber}', '')) <> ''
    AND btrim(coalesce(particulars #>> '{bank,ifsc}', '')) <> ''
  ),
  CONSTRAINT billing_invoices_buyer CHECK (
    btrim(coalesce(particulars #>> '{buyer,name}', '')) <> ''
    AND btrim(coalesce(particulars #>> '{buyer,state}', '')) <> ''
    AND particulars #>> '{buyer,stateCode}' = place_of_supply_code
    AND particulars #>> '{buyer,gstin}' IS NOT DISTINCT FROM buyer_gstin
  )
);
CREATE INDEX billing_invoices_month_idx ON billing_invoices (period_month, school_id);
CREATE INDEX billing_invoices_issued_by_idx ON billing_invoices (issued_by);
-- An invoice is replaced at most once; also the index for the self foreign key.
CREATE UNIQUE INDEX billing_invoices_replaces_idx ON billing_invoices (replaces_invoice_id)
  WHERE replaces_invoice_id IS NOT NULL;
CREATE INDEX billing_invoices_issued_idx ON billing_invoices (issued_on DESC, seq DESC);

CREATE TABLE billing_invoice_lines (
  id uuid PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES billing_invoices (id),
  line_no smallint NOT NULL CHECK (line_no BETWEEN 1 AND 20),
  kind text NOT NULL CHECK (kind IN ('subscription', 'messaging')),
  -- Messaging lines: the channel billed.
  channel text CHECK (channel IN ('sms', 'whatsapp', 'email', 'push')),
  description text NOT NULL CHECK (btrim(description) <> '' AND length(description) <= 400),
  sac text NOT NULL CHECK (sac ~ '^99[0-9]{4}$'),
  taxable_paise bigint NOT NULL CHECK (taxable_paise BETWEEN 1 AND 10000000000),
  -- GST at 18% (shared/billing.ts GST_RATE_BP): a new rate is a new migration, never a quiet change.
  rate_bp integer NOT NULL CHECK (rate_bp = 1800),
  cgst_paise bigint NOT NULL CHECK (cgst_paise >= 0),
  sgst_paise bigint NOT NULL CHECK (sgst_paise >= 0),
  igst_paise bigint NOT NULL CHECK (igst_paise >= 0),
  total_paise bigint NOT NULL,
  -- Subscription lines: the days the line pays for.
  cover_from date,
  cover_to date,
  -- How the amount was worked out (the price, the days, the messages).
  detail jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object' AND pg_column_size(detail) < 8192),
  -- Also the index for the invoice foreign key.
  CONSTRAINT billing_invoice_lines_one_per_no UNIQUE (invoice_id, line_no),
  CONSTRAINT billing_invoice_lines_total CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise),
  CONSTRAINT billing_invoice_lines_shape CHECK (
    (kind = 'subscription' AND channel IS NULL AND cover_from IS NOT NULL AND cover_to IS NOT NULL
       AND cover_from <= cover_to)
    OR (kind = 'messaging' AND channel IS NOT NULL AND cover_from IS NULL AND cover_to IS NULL)
  )
);
-- One line per channel on an invoice, and one subscription line.
CREATE UNIQUE INDEX billing_invoice_lines_one_per_kind ON billing_invoice_lines (invoice_id, kind, coalesce(channel, ''));
-- Which invoices cover a day (the next month's subscription looks for days already paid for).
CREATE INDEX billing_invoice_lines_cover_idx ON billing_invoice_lines (cover_to) WHERE kind = 'subscription';

CREATE FUNCTION billing_invoices_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_demo boolean;
  v_training boolean;
  v_starts date;
  v_previous_on date;
  v_replaced billing_invoices%ROWTYPE;
  v_credited bigint;
BEGIN
  -- Issuing a school's month is one at a time, whoever asks.
  PERFORM billing_lock('school-month:' || NEW.school_id::text || ':' || to_char(NEW.period_month, 'YYYY-MM'));

  SELECT s.is_demo, s.is_training, s.billing_starts_on INTO v_demo, v_training, v_starts
    FROM schools s WHERE s.id = NEW.school_id;
  IF NOT FOUND OR v_demo OR v_training OR v_starts IS NULL
     OR v_starts > (NEW.period_month + interval '1 month' - interval '1 day')::date THEN
    RAISE EXCEPTION 'billing: this school is not invoiced for % (the demo school, a training sandbox, or billing had not started)',
      to_char(NEW.period_month, 'YYYY-MM')
      USING ERRCODE = 'BL001';
  END IF;

  PERFORM billing_assert_number('invoice', NEW.financial_year, NEW.seq, NEW.invoice_no, NEW.issued_on, NEW.issued_at);
  IF NEW.seq > 1 THEN
    SELECT i.issued_on INTO v_previous_on FROM billing_invoices i
     WHERE i.financial_year = NEW.financial_year AND i.seq = NEW.seq - 1;
    IF NOT FOUND OR v_previous_on > NEW.issued_on THEN
      RAISE EXCEPTION 'billing: invoice % must follow number % of %, issued on or before it',
        NEW.invoice_no, NEW.seq - 1, NEW.financial_year
        USING ERRCODE = 'BL002';
    END IF;
  END IF;

  IF NEW.revision > 1 THEN
    SELECT * INTO v_replaced FROM billing_invoices i WHERE i.id = NEW.replaces_invoice_id;
    IF NOT FOUND OR v_replaced.school_id <> NEW.school_id OR v_replaced.period_month <> NEW.period_month
       OR v_replaced.revision <> NEW.revision - 1 THEN
      RAISE EXCEPTION 'billing: a replacement names the invoice before it for the same school and month'
        USING ERRCODE = 'BL003';
    END IF;
    PERFORM billing_lock('invoice:' || v_replaced.id::text);
    SELECT coalesce(sum(c.total_paise), 0) INTO v_credited FROM billing_credit_notes c
     WHERE c.invoice_id = v_replaced.id;
    IF v_credited <> v_replaced.total_paise THEN
      RAISE EXCEPTION 'billing: % is not credited in full, so it cannot be replaced', v_replaced.invoice_no
        USING ERRCODE = 'BL003';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION billing_invoice_lines_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_invoice billing_invoices%ROWTYPE;
  v_billed bigint;
  v_starts date;
  v_other text;
BEGIN
  SELECT * INTO v_invoice FROM billing_invoices i WHERE i.id = NEW.invoice_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'billing: a line needs its invoice' USING ERRCODE = 'BL005';
  END IF;
  -- No day is invoiced twice: a subscription line never overlaps another subscription line of the same school that
  -- still stands (one not credited in full), whatever order the months are issued in.
  IF NEW.kind = 'subscription' THEN
    PERFORM billing_lock('school-cover:' || v_invoice.school_id::text);
    SELECT i.invoice_no INTO v_other
      FROM billing_invoice_lines l JOIN billing_invoices i ON i.id = l.invoice_id
     WHERE i.school_id = v_invoice.school_id AND l.kind = 'subscription' AND l.id <> NEW.id
       AND l.cover_from <= NEW.cover_to AND l.cover_to >= NEW.cover_from
       AND l.taxable_paise > (SELECT coalesce(sum(x.taxable_paise), 0) FROM billing_credit_note_lines x
                               WHERE x.invoice_line_id = l.id)
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'billing: % already invoices the subscription for some of % to %',
        v_other, NEW.cover_from, NEW.cover_to
        USING ERRCODE = 'BL008';
    END IF;
  END IF;
  -- The GST arithmetic, per line: each component is the taxable value x its rate, rounded half up to the paisa.
  IF v_invoice.regime = 'intra_state' THEN
    IF NEW.igst_paise <> 0 OR NEW.cgst_paise <> billing_rate_paise(NEW.taxable_paise, NEW.rate_bp / 2)
       OR NEW.sgst_paise <> NEW.cgst_paise THEN
      RAISE EXCEPTION 'billing: line % is not taxed as CGST 9%% + SGST 9%% of its taxable value', NEW.line_no
        USING ERRCODE = 'BL005';
    END IF;
  ELSIF NEW.cgst_paise <> 0 OR NEW.sgst_paise <> 0
        OR NEW.igst_paise <> billing_rate_paise(NEW.taxable_paise, NEW.rate_bp) THEN
    RAISE EXCEPTION 'billing: line % is not taxed as IGST 18%% of its taxable value', NEW.line_no
      USING ERRCODE = 'BL005';
  END IF;
  -- A messaging line is what the closed usage month billed the school on that channel, from the day its billing
  -- started: nothing more or less.
  IF NEW.kind = 'messaging' THEN
    SELECT s.billing_starts_on INTO v_starts FROM schools s WHERE s.id = v_invoice.school_id;
    SELECT coalesce(sum(CASE NEW.channel WHEN 'sms' THEN u.sms_billed_paise
                                         WHEN 'whatsapp' THEN u.whatsapp_billed_paise
                                         WHEN 'email' THEN u.email_billed_paise
                                         ELSE u.push_billed_paise END), 0)
      INTO v_billed
      FROM usage_daily u
     WHERE u.school_id = v_invoice.school_id
       AND u.day >= greatest(v_invoice.period_month, v_starts)
       AND u.day < (v_invoice.period_month + interval '1 month')::date;
    IF v_billed <> NEW.taxable_paise THEN
      RAISE EXCEPTION 'billing: line % bills % paise for %, but the closed month billed % paise',
        NEW.line_no, NEW.taxable_paise, NEW.channel, v_billed
        USING ERRCODE = 'BL005';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- When the transaction commits: a document's totals are exactly the sums of its lines, and it has at least one. Run
-- for the document and for every line added, so a line slipped in later (INSERT is all anyone has) fails here.
CREATE FUNCTION billing_totals_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_id uuid;
  v_ok boolean;
BEGIN
  -- One branch per table: NEW has different columns in each, and only the branch that runs is ever evaluated.
  IF TG_TABLE_NAME = 'billing_invoices' THEN
    v_id := NEW.id;
  ELSIF TG_TABLE_NAME = 'billing_invoice_lines' THEN
    v_id := NEW.invoice_id;
  ELSIF TG_TABLE_NAME = 'billing_credit_notes' THEN
    v_id := NEW.id;
  ELSE
    v_id := NEW.credit_note_id;
  END IF;
  IF TG_TABLE_NAME IN ('billing_invoices', 'billing_invoice_lines') THEN
    SELECT count(l.id) > 0
           AND i.taxable_paise = coalesce(sum(l.taxable_paise), 0) AND i.cgst_paise = coalesce(sum(l.cgst_paise), 0)
           AND i.sgst_paise = coalesce(sum(l.sgst_paise), 0) AND i.igst_paise = coalesce(sum(l.igst_paise), 0)
           AND i.total_paise = coalesce(sum(l.total_paise), 0)
      INTO v_ok
      FROM billing_invoices i LEFT JOIN billing_invoice_lines l ON l.invoice_id = i.id
     WHERE i.id = v_id
     GROUP BY i.id;
  ELSE
    SELECT count(l.id) > 0
           AND c.taxable_paise = coalesce(sum(l.taxable_paise), 0) AND c.cgst_paise = coalesce(sum(l.cgst_paise), 0)
           AND c.sgst_paise = coalesce(sum(l.sgst_paise), 0) AND c.igst_paise = coalesce(sum(l.igst_paise), 0)
           AND c.total_paise = coalesce(sum(l.total_paise), 0)
      INTO v_ok
      FROM billing_credit_notes c LEFT JOIN billing_credit_note_lines l ON l.credit_note_id = c.id
     WHERE c.id = v_id
     GROUP BY c.id;
  END IF;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'billing: the totals of % % are not the sums of its lines', TG_TABLE_NAME, v_id
      USING ERRCODE = 'BL004';
  END IF;
  RETURN NULL;
END
$$;

-- ── 6. Credit notes ─────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE billing_credit_notes (
  id uuid PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES billing_invoices (id),
  financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  seq integer NOT NULL CHECK (seq BETWEEN 1 AND 999999),
  credit_note_no text NOT NULL CHECK (length(credit_note_no) <= 16 AND credit_note_no ~ '^[A-Z0-9/-]+$'),
  issued_on date NOT NULL,
  issued_at timestamptz NOT NULL,
  issued_by uuid NOT NULL REFERENCES platform_users (id),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 5 AND length(reason) <= 500),
  taxable_paise bigint NOT NULL CHECK (taxable_paise BETWEEN 1 AND 10000000000),
  cgst_paise bigint NOT NULL CHECK (cgst_paise >= 0),
  sgst_paise bigint NOT NULL CHECK (sgst_paise >= 0),
  igst_paise bigint NOT NULL CHECK (igst_paise >= 0),
  total_paise bigint NOT NULL,
  amount_in_words text NOT NULL CHECK (amount_in_words LIKE 'Rupees % only' AND length(amount_in_words) <= 400),
  -- The request's Idempotency-Key: one credit note per key, however often the request is retried.
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_credit_notes_one_per_number UNIQUE (financial_year, seq),
  CONSTRAINT billing_credit_notes_one_per_no UNIQUE (credit_note_no),
  CONSTRAINT billing_credit_notes_one_per_key UNIQUE (idempotency_key),
  CONSTRAINT billing_credit_notes_total CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise)
);
CREATE INDEX billing_credit_notes_invoice_idx ON billing_credit_notes (invoice_id);
CREATE INDEX billing_credit_notes_issued_by_idx ON billing_credit_notes (issued_by);

CREATE TABLE billing_credit_note_lines (
  id uuid PRIMARY KEY,
  credit_note_id uuid NOT NULL REFERENCES billing_credit_notes (id),
  invoice_line_id uuid NOT NULL REFERENCES billing_invoice_lines (id),
  taxable_paise bigint NOT NULL CHECK (taxable_paise BETWEEN 1 AND 10000000000),
  cgst_paise bigint NOT NULL CHECK (cgst_paise >= 0),
  sgst_paise bigint NOT NULL CHECK (sgst_paise >= 0),
  igst_paise bigint NOT NULL CHECK (igst_paise >= 0),
  total_paise bigint NOT NULL,
  -- One line per invoice line on a credit note; also the index for the credit note foreign key.
  CONSTRAINT billing_credit_note_lines_one_per_line UNIQUE (credit_note_id, invoice_line_id),
  CONSTRAINT billing_credit_note_lines_total
    CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise)
);
CREATE INDEX billing_credit_note_lines_invoice_line_idx ON billing_credit_note_lines (invoice_line_id);

CREATE FUNCTION billing_credit_notes_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_invoice_on date;
  v_previous_on date;
BEGIN
  -- Credit notes, payments and reversals of one invoice are one at a time.
  PERFORM billing_lock('invoice:' || NEW.invoice_id::text);
  SELECT i.issued_on INTO v_invoice_on FROM billing_invoices i WHERE i.id = NEW.invoice_id;
  IF NOT FOUND OR NEW.issued_on < v_invoice_on THEN
    RAISE EXCEPTION 'billing: a credit note is dated on or after its invoice' USING ERRCODE = 'BL006';
  END IF;
  PERFORM billing_assert_number(
    'credit_note', NEW.financial_year, NEW.seq, NEW.credit_note_no, NEW.issued_on, NEW.issued_at
  );
  IF NEW.seq > 1 THEN
    SELECT c.issued_on INTO v_previous_on FROM billing_credit_notes c
     WHERE c.financial_year = NEW.financial_year AND c.seq = NEW.seq - 1;
    IF NOT FOUND OR v_previous_on > NEW.issued_on THEN
      RAISE EXCEPTION 'billing: credit note % must follow number % of %, issued on or before it',
        NEW.credit_note_no, NEW.seq - 1, NEW.financial_year
        USING ERRCODE = 'BL002';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- A credit note line credits part of one line of the credit note's own invoice: never more than is left on it, with
-- exactly the tax shared/billing.ts creditForLine gives.
CREATE FUNCTION billing_credit_note_lines_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_invoice_id uuid;
  v_regime text;
  v_line billing_invoice_lines%ROWTYPE;
  v_taxable bigint;
  v_cgst bigint;
  v_sgst bigint;
  v_igst bigint;
  v_want_cgst bigint;
  v_want_sgst bigint;
  v_want_igst bigint;
BEGIN
  SELECT c.invoice_id, i.regime INTO v_invoice_id, v_regime
    FROM billing_credit_notes c JOIN billing_invoices i ON i.id = c.invoice_id
   WHERE c.id = NEW.credit_note_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'billing: a credit note line needs its credit note' USING ERRCODE = 'BL006';
  END IF;
  PERFORM billing_lock('invoice:' || v_invoice_id::text);
  SELECT * INTO v_line FROM billing_invoice_lines l WHERE l.id = NEW.invoice_line_id;
  IF NOT FOUND OR v_line.invoice_id <> v_invoice_id THEN
    RAISE EXCEPTION 'billing: a credit note credits lines of its own invoice only' USING ERRCODE = 'BL006';
  END IF;
  -- What is left on the line after every earlier credit.
  SELECT v_line.taxable_paise - coalesce(sum(x.taxable_paise), 0), v_line.cgst_paise - coalesce(sum(x.cgst_paise), 0),
         v_line.sgst_paise - coalesce(sum(x.sgst_paise), 0), v_line.igst_paise - coalesce(sum(x.igst_paise), 0)
    INTO v_taxable, v_cgst, v_sgst, v_igst
    FROM billing_credit_note_lines x WHERE x.invoice_line_id = NEW.invoice_line_id;
  IF NEW.taxable_paise > v_taxable THEN
    RAISE EXCEPTION 'billing: only % paise of taxable value is left to credit on that line', v_taxable
      USING ERRCODE = 'BL006';
  END IF;
  IF NEW.taxable_paise = v_taxable THEN
    -- Everything left: exactly the tax left, so a full credit reverses the line to the paisa.
    v_want_cgst := v_cgst;
    v_want_sgst := v_sgst;
    v_want_igst := v_igst;
  ELSIF v_regime = 'intra_state' THEN
    v_want_cgst := least(billing_rate_paise(NEW.taxable_paise, v_line.rate_bp / 2), v_cgst);
    v_want_sgst := least(billing_rate_paise(NEW.taxable_paise, v_line.rate_bp / 2), v_sgst);
    v_want_igst := 0;
  ELSE
    v_want_cgst := 0;
    v_want_sgst := 0;
    v_want_igst := least(billing_rate_paise(NEW.taxable_paise, v_line.rate_bp), v_igst);
  END IF;
  IF NEW.cgst_paise <> v_want_cgst OR NEW.sgst_paise <> v_want_sgst OR NEW.igst_paise <> v_want_igst THEN
    RAISE EXCEPTION 'billing: crediting % paise of that line credits CGST %, SGST % and IGST % paise',
      NEW.taxable_paise, v_want_cgst, v_want_sgst, v_want_igst
      USING ERRCODE = 'BL006';
  END IF;
  RETURN NEW;
END
$$;

-- ── 7. Payments ─────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE billing_payments (
  id uuid PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES billing_invoices (id),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 20000000000),
  -- The day the money arrived (IST), as the owner read it off the bank statement.
  paid_on date NOT NULL,
  mode text NOT NULL CHECK (mode IN ('bank_transfer', 'upi', 'cheque', 'cash', 'other')),
  -- The bank's UTR, the UPI transaction id, the cheque number, the cash receipt.
  reference text NOT NULL CHECK (btrim(reference) <> '' AND length(reference) <= 60),
  note text CHECK (btrim(note) <> '' AND length(note) <= 300),
  recorded_at timestamptz NOT NULL,
  recorded_by uuid NOT NULL REFERENCES platform_users (id),
  -- The request's Idempotency-Key: one payment per key.
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_payments_one_per_key UNIQUE (idempotency_key)
);
CREATE INDEX billing_payments_invoice_idx ON billing_payments (invoice_id);
CREATE INDEX billing_payments_recorded_by_idx ON billing_payments (recorded_by);

CREATE TABLE billing_payment_reversals (
  id uuid PRIMARY KEY,
  -- A payment is reversed once; also the index for the payment foreign key.
  payment_id uuid NOT NULL UNIQUE REFERENCES billing_payments (id),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 5 AND length(reason) <= 500),
  reversed_at timestamptz NOT NULL,
  reversed_by uuid NOT NULL REFERENCES platform_users (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_payment_reversals_reversed_by_idx ON billing_payment_reversals (reversed_by);

CREATE FUNCTION billing_payments_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_invoice billing_invoices%ROWTYPE;
  v_credited bigint;
  v_paid bigint;
  v_first_on date;
BEGIN
  PERFORM billing_lock('invoice:' || NEW.invoice_id::text);
  SELECT * INTO v_invoice FROM billing_invoices i WHERE i.id = NEW.invoice_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'billing: a payment needs its invoice' USING ERRCODE = 'BL007';
  END IF;
  -- From the date of the month's first invoice: a replacement can take a payment the school made against the
  -- invoice it replaces, with the day the money really arrived.
  SELECT min(i.issued_on) INTO v_first_on FROM billing_invoices i
   WHERE i.school_id = v_invoice.school_id AND i.period_month = v_invoice.period_month;
  IF NEW.paid_on < v_first_on OR NEW.paid_on > (NEW.recorded_at AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'billing: a payment is dated from the invoice date to the day it is recorded'
      USING ERRCODE = 'BL007';
  END IF;
  SELECT coalesce(sum(c.total_paise), 0) INTO v_credited FROM billing_credit_notes c WHERE c.invoice_id = v_invoice.id;
  SELECT coalesce(sum(p.amount_paise), 0) INTO v_paid FROM billing_payments p
   WHERE p.invoice_id = v_invoice.id
     AND NOT EXISTS (SELECT 1 FROM billing_payment_reversals r WHERE r.payment_id = p.id);
  IF NEW.amount_paise > v_invoice.total_paise - v_credited - v_paid THEN
    RAISE EXCEPTION 'billing: % paise is more than the % paise outstanding on %',
      NEW.amount_paise, greatest(v_invoice.total_paise - v_credited - v_paid, 0), v_invoice.invoice_no
      USING ERRCODE = 'BL007';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION billing_payment_reversals_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_invoice_id uuid;
BEGIN
  SELECT p.invoice_id INTO v_invoice_id FROM billing_payments p WHERE p.id = NEW.payment_id;
  IF FOUND THEN
    PERFORM billing_lock('invoice:' || v_invoice_id::text);
  END IF;
  RETURN NEW;
END
$$;

-- ── 8. Notices ──────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE billing_notices (
  id uuid PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES billing_invoices (id),
  kind text NOT NULL CHECK (kind IN ('invoice', 'reminder')),
  -- What the gateway did with it (message_log.status), and the address it went to, masked.
  status text NOT NULL CHECK (btrim(status) <> '' AND length(status) <= 40),
  recipient_masked text NOT NULL CHECK (btrim(recipient_masked) <> '' AND length(recipient_masked) <= 120),
  -- true: a real email provider took it. false: only the logging stub did (no provider is configured), so nothing
  -- reached the school.
  live boolean NOT NULL,
  sent_at timestamptz NOT NULL,
  sent_by uuid NOT NULL REFERENCES platform_users (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_notices_invoice_idx ON billing_notices (invoice_id, sent_at DESC);
CREATE INDEX billing_notices_sent_by_idx ON billing_notices (sent_by);

-- ── Triggers ────────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER billing_invoices_guard BEFORE INSERT ON billing_invoices
  FOR EACH ROW EXECUTE FUNCTION billing_invoices_guard();
CREATE TRIGGER billing_invoice_lines_guard BEFORE INSERT ON billing_invoice_lines
  FOR EACH ROW EXECUTE FUNCTION billing_invoice_lines_guard();
CREATE TRIGGER billing_credit_notes_guard BEFORE INSERT ON billing_credit_notes
  FOR EACH ROW EXECUTE FUNCTION billing_credit_notes_guard();
CREATE TRIGGER billing_credit_note_lines_guard BEFORE INSERT ON billing_credit_note_lines
  FOR EACH ROW EXECUTE FUNCTION billing_credit_note_lines_guard();
CREATE TRIGGER billing_payments_guard BEFORE INSERT ON billing_payments
  FOR EACH ROW EXECUTE FUNCTION billing_payments_guard();
CREATE TRIGGER billing_payment_reversals_guard BEFORE INSERT ON billing_payment_reversals
  FOR EACH ROW EXECUTE FUNCTION billing_payment_reversals_guard();

CREATE CONSTRAINT TRIGGER billing_invoices_totals AFTER INSERT ON billing_invoices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing_totals_check();
CREATE CONSTRAINT TRIGGER billing_invoice_lines_totals AFTER INSERT ON billing_invoice_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing_totals_check();
CREATE CONSTRAINT TRIGGER billing_credit_notes_totals AFTER INSERT ON billing_credit_notes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing_totals_check();
CREATE CONSTRAINT TRIGGER billing_credit_note_lines_totals AFTER INSERT ON billing_credit_note_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing_totals_check();

DO $$
DECLARE
  t text;
  g text;
  f text;
BEGIN
  -- Append-only: statement-level, so UPDATE, DELETE and TRUNCATE are refused even when they match no rows.
  FOREACH t IN ARRAY ARRAY[
    'billing_invoices', 'billing_invoice_lines', 'billing_credit_notes', 'billing_credit_note_lines',
    'billing_payments', 'billing_payment_reversals', 'billing_notices'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH STATEMENT EXECUTE FUNCTION billing_append_only()',
      t || '_append_only', t
    );
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION billing_append_only()',
      t || '_no_truncate', t
    );
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_append_only');
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
  -- The guards and the totals checks hold for every role and under replication too.
  FOREACH g IN ARRAY ARRAY[
    'billing_invoices:billing_invoices_guard', 'billing_invoices:billing_invoices_totals',
    'billing_invoice_lines:billing_invoice_lines_guard', 'billing_invoice_lines:billing_invoice_lines_totals',
    'billing_credit_notes:billing_credit_notes_guard', 'billing_credit_notes:billing_credit_notes_totals',
    'billing_credit_note_lines:billing_credit_note_lines_guard',
    'billing_credit_note_lines:billing_credit_note_lines_totals',
    'billing_payments:billing_payments_guard', 'billing_payment_reversals:billing_payment_reversals_guard'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', split_part(g, ':', 1), split_part(g, ':', 2));
  END LOOP;
  -- Every function that names a table resolves it in this schema, whatever the caller's search_path.
  FOREACH f IN ARRAY ARRAY[
    'billing_lock(text)', 'billing_financial_year(date)', 'billing_document_no(text, text, integer)',
    'billing_rate_paise(bigint, integer)',
    'billing_assert_number(text, text, integer, text, date, timestamp with time zone)', 'billing_invoices_guard()',
    'billing_invoice_lines_guard()', 'billing_totals_check()', 'billing_credit_notes_guard()',
    'billing_credit_note_lines_guard()', 'billing_payments_guard()', 'billing_payment_reversals_guard()'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, %I, pg_temp', f, current_schema());
  END LOOP;
END
$$;

-- ── Who may reach them: platform_app only ───────────────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION billing_lock(text), billing_financial_year(date), billing_document_no(text, text, integer),
  billing_rate_paise(bigint, integer),
  billing_assert_number(text, text, integer, text, date, timestamp with time zone), billing_append_only(),
  billing_series_guard(), billing_invoices_guard(), billing_invoice_lines_guard(), billing_totals_check(),
  billing_credit_notes_guard(), billing_credit_note_lines_guard(), billing_payments_guard(),
  billing_payment_reversals_guard() FROM PUBLIC;
-- SECURITY INVOKER helpers the triggers call as the writer (platform_app); the API takes the locks itself too.
GRANT EXECUTE ON FUNCTION billing_lock(text), billing_financial_year(date),
  billing_document_no(text, text, integer), billing_rate_paise(bigint, integer),
  billing_assert_number(text, text, integer, text, date, timestamp with time zone) TO platform_app;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'billing_settings', 'billing_number_series', 'billing_invoice_drafts', 'billing_invoices',
    'billing_invoice_lines', 'billing_credit_notes', 'billing_credit_note_lines', 'billing_payments',
    'billing_payment_reversals', 'billing_notices'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO platform_app USING (true) WITH CHECK (true)',
                   t || '_platform_all', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO migrator USING (true) WITH CHECK (true)',
                   t || '_migrator_all', t);
  END LOOP;
END
$$;

-- What platform_app may do is the grants (the policies above only say "every row"): issued documents, payments and
-- notices are written once and never changed or deleted; the settings are edited; a series moves its one column; a
-- draft is rebuilt or discarded.
GRANT SELECT, INSERT ON billing_invoices, billing_invoice_lines, billing_credit_notes, billing_credit_note_lines,
  billing_payments, billing_payment_reversals, billing_notices TO platform_app;
GRANT SELECT, INSERT, UPDATE ON billing_settings TO platform_app;
GRANT SELECT, INSERT ON billing_number_series TO platform_app;
GRANT UPDATE (next_value) ON billing_number_series TO platform_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON billing_invoice_drafts TO platform_app;

-- ── 9. message_log: the platform's invoice email ────────────────────────────────────────────────────────────────────
-- The list is rebuilt from the constraint as it stands (whatever earlier migrations added), plus the new purpose.

DO $$
DECLARE
  v_def text;
  v_values text[];
  v_list text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
    FROM pg_constraint c
   WHERE c.conname = 'message_log_purpose_check' AND c.conrelid = 'message_log'::regclass;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('sign_in_code' = ANY (v_values)) THEN
    RAISE EXCEPTION '0030: could not read the values of message_log_purpose_check from %', v_def;
  END IF;
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || ARRAY['platform_invoice']) AS t(v)) x;
  ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
  EXECUTE format(
    'ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (purpose IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;
END
$$;
