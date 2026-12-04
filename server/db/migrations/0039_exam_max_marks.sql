-- Create exam takes max marks from 1 to 1000 (was 1 to 200; the school asked to type any max, e.g. a 250- or 500-mark
-- project). Expand only, compatible with the previous release (which never writes above 200, so every row it writes
-- passes the wider checks, and the constraint names stay the same):
-- 1. A paper's max (exam_papers, and last year's marks) may be up to 1000.
-- 2. Marks, and a moderation's old and new marks, hold up to 9999.5 instead of 999.5, so a paper out of 1000 can be
--    marked 1000. numeric(4, 1) → numeric(5, 1) only widens the precision at the same scale, so Postgres changes the
--    type without rewriting the tables.
--
-- Locks: a lock wait gives up after 5 s (the deploy retries) rather than queueing the school's reads behind it.
-- ALTER COLUMN TYPE re-checks every CHECK that reads the column, row by row, while it holds ACCESS EXCLUSIVE. So each
-- such check is dropped first, the type changed (no rewrite, no scan), and the check re-added NOT VALID, then
-- VALIDATEd, with the same name and the same rule (half marks, marks <= max, marks or absent). The migrator runs this
-- file in one transaction, so a failed VALIDATE rolls the whole file back: never a table left without its checks.
-- (In that transaction the ACCESS EXCLUSIVE lock is still held through VALIDATE's scan; these tables are a few
-- thousand rows per school, so that is brief. A large table would validate in a later migration.)

SET lock_timeout = '5s';

-- ── 1. A paper's max up to 1000 ─────────────────────────────────────────────────────────────────────────────────────

ALTER TABLE exam_papers DROP CONSTRAINT exam_papers_max_marks_check;
ALTER TABLE exam_papers ADD CONSTRAINT exam_papers_max_marks_check CHECK (max_marks BETWEEN 1 AND 1000) NOT VALID;
ALTER TABLE exam_papers VALIDATE CONSTRAINT exam_papers_max_marks_check;

-- ── 2. marks.marks ──────────────────────────────────────────────────────────────────────────────────────────────────

ALTER TABLE marks DROP CONSTRAINT marks_marks_check, DROP CONSTRAINT marks_check;
ALTER TABLE marks ALTER COLUMN marks TYPE numeric(5, 1);
ALTER TABLE marks
  ADD CONSTRAINT marks_marks_check CHECK (marks >= 0 AND marks * 2 = trunc(marks * 2)) NOT VALID,
  ADD CONSTRAINT marks_check CHECK (absent = (marks IS NULL)) NOT VALID;
ALTER TABLE marks VALIDATE CONSTRAINT marks_marks_check;
ALTER TABLE marks VALIDATE CONSTRAINT marks_check;

-- ── 3. Last year's marks: the max and the marks ─────────────────────────────────────────────────────────────────────

ALTER TABLE past_marks
  DROP CONSTRAINT past_marks_max_marks_check,
  DROP CONSTRAINT past_marks_marks_check,
  DROP CONSTRAINT past_marks_check,
  DROP CONSTRAINT past_marks_check1;
ALTER TABLE past_marks ALTER COLUMN marks TYPE numeric(5, 1);
ALTER TABLE past_marks
  ADD CONSTRAINT past_marks_max_marks_check CHECK (max_marks BETWEEN 1 AND 1000) NOT VALID,
  ADD CONSTRAINT past_marks_marks_check CHECK (marks >= 0 AND marks * 2 = trunc(marks * 2)) NOT VALID,
  ADD CONSTRAINT past_marks_check CHECK (absent = (marks IS NULL)) NOT VALID,
  ADD CONSTRAINT past_marks_check1 CHECK (marks <= max_marks) NOT VALID;
ALTER TABLE past_marks VALIDATE CONSTRAINT past_marks_max_marks_check;
ALTER TABLE past_marks VALIDATE CONSTRAINT past_marks_marks_check;
ALTER TABLE past_marks VALIDATE CONSTRAINT past_marks_check;
ALTER TABLE past_marks VALIDATE CONSTRAINT past_marks_check1;

-- ── 4. A moderation's old and new marks ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE mark_moderations
  DROP CONSTRAINT mark_moderations_check,
  DROP CONSTRAINT mark_moderations_check2,
  DROP CONSTRAINT mark_moderations_check3;
ALTER TABLE mark_moderations ALTER COLUMN old_marks TYPE numeric(5, 1), ALTER COLUMN new_marks TYPE numeric(5, 1);
ALTER TABLE mark_moderations
  ADD CONSTRAINT mark_moderations_check CHECK (new_absent = (new_marks IS NULL)) NOT VALID,
  ADD CONSTRAINT mark_moderations_check2 CHECK (NOT had_mark OR old_absent = (old_marks IS NULL)) NOT VALID,
  ADD CONSTRAINT mark_moderations_check3 CHECK (had_mark OR old_marks IS NULL) NOT VALID;
ALTER TABLE mark_moderations VALIDATE CONSTRAINT mark_moderations_check;
ALTER TABLE mark_moderations VALIDATE CONSTRAINT mark_moderations_check2;
ALTER TABLE mark_moderations VALIDATE CONSTRAINT mark_moderations_check3;
