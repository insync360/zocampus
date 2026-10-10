-- 0024: online payment through the school's own gateway (Prompt 19; PRD FEE-8).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- 1. gateway_accounts: the school's gateway account, one per mode (test, live): the provider (razorpay, or the
--    simulated gateway of development, tests and the demo, which exists in test mode only), the public key id, and the
--    key secret and webhook secret sealed by the application (AES-256-GCM under a key derived from AUTH_SECRET, the
--    helper that seals TOTP secrets: 'v1:<key id>:...'). The database never sees them in the clear, platform_app can't
--    read the sealed columns at all, and no API returns them. webhook_token names the account in its webhook URL (it is
--    not a secret: the signature is the permission). The one table here that changes in place (settings, audited).
-- 2. gateway_orders: the server's record of an order made at the gateway for a parent paying towards one fee account:
--    the amount, the account, who asked. The amount of a payment is always this row's, never the browser's or the
--    webhook body's alone. The request's Idempotency-Key is kept on the row.
-- 3. gateway_payments: one row per payment the gateway captured for one of our orders, by the gateway's payment id
--    (unique per school and provider): 'recorded' (posted to the ledger with a receipt) or 'held' for the office (the
--    amount or currency doesn't match the order, the order was already paid, or the order was made in another mode: a
--    test order paid after the school went live). However many times a webhook, the
--    browser's return or reconciliation report a payment, there is one row, written under the account's lock.
-- 4. fee_payments.gateway_payment_id: the online payment's gateway payment (same account, a composite key), unique per
--    school: one fee payment, so one receipt and one set of ledger entries, per gateway payment, whatever the code
--    does. channel = 'online' exactly when it is set; an online payment is by UPI, card or net banking and carries the
--    gateway's payment id as its reference.
-- 5. gateway_events: every verified event as it arrived (the webhook's raw payload, or the browser's signed return),
--    with the gateway's event id unique per school and provider, so a replay does nothing, and what was done with it.
--    Unverified requests are never stored.
-- 6. gateway_mismatches and gateway_mismatch_resolutions: what the office must look at (a held payment; a recorded
--    payment the gateway doesn't list, has refunded, or hasn't settled), found by a webhook or by reconciliation, once
--    per kind and payment; and its resolution, once (posted to the account as received, or dismissed with a note).
-- 7. gateway_settlements: the gateway's settlement of each of our payments (the settlement id, UTR, fee and tax).
-- 8. gateway_reconciliation_runs: each nightly (or manual) reconciliation against the gateway, with its counts.
-- 9. sim_gateway_payments: the simulated gateway's own book (the payments "made" on its pay page), so reconciliation
--    has a gateway side to compare with. Empty wherever the simulated gateway isn't used (production).
-- 10. day_closings gets online_paise and online_count: how much of the day's digital money came through the gateway.
-- 11. notifications.title_key gets notice.feePaid, notice.feePaymentFailed and notice.feePaymentHeld, and
--     message_log.purpose gets fee_payment (each list keeps every earlier value).
-- 12. gateway_webhook_account() and gateway_schools(): SECURITY DEFINER, app_user only (on the leak suite's allowlist).
--     A webhook has no session: the first resolves its URL's token to the one school and account it belongs to (ids
--     only), and everything after runs in that school's withSchool transaction, where the signature is checked with
--     that account's secret. The second lists the schools the nightly reconciliation works (ids only).
-- 13. reset_training_sandbox: 0023's function, plus this migration's tables, deleted inside the ledger purge.
--
-- Every table but gateway_accounts is a financial record and append-only exactly as 0017's, 0019's and 0022's are:
-- statement-level triggers refuse UPDATE and TRUNCATE, 0017's row-level guard refuses DELETE outside the documented
-- purge (the demo, a training sandbox, a draft school), all ENABLE ALWAYS; app_user has SELECT, INSERT and DELETE only.
-- Forced RLS through enable_school_isolation, a school_id-leading index for every foreign key, explicit grants.
SET LOCAL ROLE migrator;

-- ── 1. Gateway accounts ─────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE gateway_accounts (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  mode text NOT NULL CHECK (mode IN ('test', 'live')),
  provider text NOT NULL CHECK (provider IN ('razorpay', 'simulated')),
  -- The gateway's public key id (Razorpay Checkout needs it in the browser).
  key_id text NOT NULL CHECK (key_id ~ '^[A-Za-z0-9_]{8,40}$'),
  -- Sealed by the application; never in the clear here.
  key_secret_sealed text NOT NULL CHECK (key_secret_sealed ~ '^v1:[0-9a-f]{8}:' AND length(key_secret_sealed) <= 1000),
  webhook_secret_sealed text NOT NULL
    CHECK (webhook_secret_sealed ~ '^v1:[0-9a-f]{8}:' AND length(webhook_secret_sealed) <= 1000),
  -- Names the account in its webhook URL: /api/webhooks/payments/<provider>/<token>.
  webhook_token text NOT NULL UNIQUE CHECK (webhook_token ~ '^[A-Za-z0-9_-]{32,64}$'),
  enabled boolean NOT NULL DEFAULT true,
  last_tested_at timestamptz,
  last_test_ok boolean,
  last_test_message text CHECK (last_test_message IS NULL OR length(last_test_message) <= 200),
  updated_by uuid,
  updated_by_name text NOT NULL CHECK (btrim(updated_by_name) <> '' AND length(updated_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- One account per mode. Leads with school_id.
  CONSTRAINT gateway_accounts_one_per_mode UNIQUE (school_id, mode),
  -- The simulated gateway never takes real money.
  CONSTRAINT gateway_accounts_simulated_is_test CHECK (provider <> 'simulated' OR mode = 'test'),
  -- A Razorpay key belongs to its mode: a live key can never sit in the test account (UAT is forced to test), nor a
  -- test key in the live one.
  CONSTRAINT gateway_accounts_razorpay_key_mode CHECK (
    provider <> 'razorpay'
    OR (mode = 'test' AND key_id LIKE 'rzp\_test\_%')
    OR (mode = 'live' AND key_id LIKE 'rzp\_live\_%')
  ),
  CHECK ((last_tested_at IS NULL) = (last_test_ok IS NULL))
);
CREATE TRIGGER gateway_accounts_updated_at BEFORE UPDATE ON gateway_accounts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ── 2. Orders ───────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE gateway_orders (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  gateway_account_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('razorpay', 'simulated')),
  mode text NOT NULL CHECK (mode IN ('test', 'live')),
  -- The fee account the money is for.
  account_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 100 AND 1000000000),
  currency text NOT NULL CHECK (currency = 'INR'),
  -- The gateway's order id.
  provider_order_id text NOT NULL CHECK (provider_order_id ~ '^[A-Za-z0-9_]{6,40}$'),
  -- The parent's account (users.id; no foreign key: users are platform-level) and the guardian they are.
  created_by uuid NOT NULL,
  payer_guardian_id uuid,
  payer_name text CHECK (payer_name IS NULL OR (btrim(payer_name) <> '' AND length(payer_name) <= 200)),
  idempotency_key uuid,
  created_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  -- A gateway payment names its order and the order's account.
  UNIQUE (school_id, id, account_id),
  CONSTRAINT gateway_orders_one_per_key UNIQUE (school_id, idempotency_key),
  -- An order id is given once by an account; also the index for the account foreign key.
  CONSTRAINT gateway_orders_one_per_provider_order UNIQUE (school_id, gateway_account_id, provider_order_id),
  FOREIGN KEY (school_id, gateway_account_id) REFERENCES gateway_accounts (school_id, id),
  FOREIGN KEY (school_id, account_id) REFERENCES fee_accounts (school_id, id),
  FOREIGN KEY (school_id, payer_guardian_id) REFERENCES guardians (school_id, id),
  CHECK ((payer_guardian_id IS NULL) = (payer_name IS NULL)),
  CHECK (provider <> 'simulated' OR mode = 'test')
);
CREATE INDEX gateway_orders_account_idx ON gateway_orders (school_id, account_id);
CREATE INDEX gateway_orders_payer_idx ON gateway_orders (school_id, payer_guardian_id);

-- ── 3. Gateway payments ─────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE gateway_payments (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  order_id uuid NOT NULL,
  account_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('razorpay', 'simulated')),
  -- The gateway's payment id.
  provider_payment_id text NOT NULL CHECK (provider_payment_id ~ '^[A-Za-z0-9_]{6,30}$'),
  -- What the gateway says it captured (the order's amount when recorded; anything when held).
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 100000000000),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- The gateway's method as it named it: upi, card, netbanking, wallet ...
  method text NOT NULL CHECK (method ~ '^[a-z_]{1,30}$'),
  status text NOT NULL CHECK (status IN ('recorded', 'held')),
  hold_reason text CHECK (hold_reason IN ('amount_mismatch', 'currency_mismatch', 'order_already_paid', 'mode_mismatch')),
  -- What first reported it.
  source text NOT NULL CHECK (source IN ('webhook', 'reconciliation')),
  captured_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- The fee payment names its gateway payment and the same account.
  UNIQUE (school_id, id, account_id),
  -- THE idempotency key: one row per gateway payment, whatever reports it and however often.
  CONSTRAINT gateway_payments_one_per_provider_payment UNIQUE (school_id, provider, provider_payment_id),
  FOREIGN KEY (school_id, order_id, account_id) REFERENCES gateway_orders (school_id, id, account_id),
  CHECK ((status = 'held') = (hold_reason IS NOT NULL)),
  CHECK (status <> 'recorded' OR currency = 'INR')
);
CREATE INDEX gateway_payments_order_idx ON gateway_payments (school_id, order_id, account_id);
-- An order is paid once: a second captured payment on it is held, never posted.
CREATE UNIQUE INDEX gateway_payments_one_recorded_per_order ON gateway_payments (school_id, order_id)
  WHERE status = 'recorded';
CREATE INDEX gateway_payments_captured_idx ON gateway_payments (school_id, captured_at);

-- ── 4. The fee payment of an online payment ─────────────────────────────────────────────────────────────────────────

ALTER TABLE fee_payments
  ADD COLUMN gateway_payment_id uuid,
  ADD CONSTRAINT fee_payments_gateway_payment_fk FOREIGN KEY (school_id, gateway_payment_id, account_id)
    REFERENCES gateway_payments (school_id, id, account_id),
  -- One fee payment (so one receipt: fee_receipts_one_per_payment) per gateway payment.
  ADD CONSTRAINT fee_payments_one_per_gateway_payment UNIQUE (school_id, gateway_payment_id),
  ADD CONSTRAINT fee_payments_online_shape CHECK ((channel = 'online') = (gateway_payment_id IS NOT NULL)),
  ADD CONSTRAINT fee_payments_online_mode CHECK (
    channel <> 'online' OR (mode IN ('upi', 'card', 'netbanking') AND reference IS NOT NULL AND bank IS NULL)
  );
CREATE INDEX fee_payments_gateway_payment_idx ON fee_payments (school_id, gateway_payment_id, account_id);

-- ── 5. Events ───────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE gateway_events (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  gateway_account_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('razorpay', 'simulated')),
  -- The gateway's own event id (a webhook), or "return:<payment id>" (the browser's signed return).
  event_id text NOT NULL CHECK (btrim(event_id) <> '' AND length(event_id) <= 100),
  event_type text NOT NULL CHECK (btrim(event_type) <> '' AND length(event_type) <= 60),
  source text NOT NULL CHECK (source IN ('webhook', 'return')),
  provider_order_id text CHECK (provider_order_id IS NULL OR length(provider_order_id) <= 40),
  provider_payment_id text CHECK (provider_payment_id IS NULL OR length(provider_payment_id) <= 40),
  -- What was done with it: recorded (a receipt), duplicate (that payment was already dealt with), held, failed (the
  -- gateway says the payment failed), noted (a return: never proof of payment), ignored (not ours, or nothing to do).
  outcome text NOT NULL CHECK (outcome IN ('recorded', 'duplicate', 'held', 'failed', 'noted', 'ignored')),
  -- As it arrived (the signature was checked over the raw bytes before this was parsed).
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND pg_column_size(payload) < 65536),
  received_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- A replayed event does nothing.
  CONSTRAINT gateway_events_one_per_event UNIQUE (school_id, provider, event_id),
  FOREIGN KEY (school_id, gateway_account_id) REFERENCES gateway_accounts (school_id, id)
);
CREATE INDEX gateway_events_account_idx ON gateway_events (school_id, gateway_account_id);
CREATE INDEX gateway_events_order_idx ON gateway_events (school_id, provider_order_id);

-- ── 6. Mismatches and their resolutions ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE gateway_mismatches (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  kind text NOT NULL CHECK (kind IN (
    'amount_mismatch', 'currency_mismatch', 'order_already_paid', 'mode_mismatch', 'missing_at_gateway',
    'refunded_at_gateway', 'unsettled'
  )),
  provider text NOT NULL CHECK (provider IN ('razorpay', 'simulated')),
  provider_payment_id text NOT NULL CHECK (provider_payment_id ~ '^[A-Za-z0-9_]{6,30}$'),
  -- Our row for the payment (every kind here has one).
  gateway_payment_id uuid NOT NULL,
  -- What the gateway says, and what we expected (the order's amount, or what we recorded).
  gateway_amount_paise bigint CHECK (gateway_amount_paise BETWEEN 0 AND 100000000000),
  expected_amount_paise bigint CHECK (expected_amount_paise BETWEEN 0 AND 100000000000),
  detail text CHECK (detail IS NULL OR (btrim(detail) <> '' AND length(detail) <= 300)),
  found_by text NOT NULL CHECK (found_by IN ('webhook', 'reconciliation')),
  found_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- Found once, however often reconciliation runs.
  CONSTRAINT gateway_mismatches_once UNIQUE (school_id, kind, provider, provider_payment_id),
  FOREIGN KEY (school_id, gateway_payment_id) REFERENCES gateway_payments (school_id, id)
);
CREATE INDEX gateway_mismatches_payment_idx ON gateway_mismatches (school_id, gateway_payment_id);

CREATE TABLE gateway_mismatch_resolutions (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  mismatch_id uuid NOT NULL,
  -- posted: the held payment went to the account as the gateway captured it (a receipt); dismissed: looked at, with
  -- what was done about it (refunded at the gateway, settled since ...).
  action text NOT NULL CHECK (action IN ('posted', 'dismissed')),
  note text NOT NULL CHECK (length(btrim(note)) >= 5 AND length(note) <= 300),
  fee_payment_id uuid,
  resolved_on date NOT NULL,
  resolved_at timestamptz NOT NULL,
  resolved_by uuid,
  resolved_by_name text NOT NULL CHECK (btrim(resolved_by_name) <> '' AND length(resolved_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- Resolved once; also the index for the mismatch foreign key.
  CONSTRAINT gateway_mismatch_resolutions_once UNIQUE (school_id, mismatch_id),
  FOREIGN KEY (school_id, mismatch_id) REFERENCES gateway_mismatches (school_id, id),
  FOREIGN KEY (school_id, fee_payment_id) REFERENCES fee_payments (school_id, id),
  CHECK ((action = 'posted') = (fee_payment_id IS NOT NULL))
);
CREATE INDEX gateway_mismatch_resolutions_payment_idx ON gateway_mismatch_resolutions (school_id, fee_payment_id);

-- ── 7. Settlements ──────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE gateway_settlements (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  provider text NOT NULL CHECK (provider IN ('razorpay', 'simulated')),
  provider_payment_id text NOT NULL CHECK (provider_payment_id ~ '^[A-Za-z0-9_]{6,30}$'),
  settlement_id text NOT NULL CHECK (btrim(settlement_id) <> '' AND length(settlement_id) <= 40),
  utr text CHECK (utr IS NULL OR (btrim(utr) <> '' AND length(utr) <= 40)),
  -- The payment's amount, and the gateway's fee and tax taken from it.
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 0 AND 100000000000),
  fee_paise bigint NOT NULL CHECK (fee_paise BETWEEN 0 AND 100000000000),
  tax_paise bigint NOT NULL CHECK (tax_paise BETWEEN 0 AND 100000000000),
  settled_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CONSTRAINT gateway_settlements_one_per_payment UNIQUE (school_id, provider, provider_payment_id)
);

-- ── 8. Reconciliation runs ──────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE gateway_reconciliation_runs (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  gateway_account_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('razorpay', 'simulated')),
  mode text NOT NULL CHECK (mode IN ('test', 'live')),
  triggered_by text NOT NULL CHECK (triggered_by IN ('job', 'manual')),
  window_from timestamptz NOT NULL,
  window_to timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('ok', 'failed')),
  -- Our payments the gateway listed; payments it had captured that no webhook had told us of (recorded now, or held);
  -- new mismatches; settlements newly noted.
  gateway_payments integer NOT NULL CHECK (gateway_payments >= 0),
  recovered integer NOT NULL CHECK (recovered >= 0),
  held integer NOT NULL CHECK (held >= 0),
  mismatches integer NOT NULL CHECK (mismatches >= 0),
  settled integer NOT NULL CHECK (settled >= 0),
  -- A failed run: what went wrong (never a key or a secret).
  error text CHECK (error IS NULL OR (btrim(error) <> '' AND length(error) <= 300)),
  ran_at timestamptz NOT NULL,
  run_by uuid,
  run_by_name text NOT NULL CHECK (btrim(run_by_name) <> '' AND length(run_by_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, gateway_account_id) REFERENCES gateway_accounts (school_id, id),
  CHECK ((status = 'failed') = (error IS NOT NULL))
);
CREATE INDEX gateway_reconciliation_runs_account_idx ON gateway_reconciliation_runs (school_id, gateway_account_id, ran_at);

-- ── 9. The simulated gateway's book ─────────────────────────────────────────────────────────────────────────────────

CREATE TABLE sim_gateway_payments (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  gateway_account_id uuid NOT NULL,
  provider_order_id text NOT NULL CHECK (provider_order_id ~ '^[A-Za-z0-9_]{6,40}$'),
  provider_payment_id text NOT NULL CHECK (provider_payment_id ~ '^[A-Za-z0-9_]{6,30}$'),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 100000000000),
  status text NOT NULL CHECK (status IN ('captured', 'failed')),
  method text NOT NULL CHECK (method IN ('upi', 'card', 'netbanking')),
  paid_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CONSTRAINT sim_gateway_payments_one_per_id UNIQUE (school_id, provider_payment_id),
  FOREIGN KEY (school_id, gateway_account_id) REFERENCES gateway_accounts (school_id, id)
);
CREATE INDEX sim_gateway_payments_account_idx ON sim_gateway_payments (school_id, gateway_account_id, paid_at);
CREATE INDEX sim_gateway_payments_order_idx ON sim_gateway_payments (school_id, provider_order_id);

-- ── 10. The day's online money ──────────────────────────────────────────────────────────────────────────────────────
-- Part of digital_paise (which stays cash + instruments + digital = total). Closings made before this have none.

ALTER TABLE day_closings
  ADD COLUMN online_paise bigint NOT NULL DEFAULT 0 CHECK (online_paise >= 0),
  ADD COLUMN online_count integer NOT NULL DEFAULT 0 CHECK (online_count >= 0),
  ADD CONSTRAINT day_closings_online_within_digital CHECK (online_paise <= digital_paise);

-- ── Append-only, as the ledger (0017), the counter (0019) and concessions (0022) ───────────────────────────────────

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'gateway_orders', 'gateway_payments', 'gateway_events', 'gateway_mismatches', 'gateway_mismatch_resolutions',
    'gateway_settlements', 'gateway_reconciliation_runs', 'sim_gateway_payments'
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

SELECT enable_school_isolation('gateway_accounts');
SELECT enable_school_isolation('gateway_orders', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('gateway_payments', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('gateway_events', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('gateway_mismatches', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('gateway_mismatch_resolutions', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('gateway_settlements', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('gateway_reconciliation_runs', ARRAY['select', 'insert', 'delete']);
SELECT enable_school_isolation('sim_gateway_payments', ARRAY['select', 'insert', 'delete']);

-- The account is the school's setting: connected, changed (new keys), switched off, tested. Its id, school, mode and
-- webhook token never change.
GRANT SELECT, INSERT, DELETE ON gateway_accounts TO app_user;
GRANT UPDATE (provider, key_id, key_secret_sealed, webhook_secret_sealed, enabled, last_tested_at, last_test_ok,
              last_test_message, updated_by, updated_by_name) ON gateway_accounts TO app_user;
-- The platform console sees that a school has a gateway, never its sealed secrets.
GRANT SELECT (id, school_id, mode, provider, enabled, last_tested_at, last_test_ok, created_at, updated_at)
  ON gateway_accounts TO platform_app;
-- Written once, never updated. DELETE is for the seed's --reset and the demo reset only (the guard refuses it for
-- every school whose fee data is real money).
GRANT SELECT, INSERT, DELETE ON gateway_orders, gateway_payments, gateway_events, gateway_mismatches,
  gateway_mismatch_resolutions, gateway_settlements, gateway_reconciliation_runs, sim_gateway_payments TO app_user;
GRANT SELECT ON gateway_orders, gateway_payments, gateway_mismatches, gateway_mismatch_resolutions,
  gateway_settlements, gateway_reconciliation_runs, sim_gateway_payments TO platform_app;
-- The platform sees that events arrived and what was done with them, never the raw payloads (they carry what the
-- gateway knows of the payer).
GRANT SELECT (id, school_id, gateway_account_id, provider, event_id, event_type, source, outcome, received_at, created_at)
  ON gateway_events TO platform_app;

-- ── 11. Notifications and the message log ───────────────────────────────────────────────────────────────────────────
-- Every earlier value stays (0021's lists; 0023 added none).

ALTER TABLE notifications DROP CONSTRAINT notifications_title_key_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_title_key_check
  CHECK (title_key IN ('notice.absent', 'notice.messagingCap', 'notice.circular', 'notice.message', 'notice.homework',
                       'notice.syllabusNudge', 'notice.feePaid', 'notice.feePaymentFailed', 'notice.feePaymentHeld'))
  NOT VALID;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_title_key_check;

ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (
  purpose IN ('sign_in_code', 'reset_code', 'invite', 'test_message', 'substitution', 'absent_alert', 'circular',
              'message', 'homework', 'syllabus_nudge', 'fee_payment')
) NOT VALID;
ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;

-- ── 12. Finding a webhook's school, and the schools to reconcile ────────────────────────────────────────────────────
-- Ids only. Both run as their owner (migrator, whose all-rows policies cover these tables), with a fixed search_path.

CREATE FUNCTION gateway_webhook_account(p_provider text, p_token text)
RETURNS TABLE (school_id uuid, account_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT a.school_id, a.id
    FROM gateway_accounts a
    JOIN schools s ON s.id = a.school_id
   WHERE a.webhook_token = p_token
     AND a.provider = p_provider
     AND s.lifecycle_state <> 'offboarded'
$$;

CREATE FUNCTION gateway_schools() RETURNS TABLE (id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT s.id
    FROM schools s
   WHERE s.lifecycle_state IN ('setup', 'uat', 'handover', 'live')
     -- Any account switched on: which one the school uses now is decided in its own transaction (staging uses the
     -- test account whatever the school's state).
     AND EXISTS (SELECT 1 FROM gateway_accounts a WHERE a.school_id = s.id AND a.enabled)
   ORDER BY s.id
$$;
DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION gateway_webhook_account(text, text) SET search_path = pg_catalog, %I, pg_temp', current_schema()
  );
  EXECUTE format('ALTER FUNCTION gateway_schools() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION gateway_webhook_account(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION gateway_schools() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gateway_webhook_account(text, text) TO app_user;
GRANT EXECUTE ON FUNCTION gateway_schools() TO app_user;

-- ── 13. The training sandbox's reset deletes this migration's records too ───────────────────────────────────────────
-- 0023's function unchanged, plus (inside the ledger purge, as every fee delete is): the mismatches' resolutions and
-- the mismatches before the fee payments (a resolution names the payment it posted), and after the fee payments (which
-- name their gateway payment) the settlements, gateway payments, events, the simulated gateway's payments, the orders,
-- the reconciliation runs and the gateway accounts, before the fee accounts the orders name. CREATE OR REPLACE keeps
-- the owner and the grants; the search_path setting is set again below.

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
