-- 0003 Inventory ledger (M05). D2705, ADR-A5 (transactional balance projection), ADR-A7 (negative stock blocked by default).
CREATE TABLE inventory.batch (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  sku_id       uuid NOT NULL,
  batch_no     text NOT NULL,
  mfg_date     date,
  expiry_date  date,
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','QUARANTINED','EXPIRED','CLOSED')),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sku_id, batch_no),
  CHECK (expiry_date IS NULL OR mfg_date IS NULL OR expiry_date >= mfg_date),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);

-- Balance projection: updated in the SAME transaction as the movement. batch_id = zero-uuid means "untracked".
CREATE TABLE inventory.stock_balance (
  tenant_id     uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  sku_id        uuid NOT NULL,
  batch_id      uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  on_hand       numeric(18,6) NOT NULL DEFAULT 0,
  reserved      numeric(18,6) NOT NULL DEFAULT 0,
  avg_cost      numeric(19,6) NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, warehouse_id, sku_id, batch_id),
  CONSTRAINT stock_non_negative CHECK (on_hand >= 0),
  CONSTRAINT reserved_valid CHECK (reserved >= 0 AND reserved <= on_hand),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);

-- Append-only movement ledger. Corrections are compensating movements (reversal_of_id), never edits.
CREATE TABLE inventory.stock_movement (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  warehouse_id     uuid NOT NULL,
  sku_id           uuid NOT NULL,
  batch_id         uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  movement_type    text NOT NULL CHECK (movement_type IN
    ('OPENING','GRN_RECEIPT','SALE_ISSUE','SALE_RETURN_IN','PURCHASE_RETURN_OUT','TRANSFER_OUT','TRANSFER_IN',
     'ADJUST_PLUS','ADJUST_MINUS','COUNT_VARIANCE','QUARANTINE_OUT','QUARANTINE_IN','DAMAGE_WRITEOFF','REVERSAL')),
  qty_base         numeric(18,6) NOT NULL CHECK (qty_base <> 0),
  unit_cost        numeric(19,6),
  source_type      text,
  source_id        uuid,
  source_line_id   uuid,
  reversal_of_id   uuid,
  idempotency_key  text,
  posted_at        timestamptz NOT NULL DEFAULT now(),
  posted_by        uuid,
  PRIMARY KEY (tenant_id, id),
  -- Blocks double posting of the same source line (NULL source_line_id, e.g. opening stock, is exempt by SQL semantics).
  UNIQUE (tenant_id, source_type, source_line_id, movement_type, batch_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);
CREATE INDEX stock_movement_lookup ON inventory.stock_movement (tenant_id, warehouse_id, sku_id, posted_at);
CREATE INDEX stock_movement_source ON inventory.stock_movement (tenant_id, source_type, source_id);
CREATE TRIGGER stock_movement_immutable BEFORE UPDATE OR DELETE ON inventory.stock_movement FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

SELECT shared.apply_tenant_rls('inventory.batch');
SELECT shared.apply_tenant_rls('inventory.stock_balance');
SELECT shared.apply_tenant_rls('inventory.stock_movement');
GRANT SELECT, INSERT, UPDATE ON inventory.batch, inventory.stock_balance TO agro_app;
GRANT SELECT, INSERT ON inventory.stock_movement TO agro_app;   -- no UPDATE / DELETE
