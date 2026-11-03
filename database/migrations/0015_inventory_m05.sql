-- 0015 M05 Inventory, Batch & Warehouse - R1 slice (UC-066..071, 075..079, 081, 084, 302).
-- Design record: docs/adr/0007-m05-inventory-batch-warehouse.md. The movement ledger and balance projection from 0003 are extended, never rewritten.

-- ---- ledger additions ----------------------------------------------------------------------------------------------------------------------
-- business_date is the accounting date of the movement (opening stock "as on", invoice date); posted_at stays the system timestamp (INV-08 time rule).
ALTER TABLE inventory.stock_movement
  ADD COLUMN business_date date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata')::date),
  ADD COLUMN reason_code   text CHECK (reason_code IS NULL OR length(reason_code) <= 40),
  ADD COLUMN memo          text CHECK (memo IS NULL OR length(memo) <= 500);
CREATE INDEX stock_movement_date ON inventory.stock_movement (tenant_id, sku_id, business_date, posted_at);

ALTER TABLE inventory.batch
  ADD COLUMN received_date      date,
  ADD COLUMN unit_cost          numeric(19,6) CHECK (unit_cost IS NULL OR unit_cost >= 0),
  ADD COLUMN status_reason      text CHECK (status_reason IS NULL OR length(status_reason) <= 500),
  ADD COLUMN status_changed_at  timestamptz,
  ADD COLUMN status_changed_by  uuid,
  ADD COLUMN version            integer NOT NULL DEFAULT 1,
  ADD COLUMN created_at         timestamptz NOT NULL DEFAULT now();

-- Every state change of a batch (UC-078): who blocked / released / extended it and why.
CREATE TABLE inventory.batch_event (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  batch_id     uuid NOT NULL,
  event_type   text NOT NULL CHECK (event_type IN ('EXPIRED','BLOCKED','UNBLOCKED','EXTENDED')),
  from_status  text NOT NULL,
  to_status    text NOT NULL,
  old_expiry   date,
  new_expiry   date,
  reason       text,
  actor_id     uuid,
  at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES inventory.batch (tenant_id, id)
);
CREATE INDEX batch_event_batch ON inventory.batch_event (tenant_id, batch_id, at);

-- Expiry extension (re-validation after re-testing) is a request that a DIFFERENT user approves (UC-078). The supporting document is held by reference only:
-- file storage is an open decision (M02-OD-14), so no upload is stored yet.
CREATE TABLE inventory.batch_extension (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  batch_id      uuid NOT NULL,
  old_expiry    date,
  new_expiry    date NOT NULL,
  reason        text NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
  document_ref  text NOT NULL CHECK (length(document_ref) BETWEEN 1 AND 200),
  status        text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  requested_by  uuid NOT NULL,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES inventory.batch (tenant_id, id),
  CONSTRAINT extension_maker_checker CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE UNIQUE INDEX batch_extension_one_pending ON inventory.batch_extension (tenant_id, batch_id) WHERE status = 'PENDING';

-- ---- UC-066 opening stock ----------------------------------------------------------------------------------------------------------------
CREATE TABLE inventory.opening_stock (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  branch_id     uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  as_on_date    date NOT NULL,
  total_value   numeric(19,4) NOT NULL CHECK (total_value >= 0),
  line_count    integer NOT NULL CHECK (line_count > 0),
  late          boolean NOT NULL DEFAULT false,            -- posted after other stock transactions existed in this warehouse (needs the late-opening permission + a reason)
  reason        text,
  journal_id    uuid,
  posted_by     uuid,
  posted_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  CONSTRAINT late_needs_reason CHECK (NOT late OR (reason IS NOT NULL AND length(reason) >= 3))
);
CREATE TABLE inventory.opening_stock_line (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  opening_id   uuid NOT NULL,
  sku_id       uuid NOT NULL,
  batch_id     uuid NOT NULL,
  qty          numeric(18,6) NOT NULL CHECK (qty > 0),
  unit_cost    numeric(19,6) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, opening_id) REFERENCES inventory.opening_stock (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);

-- ---- UC-070 stock adjustment with approval -----------------------------------------------------------------------------------------------
CREATE TABLE inventory.stock_adjustment (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  number        text NOT NULL,
  branch_id     uuid NOT NULL,
  reason_code   text NOT NULL CHECK (reason_code IN ('DAMAGE','LEAKAGE','THEFT','SAMPLE','FOUND','OTHER')),
  remarks       text CHECK (remarks IS NULL OR length(remarks) <= 500),
  status        text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','CANCELLED')),
  total_value   numeric(19,4) NOT NULL DEFAULT 0,          -- absolute value at the average cost when last priced (submission and approval)
  adjustment_date date NOT NULL,
  journal_id    uuid,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  submitted_at  timestamptz,
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  version       integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  CONSTRAINT adjustment_maker_checker CHECK (decided_by IS NULL OR decided_by <> created_by),
  CONSTRAINT rejected_has_note CHECK (status <> 'REJECTED' OR (decision_note IS NOT NULL AND length(decision_note) >= 3))
);
CREATE TABLE inventory.stock_adjustment_line (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  adjustment_id  uuid NOT NULL,
  line_no        integer NOT NULL,
  warehouse_id   uuid NOT NULL,
  sku_id         uuid NOT NULL,
  batch_id       uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  qty_delta      numeric(18,6) NOT NULL CHECK (qty_delta <> 0),
  unit_cost      numeric(19,6),                             -- set when posted (stock increases need an explicit cost; decreases use the average)
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, adjustment_id, line_no),
  FOREIGN KEY (tenant_id, adjustment_id) REFERENCES inventory.stock_adjustment (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);

-- ---- UC-071 warehouse transfer (INTERNAL now; BRANCH arrives with UC-072 in R5) ---------------------------------------------------------
CREATE TABLE inventory.stock_transfer (
  tenant_id         uuid NOT NULL,
  id                uuid NOT NULL,
  number            text NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('INTERNAL','BRANCH')),
  branch_id         uuid NOT NULL,                          -- source branch
  from_warehouse_id uuid NOT NULL,
  to_warehouse_id   uuid NOT NULL,
  status            text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','CANCELLED')),
  purpose           text NOT NULL DEFAULT 'TRANSFER' CHECK (purpose IN ('TRANSFER','QUARANTINE','DAMAGE')),
  reason_code       text CHECK (reason_code IS NULL OR length(reason_code) <= 40),
  remarks           text CHECK (remarks IS NULL OR length(remarks) <= 500),
  transfer_date     date NOT NULL,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, from_warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  FOREIGN KEY (tenant_id, to_warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  CONSTRAINT transfer_endpoints_differ CHECK (from_warehouse_id <> to_warehouse_id)
);
CREATE TABLE inventory.stock_transfer_line (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,                              -- also the source_line_id of the two paired movements
  transfer_id   uuid NOT NULL,
  sku_id        uuid NOT NULL,
  batch_id      uuid NOT NULL,
  qty           numeric(18,6) NOT NULL CHECK (qty > 0),
  unit_cost     numeric(19,6) NOT NULL,                     -- source average cost at dispatch: value moves at cost (D2902 section 3)
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, transfer_id) REFERENCES inventory.stock_transfer (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);

-- ---- UC-075 reorder rules; UC-076/077 alerts ---------------------------------------------------------------------------------------------
-- branch_id = zero-uuid is the product default; a branch row overrides it (missing branch level falls back to the default).
CREATE TABLE inventory.reorder_rule (
  tenant_id      uuid NOT NULL,
  sku_id         uuid NOT NULL,
  branch_id      uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  min_qty        numeric(18,6) NOT NULL CHECK (min_qty >= 0),
  reorder_level  numeric(18,6) NOT NULL CHECK (reorder_level >= 0),
  max_qty        numeric(18,6) NOT NULL CHECK (max_qty >= 0),
  reorder_qty    numeric(18,6) NOT NULL CHECK (reorder_qty >= 0),
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, sku_id, branch_id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT rule_order CHECK (min_qty <= reorder_level AND reorder_level <= max_qty)
);

CREATE TABLE inventory.alert (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  alert_type    text NOT NULL CHECK (alert_type IN ('LOW_STOCK','NEAR_EXPIRY')),
  sku_id        uuid NOT NULL,
  branch_id     uuid NOT NULL,
  batch_id      uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',   -- LOW_STOCK is per product and branch (zero batch); NEAR_EXPIRY is per batch
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  qty           numeric(18,6) NOT NULL,                     -- available quantity (LOW_STOCK) or quantity at risk (NEAR_EXPIRY) when last evaluated
  threshold     numeric(18,6),                              -- reorder level (LOW_STOCK)
  expiry_date   date,
  value_at_risk numeric(19,4),                              -- batch cost x quantity (NEAR_EXPIRY)
  opened_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz,
  close_reason  text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
-- "No duplicate open alerts": at most one OPEN alert per type, product, branch and batch (UC-076 validation).
CREATE UNIQUE INDEX alert_one_open ON inventory.alert (tenant_id, alert_type, sku_id, branch_id, batch_id) WHERE status = 'OPEN';

SELECT shared.apply_tenant_rls('inventory.batch_event');
SELECT shared.apply_tenant_rls('inventory.batch_extension');
SELECT shared.apply_tenant_rls('inventory.opening_stock');
SELECT shared.apply_tenant_rls('inventory.opening_stock_line');
SELECT shared.apply_tenant_rls('inventory.stock_adjustment');
SELECT shared.apply_tenant_rls('inventory.stock_adjustment_line');
SELECT shared.apply_tenant_rls('inventory.stock_transfer');
SELECT shared.apply_tenant_rls('inventory.stock_transfer_line');
SELECT shared.apply_tenant_rls('inventory.reorder_rule');
SELECT shared.apply_tenant_rls('inventory.alert');
GRANT SELECT, INSERT ON inventory.batch_event, inventory.opening_stock, inventory.opening_stock_line, inventory.stock_transfer_line TO agro_app;   -- documents are never edited
GRANT SELECT, INSERT, UPDATE ON inventory.batch_extension, inventory.stock_adjustment, inventory.stock_adjustment_line, inventory.stock_transfer,
      inventory.reorder_rule, inventory.alert TO agro_app;
GRANT DELETE ON inventory.stock_adjustment_line, inventory.reorder_rule TO agro_app;                                                     -- draft lines may be replaced; a branch rule may be removed (falls back to the default)

-- ---- permissions (catalogue) + grants to the system roles of existing franchises ----------------------------------------------------------------------
-- New franchises get the same grants from SYSTEM_ROLES (modules/identity/src/domain/identity.ts); this block brings existing ones in line.
INSERT INTO identity.permission (code, module, description) VALUES
  ('inventory.view',                 'inventory', 'View stock, the stock ledger, batches, alerts and movement history (UC-067, 068, 084)'),
  ('inventory.opening',              'inventory', 'Post opening stock (UC-066)'),
  ('inventory.opening.late',         'inventory', 'Post opening stock after other stock transactions exist, with a reason (UC-066)'),
  ('inventory.adjust.create',        'inventory', 'Create and submit stock adjustments (UC-070)'),
  ('inventory.adjust.approve',       'inventory', 'Approve or reject stock adjustments created by someone else (UC-070)'),
  ('inventory.transfer',             'inventory', 'Transfer stock between warehouses of a branch (UC-071)'),
  ('inventory.reorder.manage',       'inventory', 'Maintain reorder levels and see reorder suggestions (UC-075, 302)'),
  ('inventory.batch.manage',         'inventory', 'Block a batch and request an expiry extension (UC-078)'),
  ('inventory.batch.unblock',        'inventory', 'Release a blocked batch (UC-078)'),
  ('inventory.batch.extend.approve', 'inventory', 'Approve or reject an expiry extension requested by someone else (UC-078)'),
  ('inventory.damage',               'inventory', 'Move stock to damaged stock and write it off (UC-080)'),
  ('inventory.fefo.override',        'inventory', 'Choose a later-expiring batch than FEFO suggests, with a reason (UC-069)'),
  ('inventory.jobs.run',             'inventory', 'Run the stock jobs: expiry marking, near-expiry and low-stock alerts (UC-076..078)')
ON CONFLICT DO NOTHING;

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','inventory.view'),('franchise_admin','inventory.opening'),('franchise_admin','inventory.opening.late'),('franchise_admin','inventory.adjust.create'),
    ('franchise_admin','inventory.adjust.approve'),('franchise_admin','inventory.transfer'),('franchise_admin','inventory.reorder.manage'),('franchise_admin','inventory.batch.manage'),
    ('franchise_admin','inventory.batch.unblock'),('franchise_admin','inventory.batch.extend.approve'),('franchise_admin','inventory.damage'),('franchise_admin','inventory.fefo.override'),
    ('franchise_admin','inventory.jobs.run'),
    ('branch_manager','inventory.view'),('branch_manager','inventory.adjust.approve'),('branch_manager','inventory.reorder.manage'),('branch_manager','inventory.batch.manage'),
    ('branch_manager','inventory.batch.extend.approve'),
    ('inventory_keeper','inventory.view'),('inventory_keeper','inventory.opening'),('inventory_keeper','inventory.adjust.create'),('inventory_keeper','inventory.transfer'),
    ('inventory_keeper','inventory.reorder.manage'),('inventory_keeper','inventory.batch.manage'),('inventory_keeper','inventory.damage'),
    ('cashier','inventory.view'),('purchase_officer','inventory.view'),('purchase_officer','inventory.reorder.manage'),('accountant','inventory.view'),('auditor','inventory.view')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
