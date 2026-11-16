-- 0078 M15 unified assistant (Prompt 13): server-side conversations, their messages and per-turn usage. Additive only; no existing table is touched.
-- A conversation belongs to one person in one franchise (RLS = the franchise; the owner check is in every query as well). Only the plain text of a turn is kept: never a tool result,
-- never an approval token, never a secret (the service redacts before it stores). Deleting a conversation removes its messages and its usage rows; the audit trail of what the assistant
-- did stays in ai.tool_invocation (hashes and counts only), which is immutable.
--   last_seq       the number of the newest message; an append bumps it under the row lock, so two concurrent submissions get two different numbers
--   client_msg_id  the caller's id for a user message: submitting the same id again returns the stored message instead of storing a second one
CREATE TABLE ai.conversation (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  owner_id     uuid NOT NULL,
  title        text NOT NULL DEFAULT 'New conversation' CHECK (length(title) BETWEEN 1 AND 120),
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  language     text CHECK (language IS NULL OR language IN ('en','hi','mr','ja')),
  last_seq     integer NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  summary      text CHECK (summary IS NULL OR length(summary) <= 2000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX conversation_owner_idx ON ai.conversation (tenant_id, owner_id, status, updated_at DESC);
SELECT shared.apply_tenant_rls('ai.conversation');
GRANT SELECT, INSERT, UPDATE, DELETE ON ai.conversation TO agro_app;

CREATE TABLE ai.conversation_message (
  tenant_id       uuid NOT NULL,
  conversation_id uuid NOT NULL,
  seq             integer NOT NULL CHECK (seq >= 1),
  role            text NOT NULL CHECK (role IN ('user','assistant')),
  content         text NOT NULL CHECK (length(content) BETWEEN 1 AND 8000),
  client_msg_id   text CHECK (client_msg_id IS NULL OR length(client_msg_id) BETWEEN 8 AND 80),
  kind            text NOT NULL DEFAULT 'TEXT' CHECK (kind IN ('TEXT','CLARIFICATION','REFUSAL','PROPOSAL')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, conversation_id, seq),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES ai.conversation (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX conversation_message_client_idx ON ai.conversation_message (tenant_id, conversation_id, client_msg_id) WHERE client_msg_id IS NOT NULL;
SELECT shared.apply_tenant_rls('ai.conversation_message');
GRANT SELECT, INSERT, DELETE ON ai.conversation_message TO agro_app;

-- One row per model turn: tokens, latency and the outcome class, for per-franchise accounting and abuse review. Never the text. A cost is stored only when a price was configured.
CREATE TABLE ai.assistant_usage (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  conversation_id uuid,
  actor_id        uuid NOT NULL,
  model           text NOT NULL,
  input_tokens    integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens   integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  latency_ms      integer NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  cost_micros     bigint CHECK (cost_micros IS NULL OR cost_micros >= 0),
  outcome         text NOT NULL CHECK (outcome IN ('OK','ERROR','REFUSED','BLOCKED')),
  error_category  text CHECK (error_category IS NULL OR length(error_category) <= 40),
  intent          text CHECK (intent IS NULL OR length(intent) <= 40),
  security_flags  text[] NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX assistant_usage_time_idx ON ai.assistant_usage (tenant_id, created_at);
SELECT shared.apply_tenant_rls('ai.assistant_usage');
GRANT SELECT, INSERT, DELETE ON ai.assistant_usage TO agro_app;
