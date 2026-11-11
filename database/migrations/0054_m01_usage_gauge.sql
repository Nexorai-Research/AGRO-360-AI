-- 0054 M01 franchise health figures (UC-006): the platform operator cannot read tenant tables (privilege boundary), so a franchise-side job records a small snapshot of
-- branch count, user count, last activity and storage into platform.usage_gauge; the franchise detail reads only that snapshot.
CREATE TABLE platform.usage_gauge (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  metric      text NOT NULL CHECK (metric IN ('branch_count','user_count','last_activity_at','storage_bytes')),
  value_num   bigint CHECK (value_num IS NULL OR value_num >= 0),
  value_ts    timestamptz,
  measured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, metric)
);
SELECT shared.apply_tenant_rls('platform.usage_gauge');
SELECT platform.apply_platform_access('platform.usage_gauge');
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.usage_gauge TO agro_app;
GRANT SELECT ON platform.usage_gauge TO agro_platform;
