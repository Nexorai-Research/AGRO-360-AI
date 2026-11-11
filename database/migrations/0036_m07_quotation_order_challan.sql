-- 0036 M07 quotation (UC-122), sales order / seasonal booking (UC-123), conversion to invoice (UC-125), delivery challan (UC-126).
-- A quotation or order never moves stock or money. Converting one finalises a normal invoice through the golden path and links the two (the invoice keeps source_type / source_id).

CREATE TABLE sales.sales_document (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('QUOTATION','ORDER')),
  number           text NOT NULL,
  branch_id        uuid NOT NULL,
  customer_id      uuid,
  party_name       text CHECK (party_name IS NULL OR length(party_name) BETWEEN 2 AND 120),
  status           text NOT NULL CHECK (status IN ('DRAFT','SENT','ACCEPTED','REJECTED','OPEN','CONVERTED','CANCELLED')),
  valid_until      date,
  expected_date    date,
  notes            text CHECK (notes IS NULL OR length(notes) <= 1000),
  reason           text CHECK (reason IS NULL OR length(reason) <= 500),
  tax_total        numeric(19,4) NOT NULL DEFAULT 0,
  total            numeric(19,4) NOT NULL DEFAULT 0,
  from_quotation_id uuid,
  converted_type   text CHECK (converted_type IS NULL OR converted_type IN ('ORDER','INVOICE')),
  converted_id     uuid,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  version          integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  CONSTRAINT doc_has_party CHECK (customer_id IS NOT NULL OR party_name IS NOT NULL),
  CONSTRAINT doc_status_by_kind CHECK ((kind = 'QUOTATION' AND status IN ('DRAFT','SENT','ACCEPTED','REJECTED','CONVERTED','CANCELLED')) OR (kind = 'ORDER' AND status IN ('OPEN','CONVERTED','CANCELLED'))),
  CONSTRAINT doc_converted_has_target CHECK (status <> 'CONVERTED' OR converted_id IS NOT NULL)
);
CREATE INDEX sales_document_status ON sales.sales_document (tenant_id, kind, status, created_at);
CREATE TABLE sales.sales_document_line (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  document_id   uuid NOT NULL,
  line_no       integer NOT NULL CHECK (line_no >= 1),
  sku_id        uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  uom_id        uuid,
  qty           numeric(18,6) NOT NULL CHECK (qty > 0),
  unit_price    numeric(19,4) NOT NULL CHECK (unit_price >= 0),
  discount_pct  numeric(7,4) CHECK (discount_pct IS NULL OR discount_pct BETWEEN 0 AND 100),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, document_id, line_no),
  FOREIGN KEY (tenant_id, document_id) REFERENCES sales.sales_document (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id)
);

CREATE TABLE sales.delivery_challan (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  number           text NOT NULL,
  branch_id        uuid NOT NULL,
  source_type      text NOT NULL CHECK (source_type IN ('INVOICE','ORDER')),
  source_id        uuid NOT NULL,
  vehicle_no       text CHECK (vehicle_no IS NULL OR length(vehicle_no) <= 20),
  transporter      text CHECK (transporter IS NULL OR length(transporter) <= 100),
  driver_name      text CHECK (driver_name IS NULL OR length(driver_name) <= 100),
  status           text NOT NULL DEFAULT 'DISPATCHED' CHECK (status IN ('DISPATCHED','DELIVERED','RETURNED','CANCELLED')),
  dispatched_at    timestamptz NOT NULL DEFAULT now(),
  delivered_at     timestamptz,
  received_by_name text CHECK (received_by_name IS NULL OR length(received_by_name) <= 100),
  note             text CHECK (note IS NULL OR length(note) <= 500),
  created_by       uuid NOT NULL,
  version          integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  CONSTRAINT challan_delivered_has_receiver CHECK (status <> 'DELIVERED' OR (delivered_at IS NOT NULL AND received_by_name IS NOT NULL))
);
-- one live challan per source: a second dispatch of the same document needs the first to be returned or cancelled
CREATE UNIQUE INDEX challan_one_live ON sales.delivery_challan (tenant_id, source_type, source_id) WHERE status IN ('DISPATCHED','DELIVERED');

GRANT SELECT, INSERT, UPDATE ON sales.sales_document, sales.delivery_challan TO agro_app;
GRANT SELECT, INSERT ON sales.sales_document_line TO agro_app;
SELECT shared.apply_tenant_rls('sales.sales_document');
SELECT shared.apply_tenant_rls('sales.sales_document_line');
SELECT shared.apply_tenant_rls('sales.delivery_challan');
