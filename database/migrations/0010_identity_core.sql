-- 0010 M02 Identity, Access & Security core (slice 1). Refs: refined UC spec M02 V1.1 (UC-027..030, 034, 035), SAD §7.1/§10, Doc 26/27, ADR 0004.
-- Authentication itself (login, refresh rotation, password reset, MFA, lockout) is delegated to Keycloak (ADR-A2); this schema holds what the APPLICATION owns:
-- the franchise user directory, roles, the permission matrix, branch scope, approval limits and approval requests.
-- Every tenant table: tenant_id, composite keys, RLS enabled and forced (shared.apply_tenant_rls).

-- Global permission catalogue (versioned by migration). Codes follow ruling CF-05: <domain>.<resource>.<verb>. `module` is the licensing module (M01 entitlement).
CREATE TABLE identity.permission (
  code        text PRIMARY KEY CHECK (code ~ '^[a-z]+(\.[a-z_]+){1,3}$'),
  module      text NOT NULL,
  description text NOT NULL
);
INSERT INTO identity.permission (code, module, description) VALUES
  ('identity.session.view',    'identity', 'View own session / identity context'),
  ('identity.user.manage',     'identity', 'Create, update, deactivate and reactivate franchise users; assign roles and branches (spec: user.manage)'),
  ('identity.role.manage',     'identity', 'Create, clone, edit and delete custom roles; manage the permission matrix and role limits (spec: role.manage)'),
  ('identity.security.manage', 'identity', 'Read and update franchise security policy (spec: settings.security)'),
  ('identity.approval.review', 'identity', 'Review and decide approval requests (spec: approval.review)');
GRANT SELECT ON identity.permission TO agro_app;

CREATE TABLE identity.role (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 60),
  is_system  boolean NOT NULL DEFAULT false,
  system_key text,
  version    integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT role_system_key CHECK ((is_system AND system_key IS NOT NULL) OR (NOT is_system AND system_key IS NULL))
);
CREATE UNIQUE INDEX role_name_ci_key ON identity.role (tenant_id, lower(name));
CREATE UNIQUE INDEX role_system_key_key ON identity.role (tenant_id, system_key) WHERE system_key IS NOT NULL;

CREATE TABLE identity.role_permission (
  tenant_id       uuid NOT NULL,
  role_id         uuid NOT NULL,
  permission_code text NOT NULL REFERENCES identity.permission(code),
  PRIMARY KEY (tenant_id, role_id, permission_code),
  FOREIGN KEY (tenant_id, role_id) REFERENCES identity.role (tenant_id, id)
);

-- `user` is a reserved word, hence user_account. keycloak_sub links the directory entry to the IdP subject (set by the IdP adapter); the token's `sub` is the join key.
CREATE TABLE identity.user_account (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL,
  keycloak_sub      uuid,
  username          text NOT NULL CHECK (username ~ '^[A-Za-z0-9._-]{3,40}$'),
  full_name         text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 2 AND 120),
  mobile            text NOT NULL CHECK (mobile ~ '^[0-9]{10}$'),
  email             text CHECK (email IS NULL OR (length(email) <= 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  status            text NOT NULL DEFAULT 'PENDING_INVITE' CHECK (status IN ('PENDING_INVITE','ACTIVE','DEACTIVATED')),
  all_branches      boolean NOT NULL DEFAULT false,
  default_branch_id uuid,
  version           integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deactivated_at    timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX user_username_ci_key ON identity.user_account (tenant_id, lower(username));
CREATE UNIQUE INDEX user_mobile_key ON identity.user_account (tenant_id, mobile);              -- UC-027: mobile unique within franchise
CREATE UNIQUE INDEX user_email_ci_key ON identity.user_account (tenant_id, lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX user_sub_key ON identity.user_account (keycloak_sub) WHERE keycloak_sub IS NOT NULL;  -- a subject belongs to exactly one franchise user

CREATE TABLE identity.user_role (
  tenant_id uuid NOT NULL,
  user_id   uuid NOT NULL,
  role_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, user_id, role_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES identity.user_account (tenant_id, id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES identity.role (tenant_id, id)
);
-- branch_id deliberately has no FK: org.branch belongs to M03, which sits ABOVE M02 in the module DAG (INV-08). Existence is validated through a BranchDirectory port.
CREATE TABLE identity.user_branch (
  tenant_id uuid NOT NULL,
  user_id   uuid NOT NULL,
  branch_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, user_id, branch_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES identity.user_account (tenant_id, id)
);

-- Approval limits per role (UC-034). NUMERIC(19,4); percentages 0..100 are checked in the application and here.
CREATE TABLE identity.role_limit (
  tenant_id uuid NOT NULL,
  role_id   uuid NOT NULL,
  limit_key text NOT NULL CHECK (limit_key IN ('line_discount_pct','bill_discount_pct','price_override_pct','credit_override_amount','po_value_without_approval','stock_adjustment_value','cash_refund_amount')),
  value     numeric(19,4) NOT NULL CHECK (value >= 0),
  PRIMARY KEY (tenant_id, role_id, limit_key),
  FOREIGN KEY (tenant_id, role_id) REFERENCES identity.role (tenant_id, id),
  CONSTRAINT role_limit_pct CHECK (limit_key NOT LIKE '%\_pct' OR value <= 100)
);

-- Approval requests (UC-034). Maker-checker is enforced by the database too: the decider can never be the requester (INV-07, AB-04).
CREATE TABLE identity.approval_request (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  kind           text NOT NULL CHECK (kind ~ '^[a-z_.]{3,60}$'),
  reference_type text NOT NULL,
  reference_id   uuid NOT NULL,
  payload_hash   text NOT NULL CHECK (length(payload_hash) = 64),
  requested_value numeric(19,4) NOT NULL,
  limit_value    numeric(19,4) NOT NULL,
  reason         text NOT NULL CHECK (length(btrim(reason)) >= 5),
  requester_id   uuid NOT NULL,
  status         text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  decided_by     uuid,
  decided_at     timestamptz,
  decision_note  text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT approval_no_self_decision CHECK (decided_by IS NULL OR decided_by <> requester_id),
  CONSTRAINT approval_decision_shape CHECK ((status = 'PENDING' AND decided_by IS NULL AND decided_at IS NULL) OR (status <> 'PENDING' AND decided_at IS NOT NULL))
);
-- At most one open request per business object and kind (a re-submission after a change creates a new payload hash only after the old one is closed).
CREATE UNIQUE INDEX approval_open_key ON identity.approval_request (tenant_id, kind, reference_type, reference_id) WHERE status = 'PENDING';
CREATE INDEX approval_inbox ON identity.approval_request (tenant_id, status, created_at DESC);

CREATE FUNCTION identity.approval_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'PENDING' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: a decided approval request cannot change'; END IF;
  IF NEW.id <> OLD.id OR NEW.payload_hash <> OLD.payload_hash OR NEW.requested_value <> OLD.requested_value OR NEW.limit_value <> OLD.limit_value
     OR NEW.requester_id <> OLD.requester_id OR NEW.reference_id <> OLD.reference_id THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: the approved payload cannot be altered';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approval_guard BEFORE UPDATE ON identity.approval_request FOR EACH ROW EXECUTE FUNCTION identity.approval_guard();
CREATE TRIGGER approval_no_delete BEFORE DELETE ON identity.approval_request FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

SELECT shared.apply_tenant_rls('identity.role');
SELECT shared.apply_tenant_rls('identity.role_permission');
SELECT shared.apply_tenant_rls('identity.user_account');
SELECT shared.apply_tenant_rls('identity.user_role');
SELECT shared.apply_tenant_rls('identity.user_branch');
SELECT shared.apply_tenant_rls('identity.role_limit');
SELECT shared.apply_tenant_rls('identity.approval_request');
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.role, identity.role_permission, identity.user_role, identity.user_branch, identity.role_limit TO agro_app;
GRANT SELECT, INSERT, UPDATE ON identity.user_account TO agro_app;   -- users are never deleted: deactivated (history and audit keep their references)
GRANT SELECT, INSERT ON identity.approval_request TO agro_app;
GRANT UPDATE (status, decided_by, decided_at, decision_note) ON identity.approval_request TO agro_app;
