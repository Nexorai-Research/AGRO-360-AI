-- 0042 M05: inter-branch transfer with in-transit tracking (UC-072, 087, 300, 313), safety stock and lot-size policy (UC-303, 304), warehouse capacity (UC-314),
-- cycle-count plans (UC-315) and stock discrepancy investigations (UC-310).

-- ---- inter-branch transfer ----------------------------------------------------------------------------------------------------------------
-- DRAFT -> (PENDING_APPROVAL when the estimated value reaches the configured threshold) -> APPROVED -> DISPATCHED (stock leaves the source warehouse into the source branch's in-transit
-- warehouse) -> RECEIVED | RECEIVED_SHORT (the receiving branch counts what arrived; a shortfall stays in transit) -> CLOSED (shortfall returned to source or written off).
CREATE TABLE inventory.branch_transfer (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL,
  number               text NOT NULL,
  from_branch_id       uuid NOT NULL,
  to_branch_id         uuid NOT NULL,
  from_warehouse_id    uuid NOT NULL,
  transit_warehouse_id uuid,
  to_warehouse_id      uuid NOT NULL,
  status               text NOT NULL DEFAULT 'DRAFT'
                       CHECK (status IN ('DRAFT','PENDING_APPROVAL','APPROVED','DISPATCHED','RECEIVED','RECEIVED_SHORT','CLOSED','REJECTED','CANCELLED')),
  est_value            numeric(19,4) NOT NULL DEFAULT 0,
  needs_approval       boolean NOT NULL DEFAULT false,
  eway_bill_no         text CHECK (eway_bill_no IS NULL OR length(eway_bill_no) BETWEEN 6 AND 20),   -- recorded only: M11 builds no e-way bill (needs a GSP provider)
  vehicle_no           text CHECK (vehicle_no IS NULL OR length(vehicle_no) <= 20),
  remarks              text CHECK (remarks IS NULL OR length(remarks) <= 500),
  created_by           uuid NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  decided_by           uuid,
  decided_at           timestamptz,
  decision_note        text,
  dispatched_by        uuid,
  dispatched_at        timestamptz,
  received_by          uuid,
  received_at          timestamptz,
  closed_by            uuid,
  closed_at            timestamptz,
  resolution           text CHECK (resolution IS NULL OR resolution IN ('RETURN','WRITE_OFF','NONE')),
  resolution_note      text,
  version              integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, from_branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, to_branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, from_warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  FOREIGN KEY (tenant_id, to_warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  CONSTRAINT bt_branches_differ CHECK (from_branch_id <> to_branch_id),
  CONSTRAINT bt_maker_checker CHECK (decided_by IS NULL OR decided_by <> created_by),
  CONSTRAINT bt_rejected_has_note CHECK (status <> 'REJECTED' OR (decision_note IS NOT NULL AND length(decision_note) >= 3))
);
CREATE INDEX branch_transfer_status ON inventory.branch_transfer (tenant_id, status, to_branch_id);

CREATE TABLE inventory.branch_transfer_line (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  transfer_id  uuid NOT NULL,
  sku_id       uuid NOT NULL,
  qty          numeric(18,6) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, transfer_id, sku_id),
  FOREIGN KEY (tenant_id, transfer_id) REFERENCES inventory.branch_transfer (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);

-- what actually left, batch by batch (FEFO split at dispatch), and what the receiving branch accepted
CREATE TABLE inventory.branch_transfer_slice (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  transfer_id   uuid NOT NULL,
  sku_id        uuid NOT NULL,
  batch_id      uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  qty           numeric(18,6) NOT NULL CHECK (qty > 0),
  unit_cost     numeric(19,6) NOT NULL,
  received_qty  numeric(18,6) NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  resolved_qty  numeric(18,6) NOT NULL DEFAULT 0 CHECK (resolved_qty >= 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, transfer_id) REFERENCES inventory.branch_transfer (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT slice_within_qty CHECK (received_qty + resolved_qty <= qty)
);

-- ---- planning policy: safety stock (UC-303) and lot sizing (UC-304) per product and branch (zero-uuid branch = every branch) -----------------------------------
CREATE TABLE inventory.planning_policy (
  tenant_id        uuid NOT NULL,
  sku_id           uuid NOT NULL,
  branch_id        uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  safety_qty       numeric(18,6) NOT NULL DEFAULT 0 CHECK (safety_qty >= 0),
  ordering_cost    numeric(19,2) CHECK (ordering_cost IS NULL OR ordering_cost >= 0),          -- cost of placing one order
  holding_cost     numeric(19,4) CHECK (holding_cost IS NULL OR holding_cost >= 0),            -- per unit per year
  min_lot          numeric(18,6) NOT NULL DEFAULT 0 CHECK (min_lot >= 0),
  lot_multiple     numeric(18,6) NOT NULL DEFAULT 0 CHECK (lot_multiple >= 0),
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, sku_id, branch_id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);

-- ---- warehouse capacity (UC-314) ---------------------------------------------------------------------------------------------------------------
CREATE TABLE inventory.warehouse_capacity (
  tenant_id     uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  max_qty       numeric(18,6) NOT NULL CHECK (max_qty > 0),   -- in base units of the stock held
  enforced      boolean NOT NULL DEFAULT false,               -- true: a receipt or inward transfer beyond the limit is refused
  warn_pct      integer NOT NULL DEFAULT 90 CHECK (warn_pct BETWEEN 1 AND 100),
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, warehouse_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id)
);

-- ---- cycle-count plans (UC-315) --------------------------------------------------------------------------------------------------------------------
CREATE TABLE inventory.cycle_plan (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  warehouse_id     uuid NOT NULL,
  name             text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  abc_class        text NOT NULL CHECK (abc_class IN ('A','B','C','ALL')),
  frequency_days   integer NOT NULL CHECK (frequency_days BETWEEN 1 AND 366),
  next_due         date NOT NULL,
  last_count_id    uuid,
  last_run_on      date,
  active           boolean NOT NULL DEFAULT true,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id)
);

-- ---- stock discrepancy investigations (UC-310) ---------------------------------------------------------------------------------------------------
CREATE TABLE inventory.stock_investigation (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  number          text NOT NULL,
  warehouse_id    uuid NOT NULL,
  sku_id          uuid NOT NULL,
  batch_id        uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  source          text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL','INTEGRITY','COUNT')),
  system_qty      numeric(18,6) NOT NULL,
  ledger_qty      numeric(18,6),
  summary         text NOT NULL CHECK (length(summary) BETWEEN 3 AND 500),
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ASSIGNED','RESOLVED','CANCELLED')),
  assigned_to     uuid,
  opened_by       uuid NOT NULL,
  opened_at       timestamptz NOT NULL DEFAULT now(),
  resolution      text CHECK (resolution IS NULL OR resolution IN ('NO_ACTION','ADJUSTED')),
  found_qty       numeric(18,6) CHECK (found_qty IS NULL OR found_qty >= 0),
  finding         text,
  adjustment_id   uuid,
  resolved_by     uuid,
  resolved_at     timestamptz,
  version         integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT inv_resolved_has_finding CHECK (status <> 'RESOLVED' OR (finding IS NOT NULL AND length(finding) >= 3 AND resolution IS NOT NULL))
);
CREATE UNIQUE INDEX stock_investigation_one_open ON inventory.stock_investigation (tenant_id, warehouse_id, sku_id, batch_id) WHERE status IN ('OPEN','ASSIGNED');

GRANT SELECT, INSERT, UPDATE ON inventory.branch_transfer, inventory.branch_transfer_slice, inventory.planning_policy, inventory.warehouse_capacity,
      inventory.cycle_plan, inventory.stock_investigation TO agro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON inventory.branch_transfer_line TO agro_app;
GRANT DELETE ON inventory.planning_policy, inventory.warehouse_capacity, inventory.cycle_plan TO agro_app;
SELECT shared.apply_tenant_rls('inventory.branch_transfer');
SELECT shared.apply_tenant_rls('inventory.branch_transfer_line');
SELECT shared.apply_tenant_rls('inventory.branch_transfer_slice');
SELECT shared.apply_tenant_rls('inventory.planning_policy');
SELECT shared.apply_tenant_rls('inventory.warehouse_capacity');
SELECT shared.apply_tenant_rls('inventory.cycle_plan');
SELECT shared.apply_tenant_rls('inventory.stock_investigation');
