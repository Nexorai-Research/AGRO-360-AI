-- 0094 Two things the platform console and the franchise admin need.
--
-- 1) The first franchise admin's login, as the platform console sees it: the login id, the one-time password the console issued (sealed with a key that lives outside the database,
--    shown to the platform operator on request and removed the moment the owner chooses their own password), and whether the owner has switched their own account off.
--    The franchise (agro_app) can read and change only the account state; it can never read the sealed password.
-- 2) Per-person access: a franchise admin can grant one person a permission their role does not give, or take one away, without making a new role. The override is applied on top of
--    the role's permissions when access is resolved (a grant adds, a deny removes).
-- Additive only. Rollback = drop both tables.

CREATE TABLE platform.franchise_admin_login (
  tenant_id           uuid PRIMARY KEY REFERENCES platform.tenant(id),
  login_id            text NOT NULL CHECK (length(login_id) BETWEEN 3 AND 120),
  password_enc        bytea,
  password_issued_at  timestamptz,
  password_changed_at timestamptz,
  state               text NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE','DEACTIVATED_BY_OWNER')),
  state_changed_at    timestamptz,
  state_by            uuid,
  updated_at          timestamptz NOT NULL DEFAULT now()
);
SELECT shared.apply_tenant_rls('platform.franchise_admin_login');
SELECT platform.apply_platform_access('platform.franchise_admin_login');
GRANT SELECT, INSERT, UPDATE ON platform.franchise_admin_login TO agro_platform;
-- the franchise side: the account state only (column grants keep password_enc out of its reach)
GRANT SELECT (tenant_id, login_id, state, state_changed_at, state_by, password_changed_at) ON platform.franchise_admin_login TO agro_app;
GRANT INSERT (tenant_id, login_id, state, state_changed_at, state_by) ON platform.franchise_admin_login TO agro_app;
GRANT UPDATE (state, state_changed_at, state_by, updated_at) ON platform.franchise_admin_login TO agro_app;

CREATE TABLE identity.user_permission_override (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  user_id         uuid NOT NULL,
  permission_code text NOT NULL REFERENCES identity.permission(code),
  effect          text NOT NULL CHECK (effect IN ('GRANT','DENY')),
  set_by          uuid,
  set_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, permission_code),
  FOREIGN KEY (tenant_id, user_id) REFERENCES identity.user_account (tenant_id, id)
);
CREATE INDEX user_permission_override_user ON identity.user_permission_override (tenant_id, user_id);
SELECT shared.apply_tenant_rls('identity.user_permission_override');
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.user_permission_override TO agro_app;
