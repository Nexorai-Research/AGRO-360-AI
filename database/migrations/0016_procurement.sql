-- 0016 M06 Procurement & Suppliers (R2 slice): supplier master with contacts and verified bank accounts, purchase orders with revisions, goods receipts (GRN) with QC split and
-- batch/expiry, purchase bills with three-way match, purchase returns (debit notes), supplier payments with allocation, plus the M10 chart-of-accounts defaults those documents post to.
-- Same rules as earlier migrations: tenant_id on every row, composite keys and composite foreign keys, RLS forced, money exact (numeric), documents numbered by M03 series, posted
-- documents immutable. Stock facts live in M05 and journals in M10 (INV-08): this schema holds the procurement documents and references them by id only.
CREATE SCHEMA IF NOT EXISTS procurement;
GRANT USAGE ON SCHEMA procurement TO agro_app;

-- ---- settings (one row per franchise; thresholds are configuration, never hard-coded: D2703 section 5) -----------------------------------------------------------
CREATE TABLE procurement.setting (
  tenant_id             uuid PRIMARY KEY REFERENCES platform.tenant(id),
  allow_direct_purchase boolean NOT NULL DEFAULT true,                       -- UC-102: a franchise that requires a PO switches this off
  receipt_tolerance_pct numeric(7,4) NOT NULL DEFAULT 0 CHECK (receipt_tolerance_pct BETWEEN 0 AND 100),   -- UC-098: default 0 percent
  price_tolerance_pct   numeric(7,4) NOT NULL DEFAULT 0 CHECK (price_tolerance_pct BETWEEN 0 AND 100),     -- UC-101: bill rate vs PO rate
  version               integer NOT NULL DEFAULT 1,
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- ---- UC-091 / UC-092 suppliers ------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE procurement.supplier (
  tenant_id        uuid NOT NULL REFERENCES platform.tenant(id),
  id               uuid NOT NULL,
  code             text NOT NULL CHECK (code ~ '^SUP-[0-9]{5,}$'),
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  name_norm        text NOT NULL,                              -- lower-cased, punctuation and spaces removed: duplicate detection (D2703 section 3)
  type             text NOT NULL DEFAULT 'COMPANY' CHECK (type IN ('COMPANY','DISTRIBUTOR','WHOLESALER','LOCAL','OTHER')),
  gstin            text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  pan              text CHECK (pan IS NULL OR pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  state_code       text NOT NULL CHECK (state_code ~ '^[0-9]{2}$'),
  address          text CHECK (address IS NULL OR length(address) <= 500),
  credit_days      integer NOT NULL DEFAULT 0 CHECK (credit_days BETWEEN 0 AND 365),
  credit_limit     numeric(19,4) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  lead_time_days   integer CHECK (lead_time_days IS NULL OR lead_time_days BETWEEN 0 AND 365),
  payment_terms    text CHECK (payment_terms IS NULL OR length(payment_terms) <= 200),
  brand_ids        uuid[] NOT NULL DEFAULT '{}',
  tds_applicable   boolean NOT NULL DEFAULT false,             -- recorded only: the deduction itself belongs to M11 (UC-206)
  tcs_applicable   boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE','BLOCKED')),
  status_reason    text,
  version          integer NOT NULL DEFAULT 1,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  -- GSTIN state must match the state (UC-091 validation): the first two digits are the state code
  CONSTRAINT supplier_gstin_state CHECK (gstin IS NULL OR substr(gstin, 1, 2) = state_code)
);
CREATE INDEX supplier_name_norm ON procurement.supplier (tenant_id, name_norm);
CREATE INDEX supplier_gstin ON procurement.supplier (tenant_id, gstin) WHERE gstin IS NOT NULL;
CREATE TABLE procurement.supplier_contact (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  supplier_id uuid NOT NULL,
  role        text NOT NULL DEFAULT 'SALES' CHECK (role IN ('SALES','ACCOUNTS','DISPATCH','OTHER')),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  phone       text CHECK (phone IS NULL OR phone ~ '^[0-9+() -]{6,20}$'),
  email       text CHECK (email IS NULL OR email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  is_primary  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id)
);
CREATE TABLE procurement.supplier_bank (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  supplier_id    uuid NOT NULL,
  account_name   text NOT NULL CHECK (length(btrim(account_name)) BETWEEN 2 AND 120),
  account_no     text NOT NULL CHECK (account_no ~ '^[0-9A-Za-z]{6,34}$'),     -- sensitive: shown masked unless purchase.supplier.bank.view
  ifsc           text NOT NULL CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),         -- UC-092: 4 letters, 0, 6 alphanumerics
  bank_name      text CHECK (bank_name IS NULL OR length(bank_name) <= 80),
  status         text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','VERIFIED','RETIRED')),
  created_by     uuid NOT NULL,
  verified_by    uuid,
  verified_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id),
  -- fraud control: whoever added the account can never be the one who verifies it (INV-07)
  CONSTRAINT bank_maker_checker CHECK (verified_by IS NULL OR verified_by <> created_by),
  CONSTRAINT bank_verified_pair CHECK ((status = 'VERIFIED') = (verified_by IS NOT NULL) OR status = 'RETIRED')
);
CREATE UNIQUE INDEX supplier_bank_unique ON procurement.supplier_bank (tenant_id, supplier_id, account_no, ifsc) WHERE status <> 'RETIRED';

-- ---- UC-095 / UC-096 / UC-099 purchase orders (one row per revision; the number is shared by all revisions) -----------------------------------------------------
CREATE TABLE procurement.purchase_order (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  root_id         uuid NOT NULL,                  -- first revision of this order
  revision        integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  number          text,                           -- allocated when the first revision is approved (UC-096)
  branch_id       uuid NOT NULL,
  supplier_id     uuid NOT NULL,
  warehouse_id    uuid NOT NULL,
  order_date      date NOT NULL,
  expected_date   date,
  status          text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','SENT','PART_RECEIVED','RECEIVED','CLOSED','CANCELLED','SUPERSEDED')),
  intra_state     boolean NOT NULL,               -- CGST+SGST when true, IGST otherwise (decided from supplier state vs branch state on the order date)
  subtotal        numeric(19,4) NOT NULL DEFAULT 0,   -- sum of line taxable values after discount
  tax_total       numeric(19,4) NOT NULL DEFAULT 0,
  cgst            numeric(19,4) NOT NULL DEFAULT 0,
  sgst            numeric(19,4) NOT NULL DEFAULT 0,
  igst            numeric(19,4) NOT NULL DEFAULT 0,
  total           numeric(19,4) NOT NULL DEFAULT 0,
  notes           text CHECK (notes IS NULL OR length(notes) <= 1000),
  payload_hash    text,                           -- set on submit; approval binds to it (D2703 section 5)
  created_by      uuid NOT NULL,
  submitted_by    uuid,
  decided_by      uuid,                           -- NULL + auto_approved = approved inside the submitter's limit
  decided_at      timestamptz,
  auto_approved   boolean NOT NULL DEFAULT false,
  decision_note   text,
  approved_hash   text,
  reason          text,                           -- cancel / close-short reason
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  UNIQUE (tenant_id, root_id, revision),
  -- approval is made by someone other than the maker, except an in-limit auto-approval (INV-07)
  CONSTRAINT po_maker_checker CHECK (decided_by IS NULL OR decided_by <> submitted_by)
);
CREATE UNIQUE INDEX po_number_revision ON procurement.purchase_order (tenant_id, number, revision) WHERE number IS NOT NULL;
-- at most one open (not yet approved) revision per order
CREATE UNIQUE INDEX po_one_open_revision ON procurement.purchase_order (tenant_id, root_id) WHERE status IN ('DRAFT','SUBMITTED');
CREATE INDEX po_supplier ON procurement.purchase_order (tenant_id, supplier_id, status);
CREATE INDEX po_branch ON procurement.purchase_order (tenant_id, branch_id, status, order_date);
CREATE TABLE procurement.purchase_order_line (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  po_id          uuid NOT NULL,
  line_no        integer NOT NULL CHECK (line_no >= 1),
  carried_from   uuid,                            -- the same line in the previous revision (receipts continue against it)
  sku_id         uuid NOT NULL,
  entered_uom_id uuid,
  entered_qty    numeric(18,6),
  qty            numeric(18,6) NOT NULL CHECK (qty > 0),          -- BASE units, converted with the factor valid on the order date
  rate           numeric(19,4) NOT NULL CHECK (rate >= 0),        -- per BASE unit
  discount_pct   numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  net_unit_cost  numeric(19,6) NOT NULL,                          -- rate after discount: what stock is valued at on receipt
  taxable        numeric(19,4) NOT NULL,
  tax_code       text,
  tax_pct        numeric(7,4) NOT NULL DEFAULT 0,
  tax_amount     numeric(19,4) NOT NULL DEFAULT 0,
  line_total     numeric(19,4) NOT NULL,
  received_qty   numeric(18,6) NOT NULL DEFAULT 0 CHECK (received_qty >= 0),   -- ACCEPTED quantity (D2704 section 4; D2704-OD-03 pending)
  closed_qty     numeric(18,6) NOT NULL DEFAULT 0 CHECK (closed_qty >= 0),     -- closed short with a reason (UC-099)
  last_price     numeric(19,4),                                    -- last posted purchase rate when the line was priced (UC-108), informational
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, po_id) REFERENCES procurement.purchase_order (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  UNIQUE (tenant_id, po_id, line_no)
);

CREATE TABLE procurement.po_send_log (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  po_id      uuid NOT NULL,
  channel    text NOT NULL CHECK (channel IN ('EMAIL','WHATSAPP','DOWNLOAD')),
  status     text NOT NULL CHECK (status IN ('QUEUED','SENT','FAILED','DOWNLOADED')),
  detail     text,
  sent_by    uuid NOT NULL,
  sent_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, po_id) REFERENCES procurement.purchase_order (tenant_id, id)
);

-- ---- UC-098 / UC-099 / UC-100 goods receipt -----------------------------------------------------------------------------------------------------------------
CREATE TABLE procurement.grn (
  tenant_id            uuid NOT NULL REFERENCES platform.tenant(id),
  id                   uuid NOT NULL,
  number               text,                       -- allocated when the receipt is posted
  po_id                uuid,
  supplier_id          uuid NOT NULL,
  branch_id            uuid NOT NULL,
  warehouse_id         uuid NOT NULL,              -- accepted goods: a sellable warehouse of the branch
  reject_warehouse_id  uuid,                       -- rejected / damaged goods: a non-sellable warehouse (UC-100)
  receipt_date         date NOT NULL,
  challan_no           text CHECK (challan_no IS NULL OR length(challan_no) <= 60),
  status               text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','RECEIVED','REVERSED','CANCELLED')),
  direct               boolean NOT NULL DEFAULT false,    -- created by a direct purchase (UC-102)
  value                numeric(19,4) NOT NULL DEFAULT 0,  -- accepted quantity x unit cost: the GRNI accrual
  notes                text CHECK (notes IS NULL OR length(notes) <= 1000),
  created_by           uuid NOT NULL,
  received_by          uuid,
  received_at          timestamptz,
  reversed_by          uuid,
  reversed_at          timestamptz,
  reversal_reason      text,
  version              integer NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, po_id) REFERENCES procurement.purchase_order (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  FOREIGN KEY (tenant_id, reject_warehouse_id) REFERENCES org.warehouse (tenant_id, id),
  CONSTRAINT grn_number_when_posted CHECK ((status IN ('RECEIVED','REVERSED')) = (number IS NOT NULL) OR status = 'CANCELLED')
);
CREATE UNIQUE INDEX grn_number_key ON procurement.grn (tenant_id, number) WHERE number IS NOT NULL;
CREATE INDEX grn_po ON procurement.grn (tenant_id, po_id);
CREATE INDEX grn_supplier ON procurement.grn (tenant_id, supplier_id, status);
CREATE TABLE procurement.grn_line (
  tenant_id          uuid NOT NULL,
  id                 uuid NOT NULL,
  grn_id             uuid NOT NULL,
  line_no            integer NOT NULL CHECK (line_no >= 1),
  po_line_id         uuid,
  sku_id             uuid NOT NULL,
  ordered_qty        numeric(18,6),                -- snapshot of the PO line at receipt, for the discrepancy view
  received_qty       numeric(18,6) NOT NULL CHECK (received_qty > 0),
  accepted_qty       numeric(18,6) NOT NULL CHECK (accepted_qty >= 0),
  rejected_qty       numeric(18,6) NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),
  damaged_qty        numeric(18,6) NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
  free_qty           numeric(18,6) NOT NULL DEFAULT 0 CHECK (free_qty >= 0),    -- scheme quantity: stock at zero cost, not part of the ordered quantity
  reject_reason      text CHECK (reject_reason IS NULL OR reject_reason IN ('DAMAGED','SHORT_EXPIRY','WRONG_ITEM','QUALITY','OTHER')),
  unit_cost          numeric(19,6) NOT NULL CHECK (unit_cost >= 0),            -- net of discount, before the bill (D2704 section 7)
  batch_no           text CHECK (batch_no IS NULL OR length(batch_no) BETWEEN 1 AND 60),
  mfg_date           date,
  expiry_date        date,
  batch_id           uuid,
  over_receipt       boolean NOT NULL DEFAULT false,
  exception_by       uuid,                         -- a different user approved the over-receipt (D2704 section 6)
  exception_note     text,
  accepted_source_id uuid NOT NULL,                -- movement source-line ids: one per stock movement this line makes
  free_source_id     uuid NOT NULL,
  reject_source_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, grn_id) REFERENCES procurement.grn (tenant_id, id),
  FOREIGN KEY (tenant_id, po_line_id) REFERENCES procurement.purchase_order_line (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  UNIQUE (tenant_id, grn_id, line_no),
  CONSTRAINT grn_quantity_identity CHECK (received_qty = accepted_qty + rejected_qty + damaged_qty),   -- D2704 section 4: enforced by the database too
  CONSTRAINT grn_reject_reason_needed CHECK (rejected_qty + damaged_qty = 0 OR reject_reason IS NOT NULL),
  CONSTRAINT grn_expiry_after_mfg CHECK (expiry_date IS NULL OR mfg_date IS NULL OR expiry_date >= mfg_date)
);
CREATE INDEX grn_line_po ON procurement.grn_line (tenant_id, po_line_id);

-- ---- UC-101 / UC-102 / UC-297 purchase bill with three-way match ----------------------------------------------------------------------------------------------
CREATE TABLE procurement.purchase_bill (
  tenant_id            uuid NOT NULL REFERENCES platform.tenant(id),
  id                   uuid NOT NULL,
  kind                 text NOT NULL DEFAULT 'BILL' CHECK (kind IN ('BILL','DIRECT','OPENING')),   -- OPENING = a supplier's opening balance, so ledger and aging treat it like a bill
  number               text,                       -- PURCHASE_BILL series, allocated on posting
  supplier_id          uuid NOT NULL,
  branch_id            uuid NOT NULL,
  supplier_invoice_no  text NOT NULL CHECK (length(btrim(supplier_invoice_no)) BETWEEN 1 AND 60),
  invoice_norm         text NOT NULL,              -- upper-cased, only letters and digits: 'inv/001' and 'INV 001' are the same invoice
  invoice_date         date NOT NULL,
  due_date             date NOT NULL,
  fy_label             text NOT NULL,
  status               text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','POSTED')),
  match_status         text NOT NULL DEFAULT 'MATCHED' CHECK (match_status IN ('MATCHED','VARIANCE','BLOCKED')),
  match_notes          jsonb NOT NULL DEFAULT '[]',
  override_by          uuid,                       -- variance accepted by a different user (UC-101)
  override_reason      text,
  intra_state          boolean NOT NULL,
  subtotal             numeric(19,4) NOT NULL DEFAULT 0,
  tax_total            numeric(19,4) NOT NULL DEFAULT 0,
  cgst                 numeric(19,4) NOT NULL DEFAULT 0,
  sgst                 numeric(19,4) NOT NULL DEFAULT 0,
  igst                 numeric(19,4) NOT NULL DEFAULT 0,
  total                numeric(19,4) NOT NULL DEFAULT 0,
  variance_total       numeric(19,4) NOT NULL DEFAULT 0,       -- billed less received value: posted to purchase price variance
  grni_total           numeric(19,4) NOT NULL DEFAULT 0,       -- the GRN accrual this bill reverses
  notes                text CHECK (notes IS NULL OR length(notes) <= 1000),
  posted_by            uuid,
  posted_at            timestamptz,
  created_by           uuid NOT NULL,
  version              integer NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  CONSTRAINT bill_override_maker_checker CHECK (override_by IS NULL OR override_by <> created_by),
  CONSTRAINT bill_number_when_posted CHECK ((status = 'POSTED') = (posted_at IS NOT NULL)),
  CONSTRAINT bill_due_after_invoice CHECK (due_date >= invoice_date)
);
-- UC-101: a duplicate supplier invoice number for the same supplier and financial year is blocked.
CREATE UNIQUE INDEX bill_supplier_invoice_key ON procurement.purchase_bill (tenant_id, supplier_id, fy_label, invoice_norm);
CREATE UNIQUE INDEX bill_number_key ON procurement.purchase_bill (tenant_id, number) WHERE number IS NOT NULL;
CREATE INDEX bill_supplier ON procurement.purchase_bill (tenant_id, supplier_id, status, due_date);
CREATE TABLE procurement.purchase_bill_line (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  bill_id        uuid NOT NULL,
  line_no        integer NOT NULL CHECK (line_no >= 1),
  grn_line_id    uuid,
  sku_id         uuid NOT NULL,
  qty            numeric(18,6) NOT NULL CHECK (qty > 0),           -- base units
  rate           numeric(19,4) NOT NULL CHECK (rate >= 0),         -- as printed on the supplier's bill, per base unit
  discount_pct   numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  net_unit_cost  numeric(19,6) NOT NULL,
  taxable        numeric(19,4) NOT NULL,
  tax_code       text,
  tax_pct        numeric(7,4) NOT NULL DEFAULT 0,
  tax_amount     numeric(19,4) NOT NULL DEFAULT 0,
  line_total     numeric(19,4) NOT NULL,
  grn_value      numeric(19,4) NOT NULL DEFAULT 0,                 -- qty x GRN unit cost: the accrual released by this line
  variance       numeric(19,4) NOT NULL DEFAULT 0,                 -- taxable - grn_value
  po_rate        numeric(19,4),                                    -- the ordered rate, for the match indicator
  match_status   text NOT NULL DEFAULT 'MATCHED' CHECK (match_status IN ('MATCHED','VARIANCE','BLOCKED')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES procurement.purchase_bill (tenant_id, id),
  FOREIGN KEY (tenant_id, grn_line_id) REFERENCES procurement.grn_line (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  UNIQUE (tenant_id, bill_id, line_no)
);
CREATE INDEX bill_line_grn ON procurement.purchase_bill_line (tenant_id, grn_line_id);
CREATE INDEX bill_line_sku ON procurement.purchase_bill_line (tenant_id, sku_id);
-- UC-101: posted bills are immutable (corrections via debit note or reversal).
CREATE FUNCTION procurement.bill_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'purchase_bill' THEN
    IF TG_OP = 'DELETE' THEN
      IF OLD.status = 'POSTED' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: a posted purchase bill cannot be deleted'; END IF;
      RETURN OLD;
    END IF;
    IF OLD.status = 'POSTED' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: a posted purchase bill cannot be changed (use a debit note or a reversal)'; END IF;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM procurement.purchase_bill b WHERE b.tenant_id = OLD.tenant_id AND b.id = OLD.bill_id AND b.status = 'POSTED') THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: the lines of a posted purchase bill cannot be changed';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER purchase_bill_immutable BEFORE UPDATE OR DELETE ON procurement.purchase_bill FOR EACH ROW EXECUTE FUNCTION procurement.bill_immutable();
CREATE TRIGGER purchase_bill_line_immutable BEFORE UPDATE OR DELETE ON procurement.purchase_bill_line FOR EACH ROW EXECUTE FUNCTION procurement.bill_immutable();

-- ---- UC-103 / UC-298 purchase return and debit note -----------------------------------------------------------------------------------------------------------
CREATE TABLE procurement.purchase_return (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  number        text NOT NULL,                    -- DEBIT_NOTE series
  supplier_id   uuid NOT NULL,
  bill_id       uuid NOT NULL,
  branch_id     uuid NOT NULL,
  return_date   date NOT NULL,
  reason        text NOT NULL CHECK (reason IN ('DEFECTIVE','EXPIRED','NEAR_EXPIRY_AGREEMENT','WRONG_ITEM','EXCESS','RECALL','PRICE_DISPUTE')),
  note          text CHECK (note IS NULL OR length(note) <= 1000),
  taxable       numeric(19,4) NOT NULL,
  tax_total     numeric(19,4) NOT NULL,
  total         numeric(19,4) NOT NULL,
  stock_value   numeric(19,4) NOT NULL,           -- outward stock at cost
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES procurement.purchase_bill (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  UNIQUE (tenant_id, number)
);
CREATE TABLE procurement.purchase_return_line (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  return_id      uuid NOT NULL,
  bill_line_id   uuid NOT NULL,
  sku_id         uuid NOT NULL,
  warehouse_id   uuid NOT NULL,
  batch_id       uuid NOT NULL,
  qty            numeric(18,6) NOT NULL CHECK (qty > 0),
  rate           numeric(19,4) NOT NULL,
  net_unit_cost  numeric(19,6) NOT NULL,
  taxable        numeric(19,4) NOT NULL,
  tax_amount     numeric(19,4) NOT NULL,
  stock_cost     numeric(19,6) NOT NULL,          -- cost the stock left at
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, return_id) REFERENCES procurement.purchase_return (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_line_id) REFERENCES procurement.purchase_bill_line (tenant_id, id)
);
CREATE INDEX return_line_bill ON procurement.purchase_return_line (tenant_id, bill_line_id);
CREATE INDEX return_bill ON procurement.purchase_return (tenant_id, bill_id);
CREATE TRIGGER purchase_return_immutable BEFORE UPDATE OR DELETE ON procurement.purchase_return FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER purchase_return_line_immutable BEFORE UPDATE OR DELETE ON procurement.purchase_return_line FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-104 supplier payments --------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE procurement.supplier_payment (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  number        text NOT NULL,                    -- PAYMENT series
  supplier_id   uuid NOT NULL,
  branch_id     uuid NOT NULL,
  payment_date  date NOT NULL,
  mode_code     text NOT NULL,
  reference     text CHECK (reference IS NULL OR length(reference) <= 80),
  bank_id       uuid,                              -- the verified supplier account the money went to
  amount        numeric(19,4) NOT NULL CHECK (amount > 0),
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, bank_id) REFERENCES procurement.supplier_bank (tenant_id, id),
  UNIQUE (tenant_id, number)
);
CREATE TABLE procurement.payment_allocation (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  payment_id  uuid NOT NULL,
  bill_id     uuid NOT NULL,
  amount      numeric(19,4) NOT NULL CHECK (amount > 0),
  allocated_at timestamptz NOT NULL DEFAULT now(),
  allocated_by uuid NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES procurement.supplier_payment (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES procurement.purchase_bill (tenant_id, id)
);
CREATE INDEX allocation_bill ON procurement.payment_allocation (tenant_id, bill_id);
CREATE INDEX allocation_payment ON procurement.payment_allocation (tenant_id, payment_id);
CREATE TRIGGER supplier_payment_immutable BEFORE UPDATE OR DELETE ON procurement.supplier_payment FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER payment_allocation_immutable BEFORE UPDATE OR DELETE ON procurement.payment_allocation FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- per-franchise counters (supplier code) ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE procurement.counter (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  name      text NOT NULL,
  next_no   bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, name)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['setting','supplier','supplier_contact','supplier_bank','purchase_order','purchase_order_line','po_send_log','grn','grn_line','purchase_bill',
                           'purchase_bill_line','purchase_return','purchase_return_line','supplier_payment','payment_allocation','counter']
  LOOP
    PERFORM shared.apply_tenant_rls('procurement.' || t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON procurement.setting, procurement.supplier, procurement.supplier_bank, procurement.purchase_order, procurement.grn, procurement.purchase_bill, procurement.counter TO agro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON procurement.purchase_order_line, procurement.purchase_bill_line, procurement.supplier_contact TO agro_app;
GRANT SELECT, INSERT, UPDATE ON procurement.grn_line TO agro_app;
GRANT SELECT, INSERT ON procurement.po_send_log, procurement.purchase_return, procurement.purchase_return_line, procurement.supplier_payment, procurement.payment_allocation TO agro_app;

-- ---- M10 chart-of-accounts codes the procurement documents post to (D2708 template: 1300 input tax, 2010 payables, 2100 GRNI, 3020 opening equity, 5040 purchase price variance); existing franchises that already have a chart -----------------------------------------
INSERT INTO finance.account (tenant_id, id, code, name, type, is_control)
SELECT t.tenant_id, gen_random_uuid(), v.code, v.name, v.type, v.ctl
  FROM (SELECT DISTINCT tenant_id FROM finance.account WHERE code = '1200') t
 CROSS JOIN (VALUES
    ('1300', 'Input tax receivable',          'ASSET',     false),
    ('2010', 'Accounts payable (control)',    'LIABILITY', true),
    ('2100', 'GRNI accrual',                  'LIABILITY', false),
    ('3020', 'Opening balance equity',        'EQUITY',    false),
    ('5040', 'Purchase price variance',       'EXPENSE',   false)
 ) AS v(code, name, type, ctl)
ON CONFLICT (tenant_id, code) DO NOTHING;

-- ---- permissions + grants to the system roles of existing franchises -----------------------------------------------------------------------------------------
INSERT INTO identity.permission (code, module, description) VALUES
  ('purchase.view',                   'procurement', 'View suppliers, purchase orders, receipts, bills, returns and payments'),
  ('purchase.supplier.manage',        'procurement', 'Create and edit suppliers and contacts (UC-091, UC-092)'),
  ('purchase.supplier.bank.manage',   'procurement', 'Add supplier bank accounts (UC-092; changes are audited)'),
  ('purchase.supplier.bank.verify',   'procurement', 'Verify a supplier bank account added by someone else (UC-092)'),
  ('purchase.supplier.bank.view',     'procurement', 'See supplier bank account numbers unmasked'),
  ('purchase.supplier.ledger.view',   'procurement', 'Supplier ledger and payables ageing (UC-105)'),
  ('purchase.order.create',           'procurement', 'Create, edit, submit, revise and cancel purchase orders (UC-095, UC-096)'),
  ('purchase.order.approve',          'procurement', 'Approve or reject submitted purchase orders (UC-096)'),
  ('purchase.order.approve.unlimited','procurement', 'Approve purchase orders above the approver''s own value limit'),
  ('purchase.order.send',             'procurement', 'Send a purchase order to the supplier (UC-097)'),
  ('purchase.grn.create',             'procurement', 'Record and post goods receipts (UC-098..100)'),
  ('purchase.grn.approve_exception',  'procurement', 'Approve an over-receipt beyond tolerance (UC-098)'),
  ('purchase.grn.reverse',            'procurement', 'Reverse a posted goods receipt (D2704 section 10)'),
  ('purchase.bill.create',            'procurement', 'Enter and post purchase bills with three-way match (UC-101)'),
  ('purchase.bill.direct',            'procurement', 'Direct purchase without a purchase order (UC-102)'),
  ('purchase.bill.override',          'procurement', 'Accept a three-way-match variance on a bill (UC-101)'),
  ('purchase.return.create',          'procurement', 'Return goods to a supplier and issue a debit note (UC-103)'),
  ('purchase.payment.create',         'procurement', 'Pay suppliers and allocate to bills (UC-104)'),
  ('purchase.settings.manage',        'procurement', 'Receipt and price tolerances, direct-purchase switch'),
  ('reports.purchase',                'procurement', 'Purchase register and purchase price history (UC-108, UC-110)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','purchase.view'),('franchise_admin','purchase.supplier.manage'),('franchise_admin','purchase.supplier.bank.manage'),('franchise_admin','purchase.supplier.bank.verify'),
    ('franchise_admin','purchase.supplier.bank.view'),('franchise_admin','purchase.supplier.ledger.view'),('franchise_admin','purchase.order.create'),('franchise_admin','purchase.order.approve'),
    ('franchise_admin','purchase.order.approve.unlimited'),('franchise_admin','purchase.order.send'),('franchise_admin','purchase.grn.create'),('franchise_admin','purchase.grn.approve_exception'),
    ('franchise_admin','purchase.grn.reverse'),('franchise_admin','purchase.bill.create'),('franchise_admin','purchase.bill.direct'),('franchise_admin','purchase.bill.override'),
    ('franchise_admin','purchase.return.create'),('franchise_admin','purchase.payment.create'),('franchise_admin','purchase.settings.manage'),('franchise_admin','reports.purchase'),
    ('purchase_officer','purchase.view'),('purchase_officer','purchase.supplier.manage'),('purchase_officer','purchase.supplier.bank.manage'),('purchase_officer','purchase.supplier.ledger.view'),
    ('purchase_officer','purchase.order.create'),('purchase_officer','purchase.order.send'),('purchase_officer','purchase.bill.create'),('purchase_officer','purchase.bill.direct'),
    ('purchase_officer','purchase.return.create'),('purchase_officer','reports.purchase'),
    ('inventory_keeper','purchase.view'),('inventory_keeper','purchase.grn.create'),
    ('branch_manager','purchase.view'),('branch_manager','purchase.order.approve'),('branch_manager','purchase.grn.approve_exception'),
    ('accountant','purchase.view'),('accountant','purchase.supplier.manage'),('accountant','purchase.supplier.bank.manage'),('accountant','purchase.supplier.bank.verify'),
    ('accountant','purchase.supplier.bank.view'),('accountant','purchase.supplier.ledger.view'),('accountant','purchase.bill.create'),('accountant','purchase.bill.direct'),
    ('accountant','purchase.bill.override'),('accountant','purchase.return.create'),('accountant','purchase.payment.create'),('accountant','reports.purchase'),
    ('auditor','purchase.view'),('auditor','purchase.supplier.ledger.view'),('auditor','reports.purchase')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
