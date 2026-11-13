-- 0070 M16: finishing the partial use cases. Additive only.
--  UC-406  rate limiting that holds across several API instances (counters in the database, not in each process)
--  UC-278  alerts that reach a person, and the platform operator's status view and backup reports (UC-276)
--  UC-271  the branch a payment belongs to, so a captured payment can post its receipt

-- ---- UC-406: one counter per key and minute, shared by every API instance -------------------------------------------------------------------------------------------
CREATE TABLE integration.rate_window (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  key_id    uuid NOT NULL,
  bucket    timestamptz NOT NULL,                     -- start of the minute
  n         integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, key_id, bucket)
);
SELECT shared.apply_tenant_rls('integration.rate_window');
GRANT SELECT, INSERT, UPDATE, DELETE ON integration.rate_window TO agro_app;

-- ---- UC-278: alerts --------------------------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE integration.alert (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('SLO_BREACHED','INTEGRITY_CRITICAL','BACKUP_FAILED','BACKUP_LATE','WEBHOOK_DISABLED','JOB_FAILING','CONNECTOR_CIRCUIT','SYNC_CONFLICTS','DR_OVERDUE')),
  subject     text NOT NULL,                           -- what it is about, e.g. the service or the connection; one open alert per kind and subject
  message     text NOT NULL,
  severity    text NOT NULL DEFAULT 'WARNING' CHECK (severity IN ('CRITICAL','WARNING')),
  status      text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
  occurrences integer NOT NULL DEFAULT 1,
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  acknowledged_by uuid,
  resolved_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX alert_open ON integration.alert (tenant_id, kind, subject) WHERE status <> 'RESOLVED';
SELECT shared.apply_tenant_rls('integration.alert');
GRANT SELECT, INSERT, UPDATE, DELETE ON integration.alert TO agro_app;

-- ---- UC-276 / UC-278: the platform operator's view. No tenant column: these describe the platform, not a franchise. -------------------------------------------------
CREATE TABLE integration.infra_backup_report (
  id          uuid PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('FULL','DIFF','WAL')),
  ok          boolean NOT NULL,
  size_bytes  bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  detail      text,
  reported_by uuid NOT NULL,
  reported_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX infra_backup_recent ON integration.infra_backup_report (kind, reported_at DESC);
GRANT SELECT, INSERT, DELETE ON integration.infra_backup_report TO agro_platform;

-- Counts across all franchises for the platform operator, without giving that connection any franchise table: a function that runs with the owner's rights and returns only numbers.
CREATE FUNCTION integration.platform_status() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, integration, shared, platform AS $$
  SELECT jsonb_build_object(
    'franchises', (SELECT jsonb_build_object('active', count(*) FILTER (WHERE status = 'ACTIVE'), 'suspended', count(*) FILTER (WHERE status = 'SUSPENDED')) FROM platform.tenant),
    'jobsFailed24h', (SELECT count(*) FROM integration.job_run WHERE status = 'FAILED' AND started_at > now() - interval '24 hours'),
    'franchisesWithFailingJobs', (SELECT count(DISTINCT tenant_id) FROM integration.job_run WHERE status = 'FAILED' AND started_at > now() - interval '24 hours'),
    'openCriticalFindings', (SELECT count(*) FROM integration.integrity_finding WHERE status <> 'RESOLVED' AND severity = 'CRITICAL'),
    'franchisesWithCriticalFindings', (SELECT count(DISTINCT tenant_id) FROM integration.integrity_finding WHERE status <> 'RESOLVED' AND severity = 'CRITICAL'),
    'deadWebhooks24h', (SELECT count(*) FROM integration.webhook_delivery WHERE status = 'DEAD' AND last_attempt_at > now() - interval '24 hours'),
    'outboxWaiting', (SELECT count(*) FROM shared.outbox_message WHERE published_at IS NULL),
    'outboxOldestSeconds', (SELECT coalesce(extract(epoch FROM now() - min(created_at)), 0)::bigint FROM shared.outbox_message WHERE published_at IS NULL),
    'openAlerts', (SELECT jsonb_build_object('critical', count(*) FILTER (WHERE severity = 'CRITICAL'), 'warning', count(*) FILTER (WHERE severity = 'WARNING')) FROM integration.alert WHERE status = 'OPEN'),
    'franchiseBackupsFailed24h', (SELECT count(*) FROM integration.backup_job WHERE status = 'FAILED' AND started_at > now() - interval '24 hours'),
    'franchisesWithoutRecentBackup', (SELECT count(*) FROM platform.tenant t WHERE t.status = 'ACTIVE' AND EXISTS (SELECT 1 FROM integration.backup_job b WHERE b.tenant_id = t.id)
        AND NOT EXISTS (SELECT 1 FROM integration.backup_job b WHERE b.tenant_id = t.id AND b.status = 'COMPLETED' AND b.finished_at > now() - interval '36 hours'))
  )
$$;
REVOKE ALL ON FUNCTION integration.platform_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION integration.platform_status() TO agro_platform;

-- ---- UC-271 ------------------------------------------------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE integration.payment_intent ADD COLUMN branch_id uuid;
