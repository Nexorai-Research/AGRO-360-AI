-- M03 UC-039: three more warehouse types for stock that is held but not for sale.
--   TRANSIT_LOSS  stock lost or short-received in transit, waiting to be written off (like DAMAGED, it can be written off)
--   BUFFER_STOCK  reserve stock kept back for a branch (not on the shelf, not sold from here)
--   RETURNABLE    goods held to be returned (returnable packs, customer returns awaiting a decision)
-- The sellable flag is generated from the kind (migration 0012), so all three are never sellable without any change to that column.
ALTER TABLE org.warehouse DROP CONSTRAINT warehouse_kind_check;
ALTER TABLE org.warehouse ADD CONSTRAINT warehouse_kind_check CHECK (kind IN
  ('SELLABLE','STORE_SHELF','GODOWN','QUARANTINE','VENDOR_RETURN','IN_TRANSIT','DAMAGED','TRANSIT_LOSS','BUFFER_STOCK','RETURNABLE'));
