-- 0098 GST calculator (header button beside the theme button, opens as a pop-up): one new permission decides who sees and may use the calculator. The calculator itself works on the screen only; it reads and writes no business data.
-- Given to the franchise admin and to the roles that quote or bill a price (branch manager, cashier, inventory keeper, purchase officer, accountant). Other roles can be given it from Roles & permissions.
-- Additive only. Rollback = delete the role_permission rows for this code, then the permission row.
INSERT INTO identity.permission (code, module, description) VALUES
  ('tax.gst_calculator.use', 'org', 'Use the GST calculator (add GST to an amount or take it out of a GST-inclusive amount)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','tax.gst_calculator.use'),('branch_manager','tax.gst_calculator.use'),('cashier','tax.gst_calculator.use'),
    ('inventory_keeper','tax.gst_calculator.use'),('purchase_officer','tax.gst_calculator.use'),('accountant','tax.gst_calculator.use')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
