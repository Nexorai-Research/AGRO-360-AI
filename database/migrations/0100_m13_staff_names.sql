-- 0100 M13: name the person on sales reports. A bill records who finalized it as the sign-in subject of the token (identity.user_account.keycloak_sub), but ds_sales_lines joined the
-- directory id, so the staff and cashier figures showed 'Unknown'. Same columns as 0031; the directory id is still matched for rows that recorded it.
CREATE OR REPLACE VIEW reporting.ds_sales_lines WITH (security_invoker = true) AS
SELECT i.tenant_id, 'SALE'::text AS kind, i.id AS doc_id, i.number AS doc_no, i.invoice_date AS "date",
       i.branch_id, b.name AS branch, l.sku_id, s.code AS sku_code, s.name AS product, s.category_id, coalesce(c.name, 'Uncategorised') AS category,
       s.brand_id, coalesce(br.name, 'No brand') AS brand, i.customer_id, coalesce(cu.name, nullif(i.customer_name, ''), 'Walk-in') AS customer,
       coalesce(nullif(cu.village, ''), 'Unknown') AS village, i.finalized_by AS cashier_id, coalesce(us.full_name, u.full_name, 'Unknown') AS cashier,
       l.batch_id, l.crop, l.qty_base AS quantity, l.taxable_value AS value, l.discount_amount AS discount,
       round(l.qty_base * l.unit_cost, 4) AS cost, l.taxable_value - round(l.qty_base * l.unit_cost, 4) AS margin,
       (l.cgst + l.sgst + l.igst) AS tax, bt.batch_no, l.tax_rate_pct, l.cgst, l.sgst, l.igst, l.gross_amount AS gross
  FROM sales.invoice_line l
  JOIN sales.invoice i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id AND i.status = 'FINALIZED'
  JOIN org.branch b ON b.tenant_id = i.tenant_id AND b.id = i.branch_id
  JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id
  LEFT JOIN catalogue.category c ON c.tenant_id = s.tenant_id AND c.id = s.category_id
  LEFT JOIN catalogue.brand br ON br.tenant_id = s.tenant_id AND br.id = s.brand_id
  LEFT JOIN customer.customer cu ON cu.tenant_id = i.tenant_id AND cu.id = i.customer_id
  LEFT JOIN identity.user_account u ON u.tenant_id = i.tenant_id AND u.id = i.finalized_by
  LEFT JOIN identity.user_account us ON us.tenant_id = i.tenant_id AND us.keycloak_sub = i.finalized_by
  LEFT JOIN inventory.batch bt ON bt.tenant_id = l.tenant_id AND bt.id = l.batch_id
UNION ALL
SELECT r.tenant_id, 'RETURN', r.id, r.number, r.return_date,
       r.branch_id, b.name, l.sku_id, s.code, s.name, s.category_id, coalesce(c.name, 'Uncategorised'),
       s.brand_id, coalesce(br.name, 'No brand'), r.customer_id, coalesce(cu.name, 'Walk-in'),
       coalesce(nullif(cu.village, ''), 'Unknown'), r.created_by, coalesce(us.full_name, u.full_name, 'Unknown'),
       l.batch_id, NULL::text, -l.qty_base, -l.taxable, 0::numeric,
       -round(l.qty_base * l.unit_cost, 4), -(l.taxable - round(l.qty_base * l.unit_cost, 4)),
       -(l.cgst + l.sgst + l.igst), bt.batch_no, round(100 * (l.cgst + l.sgst + l.igst) / nullif(l.taxable, 0), 2), -l.cgst, -l.sgst, -l.igst, -l.taxable
  FROM sales.sales_return_line l
  JOIN sales.sales_return r ON r.tenant_id = l.tenant_id AND r.id = l.return_id
  JOIN org.branch b ON b.tenant_id = r.tenant_id AND b.id = r.branch_id
  JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id
  LEFT JOIN catalogue.category c ON c.tenant_id = s.tenant_id AND c.id = s.category_id
  LEFT JOIN catalogue.brand br ON br.tenant_id = s.tenant_id AND br.id = s.brand_id
  LEFT JOIN customer.customer cu ON cu.tenant_id = r.tenant_id AND cu.id = r.customer_id
  LEFT JOIN identity.user_account u ON u.tenant_id = r.tenant_id AND u.id = r.created_by
  LEFT JOIN identity.user_account us ON us.tenant_id = r.tenant_id AND us.keycloak_sub = r.created_by
  LEFT JOIN inventory.batch bt ON bt.tenant_id = l.tenant_id AND bt.id = l.batch_id;
