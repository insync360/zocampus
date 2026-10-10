-- 0030: usage, cost and margin per school (Prompt 31; PRD BILL-1, BILL-2).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Three tables of the platform's own, for the platform console only. None is a school table: app_user gets no grant
-- and no policy on any of them, so no school session can read or write a row (leak.test.ts and usage.test.ts check
-- it). platform_app has no BYPASSRLS; it reads them, and the school tables they are built from, through its ordinary
-- SELECT policies. This migration adds NO SECURITY DEFINER function: sessions, which platform_app can't read, are
-- counted through 0006's school_activity (counts and times only).
--
-- 1. usage_daily: one row per school and IST day, written by the daily usage job and the console's "Record usage now"
--    (server/src/platform/usage.ts), as platform_app.
--    - Messages by channel (sms, whatsapp, email, push): how many were handed to the provider (message_log.status =
--      'delivered'), what the providers charged (SUM provider_cost_paise) and what the school is billed (SUM
--      billed_paise), for the message_log rows created on that IST day. These are a copy of message_log, rebuilt in
--      full every time the day is recorded while its month is open, so they cannot drift from it (a test compares
--      them); they exist so that a closed month keeps its figures, and so Prompt 32 bills from a frozen record.
--    - The school's facts on that day: active students, people seen that day and in the month so far, the recorded
--      size of its uploaded files, its lifecycle state, its monthly price and whether its billing had started. Facts
--      describe the present, so they are recorded only for the current IST day and never rebuilt for a past one; a
--      day recorded for its messages alone has no facts (all NULL, snapshot_at NULL).
-- 2. platform_costs: the shared running costs the platform owner enters per month (the AWS bill, and other running
--    costs such as the domain), in paise. Entered by hand: nothing here calls AWS. The API shares a month's total
--    across schools by student count (shared/usage.ts allocateByWeight). Every change is audited in platform_audit.
-- 3. usage_months: the closed months. Closing a month (an owner's action, after the month has ended in India) makes
--    its usage_daily rows and its platform_costs rows immutable: a trigger on both tables refuses any insert, update
--    or delete for a day or month that is closed, whoever asks (migrator included), and usage_months itself is
--    append-only. A writer and a close of the same month serialise on an advisory lock both take (usage_month_lock),
--    so a write can never land after the close that should have stopped it.
SET LOCAL ROLE migrator;

-- ── 1. Closed months ────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE usage_months (
  -- The first day of the month (an IST calendar month).
  month date PRIMARY KEY CHECK (extract(day FROM month) = 1),
  closed_at timestamptz NOT NULL,
  closed_by uuid NOT NULL REFERENCES platform_users (id)
);
CREATE INDEX usage_months_closed_by_idx ON usage_months (closed_by);

-- One lock per month, held to the end of the transaction. Writers of a month's rows and the close of that month take
-- it, so they never interleave. The key includes this schema's usage_months table (its oid), so the tests' throwaway
-- schemas in one database don't share locks: current_schema() would not do, because the function's own search_path
-- (set below) starts with pg_catalog.
CREATE FUNCTION usage_month_lock(p_month date) RETURNS void
LANGUAGE sql
AS $$
  SELECT pg_advisory_xact_lock(
    hashtextextended(
      'usage_month:' || ('usage_months'::regclass::oid)::text || ':' || to_char(date_trunc('month', p_month), 'YYYY-MM'),
      0
    )
  )
$$;

-- Refuses (UM001) when the month a day falls in is closed. Takes the month's lock first, so a close in flight is
-- waited for and then seen (each statement in a READ COMMITTED function sees what has committed by then).
CREATE FUNCTION usage_month_assert_open(p_day date) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM usage_month_lock(p_day);
  IF EXISTS (SELECT 1 FROM usage_months c WHERE c.month = date_trunc('month', p_day)::date) THEN
    RAISE EXCEPTION 'usage: % is closed; its figures no longer change', to_char(p_day, 'YYYY-MM')
      USING ERRCODE = 'UM001';
  END IF;
END
$$;

CREATE FUNCTION usage_months_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'usage_months is append-only: % is not allowed', TG_OP USING ERRCODE = 'restrict_violation';
  END IF;
  -- Waits for anyone still writing this month's rows.
  PERFORM usage_month_lock(NEW.month);
  RETURN NEW;
END
$$;
CREATE TRIGGER usage_months_guard BEFORE INSERT OR UPDATE OR DELETE ON usage_months
  FOR EACH ROW EXECUTE FUNCTION usage_months_guard();
CREATE FUNCTION usage_no_truncate() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% holds closed months: TRUNCATE is not allowed', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END
$$;
CREATE TRIGGER usage_months_no_truncate BEFORE TRUNCATE ON usage_months
  FOR EACH STATEMENT EXECUTE FUNCTION usage_no_truncate();
ALTER TABLE usage_months ENABLE ALWAYS TRIGGER usage_months_guard;
ALTER TABLE usage_months ENABLE ALWAYS TRIGGER usage_months_no_truncate;

-- ── 2. usage_daily ──────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE usage_daily (
  school_id uuid NOT NULL REFERENCES schools (id),
  -- An IST calendar day.
  day date NOT NULL,
  -- Messages by channel, from message_log (see the header). Counts are messages handed to the provider.
  sms_messages integer NOT NULL DEFAULT 0 CHECK (sms_messages >= 0),
  sms_cost_paise bigint NOT NULL DEFAULT 0 CHECK (sms_cost_paise >= 0),
  sms_billed_paise bigint NOT NULL DEFAULT 0 CHECK (sms_billed_paise >= 0),
  whatsapp_messages integer NOT NULL DEFAULT 0 CHECK (whatsapp_messages >= 0),
  whatsapp_cost_paise bigint NOT NULL DEFAULT 0 CHECK (whatsapp_cost_paise >= 0),
  whatsapp_billed_paise bigint NOT NULL DEFAULT 0 CHECK (whatsapp_billed_paise >= 0),
  email_messages integer NOT NULL DEFAULT 0 CHECK (email_messages >= 0),
  email_cost_paise bigint NOT NULL DEFAULT 0 CHECK (email_cost_paise >= 0),
  email_billed_paise bigint NOT NULL DEFAULT 0 CHECK (email_billed_paise >= 0),
  push_messages integer NOT NULL DEFAULT 0 CHECK (push_messages >= 0),
  push_cost_paise bigint NOT NULL DEFAULT 0 CHECK (push_cost_paise >= 0),
  push_billed_paise bigint NOT NULL DEFAULT 0 CHECK (push_billed_paise >= 0),
  -- The school's facts, recorded on the day itself (NULL: this day was recorded for its messages only).
  snapshot_at timestamptz,
  students integer CHECK (students >= 0),
  -- People with a session seen since the day began, and since the month began, when the facts were recorded.
  active_users_day integer CHECK (active_users_day >= 0),
  active_users_month integer CHECK (active_users_month >= 0),
  -- The recorded sizes of the school's uploaded files (documents, attachments, import sheets, claim bills).
  storage_bytes bigint CHECK (storage_bytes >= 0),
  storage_files integer CHECK (storage_files >= 0),
  lifecycle_state text
    CHECK (lifecycle_state IN ('draft', 'setup', 'uat', 'handover', 'live', 'suspended', 'offboarded')),
  monthly_price_paise integer CHECK (monthly_price_paise >= 0),
  -- Billing had started on this day: a real school (not the demo, not a sandbox), live or suspended, with a price
  -- and a billing start date on or before the day.
  billable boolean,
  -- When this row's figures were last recorded.
  computed_at timestamptz NOT NULL,
  PRIMARY KEY (school_id, day),
  CONSTRAINT usage_daily_facts_together CHECK (
    num_nonnulls(snapshot_at, students, active_users_day, active_users_month, storage_bytes, storage_files,
                 lifecycle_state, billable) IN (0, 8)
  ),
  CONSTRAINT usage_daily_price_with_facts CHECK (monthly_price_paise IS NULL OR snapshot_at IS NOT NULL),
  CONSTRAINT usage_daily_billable_has_price CHECK (billable IS NOT TRUE OR monthly_price_paise IS NOT NULL)
);
-- A month's rows, every school (the report), and the foreign key's own lookups go through the primary key.
CREATE INDEX usage_daily_day_idx ON usage_daily (day, school_id);

CREATE FUNCTION usage_daily_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM usage_month_assert_open(OLD.day);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM usage_month_assert_open(NEW.day);
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
CREATE TRIGGER usage_daily_guard BEFORE INSERT OR UPDATE OR DELETE ON usage_daily
  FOR EACH ROW EXECUTE FUNCTION usage_daily_guard();
CREATE TRIGGER usage_daily_no_truncate BEFORE TRUNCATE ON usage_daily
  FOR EACH STATEMENT EXECUTE FUNCTION usage_no_truncate();
ALTER TABLE usage_daily ENABLE ALWAYS TRIGGER usage_daily_guard;
ALTER TABLE usage_daily ENABLE ALWAYS TRIGGER usage_daily_no_truncate;

-- ── 3. platform_costs ───────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE platform_costs (
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  -- shared/usage.ts INFRA_COST_CATEGORIES.
  category text NOT NULL CHECK (category IN ('aws', 'other')),
  -- shared/usage.ts INFRA_COST_MAX_PAISE (₹1 crore).
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 0 AND 1000000000),
  note text CHECK (btrim(note) <> '' AND length(note) <= 300),
  -- Set when closing a month copied the amount from the latest earlier month (nothing had been entered for it).
  carried_from date CHECK (carried_from < month AND extract(day FROM carried_from) = 1),
  updated_by uuid NOT NULL REFERENCES platform_users (id),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (month, category)
);
CREATE INDEX platform_costs_updated_by_idx ON platform_costs (updated_by);

CREATE FUNCTION platform_costs_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM usage_month_assert_open(OLD.month);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM usage_month_assert_open(NEW.month);
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
CREATE TRIGGER platform_costs_guard BEFORE INSERT OR UPDATE OR DELETE ON platform_costs
  FOR EACH ROW EXECUTE FUNCTION platform_costs_guard();
CREATE TRIGGER platform_costs_no_truncate BEFORE TRUNCATE ON platform_costs
  FOR EACH STATEMENT EXECUTE FUNCTION usage_no_truncate();
ALTER TABLE platform_costs ENABLE ALWAYS TRIGGER platform_costs_guard;
ALTER TABLE platform_costs ENABLE ALWAYS TRIGGER platform_costs_no_truncate;

-- ── 4. Who may reach them: platform_app only ────────────────────────────────────────────────────────────────────────

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'usage_month_lock(date)', 'usage_month_assert_open(date)', 'usage_months_guard()', 'usage_daily_guard()',
    'platform_costs_guard()'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, %I, pg_temp', f, current_schema());
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION usage_month_lock(date), usage_month_assert_open(date), usage_months_guard(),
  usage_daily_guard(), platform_costs_guard(), usage_no_truncate() FROM PUBLIC;
-- SECURITY INVOKER helpers the triggers call as the writer (platform_app), and the close takes the lock itself.
GRANT EXECUTE ON FUNCTION usage_month_lock(date), usage_month_assert_open(date) TO platform_app;

ALTER TABLE usage_months ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_months FORCE ROW LEVEL SECURITY;
ALTER TABLE usage_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_daily FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_costs FORCE ROW LEVEL SECURITY;

CREATE POLICY usage_months_platform_all ON usage_months FOR ALL TO platform_app USING (true) WITH CHECK (true);
CREATE POLICY usage_months_migrator_all ON usage_months FOR ALL TO migrator USING (true) WITH CHECK (true);
CREATE POLICY usage_daily_platform_all ON usage_daily FOR ALL TO platform_app USING (true) WITH CHECK (true);
CREATE POLICY usage_daily_migrator_all ON usage_daily FOR ALL TO migrator USING (true) WITH CHECK (true);
CREATE POLICY platform_costs_platform_all ON platform_costs FOR ALL TO platform_app USING (true) WITH CHECK (true);
CREATE POLICY platform_costs_migrator_all ON platform_costs FOR ALL TO migrator USING (true) WITH CHECK (true);

-- No DELETE anywhere: a day's figures are recorded again, a cost is entered again, a close is final.
GRANT SELECT, INSERT, UPDATE ON usage_daily, platform_costs TO platform_app;
GRANT SELECT, INSERT ON usage_months TO platform_app;
