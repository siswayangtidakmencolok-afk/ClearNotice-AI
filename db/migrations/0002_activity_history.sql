-- P1 Activity History: analysis results, chat conversations, and activity log.
-- All tables are scoped to session_id (anonymous HMAC-signed cookie identity).

-- ── Analysis History ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS clearnotice_analysis_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '',
  provider text NOT NULL DEFAULT '',
  model_id text NOT NULL DEFAULT '',
  source_text text NOT NULL DEFAULT '',
  source_char_count integer NOT NULL DEFAULT 0,
  analysis_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  paragraph_pages jsonb NOT NULL DEFAULT '[]'::jsonb,
  quality_status text NOT NULL DEFAULT 'complete',
  coverage_parts integer NOT NULL DEFAULT 1,
  coverage_failed_parts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS clearnotice_analysis_history_session_created_idx
  ON clearnotice_analysis_history (session_id, created_at DESC);

-- ── Conversations ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS clearnotice_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  title text NOT NULL DEFAULT 'New conversation',
  message_count integer NOT NULL DEFAULT 0,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS clearnotice_conversations_session_updated_idx
  ON clearnotice_conversations (session_id, updated_at DESC);

-- ── Messages ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS clearnotice_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES clearnotice_conversations(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  sequence integer NOT NULL,
  provider text NOT NULL DEFAULT '',
  model_id text NOT NULL DEFAULT '',
  mode text NOT NULL DEFAULT '',
  basis jsonb NOT NULL DEFAULT '[]'::jsonb,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS clearnotice_messages_conversation_seq_idx
  ON clearnotice_messages (conversation_id, sequence);
CREATE INDEX IF NOT EXISTS clearnotice_messages_session_idx
  ON clearnotice_messages (session_id, conversation_id);

-- ── Activity Log ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS clearnotice_activity_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  activity_type text NOT NULL,
  title text NOT NULL DEFAULT '',
  detail text NOT NULL DEFAULT '',
  reference_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS clearnotice_activity_log_session_created_idx
  ON clearnotice_activity_log (session_id, created_at DESC);
