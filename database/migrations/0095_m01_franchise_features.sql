-- 0095 What a franchise may use, set by the platform administrator on the Access control screen (this replaces choosing a plan).
-- platform.franchise_feature holds the permission codes the franchise is allowed to use: a person in the franchise can only ever hold a permission that is in this list, whatever their role says.
-- A franchise with NO rows here is unrestricted (franchises made before this change, and those created directly in code); the first save from the platform console turns the list on.
-- The special code '-' means "restricted, and nothing is allowed beyond the baseline" (it is never a real permission).
-- The franchise side can read its own list (to hide what it may not use) and never change it.
-- Additive only. Rollback = drop the table.
CREATE TABLE platform.franchise_feature (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  permission_code text NOT NULL CHECK (permission_code = '-' OR permission_code ~ '^[a-z]+(\.[a-z_]+){1,3}$'),
  set_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, permission_code)
);
SELECT shared.apply_tenant_rls('platform.franchise_feature');
SELECT platform.apply_platform_access('platform.franchise_feature');
GRANT SELECT, INSERT, DELETE ON platform.franchise_feature TO agro_platform;
GRANT SELECT ON platform.franchise_feature TO agro_app;
