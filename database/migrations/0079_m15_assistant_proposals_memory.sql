-- 0079 M15 unified assistant (Prompt 13): the server-side record of an assistant command card (proposal) and the person's assistant preferences (memory). Additive only.
-- A proposal RECORDS and BINDS an approval: the tools run in the browser with the person's own token, so this never replaces the API permissions of the command itself.
-- It stores NEVER the arguments: only the tool, its version and tier, the hash of the canonical arguments and the sorted argument NAMES. A later decision must present arguments with
-- the same hash, otherwise the proposal is INVALIDATED (a change after the card was shown voids the approval).
CREATE TABLE ai.assistant_proposal (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  owner_id        uuid NOT NULL,
  conversation_id uuid,
  tool            text NOT NULL CHECK (length(tool) BETWEEN 1 AND 60),
  tool_version    integer NOT NULL DEFAULT 1 CHECK (tool_version >= 1),
  tier            text NOT NULL CHECK (tier IN ('T1','T2','T3')),
  params_hash     text NOT NULL CHECK (params_hash ~ '^[0-9a-f]{64}$'),
  arg_names       text[] NOT NULL DEFAULT '{}',
  status          text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED','EXPIRED','INVALIDATED','EXECUTED','FAILED')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  decided_at      timestamptz,
  approver_id     uuid,
  approved_at     timestamptz,
  outcome         text CHECK (outcome IS NULL OR outcome IN ('EXECUTED','FAILED')),
  result_ref      text CHECK (result_ref IS NULL OR length(result_ref) <= 80),
  late            boolean NOT NULL DEFAULT false,
  resulted_at     timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX assistant_proposal_owner_idx ON ai.assistant_proposal (tenant_id, owner_id, created_at DESC);
SELECT shared.apply_tenant_rls('ai.assistant_proposal');
GRANT SELECT, INSERT, UPDATE ON ai.assistant_proposal TO agro_app;

-- Preferences only (never a permission, never business data). One value per person and key; the person can change or forget any of it.
CREATE TABLE ai.assistant_memory (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  owner_id    uuid NOT NULL,
  key         text NOT NULL CHECK (key IN ('language','currency_format','verbosity')),
  value       text NOT NULL CHECK (length(value) BETWEEN 1 AND 40),
  source      text NOT NULL DEFAULT 'USER' CHECK (source = 'USER'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, owner_id, key)
);
SELECT shared.apply_tenant_rls('ai.assistant_memory');
GRANT SELECT, INSERT, UPDATE, DELETE ON ai.assistant_memory TO agro_app;
