-- Original files of Document Library uploads, with the profile shown in Saved Documents and Compare.
-- Additive only: no existing table, column or row is changed. A file row is removed with its document
-- (ON DELETE CASCADE). Apply once on Neon (psql or the SQL editor); the statements are idempotent.

CREATE TABLE IF NOT EXISTS clearnotice_document_files (
  document_id uuid PRIMARY KEY REFERENCES clearnotice_documents(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL DEFAULT 'application/octet-stream',
  size_bytes integer NOT NULL CHECK (size_bytes >= 0),
  page_count integer,
  word_count integer NOT NULL DEFAULT 0,
  char_count integer NOT NULL DEFAULT 0,
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS clearnotice_document_files_session_idx
  ON clearnotice_document_files (session_id);
