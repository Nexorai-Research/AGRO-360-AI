-- 0073 Prompt 09 (owner-approved C3): a posted invoice keeps the product code and name it was sold under.
-- Additive. Price, tax rate, tax code and HSN were already kept on the line; the code and the name were read live from the catalogue, so renaming a product changed how an old invoice read.
-- Rollback: DROP the two columns and the check (the view then reads the catalogue again, as before).
--
-- Existing rows are filled once with the catalogue's CURRENT code and name, which is exactly what they showed until now, so nothing on screen or on paper changes today; from here on a rename cannot
-- reach them. Lines are append-only (trigger invoice_line_immutable), so the trigger is switched off for this one statement, inside this migration's transaction, and switched on again. The statement
-- only fills the two new empty columns; no existing value is changed.

ALTER TABLE sales.invoice_line ADD COLUMN sku_code text, ADD COLUMN sku_name text;

ALTER TABLE sales.invoice_line DISABLE TRIGGER invoice_line_immutable;
UPDATE sales.invoice_line l
   SET sku_code = k.code, sku_name = k.name
  FROM catalogue.sku k
 WHERE k.tenant_id = l.tenant_id AND k.id = l.sku_id AND l.sku_name IS NULL;
ALTER TABLE sales.invoice_line ENABLE TRIGGER invoice_line_immutable;

-- both or neither (a line written by code that predates this migration has neither, and reads the catalogue)
ALTER TABLE sales.invoice_line ADD CONSTRAINT invoice_line_sku_snapshot_pair CHECK ((sku_code IS NULL) = (sku_name IS NULL));
