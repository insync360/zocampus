-- 0003: idempotency keys get ready for schools and never keep anonymous response bodies (Prompt 4 review).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
SET LOCAL ROLE migrator;

-- Keys are scoped 'user:<id>' or 'ip:<hmac>' (src/http/idempotency.ts); make that a rule. Keys live 24 hours, so a
-- row with any other scope (none should exist) is simply dropped first.
DELETE FROM idempotency_keys WHERE scope !~ '^(ip|user):';
ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_scope_format CHECK (scope ~ '^(ip|user):');

-- Before sign-in a key is scoped to the client's IP (an HMAC). A shared or re-assigned address must never hand one
-- person's response to another, so those responses are not stored: the key still dedupes the write, and a replay
-- gets 409 idempotency_already_processed. The app enforces it; this makes it a rule. Bodies stored by an earlier
-- build are cleared first (the keys themselves stay, so their writes still dedupe).
UPDATE idempotency_keys SET response_body = NULL WHERE scope LIKE 'ip:%' AND response_body IS NOT NULL;
ALTER TABLE idempotency_keys
  ADD CONSTRAINT idempotency_keys_no_anonymous_body CHECK (scope NOT LIKE 'ip:%' OR response_body IS NULL);

-- The school a signed-in key was used in. Nullable and unused for now: Prompt 5 (sessions) fills it and makes it part
-- of the scope and primary key, so a user who belongs to two schools has separate key spaces. A plain foreign key, no
-- RLS: rows are found by (scope, key), and the table holds no school data beyond stored response bodies.
ALTER TABLE idempotency_keys ADD COLUMN school_id uuid REFERENCES schools (id);
CREATE INDEX idempotency_keys_school_idx ON idempotency_keys (school_id) WHERE school_id IS NOT NULL;
