-- 0052: Hostel, step 2: allotments (who sleeps in which bed, from when until when) (Dec 2026;
-- docs/superpowers/specs/2026-12-16-hostel-design.md "Allotment"). Tasks 6-8 add the hostel fee to this same file
-- before it is merged.
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Expand only: the release before this one never reads or writes the new table.
--   1. hostel_allotments: a school table with forced RLS. One row per stay in a bed: from_date, and to_date with the
--      reason once it ended. History is never rewritten: a move closes the row ("moved") and opens a new one; a closed
--      row never changes again, and what a row is about (student, bed, from, source, who made it) never changes. Two
--      partial unique indexes keep one current allotment per bed and one per student, whatever the app does.
--   2. Rows are deleted only by a reset of a demo, training or draft school (0051's guard, under 0033's year purge),
--      by the privacy erasure of a student who has left the school (the transaction names the student in
--      app.erase_student; src/privacy/erasure.ts), or by the undo of a day-one boarders import (Task 8) for the
--      stays that batch made and nothing has touched since (the transaction names the batch in
--      app.undo_boarders_batch; src/imports/boarders.ts).
--   3. The training sandbox's reset deletes the allotments too.
--   4. ledger_entries gets the 'extra_charge' type (Task 6; spec "Hostel fee"): a charge added to an existing account
--      after its year was billed, positive, on no instalment, with its own due date (due_on) and name (charge_name,
--      "Hostel fee"), optionally naming the hostel allotment it is the fee of (one charge per allotment). Reversals may
--      cancel one. A payment entry that pays an extra charge names it too (charge_name), so the reports put the money
--      under that name. The old release never writes these columns or this type, and reads an account that has one
--      only through the new release.
--   5. fee_reminders may be about an extra charge: due_key is the charge's entry id, with no instalment.
--   6. 0033's rebase guard is left as it is: an extra charge is not billing, so a placeholder account that holds one
--      can still be billed in place (its structure is set and its charges raised; the extra charge stays as it is).
--   7. hostel_fee_categories (Task 7; spec "Hostel fee"): a school table with forced RLS, per academic year like
--      route_fees: a name and a yearly amount. hostel_rooms.fee_category_id names one (a foreign key). A year that is
--      archived is read-only (0033's year guard). Deleted only by a reset (year purge).
--   8. fee_account_notes (Task 7): a note on a fee account for the office ("Moved to a cheaper room: consider a
--      concession"), append-only, never shown to the family. Deleted only by a reset (year purge).
--   9. An allotment may end with 'year_end' and start with source 'rollover': the year rollover closes each continuing
--      boarder's stay on the new year's first day and opens the same bed again from that day, so each year's stay has
--      its own hostel fee (one charge per allotment). The old release never reads these values (the table is new).
--  10. hostel_allotments.pending_charge_paise, pending_due_on, pending_reason (fix round 1): a hostel fee asked for
--      before the student had a fee account this year, charged when the account is generated.
--  11. import_batches.kind gains 'boarders' (Task 8: the day-one boarders upload). The old release never makes one.
SET LOCAL ROLE migrator;

-- See 0040: a lock wait gives up after 5 s (the deploy retries).
SET lock_timeout = '5s';

-- ── 1. Allotments ───────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE hostel_allotments (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  student_id uuid NOT NULL,
  bed_id uuid NOT NULL,
  -- The first day in the bed, and the day they left it (the bed is free from that day). NULL while current.
  from_date date NOT NULL,
  to_date date,
  end_reason text CHECK (end_reason IN ('moved', 'left_hostel', 'left_school', 'year_end', 'other')),
  note text CHECK (length(note) BETWEEN 1 AND 500),
  -- The office, the day-one upload of current boarders (Task 8: "loaded, not charged"), or the year rollover carrying
  -- a continuing boarder into the new year in the same bed (Task 7).
  source text NOT NULL DEFAULT 'office' CHECK (source IN ('office', 'upload', 'rollover')),
  -- Whether the hostel fee was charged with this allotment (Task 7).
  charged boolean NOT NULL DEFAULT false,
  -- Who made it (NULL: the system, e.g. a seed).
  created_by uuid REFERENCES users (id),
  created_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, bed_id) REFERENCES hostel_beds (school_id, id),
  CONSTRAINT hostel_allotments_dates CHECK (to_date IS NULL OR to_date >= from_date),
  CONSTRAINT hostel_allotments_ended CHECK ((to_date IS NULL) = (end_reason IS NULL))
);
-- One current boarder per bed, one current bed per student (the app maps a clash to bed_taken / already_boarder by
-- these names).
CREATE UNIQUE INDEX hostel_allotments_bed_current_idx ON hostel_allotments (school_id, bed_id) WHERE to_date IS NULL;
CREATE UNIQUE INDEX hostel_allotments_student_current_idx ON hostel_allotments (school_id, student_id)
  WHERE to_date IS NULL;
-- A bed's and a student's history (and the foreign keys' lookups).
CREATE INDEX hostel_allotments_bed_idx ON hostel_allotments (school_id, bed_id, from_date);
CREATE INDEX hostel_allotments_student_idx ON hostel_allotments (school_id, student_id, from_date);
CREATE INDEX hostel_allotments_created_by_idx ON hostel_allotments (created_by) WHERE created_by IS NOT NULL;
SELECT enable_school_isolation('hostel_allotments');
GRANT SELECT, INSERT, UPDATE ON hostel_allotments TO app_user;
GRANT SELECT ON hostel_allotments TO platform_app;

-- History is not rewritten: a current row may be closed (to_date, end_reason, note) and its charge recorded; a closed
-- row stays as it is; what the row is about never changes.
CREATE FUNCTION hostel_allotments_update_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.school_id IS DISTINCT FROM OLD.school_id OR NEW.student_id IS DISTINCT FROM OLD.student_id
     OR NEW.bed_id IS DISTINCT FROM OLD.bed_id OR NEW.from_date IS DISTINCT FROM OLD.from_date
     OR NEW.source IS DISTINCT FROM OLD.source OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'hostel_allotments: an allotment''s student, bed, start and maker never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The pending hostel fee (§8) is history too once the stay has ended.
  IF OLD.to_date IS NOT NULL AND (NEW.to_date IS DISTINCT FROM OLD.to_date
     OR NEW.end_reason IS DISTINCT FROM OLD.end_reason OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.pending_charge_paise IS DISTINCT FROM OLD.pending_charge_paise
     OR NEW.pending_due_on IS DISTINCT FROM OLD.pending_due_on
     OR NEW.pending_reason IS DISTINCT FROM OLD.pending_reason) THEN
    RAISE EXCEPTION 'hostel_allotments: an allotment that ended is history and stays as it is'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

-- ── 2. Deleting allotments ──────────────────────────────────────────────────────────────────────────────────────────
-- The demo school's reset (src/db/seed/load.ts deleteSchoolRows, as app_user through RLS) empties them under 0033's
-- year purge, like 0051's layout. The privacy erasure of a student who has left deletes theirs: it names the student
-- in app.erase_student for its transaction, and only a student who is no longer active can be erased. Anything else
-- is refused: a stay in a bed is history.
CREATE FUNCTION hostel_allotments_delete_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF app_year_purge(OLD.school_id) THEN
    RETURN OLD;
  END IF;
  IF coalesce(current_setting('app.erase_student', true), '') = OLD.student_id::text
     AND EXISTS (SELECT 1 FROM students s
                  WHERE s.school_id = OLD.school_id AND s.id = OLD.student_id AND s.status <> 'active') THEN
    RETURN OLD;
  END IF;
  -- Task 8: the undo of a day-one boarders import names its batch; it may delete only the current, uncharged stays
  -- that batch's records name.
  IF coalesce(current_setting('app.undo_boarders_batch', true), '') <> '' AND OLD.source = 'upload'
     AND OLD.to_date IS NULL AND NOT OLD.charged
     AND EXISTS (SELECT 1 FROM import_records r
                  WHERE r.school_id = OLD.school_id AND r.batch_id::text = current_setting('app.undo_boarders_batch', true)
                    AND r.entity_table = 'hostel_allotments' AND r.entity_id = OLD.id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'hostel_allotments rows are history, deleted only by a reset of a demo, training or draft school, the erasure of a student who left, or the undo of a day-one boarders import'
    USING ERRCODE = 'insufficient_privilege';
END
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION hostel_allotments_update_guard() SET search_path = pg_catalog, %I, pg_temp',
                 current_schema());
  EXECUTE format('ALTER FUNCTION hostel_allotments_delete_guard() SET search_path = pg_catalog, %I, pg_temp',
                 current_schema());
END
$$;
REVOKE ALL ON FUNCTION hostel_allotments_update_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION hostel_allotments_delete_guard() FROM PUBLIC;

CREATE TRIGGER hostel_allotments_update_guard BEFORE UPDATE ON hostel_allotments
  FOR EACH ROW EXECUTE FUNCTION hostel_allotments_update_guard();
CREATE TRIGGER hostel_allotments_delete_guard BEFORE DELETE ON hostel_allotments
  FOR EACH ROW EXECUTE FUNCTION hostel_allotments_delete_guard();

GRANT DELETE ON hostel_allotments TO app_user;

-- ── 3. The training sandbox's reset deletes the allotments ──────────────────────────────────────────────────────────
-- 0051's function, word for word, plus the block marked 0052 (before the layout and the students it names). CREATE OR
-- REPLACE keeps the owner and the grants; the search_path setting is set again below (a replaced function loses its
-- SET clauses).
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

  -- 0033: a sandbox that was rolled over has an archived year, whose rows (and the lifecycle's permanent records) are
  -- deleted under their own documented bypass (this is a training sandbox, whose records are not real).
  PERFORM set_config('app.year_purge', p_school_id::text, true);

  -- 0014: the bell's items are about the people deleted below, and the devices subscribe again at the next sign-in.
  DELETE FROM notifications WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('notifications', n);
  DELETE FROM push_subscriptions WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('push_subscriptions', n);
  -- 0041: the app's devices go the same way (they would also fall with their sessions, but the reset says so).
  DELETE FROM push_devices WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('push_devices', n);
  -- 0043: admissions leads, their notes and visits (they name the staff and students deleted below); visits and notes
  -- first. Visit photos in the file store go with the school's files, like every other upload.
  DELETE FROM admission_visits WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('admission_visits', n);
  DELETE FROM admission_lead_notes WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('admission_lead_notes', n);
  DELETE FROM admission_leads WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('admission_leads', n);
  -- 0052: hostel allotments name the students and the beds deleted below, so they go first.
  DELETE FROM hostel_allotments WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_allotments', n);
  -- 0051: the hostel layout and the wardens listed against it (a warden is one of the staff deleted below); beds,
  -- rooms and floors before the buildings they are in.
  DELETE FROM hostel_wardens WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_wardens', n);
  DELETE FROM hostel_beds WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_beds', n);
  DELETE FROM hostel_rooms WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_rooms', n);
  -- 0052 (Task 7): the hostel fee categories the rooms named.
  DELETE FROM hostel_fee_categories WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_fee_categories', n);
  DELETE FROM hostel_floors WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_floors', n);
  DELETE FROM hostel_buildings WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('hostel_buildings', n);
  -- 0034: privacy requests, exports and consent answers name the students and guardians deleted below (a request
  -- names its export, so requests first). The retention job's run history goes with them. The school's privacy
  -- settings and retention periods stay, like its other settings.
  DELETE FROM data_requests WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('data_requests', n);
  DELETE FROM privacy_exports WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('privacy_exports', n);
  DELETE FROM consent_events WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('consent_events', n);
  DELETE FROM retention_runs WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('retention_runs', n);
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

  -- 0023, 0026: report cards, their notes and the moderation trail (they name the exams, papers and students), then
  -- the marks, papers and exams (the students, sections, subjects and staff deleted below), all under the exam
  -- records' documented bypass (0026: this is a training sandbox, whose results are not real). Last year's marks name
  -- the students and subjects.
  PERFORM set_config('app.exam_purge', p_school_id::text, true);
  DELETE FROM report_cards WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('report_cards', n);
  DELETE FROM report_card_notes WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('report_card_notes', n);
  DELETE FROM mark_moderations WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('mark_moderations', n);
  DELETE FROM marks WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('marks', n);
  DELETE FROM exam_papers WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('exam_papers', n);
  DELETE FROM exams WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('exams', n);
  PERFORM set_config('app.exam_purge', '', true);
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

  -- 0033: the balances a rollover carried forward name the ledger entries and accounts deleted next.
  DELETE FROM rollover_fee_carries WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('rollover_fee_carries', n);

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
  -- 0052 (Task 7): the office's notes on fee accounts, before the accounts.
  DELETE FROM fee_account_notes WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_account_notes', n);
  -- 0025: fee reminders and their runs name the accounts and instalments deleted next.
  DELETE FROM fee_reminders WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_reminders', n);
  DELETE FROM fee_reminder_runs WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('fee_reminder_runs', n);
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
  -- 0029: payroll names the claims and the staff deleted below: lines first (they name payslips, claims, adjustments
  -- and loans), then payslips, adjustments (they name the run that applied them), runs, loans, each person’s salary
  -- structure and bank account. Locked runs and their payslips are permanent records: deleted under their own
  -- documented bypass (this is a training sandbox, whose payroll is not real pay). Salary templates stay (structure).
  PERFORM set_config('app.payroll_purge', p_school_id::text, true);
  -- 0032: the statutory record of each payslip (it names the payslip and the person), before the payslips.
  DELETE FROM payslip_statutory WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('payslip_statutory', n);
  DELETE FROM payslip_lines WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('payslip_lines', n);
  DELETE FROM payslips WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('payslips', n);
  DELETE FROM payroll_adjustments WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('payroll_adjustments', n);
  DELETE FROM payroll_runs WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('payroll_runs', n);
  DELETE FROM staff_loans WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_loans', n);
  DELETE FROM staff_salary_structures WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_salary_structures', n);
  DELETE FROM staff_bank_accounts WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_bank_accounts', n);
  -- 0032: each person's TDS entries and statutory identifiers name the staff deleted below. The school's own
  -- statutory rules and registrations stay, like its salary templates (structure).
  DELETE FROM staff_tds_entries WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_tds_entries', n);
  DELETE FROM staff_statutory_ids WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_statutory_ids', n);
  PERFORM set_config('app.payroll_purge', '', true);
  -- 0027: staff leave and claims name the staff deleted below: the leave days and the balance ledger first (they
  -- name the requests), then the requests, then the claims. Outside the fee ledger's purge above: these tables have
  -- their own delete guard, which allows a training sandbox. leave_types stay, like holidays (structure).
  DELETE FROM staff_leave_days WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_leave_days', n);
  DELETE FROM leave_balance_entries WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('leave_balance_entries', n);
  DELETE FROM staff_leave_requests WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_leave_requests', n);
  DELETE FROM staff_claims WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('staff_claims', n);
  -- 0033: certificates, the lifecycle's history and a rollover's exceptions name the students and enrolments deleted
  -- below (a certificate names its event). The rollover's own row stays with the years it names (structure).
  DELETE FROM student_certificates WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('student_certificates', n);
  DELETE FROM student_lifecycle_events WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('student_lifecycle_events', n);
  DELETE FROM rollover_decisions WHERE school_id = p_school_id;
  GET DIAGNOSTICS n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('rollover_decisions', n);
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

  PERFORM set_config('app.year_purge', '', true);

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

-- ── 4. Extra charges on the ledger (Task 6) ─────────────────────────────────────────────────────────────────────────
-- New columns are NULL on every existing row, so each new CHECK holds already; every constraint goes in NOT VALID and
-- is validated after. That does not shorten the lock here: the migrator runs each file in one transaction
-- (src/db/migrator.ts), so the ACCESS EXCLUSIVE lock DROP CONSTRAINT takes on ledger_entries is held through the
-- VALIDATE scans and the index builds below, until the file commits. Acceptable at today's volume (a few schools, a
-- small ledger: seconds at most). A future change to the ledger should VALIDATE, and CREATE INDEX CONCURRENTLY, in a
-- later migration file of its own.
ALTER TABLE ledger_entries
  ADD COLUMN due_on date,
  ADD COLUMN charge_name text,
  ADD COLUMN hostel_allotment_id uuid;

ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_entry_type_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_entry_type_check
  CHECK (entry_type IN ('charge', 'concession', 'opening_balance', 'imported_payment', 'payment', 'late_fee', 'refund',
                        'extra_charge', 'reversal')) NOT VALID;
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_reversed_entry_type_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_reversed_entry_type_check
  CHECK (reversed_entry_type IN ('charge', 'concession', 'opening_balance', 'imported_payment', 'payment', 'late_fee',
                                 'refund', 'extra_charge')) NOT VALID;
ALTER TABLE ledger_entries
  -- An extra charge: positive, on no instalment, with its due date and its name.
  ADD CONSTRAINT ledger_entries_extra_charge_shape CHECK (
    entry_type <> 'extra_charge'
    OR (amount_paise > 0 AND instalment_id IS NULL AND due_on IS NOT NULL AND charge_name IS NOT NULL)
  ) NOT VALID,
  ADD CONSTRAINT ledger_entries_due_on_only CHECK (due_on IS NULL OR entry_type = 'extra_charge') NOT VALID,
  -- The name is the extra charge's, or a payment's that pays one (the receipt line's head in the reports).
  ADD CONSTRAINT ledger_entries_charge_name_only CHECK (
    charge_name IS NULL OR (entry_type IN ('extra_charge', 'payment') AND btrim(charge_name) <> ''
                            AND length(charge_name) <= 60)
  ) NOT VALID,
  ADD CONSTRAINT ledger_entries_allotment_only CHECK (hostel_allotment_id IS NULL OR entry_type = 'extra_charge')
    NOT VALID,
  -- Deferred to the end of the transaction: a reset of a demo, training or draft school deletes the allotments before
  -- it purges the ledger, in the same transaction.
  ADD CONSTRAINT ledger_entries_allotment_fk FOREIGN KEY (school_id, hostel_allotment_id)
    REFERENCES hostel_allotments (school_id, id) DEFERRABLE INITIALLY DEFERRED NOT VALID;
ALTER TABLE ledger_entries VALIDATE CONSTRAINT ledger_entries_entry_type_check;
ALTER TABLE ledger_entries VALIDATE CONSTRAINT ledger_entries_reversed_entry_type_check;
ALTER TABLE ledger_entries VALIDATE CONSTRAINT ledger_entries_extra_charge_shape;
ALTER TABLE ledger_entries VALIDATE CONSTRAINT ledger_entries_due_on_only;
ALTER TABLE ledger_entries VALIDATE CONSTRAINT ledger_entries_charge_name_only;
ALTER TABLE ledger_entries VALIDATE CONSTRAINT ledger_entries_allotment_only;
ALTER TABLE ledger_entries VALIDATE CONSTRAINT ledger_entries_allotment_fk;
-- One charge per allotment: the first allotment of a stay is charged the full amount; a move to a dearer room charges
-- only the difference, on the new allotment; a move to a cheaper room or an equal one charges nothing (a reduction is
-- the accountant's concession); a continuing boarder's stay is a new allotment each year (rollover), charged once when
-- the new year's accounts are generated. The app maps a clash to a conflict by this name.
CREATE UNIQUE INDEX ledger_entries_allotment_once ON ledger_entries (school_id, hostel_allotment_id)
  WHERE entry_type = 'extra_charge';
-- The foreign key's lookups (an allotment deleted by a reset or an erasure).
CREATE INDEX ledger_entries_allotment_idx ON ledger_entries (school_id, hostel_allotment_id)
  WHERE hostel_allotment_id IS NOT NULL;

-- ── 5. A reminder may be about an extra charge ──────────────────────────────────────────────────────────────────────
-- 0025: the instalment was named exactly when the due wasn't the balance brought forward or a refund. An extra charge's
-- key is its entry id, with no instalment; the brought-forward and refund keys still name none, and a named instalment
-- is still the key (fee_reminders_check1).
ALTER TABLE fee_reminders DROP CONSTRAINT fee_reminders_check;
ALTER TABLE fee_reminders ADD CONSTRAINT fee_reminders_named_due_check
  CHECK (instalment_id IS NULL OR due_key NOT IN ('brought_forward', 'refund')) NOT VALID;
ALTER TABLE fee_reminders VALIDATE CONSTRAINT fee_reminders_named_due_check;

-- ── 6. Hostel fee categories (Task 7) ───────────────────────────────────────────────────────────────────────────────
-- Per academic year, like route_fees: "Non-AC 4-bed: Rs 60,000". A change applies to charges made afterwards (charges
-- already on the ledger stay as they were). A room names one; a year's category is found from the room's by name.
CREATE TABLE hostel_fee_categories (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  academic_year_id uuid NOT NULL,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 80),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0 AND amount_paise <= 100000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- Leads with school_id; also the index for the year foreign key.
  CONSTRAINT hostel_fee_categories_name_key UNIQUE (school_id, academic_year_id, name),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id)
);
SELECT enable_school_isolation('hostel_fee_categories');
GRANT SELECT, INSERT ON hostel_fee_categories TO app_user;
GRANT UPDATE (name, amount_paise, updated_at) ON hostel_fee_categories TO app_user;
GRANT DELETE ON hostel_fee_categories TO app_user;
GRANT SELECT ON hostel_fee_categories TO platform_app;
-- An archived year's categories are read-only, like its route fees (0033).
CREATE TRIGGER hostel_fee_categories_year_archived BEFORE INSERT OR UPDATE OR DELETE ON hostel_fee_categories
  FOR EACH ROW EXECUTE FUNCTION year_guard_direct();
ALTER TABLE hostel_fee_categories ENABLE ALWAYS TRIGGER hostel_fee_categories_year_archived;

-- A room's category (0051 left the column without a key until the table existed; no room names one yet).
ALTER TABLE hostel_rooms ADD CONSTRAINT hostel_rooms_fee_category_fk FOREIGN KEY (school_id, fee_category_id)
  REFERENCES hostel_fee_categories (school_id, id);

-- ── 7. Notes on a fee account for the office (Task 7) ───────────────────────────────────────────────────────────────
CREATE TABLE fee_account_notes (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  account_id uuid NOT NULL,
  body text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 500),
  -- Who wrote it (NULL: the system), and their name as it was.
  created_by uuid,
  created_by_name text NOT NULL CHECK (btrim(created_by_name) <> ''),
  created_at timestamptz NOT NULL,
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, account_id) REFERENCES fee_accounts (school_id, id)
);
CREATE INDEX fee_account_notes_account_idx ON fee_account_notes (school_id, account_id, created_at);
SELECT enable_school_isolation('fee_account_notes');
GRANT SELECT, INSERT, DELETE ON fee_account_notes TO app_user;
GRANT SELECT ON fee_account_notes TO platform_app;

-- Neither table is changed or emptied by the app: a category is edited only through its granted columns, a note never
-- changes; rows go only with a reset of a demo, training or draft school (0033's year purge).
CREATE FUNCTION hostel_fees_delete_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF app_year_purge(OLD.school_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% rows are deleted only by a reset of a demo, training or draft school', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE FUNCTION fee_account_notes_update_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'fee_account_notes: a note never changes' USING ERRCODE = 'insufficient_privilege';
END
$$;
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION hostel_fees_delete_guard() SET search_path = pg_catalog, %I, pg_temp',
                 current_schema());
  EXECUTE format('ALTER FUNCTION fee_account_notes_update_guard() SET search_path = pg_catalog, %I, pg_temp',
                 current_schema());
END
$$;
REVOKE ALL ON FUNCTION hostel_fees_delete_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION fee_account_notes_update_guard() FROM PUBLIC;
CREATE TRIGGER hostel_fee_categories_delete_guard BEFORE DELETE ON hostel_fee_categories
  FOR EACH ROW EXECUTE FUNCTION hostel_fees_delete_guard();
CREATE TRIGGER fee_account_notes_delete_guard BEFORE DELETE ON fee_account_notes
  FOR EACH ROW EXECUTE FUNCTION hostel_fees_delete_guard();
CREATE TRIGGER fee_account_notes_update_guard BEFORE UPDATE ON fee_account_notes
  FOR EACH ROW EXECUTE FUNCTION fee_account_notes_update_guard();

-- ── 8. A hostel fee waiting for the student's fee account (Task 7, fix round 1) ────────────────────────────────────
-- Allotted before the student has a fee account for the year: the office's terms (the amount, 0 for none, the due date
-- and the reason) wait on the allotment, and generating the account charges them (or, with none stored, the room's
-- category). Set only while the stay is current; kept afterwards as what was asked.
ALTER TABLE hostel_allotments
  ADD COLUMN pending_charge_paise bigint CHECK (pending_charge_paise BETWEEN 0 AND 100000000),
  ADD COLUMN pending_due_on date,
  ADD COLUMN pending_reason text CHECK (length(btrim(pending_reason)) BETWEEN 1 AND 200),
  ADD CONSTRAINT hostel_allotments_pending_charge CHECK (
    (pending_charge_paise IS NULL) = (pending_due_on IS NULL) AND (pending_reason IS NULL OR pending_charge_paise IS NOT NULL)
  );

-- ── 9. The day-one boarders import (Task 8) ────────────────────────────────────────────────────────────────────────
ALTER TABLE import_batches DROP CONSTRAINT import_batches_kind_check;
ALTER TABLE import_batches ADD CONSTRAINT import_batches_kind_check
  CHECK (kind IN ('students', 'staff', 'opening_balances', 'marks', 'boarders')) NOT VALID;
ALTER TABLE import_batches VALIDATE CONSTRAINT import_batches_kind_check;
