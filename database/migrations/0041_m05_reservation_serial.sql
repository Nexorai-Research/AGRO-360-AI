-- 0041 M05 stock reservation (UC-082, UC-299, UC-312), serial numbers (UC-083). Genealogy (UC-308) and barcode scan (UC-089) read existing tables.
-- A reservation holds quantity by batch (FEFO) and keeps stock_balance.reserved in step, inside the same transaction; it ends FULFILLED (consumed by a sale),
-- RELEASED (by a person) or EXPIRED (by the job). Serials are a registry per product: unique per product, with an append-only event trail.

CREATE TABLE inventory.stock_reservation (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  number        text NOT NULL,
  branch_id     uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  sku_id        uuid NOT NULL,
  qty           numeric(18,6) NOT NULL CHECK (qty > 0),
  purpose       text NOT NULL CHECK (purpose IN ('SALES_ORDER','CUSTOMER_HOLD','OTHER')),
  ref_type      text CHECK (ref_type IS NULL OR length(ref_type) <= 60),
  ref_id        uuid,
  note          text CHECK (note IS NULL OR length(note) <= 300),
  status        text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','FULFILLED','RELEASED','EXPIRED')),
  expires_at    timestamptz NOT NULL,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz,
  closed_by     uuid,
  close_note    text CHECK (close_note IS NULL OR length(close_note) <= 300),
  fulfilled_source_id uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT reservation_closed_has_time CHECK (status = 'ACTIVE' OR closed_at IS NOT NULL)
);
CREATE INDEX stock_reservation_open ON inventory.stock_reservation (tenant_id, expires_at) WHERE status = 'ACTIVE';
CREATE INDEX stock_reservation_ref ON inventory.stock_reservation (tenant_id, ref_type, ref_id);

CREATE TABLE inventory.stock_reservation_line (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  reservation_id  uuid NOT NULL,
  batch_id        uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  qty             numeric(18,6) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, reservation_id, batch_id),
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES inventory.stock_reservation (tenant_id, id)
);

CREATE TABLE inventory.serial (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  sku_id         uuid NOT NULL,
  serial_no      text NOT NULL CHECK (serial_no ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$'),
  batch_id       uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  warehouse_id   uuid NOT NULL,
  status         text NOT NULL DEFAULT 'IN_STOCK' CHECK (status IN ('IN_STOCK','SOLD','SCRAPPED')),
  sold_source_type text,
  sold_source_id   uuid,
  sold_party_id    uuid,
  sold_at          timestamptz,
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sku_id, serial_no),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  CONSTRAINT serial_sold_has_source CHECK (status <> 'SOLD' OR (sold_source_type IS NOT NULL AND sold_source_id IS NOT NULL AND sold_at IS NOT NULL))
);
CREATE INDEX serial_by_state ON inventory.serial (tenant_id, sku_id, warehouse_id, status);
CREATE INDEX serial_by_sale ON inventory.serial (tenant_id, sold_source_id) WHERE sold_source_id IS NOT NULL;

CREATE TABLE inventory.serial_event (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  serial_id     uuid NOT NULL,
  event         text NOT NULL CHECK (event IN ('RECEIVED','SOLD','RETURNED','SCRAPPED')),
  warehouse_id  uuid NOT NULL,
  source_type   text,
  source_id     uuid,
  note          text CHECK (note IS NULL OR length(note) <= 300),
  at            timestamptz NOT NULL DEFAULT now(),
  by_user       uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, serial_id) REFERENCES inventory.serial (tenant_id, id)
);
CREATE TRIGGER serial_event_immutable BEFORE UPDATE OR DELETE ON inventory.serial_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

GRANT SELECT, INSERT, UPDATE ON inventory.stock_reservation, inventory.serial TO agro_app;
GRANT SELECT, INSERT ON inventory.stock_reservation_line, inventory.serial_event TO agro_app;
SELECT shared.apply_tenant_rls('inventory.stock_reservation');
SELECT shared.apply_tenant_rls('inventory.stock_reservation_line');
SELECT shared.apply_tenant_rls('inventory.serial');
SELECT shared.apply_tenant_rls('inventory.serial_event');
