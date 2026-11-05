-- M08 UC-158: a role that holds customer.scope.territory sees only the customers of its own territories (and the ones it registered itself).
-- Holding the permission RESTRICTS; roles without it are unchanged. The Field Officer system role gets it.
INSERT INTO identity.permission (code, module, description) VALUES
  ('customer.scope.territory', 'customer', 'Restriction: see only customers in the villages of your assigned territories, plus the ones you registered (UC-158)');
INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, 'customer.scope.territory' FROM identity.role r WHERE r.is_system AND r.system_key = 'field_officer' ON CONFLICT DO NOTHING;
