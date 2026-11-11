-- 0051 M05 loading and unloading record (UC-G06, draft use case): who loaded or unloaded which goods on which vehicle, when, optionally tied to a receipt, dispatch or transfer.
-- It records the physical work only; it moves no stock. OPEN -> COMPLETED | CANCELLED.

CREATE TABLE inventory.loading_record (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  number        text NOT NULL,
  branch_id     uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  direction     text NOT NULL CHECK (direction IN ('LOADING','UNLOADING')),
  vehicle_no    text NOT NULL CHECK (length(vehicle_no) BETWEEN 3 AND 20),
  driver_name   text CHECK (driver_name IS NULL OR length(driver_name) <= 100),
  workers       text[] NOT NULL DEFAULT '{}' CHECK (cardinality(workers) <= 30),
  source_type   text CHECK (source_type IS NULL OR source_type IN ('GRN','DISPATCH','TRANSFER','OTHER')),
  source_id     uuid,
  note          text CHECK (note IS NULL OR length(note) <= 500),
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','COMPLETED','CANCELLED')),
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  created_by    uuid NOT NULL,
  version       integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  CONSTRAINT loading_source_pair CHECK ((source_type IS NULL) = (source_id IS NULL)),
  CONSTRAINT loading_finished_when_done CHECK ((status = 'COMPLETED') = (finished_at IS NOT NULL) OR status = 'CANCELLED')
);
CREATE TABLE inventory.loading_record_line (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  record_id   uuid NOT NULL,
  line_no     integer NOT NULL CHECK (line_no >= 1),
  sku_id      uuid NOT NULL,
  qty         numeric(18,6) NOT NULL CHECK (qty > 0),
  packages    integer CHECK (packages IS NULL OR packages > 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, record_id, line_no),
  FOREIGN KEY (tenant_id, record_id) REFERENCES inventory.loading_record (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);
GRANT SELECT, INSERT, UPDATE ON inventory.loading_record TO agro_app;
GRANT SELECT, INSERT ON inventory.loading_record_line TO agro_app;
SELECT shared.apply_tenant_rls('inventory.loading_record');
SELECT shared.apply_tenant_rls('inventory.loading_record_line');
