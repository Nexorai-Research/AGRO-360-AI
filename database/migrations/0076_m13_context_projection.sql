-- 0076 M13 business context projection (Prompt 12): the current-state read model behind the Business Context Engine.
-- One row per franchise and context kind holds the last aggregate the OWNING module's read port returned, so a context read does not recompute it and its real age and lag can be shown.
-- It is derived data, never a source of truth: it is rebuilt from the owners' records, it can be thrown away, and nothing reads it for a consequential action.
--   projected_at       when the aggregate was read from the owner (what the data reflects)
--   source_event_id    the newest outbox event the franchise had when the read started (uuidv7: ordered by time); events after it are "not yet reflected" (the lag)
--   status             OK | FAILED (will be retried) | QUARANTINED (failed too often; only an explicit rebuild retries it)
-- Additive: no existing table is touched.
CREATE TABLE reporting.context_projection (
  tenant_id          uuid NOT NULL REFERENCES platform.tenant(id),
  kind               text NOT NULL CHECK (kind IN ('finance.position','finance.payables','finance.reconciliation','tax.summary','compliance.alerts','payroll.outlook','comms.delivery')),
  status             text NOT NULL DEFAULT 'OK' CHECK (status IN ('OK','FAILED','QUARANTINED')),
  data               jsonb,
  projected_at       timestamptz,
  source_event_id    uuid,
  source_event_at    timestamptz,
  projection_version integer NOT NULL CHECK (projection_version >= 1),
  failure_count      integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  last_error         text CHECK (last_error IS NULL OR length(last_error) <= 120),   -- an error class name only, never a message or a value
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind),
  CONSTRAINT context_projection_ok_has_data CHECK (status <> 'OK' OR (data IS NOT NULL AND projected_at IS NOT NULL))
);
SELECT shared.apply_tenant_rls('reporting.context_projection');
GRANT SELECT, INSERT, UPDATE ON reporting.context_projection TO agro_app;
