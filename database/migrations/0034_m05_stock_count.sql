-- 0034 M05 physical stock count (UC-073), variance approval and posting (UC-074), stock freeze during the count (UC-088).
-- A count is started for one warehouse: the system quantity of every stocked line is frozen into the count, and while the count is COUNTING (and freeze is on) no stock movement
-- may touch that warehouse. The counter submits, a DIFFERENT person approves; approval posts the variances through the stock-adjustment path (movements + balanced journal).

CREATE TABLE inventory.stock_count (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  number          text NOT NULL,
  branch_id       uuid NOT NULL,
  warehouse_id    uuid NOT NULL,
  status          text NOT NULL DEFAULT 'COUNTING' CHECK (status IN ('COUNTING','SUBMITTED','APPROVED','REJECTED','CANCELLED')),
  frozen          boolean NOT NULL DEFAULT true,
  remarks         text CHECK (remarks IS NULL OR length(remarks) <= 500),
  adjustment_id   uuid,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  submitted_at    timestamptz,
  decided_by      uuid,
  decided_at      timestamptz,
  decision_note   text,
  version         integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  CONSTRAINT count_maker_checker CHECK (decided_by IS NULL OR decided_by <> created_by),
  CONSTRAINT count_rejected_has_note CHECK (status <> 'REJECTED' OR (decision_note IS NOT NULL AND length(decision_note) >= 3))
);
-- one open count per warehouse
CREATE UNIQUE INDEX stock_count_one_open ON inventory.stock_count (tenant_id, warehouse_id) WHERE status IN ('COUNTING','SUBMITTED');

CREATE TABLE inventory.stock_count_line (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  count_id      uuid NOT NULL,
  sku_id        uuid NOT NULL,
  batch_id      uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  system_qty    numeric(18,6) NOT NULL CHECK (system_qty >= 0),
  counted_qty   numeric(18,6) CHECK (counted_qty IS NULL OR counted_qty >= 0),
  counted_by    uuid,
  counted_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, count_id, sku_id, batch_id),
  FOREIGN KEY (tenant_id, count_id) REFERENCES inventory.stock_count (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);

GRANT SELECT, INSERT, UPDATE ON inventory.stock_count, inventory.stock_count_line TO agro_app;
SELECT shared.apply_tenant_rls('inventory.stock_count');
SELECT shared.apply_tenant_rls('inventory.stock_count_line');
