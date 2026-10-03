-- 0017: the messaging service: costs, caps, delivery callbacks and the platform's templates (Prompt 21; PRD COM-3,
-- COM-4, COM-5, COM-9, AUTH-1). Forward-only: never edit this file once merged; add a new numbered migration instead.
-- (0016 is reserved by the parallel fees branch; the main session renumbers at merge.)
--
-- 1. platform_message_templates: the platform's registry of message templates, one row per key and language (en, hi,
--    kn), with the DLT content template id an SMS must carry in India and the WhatsApp template name and language Meta
--    approved. Not a school table (no school_id): every school reads it (app_user SELECT), and only the platform
--    changes it (no write grant to either app role yet; changes ship as migrations until the console manages them).
--    Seeded with the sign-in code (otp), the absent alert, a circular and the platform's test message. The DLT and
--    WhatsApp ids stay NULL until the templates are registered with the providers the owner chooses: an SMS or
--    WhatsApp adapter refuses a template without its id (server/src/messaging/providers.ts).
-- 2. message_log gets, per send (shared/messaging.ts has the rules):
--    - template_id: the template used, if any;
--    - recipient_hash: HMAC-SHA256 of the address (key derived from AUTH_SECRET), to count and match sends to one
--      person without storing the address; recipient_masked stays for display;
--    - provider, provider_message_id: who took the message and its id there (the key delivery callbacks use);
--    - provider_cost_paise: what the provider charges (0 for the log stubs, push, and anything not handed over);
--    - markup_pct and billed_paise: billed = round_half_up(cost × (100 + markup) / 100), only for a paid school
--      message that was delivered to the provider (SMS or WhatsApp, not a sign-in or reset code or an invite). The
--      month's spend for the cap is SUM(billed_paise) over the IST month (message_log_school_time_idx serves it);
--    - delivery_status, delivery_updated_at: what the provider later reports (sent, delivered, read, failed), only
--      through record_message_delivery below. message_log stays append-only for app_user (SELECT, INSERT).
--    status gains 'suppressed_staging': on staging, a real SMS, WhatsApp or email adapter delivers only to the
--    deployment's OUTBOUND_ALLOWLIST (shared/uat.ts).
-- 3. notifications.title_key gains 'notice.messagingCap' (the admins' 80% warning, in-app, once a month: its
--    dedupe_key is messaging-cap-80:<YYYY-MM>).
-- 4. record_message_delivery(provider, provider message id, status, at): SECURITY DEFINER, app_user only. A delivery
--    callback names no school (the provider calls one URL for every school), so the API, after checking the
--    callback's signature, calls this narrow door: it moves the message's delivery_status forward (sent → delivered
--    → read, or failed before delivery; never back, a replay changes nothing) on its row in each school that logged
--    it, and touches nothing else. It returns 'updated', 'unchanged' or 'unknown' (no such message).
--
-- 5. messaging_spend_holds: the spend a paid dispatch has reserved under the school's cap while its messages are with
--    the providers. A dispatch takes the school's lock in a short transaction, reads the month's billed spend plus the
--    live holds, decides what may go, writes one hold for its billed estimate and commits; it then sends outside any
--    transaction, and a second short transaction writes the message_log rows and deletes the hold. A dispatch that
--    dies in between leaves its hold until expires_at (an hour), so the cap errs towards stopping, never overshooting.
--    A school table (RLS) the seed's reset and reset_training_sandbox deliberately keep: holds are transient and expire
--    on their own (seed/load.ts RESET_KEEPS, training.test.ts KEPT).
SET LOCAL ROLE migrator;

-- ── 1. The platform's templates ─────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE platform_message_templates (
  id uuid PRIMARY KEY,
  -- shared/messaging.ts TEMPLATE_KEYS.
  key text NOT NULL CHECK (key IN ('otp', 'absent_alert', 'circular', 'test_message')),
  language text NOT NULL CHECK (language IN ('en', 'hi', 'kn')),
  body text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 1024),
  variables text[] NOT NULL DEFAULT '{}' CHECK (cardinality(variables) <= 10),
  -- The DLT content template id (19 digits today), NULL until registered.
  dlt_template_id text CHECK (dlt_template_id ~ '^[0-9]{10,30}$'),
  -- Meta's template name (lowercase, digits, underscores) and its language code, NULL until approved.
  whatsapp_template_name text CHECK (whatsapp_template_name ~ '^[a-z0-9_]+$' AND length(whatsapp_template_name) <= 512),
  whatsapp_language text CHECK (whatsapp_language ~ '^[a-z]{2,3}(_[A-Z]{2})?$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (key, language),
  CHECK ((whatsapp_template_name IS NULL) = (whatsapp_language IS NULL))
);
CREATE TRIGGER platform_message_templates_updated_at BEFORE UPDATE ON platform_message_templates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT ON platform_message_templates TO app_user, platform_app;

-- The Hindi and Kannada are machine-written and need a native speaker's review before they are registered (CLAUDE.md).
-- Kannada never puts a case ending straight after a placeholder, so names come after a colon.
INSERT INTO platform_message_templates (id, key, language, body, variables) VALUES
  (gen_random_uuid(), 'otp', 'en', '{code} is your Zocampus sign-in code. Do not share it with anyone.', '{code}'),
  (gen_random_uuid(), 'otp', 'hi', '{code} आपका Zocampus साइन-इन कोड है। इसे किसी के साथ साझा न करें।', '{code}'),
  (gen_random_uuid(), 'otp', 'kn', '{code} ನಿಮ್ಮ Zocampus ಸೈನ್-ಇನ್ ಕೋಡ್. ಇದನ್ನು ಯಾರೊಂದಿಗೂ ಹಂಚಿಕೊಳ್ಳಬೇಡಿ.', '{code}'),
  (gen_random_uuid(), 'absent_alert', 'en',
   'Dear parent, {student_name} was marked absent on {date}. If you did not expect this, please call {school}.',
   '{student_name,date,school}'),
  (gen_random_uuid(), 'absent_alert', 'hi',
   'प्रिय अभिभावक, {student_name} को {date} को अनुपस्थित दर्ज किया गया। यदि आपको इसकी जानकारी नहीं थी, तो कृपया {school} को फ़ोन करें।',
   '{student_name,date,school}'),
  (gen_random_uuid(), 'absent_alert', 'kn',
   'ಆತ್ಮೀಯ ಪೋಷಕರೇ, {date} ರಂದು ಗೈರುಹಾಜರು ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ: {student_name}. ಇದು ನಿಮಗೆ ತಿಳಿದಿಲ್ಲದಿದ್ದರೆ, ದಯವಿಟ್ಟು ಶಾಲೆಗೆ ಕರೆ ಮಾಡಿ: {school}.',
   '{student_name,date,school}'),
  (gen_random_uuid(), 'circular', 'en', '{school}: {title}. Read it in the app: {link}', '{school,title,link}'),
  (gen_random_uuid(), 'circular', 'hi', '{school}: {title}। ऐप में पढ़ें: {link}', '{school,title,link}'),
  (gen_random_uuid(), 'circular', 'kn', '{school}: {title}. ಆ್ಯಪ್‌ನಲ್ಲಿ ಓದಿ: {link}', '{school,title,link}'),
  (gen_random_uuid(), 'test_message', 'en', 'This is a test message from {school} on Zocampus. Please ignore it.',
   '{school}');

-- ── 2. message_log: cost, billing, provider, delivery ───────────────────────────────────────────────────────────────

ALTER TABLE message_log
  ADD COLUMN template_id uuid REFERENCES platform_message_templates (id),
  ADD COLUMN recipient_hash text CHECK (recipient_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN provider text CHECK (provider ~ '^[a-z0-9-]{2,30}$'),
  ADD COLUMN provider_message_id text CHECK (btrim(provider_message_id) <> '' AND length(provider_message_id) <= 200),
  ADD COLUMN provider_cost_paise bigint NOT NULL DEFAULT 0 CHECK (provider_cost_paise BETWEEN 0 AND 100000000),
  ADD COLUMN markup_pct smallint CHECK (markup_pct BETWEEN 0 AND 100),
  ADD COLUMN billed_paise bigint NOT NULL DEFAULT 0 CHECK (billed_paise BETWEEN 0 AND 200000000),
  ADD COLUMN delivery_status text CHECK (delivery_status IN ('sent', 'delivered', 'read', 'failed')),
  ADD COLUMN delivery_updated_at timestamptz,
  ADD CONSTRAINT message_log_provider_id CHECK (provider_message_id IS NULL OR provider IS NOT NULL) NOT VALID,
  ADD CONSTRAINT message_log_delivery_time
    CHECK ((delivery_status IS NULL) = (delivery_updated_at IS NULL)) NOT VALID,
  -- Billed only for a paid school message the provider took, with the markup it was billed at.
  ADD CONSTRAINT message_log_billed_paid_only CHECK (
    billed_paise = 0 OR (
      status = 'delivered' AND channel IN ('sms', 'whatsapp') AND markup_pct IS NOT NULL
      AND purpose NOT IN ('sign_in_code', 'reset_code', 'invite')
    )
  ) NOT VALID,
  -- Only a message handed to a provider has a cost or a delivery status.
  ADD CONSTRAINT message_log_cost_delivered_only CHECK (
    status = 'delivered' OR (provider_cost_paise = 0 AND delivery_status IS NULL)
  ) NOT VALID;
ALTER TABLE message_log VALIDATE CONSTRAINT message_log_provider_id;
ALTER TABLE message_log VALIDATE CONSTRAINT message_log_delivery_time;
ALTER TABLE message_log VALIDATE CONSTRAINT message_log_billed_paid_only;
ALTER TABLE message_log VALIDATE CONSTRAINT message_log_cost_delivered_only;
-- A callback finds its message by the provider's id. Not unique: one send is logged at each school a parent's sign-in
-- code names, and a provider repeating an id must never stop a send's row (and its billing) being written; the
-- callback updates every row with the id.
CREATE INDEX message_log_provider_message_idx ON message_log (provider, provider_message_id)
  WHERE provider_message_id IS NOT NULL;
CREATE INDEX message_log_template_idx ON message_log (template_id) WHERE template_id IS NOT NULL;

ALTER TABLE message_log DROP CONSTRAINT message_log_status_check;
-- NOT VALID, then VALIDATE (as 0014): message_log is young and small, so the scan under the migration's lock is brief.
ALTER TABLE message_log ADD CONSTRAINT message_log_status_check CHECK (
  status IN ('delivered', 'suppressed_uat', 'suppressed_channel_off', 'suppressed_cap', 'suppressed_staging', 'failed')
) NOT VALID;
ALTER TABLE message_log VALIDATE CONSTRAINT message_log_status_check;

-- ── 3. notifications: the messaging cap warning ─────────────────────────────────────────────────────────────────────

ALTER TABLE notifications DROP CONSTRAINT notifications_title_key_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_title_key_check
  CHECK (title_key IN ('notice.absent', 'notice.messagingCap')) NOT VALID;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_title_key_check;

-- ── 4. Delivery callbacks ───────────────────────────────────────────────────────────────────────────────────────────

-- shared/messaging.ts nextDeliveryStatus is the same rule (a test compares them). Errors: 22023 a status or provider
-- that isn't valid.
CREATE FUNCTION record_message_delivery(
  p_provider text, p_provider_message_id text, p_status text, p_at timestamptz
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_row record;
  v_found boolean := false;
  v_updated boolean := false;
  v_rank constant text[] := ARRAY['sent', 'delivered', 'read'];
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('sent', 'delivered', 'read', 'failed') THEN
    RAISE EXCEPTION 'record_message_delivery: unknown status' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_provider IS NULL OR p_provider !~ '^[a-z0-9-]{2,30}$' OR p_provider_message_id IS NULL
     OR btrim(p_provider_message_id) = '' OR length(p_provider_message_id) > 200 OR p_at IS NULL THEN
    RAISE EXCEPTION 'record_message_delivery: provider, message id and time are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR v_row IN
    SELECT m.id, m.delivery_status AS current FROM message_log m
     WHERE m.provider = p_provider AND m.provider_message_id = p_provider_message_id
     ORDER BY m.id
     FOR UPDATE
  LOOP
    v_found := true;
    CONTINUE WHEN v_row.current IS NOT DISTINCT FROM p_status OR v_row.current = 'failed';
    IF p_status = 'failed' THEN
      CONTINUE WHEN v_row.current IS NOT NULL AND v_row.current <> 'sent';
    ELSE
      CONTINUE WHEN v_row.current IS NOT NULL
        AND array_position(v_rank, p_status) <= array_position(v_rank, v_row.current);
    END IF;
    UPDATE message_log SET delivery_status = p_status, delivery_updated_at = p_at WHERE id = v_row.id;
    v_updated := true;
  END LOOP;
  IF NOT v_found THEN
    RETURN 'unknown';
  END IF;
  RETURN CASE WHEN v_updated THEN 'updated' ELSE 'unchanged' END;
END
$$;

DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION record_message_delivery(text, text, text, timestamptz) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
END
$$;
REVOKE ALL ON FUNCTION record_message_delivery(text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_message_delivery(text, text, text, timestamptz) TO app_user;

-- ── 5. Spend holds ──────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE messaging_spend_holds (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  -- The billed estimate reserved (paise), counted in the IST month of created_at until it is released or expires.
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 10000000000),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '1 day')
);
CREATE INDEX messaging_spend_holds_school_idx ON messaging_spend_holds (school_id, created_at);
SELECT enable_school_isolation('messaging_spend_holds', ARRAY['select', 'insert', 'delete']);
GRANT SELECT, INSERT, DELETE ON messaging_spend_holds TO app_user;
GRANT SELECT ON messaging_spend_holds TO platform_app;
