-- 0040: app sessions for the native app (Phase 0, lane 0b; docs/superpowers/specs/2026-12-05-native-app-design.md).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Expand only: the release before this one keeps working unchanged. Its web sessions get client 'web' and NULLs in
-- the new columns by default, which every new constraint accepts.
--
-- An app session is a row in `sessions` with client 'app':
-- - token_hash is the sha256 of the current ACCESS token (Authorization: Bearer on the API host), which lasts until
--   access_expires_at (15 minutes). findSession refuses a row whose access_expires_at has passed.
-- - Its refresh tokens are rows in app_refresh_tokens (sha256 only), each single use: refreshing marks the old one
--   used, adds a new one and replaces token_hash. Presenting a used one revokes the whole session (reuse detection).
-- - It carries only the roles the app has screens for, never admin, accountant, front office or counsellor, is always
--   fully signed in (no authenticator step: no app role is TOTP-eligible) and is bound to the app's device id.
-- app_refresh_tokens is an identity table like sessions: found by a hash before any school is known, no school_id,
-- no RLS, and only src/auth/** reaches it (auth-boundary.test.ts).
SET LOCAL ROLE migrator;

-- Locks: a lock wait gives up after 5 s (the deploy retries) rather than queueing every signed-in request behind it
-- (the migrator sets the same; stated here as 0039 does). ADD COLUMN with a constant default changes no rows. Each
-- CHECK is added NOT VALID (no scan under the ACCESS EXCLUSIVE lock beyond the catalog change) and then VALIDATEd,
-- which scans with a lighter lock. The migrator runs this file in one transaction, so a failed VALIDATE rolls the
-- whole file back: never a table left half-changed. (Inside that transaction the ALTER's lock is still held through
-- the scan; sessions is small at launch, so that is brief.)
SET lock_timeout = '5s';

ALTER TABLE sessions
  ADD COLUMN client text NOT NULL DEFAULT 'web',
  ADD COLUMN access_expires_at timestamptz,
  ADD COLUMN device_id text;

ALTER TABLE sessions
  ADD CONSTRAINT sessions_client_check CHECK (client IN ('web', 'app')) NOT VALID,
  ADD CONSTRAINT sessions_device_id_check
    CHECK (device_id IS NULL OR device_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') NOT VALID,
  -- A web session has neither; an app session has both, is active, and only ever holds an app role (so not even a
  -- bug in a role switch can put a desk role on a bearer token).
  ADD CONSTRAINT sessions_client_shape CHECK (
    (client = 'web' AND access_expires_at IS NULL AND device_id IS NULL)
    OR (client = 'app' AND access_expires_at IS NOT NULL AND device_id IS NOT NULL AND state = 'active'
        AND active_role IN ('parent', 'teacher', 'principal', 'staff'))
  ) NOT VALID;
ALTER TABLE sessions VALIDATE CONSTRAINT sessions_client_check;
ALTER TABLE sessions VALIDATE CONSTRAINT sessions_device_id_check;
ALTER TABLE sessions VALIDATE CONSTRAINT sessions_client_shape;

-- Signing in again on the same device replaces that device's earlier app session (src/auth/app-sessions.ts).
-- A plain CREATE INDEX, not CONCURRENTLY: the migrator runs every file in a transaction (src/db/migrator.ts), where
-- CONCURRENTLY can't run. It is a partial index over rows no release has written yet (client = 'app'), on a table
-- that is small at launch, so the write lock it takes is brief.
CREATE INDEX sessions_app_device_idx ON sessions (user_id, device_id) WHERE client = 'app';

CREATE TABLE app_refresh_tokens (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  -- sha256 of the 32-byte refresh token. The token itself is never stored.
  token_hash bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  -- Set when the token was exchanged. A second exchange of the same token revokes its session.
  used_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX app_refresh_tokens_session_idx ON app_refresh_tokens (session_id);

-- The same grants as sessions (0004): app_user only; platform_app never reads token hashes.
GRANT SELECT, INSERT, UPDATE, DELETE ON app_refresh_tokens TO app_user;

-- ── The app's "find your school" (GET /api/v1/schools/lookup, public, rate-limited) ────────────────────────────────
-- app_user can't read schools without a school (forced RLS, its own row only). This SECURITY DEFINER function answers
-- exactly the lookup and nothing more: name, town (schools.city) and subdomain of at most 10 schools in UAT, Handover
-- or Live (never Draft, Setup, Suspended or Offboarded, and never a training sandbox) whose name starts with the
-- query, has a word starting with it, or whose subdomain starts with it, case-insensitively, ordered by name. The
-- query is 3 to 60 characters, and LIKE's wildcards in it are plain characters. On the leak suite's allowlist.
CREATE FUNCTION schools_lookup(p_query text)
RETURNS TABLE (name text, town text, subdomain text)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  WITH q AS (
    SELECT replace(replace(replace(lower(btrim(p_query)), '\', '\\'), '%', '\%'), '_', '\_') AS pattern
    WHERE length(btrim(p_query)) BETWEEN 3 AND 60
  )
  SELECT s.name, s.city, s.subdomain
  FROM schools s, q
  WHERE s.lifecycle_state IN ('uat', 'handover', 'live')
    AND NOT s.is_training
    AND (lower(s.name) LIKE q.pattern || '%'
         OR lower(s.name) LIKE '% ' || q.pattern || '%'
         OR s.subdomain LIKE q.pattern || '%')
  ORDER BY s.name, s.subdomain
  LIMIT 10
$$;

DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION schools_lookup(text) SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION schools_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schools_lookup(text) TO app_user;
