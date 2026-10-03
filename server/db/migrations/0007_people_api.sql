-- 0007: the student file behind the People API (Prompt 9; PRD CORE-2): office notes, the health record and documents.
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Conventions of 0002: owned by migrator, school_id first, composite foreign keys (a row can never point at another
-- school's student), an index for each foreign key, forced RLS through enable_school_isolation (the leak suite finds
-- the tables by their school_id column), explicit grants. No API route deletes these rows; app_user still gets DELETE,
-- like on 0002's tables, because the seed's --reset deletes a school's rows as app_user (through RLS).
SET LOCAL ROLE migrator;

-- ── 1. Office notes and incidents ───────────────────────────────────────────────────────────────────────────────────
-- The school file's notes (teachers' remarks are their own module). Append-only from the API: a note is added, never
-- edited.
CREATE TABLE student_notes (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  student_id uuid NOT NULL,
  note_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('remark', 'incident')),
  category text NOT NULL
    CHECK (category IN ('Academic', 'Behaviour', 'Sports', 'Health', 'Achievement', 'Discipline', 'Safety')),
  body text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 2000),
  -- The person who recorded it (users.id; no foreign key: users are platform-level and the note outlives an account),
  -- and their name as it was, for display. NULL for notes that came in with the seed or an import.
  created_by uuid,
  by_name text NOT NULL CHECK (btrim(by_name) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id)
);
-- A student's notes, newest first (the profile's Remarks tab).
CREATE INDEX student_notes_student_idx ON student_notes (school_id, student_id, note_date DESC);

-- ── 2. Health record ────────────────────────────────────────────────────────────────────────────────────────────────
-- One row per student, written the first time someone records it. Health notes are a field rule (health_notes): the
-- API strips them for roles without the flag.
CREATE TABLE student_health (
  school_id uuid NOT NULL REFERENCES schools (id),
  student_id uuid NOT NULL,
  blood_group text CHECK (length(blood_group) <= 20),
  allergies text CHECK (length(allergies) <= 500),
  -- [{ "term": "Term 1", "heightCm": 168.4, "weightKg": 57.6 }, ...]
  measurements jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(measurements) = 'array'),
  emergency_name text CHECK (length(emergency_name) <= 120),
  emergency_relation text CHECK (length(emergency_relation) <= 60),
  emergency_phone text CHECK (emergency_phone ~ '^\+[1-9][0-9]{7,14}$'), -- E.164
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, student_id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id)
);

-- ── 3. Documents ────────────────────────────────────────────────────────────────────────────────────────────────────
-- Metadata only, like staff_documents: the file is in private storage under file_key (signed links only). One row per
-- document type per student; a row exists before its file (a placeholder, or an upload in progress) and file_key is
-- set when an upload completes.
CREATE TABLE student_documents (
  id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools (id),
  student_id uuid NOT NULL,
  doc_type text NOT NULL CHECK (btrim(doc_type) <> '' AND length(doc_type) <= 80), -- "Birth certificate"
  file_name text NOT NULL CHECK (btrim(file_name) <> '' AND length(file_name) <= 200),
  file_key text CHECK (btrim(file_key) <> ''), -- NULL until uploaded
  content_type text,
  size_bytes bigint CHECK (size_bytes >= 0),
  masked_value text, -- numbers are only ever stored masked: "XXXX XXXX 1234"
  uploaded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  -- Leads with school_id: also the index for the student foreign key and the per-student list.
  UNIQUE (school_id, student_id, doc_type),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  CHECK ((file_key IS NULL) = (uploaded_at IS NULL))
);

-- ── 4. updated_at, isolation, grants ────────────────────────────────────────────────────────────────────────────────

CREATE TRIGGER student_notes_updated_at BEFORE UPDATE ON student_notes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER student_health_updated_at BEFORE UPDATE ON student_health
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER student_documents_updated_at BEFORE UPDATE ON student_documents
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

SELECT enable_school_isolation(t::regclass)
FROM unnest(ARRAY['student_notes', 'student_health', 'student_documents']) AS t;

GRANT SELECT, INSERT, UPDATE, DELETE ON student_notes, student_health, student_documents TO app_user;
GRANT SELECT ON student_notes, student_health, student_documents TO platform_app;
