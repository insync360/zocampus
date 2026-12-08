-- 0046: the demo school's reset empties the admissions tables (native app Phase 5a, lane R).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Expand only. 0043 gave app_user no DELETE on admission_leads and admission_visits (the app never deletes a family or
-- a visit: anonymising clears them in place), so the demo reset (src/db/seed/load.ts deleteSchoolRows, which runs as
-- app_user through RLS) could not empty them. The training sandbox's reset (reset_training_sandbox, 0043) already
-- deletes them as the function's owner and needs nothing here.
--
-- DELETE is granted, and a guard lets a delete through only under 0033's one bypass: the transaction set
-- app.year_purge to the row's school AND that school is the demo school, a training sandbox or a draft school
-- (app_year_purge). The demo reset sets it for its whole transaction, reset_training_sandbox sets it too, and nothing
-- else in the app does (a source scan keeps it there). So a delete from anywhere else, at any school, still fails.
-- The release before this one never deletes these rows, so it is unaffected. Visit photos in the file store stay
-- where they are, like every other upload a reset leaves behind (student and staff documents, attachments): they are
-- under the school's own prefix, and the admissions retention job's orphan sweep removes photos no visit names.
SET LOCAL ROLE migrator;
SET lock_timeout = '5s';

CREATE FUNCTION admissions_delete_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT app_year_purge(OLD.school_id) THEN
    RAISE EXCEPTION '% rows are deleted only by a reset of a demo, training or draft school', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END
$$;

DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION admissions_delete_guard() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END
$$;
REVOKE ALL ON FUNCTION admissions_delete_guard() FROM PUBLIC;

CREATE TRIGGER admission_leads_delete_guard BEFORE DELETE ON admission_leads
  FOR EACH ROW EXECUTE FUNCTION admissions_delete_guard();
CREATE TRIGGER admission_visits_delete_guard BEFORE DELETE ON admission_visits
  FOR EACH ROW EXECUTE FUNCTION admissions_delete_guard();

GRANT DELETE ON admission_leads, admission_visits TO app_user;
