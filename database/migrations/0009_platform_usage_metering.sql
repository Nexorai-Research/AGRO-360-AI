-- 0009 M01 usage metering (UC-423) and the storage behind the limit guard (UC-012). Doc 21 §4: events carry tenant, metric, quantity, stable idempotency key;
-- usage is corrected by compensating events, never overwritten. The counter is a rebuildable projection of the events.
CREATE TABLE platform.usage_event (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  metric      text NOT NULL CHECK (metric ~ '^limit\.[a-z0-9_]+$'),
  period      date NOT NULL,
  quantity    bigint NOT NULL CHECK (quantity <> 0),
  event_key   text NOT NULL CHECK (length(event_key) BETWEEN 8 AND 128),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, metric, event_key)
);
CREATE TABLE platform.usage_counter (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  metric    text NOT NULL CHECK (metric ~ '^limit\.[a-z0-9_]+$'),
  period    date NOT NULL,
  quantity  bigint NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  PRIMARY KEY (tenant_id, metric, period)
);
CREATE TRIGGER usage_event_immutable BEFORE UPDATE OR DELETE ON platform.usage_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('platform.usage_event');
SELECT shared.apply_tenant_rls('platform.usage_counter');
SELECT platform.apply_platform_access('platform.usage_event');
SELECT platform.apply_platform_access('platform.usage_counter');
-- Tenant-side modules record their own usage inside their unit of work; RLS pins every row to the current tenant.
GRANT SELECT, INSERT ON platform.usage_event TO agro_app;
GRANT SELECT, INSERT ON platform.usage_counter TO agro_app;
GRANT UPDATE (quantity) ON platform.usage_counter TO agro_app;
GRANT SELECT ON platform.usage_event, platform.usage_counter TO agro_platform;
