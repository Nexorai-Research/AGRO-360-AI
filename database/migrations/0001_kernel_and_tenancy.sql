-- 0001 Kernel & tenancy. Design refs: SAD V3.0 §7, ADR-A1 (pooled tenancy + RLS), D2702 §1, D2711 AB-01/02.
CREATE SCHEMA IF NOT EXISTS shared;
CREATE SCHEMA IF NOT EXISTS platform;
CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS org;
CREATE SCHEMA IF NOT EXISTS catalogue;
CREATE SCHEMA IF NOT EXISTS inventory;
CREATE SCHEMA IF NOT EXISTS sales;
CREATE SCHEMA IF NOT EXISTS finance;

-- Application role: never superuser, never BYPASSRLS. (Dev password is set by infra/docker/initdb or the test helper.)
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'agro_app') THEN
    CREATE ROLE agro_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA shared, platform, identity, org, catalogue, inventory, sales, finance TO agro_app;

-- Tenant context: set per transaction with SET LOCAL / set_config(..., true). Unset => NULL => no rows (never "all rows").
CREATE FUNCTION shared.current_tenant() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

-- Enable + FORCE row-level security with the standard tenant policy on a table that has tenant_id.
CREATE FUNCTION shared.apply_tenant_rls(tbl regclass) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('CREATE POLICY tenant_isolation ON %s USING (tenant_id = shared.current_tenant()) WITH CHECK (tenant_id = shared.current_tenant())', tbl);
END $$;

-- Ledgers and audit are append-only (INV-02, INV-03). Defence in depth: privileges are also revoked from the app role.
CREATE FUNCTION shared.deny_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_RECORD: % on %.% is not allowed', TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME;
END $$;

CREATE TABLE platform.tenant (
  id          uuid PRIMARY KEY,
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  status      text NOT NULL CHECK (status IN ('DRAFT','ACTIVE','SUSPENDED','TERMINATED')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE platform.tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON platform.tenant USING (id = shared.current_tenant());
GRANT SELECT ON platform.tenant TO agro_app;

-- Transactional outbox (SAD §8.5): written in the business transaction, relayed after commit.
CREATE TABLE shared.outbox_message (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL,
  aggregate_type    text NOT NULL,
  aggregate_id      uuid NOT NULL,
  aggregate_version int  NOT NULL DEFAULT 1,
  event_type        text NOT NULL,
  schema_version    int  NOT NULL DEFAULT 1,
  ordering_key      text NOT NULL,
  correlation_id    text,
  payload           jsonb NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  published_at      timestamptz,
  attempts          int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX outbox_unpublished ON shared.outbox_message (created_at) WHERE published_at IS NULL;
SELECT shared.apply_tenant_rls('shared.outbox_message');
GRANT SELECT, INSERT, UPDATE ON shared.outbox_message TO agro_app;

-- Idempotency (INV-06): the unique key lives in the same transaction as the business effects.
CREATE TABLE shared.idempotency_record (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  scope         text NOT NULL,
  key           text NOT NULL,
  request_hash  text NOT NULL,
  status        text NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED')),
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, scope, key)
);
SELECT shared.apply_tenant_rls('shared.idempotency_record');
GRANT SELECT, INSERT, UPDATE ON shared.idempotency_record TO agro_app;

CREATE TABLE shared.processed_event (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  consumer   text NOT NULL,
  event_id   uuid NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, consumer, event_id)
);
SELECT shared.apply_tenant_rls('shared.processed_event');
GRANT SELECT, INSERT ON shared.processed_event TO agro_app;

-- Audit: append-only; content hash per row (hash chaining is scheduled with the finance audit slice).
CREATE TABLE shared.audit_event (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  actor_id        uuid,
  action          text NOT NULL,
  target_type     text NOT NULL,
  target_id       uuid,
  outcome         text NOT NULL DEFAULT 'SUCCESS',
  correlation_id  text,
  detail          jsonb,
  at              timestamptz NOT NULL DEFAULT now(),
  row_hash        bytea,
  PRIMARY KEY (tenant_id, id)
);
CREATE FUNCTION shared.audit_hash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.row_hash := sha256(convert_to(
    coalesce(NEW.tenant_id::text,'') || '|' || NEW.id::text || '|' || coalesce(NEW.actor_id::text,'') || '|' || NEW.action || '|' ||
    NEW.target_type || '|' || coalesce(NEW.target_id::text,'') || '|' || NEW.outcome || '|' || coalesce(NEW.detail::text,'') || '|' || NEW.at::text, 'UTF8'));
  RETURN NEW;
END $$;
CREATE TRIGGER audit_hash BEFORE INSERT ON shared.audit_event FOR EACH ROW EXECUTE FUNCTION shared.audit_hash();
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON shared.audit_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('shared.audit_event');
GRANT SELECT, INSERT ON shared.audit_event TO agro_app;
