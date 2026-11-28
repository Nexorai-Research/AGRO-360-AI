-- M15 WP-T3b: lifecycle hardening of the assistant write-proposal tables (forward migration after 0100; 0100 is NOT edited).
-- Findings of the Prompt 03J re-audit and the R1 decisions of 2026-11-27 that the database can enforce:
--   M2   a legacy forged or lookalike log row cannot be repaired (the log is immutable): this migration REFUSES TO RUN if one exists, so the owner decides before anything is released.
--   M3   every event kind a person writes is validated like the expiry event (kind list, previous and new state, failure code, actor, database time), and each proposal has at most one
--        `propose`, one `approve` and one closing event.
--   L1   the approval window is judged by the real clock (`clock_timestamp()`), not the transaction start: a long transaction cannot approve after the wall-clock expiry.
--   L2   an expired proposal cannot be moved to EXECUTED (the whole transaction, including the business write that precedes it, is then refused and rolled back).
--   L3   a closed proposal accepts no update at all except the one redaction (no version-only updates).
--   R1 condition 4   an EXECUTED proposal must have its `execute_ok` event at COMMIT (deferred constraint trigger), and a view lists any that do not, for alerting.
-- Same rules as 0100: every function pins `search_path`, names objects with their schema, is not SECURITY DEFINER. No table or column is changed; no data is changed.

-- ---- M2: refuse to run over a log that already holds a forged or unknown row ---------------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_bad bigint;
BEGIN
  -- with row security off a role that cannot bypass it gets an ERROR instead of a silently filtered (false "clean") answer
  SET LOCAL row_security = off;
  SELECT count(*) INTO v_bad
    FROM ai.assistant_write_proposal_event e
    LEFT JOIN ai.assistant_write_proposal p ON p.tenant_id = e.tenant_id AND p.id = e.proposal_id
   WHERE e.event IS NULL
      OR e.event NOT IN ('propose','approve','cancel','supersede','expire','execute_ok','execute_fail','approve_refused')
      OR (e.event = 'expire' AND (p.state IS DISTINCT FROM 'EXPIRED' OR e.to_state IS DISTINCT FROM 'EXPIRED' OR e.failure_code IS NOT NULL
                                  OR e.from_state IS DISTINCT FROM (CASE WHEN p.approved_at IS NULL THEN 'PENDING' ELSE 'APPROVED' END)));
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'migration 0101 refused: % assistant_write_proposal_event row(s) are forged, unknown or inconsistent with their proposal; the log is immutable, the owner must decide before this migration runs', v_bad
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT count(*) INTO v_bad FROM (
    SELECT 1 FROM ai.assistant_write_proposal_event
     WHERE event IN ('propose','approve') GROUP BY tenant_id, proposal_id, event HAVING count(*) > 1
    UNION ALL
    SELECT 1 FROM ai.assistant_write_proposal_event
     WHERE event IN ('execute_ok','execute_fail','cancel','supersede','expire') GROUP BY tenant_id, proposal_id HAVING count(*) > 1
  ) d;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'migration 0101 refused: % proposal(s) already have duplicate lifecycle events; the owner must decide before this migration runs', v_bad
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END $$;

-- ---- M3: one propose, one approve, one closing event per proposal -------------------------------------------------------------------------------------------------------------
CREATE UNIQUE INDEX assistant_write_proposal_event_one_propose ON ai.assistant_write_proposal_event (tenant_id, proposal_id) WHERE event = 'propose';
CREATE UNIQUE INDEX assistant_write_proposal_event_one_approve ON ai.assistant_write_proposal_event (tenant_id, proposal_id) WHERE event = 'approve';
CREATE UNIQUE INDEX assistant_write_proposal_event_one_closing ON ai.assistant_write_proposal_event (tenant_id, proposal_id)
  WHERE event IN ('execute_ok','execute_fail','cancel','supersede','expire');

-- ---- L1, L2, L3: the update guard (0100 text with three changes, marked) -----------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ai.assistant_write_proposal_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  closed boolean := OLD.state IN ('EXECUTED','FAILED','REJECTED','SUPERSEDED','EXPIRED');
  redacting boolean := OLD.redacted_at IS NULL AND NEW.redacted_at IS NOT NULL;
BEGIN
  IF ai.assistant_write_proposal_service() IS NOT NULL AND OLD.actor_id IS DISTINCT FROM ai.assistant_write_proposal_actor() THEN
    IF OLD.state IN ('PENDING','APPROVED') AND NEW.state = 'EXPIRED' THEN
      IF OLD.expires_at > pg_catalog.now() THEN
        RAISE EXCEPTION 'assistant proposal: a service may only expire a proposal whose time has passed' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF NEW.version IS DISTINCT FROM OLD.version + 1 OR NEW.domain_ref IS DISTINCT FROM OLD.domain_ref OR NEW.failure_code IS DISTINCT FROM OLD.failure_code
         OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.executed_at IS DISTINCT FROM OLD.executed_at
         OR NEW.redacted_at IS DISTINCT FROM OLD.redacted_at OR NEW.payload IS DISTINCT FROM OLD.payload OR NEW.display IS DISTINCT FROM OLD.display THEN
        RAISE EXCEPTION 'assistant proposal: an expiry by a service changes the state and the version, nothing else' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF closed AND redacting AND NEW.state = OLD.state THEN
      IF NEW.version IS DISTINCT FROM OLD.version + 1 OR NEW.domain_ref IS DISTINCT FROM OLD.domain_ref OR NEW.failure_code IS DISTINCT FROM OLD.failure_code
         OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.executed_at IS DISTINCT FROM OLD.executed_at THEN
        RAISE EXCEPTION 'assistant proposal: a redaction by a service changes the payload, the display, redacted_at and the version, nothing else' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSE
      RAISE EXCEPTION 'assistant proposal: a service may only expire an open proposal or redact a closed one' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id OR NEW.actor_id IS DISTINCT FROM OLD.actor_id OR NEW.origin IS DISTINCT FROM OLD.origin
     OR NEW.action IS DISTINCT FROM OLD.action OR NEW.target_ref IS DISTINCT FROM OLD.target_ref OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash OR NEW.tier IS DISTINCT FROM OLD.tier OR NEW.tool_version IS DISTINCT FROM OLD.tool_version
     OR NEW.policy_version IS DISTINCT FROM OLD.policy_version OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'assistant proposal: the stored proposal cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
    IF NOT (OLD.state = 'PENDING' AND NEW.state = 'APPROVED' AND OLD.approved_at IS NULL AND NEW.approved_at IS NOT NULL) THEN
      RAISE EXCEPTION 'assistant proposal: approved_at is set once, by the approval' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF NEW.state = 'APPROVED' AND NEW.approved_at IS NULL THEN
    RAISE EXCEPTION 'assistant proposal: an approved proposal has its approval time' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- L1: judged by the real clock. `now()` is the start of the transaction, so a long transaction could otherwise approve after the wall-clock expiry.
  IF NEW.state = 'APPROVED' AND OLD.state = 'PENDING' AND OLD.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'assistant proposal: an expired proposal cannot be approved' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- L2: an expired proposal is never executed. The business write runs in the same transaction before this update, so refusing here rolls the whole execution back (the proposal stays APPROVED).
  IF NEW.state = 'EXECUTED' AND OLD.state = 'APPROVED' AND OLD.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'assistant proposal: an expired proposal cannot be executed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.redacted_at IS NOT NULL AND NEW.redacted_at IS DISTINCT FROM OLD.redacted_at THEN
    RAISE EXCEPTION 'assistant proposal: already redacted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.payload IS DISTINCT FROM OLD.payload OR NEW.display IS DISTINCT FROM OLD.display OR NEW.redacted_at IS DISTINCT FROM OLD.redacted_at THEN
    IF NOT (closed AND redacting AND NEW.state = OLD.state
            AND NEW.payload = ai.assistant_write_proposal_redacted_payload(OLD.payload)
            AND NEW.display = '{}'::jsonb
            AND NEW.redacted_at = pg_catalog.now()) THEN
      RAISE EXCEPTION 'assistant proposal: a redaction removes the personal fields of the payload, empties the display and stamps the database time, nothing else' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT (
         (OLD.state = 'PENDING'  AND NEW.state IN ('APPROVED','REJECTED','SUPERSEDED','EXPIRED'))
      OR (OLD.state = 'APPROVED' AND NEW.state IN ('EXECUTED','FAILED','REJECTED','SUPERSEDED','EXPIRED'))
    ) THEN
      RAISE EXCEPTION 'assistant proposal: % cannot become %', OLD.state, NEW.state USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  -- L3: a closed proposal changes only through the one redaction (which also moves the version); a version-only update is refused too.
  ELSIF closed AND (NEW.domain_ref IS DISTINCT FROM OLD.domain_ref OR NEW.failure_code IS DISTINCT FROM OLD.failure_code OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by
                    OR NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.executed_at IS DISTINCT FROM OLD.executed_at
                    OR (NOT redacting AND NEW.version IS DISTINCT FROM OLD.version)) THEN
    RAISE EXCEPTION 'assistant proposal: a closed proposal does not change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

-- ---- M3: the event guard: every kind is validated ----------------------------------------------------------------------------------------------------------------------------
-- Kinds are exactly the eight the application writes. A row is a record of a transition that has ALREADY happened (the proposal is in the new state), written by the person who owns the proposal
-- with the database time, except the expiry by the sweep (unchanged from 0100: actor NULL, job correlation id, proposal past its time). `Expire`, `expire ` and the like are refused (exact match).
CREATE OR REPLACE FUNCTION ai.assistant_write_proposal_event_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_owner uuid;
  v_state text;
  v_approved timestamptz;
  v_expires timestamptz;
  v_foreign boolean;
  v_fits boolean;
BEGIN
  SELECT p.actor_id, p.state, p.approved_at, p.expires_at INTO v_owner, v_state, v_approved, v_expires
    FROM ai.assistant_write_proposal p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.proposal_id;
  IF NEW.event IS NULL OR NEW.event NOT IN ('propose','approve','cancel','supersede','expire','execute_ok','execute_fail','approve_refused') THEN
    RAISE EXCEPTION 'assistant proposal log: unknown event kind' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  v_foreign := ai.assistant_write_proposal_service() IS NOT NULL AND (v_owner IS NULL OR v_owner IS DISTINCT FROM ai.assistant_write_proposal_actor());
  IF v_foreign AND NEW.event IS DISTINCT FROM 'expire' THEN
    RAISE EXCEPTION 'assistant proposal log: a service may only record the expiry of a proposal that is expired' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.event = 'expire' THEN
    IF v_state IS DISTINCT FROM 'EXPIRED' THEN
      RAISE EXCEPTION 'assistant proposal log: an expiry is recorded only for a proposal that is already expired' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.to_state IS DISTINCT FROM 'EXPIRED' OR NEW.from_state IS DISTINCT FROM (CASE WHEN v_approved IS NULL THEN 'PENDING' ELSE 'APPROVED' END) THEN
      RAISE EXCEPTION 'assistant proposal log: the expiry event must go from the real previous state to EXPIRED' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.failure_code IS NOT NULL OR NEW.at IS DISTINCT FROM pg_catalog.now() THEN
      RAISE EXCEPTION 'assistant proposal log: an expiry event has no failure code and the database time' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF v_foreign THEN
      IF v_expires > pg_catalog.now() THEN
        RAISE EXCEPTION 'assistant proposal log: a service may only record the expiry of a proposal whose time has passed' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF NEW.actor_id IS NOT NULL OR NEW.correlation_id IS DISTINCT FROM 'job:assistant.proposal.expire' THEN
        RAISE EXCEPTION 'assistant proposal log: a service expiry event has no actor and the job correlation id' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF NEW.actor_id IS DISTINCT FROM ai.assistant_write_proposal_actor() THEN
      RAISE EXCEPTION 'assistant proposal log: an expiry event names the person who owns the proposal' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSE
    -- every other kind: the owner's own record of a transition that has happened
    IF NEW.actor_id IS DISTINCT FROM ai.assistant_write_proposal_actor() THEN
      RAISE EXCEPTION 'assistant proposal log: an event names the person who writes it' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.at IS DISTINCT FROM pg_catalog.now() THEN
      RAISE EXCEPTION 'assistant proposal log: an event carries the database time' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.to_state IS DISTINCT FROM v_state THEN
      RAISE EXCEPTION 'assistant proposal log: the new state of an event is the state the proposal is in' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    v_fits := CASE NEW.event
         WHEN 'propose'         THEN NEW.from_state IS NULL AND NEW.to_state = 'PENDING' AND NEW.failure_code IS NULL
         WHEN 'approve'         THEN NEW.from_state = 'PENDING' AND NEW.to_state = 'APPROVED' AND NEW.failure_code IS NULL
         WHEN 'cancel'         THEN NEW.from_state IN ('PENDING','APPROVED') AND NEW.to_state = 'REJECTED' AND NEW.failure_code IS NULL
         WHEN 'supersede'       THEN NEW.from_state IN ('PENDING','APPROVED') AND NEW.to_state = 'SUPERSEDED' AND NEW.failure_code IS NULL
         WHEN 'execute_ok'      THEN NEW.from_state = 'APPROVED' AND NEW.to_state = 'EXECUTED' AND NEW.failure_code IS NULL
         WHEN 'execute_fail'    THEN NEW.from_state = 'APPROVED' AND NEW.to_state = 'FAILED' AND NEW.failure_code IS NOT NULL
         WHEN 'approve_refused' THEN NEW.from_state IN ('PENDING','APPROVED') AND NEW.to_state = NEW.from_state AND NEW.failure_code IS NOT NULL
       END;
    -- (assigned first: inside plpgsql an IF condition ends at the first THEN, which a CASE also contains)
    IF v_fits IS NOT TRUE THEN
      RAISE EXCEPTION 'assistant proposal log: the states and the failure code do not fit the event kind' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ---- R1 condition 4: an EXECUTED proposal has its execute_ok event, checked at COMMIT -----------------------------------------------------------------------------------------------
CREATE FUNCTION ai.assistant_write_proposal_executed_has_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ai.assistant_write_proposal_event e WHERE e.tenant_id = NEW.tenant_id AND e.proposal_id = NEW.id AND e.event = 'execute_ok') THEN
    RAISE EXCEPTION 'assistant proposal: an executed proposal must have its execute_ok event' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER assistant_write_proposal_executed_has_event AFTER INSERT OR UPDATE OF state ON ai.assistant_write_proposal
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state = 'EXECUTED') EXECUTE FUNCTION ai.assistant_write_proposal_executed_has_event();

-- For alerting (R1 condition 4). `security_invoker` makes it obey the caller's row security: a monitor sees only what its own role and tenant setting may see. A platform-wide monitor needs its
-- own role and a decision on how it reads across tenants; that is not created here.
CREATE VIEW ai.assistant_write_proposal_executed_without_event WITH (security_invoker = true) AS
  SELECT p.tenant_id, p.id AS proposal_id, p.actor_id, p.executed_at, p.domain_ref
    FROM ai.assistant_write_proposal p
   WHERE p.state = 'EXECUTED'
     AND NOT EXISTS (SELECT 1 FROM ai.assistant_write_proposal_event e WHERE e.tenant_id = p.tenant_id AND e.proposal_id = p.id AND e.event = 'execute_ok');
GRANT SELECT ON ai.assistant_write_proposal_executed_without_event TO agro_app;

-- ROLLBACK (manual; restores the 0100 behaviour; no data change):
--   DROP VIEW ai.assistant_write_proposal_executed_without_event; DROP TRIGGER assistant_write_proposal_executed_has_event ON ai.assistant_write_proposal; DROP FUNCTION ai.assistant_write_proposal_executed_has_event();
--   DROP INDEX ai.assistant_write_proposal_event_one_propose, ai.assistant_write_proposal_event_one_approve, ai.assistant_write_proposal_event_one_closing;
--   then CREATE OR REPLACE ai.assistant_write_proposal_guard() and ai.assistant_write_proposal_event_guard() with their 0100 texts.
