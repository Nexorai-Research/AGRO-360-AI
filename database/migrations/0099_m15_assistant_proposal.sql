-- M15 WP-T3b: server-side proposal and approval of assistant-originated business writes (add customer, record payment).
-- Design: docs/assistant/WP-T3B_SERVER_SIDE_APPROVAL_DESIGN.md (sections 5, 6, 8). Decisions: docs/assistant/decisions/WP-T3B_OWNER_DECISIONS_2026-11-20.md
--   D-T3b-02 option A: new tables in schema `ai`, database state only (no signed token), an append-only transition log.
--   D-T3b-03 one lifetime of 10 minutes (enforced by the application; `expires_at` must be after `created_at`).
--   D-T3b-08 proposals hold personal data (name, mobile, amounts): a retention job strips them one year after the proposal. The trigger below allows that ONE change (payload and display on a
--   closed proposal, and only together with `redacted_at`); nothing else about a stored proposal can change.
-- Additive only: no existing table is altered. The existing `ai.approval` and `ai.recommendation` are not touched (they cannot hold chat writes: recommendation_id is NOT NULL).

CREATE TABLE ai.assistant_proposal (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id        uuid NOT NULL,                       -- the token subject; only this person may approve, cancel or execute
  origin          text NOT NULL CHECK (origin IN ('model','typed')),   -- for audit only; never used in a decision
  action          text NOT NULL CHECK (action IN ('receipt.create','customer.create')),
  target_ref      text,                                -- customer id for a receipt, none for a new customer
  branch_id       uuid,
  payload         jsonb NOT NULL,                      -- canonical arguments the owning function will receive
  payload_hash    text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  display         jsonb NOT NULL,                      -- the rows shown to the person, read from the system of record
  tier            text CHECK (tier IS NULL OR tier IN ('T0','T1','T2','T3')),
  tool_version    integer NOT NULL,
  policy_version  text NOT NULL,
  state           text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','APPROVED','EXECUTED','FAILED','REJECTED','SUPERSEDED','EXPIRED')),
  domain_ref      text,                                -- id of the customer or receipt that was created
  failure_code    text,
  superseded_by   uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  approved_at     timestamptz,
  executed_at     timestamptz,
  redacted_at     timestamptz,                         -- set once by the retention job (D-T3b-08)
  version         integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  CHECK (expires_at > created_at)
);
-- At most one open proposal per person, enforced by the database and not by the client (design 8; gate W2).
CREATE UNIQUE INDEX assistant_proposal_one_open ON ai.assistant_proposal (tenant_id, actor_id) WHERE state IN ('PENDING','APPROVED');
CREATE INDEX assistant_proposal_expiry_idx ON ai.assistant_proposal (tenant_id, expires_at) WHERE state IN ('PENDING','APPROVED');
CREATE INDEX assistant_proposal_retention_idx ON ai.assistant_proposal (tenant_id, created_at) WHERE redacted_at IS NULL;
SELECT shared.apply_tenant_rls('ai.assistant_proposal');
GRANT SELECT, INSERT, UPDATE ON ai.assistant_proposal TO agro_app;   -- no DELETE

-- The state machine is also held by the database (design 6): only state columns move, only forward, a closed proposal never reopens.
CREATE FUNCTION ai.assistant_proposal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  closed boolean := OLD.state IN ('EXECUTED','FAILED','REJECTED','SUPERSEDED','EXPIRED');
  redacting boolean := OLD.redacted_at IS NULL AND NEW.redacted_at IS NOT NULL;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id OR NEW.actor_id IS DISTINCT FROM OLD.actor_id OR NEW.origin IS DISTINCT FROM OLD.origin
     OR NEW.action IS DISTINCT FROM OLD.action OR NEW.target_ref IS DISTINCT FROM OLD.target_ref OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash OR NEW.tier IS DISTINCT FROM OLD.tier OR NEW.tool_version IS DISTINCT FROM OLD.tool_version
     OR NEW.policy_version IS DISTINCT FROM OLD.policy_version OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'assistant proposal: the stored proposal cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.payload IS DISTINCT FROM OLD.payload OR NEW.display IS DISTINCT FROM OLD.display THEN
    IF NOT (closed AND redacting) THEN
      RAISE EXCEPTION 'assistant proposal: payload and display can only be stripped on a closed proposal, with redacted_at' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF OLD.redacted_at IS NOT NULL AND NEW.redacted_at IS DISTINCT FROM OLD.redacted_at THEN
    RAISE EXCEPTION 'assistant proposal: already redacted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT (
         (OLD.state = 'PENDING'  AND NEW.state IN ('APPROVED','REJECTED','SUPERSEDED','EXPIRED'))
      OR (OLD.state = 'APPROVED' AND NEW.state IN ('EXECUTED','FAILED','REJECTED','SUPERSEDED','EXPIRED'))
    ) THEN
      RAISE EXCEPTION 'assistant proposal: % cannot become %', OLD.state, NEW.state USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF closed AND (NEW.domain_ref IS DISTINCT FROM OLD.domain_ref OR NEW.failure_code IS DISTINCT FROM OLD.failure_code OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by
                    OR NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.executed_at IS DISTINCT FROM OLD.executed_at) THEN
    RAISE EXCEPTION 'assistant proposal: a closed proposal does not change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assistant_proposal_guard BEFORE UPDATE ON ai.assistant_proposal FOR EACH ROW EXECUTE FUNCTION ai.assistant_proposal_guard();

-- Transition log: one row per state change. It holds ids and state names only, no personal data, so it needs no redaction and is append-only (INV-03).
CREATE TABLE ai.assistant_proposal_event (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  proposal_id     uuid NOT NULL,
  event           text NOT NULL,                       -- propose, approve, cancel, supersede, expire, execute_ok, execute_fail, approve_refused
  from_state      text,
  to_state        text,
  actor_id        uuid,
  failure_code    text,
  correlation_id  text,
  at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, proposal_id) REFERENCES ai.assistant_proposal (tenant_id, id)
);
CREATE INDEX assistant_proposal_event_idx ON ai.assistant_proposal_event (tenant_id, proposal_id, at);
SELECT shared.apply_tenant_rls('ai.assistant_proposal_event');
GRANT SELECT, INSERT ON ai.assistant_proposal_event TO agro_app;
CREATE TRIGGER assistant_proposal_event_immutable BEFORE UPDATE OR DELETE ON ai.assistant_proposal_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ROLLBACK (manual; touches only the objects above, no existing table):
--   DROP TABLE ai.assistant_proposal_event; DROP TABLE ai.assistant_proposal; DROP FUNCTION ai.assistant_proposal_guard();
