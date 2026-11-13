-- 0067 M16 Integration, Portals & Platform Reliability, slice 1 (ADR 0019): schema `integration`. Additive only. Every table is tenant-scoped with forced row-level security.
-- Slice 1 = the reliability foundation: job runner and run history (UC-278), API keys and rate limits (UC-272, UC-406), outbound webhooks (UC-273), service health and SLOs (UC-278, UC-407),
-- database integrity checks (UC-400), backups, restore verification and DR exercises (UC-276, UC-401, UC-402), retention and deletion (UC-405). Secrets are never stored: an API key keeps only a
-- hash, a webhook secret is derived from the server secret and a version number, a backup is encrypted with a key derived the same way.
CREATE SCHEMA IF NOT EXISTS integration;
GRANT USAGE ON SCHEMA integration TO agro_app;

-- ---- Jobs (UC-278; closes the "scheduler is M16" debts of M05, M09, M10, M11, M12) -------------------------------------------------------------------------------------------------------
-- One row per franchise and job: switched off, or run less often than the platform default. Missing row = default.
CREATE TABLE integration.job_setting (
  tenant_id        uuid NOT NULL REFERENCES platform.tenant(id),
  job_key          text NOT NULL CHECK (job_key ~ '^[a-z][a-z0-9_.]{2,63}$'),
  enabled          boolean NOT NULL DEFAULT true,
  interval_minutes integer CHECK (interval_minutes IS NULL OR interval_minutes BETWEEN 5 AND 10080),
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, job_key)
);
SELECT shared.apply_tenant_rls('integration.job_setting');
GRANT SELECT, INSERT, UPDATE ON integration.job_setting TO agro_app;

CREATE TABLE integration.job_run (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  job_key      text NOT NULL,
  trigger      text NOT NULL CHECK (trigger IN ('SCHEDULE','MANUAL')),
  status       text NOT NULL CHECK (status IN ('RUNNING','OK','FAILED','SKIPPED')),
  skip_reason  text,                                       -- FRANCHISE_NOT_ACTIVE | JOB_DISABLED | NOT_DUE | ALREADY_RUNNING
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  duration_ms  integer,
  result       jsonb,
  error        text,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX job_run_recent ON integration.job_run (tenant_id, job_key, started_at DESC);
SELECT shared.apply_tenant_rls('integration.job_run');
GRANT SELECT, INSERT, UPDATE, DELETE ON integration.job_run TO agro_app;

-- ---- API keys and rate limits (UC-272, UC-406) -------------------------------------------------------------------------------------------------------------------------------------------
-- The key itself is shown once. Format agk_<tenant id without dashes>_<8 char prefix>_<secret>; only the SHA-256 of the whole key is kept.
CREATE TABLE integration.api_key (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  key_prefix      text NOT NULL CHECK (key_prefix ~ '^[A-Za-z0-9]{8}$'),
  key_hash        text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  scopes          text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 20),
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
  expires_at      timestamptz,
  per_minute      integer CHECK (per_minute IS NULL OR per_minute BETWEEN 1 AND 10000),   -- null = the franchise limit
  allowed_ips     text[] CHECK (allowed_ips IS NULL OR cardinality(allowed_ips) BETWEEN 1 AND 20),   -- addresses or CIDR ranges the key may be used from; null = anywhere
  last_used_at    timestamptz,
  use_count       bigint NOT NULL DEFAULT 0,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  revoked_by      uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key_prefix)
);
SELECT shared.apply_tenant_rls('integration.api_key');
GRANT SELECT, INSERT, UPDATE ON integration.api_key TO agro_app;

-- One row per franchise: requests a minute for the public API, and how many webhook deliveries it may send a minute. Missing row = the platform default.
CREATE TABLE integration.rate_setting (
  tenant_id            uuid PRIMARY KEY REFERENCES platform.tenant(id),
  api_per_minute       integer NOT NULL DEFAULT 120 CHECK (api_per_minute BETWEEN 10 AND 10000),
  webhook_per_minute   integer NOT NULL DEFAULT 60 CHECK (webhook_per_minute BETWEEN 1 AND 1000),
  version              integer NOT NULL DEFAULT 1,
  updated_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
SELECT shared.apply_tenant_rls('integration.rate_setting');
GRANT SELECT, INSERT, UPDATE ON integration.rate_setting TO agro_app;

-- Hourly counters per API key (and one "-" row for requests without a valid key): how many calls were served and how many were refused for rate.
CREATE TABLE integration.api_usage (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  bucket      timestamptz NOT NULL,                        -- start of the hour (UTC)
  key_id      uuid NOT NULL,                               -- 00000000-... when no valid key was presented
  served      integer NOT NULL DEFAULT 0,
  throttled   integer NOT NULL DEFAULT 0,
  rejected    integer NOT NULL DEFAULT 0,                  -- wrong scope, revoked, expired
  PRIMARY KEY (tenant_id, bucket, key_id)
);
SELECT shared.apply_tenant_rls('integration.api_usage');
GRANT SELECT, INSERT, UPDATE, DELETE ON integration.api_usage TO agro_app;

-- ---- Webhooks (UC-273) -----------------------------------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE integration.webhook_subscription (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  url             text NOT NULL CHECK (length(url) BETWEEN 10 AND 500 AND url ~ '^https?://'),
  event_types     text[] NOT NULL CHECK (cardinality(event_types) BETWEEN 1 AND 50),   -- exact names, or a prefix ending in .* (sales.*)
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PAUSED','DISABLED')),
  secret_version  integer NOT NULL DEFAULT 1,              -- the signing secret is derived from the server secret, the subscription id and this number
  failure_streak  integer NOT NULL DEFAULT 0,
  failing_since   timestamptz,                             -- when the current run of failures began; switched off after 24 hours without a success
  disabled_reason text,
  version         integer NOT NULL DEFAULT 1,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT shared.apply_tenant_rls('integration.webhook_subscription');
GRANT SELECT, INSERT, UPDATE ON integration.webhook_subscription TO agro_app;

CREATE TABLE integration.webhook_delivery (
  tenant_id        uuid NOT NULL REFERENCES platform.tenant(id),
  id               uuid NOT NULL,
  subscription_id  uuid NOT NULL,
  event_id         uuid NOT NULL,                          -- the outbox message id: one delivery per event and subscription, so a repeat of the fan-out creates nothing
  event_type       text NOT NULL,
  payload          jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','DELIVERED','DEAD')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  last_attempt_at  timestamptz,
  last_status      integer,
  last_error       text,
  delivered_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, subscription_id, event_id),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES integration.webhook_subscription (tenant_id, id)
);
CREATE INDEX webhook_delivery_due ON integration.webhook_delivery (tenant_id, next_attempt_at) WHERE status = 'PENDING';
CREATE INDEX webhook_delivery_sub ON integration.webhook_delivery (tenant_id, subscription_id, created_at DESC);
SELECT shared.apply_tenant_rls('integration.webhook_delivery');
GRANT SELECT, INSERT, UPDATE, DELETE ON integration.webhook_delivery TO agro_app;

-- ---- Service health and SLOs (UC-278, UC-407) ---------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE integration.service_sample (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  service     text NOT NULL CHECK (service IN ('database','outbox','jobs','webhooks','backups')),
  ok          boolean NOT NULL,
  latency_ms  integer,
  detail      text,
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX service_sample_recent ON integration.service_sample (tenant_id, service, at DESC);
SELECT shared.apply_tenant_rls('integration.service_sample');
GRANT SELECT, INSERT, DELETE ON integration.service_sample TO agro_app;

CREATE TABLE integration.slo_target (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  service      text NOT NULL CHECK (service IN ('database','outbox','jobs','webhooks','backups')),
  objective    numeric(6,3) NOT NULL CHECK (objective BETWEEN 50 AND 100),     -- percent of samples that must be good
  window_days  integer NOT NULL DEFAULT 30 CHECK (window_days BETWEEN 1 AND 90),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, service)
);
SELECT shared.apply_tenant_rls('integration.slo_target');
GRANT SELECT, INSERT, UPDATE ON integration.slo_target TO agro_app;

-- ---- Database integrity checks (UC-400) --------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE integration.integrity_run (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  trigger      text NOT NULL CHECK (trigger IN ('SCHEDULE','MANUAL')),
  checks_run   integer NOT NULL,
  findings     integer NOT NULL,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT shared.apply_tenant_rls('integration.integrity_run');
GRANT SELECT, INSERT, DELETE ON integration.integrity_run TO agro_app;

CREATE TABLE integration.integrity_finding (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  run_id       uuid NOT NULL,
  check_key    text NOT NULL,
  severity     text NOT NULL CHECK (severity IN ('CRITICAL','WARNING')),
  subject      text NOT NULL,                              -- what is wrong, e.g. "journal 0192..."; one open finding per check and subject
  detail       jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
  first_seen   timestamptz NOT NULL DEFAULT now(),
  last_seen    timestamptz NOT NULL DEFAULT now(),
  note         text,
  closed_by    uuid,
  closed_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES integration.integrity_run (tenant_id, id)
);
CREATE UNIQUE INDEX integrity_finding_open ON integration.integrity_finding (tenant_id, check_key, subject) WHERE status <> 'RESOLVED';
SELECT shared.apply_tenant_rls('integration.integrity_finding');
GRANT SELECT, INSERT, UPDATE ON integration.integrity_finding TO agro_app;

-- ---- Backups, restore verification, DR exercises (UC-276, UC-401, UC-402) ----------------------------------------------------------------------------------------------
CREATE TABLE integration.backup_job (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  kind           text NOT NULL DEFAULT 'TENANT_EXPORT' CHECK (kind IN ('TENANT_EXPORT')),
  status         text NOT NULL CHECK (status IN ('RUNNING','COMPLETED','FAILED')),
  trigger        text NOT NULL CHECK (trigger IN ('SCHEDULE','MANUAL')),
  manifest       jsonb,                                    -- table name -> row count, as read inside one snapshot transaction
  table_count    integer,
  row_count      bigint,
  bytes          bigint,
  checksum       text CHECK (checksum IS NULL OR checksum ~ '^[0-9a-f]{64}$'),   -- SHA-256 of the stored (encrypted) file
  location       text,                                     -- a reference understood by the backup store, never a credential
  encrypted      boolean NOT NULL DEFAULT true,
  retain_until   date,
  error          text,
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  created_by     uuid,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX backup_job_recent ON integration.backup_job (tenant_id, started_at DESC);
SELECT shared.apply_tenant_rls('integration.backup_job');
GRANT SELECT, INSERT, UPDATE, DELETE ON integration.backup_job TO agro_app;

CREATE TABLE integration.restore_verification (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  backup_id    uuid NOT NULL,
  status       text NOT NULL CHECK (status IN ('PASSED','FAILED')),
  checks       jsonb NOT NULL,                             -- each check with its result: file present, checksum, decrypts, row counts equal the manifest
  drift        jsonb,                                      -- tables whose live row count differs from the backup (information, not a failure)
  duration_ms  integer,
  verified_by  uuid,
  verified_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, backup_id) REFERENCES integration.backup_job (tenant_id, id)
);
SELECT shared.apply_tenant_rls('integration.restore_verification');
GRANT SELECT, INSERT ON integration.restore_verification TO agro_app;
CREATE TRIGGER restore_verification_no_update BEFORE UPDATE OR DELETE ON integration.restore_verification FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

CREATE TABLE integration.dr_exercise (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  scenario        text NOT NULL CHECK (scenario IN ('DATABASE_LOSS','REGION_OUTAGE','CORRUPTION','RANSOMWARE','ACCIDENTAL_DELETE','PROVIDER_OUTAGE')),
  title           text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 150),
  planned_for     date NOT NULL,
  status          text NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','COMPLETED','CANCELLED')),
  rto_target_min  integer NOT NULL CHECK (rto_target_min BETWEEN 1 AND 10080),    -- time allowed to be back in service
  rpo_target_min  integer NOT NULL CHECK (rpo_target_min BETWEEN 0 AND 10080),    -- data that may be lost
  rto_actual_min  integer CHECK (rto_actual_min IS NULL OR rto_actual_min >= 0),
  rpo_actual_min  integer CHECK (rpo_actual_min IS NULL OR rpo_actual_min >= 0),
  passed          boolean,
  backup_id       uuid,                                    -- the backup the exercise restored from, when there was one
  findings        text,
  actions         jsonb NOT NULL DEFAULT '[]'::jsonb,      -- [{ "text": "...", "owner": "...", "due": "2026-12-01", "done": false }]
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_by    uuid,
  completed_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK ((status = 'COMPLETED') = (passed IS NOT NULL AND rto_actual_min IS NOT NULL AND rpo_actual_min IS NOT NULL))
);
SELECT shared.apply_tenant_rls('integration.dr_exercise');
GRANT SELECT, INSERT, UPDATE ON integration.dr_exercise TO agro_app;

-- ---- Retention and deletion (UC-405) -----------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE integration.retention_policy (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  data_class   text NOT NULL CHECK (data_class IN ('JOB_RUN','WEBHOOK_DELIVERY','IDEMPOTENCY','SERVICE_SAMPLE','INTEGRITY_RUN','API_USAGE','BACKUP_JOB')),
  retain_days  integer NOT NULL CHECK (retain_days BETWEEN 1 AND 3650),
  legal_hold   boolean NOT NULL DEFAULT false,             -- while true nothing of the class is deleted
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, data_class)
);
SELECT shared.apply_tenant_rls('integration.retention_policy');
GRANT SELECT, INSERT, UPDATE ON integration.retention_policy TO agro_app;

-- A request to erase a person's data. Two people: one asks, another decides. Execution is the owning module's own anonymisation; accounting records are never deleted.
CREATE TABLE integration.deletion_request (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  subject_type  text NOT NULL CHECK (subject_type IN ('CUSTOMER')),
  subject_id    uuid NOT NULL,
  reason        text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 500),
  status        text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','APPROVED','REJECTED','EXECUTED','BLOCKED')),
  blocked_by    text,                                      -- why it cannot run: LEGAL_HOLD, OPEN_BALANCE, ...
  requested_by  uuid NOT NULL,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  executed_at   timestamptz,
  result        jsonb,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX deletion_request_open ON integration.deletion_request (tenant_id, subject_type, subject_id) WHERE status IN ('REQUESTED','APPROVED');
SELECT shared.apply_tenant_rls('integration.deletion_request');
GRANT SELECT, INSERT, UPDATE ON integration.deletion_request TO agro_app;

-- The idempotency table (shared schema) is cleaned by the retention job and read by the key-management screens (UC-397).
GRANT DELETE ON shared.idempotency_record TO agro_app;

-- ---- Permissions -------------------------------------------------------------------------------------------------------------------------------------------------------------------------
INSERT INTO identity.permission (code, module, description) VALUES
  ('integration.job.view',        'integration', 'See the scheduled jobs and their run history (UC-278)'),
  ('integration.job.manage',      'integration', 'Switch a scheduled job off, change how often it runs, run it now (UC-278)'),
  ('integration.apikey.manage',   'integration', 'Create, list and revoke API keys for the public API (UC-272)'),
  ('integration.webhook.manage',  'integration', 'Create, pause, rotate and replay outbound webhooks (UC-273)'),
  ('integration.health.view',     'integration', 'See service health, SLOs, integrity findings and API usage (UC-278, 400, 406, 407)'),
  ('integration.health.manage',   'integration', 'Set SLO targets and rate limits, run integrity checks, close findings (UC-400, 406, 407)'),
  ('integration.backup.manage',   'integration', 'Run and verify backups, plan and record disaster-recovery exercises (UC-276, 401, 402)'),
  ('integration.retention.manage','integration', 'Set retention periods and legal holds, request and decide data deletion (UC-405)'),
  ('integration.idempotency.view','integration', 'See idempotency keys that are stuck or replayed (UC-397)')
ON CONFLICT DO NOTHING;

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','integration.job.view'),('franchise_admin','integration.job.manage'),('franchise_admin','integration.apikey.manage'),('franchise_admin','integration.webhook.manage'),
    ('franchise_admin','integration.health.view'),('franchise_admin','integration.health.manage'),('franchise_admin','integration.backup.manage'),('franchise_admin','integration.retention.manage'),
    ('franchise_admin','integration.idempotency.view'),
    ('branch_manager','integration.health.view'),
    ('accountant','integration.health.view')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
