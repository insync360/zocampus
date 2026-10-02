-- 0001: infrastructure tables for the API skeleton (Prompt 3). No school data here; school tables arrive in Prompt 4.
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
-- Unqualified names, so the tables land in the connection's search_path (public in dev, staging and production; a
-- throwaway schema per integration-test run).

-- Idempotency keys for writes (server/src/http/idempotency.ts). One row per (scope, key); kept 24 hours.
CREATE TABLE idempotency_keys (
  scope text NOT NULL,                      -- 'user:<id>', or 'ip:<HMAC-SHA256 of the address>' (no raw IPs)
  key uuid NOT NULL,                        -- the client's Idempotency-Key header
  method text NOT NULL,
  path text NOT NULL,
  request_hash text NOT NULL,               -- sha256 of method, path with query, and body
  status text NOT NULL CHECK (status IN ('in_progress', 'completed')),
  claim_id uuid NOT NULL,                   -- the claiming request; completing or releasing requires it
  response_status integer,
  response_body text,
  response_content_type text,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (scope, key),
  CHECK (status = 'in_progress' OR response_status IS NOT NULL)
);

-- The cleanup job deletes by expiry.
CREATE INDEX idempotency_keys_expires_at_idx ON idempotency_keys (expires_at);

-- Fixed-window rate-limit counters (server/src/http/rate-limit.ts). The key is an HMAC-SHA256 (keyed with
-- IP_HASH_SECRET) of rule, kind and subject, so no raw or reversible IP addresses or user ids are stored.
CREATE TABLE rate_limit_counters (
  key text NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (key, window_start)
);

CREATE INDEX rate_limit_counters_expires_at_idx ON rate_limit_counters (expires_at);
