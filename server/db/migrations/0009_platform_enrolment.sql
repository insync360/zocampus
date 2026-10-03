-- 0009: the first platform owner on a new environment (task platform-owner-bootstrap).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- A real environment (staging, production) never gets the seed's local demo owner. Its first owner is made by an
-- operator with scripts/ops/create-platform-owner.sh, which runs the release's dist/platform-owner.js through the SSM
-- tunnel: a platform_users row with no password and no authenticator yet, and a one-time enrolment link (at most 24
-- hours; only the token's sha256 is stored, like sessions and invites). The person opens the link, sets a password,
-- enrols an authenticator and is signed in (src/auth/platform-enrolment.ts).
--
-- 1. platform_users: password_hash and totp_secret may be NULL until enrolment finishes, and totp_enabled_at says when
--    the authenticator was confirmed. Existing rows were made with both (0004's NOT NULLs), so they count as enrolled
--    from their creation. Sign-in requires an enrolled account; a half-enrolled one (password set, authenticator not
--    confirmed) can only finish through its enrolment session.
-- 2. platform_enrolments: the links. Single use (used_at), revocable (revoked_at: a reissue revokes the live ones),
--    expiring at most 24 hours after issue: dated by the database's clock, a CHECK bounds the lifetime and a trigger
--    refuses a created_at in the future, so no code path (or skewed operator clock) can mint a longer one.
-- 3. platform_sessions gains the 'enrolling' state: the short session a used link opens, which may only set up and
--    confirm the authenticator (never the console, never the sign-in code step).
SET LOCAL ROLE migrator;

-- ── 1. platform_users ───────────────────────────────────────────────────────────────────────────────────────────────

ALTER TABLE platform_users
  ALTER COLUMN password_hash DROP NOT NULL,
  ALTER COLUMN totp_secret DROP NOT NULL,
  ADD COLUMN totp_enabled_at timestamptz;
UPDATE platform_users SET totp_enabled_at = created_at WHERE totp_enabled_at IS NULL;
-- Enrolled means both: a password and a confirmed authenticator.
ALTER TABLE platform_users
  ADD CONSTRAINT platform_users_enrolled_complete
  CHECK (totp_enabled_at IS NULL OR (password_hash IS NOT NULL AND totp_secret IS NOT NULL));

-- ── 2. platform_enrolments ──────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE platform_enrolments (
  id uuid PRIMARY KEY,
  platform_user_id uuid NOT NULL REFERENCES platform_users (id),
  -- sha256 of the 32-byte token in the link's fragment; the token itself is never stored.
  token_hash bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours'),
  CHECK (used_at IS NULL OR revoked_at IS NULL)
);
-- The times come from the database, not the operator's laptop: created_at may not be in the future (so the 24-hour
-- CHECK above really bounds the link against the server's clock). A minute of slack for the transaction's own time.
CREATE FUNCTION platform_enrolments_created_now() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_at > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'platform_enrolments.created_at is in the future' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER platform_enrolments_created_now BEFORE INSERT OR UPDATE OF created_at, expires_at
  ON platform_enrolments FOR EACH ROW EXECUTE FUNCTION platform_enrolments_created_now();
REVOKE ALL ON FUNCTION platform_enrolments_created_now() FROM PUBLIC;

CREATE INDEX platform_enrolments_user_idx ON platform_enrolments (platform_user_id);
-- At most one live link per person at a time (a reissue revokes the old one first).
CREATE UNIQUE INDEX platform_enrolments_one_open_idx ON platform_enrolments (platform_user_id)
  WHERE used_at IS NULL AND revoked_at IS NULL;

-- Only platform_app (no DELETE: the rows are the record of who was let in, and when).
ALTER TABLE platform_enrolments ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_enrolments FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_enrolments_platform_all ON platform_enrolments FOR ALL TO platform_app
  USING (true) WITH CHECK (true);
CREATE POLICY platform_enrolments_migrator_all ON platform_enrolments FOR ALL TO migrator
  USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON platform_enrolments TO platform_app;

-- ── 3. The enrolment session ────────────────────────────────────────────────────────────────────────────────────────

-- 0004's two unnamed CHECKs that mention the state, found by their definitions: the list of states, and "anything but
-- mfa_pending has passed the authenticator", which becomes "an active session has passed the authenticator" (an
-- enrolling session hasn't, yet).
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'platform_sessions'::regclass AND contype = 'c'
       AND (pg_get_constraintdef(oid) = 'CHECK ((state = ANY (ARRAY[''active''::text, ''mfa_pending''::text])))'
         OR pg_get_constraintdef(oid) = 'CHECK (((state = ''mfa_pending''::text) OR (mfa_verified_at IS NOT NULL)))')
  LOOP
    EXECUTE format('ALTER TABLE platform_sessions DROP CONSTRAINT %I', r.conname);
  END LOOP;
END
$$;
ALTER TABLE platform_sessions
  ADD CONSTRAINT platform_sessions_state_check CHECK (state IN ('active', 'mfa_pending', 'enrolling')),
  ADD CONSTRAINT platform_sessions_active_mfa_check CHECK (state <> 'active' OR mfa_verified_at IS NOT NULL);

-- ── 4. Only an enrolled owner counts as enabled ─────────────────────────────────────────────────────────────────────
-- 0008's platform_user_enabled (whether a platform-made school-admin invite still works) also requires a confirmed
-- authenticator, so an owner mid-(re)enrolment doesn't count. (transition_school, create_school and
-- invite_school_admin take the id of an active session's user, which is always enrolled.)
CREATE OR REPLACE FUNCTION platform_user_enabled(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM platform_users u
     WHERE u.id = p_id AND u.disabled_at IS NULL AND u.role = 'owner' AND u.totp_enabled_at IS NOT NULL
  )
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION platform_user_enabled(uuid) SET search_path = pg_catalog, %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION platform_enrolments_created_now() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
