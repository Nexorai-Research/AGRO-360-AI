-- 0068 M16 slice 2 (ADR 0020): offline work and sync. Additive only. A device keeps its work in a local journal and sends it as operations; the server applies each one ONCE through the owning module's
-- own command (idempotent on the device's operation id), and anything that cannot be applied becomes a conflict a person resolves. Nothing is last-write-wins for money or stock.

CREATE TABLE integration.sync_device (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  device_id       text NOT NULL CHECK (device_id ~ '^[A-Za-z0-9._:-]{8,64}$'),   -- the device's own id (the registered device id, M02 UC-398, or a browser install id)
  user_id         uuid,
  branch_id       uuid,
  platform        text,
  app_version     text,
  first_seen_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  last_push_at    timestamptz,
  last_pull_at    timestamptz,
  pending_reported integer NOT NULL DEFAULT 0 CHECK (pending_reported >= 0),     -- operations the device says it still holds
  oldest_pending_at timestamptz,                                                  -- the age of the oldest of them, as the device reports it
  PRIMARY KEY (tenant_id, device_id)
);
SELECT shared.apply_tenant_rls('integration.sync_device');
GRANT SELECT, INSERT, UPDATE ON integration.sync_device TO agro_app;

-- The inbox: every operation a device ever sent, once. (tenant, device, client op id) is unique, so a resend after a lost answer is recognised and gets the stored answer.
CREATE TABLE integration.sync_op (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL,
  device_id         text NOT NULL,
  client_op_id      text NOT NULL CHECK (client_op_id ~ '^[A-Za-z0-9._:-]{16,128}$'),
  seq               bigint NOT NULL CHECK (seq >= 0),
  kind              text NOT NULL,
  payload           jsonb NOT NULL,
  payload_hash      text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  client_created_at timestamptz NOT NULL,
  status            text NOT NULL CHECK (status IN ('APPLIED','CONFLICT','REJECTED','DISCARDED')),
  result            jsonb,
  error_code        text,
  error_message     text,
  received_by       uuid,
  received_at       timestamptz NOT NULL DEFAULT now(),
  applied_at        timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, device_id, client_op_id)
);
CREATE INDEX sync_op_device ON integration.sync_op (tenant_id, device_id, seq);
CREATE INDEX sync_op_open ON integration.sync_op (tenant_id, received_at) WHERE status IN ('CONFLICT','REJECTED');
SELECT shared.apply_tenant_rls('integration.sync_op');
GRANT SELECT, INSERT, UPDATE ON integration.sync_op TO agro_app;

CREATE TABLE integration.sync_conflict (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  op_id        uuid NOT NULL,
  kind         text NOT NULL,
  code         text NOT NULL,                              -- STOCK_INSUFFICIENT, PERIOD_LOCKED, DUPLICATE, ...
  policy       text NOT NULL CHECK (policy IN ('MANUAL_REVIEW','SERVER_WINS','REJECT')),
  detail       jsonb,
  status       text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED')),
  resolution   text CHECK (resolution IN ('RETRIED','DISCARDED')),
  resolved_by  uuid,
  resolved_at  timestamptz,
  note         text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, op_id) REFERENCES integration.sync_op (tenant_id, id),
  CHECK ((status = 'OPEN') = (resolution IS NULL))
);
CREATE UNIQUE INDEX sync_conflict_open ON integration.sync_conflict (tenant_id, op_id) WHERE status = 'OPEN';
SELECT shared.apply_tenant_rls('integration.sync_conflict');
GRANT SELECT, INSERT, UPDATE ON integration.sync_conflict TO agro_app;

-- One row per franchise: the oldest app version the server still talks to (UC-408), the newest it knows, and how long a device may work offline on a signed grant (UC-392).
CREATE TABLE integration.sync_setting (
  tenant_id          uuid PRIMARY KEY REFERENCES platform.tenant(id),
  min_app_version    text NOT NULL DEFAULT '0.0.0' CHECK (min_app_version ~ '^\d+\.\d+\.\d+$'),
  offline_grace_hours integer NOT NULL DEFAULT 72 CHECK (offline_grace_hours BETWEEN 1 AND 720),
  max_batch          integer NOT NULL DEFAULT 100 CHECK (max_batch BETWEEN 1 AND 500),
  version            integer NOT NULL DEFAULT 2,
  updated_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
SELECT shared.apply_tenant_rls('integration.sync_setting');
GRANT SELECT, INSERT, UPDATE ON integration.sync_setting TO agro_app;

-- Signed application releases (UC-410). Platform-wide, so no tenant_id: every franchise reads them, only the platform operator writes. The signature is Ed25519 over the manifest; the device
-- holds the public key and installs nothing whose signature or checksum does not match.
CREATE TABLE integration.app_release (
  id           uuid PRIMARY KEY,
  platform     text NOT NULL CHECK (platform IN ('WEB','ANDROID','IOS','POS_TERMINAL','DESKTOP')),
  version      text NOT NULL CHECK (version ~ '^\d+\.\d+\.\d+$'),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  url          text NOT NULL CHECK (url ~ '^https://' AND length(url) <= 500),
  notes        text,
  min_server   text,
  manifest     text NOT NULL,                                -- the exact text that was signed
  signature    text NOT NULL,                                -- base64 Ed25519
  status       text NOT NULL DEFAULT 'PUBLISHED' CHECK (status IN ('PUBLISHED','WITHDRAWN')),
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, version)
);
GRANT SELECT ON integration.app_release TO agro_app;
GRANT SELECT, INSERT, UPDATE ON integration.app_release TO agro_platform;
GRANT USAGE ON SCHEMA integration TO agro_platform;

INSERT INTO identity.permission (code, module, description) VALUES
  ('integration.sync.use',    'integration', 'Work offline on a device and sync it: send operations, fetch changes, get an offline grant (UC-274, 391, 392, 394)'),
  ('integration.sync.manage', 'integration', 'See sync health, resolve or discard conflicts, set the minimum app version and offline grace (UC-395, 396, 408, 409)')
ON CONFLICT DO NOTHING;
INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','integration.sync.use'),('franchise_admin','integration.sync.manage'),
    ('branch_manager','integration.sync.use'),('branch_manager','integration.sync.manage'),
    ('cashier','integration.sync.use'),('inventory_keeper','integration.sync.use'),('field_officer','integration.sync.use')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
