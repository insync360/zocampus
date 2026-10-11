-- 0031: support access, tickets, the status page and maintenance notices (Prompt 33; PRD BILL-5, BILL-6).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- This migration adds NO SECURITY DEFINER function. platform_app still has no BYPASSRLS. A support view reads a
-- school's data as app_user inside withSchool, exactly like the school itself, and never as platform_app.
--
-- 1. support_grants: one row per request to look at a school ("view as school"). A school table: the school's admin
--    reads its own rows and decides them; the platform console reads them all.
--    - platform_app INSERTs a request (kind 'consent': undecided) or, for an enabled OWNER only, a break-glass grant
--      (already granted, nobody at the school decided it). It may afterwards set ended_at and nothing else: it can
--      never grant itself consent, lengthen a grant or undo a revocation (column grants).
--    - app_user (the school) may set the decision, the revocation and nothing else; it cannot insert a grant.
--    - At most 60 minutes, by a CHECK. Once decided, revoked or ended, those facts never change (a trigger).
--    - Never deleted or truncated (a trigger; no DELETE grant).
--    A grant is live only while: granted, not revoked, not ended, and the API's clock is before expires_at. Nothing
--    stores "active": the API reads these facts on every request (src/auth/support-session.ts).
-- 2. support_sessions: the support view's own sign-in, apart from sessions (a school person's) and platform_sessions
--    (the console's). platform_app inserts a row holding the hash of a one-time code (60 seconds) for one live grant;
--    the school's address redeems it (app_user: the code hash becomes a cookie token hash). A school table: a token
--    is looked for inside one school only, and a grant's session can never be found from another school.
--    Neither table gets 0006's read-only policies: revoking an access and ending a support view must work at a
--    suspended school too (lifecycle.test.ts lists them with audit_log).
-- 3. A support view is READ-ONLY IN THE DATABASE. withSchool sets app.support_grant for the transaction of a support
--    view (src/db/school-scope.ts); app_school_writable() (0006) now answers false while it is set, so 0006's
--    RESTRICTIVE policies refuse every INSERT, UPDATE and DELETE by app_user on every school table, present and
--    future, whatever route was reached. And the tables that hold secrets or the most private records
--    (gateway keys, invite and push tokens, documents, health notes, office notes, private messages, and everything
--    about pay: salaries, bank accounts, loans, payroll runs and payslips) get a RESTRICTIVE SELECT policy that
--    shows a support view no row at all.
-- 4. support_tickets and support_ticket_messages: a school's tickets to the platform team. School tables (a school
--    sees only its own). A message marked internal is a platform-only note: a RESTRICTIVE policy keeps every internal
--    row from app_user, so no query the school's API runs can return one; app_user can't write one either, nor a
--    message posing as the platform. Messages are append-only.
-- 5. platform_notices (+ updates, + the schools a notice is for): incidents and planned maintenance, written by the
--    platform owner. Not school data. app_user reads a notice only if it is for every school or for the
--    transaction's school; with no school set (the public status page) only notices for every school.
-- 6. notifications.title_key and message_log.purpose gain this prompt's values, rebuilt from the live constraints.
-- reset_training_sandbox is NOT replaced: the new tables name accounts (users, platform_users), never the staff,
-- students or guardians a reset deletes, and a sandbox keeps its support history like its audit log.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys with an index each, forced RLS,
-- explicit grants.
SET LOCAL ROLE migrator;

-- ── 1. Support grants ───────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE support_grants (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  kind text NOT NULL CHECK (kind IN ('consent', 'break_glass')),
  requested_by uuid NOT NULL REFERENCES platform_users (id),
  -- As they were when asked: the school shows them without reading platform_users (which it can't).
  requested_by_name text NOT NULL CHECK (btrim(requested_by_name) <> '' AND length(requested_by_name) <= 200),
  requested_by_role text NOT NULL CHECK (requested_by_role IN ('owner', 'support')),
  -- shared/support.ts SUPPORT_REASON_MIN / MAX, BREAK_GLASS_REASON_MIN.
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 500),
  requested_minutes smallint NOT NULL CHECK (requested_minutes BETWEEN 1 AND 60),
  requested_at timestamptz NOT NULL,
  -- An unanswered request lapses (at most 24 hours).
  request_expires_at timestamptz NOT NULL,
  decision text CHECK (decision IN ('granted', 'declined')),
  decided_at timestamptz,
  -- The school person who decided; NULL for break-glass.
  decided_by uuid REFERENCES users (id),
  decided_by_name text CHECK (decided_by_name IS NULL OR (btrim(decided_by_name) <> '' AND length(decided_by_name) <= 200)),
  granted_minutes smallint CHECK (granted_minutes BETWEEN 1 AND 60),
  -- When access ends. The API's clock decides, on every request.
  expires_at timestamptz,
  -- The school ended it early.
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users (id),
  revoked_by_name text CHECK (revoked_by_name IS NULL OR (btrim(revoked_by_name) <> '' AND length(revoked_by_name) <= 200)),
  -- The team member withdrew the request or ended the access early.
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CONSTRAINT support_grants_request_window CHECK (
    request_expires_at > requested_at AND request_expires_at <= requested_at + interval '24 hours'
  ),
  CONSTRAINT support_grants_decision_together CHECK (
    (decision IS NULL) = (decided_at IS NULL)
    AND (decision IS NOT DISTINCT FROM 'granted') = (expires_at IS NOT NULL)
    AND (decision IS NOT DISTINCT FROM 'granted') = (granted_minutes IS NOT NULL)
    AND (decided_by IS NULL) = (decided_by_name IS NULL)
  ),
  -- BILL-5: at most 60 minutes, counted from the decision.
  CONSTRAINT support_grants_at_most_an_hour CHECK (
    expires_at IS NULL
    OR (expires_at > decided_at AND expires_at <= decided_at + interval '60 minutes'
        AND expires_at = decided_at + make_interval(mins => granted_minutes))
  ),
  -- Consent is a school person's decision, made while the request stands; break-glass is granted as it is created
  -- and names nobody at the school.
  CONSTRAINT support_grants_who_decided CHECK (
    (kind = 'consent' AND (decision IS NULL OR (decided_by IS NOT NULL AND decided_at >= requested_at
                                               AND decided_at < request_expires_at)))
    OR (kind = 'break_glass' AND decision = 'granted' AND decided_by IS NULL AND decided_at = requested_at
        AND requested_by_role = 'owner' AND length(btrim(reason)) >= 30)
  ),
  CONSTRAINT support_grants_revoked_together CHECK (
    (revoked_at IS NULL) = (revoked_by IS NULL) AND (revoked_at IS NULL) = (revoked_by_name IS NULL)
    AND (revoked_at IS NULL OR (decision = 'granted' AND revoked_at >= decided_at))
  ),
  CONSTRAINT support_grants_ended_after_asked CHECK (ended_at IS NULL OR ended_at >= requested_at)
);
-- The school's list, newest first, and the console's per school.
CREATE INDEX support_grants_school_time_idx ON support_grants (school_id, requested_at DESC);
CREATE INDEX support_grants_requester_idx ON support_grants (requested_by, requested_at DESC);
CREATE INDEX support_grants_decided_by_idx ON support_grants (decided_by) WHERE decided_by IS NOT NULL;
CREATE INDEX support_grants_revoked_by_idx ON support_grants (revoked_by) WHERE revoked_by IS NOT NULL;

-- Who may write what, whoever the caller's code is:
--   INSERT  the requester is an enabled platform user in the role the row says; break-glass only for an owner; a
--           consent request arrives undecided, unrevoked and unended.
--   UPDATE  a decision, a revocation and an end are each made once and never changed; a withdrawn or lapsed request
--           can't be decided; whose request it is, its reason and its kind never change (no role has those columns).
CREATE FUNCTION support_grants_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_role text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT u.role INTO v_role FROM platform_users u WHERE u.id = NEW.requested_by AND u.disabled_at IS NULL;
    IF v_role IS NULL OR v_role <> NEW.requested_by_role THEN
      RAISE EXCEPTION 'support_grants: the requester must be an enabled platform user in the stated role'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.kind = 'break_glass' AND v_role <> 'owner' THEN
      RAISE EXCEPTION 'support_grants: only the platform owner may open access without consent'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.kind = 'consent' AND (NEW.decision IS NOT NULL OR NEW.ended_at IS NOT NULL) THEN
      RAISE EXCEPTION 'support_grants: a request for consent starts undecided' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.revoked_at IS NOT NULL OR NEW.ended_at IS NOT NULL THEN
      RAISE EXCEPTION 'support_grants: a new grant is neither revoked nor ended' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.school_id IS DISTINCT FROM OLD.school_id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.requested_by_name IS DISTINCT FROM OLD.requested_by_name
     OR NEW.requested_by_role IS DISTINCT FROM OLD.requested_by_role OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.requested_minutes IS DISTINCT FROM OLD.requested_minutes
     OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
     OR NEW.request_expires_at IS DISTINCT FROM OLD.request_expires_at THEN
    RAISE EXCEPTION 'support_grants: what was asked never changes' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.decision IS NOT NULL AND (
       NEW.decision IS DISTINCT FROM OLD.decision OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_by_name IS DISTINCT FROM OLD.decided_by_name
       OR NEW.granted_minutes IS DISTINCT FROM OLD.granted_minutes OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     ) THEN
    RAISE EXCEPTION 'support_grants: a decision is made once; a grant is never lengthened'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.decision IS NULL AND NEW.decision IS NOT NULL AND OLD.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'support_grants: a withdrawn request cannot be decided' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (
       NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by
       OR NEW.revoked_by_name IS DISTINCT FROM OLD.revoked_by_name
     ) THEN
    RAISE EXCEPTION 'support_grants: a revocation is never undone' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
    RAISE EXCEPTION 'support_grants: an ended access stays ended' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION support_records_are_kept() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% is a permanent record: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END
$$;

CREATE TRIGGER support_grants_guard BEFORE INSERT OR UPDATE ON support_grants
  FOR EACH ROW EXECUTE FUNCTION support_grants_guard();
CREATE TRIGGER support_grants_no_delete BEFORE DELETE ON support_grants
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
CREATE TRIGGER support_grants_no_truncate BEFORE TRUNCATE ON support_grants
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
ALTER TABLE support_grants ENABLE ALWAYS TRIGGER support_grants_guard;
ALTER TABLE support_grants ENABLE ALWAYS TRIGGER support_grants_no_delete;
ALTER TABLE support_grants ENABLE ALWAYS TRIGGER support_grants_no_truncate;

-- ── 2. Support sessions ─────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE support_sessions (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  grant_id uuid NOT NULL,
  platform_user_id uuid NOT NULL REFERENCES platform_users (id),
  -- sha256 of the one-time code from the console (until redeemed), then of the cookie token. Never both.
  code_hash bytea UNIQUE CHECK (length(code_hash) = 32),
  code_expires_at timestamptz NOT NULL,
  token_hash bytea UNIQUE CHECK (length(token_hash) = 32),
  created_at timestamptz NOT NULL,
  activated_at timestamptz,
  -- A copy of the grant's end, for the cookie's lifetime. The grant itself is read on every request.
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  FOREIGN KEY (school_id, grant_id) REFERENCES support_grants (school_id, id),
  CONSTRAINT support_sessions_code_or_token CHECK (
    (code_hash IS NULL OR token_hash IS NULL) AND (token_hash IS NULL) = (activated_at IS NULL)
  ),
  -- The code is good for at most two minutes (shared/support.ts SUPPORT_HANDOFF_SECONDS is 60).
  CONSTRAINT support_sessions_code_window CHECK (
    code_expires_at > created_at AND code_expires_at <= created_at + interval '2 minutes'
  ),
  CONSTRAINT support_sessions_at_most_an_hour CHECK (expires_at <= created_at + interval '60 minutes')
);
CREATE INDEX support_sessions_grant_idx ON support_sessions (school_id, grant_id);
CREATE INDEX support_sessions_platform_user_idx ON support_sessions (platform_user_id);

-- A session row is created for a grant that is live as the database sees it (granted, not revoked, not ended), by
-- that grant's own requester; and its end is the grant's.
CREATE FUNCTION support_sessions_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  g record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO g FROM support_grants x WHERE x.school_id = NEW.school_id AND x.id = NEW.grant_id FOR SHARE;
    IF NOT FOUND OR g.decision IS DISTINCT FROM 'granted' OR g.revoked_at IS NOT NULL OR g.ended_at IS NOT NULL
       OR g.requested_by <> NEW.platform_user_id OR NEW.expires_at <> g.expires_at
       OR NEW.created_at >= g.expires_at THEN
      RAISE EXCEPTION 'support_sessions: no live grant of this team member' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.token_hash IS NOT NULL OR NEW.code_hash IS NULL OR NEW.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'support_sessions: a session starts as an unused code' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.school_id IS DISTINCT FROM OLD.school_id
     OR NEW.grant_id IS DISTINCT FROM OLD.grant_id OR NEW.platform_user_id IS DISTINCT FROM OLD.platform_user_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.code_expires_at IS DISTINCT FROM OLD.code_expires_at THEN
    RAISE EXCEPTION 'support_sessions: whose session it is and when it ends never change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  -- A code is redeemed once: code → token. A token is never replaced, and a used or revoked row gets no new code.
  IF NEW.code_hash IS DISTINCT FROM OLD.code_hash AND NEW.code_hash IS NOT NULL THEN
    RAISE EXCEPTION 'support_sessions: a code is never reissued' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.token_hash IS NOT NULL AND NEW.token_hash IS DISTINCT FROM OLD.token_hash THEN
    RAISE EXCEPTION 'support_sessions: a token is never replaced' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.token_hash IS NULL AND NEW.token_hash IS NOT NULL AND (OLD.code_hash IS NULL OR OLD.revoked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'support_sessions: only an unused, unrevoked code becomes a session'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'support_sessions: a revoked session stays revoked' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER support_sessions_guard BEFORE INSERT OR UPDATE ON support_sessions
  FOR EACH ROW EXECUTE FUNCTION support_sessions_guard();
CREATE TRIGGER support_sessions_no_delete BEFORE DELETE ON support_sessions
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
CREATE TRIGGER support_sessions_no_truncate BEFORE TRUNCATE ON support_sessions
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
ALTER TABLE support_sessions ENABLE ALWAYS TRIGGER support_sessions_guard;
ALTER TABLE support_sessions ENABLE ALWAYS TRIGGER support_sessions_no_delete;
ALTER TABLE support_sessions ENABLE ALWAYS TRIGGER support_sessions_no_truncate;

-- Row-level security, written out rather than through enable_school_isolation: these two tables must NOT get 0006's
-- read-only policies (see the header). Same shape otherwise: forced, app_user keyed on app_school_id().
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['support_grants', 'support_sessions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT TO app_user USING (school_id = (SELECT app_school_id()))', t || '_school_select', t
    );
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR UPDATE TO app_user USING (school_id = (SELECT app_school_id())) '
      'WITH CHECK (school_id = (SELECT app_school_id()))', t || '_school_update', t
    );
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO platform_app USING (true)', t || '_platform_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO platform_app WITH CHECK (true)', t || '_platform_insert', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR UPDATE TO platform_app USING (true) WITH CHECK (true)', t || '_platform_update', t
    );
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO migrator USING (true) WITH CHECK (true)', t || '_migrator_all', t);
  END LOOP;
END
$$;

-- The school: reads its grants; decides and revokes. Never inserts one, never touches what was asked.
GRANT SELECT ON support_grants TO app_user;
GRANT UPDATE (decision, decided_at, decided_by, decided_by_name, granted_minutes, expires_at, revoked_at, revoked_by,
              revoked_by_name)
  ON support_grants TO app_user;
-- The platform: asks, reads, and withdraws or ends. Never a decision, an expiry or a revocation.
GRANT SELECT, INSERT ON support_grants TO platform_app;
GRANT UPDATE (ended_at) ON support_grants TO platform_app;
-- The school's address redeems a code and ends a session; the console creates the code and may revoke.
GRANT SELECT ON support_sessions TO app_user;
GRANT UPDATE (code_hash, token_hash, activated_at, revoked_at) ON support_sessions TO app_user;
GRANT SELECT, INSERT ON support_sessions TO platform_app;
GRANT UPDATE (revoked_at) ON support_sessions TO platform_app;

-- ── 3. A support view is read-only in the database, and blind to secrets ────────────────────────────────────────────

-- Whether this transaction is a support view (withSchool sets app.support_grant to the grant's id for one).
CREATE FUNCTION app_support_view() RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(current_setting('app.support_grant', true), '') <> ''
$$;
REVOKE ALL ON FUNCTION app_support_view() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_support_view() TO app_user, platform_app;

-- 0006's function, plus the first line: nothing is writable in a support view. Every school table's RESTRICTIVE
-- write policies (0006, and enable_school_isolation since) call this, so this one change covers them all.
CREATE OR REPLACE FUNCTION app_school_writable() RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT NOT app_support_view() AND coalesce(
    (SELECT s.lifecycle_state NOT IN ('suspended', 'offboarded') FROM schools s WHERE s.id = app_school_id()),
    false
  )
$$;
DO $$
BEGIN
  -- CREATE OR REPLACE resets a function's settings: fix the search_path again, as 0006 did.
  EXECUTE format('ALTER FUNCTION app_school_writable() SET search_path = pg_catalog, %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION support_grants_guard() SET search_path = pg_catalog, %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION support_sessions_guard() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION support_grants_guard(), support_sessions_guard(), support_records_are_kept() FROM PUBLIC;

-- Tables a support view never reads a row of: secrets (gateway keys and raw gateway events, invite tokens, push
-- endpoints and keys), the most private records (documents, health, office notes, private messages and queries), and
-- pay (0029: salary templates and structures, bank accounts, whose numbers are sealed, loans, adjustments, payroll
-- runs, payslips and their lines).
-- RESTRICTIVE: it only ever narrows what the school policy allows, and only inside a support view.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'gateway_accounts', 'gateway_events', 'staff_invites', 'push_subscriptions', 'student_documents',
    'staff_documents', 'student_health', 'student_notes', 'thread_messages', 'query_messages',
    'salary_templates', 'salary_template_versions', 'staff_salary_structures', 'staff_bank_accounts', 'staff_loans',
    'payroll_adjustments', 'payroll_runs', 'payslips', 'payslip_lines',
    -- The raw rows of import sheets, and the parents of the private conversations above. (Bell items stay
    -- readable: circulars count their staff readers from them, and a view has no route that lists them.)
    'import_rows', 'import_records', 'message_threads', 'parent_queries', 'ptm_bookings'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON %I AS RESTRICTIVE FOR SELECT TO app_user USING (NOT (SELECT app_support_view()))',
      t || '_hidden_in_support_view', t
    );
  END LOOP;
END
$$;

-- The three writes 0006's policies don't cover, closed for a support view as well: an entry in the school's audit log
-- or message log written as the school (a support view's own entries are written by platform_app, as the platform),
-- and a decision on a support request (a view can never answer a request, its own or anyone's). Leaving a view
-- (support_sessions.revoked_at) is the one write a support view's transaction makes.
CREATE POLICY audit_log_not_in_support_view ON audit_log AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (NOT (SELECT app_support_view()));
CREATE POLICY message_log_not_in_support_view ON message_log AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (NOT (SELECT app_support_view()));
CREATE POLICY support_grants_not_in_support_view ON support_grants AS RESTRICTIVE FOR UPDATE TO app_user
  USING (NOT (SELECT app_support_view())) WITH CHECK (NOT (SELECT app_support_view()));

-- Telling a school about support access, or a person about the answer to their ticket, is the platform's act,
-- written with the grant or the answer in one transaction (so an access without consent can never exist untold),
-- and it must work at a suspended school too, where the school's own connection writes nothing. platform_app may add
-- these four kinds of bell item and no other, only for someone who holds a role at that school, in the neutral
-- module, linking to the app's own Support and Help pages.
CREATE POLICY notifications_platform_support_insert ON notifications FOR INSERT TO platform_app
  WITH CHECK (
    title_key IN ('notice.supportRequest', 'notice.supportBreakGlass', 'notice.ticketReply', 'notice.ticketResolved')
    AND module = 'rep'
    AND (link IN ('/staff', '/admin/settings?section=support')
         OR link ~ '^/(admin|staff)/help\?ticket=[0-9a-f-]{36}$')
    AND EXISTS (SELECT 1 FROM user_roles ur
                 WHERE ur.school_id = notifications.school_id AND ur.user_id = notifications.user_id)
  );
GRANT INSERT ON notifications TO platform_app;

-- ── 4. Tickets ──────────────────────────────────────────────────────────────────────────────────────────────────────

-- One series across the platform ("T-1042"): the team and the school quote the same number.
CREATE SEQUENCE support_ticket_no_seq AS bigint START WITH 1001;

CREATE TABLE support_tickets (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  ticket_no bigint NOT NULL UNIQUE DEFAULT nextval('support_ticket_no_seq'),
  -- shared/support.ts TICKET_CATEGORIES, TICKET_STATUSES, TICKET_PRIORITIES.
  category text NOT NULL
    CHECK (category IN ('sign_in', 'students', 'attendance', 'fees', 'exams', 'messages', 'hr', 'other')),
  subject text NOT NULL CHECK (btrim(subject) <> '' AND length(subject) <= 150),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_progress', 'waiting_school', 'resolved', 'closed')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'urgent')),
  raised_by uuid NOT NULL REFERENCES users (id),
  raised_by_name text NOT NULL CHECK (btrim(raised_by_name) <> '' AND length(raised_by_name) <= 200),
  raised_by_role text NOT NULL CHECK (raised_by_role ~ '^[a-z_]{2,20}$'),
  -- The page and browser it was raised from (shared/support.ts TicketContext): for the platform team only.
  context jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(context) = 'object' AND pg_column_size(context) < 4096),
  assignee_id uuid REFERENCES platform_users (id),
  created_at timestamptz NOT NULL,
  first_response_due_at timestamptz NOT NULL,
  resolve_due_at timestamptz NOT NULL,
  first_responded_at timestamptz,
  resolved_at timestamptz,
  closed_at timestamptz,
  last_message_at timestamptz NOT NULL,
  -- Who wrote the newest message the school can see: tells each side whether the other is waiting on it.
  last_message_by text NOT NULL DEFAULT 'school' CHECK (last_message_by IN ('school', 'platform')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CHECK (first_response_due_at > created_at AND resolve_due_at >= first_response_due_at),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE INDEX support_tickets_school_time_idx ON support_tickets (school_id, last_message_at DESC);
CREATE INDEX support_tickets_raiser_idx ON support_tickets (school_id, raised_by, created_at DESC);
-- The platform queue: what is open, most overdue first.
CREATE INDEX support_tickets_queue_idx ON support_tickets (status, first_response_due_at);
CREATE INDEX support_tickets_assignee_idx ON support_tickets (assignee_id) WHERE assignee_id IS NOT NULL;
CREATE INDEX support_tickets_raised_by_idx ON support_tickets (raised_by);
CREATE TRIGGER support_tickets_updated_at BEFORE UPDATE ON support_tickets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE support_ticket_messages (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  ticket_id uuid NOT NULL,
  author_type text NOT NULL CHECK (author_type IN ('school', 'platform')),
  -- users.id for the school, platform_users.id for the platform (no foreign key: two realms).
  author_id uuid NOT NULL,
  author_name text NOT NULL CHECK (btrim(author_name) <> '' AND length(author_name) <= 200),
  body text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 5000),
  -- A platform-only note: never visible to app_user (the policy below).
  internal boolean NOT NULL DEFAULT false,
  -- An optional file in the private store, inside this school's support prefix.
  attachment_key text,
  attachment_name text CHECK (attachment_name IS NULL OR (btrim(attachment_name) <> '' AND length(attachment_name) <= 120)),
  attachment_type text CHECK (attachment_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  attachment_size bigint CHECK (attachment_size BETWEEN 1 AND 10485760),
  created_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, ticket_id) REFERENCES support_tickets (school_id, id),
  CONSTRAINT support_ticket_messages_internal_is_platform CHECK (NOT internal OR author_type = 'platform'),
  CHECK ((attachment_key IS NULL) = (attachment_name IS NULL)
     AND (attachment_key IS NULL) = (attachment_type IS NULL)
     AND (attachment_key IS NULL) = (attachment_size IS NULL)),
  CONSTRAINT support_ticket_messages_attachment_in_school CHECK (
    attachment_key IS NULL
    OR (left(attachment_key, length('schools/' || school_id::text || '/support/')) = 'schools/' || school_id::text || '/support/'
        AND attachment_key !~ '(^|/)\.\.?(/|$)' AND length(attachment_key) <= 400)
  )
);
CREATE INDEX support_ticket_messages_ticket_idx ON support_ticket_messages (school_id, ticket_id, created_at);
-- One upload backs one message.
CREATE UNIQUE INDEX support_ticket_messages_one_attachment
  ON support_ticket_messages (school_id, attachment_key) WHERE attachment_key IS NOT NULL;
CREATE TRIGGER support_ticket_messages_no_update BEFORE UPDATE ON support_ticket_messages
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
CREATE TRIGGER support_ticket_messages_no_delete BEFORE DELETE ON support_ticket_messages
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
CREATE TRIGGER support_ticket_messages_no_truncate BEFORE TRUNCATE ON support_ticket_messages
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
CREATE TRIGGER support_tickets_no_delete BEFORE DELETE ON support_tickets
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
CREATE TRIGGER support_tickets_no_truncate BEFORE TRUNCATE ON support_tickets
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
ALTER TABLE support_ticket_messages ENABLE ALWAYS TRIGGER support_ticket_messages_no_update;
ALTER TABLE support_ticket_messages ENABLE ALWAYS TRIGGER support_ticket_messages_no_delete;
ALTER TABLE support_ticket_messages ENABLE ALWAYS TRIGGER support_ticket_messages_no_truncate;
ALTER TABLE support_tickets ENABLE ALWAYS TRIGGER support_tickets_no_delete;
ALTER TABLE support_tickets ENABLE ALWAYS TRIGGER support_tickets_no_truncate;

SELECT enable_school_isolation('support_tickets', ARRAY['select', 'insert', 'update']);
SELECT enable_school_isolation('support_ticket_messages', ARRAY['select', 'insert']);
-- Internal notes never reach a school: no row marked internal is visible to app_user, whatever the query. And a
-- school writes only its own side: never an internal note, never a message posing as the platform.
CREATE POLICY support_ticket_messages_no_internal ON support_ticket_messages AS RESTRICTIVE FOR SELECT TO app_user
  USING (NOT internal);
CREATE POLICY support_ticket_messages_school_side ON support_ticket_messages AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (author_type = 'school' AND NOT internal);
-- A school raises a ticket as it is: open, unassigned, unanswered. Its priority is normal or urgent, as asked.
CREATE POLICY support_tickets_raised_plain ON support_tickets AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (status = 'open' AND assignee_id IS NULL AND first_responded_at IS NULL AND resolved_at IS NULL
              AND closed_at IS NULL AND last_message_by = 'school');
-- The platform team answers and works the queue.
CREATE POLICY support_ticket_messages_platform_insert ON support_ticket_messages FOR INSERT TO platform_app
  WITH CHECK (author_type = 'platform');
CREATE POLICY support_tickets_platform_update ON support_tickets FOR UPDATE TO platform_app
  USING (true) WITH CHECK (true);

GRANT SELECT, INSERT ON support_tickets, support_ticket_messages TO app_user;
-- A school changes a ticket by replying to it or closing it. What was raised, by whom, its priority, its assignee and
-- its targets are not the school's to change.
GRANT UPDATE (status, closed_at, last_message_at, last_message_by) ON support_tickets TO app_user;
GRANT USAGE ON SEQUENCE support_ticket_no_seq TO app_user;
GRANT SELECT ON support_tickets, support_ticket_messages TO platform_app;
GRANT INSERT ON support_ticket_messages TO platform_app;
GRANT UPDATE (status, priority, assignee_id, first_responded_at, resolved_at, closed_at, last_message_at,
              last_message_by)
  ON support_tickets TO platform_app;

-- ── 5. Incidents and planned maintenance ────────────────────────────────────────────────────────────────────────────

CREATE TABLE platform_notices (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('incident', 'maintenance')),
  title text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 120),
  status text NOT NULL,
  -- Incidents only: shared/support.ts INCIDENT_IMPACTS.
  impact text CHECK (impact IN ('degraded', 'outage')),
  -- 'all': every school, and the public status page. 'schools': only the schools in platform_notice_schools, as a
  -- banner in their app; never on the public page.
  audience text NOT NULL CHECK (audience IN ('all', 'schools')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  created_by uuid NOT NULL REFERENCES platform_users (id),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT platform_notices_status_of_kind CHECK (
    (kind = 'incident' AND status IN ('investigating', 'identified', 'monitoring', 'resolved') AND impact IS NOT NULL)
    OR (kind = 'maintenance' AND status IN ('scheduled', 'in_progress', 'completed', 'cancelled') AND impact IS NULL
        AND ends_at IS NOT NULL)
  ),
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
);
CREATE INDEX platform_notices_time_idx ON platform_notices (starts_at DESC);
CREATE INDEX platform_notices_created_by_idx ON platform_notices (created_by);
CREATE TRIGGER platform_notices_updated_at BEFORE UPDATE ON platform_notices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- What people were told, in order. Append-only.
CREATE TABLE platform_notice_updates (
  id uuid PRIMARY KEY,
  notice_id uuid NOT NULL REFERENCES platform_notices (id),
  status text NOT NULL CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved', 'scheduled',
                                         'in_progress', 'completed', 'cancelled')),
  body text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 1000),
  created_by uuid NOT NULL REFERENCES platform_users (id),
  created_at timestamptz NOT NULL
);
CREATE INDEX platform_notice_updates_notice_idx ON platform_notice_updates (notice_id, created_at);
CREATE INDEX platform_notice_updates_created_by_idx ON platform_notice_updates (created_by);
CREATE TRIGGER platform_notice_updates_no_update BEFORE UPDATE ON platform_notice_updates
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
CREATE TRIGGER platform_notice_updates_no_delete BEFORE DELETE ON platform_notice_updates
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
CREATE TRIGGER platform_notice_updates_no_truncate BEFORE TRUNCATE ON platform_notice_updates
  FOR EACH STATEMENT EXECUTE FUNCTION support_records_are_kept();
ALTER TABLE platform_notice_updates ENABLE ALWAYS TRIGGER platform_notice_updates_no_update;
ALTER TABLE platform_notice_updates ENABLE ALWAYS TRIGGER platform_notice_updates_no_delete;
ALTER TABLE platform_notice_updates ENABLE ALWAYS TRIGGER platform_notice_updates_no_truncate;

-- The schools a notice with audience 'schools' is for. A school table: a school sees only its own rows, so it can
-- never learn which other schools a notice names.
CREATE TABLE platform_notice_schools (
  school_id uuid NOT NULL REFERENCES schools (id),
  notice_id uuid NOT NULL REFERENCES platform_notices (id),
  PRIMARY KEY (school_id, notice_id)
);
CREATE INDEX platform_notice_schools_notice_idx ON platform_notice_schools (notice_id);

SELECT enable_school_isolation('platform_notice_schools', ARRAY['select']);
CREATE POLICY platform_notice_schools_platform_insert ON platform_notice_schools FOR INSERT TO platform_app
  WITH CHECK (true);
GRANT SELECT ON platform_notice_schools TO app_user;
GRANT SELECT, INSERT ON platform_notice_schools TO platform_app;

ALTER TABLE platform_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_notices FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_notice_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_notice_updates FORCE ROW LEVEL SECURITY;
-- app_user: a notice for every school, or one that names the transaction's school (platform_notice_schools is
-- itself limited to that school by its own policy; with no school set it shows nothing, so only 'all' is left).
CREATE POLICY platform_notices_app_select ON platform_notices FOR SELECT TO app_user
  USING (audience = 'all' OR EXISTS (SELECT 1 FROM platform_notice_schools m WHERE m.notice_id = platform_notices.id));
-- An update is visible with its notice (the sub-select runs under the policy above).
CREATE POLICY platform_notice_updates_app_select ON platform_notice_updates FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM platform_notices n WHERE n.id = platform_notice_updates.notice_id));
CREATE POLICY platform_notices_platform_all ON platform_notices FOR ALL TO platform_app USING (true) WITH CHECK (true);
CREATE POLICY platform_notice_updates_platform_all ON platform_notice_updates FOR ALL TO platform_app
  USING (true) WITH CHECK (true);
CREATE POLICY platform_notices_migrator_all ON platform_notices FOR ALL TO migrator USING (true) WITH CHECK (true);
CREATE POLICY platform_notice_updates_migrator_all ON platform_notice_updates FOR ALL TO migrator
  USING (true) WITH CHECK (true);
GRANT SELECT ON platform_notices, platform_notice_updates TO app_user;
GRANT SELECT, INSERT ON platform_notices, platform_notice_updates TO platform_app;
GRANT UPDATE (status, ends_at) ON platform_notices TO platform_app;

-- ── 6. notifications and message_log ────────────────────────────────────────────────────────────────────────────────
-- Every value the constraint allows today is kept; this prompt's are added. Built from the constraint itself rather
-- than from a list written here, so nothing another migration added before this one ran can be dropped.

DO $$
DECLARE
  v_def text;
  v_values text[];
  v_new text[];
  v_list text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
    FROM pg_constraint c
   WHERE c.conname = 'notifications_title_key_check' AND c.conrelid = 'notifications'::regclass;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('notice.absent' = ANY (v_values)) THEN
    RAISE EXCEPTION '0031: could not read the values of notifications_title_key_check from %', v_def;
  END IF;
  v_new := ARRAY['notice.supportRequest', 'notice.supportBreakGlass', 'notice.ticketReply', 'notice.ticketResolved'];
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || v_new) AS t(v)) x;
  ALTER TABLE notifications DROP CONSTRAINT notifications_title_key_check;
  EXECUTE format(
    'ALTER TABLE notifications ADD CONSTRAINT notifications_title_key_check CHECK (title_key IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE notifications VALIDATE CONSTRAINT notifications_title_key_check;

  SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
    FROM pg_constraint c
   WHERE c.conname = 'message_log_purpose_check' AND c.conrelid = 'message_log'::regclass;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_values FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_values IS NULL OR NOT ('sign_in_code' = ANY (v_values)) THEN
    RAISE EXCEPTION '0031: could not read the values of message_log_purpose_check from %', v_def;
  END IF;
  v_new := ARRAY['support_access', 'support_ticket'];
  SELECT string_agg(quote_literal(v), ', ' ORDER BY v) INTO v_list
    FROM (SELECT DISTINCT v FROM unnest(v_values || v_new) AS t(v)) x;
  ALTER TABLE message_log DROP CONSTRAINT message_log_purpose_check;
  EXECUTE format(
    'ALTER TABLE message_log ADD CONSTRAINT message_log_purpose_check CHECK (purpose IN (%s)) NOT VALID', v_list
  );
  ALTER TABLE message_log VALIDATE CONSTRAINT message_log_purpose_check;
END
$$;
