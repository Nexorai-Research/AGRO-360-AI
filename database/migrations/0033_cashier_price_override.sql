-- 0033 The Cashier system role no longer holds sales.price.override. Changing the price at the counter is a fraud-control point that every other override-type permission
-- (compliance, batch, credit) keeps for Branch Manager and above. New franchises get the corrected default from the role seed; this removes the grant from franchises created earlier.
-- A franchise that wants a particular cashier to override a price can still give that person a custom role with the permission.
DELETE FROM identity.role_permission rp
 USING identity.role r
 WHERE r.tenant_id = rp.tenant_id AND r.id = rp.role_id AND r.system_key = 'cashier' AND r.is_system AND rp.permission_code = 'sales.price.override';
