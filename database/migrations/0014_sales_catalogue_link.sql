-- 0014 M07 <- M04: a sale line remembers WHICH price list and revision produced its price (D2901 §3), and a sale of a farmer-ID product records the farmer reference (UC-063/064).
-- Additive and nullable: invoices written before this migration, or sold at a typed price, simply carry NULLs.
ALTER TABLE sales.invoice
  ADD COLUMN farmer_ref text CHECK (farmer_ref IS NULL OR length(btrim(farmer_ref)) BETWEEN 1 AND 100);
ALTER TABLE sales.invoice_line
  ADD COLUMN price_list_id       uuid,
  ADD COLUMN price_list_code     text,
  ADD COLUMN price_list_revision integer,
  ADD CONSTRAINT invoice_line_price_list_fk FOREIGN KEY (tenant_id, price_list_id) REFERENCES catalogue.price_list (tenant_id, id);
