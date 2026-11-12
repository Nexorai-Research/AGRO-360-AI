-- 0055 M15 AI & Intelligence, slice 1 (ADR 0018): schema `ai`. Additive only. M15 never writes to another module's tables (INV, D3301): a recommendation points at a domain
-- record by id only, and an approved action goes out through that module's port. Every table is tenant-scoped with row-level security.
CREATE SCHEMA IF NOT EXISTS ai;
GRANT USAGE ON SCHEMA ai TO agro_app;

-- One row per franchise: the kill switch and the monthly quota (UC-270). Missing row = AI enabled with the platform default quota.
CREATE TABLE ai.setting (
  tenant_id       uuid PRIMARY KEY REFERENCES platform.tenant(id),
  enabled         boolean NOT NULL DEFAULT true,
  monthly_quota   integer CHECK (monthly_quota IS NULL OR monthly_quota >= 0),
  disabled_tools  text[] NOT NULL DEFAULT '{}',
  open_hour       smallint CHECK (open_hour IS NULL OR open_hour BETWEEN 0 AND 23),   -- the shop opens at this hour; billing before it is flagged (UC-261); null = not set, 7 is used and said
  close_hour      smallint CHECK (close_hour IS NULL OR close_hour BETWEEN 1 AND 24),  -- the shop closes at this hour
  min_cash_buffer numeric(19,4) CHECK (min_cash_buffer IS NULL OR min_cash_buffer >= 0),                         -- cash the owner wants to keep; an alert is raised when the projection falls below it (UC-377); null = not set
  min_margin_pct  numeric(5,2) CHECK (min_margin_pct IS NULL OR (min_margin_pct >= 0 AND min_margin_pct < 90)),  -- floor margin on selling price for price suggestions (UC-262); null = not set
  version         integer NOT NULL DEFAULT 1,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
SELECT shared.apply_tenant_rls('ai.setting');
GRANT SELECT, INSERT, UPDATE ON ai.setting TO agro_app;

-- A recommendation (UC-253, 382, 388). The payload is what a person approves; payload_hash is its canonical SHA-256 so an edited payload needs a new approval.
CREATE TABLE ai.recommendation (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  branch_id       uuid,
  kind            text NOT NULL CHECK (kind IN ('inventory.reorder')),
  tier            text NOT NULL CHECK (tier IN ('T0','T1','T2','T3')),
  status          text NOT NULL DEFAULT 'PRESENTED' CHECK (status IN ('PRESENTED','ACCEPTED','REJECTED','SNOOZED','APPROVED','EXECUTED','OUTCOME_PENDING','MEASURED','EXPIRED','FAILED')),
  subject_ref     text NOT NULL,
  payload         jsonb NOT NULL,
  payload_hash    text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  evidence        jsonb NOT NULL DEFAULT '[]',
  confidence      numeric(5,4) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),  -- null = unknown, not zero
  model_version   text NOT NULL,
  policy_version  text NOT NULL,
  expires_at      timestamptz NOT NULL,
  domain_ref      text,                                                                    -- id of the requisition the domain module created, once executed
  reject_reason   text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX recommendation_status_idx ON ai.recommendation (tenant_id, status, expires_at);
SELECT shared.apply_tenant_rls('ai.recommendation');
GRANT SELECT, INSERT, UPDATE ON ai.recommendation TO agro_app;

-- Spent approvals: the nonce is the single-use marker and the idempotency key of the command. Insert-only.
CREATE TABLE ai.approval (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  nonce             text NOT NULL,
  recommendation_id uuid NOT NULL,
  actor_id          uuid NOT NULL,
  action            text NOT NULL,
  payload_hash      text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  tool_version      integer NOT NULL,
  policy_version    text NOT NULL,
  approved_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, nonce),
  FOREIGN KEY (tenant_id, recommendation_id) REFERENCES ai.recommendation (tenant_id, id)
);
SELECT shared.apply_tenant_rls('ai.approval');
GRANT SELECT, INSERT ON ai.approval TO agro_app;

-- Every tool call and its result (UC-390 decision provenance). Inputs and outputs are stored as hashes plus a short redacted summary, never the raw prompt (D16 privacy).
CREATE TABLE ai.tool_invocation (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id        uuid,                      -- null = a scheduled run of the system itself (no signed-in person)
  tool            text NOT NULL,
  tool_version    integer NOT NULL,
  outcome         text NOT NULL CHECK (outcome IN ('OK','DENIED','INVALID','ERROR','TIMEOUT')),
  input_hash      text NOT NULL,
  output_hash     text,
  summary         text,
  duration_ms     integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  correlation_id  text,
  model_version   text,                      -- the model (or baseline) that produced the answer (UC-390)
  prompt_version  text,                      -- hash of the system prompt in force, for the assistant
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX tool_invocation_created_idx ON ai.tool_invocation (tenant_id, created_at);
SELECT shared.apply_tenant_rls('ai.tool_invocation');
GRANT SELECT, INSERT ON ai.tool_invocation TO agro_app;
-- Append-only (INV-03): the audit trail cannot be edited or deleted even by the application role.
CREATE TRIGGER tool_invocation_immutable BEFORE UPDATE OR DELETE ON ai.tool_invocation FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER approval_immutable BEFORE UPDATE OR DELETE ON ai.approval FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- Feedback on a recommendation (UC-382). Separate from the measured outcome: a thumbs-up is not proof that the advice worked (D09).
CREATE TABLE ai.feedback (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  recommendation_id uuid NOT NULL,
  actor_id          uuid NOT NULL,
  verdict           text NOT NULL CHECK (verdict IN ('HELPFUL','NOT_HELPFUL','WRONG','ALREADY_KNEW')),
  note              text CHECK (note IS NULL OR length(note) <= 500),
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, recommendation_id, actor_id),
  FOREIGN KEY (tenant_id, recommendation_id) REFERENCES ai.recommendation (tenant_id, id)
);
SELECT shared.apply_tenant_rls('ai.feedback');
GRANT SELECT, INSERT, UPDATE ON ai.feedback TO agro_app;

-- The measured outcome (UC-388): what happened after the action, against what was expected, with the limits of the attribution written down.
CREATE TABLE ai.outcome (
  tenant_id          uuid NOT NULL REFERENCES platform.tenant(id),
  recommendation_id  uuid NOT NULL,
  window_from        date NOT NULL,
  window_to          date NOT NULL,
  expected_qty       numeric(18,6) NOT NULL,
  actual_qty         numeric(18,6) NOT NULL,
  stocked_out        boolean NOT NULL,
  result             text NOT NULL CHECK (result IN ('AVOIDED_STOCKOUT','STOCKOUT_DESPITE_ACTION','NO_STOCKOUT_EXPECTED','INCONCLUSIVE')),
  attribution_note   text NOT NULL,
  measured_by        uuid,
  measured_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, recommendation_id),
  CHECK (window_from <= window_to),
  FOREIGN KEY (tenant_id, recommendation_id) REFERENCES ai.recommendation (tenant_id, id)
);
SELECT shared.apply_tenant_rls('ai.outcome');
GRANT SELECT, INSERT ON ai.outcome TO agro_app;

-- Permissions (ADR 0018 decision 6).
INSERT INTO identity.permission (code, module, description) VALUES
  ('ai.assistant.use',       'ai', 'Ask the AI assistant and see AI forecasts and insights you may already see (UC-249, 251)'),
  ('ai.recommendation.view', 'ai', 'See AI recommendations for the branches you may see (UC-253)'),
  ('ai.recommendation.decide','ai', 'Approve, reject or edit an AI recommendation; an approval is bound to the exact payload (UC-269)'),
  ('ai.audit.view',          'ai', 'See the AI decision log: who asked, what the AI used, who approved (UC-390)'),
  ('ai.governance.manage',   'ai', 'Switch AI or one of its tools off, set the monthly quota, see usage and accuracy (UC-270, 383)')
ON CONFLICT DO NOTHING;

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','ai.assistant.use'),('franchise_admin','ai.recommendation.view'),('franchise_admin','ai.recommendation.decide'),('franchise_admin','ai.audit.view'),('franchise_admin','ai.governance.manage'),
    ('branch_manager','ai.assistant.use'),('branch_manager','ai.recommendation.view'),('branch_manager','ai.recommendation.decide'),
    ('purchase_officer','ai.assistant.use'),('purchase_officer','ai.recommendation.view'),
    ('inventory_keeper','ai.assistant.use'),('inventory_keeper','ai.recommendation.view'),
    ('accountant','ai.assistant.use')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;

-- Approval policy per action (UC-383). Approval itself can never be switched off for a T2 / T3 action; a policy can only make it STRICTER: a different person than the requester,
-- a shorter life of the approval (at most 15 minutes, the engine cap), and an owner (ai.governance.manage) for large quantities.
CREATE TABLE ai.approval_policy (
  tenant_id              uuid NOT NULL REFERENCES platform.tenant(id),
  action                 text NOT NULL CHECK (action IN ('procurement.requisition.draft')),
  require_distinct_actor boolean NOT NULL DEFAULT false,
  ttl_minutes            integer NOT NULL DEFAULT 10 CHECK (ttl_minutes BETWEEN 1 AND 15),
  owner_above_qty        numeric(18,6) CHECK (owner_above_qty IS NULL OR owner_above_qty > 0),
  version                integer NOT NULL DEFAULT 1,
  updated_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, action)
);
SELECT shared.apply_tenant_rls('ai.approval_policy');
GRANT SELECT, INSERT, UPDATE ON ai.approval_policy TO agro_app;

-- Risk register and investigation cases (UC-385, UC-389). One open signal per dedupe key, so a daily scan does not pile up copies of the same problem.
CREATE TABLE ai.risk_signal (
  tenant_id        uuid NOT NULL REFERENCES platform.tenant(id),
  id               uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('STOCKOUT','EXPIRY','CASH_FLOW','COLLECTION','CHURN','PRICE_ANOMALY','SEASONAL_ANOMALY','DATA_QUALITY','DRIFT','CASE_OVERDUE','COMPLIANCE','SECURITY','TRANSACTION','CREDIT_EXTENSION')),
  needs_permission text,                    -- the permission a person needs to see this finding (it can carry names or money); null = anyone who may see the register
  severity         text NOT NULL CHECK (severity IN ('HIGH','MEDIUM','LOW')),
  subject_ref      text NOT NULL,
  branch_id        uuid,
  title            text NOT NULL CHECK (length(title) BETWEEN 3 AND 200),
  detail           jsonb NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACKNOWLEDGED','RESOLVED','DISMISSED')),
  dedupe_key       text NOT NULL,
  assignee         uuid,
  due_date         date,
  resolution_note  text CHECK (resolution_note IS NULL OR length(resolution_note) <= 500),
  closed_by        uuid,                      -- who resolved or dismissed it: a different person has to approve reopening it
  reopened_count   integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  version          integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT closed_has_note CHECK (status NOT IN ('RESOLVED','DISMISSED') OR resolution_note IS NOT NULL)
);
CREATE UNIQUE INDEX risk_signal_open_key ON ai.risk_signal (tenant_id, dedupe_key) WHERE status IN ('OPEN','ACKNOWLEDGED');
CREATE INDEX risk_signal_status_idx ON ai.risk_signal (tenant_id, status, severity, created_at);
SELECT shared.apply_tenant_rls('ai.risk_signal');
GRANT SELECT, INSERT, UPDATE ON ai.risk_signal TO agro_app;

CREATE TABLE ai.risk_note (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  signal_id  uuid NOT NULL,
  actor_id   uuid NOT NULL,
  note       text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, signal_id) REFERENCES ai.risk_signal (tenant_id, id)
);
SELECT shared.apply_tenant_rls('ai.risk_note');
GRANT SELECT, INSERT ON ai.risk_note TO agro_app;
CREATE TRIGGER risk_note_immutable BEFORE UPDATE OR DELETE ON ai.risk_note FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- Evidence attached to an investigation case (UC-389): a pointer to the record, never a copy of it. Append-only.
CREATE TABLE ai.risk_evidence (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  signal_id  uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('INVOICE','PURCHASE_BILL','STOCK_MOVEMENT','RECEIPT','CUSTOMER','PRODUCT','DOCUMENT','OTHER')),
  ref        text NOT NULL CHECK (length(btrim(ref)) BETWEEN 1 AND 200),
  note       text CHECK (note IS NULL OR length(note) <= 500),
  actor_id   uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, signal_id) REFERENCES ai.risk_signal (tenant_id, id)
);
SELECT shared.apply_tenant_rls('ai.risk_evidence');
GRANT SELECT, INSERT ON ai.risk_evidence TO agro_app;
CREATE TRIGGER risk_evidence_immutable BEFORE UPDATE OR DELETE ON ai.risk_evidence FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- Accuracy snapshots (UC-373): the forecast error of a branch over its top products, kept over time so a trend can be shown. Insert-only.
CREATE TABLE ai.accuracy_snapshot (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  branch_id       uuid NOT NULL,
  taken_on        date NOT NULL,
  products        integer NOT NULL CHECK (products >= 0),
  wape            numeric(8,4),               -- null = could not be measured (not zero)
  naive_wape      numeric(8,4),
  beats_naive_pct numeric(5,2),
  model_version   text NOT NULL,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id, taken_on)
);
SELECT shared.apply_tenant_rls('ai.accuracy_snapshot');
GRANT SELECT, INSERT, UPDATE ON ai.accuracy_snapshot TO agro_app;

-- Champion-challenger history and the record of a promotion decision (UC-387). Nothing here switches a model: a promotion record is the approval a person gives, kept for audit.
CREATE TABLE ai.model_comparison (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  subject_ref  text NOT NULL,
  branch_id    uuid NOT NULL,
  folds        integer NOT NULL,
  decision     text NOT NULL CHECK (decision IN ('KEEP','REVIEW_CHALLENGER')),
  best         text,
  scores       jsonb NOT NULL,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX model_comparison_subject_idx ON ai.model_comparison (tenant_id, subject_ref, created_at);
SELECT shared.apply_tenant_rls('ai.model_comparison');
GRANT SELECT, INSERT ON ai.model_comparison TO agro_app;

CREATE TABLE ai.model_promotion (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  comparison_id uuid NOT NULL,
  method_id     text NOT NULL,
  status        text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  proposed_by   uuid NOT NULL,
  decided_by    uuid,
  note          text CHECK (note IS NULL OR length(note) <= 500),
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, comparison_id) REFERENCES ai.model_comparison (tenant_id, id),
  CONSTRAINT promotion_two_people CHECK (decided_by IS NULL OR decided_by <> proposed_by),
  CONSTRAINT promotion_decided CHECK ((status = 'PROPOSED') = (decided_by IS NULL))
);
SELECT shared.apply_tenant_rls('ai.model_promotion');
GRANT SELECT, INSERT, UPDATE ON ai.model_promotion TO agro_app;

-- Scheduled runs (UC-371, UC-374, UC-385): one row per job, branch and day, so a pass that runs every few minutes does the daily work once.
CREATE TABLE ai.job_run (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  job         text NOT NULL CHECK (job IN ('DAILY_SCAN','DRIFT_SCAN','ACCURACY_SNAPSHOT','CASE_REMINDERS')),
  branch_id   uuid,
  run_on      date NOT NULL,
  outcome     text NOT NULL CHECK (outcome IN ('OK','ERROR','SKIPPED')),
  forced      boolean NOT NULL DEFAULT false,   -- started by the owner on request: recorded, but it does not use up the daily claim
  detail      jsonb NOT NULL DEFAULT '{}',
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX job_run_once_a_day ON ai.job_run (tenant_id, job, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), run_on) WHERE outcome IN ('OK','SKIPPED') AND NOT forced;
SELECT shared.apply_tenant_rls('ai.job_run');
GRANT SELECT, INSERT, UPDATE ON ai.job_run TO agro_app;

-- In-app inbox (UC-371 delivery): what the scheduled runs found, for the people who may see it. Who sees a notice is decided when it is READ (permission and branch scope), not when it is made.
CREATE TABLE ai.notification (
  tenant_id        uuid NOT NULL REFERENCES platform.tenant(id),
  id               uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('DIGEST','CASE_OVERDUE','CASH_FLOW','DRIFT','WEEKLY')),
  severity         text NOT NULL CHECK (severity IN ('HIGH','MEDIUM','LOW')),
  title            text NOT NULL CHECK (length(title) BETWEEN 3 AND 200),
  body             text NOT NULL CHECK (length(body) <= 2000),
  link             text,
  branch_id        uuid,
  needs_permission text,
  dedupe_key       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, dedupe_key)
);
CREATE INDEX notification_created_idx ON ai.notification (tenant_id, created_at DESC);
SELECT shared.apply_tenant_rls('ai.notification');
GRANT SELECT, INSERT ON ai.notification TO agro_app;
CREATE TABLE ai.notification_read (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  notification_id uuid NOT NULL,
  user_id         uuid NOT NULL,
  read_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, notification_id, user_id),
  FOREIGN KEY (tenant_id, notification_id) REFERENCES ai.notification (tenant_id, id)
);
SELECT shared.apply_tenant_rls('ai.notification_read');
GRANT SELECT, INSERT ON ai.notification_read TO agro_app;

-- Snooze one digest item for a few days (UC-371): the item is hidden, counted, and comes back by itself.
CREATE TABLE ai.digest_snooze (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  dedupe_key  text NOT NULL,
  until_date  date NOT NULL,
  reason      text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
  snoozed_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, dedupe_key)
);
SELECT shared.apply_tenant_rls('ai.digest_snooze');
GRANT SELECT, INSERT, UPDATE, DELETE ON ai.digest_snooze TO agro_app;
