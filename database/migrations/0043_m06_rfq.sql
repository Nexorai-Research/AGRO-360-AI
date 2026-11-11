-- 0043 M06 supplier quotation request (RFQ), quotes, comparison and award (UC-G04, UC-G05).
-- DRAFT -> SENT (suppliers invited) -> CLOSED (quoting ended) -> AWARDED by a DIFFERENT person (database CHECK) | CANCELLED. Awarding raises one DRAFT purchase order per winning supplier.

CREATE TABLE procurement.rfq (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  number        text NOT NULL,
  branch_id     uuid NOT NULL,
  status        text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SENT','CLOSED','AWARDED','CANCELLED')),
  quote_by      date,
  needed_by     date,
  note          text CHECK (note IS NULL OR length(note) <= 500),
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  awarded_by    uuid,
  awarded_at    timestamptz,
  version       integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  CONSTRAINT rfq_maker_checker CHECK (awarded_by IS NULL OR awarded_by <> created_by)
);
CREATE TABLE procurement.rfq_line (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  rfq_id     uuid NOT NULL,
  line_no    integer NOT NULL CHECK (line_no >= 1),
  sku_id     uuid NOT NULL,
  qty        numeric(18,6) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, rfq_id, line_no),
  UNIQUE (tenant_id, rfq_id, sku_id),
  FOREIGN KEY (tenant_id, rfq_id) REFERENCES procurement.rfq (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);
CREATE TABLE procurement.rfq_quote (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  rfq_id         uuid NOT NULL,
  supplier_id    uuid NOT NULL,
  valid_until    date,
  delivery_days  integer CHECK (delivery_days IS NULL OR delivery_days BETWEEN 0 AND 365),
  payment_terms  text CHECK (payment_terms IS NULL OR length(payment_terms) <= 200),
  note           text CHECK (note IS NULL OR length(note) <= 500),
  entered_by     uuid NOT NULL,
  entered_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, rfq_id, supplier_id),
  FOREIGN KEY (tenant_id, rfq_id) REFERENCES procurement.rfq (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id)
);
CREATE TABLE procurement.rfq_quote_line (
  tenant_id    uuid NOT NULL,
  quote_id     uuid NOT NULL,
  rfq_line_id  uuid NOT NULL,
  unit_price   numeric(19,4) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (tenant_id, quote_id, rfq_line_id),
  FOREIGN KEY (tenant_id, quote_id) REFERENCES procurement.rfq_quote (tenant_id, id),
  FOREIGN KEY (tenant_id, rfq_line_id) REFERENCES procurement.rfq_line (tenant_id, id)
);
CREATE TABLE procurement.rfq_award (
  tenant_id    uuid NOT NULL,
  rfq_id       uuid NOT NULL,
  rfq_line_id  uuid NOT NULL,
  quote_id     uuid NOT NULL,
  reason       text CHECK (reason IS NULL OR length(reason) <= 300),
  po_id        uuid,
  PRIMARY KEY (tenant_id, rfq_line_id),
  FOREIGN KEY (tenant_id, rfq_id) REFERENCES procurement.rfq (tenant_id, id),
  FOREIGN KEY (tenant_id, quote_id) REFERENCES procurement.rfq_quote (tenant_id, id)
);
CREATE TABLE procurement.rfq_supplier (
  tenant_id    uuid NOT NULL,
  rfq_id       uuid NOT NULL,
  supplier_id  uuid NOT NULL,
  PRIMARY KEY (tenant_id, rfq_id, supplier_id),
  FOREIGN KEY (tenant_id, rfq_id) REFERENCES procurement.rfq (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id)
);
GRANT SELECT, INSERT, UPDATE ON procurement.rfq TO agro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON procurement.rfq_quote, procurement.rfq_quote_line TO agro_app;
GRANT SELECT, INSERT, DELETE ON procurement.rfq_line, procurement.rfq_supplier TO agro_app;
GRANT SELECT, INSERT, UPDATE ON procurement.rfq_award TO agro_app;
SELECT shared.apply_tenant_rls('procurement.rfq');
SELECT shared.apply_tenant_rls('procurement.rfq_line');
SELECT shared.apply_tenant_rls('procurement.rfq_quote');
SELECT shared.apply_tenant_rls('procurement.rfq_quote_line');
SELECT shared.apply_tenant_rls('procurement.rfq_award');
SELECT shared.apply_tenant_rls('procurement.rfq_supplier');
