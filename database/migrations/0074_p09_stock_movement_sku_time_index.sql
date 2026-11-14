-- 0074 Prompt 09 (owner-approved): an index for the stock ledger inquiry.
-- The inquiry lists a product's movements newest first and shows a running balance. With this index "the newest N rows of a product" is an ordered index read that stops after N rows, and the count and
-- the total of a product are index-only scans (qty_base is carried in the index) instead of scans of the table. Nothing else changes; rollback = DROP INDEX.
-- Plain CREATE INDEX (migrations run in a transaction); on a very large ledger build it first with CREATE INDEX CONCURRENTLY under the same name.
CREATE INDEX stock_movement_sku_time ON inventory.stock_movement (tenant_id, sku_id, posted_at DESC, id DESC) INCLUDE (qty_base);
