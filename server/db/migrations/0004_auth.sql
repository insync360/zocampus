-- 0004: sign-in for every role (Prompt 5; PRD AUTH-1..AUTH-6, PLAT-1). Our own small auth module, not Better Auth
-- (server/README.md, "Sign-in"): Better Auth stores session tokens and phone codes in plain text.
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Two kinds of table here:
-- - Identity tables are platform-level. A person is one row in `users` whatever schools they belong to (a teacher at
--   one school can be a parent at another). users, user_credentials, sessions, otp_challenges and auth_lockouts are
--   read before any school is known (by phone, email or the hash of a session token), so they have no RLS. sessions
--   and otp_challenges carry a school_id (the school a session or code is for), which makes the leak suite find them:
--   they are listed in its NOT_SCHOOL_TABLES with the reason. Only src/auth/** may use them (a source scan checks).
-- - Who a person is in a school is school data with forced RLS: user_roles (role and scope per school), staff_invites,
--   and staff.user_id.
-- The platform team is a separate realm: platform_users and platform_sessions, which only platform_app can reach.
SET LOCAL ROLE migrator;

-- ── 1. People (platform-level) ──────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE users (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  -- E.164. Parents sign in with it; one person, one number.
  phone text UNIQUE CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  -- Stored lowercase, so the unique constraint is case-insensitive.
  email text UNIQUE CHECK (email = lower(email) AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$' AND length(email) <= 254),
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (phone IS NOT NULL OR email IS NOT NULL)
);
CREATE TRIGGER users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Secrets apart from the profile, so a careless SELECT * on users never carries them.
CREATE TABLE user_credentials (
  user_id uuid PRIMARY KEY REFERENCES users (id),
  -- '$scrypt$ln=15,r=8,p=3$<salt>$<hash>' (src/auth/password.ts); the parameters travel with the hash.
  password_hash text CHECK (password_hash ~ '^\$scrypt\$'),
  password_changed_at timestamptz,
  -- AES-256-GCM under AUTH_SECRET, 'v1:<key id>:<iv>:<ciphertext>:<tag>' (src/auth/crypto.ts).
  totp_secret text CHECK (totp_secret ~ '^v1:'),
  totp_enabled_at timestamptz,
  -- The last 30-second step a code was accepted for: a code can't be used twice.
  totp_last_step bigint CHECK (totp_last_step >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (totp_enabled_at IS NULL OR totp_secret IS NOT NULL),
  CHECK ((password_hash IS NULL) = (password_changed_at IS NULL))
);
CREATE TRIGGER user_credentials_updated_at BEFORE UPDATE ON user_credentials
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ── 2. Sessions, codes and lockouts (platform-level; found by hashes before a school is known) ──────────────────────

CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  -- sha256 of the 32-byte token in the cookie. The token itself is never stored.
  token_hash bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  user_id uuid NOT NULL REFERENCES users (id),
  school_id uuid NOT NULL REFERENCES schools (id),
  -- otp sessions (parents) may only use the parent role; password sessions any role the person holds.
  method text NOT NULL CHECK (method IN ('otp', 'password')),
  active_role text NOT NULL
    CHECK (active_role IN ('parent', 'teacher', 'principal', 'staff', 'admin', 'accountant', 'front_office', 'counsellor')),
  -- mfa_pending: the password was right and an authenticator code is still needed; nothing else is allowed.
  state text NOT NULL CHECK (state IN ('active', 'mfa_pending')),
  device text NOT NULL CHECK (device IN ('phone', 'desktop')),
  remember boolean NOT NULL DEFAULT false,
  -- How far each use pushes idle_expires_at, never past expires_at (the absolute limit).
  idle_seconds integer NOT NULL CHECK (idle_seconds > 0),
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  idle_expires_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  mfa_verified_at timestamptz,
  revoked_at timestamptz,
  CHECK (idle_expires_at <= expires_at)
);
CREATE INDEX sessions_school_idx ON sessions (school_id);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

CREATE TABLE otp_challenges (
  id uuid PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('parent_sign_in', 'password_reset')),
  -- HMAC of the phone or sign-in name (AUTH_SECRET), never the number itself.
  subject_hash text NOT NULL CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  -- The school the code was asked for at its address; NULL at the root address (the school picker follows).
  school_id uuid REFERENCES schools (id),
  -- HMAC-SHA256 of the 6-digit code under AUTH_SECRET: a plain hash of a million codes is no protection.
  code_hash text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  -- After a verified code at the root address: a single-use ticket for picking one of these schools.
  ticket_hash bytea UNIQUE CHECK (length(ticket_hash) = 32),
  ticket_user_id uuid REFERENCES users (id),
  ticket_school_ids uuid[],
  ticket_expires_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((ticket_hash IS NULL) = (ticket_expires_at IS NULL))
);
CREATE INDEX otp_challenges_subject_idx ON otp_challenges (subject_hash, purpose, created_at DESC);
CREATE INDEX otp_challenges_school_idx ON otp_challenges (school_id) WHERE school_id IS NOT NULL;
CREATE INDEX otp_challenges_ticket_user_idx ON otp_challenges (ticket_user_id) WHERE ticket_user_id IS NOT NULL;
CREATE INDEX otp_challenges_expires_at_idx ON otp_challenges (expires_at);

-- Failed sign-ins per subject (an HMAC of the phone, sign-in name or user): 5 in a row lock it for 15 minutes.
CREATE TABLE auth_lockouts (
  subject_hash text PRIMARY KEY CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  failures smallint NOT NULL CHECK (failures >= 0),
  last_failure_at timestamptz NOT NULL,
  locked_until timestamptz
);
CREATE INDEX auth_lockouts_last_failure_idx ON auth_lockouts (last_failure_at);

-- ── 3. Who a person is in a school (school tables, forced RLS) ───────────────────────────────────────────────────────

CREATE TABLE user_roles (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  user_id uuid NOT NULL REFERENCES users (id),
  role text NOT NULL
    CHECK (role IN ('parent', 'teacher', 'principal', 'staff', 'admin', 'accountant', 'front_office', 'counsellor')),
  -- What the role reaches (Prompt 6's can() reads it): the whole school, the teacher's sections, a parent's children,
  -- or only the person's own records.
  scope text NOT NULL CHECK (scope IN ('school', 'own_sections', 'own_children', 'self')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, user_id, role)
);
CREATE INDEX user_roles_user_idx ON user_roles (user_id);

-- The person behind a staff record, once they accepted an invite.
ALTER TABLE staff ADD COLUMN user_id uuid REFERENCES users (id);
CREATE UNIQUE INDEX staff_user_idx ON staff (school_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX staff_user_fk_idx ON staff (user_id) WHERE user_id IS NOT NULL;

CREATE TABLE staff_invites (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  staff_id uuid NOT NULL,
  roles text[] NOT NULL CHECK (
    cardinality(roles) BETWEEN 1 AND 8
    AND roles <@ ARRAY['teacher', 'principal', 'staff', 'admin', 'accountant', 'front_office', 'counsellor']::text[]
  ),
  channel text NOT NULL CHECK (channel IN ('phone', 'email')),
  -- HMAC of the phone or email the link was sent to: acceptance needs the staff record to still say the same, and
  -- the account is found or created by that address only (the one the link proves).
  sent_to_hash text NOT NULL CHECK (sent_to_hash ~ '^[0-9a-f]{64}$'),
  -- sha256 of the 32-byte token in the invite link; single use, 7 days.
  token_hash bytea NOT NULL CHECK (length(token_hash) = 32),
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_user_id uuid REFERENCES users (id),
  revoked_at timestamptz,
  UNIQUE (school_id, id),
  UNIQUE (school_id, token_hash),
  FOREIGN KEY (school_id, staff_id) REFERENCES staff (school_id, id),
  CHECK (expires_at > created_at),
  CHECK ((accepted_at IS NULL) = (accepted_user_id IS NULL))
);
CREATE INDEX staff_invites_staff_idx ON staff_invites (school_id, staff_id);
CREATE INDEX staff_invites_created_by_idx ON staff_invites (created_by);
CREATE INDEX staff_invites_accepted_user_idx ON staff_invites (accepted_user_id) WHERE accepted_user_id IS NOT NULL;

SELECT enable_school_isolation('user_roles');
SELECT enable_school_isolation('staff_invites');

-- ── 4. The platform team (a realm of its own; only platform_app) ────────────────────────────────────────────────────

CREATE TABLE platform_users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (email = lower(email) AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  role text NOT NULL CHECK (role IN ('owner', 'support')),
  password_hash text NOT NULL CHECK (password_hash ~ '^\$scrypt\$'),
  -- TOTP is always required for the platform team, so every account has a secret.
  totp_secret text NOT NULL CHECK (totp_secret ~ '^v1:'),
  totp_last_step bigint CHECK (totp_last_step >= 0),
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER platform_users_updated_at BEFORE UPDATE ON platform_users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE platform_sessions (
  id uuid PRIMARY KEY,
  token_hash bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  platform_user_id uuid NOT NULL REFERENCES platform_users (id),
  state text NOT NULL CHECK (state IN ('active', 'mfa_pending')),
  idle_seconds integer NOT NULL CHECK (idle_seconds > 0),
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  idle_expires_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  mfa_verified_at timestamptz,
  revoked_at timestamptz,
  CHECK (idle_expires_at <= expires_at),
  CHECK (state = 'mfa_pending' OR mfa_verified_at IS NOT NULL)
);
CREATE INDEX platform_sessions_user_idx ON platform_sessions (platform_user_id);
CREATE INDEX platform_sessions_expires_at_idx ON platform_sessions (expires_at);

-- Sign-in events that belong to no school (the platform team, and failures at the root address before a school is
-- known). Append-only like audit_log, with the same triggers.
CREATE TABLE platform_audit (
  id uuid PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  realm text NOT NULL CHECK (realm IN ('school', 'platform')),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'platform', 'system')),
  actor_id uuid,
  action text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$'),
  entity_type text NOT NULL CHECK (btrim(entity_type) <> ''),
  entity_id uuid,
  detail jsonb CHECK (detail IS NULL OR pg_column_size(detail) < 8192),
  request_id text,
  CHECK (actor_type = 'system' OR actor_id IS NOT NULL)
);
CREATE INDEX platform_audit_time_idx ON platform_audit (occurred_at DESC);
CREATE INDEX platform_audit_actor_idx ON platform_audit (actor_id) WHERE actor_id IS NOT NULL;
CREATE TRIGGER platform_audit_stamp_time BEFORE INSERT ON platform_audit
  FOR EACH ROW EXECUTE FUNCTION audit_log_stamp_time();
CREATE TRIGGER platform_audit_no_update_delete BEFORE UPDATE OR DELETE ON platform_audit
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_is_append_only();
CREATE TRIGGER platform_audit_no_truncate BEFORE TRUNCATE ON platform_audit
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_is_append_only();
ALTER TABLE platform_audit ENABLE ALWAYS TRIGGER platform_audit_no_update_delete;
ALTER TABLE platform_audit ENABLE ALWAYS TRIGGER platform_audit_no_truncate;
-- app_user may only add school-realm entries (failures before a school is known) and never read them; platform_app
-- reads everything and adds platform entries.
ALTER TABLE platform_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_audit_app_insert ON platform_audit FOR INSERT TO app_user
  WITH CHECK (realm = 'school' AND actor_type IN ('user', 'system'));
CREATE POLICY platform_audit_platform_select ON platform_audit FOR SELECT TO platform_app USING (true);
CREATE POLICY platform_audit_platform_insert ON platform_audit FOR INSERT TO platform_app WITH CHECK (true);
CREATE POLICY platform_audit_migrator_all ON platform_audit FOR ALL TO migrator USING (true) WITH CHECK (true);

-- ── 5. Before sign-in: two narrow lookups (SECURITY DEFINER, on the leak suite's allowlist) ──────────────────────────
-- app_user can't read schools without a school, and can't read guardians across schools. These two functions answer
-- exactly what sign-in needs and nothing more. They run as migrator (which has an all-rows policy), with the
-- search_path fixed to this schema (set below with the schema's real name, since the tests use throwaway schemas).

-- The school at <subdomain>.<our domain>: id, display name and lifecycle state, for an exact (lowercase) match only.
CREATE FUNCTION school_by_subdomain(p_subdomain text)
RETURNS TABLE (id uuid, name text, lifecycle_state text)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT s.id, s.name, s.lifecycle_state FROM schools s WHERE s.subdomain = p_subdomain
$$;

-- The schools where a phone belongs to a guardian (the parent's school picker). The API calls it before a code is
-- sent only to decide whether to send one (the response is the same either way), and lists the schools to the
-- person only after the code for that phone was verified (src/auth/parent.ts).
CREATE FUNCTION schools_for_phone(p_phone text)
RETURNS TABLE (id uuid, name text, subdomain text)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT DISTINCT s.id, s.name, s.subdomain
  FROM guardians g JOIN schools s ON s.id = g.school_id
  WHERE g.phone = p_phone AND s.lifecycle_state IN ('setup', 'uat', 'handover', 'live')
$$;
-- Serves schools_for_phone (the existing index leads with school_id).
CREATE INDEX guardians_phone_global_idx ON guardians (phone);

DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION school_by_subdomain(text) SET search_path = pg_catalog, %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION schools_for_phone(text) SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION school_by_subdomain(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION schools_for_phone(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION school_by_subdomain(text) TO app_user;
GRANT EXECUTE ON FUNCTION schools_for_phone(text) TO app_user;

-- ── 6. Idempotency keys get the school in their scope ────────────────────────────────────────────────────────────────
-- A signed-in key is scoped 'user:<user id>@<school id>' (and school_id is filled), so a person who belongs to two
-- schools has separate key spaces; the platform team's keys are 'platform:<id>'. Before this build nothing was
-- signed in, so no 'user:' rows exist to migrate; any that do (none should) are dropped, as 0003 did.
DELETE FROM idempotency_keys WHERE scope LIKE 'user:%' AND school_id IS NULL;
ALTER TABLE idempotency_keys DROP CONSTRAINT idempotency_keys_scope_format;
ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_scope_format CHECK (scope ~ '^(ip|user|platform):');
ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_school_scope
  CHECK (school_id IS NULL OR scope LIKE 'user:%@' || school_id::text);

-- ── 7. Grants (nothing by default) ───────────────────────────────────────────────────────────────────────────────────

GRANT SELECT, INSERT ON users TO app_user;
GRANT UPDATE (name, phone, email, disabled_at) ON users TO app_user;
GRANT SELECT, INSERT, UPDATE ON user_credentials TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions, otp_challenges, auth_lockouts TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_roles TO app_user;
-- DELETE only so the demo school's reset (db:seed --reset) can clear it; invites are not records anyone audits.
GRANT SELECT, INSERT, UPDATE, DELETE ON staff_invites TO app_user;
GRANT INSERT ON platform_audit TO app_user;

GRANT SELECT ON users, user_roles, staff_invites TO platform_app;
GRANT SELECT, INSERT, UPDATE ON platform_users, platform_sessions TO platform_app;
GRANT DELETE ON platform_sessions TO platform_app;
GRANT SELECT, INSERT ON platform_audit TO platform_app;
