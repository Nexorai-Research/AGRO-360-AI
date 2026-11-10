-- 0031 M13 Reports & Analytics (UC-223..240). Design record: docs/adr/0017-m13-reports-slice-2.md.
-- Reports read ONLY the reporting.ds_* views below (D2906 section 2: one governed definition per number, tenant scoped, disposable, rebuilt by CREATE OR REPLACE).
-- The views are security_invoker, so the caller's row-level security on every source table still applies: a report can never see another franchise.
CREATE SCHEMA IF NOT EXISTS reporting;
GRANT USAGE ON SCHEMA reporting TO agro_app;

-- ---- sales: one row per finalized invoice line and per sales-return line (returns are negative). Cancelled invoices are excluded. -----------------------------------------
CREATE VIEW reporting.ds_sales_lines WITH (security_invoker = true) AS
SELECT i.tenant_id, 'SALE'::text AS kind, i.id AS doc_id, i.number AS doc_no, i.invoice_date AS "date",
       i.branch_id, b.name AS branch, l.sku_id, s.code AS sku_code, s.name AS product, s.category_id, coalesce(c.name, 'Uncategorised') AS category,
       s.brand_id, coalesce(br.name, 'No brand') AS brand, i.customer_id, coalesce(cu.name, nullif(i.customer_name, ''), 'Walk-in') AS customer,
       coalesce(nullif(cu.village, ''), 'Unknown') AS village, i.finalized_by AS cashier_id, coalesce(u.full_name, 'Unknown') AS cashier,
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
  LEFT JOIN inventory.batch bt ON bt.tenant_id = l.tenant_id AND bt.id = l.batch_id
UNION ALL
SELECT r.tenant_id, 'RETURN', r.id, r.number, r.return_date,
       r.branch_id, b.name, l.sku_id, s.code, s.name, s.category_id, coalesce(c.name, 'Uncategorised'),
       s.brand_id, coalesce(br.name, 'No brand'), r.customer_id, coalesce(cu.name, 'Walk-in'),
       coalesce(nullif(cu.village, ''), 'Unknown'), r.created_by, coalesce(u.full_name, 'Unknown'),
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
  LEFT JOIN inventory.batch bt ON bt.tenant_id = l.tenant_id AND bt.id = l.batch_id;

-- ---- purchases: posted bill lines (positive) and purchase returns (one negative row each, no product) ---------------------------------------------------------------
CREATE VIEW reporting.ds_purchase_lines WITH (security_invoker = true) AS
SELECT bl.tenant_id, 'BILL'::text AS kind, h.id AS doc_id, h.number AS doc_no, h.invoice_date AS "date",
       h.branch_id, b.name AS branch, h.supplier_id, sp.name AS supplier, bl.sku_id, s.code AS sku_code, s.name AS product,
       s.brand_id, coalesce(br.name, 'No brand') AS brand, coalesce(c.name, 'Uncategorised') AS category,
       bl.qty AS quantity, bl.taxable AS value, bl.net_unit_cost AS unit_cost, bl.po_rate, bl.tax_amount AS tax, bl.variance, bl.tax_pct, h.intra_state
  FROM procurement.purchase_bill_line bl
  JOIN procurement.purchase_bill h ON h.tenant_id = bl.tenant_id AND h.id = bl.bill_id AND h.status = 'POSTED'
  JOIN procurement.supplier sp ON sp.tenant_id = h.tenant_id AND sp.id = h.supplier_id
  JOIN org.branch b ON b.tenant_id = h.tenant_id AND b.id = h.branch_id
  JOIN catalogue.sku s ON s.tenant_id = bl.tenant_id AND s.id = bl.sku_id
  LEFT JOIN catalogue.brand br ON br.tenant_id = s.tenant_id AND br.id = s.brand_id
  LEFT JOIN catalogue.category c ON c.tenant_id = s.tenant_id AND c.id = s.category_id
UNION ALL
SELECT pr.tenant_id, 'RETURN', pr.id, pr.number, pr.return_date,
       pr.branch_id, b.name, pr.supplier_id, sp.name, NULL::uuid, NULL::text, 'Return to supplier',
       NULL::uuid, 'No brand', 'Uncategorised',
       0::numeric, -pr.taxable, NULL::numeric, NULL::numeric, -pr.tax_total, 0::numeric, NULL::numeric, NULL::boolean
  FROM procurement.purchase_return pr
  JOIN procurement.supplier sp ON sp.tenant_id = pr.tenant_id AND sp.id = pr.supplier_id
  JOIN org.branch b ON b.tenant_id = pr.tenant_id AND b.id = pr.branch_id;

-- ---- stock on hand now: one row per warehouse / product / batch -----------------------------------------------------------------------------------------------------
CREATE VIEW reporting.ds_stock WITH (security_invoker = true) AS
SELECT sb.tenant_id, w.branch_id, b.name AS branch, sb.warehouse_id, w.name AS warehouse, w.kind AS warehouse_kind,
       sb.sku_id, s.code AS sku_code, s.name AS product, s.category_id, coalesce(c.name, 'Uncategorised') AS category,
       s.brand_id, coalesce(br.name, 'No brand') AS brand, sb.batch_id, bt.batch_no, bt.status AS batch_status, bt.expiry_date AS expiry, bt.received_date,
       sb.on_hand AS quantity, sb.reserved, sb.avg_cost, round(sb.on_hand * sb.avg_cost, 4) AS value, s.reorder_level
  FROM inventory.stock_balance sb
  JOIN org.warehouse w ON w.tenant_id = sb.tenant_id AND w.id = sb.warehouse_id
  JOIN org.branch b ON b.tenant_id = w.tenant_id AND b.id = w.branch_id
  JOIN catalogue.sku s ON s.tenant_id = sb.tenant_id AND s.id = sb.sku_id
  LEFT JOIN catalogue.category c ON c.tenant_id = s.tenant_id AND c.id = s.category_id
  LEFT JOIN catalogue.brand br ON br.tenant_id = s.tenant_id AND br.id = s.brand_id
  LEFT JOIN inventory.batch bt ON bt.tenant_id = sb.tenant_id AND bt.id = sb.batch_id;

-- ---- receivables: open balance per credit document (amount less everything settled against it) -----------------------------------------------------------------------
CREATE VIEW reporting.ds_receivables WITH (security_invoker = true) AS
SELECT r.tenant_id, r.id AS receivable_id, r.branch_id, b.name AS branch, r.customer_id, cu.name AS customer, coalesce(nullif(cu.village, ''), 'Unknown') AS village,
       r.doc_type, r.doc_number, r.doc_date, r.due_date, r.amount AS original,
       r.amount - coalesce((SELECT sum(e.amount) FROM credit.receivable_entry e WHERE e.tenant_id = r.tenant_id AND e.receivable_id = r.id), 0) AS outstanding
  FROM credit.receivable r
  JOIN org.branch b ON b.tenant_id = r.tenant_id AND b.id = r.branch_id
  JOIN customer.customer cu ON cu.tenant_id = r.tenant_id AND cu.id = r.customer_id;

-- ---- receivable settlements with the document's due date, for collection efficiency ---------------------------------------------------------------------------------
CREATE VIEW reporting.ds_receivable_entries WITH (security_invoker = true) AS
SELECT e.tenant_id, e.receivable_id, r.branch_id, b.name AS branch, r.customer_id, cu.name AS customer, coalesce(nullif(cu.village, ''), 'Unknown') AS village,
       r.doc_date, r.due_date, r.amount AS original, e.kind, e.amount, e.entry_date
  FROM credit.receivable_entry e
  JOIN credit.receivable r ON r.tenant_id = e.tenant_id AND r.id = e.receivable_id
  JOIN org.branch b ON b.tenant_id = r.tenant_id AND b.id = r.branch_id
  JOIN customer.customer cu ON cu.tenant_id = r.tenant_id AND cu.id = r.customer_id;

-- ---- stock movements with the product and branch, for opening / in / out / closing and loss reports -------------------------------------------------------------------
CREATE VIEW reporting.ds_stock_movements WITH (security_invoker = true) AS
SELECT m.tenant_id, m.id AS movement_id, m.business_date AS "date", m.movement_type, m.reason_code, m.qty_base AS quantity, m.unit_cost,
       round(m.qty_base * m.unit_cost, 4) AS value, m.warehouse_id, w.branch_id, b.name AS branch, m.sku_id, s.code AS sku_code, s.name AS product,
       s.category_id, coalesce(c.name, 'Uncategorised') AS category, s.brand_id, coalesce(br.name, 'No brand') AS brand, m.batch_id, m.source_type
  FROM inventory.stock_movement m
  JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
  JOIN org.branch b ON b.tenant_id = w.tenant_id AND b.id = w.branch_id
  JOIN catalogue.sku s ON s.tenant_id = m.tenant_id AND s.id = m.sku_id
  LEFT JOIN catalogue.category c ON c.tenant_id = s.tenant_id AND c.id = s.category_id
  LEFT JOIN catalogue.brand br ON br.tenant_id = s.tenant_id AND br.id = s.brand_id;

GRANT SELECT ON reporting.ds_sales_lines, reporting.ds_purchase_lines, reporting.ds_stock, reporting.ds_receivables, reporting.ds_receivable_entries, reporting.ds_stock_movements TO agro_app;

-- ---- UC-231 per-franchise seasons ---------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE reporting.season_setting (
  tenant_id  uuid PRIMARY KEY REFERENCES platform.tenant(id),
  seasons    jsonb NOT NULL,
  version    integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
SELECT shared.apply_tenant_rls('reporting.season_setting');
GRANT SELECT, INSERT, UPDATE ON reporting.season_setting TO agro_app;

-- ---- UC-233 saved views: a whitelist definition (never SQL) owned by one user, optionally shared with roles; it runs under the VIEWER's permissions at run time ----------
CREATE TABLE reporting.saved_view (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  dataset      text NOT NULL CHECK (dataset IN ('sales_lines','purchase_lines','stock','receivables')),
  definition   jsonb NOT NULL,
  shared_roles text[] NOT NULL DEFAULT '{}',
  owner_id     uuid NOT NULL,
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  version      integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX saved_view_owner_name ON reporting.saved_view (tenant_id, owner_id, lower(name)) WHERE status = 'ACTIVE';
SELECT shared.apply_tenant_rls('reporting.saved_view');
GRANT SELECT, INSERT, UPDATE ON reporting.saved_view TO agro_app;
