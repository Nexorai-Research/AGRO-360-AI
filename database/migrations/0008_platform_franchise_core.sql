-- 0008 M01 Platform & Franchise core (Slice 1). Design refs: SAD V3.0 §7.1 (platform_admin audited path), Doc 25 §3, Doc 21 §1/§4, D3607, D2702 (platform.tenant),
-- UC-001..003, 005..008, 010, 011, 018, 422. Decisions: ADR 0003 (all marked PROPOSED until the owner records them).
--
-- Principles
--  * Platform staff reach cross-tenant data ONLY through the separate role agro_platform: NOBYPASSRLS, privileges only on platform.* (+ INSERT on the outbox).
--    agro_app is NOT widened. Every platform table is covered by an explicit `platform_access` policy for that role.
--  * Franchise id and code are immutable (trigger) and the code is unique case-insensitively (index).
--  * Plan versions are immutable once published; subscriptions, entitlement snapshots, overrides and platform audit are append-only.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'agro_platform') THEN
    CREATE ROLE agro_platform NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA platform, shared TO agro_platform;

-- ---------------------------------------------------------------------------------------------------------------------------------------------
-- Franchise identifier (UC-002): FR-000001 style, allocated from a database sequence. Gaps are possible (rolled-back creates) - gap policy is OD M01-OD-04/UC-002.
-- NOTE: lpad() truncates, so numbers >= 1,000,000 are formatted without padding instead.
CREATE SEQUENCE platform.franchise_no_seq AS bigint START 1;
CREATE FUNCTION platform.format_franchise_id(n bigint) RETURNS text LANGUAGE sql IMMUTABLE AS
$$ SELECT 'FR-' || CASE WHEN n < 1000000 THEN lpad(n::text, 6, '0') ELSE n::text END $$;
CREATE FUNCTION platform.next_franchise_id() RETURNS text LANGUAGE sql VOLATILE AS
$$ SELECT platform.format_franchise_id(nextval('platform.franchise_no_seq')) $$;
GRANT USAGE ON SEQUENCE platform.franchise_no_seq TO agro_platform;

-- ---------------------------------------------------------------------------------------------------------------------------------------------
-- platform.tenant becomes the franchise registry. Existing rows (dev seed, test fixtures) get a generated franchise_id.
ALTER TABLE platform.tenant
  ADD COLUMN franchise_id       text NOT NULL DEFAULT platform.next_franchise_id(),
  ADD COLUMN legal_name         text,
  ADD COLUMN business_type      text,
  ADD COLUMN address            text,
  ADD COLUMN state_code         text,
  ADD COLUMN gstin              text,
  ADD COLUMN version            integer NOT NULL DEFAULT 1,
  ADD COLUMN status_reason      text,
  ADD COLUMN status_changed_at  timestamptz,
  ADD COLUMN status_changed_by  uuid,
  ADD COLUMN created_by         uuid,
  ADD COLUMN updated_at         timestamptz NOT NULL DEFAULT now();

ALTER TABLE platform.tenant
  ADD CONSTRAINT tenant_franchise_id_key UNIQUE (franchise_id),
  ADD CONSTRAINT tenant_franchise_id_fmt CHECK (franchise_id ~ '^FR-[0-9]{6,}$'),
  ADD CONSTRAINT tenant_version_positive CHECK (version >= 1),
  ADD CONSTRAINT tenant_state_code_fmt CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$'),
  -- Structure only (15 chars); the check character is not verified here. State prefix must match the stated state (UC-001 §7).
  ADD CONSTRAINT tenant_gstin_fmt CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  ADD CONSTRAINT tenant_gstin_state_match CHECK (gstin IS NULL OR left(gstin, 2) = state_code),
  -- NOT VALID: a franchise suspended before this migration has no reason (the column did not exist); the rule applies to every new or changed row.
  ADD CONSTRAINT tenant_suspend_needs_reason CHECK (status <> 'SUSPENDED' OR length(btrim(coalesce(status_reason, ''))) >= 10) NOT VALID;
-- Case-insensitive uniqueness of the code (the original column constraint is case-sensitive). One franchise per GSTIN (field-specific conflict, UC-001 §3).
CREATE UNIQUE INDEX tenant_code_ci_key ON platform.tenant (lower(code));
CREATE UNIQUE INDEX tenant_gstin_key ON platform.tenant (gstin) WHERE gstin IS NOT NULL;
CREATE INDEX tenant_status_created ON platform.tenant (status, created_at DESC, id DESC);

-- Identity and lifecycle guard (defence in depth next to the application): ids/codes never change; only allowed status transitions.
CREATE FUNCTION platform.tenant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.code <> OLD.code OR NEW.franchise_id <> OLD.franchise_id THEN
    RAISE EXCEPTION 'IMMUTABLE_IDENTIFIER: franchise id and code cannot be changed';
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN
     (('DRAFT','ACTIVE'), ('ACTIVE','SUSPENDED'), ('SUSPENDED','ACTIVE'), ('ACTIVE','TERMINATED'), ('SUSPENDED','TERMINATED')) THEN
    RAISE EXCEPTION 'INVALID_TRANSITION: franchise status % -> % is not allowed', OLD.status, NEW.status;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_guard BEFORE UPDATE ON platform.tenant FOR EACH ROW EXECUTE FUNCTION platform.tenant_guard();

CREATE POLICY platform_access ON platform.tenant TO agro_platform USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON platform.tenant TO agro_platform;
-- Column-level UPDATE: id, code, franchise_id, created_* can never be written by the platform role.
GRANT UPDATE (name, legal_name, business_type, address, state_code, gstin, status, status_reason, status_changed_at, status_changed_by, version, updated_at)
  ON platform.tenant TO agro_platform;

-- Platform staff may emit tenant events (FranchiseCreated, ...) but never read or change them. The policy WITH CHECK still pins tenant_id to app.tenant_id.
GRANT INSERT ON shared.outbox_message TO agro_platform;

-- Helper: every platform table gets an explicit policy for agro_platform.
CREATE FUNCTION platform.apply_platform_access(tbl regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('CREATE POLICY platform_access ON %s TO agro_platform USING (true) WITH CHECK (true)', tbl);
END $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------
-- Franchise contact (UC-001): PII lives apart from the registry so masking is structural. Tenants (agro_app) have no grant on it.
CREATE TABLE platform.franchise_contact (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('PRIMARY_ADMIN')),
  full_name  text NOT NULL,
  mobile     text,
  email      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, kind),
  CONSTRAINT contact_mobile_fmt CHECK (mobile IS NULL OR mobile ~ '^[0-9]{10}$'),
  CONSTRAINT contact_email_fmt CHECK (email IS NULL OR (length(email) <= 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'))
);
SELECT shared.apply_tenant_rls('platform.franchise_contact');
SELECT platform.apply_platform_access('platform.franchise_contact');
GRANT SELECT, INSERT ON platform.franchise_contact TO agro_platform;
GRANT UPDATE (full_name, mobile, email, updated_at) ON platform.franchise_contact TO agro_platform;

-- ---------------------------------------------------------------------------------------------------------------------------------------------
-- Plans (UC-010). Global catalogue: no tenant_id, reachable only by agro_platform. Tenants read their own entitlement SNAPSHOT instead (below).
CREATE TABLE platform.plan (
  id         uuid PRIMARY KEY,
  code       text NOT NULL,
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RETIRED')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_code_fmt CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$')
);
CREATE UNIQUE INDEX plan_code_ci_key ON platform.plan (lower(code));

-- Prices are optional: no price is defined by this design (D3802: commercial decision). A price requires an explicit currency.
CREATE TABLE platform.plan_version (
  id            uuid PRIMARY KEY,
  plan_id       uuid NOT NULL REFERENCES platform.plan(id),
  version_no    integer NOT NULL CHECK (version_no >= 1),
  status        text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','RETIRED')),
  currency      text CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  price_monthly numeric(19,4) CHECK (price_monthly IS NULL OR price_monthly >= 0),
  price_yearly  numeric(19,4) CHECK (price_yearly IS NULL OR price_yearly >= 0),
  published_at  timestamptz,
  retired_at    timestamptz,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, version_no),
  CONSTRAINT plan_version_price_currency CHECK ((price_monthly IS NULL AND price_yearly IS NULL) OR currency IS NOT NULL)
);

CREATE TABLE platform.plan_version_entitlement (
  plan_version_id uuid NOT NULL REFERENCES platform.plan_version(id),
  key             text NOT NULL CHECK (key ~ '^(module|limit)\.[a-z0-9_]+$'),
  kind            text NOT NULL CHECK (kind IN ('BOOLEAN','LIMIT')),
  bool_value      boolean,
  limit_value     bigint CHECK (limit_value IS NULL OR (limit_value >= 0 AND limit_value <= 9007199254740991)),  -- NULL = unlimited (UC-010 §7)
  PRIMARY KEY (plan_version_id, key),
  CONSTRAINT pve_shape CHECK ((kind = 'BOOLEAN' AND bool_value IS NOT NULL AND limit_value IS NULL) OR (kind = 'LIMIT' AND bool_value IS NULL)),
  CONSTRAINT pve_key_kind CHECK ((kind = 'BOOLEAN') = (key LIKE 'module.%'))
);

-- A published version is immutable except PUBLISHED -> RETIRED; its entitlements can only change while the version is a DRAFT (Doc 21 §1: immutable once sold).
CREATE FUNCTION platform.plan_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'DRAFT' THEN
    IF NEW.plan_id <> OLD.plan_id OR NEW.version_no <> OLD.version_no THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: plan version identity cannot change'; END IF;
    IF NEW.status NOT IN ('DRAFT','PUBLISHED') THEN RAISE EXCEPTION 'INVALID_TRANSITION: a draft can only be published'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'PUBLISHED' AND NEW.status = 'RETIRED'
     AND (NEW.plan_id, NEW.version_no, NEW.currency, NEW.price_monthly, NEW.price_yearly, NEW.published_at, NEW.created_at, NEW.created_by)
         IS NOT DISTINCT FROM (OLD.plan_id, OLD.version_no, OLD.currency, OLD.price_monthly, OLD.price_yearly, OLD.published_at, OLD.created_at, OLD.created_by) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_RECORD: a published plan version cannot be modified';
END $$;
CREATE TRIGGER plan_version_guard BEFORE UPDATE ON platform.plan_version FOR EACH ROW EXECUTE FUNCTION platform.plan_version_guard();
CREATE TRIGGER plan_version_no_delete BEFORE DELETE ON platform.plan_version FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

CREATE FUNCTION platform.pve_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v uuid; s text;
BEGIN
  v := CASE WHEN TG_OP = 'DELETE' THEN OLD.plan_version_id ELSE NEW.plan_version_id END;
  SELECT status INTO s FROM platform.plan_version WHERE id = v;
  IF s IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: entitlements of a published plan version cannot be modified'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER pve_guard BEFORE INSERT OR UPDATE OR DELETE ON platform.plan_version_entitlement FOR EACH ROW EXECUTE FUNCTION platform.pve_guard();

GRANT SELECT, INSERT, UPDATE ON platform.plan TO agro_platform;
GRANT SELECT, INSERT, UPDATE ON platform.plan_version TO agro_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.plan_version_entitlement TO agro_platform;

-- ---------------------------------------------------------------------------------------------------------------------------------------------
-- Subscription = append-only assignment history (UC-011 "record change history"). The CURRENT assignment is the latest one whose effective_from <= now.
-- Entitlements of the assigned plan version are COPIED into a tenant-scoped snapshot, so (a) later plan edits never change a tenant, and
-- (b) the tenant API role reads only its own rows (no cross-tenant catalogue exposure).
CREATE TABLE platform.subscription (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  plan_id         uuid NOT NULL REFERENCES platform.plan(id),
  plan_version_id uuid NOT NULL REFERENCES platform.plan_version(id),
  plan_code       text NOT NULL,
  version_no      integer NOT NULL,
  effective_from  timestamptz NOT NULL,
  reason          text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX subscription_current ON platform.subscription (tenant_id, effective_from DESC, id DESC);

CREATE TABLE platform.subscription_entitlement (
  tenant_id       uuid NOT NULL,
  subscription_id uuid NOT NULL,
  key             text NOT NULL CHECK (key ~ '^(module|limit)\.[a-z0-9_]+$'),
  kind            text NOT NULL CHECK (kind IN ('BOOLEAN','LIMIT')),
  bool_value      boolean,
  limit_value     bigint CHECK (limit_value IS NULL OR (limit_value >= 0 AND limit_value <= 9007199254740991)),
  PRIMARY KEY (tenant_id, subscription_id, key),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES platform.subscription (tenant_id, id),
  CONSTRAINT se_shape CHECK ((kind = 'BOOLEAN' AND bool_value IS NOT NULL AND limit_value IS NULL) OR (kind = 'LIMIT' AND bool_value IS NULL)),
  CONSTRAINT se_key_kind CHECK ((kind = 'BOOLEAN') = (key LIKE 'module.%'))
);

-- Per-franchise overrides (UC-011). Append-only; precedence is deterministic (see ADR 0003): the latest-created override whose window contains "now" wins over the plan.
CREATE TABLE platform.entitlement_override (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  key             text NOT NULL CHECK (key ~ '^(module|limit)\.[a-z0-9_]+$'),
  kind            text NOT NULL CHECK (kind IN ('BOOLEAN','LIMIT')),
  bool_value      boolean,
  limit_value     bigint CHECK (limit_value IS NULL OR (limit_value >= 0 AND limit_value <= 9007199254740991)),
  effective_from  timestamptz NOT NULL,
  effective_until timestamptz,
  reason          text NOT NULL CHECK (length(btrim(reason)) >= 10),
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT eo_shape CHECK ((kind = 'BOOLEAN' AND bool_value IS NOT NULL AND limit_value IS NULL) OR (kind = 'LIMIT' AND bool_value IS NULL)),
  CONSTRAINT eo_key_kind CHECK ((kind = 'BOOLEAN') = (key LIKE 'module.%')),
  CONSTRAINT eo_window CHECK (effective_until IS NULL OR effective_until > effective_from)
);
CREATE INDEX entitlement_override_lookup ON platform.entitlement_override (tenant_id, key, created_at DESC, id DESC);

CREATE TRIGGER subscription_immutable BEFORE UPDATE OR DELETE ON platform.subscription FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER subscription_entitlement_immutable BEFORE UPDATE OR DELETE ON platform.subscription_entitlement FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER entitlement_override_immutable BEFORE UPDATE OR DELETE ON platform.entitlement_override FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

SELECT shared.apply_tenant_rls('platform.subscription');
SELECT shared.apply_tenant_rls('platform.subscription_entitlement');
SELECT shared.apply_tenant_rls('platform.entitlement_override');
SELECT platform.apply_platform_access('platform.subscription');
SELECT platform.apply_platform_access('platform.subscription_entitlement');
SELECT platform.apply_platform_access('platform.entitlement_override');
GRANT SELECT, INSERT ON platform.subscription, platform.subscription_entitlement, platform.entitlement_override TO agro_platform;
-- The tenant role (entitlement enforcement) reads its own rows only (RLS) and never the internal commentary columns.
GRANT SELECT (tenant_id, id, plan_code, version_no, effective_from, created_at) ON platform.subscription TO agro_app;
GRANT SELECT ON platform.subscription_entitlement TO agro_app;
GRANT SELECT (tenant_id, id, key, kind, bool_value, limit_value, effective_from, effective_until, created_at) ON platform.entitlement_override TO agro_app;

-- ---------------------------------------------------------------------------------------------------------------------------------------------
-- Provisioning checklist (UC-003). One row per (tenant, step). A tenant stays DRAFT (not usable) until every registered step is DONE.
CREATE TABLE platform.provisioning_step (
  tenant_id        uuid NOT NULL REFERENCES platform.tenant(id),
  step_key         text NOT NULL,
  template_version text NOT NULL,
  status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','DONE','FAILED')),
  attempts         integer NOT NULL DEFAULT 0,
  last_error       text,
  completed_at     timestamptz,
  -- Lease: a runner claims a step before executing it so concurrent retries cannot run the same step in parallel. The lease expires on its own
  -- (crashed runner); steps are idempotent by contract, so a late second run after expiry is safe. Row-based, hence PgBouncer-safe (no session locks).
  claimed_until    timestamptz,
  PRIMARY KEY (tenant_id, step_key)
);
SELECT shared.apply_tenant_rls('platform.provisioning_step');
SELECT platform.apply_platform_access('platform.provisioning_step');
GRANT SELECT, INSERT, UPDATE ON platform.provisioning_step TO agro_platform;

-- ---------------------------------------------------------------------------------------------------------------------------------------------
-- Platform idempotency (INV-06). Platform commands have no tenant yet when a franchise is created, so the key is scoped by the acting platform user instead.
CREATE TABLE platform.idempotency_record (
  actor_id     uuid NOT NULL,
  scope        text NOT NULL,
  key          text NOT NULL,
  request_hash text NOT NULL,
  status       text NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED')),
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, scope, key)
);
GRANT SELECT, INSERT, UPDATE ON platform.idempotency_record TO agro_platform;

-- ---------------------------------------------------------------------------------------------------------------------------------------------
-- Platform audit (UC-018): append-only, written in the SAME transaction as the action (an audit failure aborts the action: fail-closed).
-- tenant_id is the TARGET franchise (NULL for platform-level actions such as plan changes). Per-row hash only; a hash chain is OD M01-OD-12 / CR-018.
CREATE TABLE platform.audit_event (
  id             uuid PRIMARY KEY,
  tenant_id      uuid REFERENCES platform.tenant(id),
  actor_id       uuid,
  actor_scope    text NOT NULL DEFAULT 'PLATFORM',
  action         text NOT NULL,
  target_type    text NOT NULL,
  target_id      uuid,
  outcome        text NOT NULL DEFAULT 'SUCCESS' CHECK (outcome IN ('SUCCESS','DENIED','FAILED')),
  correlation_id text,
  detail         jsonb,
  at             timestamptz NOT NULL DEFAULT now(),
  row_hash       bytea
);
CREATE INDEX platform_audit_at ON platform.audit_event (at DESC, id DESC);
CREATE INDEX platform_audit_tenant ON platform.audit_event (tenant_id, at DESC) WHERE tenant_id IS NOT NULL;
CREATE INDEX platform_audit_actor ON platform.audit_event (actor_id, at DESC);
CREATE INDEX platform_audit_action ON platform.audit_event (action, at DESC);
CREATE FUNCTION platform.audit_hash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.row_hash := sha256(convert_to(
    coalesce(NEW.tenant_id::text,'') || '|' || NEW.id::text || '|' || coalesce(NEW.actor_id::text,'') || '|' || NEW.action || '|' ||
    NEW.target_type || '|' || coalesce(NEW.target_id::text,'') || '|' || NEW.outcome || '|' || coalesce(NEW.detail::text,'') || '|' || NEW.at::text, 'UTF8'));
  RETURN NEW;
END $$;
CREATE TRIGGER audit_hash BEFORE INSERT ON platform.audit_event FOR EACH ROW EXECUTE FUNCTION platform.audit_hash();
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON platform.audit_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT platform.apply_platform_access('platform.audit_event');
GRANT SELECT, INSERT ON platform.audit_event TO agro_platform;
