-- Create exam takes max marks from 1 to 1000 (was 1 to 200; the school asked to type any max, e.g. a 250- or 500-mark
-- project). Expand only, compatible with the previous release (which never writes above 200):
-- 1. A paper's max (exam_papers, and last year's marks) may be up to 1000.
-- 2. Marks, and a moderation's old and new marks, hold up to 9999.5 instead of 999.5, so a paper out of 1000 can be
--    marked 1000. numeric(4, 1) → numeric(5, 1) only widens the precision at the same scale, so Postgres changes the
--    type without rewriting the tables; their checks (half marks, marks <= max) are kept as they are.

ALTER TABLE exam_papers DROP CONSTRAINT exam_papers_max_marks_check;
ALTER TABLE exam_papers ADD CONSTRAINT exam_papers_max_marks_check CHECK (max_marks BETWEEN 1 AND 1000);
ALTER TABLE past_marks DROP CONSTRAINT past_marks_max_marks_check;
ALTER TABLE past_marks ADD CONSTRAINT past_marks_max_marks_check CHECK (max_marks BETWEEN 1 AND 1000);

ALTER TABLE marks ALTER COLUMN marks TYPE numeric(5, 1);
ALTER TABLE past_marks ALTER COLUMN marks TYPE numeric(5, 1);
ALTER TABLE mark_moderations ALTER COLUMN old_marks TYPE numeric(5, 1), ALTER COLUMN new_marks TYPE numeric(5, 1);
