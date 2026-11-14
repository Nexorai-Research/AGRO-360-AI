-- 0072 Prompt 08 (owner-approved C3): UC-356 supplier-side credit / debit adjustments (M06).
-- Additive only. Rollback = drop procurement.supplier_adjustment, restore the 3-value bill kind check, remove the permission (no rows exist before first use).
--
-- Vocabulary (GST names in brackets): REDUCTION = the supplier lowers what we owe on ONE posted bill [the supplier's credit note]; INCREASE = we owe more [the supplier's debit note].
--   REDUCTION  -> this table subtracts from that bill's outstanding (the same way a purchase return does; see payables-sql.ts).
--   INCREASE   -> becomes a posted purchase_bill of the new kind 'ADJUSTMENT' (no lines), so payments, ageing, ledger and TDS treat it like any bill, exactly as the OPENING kind already does.
-- Tax: a note carries tax ONLY when it is backed by the supplier's own GST document (number + date, entered from that document). The system never derives tax or ITC eligibility / timing (Section 16(4)).

ALTER TABLE procurement.purchase_bill DROP CONSTRAINT purchase_bill_kind_check;
ALTER TABLE procurement.purchase_bill ADD CONSTRAINT purchase_bill_kind_check CHECK (kind IN ('BILL','DIRECT','OPENING','ADJUSTMENT'));

CREATE TABLE procurement.supplier_adjustment (
  tenant_id         uuid NOT NULL,
  id                uuid NOT NULL,
  number            text NOT NULL,                                  -- own series SA-000001
  supplier_id       uuid NOT NULL,
  branch_id         uuid NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('REDUCTION','INCREASE')),
  bill_id           uuid,                                           -- REDUCTION: the bill it lowers; INCREASE: the bill row it created
  taxable           numeric(19,4) NOT NULL CHECK (taxable >= 0),
  cgst              numeric(19,4) NOT NULL DEFAULT 0 CHECK (cgst >= 0),
  sgst              numeric(19,4) NOT NULL DEFAULT 0 CHECK (sgst >= 0),
  igst              numeric(19,4) NOT NULL DEFAULT 0 CHECK (igst >= 0),
  tax_total         numeric(19,4) NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  total             numeric(19,4) NOT NULL CHECK (total > 0),
  account_code      text NOT NULL,                                  -- the expense / variance account on the other side of payables
  gst_document      boolean NOT NULL DEFAULT false,                 -- true = backed by the supplier's GST credit / debit note (number and date below)
  supplier_doc_no   text CHECK (supplier_doc_no IS NULL OR length(btrim(supplier_doc_no)) BETWEEN 1 AND 60),
  supplier_doc_date date,
  reason            text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  adjustment_date   date NOT NULL,
  idempotency_key   text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 100),
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, idempotency_key),                              -- a retried request cannot post twice
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES procurement.purchase_bill (tenant_id, id),
  CONSTRAINT adjustment_total_identity CHECK (tax_total = cgst + sgst + igst AND total = taxable + tax_total),
  CONSTRAINT adjustment_tax_needs_document CHECK (tax_total = 0 OR gst_document),                       -- no GST document, no tax effect (no ITC change)
  CONSTRAINT adjustment_document_complete CHECK (NOT gst_document OR (supplier_doc_no IS NOT NULL AND supplier_doc_date IS NOT NULL)),
  CONSTRAINT adjustment_one_tax_kind CHECK (igst = 0 OR (cgst = 0 AND sgst = 0)),                      -- inter-state (IGST) or intra-state (CGST + SGST), never both
  CONSTRAINT adjustment_reduction_has_bill CHECK (kind <> 'REDUCTION' OR bill_id IS NOT NULL)
);
CREATE INDEX supplier_adjustment_supplier ON procurement.supplier_adjustment (tenant_id, supplier_id, adjustment_date);
CREATE INDEX supplier_adjustment_bill ON procurement.supplier_adjustment (tenant_id, bill_id) WHERE kind = 'REDUCTION';
-- A supplier's own document number is recorded once per supplier (a credit / debit note cannot be keyed in twice).
CREATE UNIQUE INDEX supplier_adjustment_doc ON procurement.supplier_adjustment (tenant_id, supplier_id, upper(supplier_doc_no)) WHERE supplier_doc_no IS NOT NULL;
CREATE TRIGGER supplier_adjustment_immutable BEFORE UPDATE OR DELETE ON procurement.supplier_adjustment FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('procurement.supplier_adjustment');
GRANT SELECT, INSERT ON procurement.supplier_adjustment TO agro_app;

-- numbers: a counter row per tenant, taken with a row lock (the same pattern as credit.counter)
CREATE TABLE procurement.adjustment_counter (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  last_no   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id)
);
SELECT shared.apply_tenant_rls('procurement.adjustment_counter');
GRANT SELECT, INSERT, UPDATE ON procurement.adjustment_counter TO agro_app;

-- permission: controlled act (reason mandatory, audited); the franchise admin holds it by default
INSERT INTO identity.permission (code, module, description) VALUES
  ('purchase.supplier.adjustment', 'purchase', 'Record a supplier credit or debit note adjustment against a supplier account (UC-356)')
ON CONFLICT (code) DO NOTHING;
INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, 'purchase.supplier.adjustment' FROM identity.role r WHERE r.is_system AND r.system_key = 'franchise_admin'
ON CONFLICT DO NOTHING;
