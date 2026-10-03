-- 0009: data imports (Prompt 10; PRD CORE-4): import batches, their checked rows, and what each commit created.
-- Forward-only: never edit this file once merged; add a new numbered migration instead. (0008 is the parallel Prompt 8
-- branch's; the main session renumbers at merge if needed. Nothing here depends on 0008.)
--
-- Conventions of 0002 and 0007: owned by migrator, school_id first, composite foreign keys, forced RLS through
-- enable_school_isolation (which also adds the read-only-school write policy of 0006; the leak suite finds the tables
-- by their school_id column), explicit grants.
--
-- Designed for the kinds that come later without a schema change: opening fee balances (Prompt 16) and last year's
-- marks (Prompt 25) are already allowed kinds; a kind's own options (the academic year of the balances, the exam of
-- the marks) go in `params`; a row's checked values are jsonb; and import_records names the table of each record a
-- commit created, so an undo (and its "does anything depend on this?" check) works for any table.
SET LOCAL ROLE migrator;

-- ── 1. Batches ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- One row per uploaded file, from upload to commit (and undo). The file itself is in private storage under file_key.
CREATE TABLE import_batches (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  kind text NOT NULL CHECK (kind IN ('students', 'staff', 'opening_balances', 'marks')),
  status text NOT NULL CHECK (status IN (
    'uploading', 'inspecting', 'mapped', 'validating', 'validated', 'committing', 'committed', 'undone', 'failed'
  )),
  params jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object'),
  file_name text NOT NULL CHECK (btrim(file_name) <> '' AND length(file_name) <= 200),
  file_key text NOT NULL CHECK (btrim(file_key) <> ''),
  content_type text NOT NULL CHECK (content_type IN (
    'text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  )),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  -- After inspecting: [{ "index": 0, "header": "Adm No", "sample": "APS-2019-1004" }, ...]
  columns jsonb CHECK (jsonb_typeof(columns) = 'array'),
  -- Field → column index (or null): proposed after inspecting, then the one the last dry run used.
  mapping jsonb CHECK (jsonb_typeof(mapping) = 'object'),
  date1904 boolean NOT NULL DEFAULT false,
  total_rows integer CHECK (total_rows >= 0),
  new_rows integer CHECK (new_rows >= 0),
  existing_rows integer CHECK (existing_rows >= 0),
  error_rows integer CHECK (error_rows >= 0),
  -- Progress of the step running in the background (the dialog polls it).
  progress_phase text CHECK (progress_phase IN ('inspect', 'validate', 'commit')),
  progress_done integer CHECK (progress_done >= 0),
  progress_total integer CHECK (progress_total >= 0),
  -- Why the file couldn't be read, or why the last step failed (worded for the person importing).
  problem text CHECK (length(problem) <= 2000),
  -- What the last commit created, per table: { "students": 1200, "guardians": 2310, ... }
  created jsonb CHECK (jsonb_typeof(created) = 'object'),
  -- users.id of who did each step (no foreign key: users are platform-level, and the batch outlives an account).
  created_by uuid NOT NULL,
  validated_at timestamptz,
  committed_by uuid,
  committed_at timestamptz,
  undone_by uuid,
  undone_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CHECK (status NOT IN ('committing', 'committed') OR committed_by IS NOT NULL),
  CHECK (status <> 'committed' OR committed_at IS NOT NULL),
  CHECK (status <> 'undone' OR undone_at IS NOT NULL)
);
-- A kind's recent batches (the dialog's "last import"), newest first.
CREATE INDEX import_batches_kind_idx ON import_batches (school_id, kind, created_at DESC);

-- ── 2. Checked rows ──────────────────────────────────────────────────────────────────────────────────────────────────
-- The dry run's verdict on every data row, replaced each time the dry run runs. `cells` is what the file said (by
-- field), `record` the normalised values the commit will write; the commit checks them again in its own transaction.
CREATE TABLE import_rows (
  school_id uuid NOT NULL REFERENCES schools (id),
  batch_id uuid NOT NULL,
  row_no integer NOT NULL CHECK (row_no > 0),
  status text NOT NULL CHECK (status IN ('new', 'existing', 'error')),
  cells jsonb NOT NULL CHECK (jsonb_typeof(cells) = 'object'),
  record jsonb CHECK (jsonb_typeof(record) = 'object'),
  errors jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(errors) = 'array'),
  notes jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(notes) = 'array'),
  -- The record already on file this row is (status existing).
  match_id uuid,
  PRIMARY KEY (school_id, batch_id, row_no),
  FOREIGN KEY (school_id, batch_id) REFERENCES import_batches (school_id, id),
  CHECK ((status = 'error') = (jsonb_array_length(errors) > 0))
);

-- ── 3. What a commit created ─────────────────────────────────────────────────────────────────────────────────────────
-- One row per record a commit inserted, by table: what an undo deletes, and what it checks nothing else refers to.
-- A link without an id of its own (student_guardians) is entity_id = the student, related_id = the guardian.
CREATE TABLE import_records (
  school_id uuid NOT NULL REFERENCES schools (id),
  batch_id uuid NOT NULL,
  row_no integer NOT NULL CHECK (row_no > 0),
  entity_table text NOT NULL CHECK (entity_table ~ '^[a-z][a-z0-9_]{0,62}$'),
  entity_id uuid NOT NULL,
  related_id uuid,
  FOREIGN KEY (school_id, batch_id) REFERENCES import_batches (school_id, id),
  -- Leads with school_id; also the index for the batch foreign key.
  UNIQUE NULLS NOT DISTINCT (school_id, batch_id, entity_table, entity_id, related_id)
);
-- Which import created a record (a later profile badge, and support).
CREATE INDEX import_records_entity_idx ON import_records (school_id, entity_table, entity_id);

-- ── 4. Links between students and guardians get an updated_at ───────────────────────────────────────────────────
-- An undo must not throw away an edit made after the import, and a link's relation or primary flag can be edited
-- (PATCH /guardians/:id). Expand-only: existing rows take the time of this migration.
ALTER TABLE student_guardians ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
CREATE TRIGGER student_guardians_updated_at BEFORE UPDATE ON student_guardians
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ── 5. updated_at, isolation, grants ─────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER import_batches_updated_at BEFORE UPDATE ON import_batches
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation(t::regclass)
FROM unnest(ARRAY['import_batches', 'import_rows', 'import_records']) AS t;

-- DELETE: import_rows are replaced by each dry run and import_records cleared by an undo; on import_batches only for
-- the seed's --reset, which deletes a school's rows as app_user (through RLS). No route deletes a batch.
GRANT SELECT, INSERT, UPDATE, DELETE ON import_batches, import_rows, import_records TO app_user;
GRANT SELECT ON import_batches, import_rows, import_records TO platform_app;
