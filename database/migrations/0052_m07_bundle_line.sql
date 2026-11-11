-- 0057 M07/M04 bundles in the sale (UC-290): an invoice line that came from a bundle remembers which bundle it was sold as.
ALTER TABLE sales.invoice_line ADD COLUMN bundle_sku_id uuid;
