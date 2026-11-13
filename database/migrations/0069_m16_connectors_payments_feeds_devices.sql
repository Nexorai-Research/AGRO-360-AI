-- 0069 M16 slice 3 (ADR 0021): connector framework, payments, inbound catalogue feeds, operator-assisted tasks, the import wizard and devices. Additive only.
-- Principles of D3401: every outside system sits behind an adapter; credentials are references, never values; unknown outcomes are recorded as unknown and reconciled; an inbound
-- message is verified, deduplicated and acknowledged before it is processed.

-- ---- connector framework ----------------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE integration.connection (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL,
  connector_key     text NOT NULL CHECK (connector_key ~ '^[a-z][a-z0-9_.-]{2,60}$'),
  name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  environment       text NOT NULL DEFAULT 'SANDBOX' CHECK (environment IN ('SANDBOX','PRODUCTION')),
  status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PAUSED','DISABLED')),
  config            jsonb NOT NULL DEFAULT '{}'::jsonb,                 -- non-secret settings only (endpoint host, merchant id, mapping choices)
  credential_ref    text CHECK (credential_ref IS NULL OR credential_ref ~ '^[a-z][a-z0-9_.:/-]{2,120}$'),   -- WHERE the secret lives (vault path, environment variable name); never the secret
  enabled_ops       text[] NOT NULL DEFAULT '{}',
  failure_streak    integer NOT NULL DEFAULT 0,
  circuit_open_until timestamptz,                                       -- the circuit breaker: no calls until this time after repeated failures
  last_success_at   timestamptz,
  last_failure_at   timestamptz,
  webhook_secret_version integer NOT NULL DEFAULT 1,
  version           integer NOT NULL DEFAULT 1,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);
SELECT shared.apply_tenant_rls('integration.connection');
GRANT SELECT, INSERT, UPDATE ON integration.connection TO agro_app;

-- One row per call. (connection, operation, idempotency key) is unique, so a repeated call returns the stored outcome instead of calling the provider twice.
CREATE TABLE integration.connector_run (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  connection_id   uuid NOT NULL,
  operation       text NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  provider_ref    text,                                               -- deterministic reference sent to the provider (so a retry is recognised there too)
  status          text NOT NULL CHECK (status IN ('RUNNING','SUCCEEDED','FAILED','UNKNOWN','DEAD')),
  attempts        integer NOT NULL DEFAULT 0,
  error_code      text,
  error_message   text,
  result          jsonb,
  correlation_id  text,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  duration_ms     integer,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, connection_id, operation, idempotency_key),
  FOREIGN KEY (tenant_id, connection_id) REFERENCES integration.connection (tenant_id, id)
);
CREATE INDEX connector_run_recent ON integration.connector_run (tenant_id, connection_id, started_at DESC);
CREATE INDEX connector_run_open ON integration.connector_run (tenant_id, status) WHERE status IN ('UNKNOWN','DEAD');
SELECT shared.apply_tenant_rls('integration.connector_run');
GRANT SELECT, INSERT, UPDATE, DELETE ON integration.connector_run TO agro_app;

-- Platform-wide: a connector version is listed for franchises only after it passed the standard contract suite (D3401 s2, UC-425). Written by the platform connection.
CREATE TABLE integration.connector_certification (
  connector_key text NOT NULL,
  version       text NOT NULL CHECK (version ~ '^\d+\.\d+\.\d+$'),
  passed        boolean NOT NULL,
  report        jsonb NOT NULL,
  certified_by  uuid NOT NULL,
  certified_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connector_key, version, certified_at)
);
GRANT SELECT ON integration.connector_certification TO agro_app;
GRANT SELECT, INSERT ON integration.connector_certification TO agro_platform;

CREATE TABLE integration.inbound_event (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL,
  connection_id     uuid NOT NULL,
  provider_event_id text NOT NULL CHECK (length(provider_event_id) BETWEEN 1 AND 200),
  event_type        text NOT NULL,
  payload           jsonb NOT NULL,
  status            text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED','PROCESSED','QUARANTINED')),
  error             text,
  received_at       timestamptz NOT NULL DEFAULT now(),
  processed_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, connection_id, provider_event_id),
  FOREIGN KEY (tenant_id, connection_id) REFERENCES integration.connection (tenant_id, id)
);
CREATE INDEX inbound_event_open ON integration.inbound_event (tenant_id, received_at) WHERE status = 'RECEIVED';
SELECT shared.apply_tenant_rls('integration.inbound_event');
GRANT SELECT, INSERT, UPDATE, DELETE ON integration.inbound_event TO agro_app;

-- ---- payments (UC-271, D3402) -----------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE integration.payment_intent (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  connection_id   uuid,                                               -- null = a static UPI QR with manual confirmation (no gateway)
  reference       text NOT NULL CHECK (reference ~ '^[A-Za-z0-9._:-]{8,64}$'),   -- ours; sent to the provider as the idempotent reference
  amount          numeric(19,2) NOT NULL CHECK (amount > 0),
  currency        text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  method          text NOT NULL CHECK (method IN ('UPI','CARD','WALLET','NETBANKING','UPI_QR_MANUAL')),
  purpose         text NOT NULL CHECK (purpose IN ('INVOICE','CUSTOMER_DUES','ADVANCE')),
  source_type     text,
  source_id       uuid,
  customer_id     uuid,
  status          text NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED','PENDING','CAPTURED','FAILED','UNKNOWN','EXPIRED','CANCELLED')),
  provider_ref    text,
  pay_url         text,
  captured_amount numeric(19,2),
  refunded_amount numeric(19,2) NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0),
  fee             numeric(19,2),
  captured_at     timestamptz,
  expires_at      timestamptz,
  failure_reason  text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, reference),
  CHECK (refunded_amount <= coalesce(captured_amount, 0)),
  FOREIGN KEY (tenant_id, connection_id) REFERENCES integration.connection (tenant_id, id)
);
CREATE INDEX payment_intent_status ON integration.payment_intent (tenant_id, status, created_at DESC);
SELECT shared.apply_tenant_rls('integration.payment_intent');
GRANT SELECT, INSERT, UPDATE ON integration.payment_intent TO agro_app;

CREATE TABLE integration.payment_refund (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  intent_id    uuid NOT NULL,
  amount       numeric(19,2) NOT NULL CHECK (amount > 0),
  reason       text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 300),
  status       text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','APPROVED','COMPLETED','FAILED','REJECTED')),
  provider_ref text,
  requested_by uuid NOT NULL,
  decided_by   uuid,
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, intent_id) REFERENCES integration.payment_intent (tenant_id, id)
);
SELECT shared.apply_tenant_rls('integration.payment_refund');
GRANT SELECT, INSERT, UPDATE ON integration.payment_refund TO agro_app;

CREATE TABLE integration.settlement_line (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  connection_id  uuid NOT NULL,
  provider_ref   text NOT NULL,
  amount         numeric(19,2) NOT NULL,
  fee            numeric(19,2) NOT NULL DEFAULT 0,
  tax_on_fee     numeric(19,2) NOT NULL DEFAULT 0,
  net            numeric(19,2) NOT NULL,
  payout_date    date NOT NULL,
  bank_reference text,
  match_status   text NOT NULL DEFAULT 'UNMATCHED' CHECK (match_status IN ('UNMATCHED','MATCHED','MISSING_IN_SYSTEM','AMOUNT_MISMATCH','FEE_DIFFERENCE')),
  intent_id      uuid,
  note           text,
  resolved_by    uuid,
  resolved_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, connection_id, provider_ref),
  FOREIGN KEY (tenant_id, connection_id) REFERENCES integration.connection (tenant_id, id)
);
SELECT shared.apply_tenant_rls('integration.settlement_line');
GRANT SELECT, INSERT, UPDATE ON integration.settlement_line TO agro_app;

-- ---- inbound catalogue feeds (UC-412, UC-419, D3405 s6): proposed changes, never applied by themselves ------------------------------------------------------------------
CREATE TABLE integration.feed_batch (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  source       text NOT NULL CHECK (length(btrim(source)) BETWEEN 2 AND 120),    -- the manufacturer or supplier
  kind         text NOT NULL CHECK (kind IN ('PRODUCT','PRICE')),
  status       text NOT NULL DEFAULT 'STAGED' CHECK (status IN ('STAGED','CLOSED')),
  item_count   integer NOT NULL DEFAULT 0,
  created_by   uuid,                                                     -- null when a connector staged it
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT shared.apply_tenant_rls('integration.feed_batch');
GRANT SELECT, INSERT, UPDATE ON integration.feed_batch TO agro_app;

CREATE TABLE integration.feed_item (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  batch_id     uuid NOT NULL,
  external_ref text NOT NULL,
  payload      jsonb NOT NULL,
  match_kind   text NOT NULL CHECK (match_kind IN ('BARCODE','CODE','NAME','NEW','AMBIGUOUS')),
  sku_id       uuid,
  diff         jsonb NOT NULL DEFAULT '{}'::jsonb,                      -- { field: { from, to } } for a matched product
  regulated    boolean NOT NULL DEFAULT false,                          -- touches a regulated attribute: needs compliance review (D3103)
  status       text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','APPLIED','FAILED')),
  decided_by   uuid,
  decided_at   timestamptz,
  note         text,
  result       jsonb,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, batch_id, external_ref),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES integration.feed_batch (tenant_id, id)
);
CREATE INDEX feed_item_pending ON integration.feed_item (tenant_id, batch_id) WHERE status = 'PENDING';
SELECT shared.apply_tenant_rls('integration.feed_item');
GRANT SELECT, INSERT, UPDATE ON integration.feed_item TO agro_app;

-- ---- operator-assisted tasks (UC-417): a portal with no API is a checklist a person works through, with evidence ----------------------------------------------------------
CREATE TABLE integration.assisted_task (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  portal        text NOT NULL CHECK (length(btrim(portal)) BETWEEN 2 AND 80),
  title         text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 150),
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,                     -- the data to enter or the file to upload
  checklist     jsonb NOT NULL DEFAULT '[]'::jsonb,                     -- [{ "text": "...", "done": false }]
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','DONE','CANCELLED')),
  due_on        date,
  assigned_to   uuid,
  evidence_ref  text,                                                    -- the acknowledgement number or file reference from the portal
  created_by    uuid,                                                    -- null when a connector created it
  created_at    timestamptz NOT NULL DEFAULT now(),
  completed_by  uuid,
  completed_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK ((status = 'DONE') = (completed_at IS NOT NULL AND evidence_ref IS NOT NULL))
);
SELECT shared.apply_tenant_rls('integration.assisted_task');
GRANT SELECT, INSERT, UPDATE ON integration.assisted_task TO agro_app;

-- ---- import wizard (UC-277, Doc 24) ----------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE integration.import_session (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  entity       text NOT NULL CHECK (entity ~ '^[a-z_]{3,40}$'),
  filename     text,
  status       text NOT NULL DEFAULT 'VALIDATED' CHECK (status IN ('VALIDATED','COMMITTED','FAILED','ABANDONED')),
  job_ref      text,                                                     -- the owning module's own import job id
  summary      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  committed_by uuid,
  committed_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
SELECT shared.apply_tenant_rls('integration.import_session');
GRANT SELECT, INSERT, UPDATE ON integration.import_session TO agro_app;

-- ---- devices (UC-G15, UC-G18, D3404) --------------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE integration.device_adapter (
  tenant_id          uuid NOT NULL REFERENCES platform.tenant(id),
  id                 uuid NOT NULL,
  branch_id          uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('SCALE','ESL_GATEWAY','LABEL_PRINTER','RECEIPT_PRINTER','BARCODE_SCANNER','RFID_READER','SENSOR')),
  name               text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  model              text,
  connection_type    text CHECK (connection_type IS NULL OR connection_type IN ('USB','SERIAL','BLUETOOTH','NETWORK','BROWSER')),
  counter            text,
  status             text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  legal_for_trade    boolean NOT NULL DEFAULT false,                     -- a scale used to sell by weight: needs a calibration certificate that is in date
  calibration_cert   text,
  calibration_due    date,
  key_hash           text CHECK (key_hash IS NULL OR key_hash ~ '^[0-9a-f]{64}$'),   -- the device's own credential; only the hash is kept
  last_heartbeat_at  timestamptz,
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id, name),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  CHECK (NOT legal_for_trade OR (calibration_cert IS NOT NULL AND calibration_due IS NOT NULL))
);
SELECT shared.apply_tenant_rls('integration.device_adapter');
GRANT SELECT, INSERT, UPDATE ON integration.device_adapter TO agro_app;

CREATE TABLE integration.scale_reading (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  device_id    uuid NOT NULL,
  sku_id       uuid,
  gross        numeric(18,6) NOT NULL CHECK (gross >= 0),
  tare         numeric(18,6) NOT NULL DEFAULT 0 CHECK (tare >= 0),
  net          numeric(18,6) NOT NULL CHECK (net > 0),
  unit         text NOT NULL CHECK (unit IN ('g','kg','mg','t','l','ml')),
  qty_base     numeric(18,6),                                            -- converted to the product's base unit, when a product was named
  stable       boolean NOT NULL,
  manual       boolean NOT NULL DEFAULT false,
  reason       text,
  captured_by  uuid,
  captured_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (NOT manual OR length(btrim(coalesce(reason, ''))) >= 5),
  FOREIGN KEY (tenant_id, device_id) REFERENCES integration.device_adapter (tenant_id, id)
);
CREATE INDEX scale_reading_recent ON integration.scale_reading (tenant_id, device_id, captured_at DESC);
SELECT shared.apply_tenant_rls('integration.scale_reading');
GRANT SELECT, INSERT ON integration.scale_reading TO agro_app;
CREATE TRIGGER scale_reading_no_update BEFORE UPDATE OR DELETE ON integration.scale_reading FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

CREATE TABLE integration.esl_label (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  device_id    uuid NOT NULL,                                            -- the ESL gateway
  label_code   text NOT NULL CHECK (length(btrim(label_code)) BETWEEN 2 AND 60),
  sku_id       uuid NOT NULL,
  branch_id    uuid NOT NULL,
  shown_price  numeric(19,2),                                            -- what the label last confirmed it shows
  wanted_price numeric(19,2),                                            -- what the price list says it should show
  status       text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SYNCED','FAILED','MISMATCH')),
  attempts     integer NOT NULL DEFAULT 0,
  last_error   text,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, device_id, label_code),
  FOREIGN KEY (tenant_id, device_id) REFERENCES integration.device_adapter (tenant_id, id)
);
SELECT shared.apply_tenant_rls('integration.esl_label');
GRANT SELECT, INSERT, UPDATE ON integration.esl_label TO agro_app;

-- ---- permissions -----------------------------------------------------------------------------------------------------------------------------------------------------------------
INSERT INTO identity.permission (code, module, description) VALUES
  ('integration.connector.manage', 'integration', 'Create, pause and test connections to outside systems; see their runs, dead letters and inbound events (UC-412, 425, D3401)'),
  ('integration.payment.use',      'integration', 'Create a payment request or UPI QR and see its status (UC-271)'),
  ('integration.payment.manage',   'integration', 'Approve refunds, import provider settlements and reconcile them (UC-271)'),
  ('integration.feed.manage',      'integration', 'Stage manufacturer catalogue feeds and approve or reject the proposed changes (UC-412, 419)'),
  ('integration.task.manage',      'integration', 'Create and work operator-assisted tasks for portals without an API (UC-417, 418)'),
  ('integration.import.manage',    'integration', 'Run the data import wizard (UC-277)'),
  ('integration.device.manage',    'integration', 'Register scales, label gateways and other devices; record calibration (UC-G15, G18)'),
  ('integration.device.use',       'integration', 'Take a weight reading from a scale and see shelf-label status (UC-G15, G18)')
ON CONFLICT DO NOTHING;
INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','integration.connector.manage'),('franchise_admin','integration.payment.use'),('franchise_admin','integration.payment.manage'),('franchise_admin','integration.feed.manage'),
    ('franchise_admin','integration.task.manage'),('franchise_admin','integration.import.manage'),('franchise_admin','integration.device.manage'),('franchise_admin','integration.device.use'),
    ('branch_manager','integration.payment.use'),('branch_manager','integration.device.manage'),('branch_manager','integration.device.use'),('branch_manager','integration.task.manage'),
    ('cashier','integration.payment.use'),('cashier','integration.device.use'),
    ('inventory_keeper','integration.device.use'),
    ('accountant','integration.payment.use'),('accountant','integration.payment.manage'),('accountant','integration.task.manage'),
    ('purchase_officer','integration.feed.manage')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
