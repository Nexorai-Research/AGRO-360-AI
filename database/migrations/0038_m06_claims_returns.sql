-- 0038 M06 receipt discrepancies and supplier claims (UC-100, UC-296, UC-311) and the debit-note settlement lifecycle (UC-103, UC-298, D2802).
-- A claim is raised against a posted goods receipt line for a shortage, excess, wrong item, batch mismatch, or rejected / damaged quantity. It is sent to the supplier, then resolved
-- (credit note, replacement, accepted) or written off by a DIFFERENT user. Rejected / damaged goods were never booked at cost, so a write-off has no ledger effect.

CREATE TABLE procurement.receipt_claim (
  tenant_id        uuid NOT NULL REFERENCES platform.tenant(id),
  id               uuid NOT NULL,
  number           text NOT NULL,
  grn_id           uuid NOT NULL,
  grn_line_id      uuid NOT NULL,
  supplier_id      uuid NOT NULL,
  branch_id        uuid NOT NULL,
  sku_id           uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('SHORT','EXCESS','WRONG_ITEM','BATCH_MISMATCH','REJECTED','DAMAGED')),
  qty              numeric(18,6) NOT NULL CHECK (qty > 0),
  value            numeric(19,4) NOT NULL CHECK (value >= 0),
  status           text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLAIMED','RESOLVED','WRITTEN_OFF')),
  resolution       text CHECK (resolution IS NULL OR resolution IN ('CREDIT_NOTE','REPLACEMENT','ACCEPTED_BY_SUPPLIER','RETURNED_TO_SUPPLIER')),
  resolved_amount  numeric(19,4) CHECK (resolved_amount IS NULL OR resolved_amount >= 0),
  reference        text CHECK (reference IS NULL OR length(reference) <= 100),
  note             text CHECK (note IS NULL OR length(note) <= 500),
  raised_by        uuid NOT NULL,
  raised_at        timestamptz NOT NULL DEFAULT now(),
  claimed_at       timestamptz,
  decided_by       uuid,
  decided_at       timestamptz,
  decision_note    text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  version          integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, grn_id) REFERENCES procurement.grn (tenant_id, id),
  FOREIGN KEY (tenant_id, grn_line_id) REFERENCES procurement.grn_line (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT claim_writeoff_checker CHECK (status <> 'WRITTEN_OFF' OR (decided_by IS NOT NULL AND decided_by <> raised_by AND decision_note IS NOT NULL AND length(decision_note) >= 3)),
  CONSTRAINT claim_resolved_has_resolution CHECK (status <> 'RESOLVED' OR resolution IS NOT NULL)
);
CREATE INDEX receipt_claim_open ON procurement.receipt_claim (tenant_id, supplier_id, status);
CREATE INDEX receipt_claim_line ON procurement.receipt_claim (tenant_id, grn_line_id, kind);

-- One row per debit note once it moves past ISSUED. A purchase return itself is immutable; this row carries its settlement.
CREATE TABLE procurement.return_settlement (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  return_id         uuid NOT NULL,
  status            text NOT NULL CHECK (status IN ('ACKNOWLEDGED','DISPUTED','AWAITING_REPLACEMENT','SETTLED')),
  supplier_ref      text CHECK (supplier_ref IS NULL OR length(supplier_ref) <= 100),
  dispute_note      text CHECK (dispute_note IS NULL OR length(dispute_note) <= 500),
  mode              text CHECK (mode IS NULL OR mode IN ('CREDIT_NOTE','REPLACEMENT')),
  credit_note_no    text CHECK (credit_note_no IS NULL OR length(credit_note_no) <= 60),
  credit_note_date  date,
  credit_amount     numeric(19,4) CHECK (credit_amount IS NULL OR credit_amount >= 0),
  price_difference  numeric(19,4),
  replacement_due   numeric(18,6) CHECK (replacement_due IS NULL OR replacement_due > 0),
  replacement_got   numeric(18,6) NOT NULL DEFAULT 0 CHECK (replacement_got >= 0),
  updated_by        uuid NOT NULL,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  settled_at        timestamptz,
  PRIMARY KEY (tenant_id, return_id),
  FOREIGN KEY (tenant_id, return_id) REFERENCES procurement.purchase_return (tenant_id, id)
);

CREATE TABLE procurement.return_replacement (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  return_id   uuid NOT NULL,
  grn_id      uuid NOT NULL,
  qty         numeric(18,6) NOT NULL CHECK (qty > 0),
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, return_id, grn_id),
  FOREIGN KEY (tenant_id, return_id) REFERENCES procurement.purchase_return (tenant_id, id),
  FOREIGN KEY (tenant_id, grn_id) REFERENCES procurement.grn (tenant_id, id)
);

GRANT SELECT, INSERT, UPDATE ON procurement.receipt_claim, procurement.return_settlement TO agro_app;
GRANT SELECT, INSERT ON procurement.return_replacement TO agro_app;
SELECT shared.apply_tenant_rls('procurement.receipt_claim');
SELECT shared.apply_tenant_rls('procurement.return_settlement');
SELECT shared.apply_tenant_rls('procurement.return_replacement');
