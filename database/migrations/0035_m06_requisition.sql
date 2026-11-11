-- 0035 M06 purchase requisition (UC-093) and its approval (UC-094).
-- A requisition asks for goods before any supplier is chosen. DRAFT -> SUBMITTED -> APPROVED | REJECTED (decided by a DIFFERENT person) | CANCELLED. An approved one is later turned into a purchase order (CONVERTED).

CREATE TABLE procurement.requisition (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  number         text NOT NULL,
  branch_id      uuid NOT NULL,
  needed_by      date,
  status         text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','CANCELLED','CONVERTED')),
  reason         text CHECK (reason IS NULL OR length(reason) <= 500),
  source         text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL','LOW_STOCK')),
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  submitted_at   timestamptz,
  decided_by     uuid,
  decided_at     timestamptz,
  decision_note  text,
  po_id          uuid,
  version        integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  CONSTRAINT requisition_maker_checker CHECK (decided_by IS NULL OR decided_by <> created_by),
  CONSTRAINT requisition_rejected_has_note CHECK (status <> 'REJECTED' OR (decision_note IS NOT NULL AND length(decision_note) >= 3))
);
CREATE TABLE procurement.requisition_line (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL,
  requisition_id       uuid NOT NULL,
  line_no              integer NOT NULL CHECK (line_no >= 1),
  sku_id               uuid NOT NULL,
  qty                  numeric(18,6) NOT NULL CHECK (qty > 0),
  preferred_supplier_id uuid,
  note                 text CHECK (note IS NULL OR length(note) <= 300),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, requisition_id, line_no),
  FOREIGN KEY (tenant_id, requisition_id) REFERENCES procurement.requisition (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, preferred_supplier_id) REFERENCES procurement.supplier (tenant_id, id)
);
GRANT SELECT, INSERT, UPDATE ON procurement.requisition TO agro_app;
GRANT SELECT, INSERT, DELETE ON procurement.requisition_line TO agro_app;
SELECT shared.apply_tenant_rls('procurement.requisition');
SELECT shared.apply_tenant_rls('procurement.requisition_line');
