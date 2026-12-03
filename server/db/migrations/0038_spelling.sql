-- The product is written ZoCampus (the owner's choice, 3 Dec 2026, matching the logo).
-- 1. The platform's sign-in code and test-message templates (0016) carry the new spelling. Nothing has been registered
--    with an SMS provider yet, so the text can still change.
-- 2. The event the database writes for a status change that came without one (0033, 0037) carries it too. Events
--    already written keep their name: they are permanent records.

UPDATE platform_message_templates
   SET body = replace(body, 'Zocampus', 'ZoCampus')
 WHERE key IN ('otp', 'test_message') AND body LIKE '%Zocampus%';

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
            'Recorded by the database: the change came without its event', 0, 'ZoCampus');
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
