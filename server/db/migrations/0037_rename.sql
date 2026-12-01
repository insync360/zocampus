-- The product is Zocampus: the event the database writes when a student's status changes without one (0033) carries the
-- new name. The body is 0033's, otherwise unchanged. CREATE OR REPLACE keeps the owner and the grants; the search_path
-- setting is set again (a replace drops it) and EXECUTE is restated. Events already written keep the name they carry:
-- they are permanent records.

CREATE OR REPLACE FUNCTION students_status_needs_event() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM student_lifecycle_events e
     WHERE e.school_id = NEW.school_id AND e.student_id = NEW.id AND e.from_status = OLD.status
       AND e.to_status = NEW.status AND e.txid = txid_current()
  ) THEN
    INSERT INTO student_lifecycle_events (id, school_id, student_id, kind, effective_on, from_status, to_status,
                                          reason_code, note, txid, created_by_name)
    VALUES (gen_random_uuid(), NEW.school_id, NEW.id,
            CASE NEW.status WHEN 'withdrawn' THEN 'withdrawn' WHEN 'graduated' THEN 'graduated' ELSE 'reinstated' END,
            (now() AT TIME ZONE 'Asia/Kolkata')::date, OLD.status, NEW.status,
            CASE NEW.status WHEN 'withdrawn' THEN 'other' END,
            'Recorded by the database: the change came without its event', 0, 'Zocampus');
  END IF;
  RETURN NULL;
END
$$;

DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION students_status_needs_event() SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
END
$$;

REVOKE ALL ON FUNCTION students_status_needs_event() FROM PUBLIC;
