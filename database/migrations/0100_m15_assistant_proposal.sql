-- M15 WP-T3b: server-side proposal and approval of assistant-originated business writes (add customer, record payment).
-- Design: docs/assistant/WP-T3B_SERVER_SIDE_APPROVAL_DESIGN.md (sections 5, 6, 8). Decisions: docs/assistant/decisions/WP-T3B_OWNER_DECISIONS_2026-11-20.md
--   D-T3b-02 option A: new tables in schema `ai`, database state only (no signed token), an append-only transition log.
--   D-T3b-03 one lifetime of 10 minutes (the application sets it; the database refuses anything above the 15-minute cap of the approval token).
--   D-T3b-08 proposals hold personal data (name, mobile, amounts): a retention job strips them one year after the proposal. The trigger below allows that ONE change (payload and display on a
--   closed proposal, and only together with `redacted_at`); nothing else about a stored proposal can change.
--   D-T3b-09 only the person who made a proposal can read or move it. Held by the database too (decision R-A, 2026-11-25): a RESTRICTIVE policy on top of the tenant policy compares the row's
--   actor with `app.actor_id`, a transaction-local setting the application sets from the verified token (`ai.assistant_write_proposal_actor()`). Unset means no rows (fail closed). The two
--   background jobs of this feature (expiry sweep, retention) run in an explicit service mode (`app.assistant_service`). Service mode is NOT a general bypass. On somebody else's proposal the
--   update trigger lets it do two things only: (1) EXPIRE a proposal that is open and whose `expires_at` has passed by the database clock, changing nothing but `state` and `version` (+1);
--   (2) REDACT a closed proposal (see below). It cannot approve, execute, cancel, reopen, insert or delete. In the log it may write ONE row only: the `expire` event of a proposal that is
--   already EXPIRED, with the exact field values of that event (actor NULL, no failure code, the fixed job correlation id, the database time, the real previous state derived from the proposal's own
--   `approved_at`), and at most one such event per proposal (unique index).
--   D-T3b-08 (the approved text of 2026-11-20): after the retention period the PERSONAL fields (name, mobile, village, GSTIN, reference) are stripped, keeping ids, action, amount, hash, state and times.
--   The database holds exactly that and nothing else, for EVERYONE (owner or service): a redaction of a closed proposal removes those keys from the payload (it never replaces them), empties the
--   display, and stamps `redacted_at` with the database time; any other payload, display or timestamp is refused. The stored hash stays: it is the hash of the ORIGINAL payload and is evidence of
--   what was proposed, no longer checkable against the stripped payload. The retention PERIOD and the job that applies it are not decided (SI-04) and are not in this file.
--   Limit, stated plainly: a setting is not a credential. It protects against forgotten filters and against other code that reads these tables; it does not stop code that can run arbitrary SQL
--   as the application role and sets the setting itself.
-- Additive only: no existing table is altered. The existing `ai.approval` and `ai.recommendation` are not touched (they cannot hold chat writes: recommendation_id is NOT NULL).
-- Naming: every object of this file (tables, indexes, constraint, functions, triggers) carries the prefix `assistant_write_proposal`, so that none of them can share a name with another proposal
-- table or index in schema `ai`, including the automatically named primary keys.
-- Every function below pins `search_path` and names its objects with their schema.

CREATE TABLE ai.assistant_write_proposal (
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
  CHECK (expires_at > created_at),
  CONSTRAINT assistant_write_proposal_lifetime_cap CHECK (expires_at <= created_at + interval '15 minutes')   -- the cap of the approval token (modules/ai/src/domain/approval.ts MAX_TTL_MS)
);
-- At most one open proposal per person, enforced by the database and not by the client (design 8; gate W2).
CREATE UNIQUE INDEX assistant_write_proposal_one_open ON ai.assistant_write_proposal (tenant_id, actor_id) WHERE state IN ('PENDING','APPROVED');
CREATE INDEX assistant_write_proposal_expiry_idx ON ai.assistant_write_proposal (tenant_id, expires_at) WHERE state IN ('PENDING','APPROVED');
CREATE INDEX assistant_write_proposal_retention_idx ON ai.assistant_write_proposal (tenant_id, created_at) WHERE redacted_at IS NULL;
SELECT shared.apply_tenant_rls('ai.assistant_write_proposal');
GRANT SELECT, INSERT, UPDATE ON ai.assistant_write_proposal TO agro_app;   -- no DELETE

-- ---- who is asking: transaction-local settings, fail closed ----------------------------------------------------------------------------------------------------------------------
-- `set_config(..., true)` lasts to the end of the transaction, so nothing can leak to the next user of a pooled connection.
CREATE FUNCTION ai.assistant_write_proposal_actor() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN pg_catalog.current_setting('app.actor_id', true) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
              THEN pg_catalog.current_setting('app.actor_id', true)::uuid END
$$;
-- Only the two named service modes count; anything else (including an empty setting) is "not a service".
CREATE FUNCTION ai.assistant_write_proposal_service() RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN pg_catalog.current_setting('app.assistant_service', true) IN ('sweep','retention') THEN pg_catalog.current_setting('app.assistant_service', true) END
$$;

-- The hash of a payload, computed exactly as the application does (modules/ai/src/domain/approval.ts canonicalJson + sha256): keys sorted byte-wise, strings escaped as JSON, no spaces.
-- Defined only for an object whose values are all text (the form the application always stores); anything else gives NULL.
CREATE FUNCTION ai.assistant_write_proposal_hash(p jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN p IS NULL OR pg_catalog.jsonb_typeof(p) <> 'object' THEN NULL
    WHEN EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(p) e WHERE pg_catalog.jsonb_typeof(e.value) <> 'string') THEN NULL
    ELSE pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           '{' || coalesce((SELECT pg_catalog.string_agg(pg_catalog.to_json(e.key)::text || ':' || pg_catalog.to_json(e.value #>> '{}')::text, ',' ORDER BY e.key COLLATE "C")
                              FROM pg_catalog.jsonb_each(p) e), '') || '}', 'UTF8')), 'hex')
  END
$$;

-- The ONE representation of a redacted payload (D-T3b-08): the same object without the personal keys. Ids, action data, amount, mode and dates stay. Applying it twice changes nothing.
CREATE FUNCTION ai.assistant_write_proposal_redacted_payload(p jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT p - ARRAY['name','mobile','village','gstin','reference']::text[]
$$;

-- ---- person isolation, in addition to the tenant policy applied above (restrictive policies are ANDed with it) ----------------------------------------------------------------
CREATE POLICY actor_select ON ai.assistant_write_proposal AS RESTRICTIVE FOR SELECT
  USING (actor_id = ai.assistant_write_proposal_actor() OR ai.assistant_write_proposal_service() IS NOT NULL);
CREATE POLICY actor_insert ON ai.assistant_write_proposal AS RESTRICTIVE FOR INSERT
  WITH CHECK (actor_id = ai.assistant_write_proposal_actor());
CREATE POLICY actor_update ON ai.assistant_write_proposal AS RESTRICTIVE FOR UPDATE
  USING (actor_id = ai.assistant_write_proposal_actor() OR ai.assistant_write_proposal_service() IS NOT NULL)
  WITH CHECK (actor_id = ai.assistant_write_proposal_actor() OR ai.assistant_write_proposal_service() IS NOT NULL);

-- A new row is born pending, whole and consistent. The application always inserts exactly this; nothing else can be inserted.
CREATE FUNCTION ai.assistant_write_proposal_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.state <> 'PENDING' OR NEW.version <> 1 OR NEW.domain_ref IS NOT NULL OR NEW.failure_code IS NOT NULL OR NEW.superseded_by IS NOT NULL
     OR NEW.approved_at IS NOT NULL OR NEW.executed_at IS NOT NULL OR NEW.redacted_at IS NOT NULL THEN
    RAISE EXCEPTION 'assistant proposal: a new proposal is PENDING, version 1, with no outcome fields' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- the proposal's birth time is the database clock (N6): a caller cannot supply another one (a future or past created_at would move the whole lifetime window). The column default is now();
  -- `now()` is fixed for the transaction, so the default and this check always agree. expires_at is then bounded relative to it by the CHECK constraints (later than created_at, at most 15 minutes).
  IF NEW.created_at IS DISTINCT FROM pg_catalog.now() THEN
    RAISE EXCEPTION 'assistant proposal: created_at is the database time and cannot be supplied' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF ai.assistant_write_proposal_hash(NEW.payload) IS NULL THEN
    RAISE EXCEPTION 'assistant proposal: the payload must be a non-empty object whose values are all text' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.payload = '{}'::jsonb OR ai.assistant_write_proposal_hash(NEW.payload) <> NEW.payload_hash THEN
    RAISE EXCEPTION 'assistant proposal: the stored hash is not the hash of the payload' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- `IS NOT TRUE` so that a missing key (a NULL answer) refuses instead of slipping through
  IF (pg_catalog.jsonb_typeof(NEW.display) = 'object' AND pg_catalog.jsonb_typeof(NEW.display -> 'rows') = 'array'
      AND CASE WHEN pg_catalog.jsonb_typeof(NEW.display -> 'rows') = 'array' THEN pg_catalog.jsonb_array_length(NEW.display -> 'rows') BETWEEN 1 AND 12 ELSE false END) IS NOT TRUE THEN
    RAISE EXCEPTION 'assistant proposal: the display must hold 1 to 12 rows' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.action = 'receipt.create' THEN
    IF NEW.branch_id IS NULL OR NEW.target_ref IS DISTINCT FROM (NEW.payload ->> 'customerId') OR NEW.branch_id::text IS DISTINCT FROM (NEW.payload ->> 'branchId') THEN
      RAISE EXCEPTION 'assistant proposal: a receipt names its customer and branch, and they are the ones in the payload' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF NEW.target_ref IS NOT NULL OR NEW.branch_id IS NOT NULL THEN
    RAISE EXCEPTION 'assistant proposal: a new customer has no target and no branch' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assistant_write_proposal_insert_guard BEFORE INSERT ON ai.assistant_write_proposal FOR EACH ROW EXECUTE FUNCTION ai.assistant_write_proposal_insert_guard();

-- The state machine is also held by the database (design 6): only state columns move, only forward, a closed proposal never reopens, `approved_at` is set once by the approval, and the personal
-- fields leave only through the one deterministic redaction. A service mode (not the owner) may do exactly two things to somebody else's proposal, each with the exact field set described in the
-- header: expire an open one whose time has passed, or redact a closed one.
CREATE FUNCTION ai.assistant_write_proposal_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  closed boolean := OLD.state IN ('EXECUTED','FAILED','REJECTED','SUPERSEDED','EXPIRED');
  redacting boolean := OLD.redacted_at IS NULL AND NEW.redacted_at IS NOT NULL;
BEGIN
  IF ai.assistant_write_proposal_service() IS NOT NULL AND OLD.actor_id IS DISTINCT FROM ai.assistant_write_proposal_actor() THEN
    IF OLD.state IN ('PENDING','APPROVED') AND NEW.state = 'EXPIRED' THEN
      -- expiry: only after its time (the database clock, not the caller's), and only the state and the version move
      IF OLD.expires_at > pg_catalog.now() THEN
        RAISE EXCEPTION 'assistant proposal: a service may only expire a proposal whose time has passed' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF NEW.version IS DISTINCT FROM OLD.version + 1 OR NEW.domain_ref IS DISTINCT FROM OLD.domain_ref OR NEW.failure_code IS DISTINCT FROM OLD.failure_code
         OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.executed_at IS DISTINCT FROM OLD.executed_at
         OR NEW.redacted_at IS DISTINCT FROM OLD.redacted_at OR NEW.payload IS DISTINCT FROM OLD.payload OR NEW.display IS DISTINCT FROM OLD.display THEN
        RAISE EXCEPTION 'assistant proposal: an expiry by a service changes the state and the version, nothing else' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF closed AND redacting AND NEW.state = OLD.state THEN
      -- redaction: the payload, display and time are checked below (one representation for everyone); here only the version and the outcome fields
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
  -- the approval time is set once, together with the approval, and an approved proposal always has it: this is what lets the log derive the real previous state of an expired proposal
  IF NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
    IF NOT (OLD.state = 'PENDING' AND NEW.state = 'APPROVED' AND OLD.approved_at IS NULL AND NEW.approved_at IS NOT NULL) THEN
      RAISE EXCEPTION 'assistant proposal: approved_at is set once, by the approval' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF NEW.state = 'APPROVED' AND NEW.approved_at IS NULL THEN
    RAISE EXCEPTION 'assistant proposal: an approved proposal has its approval time' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- the approval is the person's consent inside the proposal's time: by the DATABASE clock, an expired proposal cannot be approved (the application checks its own clock first; this holds if it is wrong)
  IF NEW.state = 'APPROVED' AND OLD.state = 'PENDING' AND OLD.expires_at <= pg_catalog.now() THEN
    RAISE EXCEPTION 'assistant proposal: an expired proposal cannot be approved' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.redacted_at IS NOT NULL AND NEW.redacted_at IS DISTINCT FROM OLD.redacted_at THEN
    RAISE EXCEPTION 'assistant proposal: already redacted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- the only way the personal fields, the display or the redaction time can change (decision D-T3b-08): closed, state unchanged, the payload without the personal keys, an empty display, and the
  -- database time. No caller can supply other values, whoever the caller is.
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
  ELSIF closed AND (NEW.domain_ref IS DISTINCT FROM OLD.domain_ref OR NEW.failure_code IS DISTINCT FROM OLD.failure_code OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by
                    OR NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.executed_at IS DISTINCT FROM OLD.executed_at) THEN
    RAISE EXCEPTION 'assistant proposal: a closed proposal does not change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assistant_write_proposal_guard BEFORE UPDATE ON ai.assistant_write_proposal FOR EACH ROW EXECUTE FUNCTION ai.assistant_write_proposal_guard();

-- Transition log: one row per state change. It holds ids and state names only, no personal data, so it needs no redaction and is append-only (INV-03).
CREATE TABLE ai.assistant_write_proposal_event (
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
  FOREIGN KEY (tenant_id, proposal_id) REFERENCES ai.assistant_write_proposal (tenant_id, id)
);
CREATE INDEX assistant_write_proposal_event_idx ON ai.assistant_write_proposal_event (tenant_id, proposal_id, at);
SELECT shared.apply_tenant_rls('ai.assistant_write_proposal_event');
-- A log row is visible to, and may be written by, whoever can see its proposal (the subquery runs under the proposal's own policies, so the person rule applies to it).
CREATE POLICY actor_select ON ai.assistant_write_proposal_event AS RESTRICTIVE FOR SELECT
  USING (EXISTS (SELECT 1 FROM ai.assistant_write_proposal p WHERE p.tenant_id = assistant_write_proposal_event.tenant_id AND p.id = assistant_write_proposal_event.proposal_id));
CREATE POLICY actor_insert ON ai.assistant_write_proposal_event AS RESTRICTIVE FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM ai.assistant_write_proposal p WHERE p.tenant_id = assistant_write_proposal_event.tenant_id AND p.id = assistant_write_proposal_event.proposal_id));
GRANT SELECT, INSERT ON ai.assistant_write_proposal_event TO agro_app;
-- One expiry event per proposal, whoever writes it (the application writes exactly one when it expires a proposal).
CREATE UNIQUE INDEX assistant_write_proposal_event_one_expire ON ai.assistant_write_proposal_event (tenant_id, proposal_id) WHERE event = 'expire';

-- The expiry event (N1, N5). For EVERY caller, an `expire` log row is accepted only as the record of a proposal that is ALREADY EXPIRED (so it can never be written ahead of the transition, and a
-- row for a still-open proposal cannot poison the later sweep), going from the real previous state (which the proposal itself proves: `approved_at` is set exactly when it had been approved, see the
-- update guard) to EXPIRED, with no failure code and the database time (never a caller-chosen `at`). Who it names depends on who writes it:
--   a service (background sweep) on somebody else's proposal: the proposal is also past its time; actor NULL (a service is nobody's person); the fixed job correlation id;
--   the person who owns the proposal (the application closes their own timed-out open proposal when they propose again): actor is that same person (a person cannot name anybody else).
-- In service mode, on somebody else's proposal, NOTHING else may be logged. Other event kinds of a person follow the proposal's policy as before. Together with the unique index: at most one
-- `expire` row per proposal. Invalid rows are refused with an error; none is corrected into a valid one.
CREATE FUNCTION ai.assistant_write_proposal_event_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_owner uuid;
  v_state text;
  v_approved timestamptz;
  v_expires timestamptz;
  v_foreign boolean;
BEGIN
  SELECT p.actor_id, p.state, p.approved_at, p.expires_at INTO v_owner, v_state, v_approved, v_expires
    FROM ai.assistant_write_proposal p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.proposal_id;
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
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assistant_write_proposal_event_guard BEFORE INSERT ON ai.assistant_write_proposal_event FOR EACH ROW EXECUTE FUNCTION ai.assistant_write_proposal_event_guard();
CREATE TRIGGER assistant_write_proposal_event_immutable BEFORE UPDATE OR DELETE ON ai.assistant_write_proposal_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ROLLBACK (manual; touches only the objects above, no existing table; the policies and triggers go with their tables):
--   DROP TABLE ai.assistant_write_proposal_event; DROP TABLE ai.assistant_write_proposal; DROP FUNCTION ai.assistant_write_proposal_guard(); DROP FUNCTION ai.assistant_write_proposal_insert_guard();
--   DROP FUNCTION ai.assistant_write_proposal_event_guard(); DROP FUNCTION ai.assistant_write_proposal_redacted_payload(jsonb); DROP FUNCTION ai.assistant_write_proposal_hash(jsonb); DROP FUNCTION ai.assistant_write_proposal_service(); DROP FUNCTION ai.assistant_write_proposal_actor();
