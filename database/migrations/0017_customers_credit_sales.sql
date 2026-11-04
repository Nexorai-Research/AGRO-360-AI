-- 0017 M07 Sales, POS & Billing (R1/R2 slice) and the slices of M08 Customer, M09 Credit & Collections and M11 Compliance that M07 depends on.
--   M08 customer.*  : customer master with categories and consent history (UC-141, UC-144, UC-147, UC-112, UC-154 detection).
--   M09 credit.*    : credit limit + hold, credit terms, receivables (open items), customer receipts and allocation (UC-161, UC-162, UC-164, UC-165, UC-172).
--   M07 sales.*     : GST invoices with split tender, discounts, credit sale, returns with credit notes, cancellation, shifts, day-end, held carts, share links (UC-111..121, 127..129, 131..133, 136, 139).
-- M11's slice (the GST tax engine) is code only: it reads M03/M04 data and stores nothing.
-- Same rules as earlier migrations: tenant_id on every row, composite keys, RLS forced, money exact (numeric), posted documents immutable, stock facts in M05 and journals in M10 (INV-08).

CREATE SCHEMA IF NOT EXISTS customer;
CREATE SCHEMA IF NOT EXISTS credit;
GRANT USAGE ON SCHEMA customer, credit TO agro_app;

-- ======================================================================= M08 customer ===============================================================
CREATE TABLE customer.counter (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  name      text NOT NULL,
  next_no   bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, name)
);

-- UC-144 categories. Price lists are assigned to a category through M04 (scope CUSTOMER_CATEGORY, ref = this id); credit days and loyalty eligibility are the category defaults.
CREATE TABLE customer.category (
  tenant_id        uuid NOT NULL REFERENCES platform.tenant(id),
  id               uuid NOT NULL,
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 60),
  name_key         text NOT NULL,                                   -- lower-cased: names are unique per franchise (UC-144 validation)
  default_credit_days integer CHECK (default_credit_days IS NULL OR default_credit_days BETWEEN 0 AND 365),
  loyalty_eligible boolean NOT NULL DEFAULT true,
  is_walk_in       boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name_key)
);

-- UC-141 customer. A farmer or a business customer; a sale without a customer is a walk-in sale (UC-112) and never credit.
CREATE TABLE customer.customer (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  code          text NOT NULL CHECK (code ~ '^CUS-[0-9]{5,}$'),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  name_norm     text NOT NULL,
  mobile        text CHECK (mobile IS NULL OR mobile ~ '^[0-9]{10}$'),          -- UC-112 validation: 10 digits
  alt_mobile    text CHECK (alt_mobile IS NULL OR alt_mobile ~ '^[0-9]{10}$'),
  shared_mobile boolean NOT NULL DEFAULT false,                                 -- family members sharing one phone (UC-141 validation)
  village       text CHECK (village IS NULL OR length(village) <= 80),
  taluka        text CHECK (taluka IS NULL OR length(taluka) <= 80),
  district      text CHECK (district IS NULL OR length(district) <= 80),
  state_code    text CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$'),
  pin           text CHECK (pin IS NULL OR pin ~ '^[0-9]{6}$'),
  category_id   uuid,
  language      text NOT NULL DEFAULT 'en' CHECK (language IN ('en','hi','mr')),
  gstin         text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  status        text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  version       integer NOT NULL DEFAULT 1,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, category_id) REFERENCES customer.category (tenant_id, id),
  CONSTRAINT customer_gstin_state CHECK (gstin IS NULL OR state_code IS NULL OR substr(gstin, 1, 2) = state_code)
);
-- One customer per mobile unless the family-phone flag is set (UC-141): the database backs the application check.
CREATE UNIQUE INDEX customer_mobile_unique ON customer.customer (tenant_id, mobile) WHERE mobile IS NOT NULL AND NOT shared_mobile;
CREATE INDEX customer_mobile ON customer.customer (tenant_id, mobile) WHERE mobile IS NOT NULL;
CREATE INDEX customer_name ON customer.customer (tenant_id, name_norm);
CREATE INDEX customer_village ON customer.customer (tenant_id, lower(village)) WHERE village IS NOT NULL;

-- UC-147 consent history: append-only, one row per capture; the current consent of a purpose + channel is the latest row. Promotional consent defaults to off (no row = no consent).
CREATE TABLE customer.consent (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  customer_id uuid NOT NULL,
  purpose     text NOT NULL CHECK (purpose IN ('TRANSACTIONAL','PROMOTIONAL','DATA_ADVISORY')),
  channel     text NOT NULL CHECK (channel IN ('SMS','WHATSAPP','EMAIL','CALL')),
  granted     boolean NOT NULL,
  source      text NOT NULL DEFAULT 'STAFF' CHECK (source IN ('STAFF','OPT_OUT_KEYWORD','OPT_OUT_LINK','IMPORT')),
  captured_by uuid,
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX consent_lookup ON customer.consent (tenant_id, customer_id, purpose, channel, captured_at DESC);
CREATE TRIGGER consent_immutable BEFORE UPDATE OR DELETE ON customer.consent FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ======================================================================= M09 credit =================================================================
-- UC-162 credit terms: Net N days, or a fixed calendar date (e.g. 31 December for Kharif). Crop-linked terms need M08 UC-143 (crop plan) and are not built.
CREATE TABLE credit.term (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 60),
  name_key   text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('NET_DAYS','FIXED_DATE')),
  days       integer CHECK (days IS NULL OR days BETWEEN 0 AND 730),
  fixed_month smallint CHECK (fixed_month IS NULL OR fixed_month BETWEEN 1 AND 12),
  fixed_day  smallint CHECK (fixed_day IS NULL OR fixed_day BETWEEN 1 AND 31),
  status     text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  version    integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name_key),
  CONSTRAINT term_shape CHECK ((kind = 'NET_DAYS' AND days IS NOT NULL AND fixed_month IS NULL AND fixed_day IS NULL)
                            OR (kind = 'FIXED_DATE' AND fixed_month IS NOT NULL AND fixed_day IS NOT NULL AND days IS NULL))
);

-- UC-161 / UC-172 credit account of a customer: limit (zero = cash only), optional per-season limit, terms, hold flag. A customer without a row has no credit.
CREATE TABLE credit.account (
  tenant_id    uuid NOT NULL,
  customer_id  uuid NOT NULL,
  credit_limit numeric(19,4) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  season_limit numeric(19,4) CHECK (season_limit IS NULL OR season_limit >= 0),
  term_id      uuid,
  hold         boolean NOT NULL DEFAULT false,
  hold_reason  text CHECK (hold_reason IS NULL OR length(hold_reason) <= 500),
  hold_by      uuid,
  hold_at      timestamptz,
  version      integer NOT NULL DEFAULT 1,
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, customer_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, term_id) REFERENCES credit.term (tenant_id, id),
  CONSTRAINT hold_has_reason CHECK (NOT hold OR (hold_reason IS NOT NULL AND length(btrim(hold_reason)) > 0))
);
CREATE TABLE credit.limit_history (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  customer_id  uuid NOT NULL,
  old_limit    numeric(19,4) NOT NULL,
  new_limit    numeric(19,4) NOT NULL,
  season_limit numeric(19,4),
  reason       text CHECK (reason IS NULL OR length(reason) <= 500),
  changed_by   uuid,
  changed_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE TRIGGER limit_history_immutable BEFORE UPDATE OR DELETE ON credit.limit_history FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- Receivable = one open item per credit invoice (or per opening balance). The amount never changes; what reduces it is an append-only entry (receipt allocation, credit note, cancellation),
-- so the outstanding of an item is amount - sum(entries) in one place and every view agrees (ledger, ageing, allocation).
CREATE TABLE credit.receivable (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  customer_id uuid NOT NULL,
  branch_id   uuid NOT NULL,
  doc_type    text NOT NULL CHECK (doc_type IN ('INVOICE','OPENING')),
  doc_id      uuid NOT NULL,
  doc_number  text,
  doc_date    date NOT NULL,
  due_date    date NOT NULL,
  amount      numeric(19,4) NOT NULL CHECK (amount > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, doc_type, doc_id),
  CONSTRAINT due_not_before_doc CHECK (due_date >= doc_date),                                  -- UC-162 validation: due date at least the invoice date
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE INDEX receivable_customer ON credit.receivable (tenant_id, customer_id, due_date);
CREATE TABLE credit.receivable_entry (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  receivable_id uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('RECEIPT','CREDIT_NOTE','CANCEL')),
  amount        numeric(19,4) NOT NULL CHECK (amount > 0),
  entry_date    date NOT NULL,                                   -- business date of the settlement: as-on ageing counts only entries up to its date
  ref_id        uuid NOT NULL,                                   -- receipt id, credit note (sales return) id, or the cancelled invoice id
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, receivable_id) REFERENCES credit.receivable (tenant_id, id)
);
CREATE INDEX receivable_entry_item ON credit.receivable_entry (tenant_id, receivable_id);
CREATE INDEX receivable_entry_ref ON credit.receivable_entry (tenant_id, kind, ref_id);
-- An item can never be settled for more than it is worth: backed by the database, not only by the application (UC-165 validation).
CREATE FUNCTION credit.entry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE amt numeric; used numeric;
BEGIN
  SELECT amount INTO amt FROM credit.receivable WHERE tenant_id = NEW.tenant_id AND id = NEW.receivable_id;
  SELECT coalesce(sum(amount), 0) INTO used FROM credit.receivable_entry WHERE tenant_id = NEW.tenant_id AND receivable_id = NEW.receivable_id;
  IF used + NEW.amount > amt THEN
    RAISE EXCEPTION 'ALLOCATION_EXCEEDS_BALANCE: receivable % is % and % is already settled; cannot settle % more', NEW.receivable_id, amt, used, NEW.amount;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER receivable_entry_guard BEFORE INSERT ON credit.receivable_entry FOR EACH ROW EXECUTE FUNCTION credit.entry_guard();
CREATE TRIGGER receivable_immutable BEFORE UPDATE OR DELETE ON credit.receivable FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER receivable_entry_immutable BEFORE UPDATE OR DELETE ON credit.receivable_entry FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- UC-164 receipt voucher: money received from a customer. What is not allocated to an item stays on the receipt as an on-account advance (allocated later, UC-165).
CREATE TABLE credit.receipt (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  number       text NOT NULL,
  customer_id  uuid NOT NULL,
  branch_id    uuid NOT NULL,
  receipt_date date NOT NULL,
  mode_code    text NOT NULL,
  reference    text CHECK (reference IS NULL OR length(reference) <= 100),
  cheque_no    text CHECK (cheque_no IS NULL OR length(cheque_no) <= 20),
  cheque_bank  text CHECK (cheque_bank IS NULL OR length(cheque_bank) <= 80),
  cheque_date  date,
  amount       numeric(19,4) NOT NULL CHECK (amount > 0),
  shift_id     uuid,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id, number),
  CONSTRAINT cheque_details CHECK (mode_code <> 'CHEQUE' OR (cheque_no IS NOT NULL AND cheque_bank IS NOT NULL AND cheque_date IS NOT NULL)),   -- UC-164 validation
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE INDEX receipt_customer ON credit.receipt (tenant_id, customer_id, receipt_date);
CREATE TRIGGER receipt_immutable BEFORE UPDATE OR DELETE ON credit.receipt FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ======================================================================= M07 sales ==================================================================
-- Franchise sales settings (one row; thresholds are configuration, never hard-coded).
CREATE TABLE sales.setting (
  tenant_id            uuid PRIMARY KEY REFERENCES platform.tenant(id),
  shift_control        boolean NOT NULL DEFAULT false,                 -- UC-111/131: an open shift is required to bill
  cash_tolerance       numeric(19,4) NOT NULL DEFAULT 0 CHECK (cash_tolerance >= 0),   -- UC-131: difference up to this needs no manager approval
  return_window_days   integer CHECK (return_window_days IS NULL OR return_window_days BETWEEN 0 AND 3650),   -- UC-127: a later return needs approval; NULL = no window
  cancel_on_original_date boolean NOT NULL DEFAULT false,              -- UC-128: reverse on the invoice date when its period is still open
  version              integer NOT NULL DEFAULT 1,
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- Invoice additions. Every column is additive; invoices written before this migration keep their values and get the defaults.
ALTER TABLE sales.invoice DROP CONSTRAINT invoice_tender_mode_check;
ALTER TABLE sales.invoice
  ADD CONSTRAINT invoice_tender_mode_check CHECK (tender_mode IN ('CASH','UPI_MANUAL','CARD_SLIP','CREDIT','MIXED')),
  ADD COLUMN customer_id     uuid,
  ADD COLUMN customer_name   text,
  ADD COLUMN customer_gstin  text,
  ADD COLUMN place_of_supply text CHECK (place_of_supply IS NULL OR place_of_supply ~ '^[0-9]{2}$'),
  ADD COLUMN is_b2b          boolean NOT NULL DEFAULT false,
  ADD COLUMN shift_id        uuid,
  ADD COLUMN gross_total     numeric(19,4) NOT NULL DEFAULT 0,            -- before discount, on the taxable basis
  ADD COLUMN discount_total  numeric(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN cgst_total      numeric(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN sgst_total      numeric(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN igst_total      numeric(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN round_off       numeric(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN credit_amount   numeric(19,4) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  ADD COLUMN due_date        date,
  ADD COLUMN prices_include_tax boolean NOT NULL DEFAULT false,
  ADD COLUMN vehicle_no      text CHECK (vehicle_no IS NULL OR length(vehicle_no) <= 20),
  ADD COLUMN transporter     text CHECK (transporter IS NULL OR length(transporter) <= 100),
  ADD COLUMN source_type     text,
  ADD COLUMN source_id       uuid,
  ADD COLUMN cancel_reason   text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 500),
  ADD COLUMN cancelled_by    uuid;
-- the guard still freezes everything except the cancellation fields
CREATE OR REPLACE FUNCTION sales.invoice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: DELETE on sales.invoice is not allowed'; END IF;
  IF (to_jsonb(NEW) - 'status' - 'cancelled_at' - 'cancel_reason' - 'cancelled_by') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'cancelled_at' - 'cancel_reason' - 'cancelled_by') THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: finalised invoice % cannot be edited (use return/credit note/cancellation)', OLD.id;
  END IF;
  IF OLD.status = 'CANCELLED' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: invoice % is already cancelled', OLD.id; END IF;
  RETURN NEW;
END $$;
CREATE INDEX invoice_customer ON sales.invoice (tenant_id, customer_id, invoice_date) WHERE customer_id IS NOT NULL;
CREATE INDEX invoice_date ON sales.invoice (tenant_id, branch_id, invoice_date);

ALTER TABLE sales.invoice_line
  ADD COLUMN gross_amount    numeric(19,4) NOT NULL DEFAULT 0,            -- qty x price as typed (inclusive or exclusive of tax, as the invoice says)
  ADD COLUMN discount_pct    numeric(7,4),
  ADD COLUMN discount_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  ADD COLUMN taxable_value   numeric(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN tax_code        text,
  ADD COLUMN tax_kind        text CHECK (tax_kind IS NULL OR tax_kind IN ('GST','EXEMPT','NIL','NON_GST')),
  ADD COLUMN hsn_code        text,
  ADD COLUMN tax_rate_pct    numeric(7,4) NOT NULL DEFAULT 0,
  ADD COLUMN cgst            numeric(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN sgst            numeric(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN igst            numeric(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN mrp             numeric(19,4),
  ADD COLUMN price_overridden boolean NOT NULL DEFAULT false,
  ADD COLUMN override_note   text CHECK (override_note IS NULL OR length(override_note) <= 300),
  ADD COLUMN crop            text CHECK (crop IS NULL OR length(crop) <= 80),             -- UC-129 capture for crop-protection products
  ADD COLUMN target_pest     text CHECK (target_pest IS NULL OR length(target_pest) <= 120),
  ADD COLUMN dose            text CHECK (dose IS NULL OR length(dose) <= 120);

-- Tax summary per rate (UC-118 sales_invoice_tax): feeds the register, HSN summary and, later, GSTR-1.
CREATE TABLE sales.invoice_tax (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  invoice_id uuid NOT NULL,
  tax_code   text NOT NULL,
  rate_pct   numeric(7,4) NOT NULL,
  taxable    numeric(19,4) NOT NULL,
  cgst       numeric(19,4) NOT NULL DEFAULT 0,
  sgst       numeric(19,4) NOT NULL DEFAULT 0,
  igst       numeric(19,4) NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, invoice_id, tax_code),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES sales.invoice (tenant_id, id)
);
-- UC-116 tenders of an invoice. `amount` is what was applied to the bill; `tendered` is what the customer handed over (cash may exceed the amount: the difference is the change).
CREATE TABLE sales.invoice_payment (
  tenant_id         uuid NOT NULL,
  id                uuid NOT NULL,
  invoice_id        uuid NOT NULL,
  mode_code         text NOT NULL,
  amount            numeric(19,4) NOT NULL CHECK (amount > 0),
  tendered          numeric(19,4) NOT NULL CHECK (tendered >= amount),
  reference         text CHECK (reference IS NULL OR length(reference) <= 100),
  ledger_account_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES sales.invoice (tenant_id, id)
);
CREATE INDEX invoice_payment_invoice ON sales.invoice_payment (tenant_id, invoice_id);

-- UC-127 sales return and credit note. One row per return; lines point at the invoice line they return. Immutable once posted.
CREATE TABLE sales.sales_return (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  number        text NOT NULL,
  invoice_id    uuid NOT NULL,
  branch_id     uuid NOT NULL,
  customer_id   uuid,
  return_date   date NOT NULL,
  reason        text NOT NULL CHECK (length(btrim(reason)) BETWEEN 2 AND 300),
  refund_mode   text NOT NULL,                                   -- a payment mode code, or CREDIT_TO_ACCOUNT
  refund_reference text CHECK (refund_reference IS NULL OR length(refund_reference) <= 100),
  taxable       numeric(19,4) NOT NULL CHECK (taxable >= 0),
  cgst          numeric(19,4) NOT NULL DEFAULT 0,
  sgst          numeric(19,4) NOT NULL DEFAULT 0,
  igst          numeric(19,4) NOT NULL DEFAULT 0,
  round_off     numeric(19,4) NOT NULL DEFAULT 0,
  total         numeric(19,4) NOT NULL CHECK (total >= 0),
  stock_cost    numeric(19,4) NOT NULL DEFAULT 0,
  shift_id      uuid,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id, number),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES sales.invoice (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE INDEX sales_return_invoice ON sales.sales_return (tenant_id, invoice_id);
CREATE TABLE sales.sales_return_line (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  return_id       uuid NOT NULL,
  invoice_line_id uuid NOT NULL,
  sku_id          uuid NOT NULL,
  warehouse_id    uuid NOT NULL,                                  -- where the goods went back (sellable or damaged)
  batch_id        uuid NOT NULL,
  qty_base        numeric(18,6) NOT NULL CHECK (qty_base > 0),
  taxable         numeric(19,4) NOT NULL CHECK (taxable >= 0),
  cgst            numeric(19,4) NOT NULL DEFAULT 0,
  sgst            numeric(19,4) NOT NULL DEFAULT 0,
  igst            numeric(19,4) NOT NULL DEFAULT 0,
  total           numeric(19,4) NOT NULL CHECK (total >= 0),
  unit_cost       numeric(19,6) NOT NULL DEFAULT 0,
  to_damaged      boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, return_id) REFERENCES sales.sales_return (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_line_id) REFERENCES sales.invoice_line (tenant_id, id)
);
CREATE INDEX sales_return_line_inv ON sales.sales_return_line (tenant_id, invoice_line_id);

-- UC-131 shifts and cash drawer. One open shift per cashier per terminal.
CREATE TABLE sales.pos_shift (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  branch_id      uuid NOT NULL,
  cashier_id     uuid NOT NULL,
  terminal       text NOT NULL DEFAULT 'T1' CHECK (length(btrim(terminal)) BETWEEN 1 AND 30),
  status         text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  opening_cash   numeric(19,4) NOT NULL CHECK (opening_cash >= 0),
  opened_at      timestamptz NOT NULL DEFAULT now(),
  business_date  date NOT NULL,
  closed_at      timestamptz,
  expected_cash  numeric(19,4),
  counted_cash   numeric(19,4),
  difference     numeric(19,4),
  denominations  jsonb,
  close_note     text CHECK (close_note IS NULL OR length(close_note) <= 500),
  approved_by    uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  CONSTRAINT closed_has_count CHECK (status = 'OPEN' OR (counted_cash IS NOT NULL AND expected_cash IS NOT NULL AND closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX one_open_shift ON sales.pos_shift (tenant_id, cashier_id, terminal) WHERE status = 'OPEN';
CREATE INDEX shift_branch ON sales.pos_shift (tenant_id, branch_id, business_date);
CREATE TABLE sales.cash_movement (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  shift_id   uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('CASH_IN','CASH_OUT')),
  amount     numeric(19,4) NOT NULL CHECK (amount > 0),
  reason     text NOT NULL CHECK (length(btrim(reason)) BETWEEN 2 AND 200),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES sales.pos_shift (tenant_id, id)
);
CREATE TRIGGER cash_movement_immutable BEFORE UPDATE OR DELETE ON sales.cash_movement FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- UC-132 day-end: one closed day per branch and business date.
CREATE TABLE sales.day_end (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  branch_id     uuid NOT NULL,
  business_date date NOT NULL,
  summary       jsonb NOT NULL,
  note          text CHECK (note IS NULL OR length(note) <= 500),
  closed_by     uuid NOT NULL,
  closed_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id, business_date),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE TRIGGER day_end_immutable BEFORE UPDATE OR DELETE ON sales.day_end FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- UC-121 held carts: a saved cart, no stock reserved, expires after 24 hours.
CREATE TABLE sales.held_cart (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  branch_id  uuid NOT NULL,
  cashier_id uuid NOT NULL,
  label      text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
  cart       jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE INDEX held_cart_cashier ON sales.held_cart (tenant_id, branch_id, cashier_id);

-- UC-120 share links: only a hash of the token is stored; the link opens one invoice and expires (default 30 days).
CREATE TABLE sales.share_token (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  token_hash text NOT NULL,
  doc_type   text NOT NULL CHECK (doc_type IN ('INVOICE','CREDIT_NOTE')),
  doc_id     uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (token_hash)
);

-- print counter so a reprint is marked "Duplicate" (UC-120)
CREATE TABLE sales.print_log (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  doc_type   text NOT NULL,
  doc_id     uuid NOT NULL,
  printed_by uuid,
  printed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX print_log_doc ON sales.print_log (tenant_id, doc_type, doc_id);

CREATE TRIGGER invoice_tax_immutable BEFORE UPDATE OR DELETE ON sales.invoice_tax FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER invoice_payment_immutable BEFORE UPDATE OR DELETE ON sales.invoice_payment FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER sales_return_immutable BEFORE UPDATE OR DELETE ON sales.sales_return FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER sales_return_line_immutable BEFORE UPDATE OR DELETE ON sales.sales_return_line FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER print_log_immutable BEFORE UPDATE OR DELETE ON sales.print_log FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- RLS and grants ------------------------------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customer.counter','customer.category','customer.customer','customer.consent','credit.term','credit.account','credit.limit_history','credit.receivable',
                           'credit.receivable_entry','credit.receipt','sales.setting','sales.invoice_tax','sales.invoice_payment','sales.sales_return','sales.sales_return_line',
                           'sales.pos_shift','sales.cash_movement','sales.day_end','sales.held_cart','sales.share_token','sales.print_log']
  LOOP
    PERFORM shared.apply_tenant_rls(t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON customer.counter, customer.category, customer.customer, credit.term, credit.account, sales.setting, sales.pos_shift TO agro_app;
GRANT UPDATE ON credit.receivable TO agro_app;   -- only so that SELECT ... FOR UPDATE can lock an item; the immutability trigger refuses any real UPDATE
GRANT SELECT, INSERT ON customer.consent, credit.limit_history, credit.receivable, credit.receivable_entry, credit.receipt, sales.invoice_tax, sales.invoice_payment, sales.sales_return,
  sales.sales_return_line, sales.cash_movement, sales.day_end, sales.share_token, sales.print_log TO agro_app;
GRANT SELECT, INSERT, DELETE ON sales.held_cart TO agro_app;

-- ---- chart-of-accounts codes sales posts to (D2708 template) for franchises that already have a chart ----------------------------------------------------------
INSERT INTO finance.account (tenant_id, id, code, name, type, is_control)
SELECT t.tenant_id, gen_random_uuid(), v.code, v.name, v.type, v.ctl
  FROM (SELECT DISTINCT tenant_id FROM finance.account WHERE code = '1200') t
 CROSS JOIN (VALUES
    ('1100', 'Accounts receivable (control)', 'ASSET',    true),
    ('2200', 'Output tax payable',            'LIABILITY', false),
    ('2300', 'Customer advances',             'LIABILITY', false),
    ('4020', 'Sales returns (contra)',        'INCOME',    false),
    ('4030', 'Discounts allowed (contra)',    'INCOME',    false),
    ('6900', 'Rounding',                      'EXPENSE',   false)
 ) AS v(code, name, type, ctl)
ON CONFLICT (tenant_id, code) DO NOTHING;

-- ---- default customer categories for franchises that exist already (new franchises get them from the customer.defaults provisioner) ---------------------------------
INSERT INTO customer.category (tenant_id, id, name, name_key, default_credit_days, loyalty_eligible, is_walk_in)
SELECT t.id, gen_random_uuid(), v.name, lower(v.name), v.days, v.loyalty, v.walkin
  FROM platform.tenant t
 CROSS JOIN (VALUES
    ('Small Farmer', NULL::int, true,  false),
    ('Large Farmer', NULL::int, true,  false),
    ('Dealer',       NULL::int, false, false),
    ('FPO',          NULL::int, true,  false),
    ('Institution',  NULL::int, false, false),
    ('Walk-in',      0,         false, true)
 ) AS v(name, days, loyalty, walkin)
ON CONFLICT (tenant_id, name_key) DO NOTHING;

-- ---- permissions + grants to the system roles of existing franchises ----------------------------------------------------------------------------------------
INSERT INTO identity.permission (code, module, description) VALUES
  ('customer.view',                 'customer', 'View and search customers, their purchase history and 360 view (UC-145, UC-148)'),
  ('customer.create',               'customer', 'Register customers and quick-add at the counter (UC-141, UC-112)'),
  ('customer.update',               'customer', 'Edit customers (UC-141)'),
  ('customer.category.manage',      'customer', 'Manage customer categories (UC-144)'),
  ('customer.consent',              'customer', 'Capture and withdraw communication consent (UC-147)'),
  ('customer.ledger.view',          'customer', 'Customer ledger and statement (UC-166)'),
  ('credit.limit.manage',           'credit',   'Set customer credit limits (UC-161)'),
  ('credit.terms.manage',           'credit',   'Manage credit terms (UC-162)'),
  ('credit.hold',                   'credit',   'Put a customer on credit hold or release the hold (UC-172)'),
  ('receipt.create',                'credit',   'Receive customer payments (UC-164)'),
  ('receipt.allocate',              'credit',   'Allocate an on-account receipt to invoices (UC-165)'),
  ('reports.receivables',           'credit',   'Receivables ageing (UC-167)'),
  ('sales.view',                    'sales',    'View invoices, returns and held carts of the branch'),
  ('sales.pos.use',                 'sales',    'Bill customers at the counter (UC-111)'),
  ('sales.payment',                 'sales',    'Accept split and multi-mode payment (UC-116)'),
  ('sales.credit',                  'sales',    'Sell on credit within the customer limit (UC-117)'),
  ('sales.credit.override',         'sales',    'Sell on credit above the customer limit with a reason (UC-117)'),
  ('sales.discount',                'sales',    'Apply line and bill discounts within the role limit (UC-114)'),
  ('sales.discount.unlimited',      'sales',    'Apply discounts above the role limit (UC-114)'),
  ('sales.below_cost',              'sales',    'Sell below cost (UC-114)'),
  ('sales.price.override',          'sales',    'Change the unit price on a bill within the role limit (UC-133)'),
  ('sales.price.override.unlimited','sales',    'Change the unit price beyond the role limit (UC-133)'),
  ('sales.batch.override',          'sales',    'Choose a batch other than the FEFO one (UC-113)'),
  ('sales.wholesale',                     'sales',    'Wholesale and dealer sale to a GSTIN customer (UC-136)'),
  ('sales.invoice.print',           'sales',    'Print and share invoices (UC-120)'),
  ('sales.return',                  'sales',    'Accept sales returns and issue credit notes (UC-127)'),
  ('sales.return.refund.unlimited', 'sales',    'Refund cash above the role limit (UC-127)'),
  ('sales.invoice.cancel',          'sales',    'Cancel an invoice with a reason (UC-128)'),
  ('sales.settings.manage',         'sales',    'Shift control, cash tolerance, return window and cancellation date'),
  ('pos.shift',                     'sales',    'Open and close a cash shift (UC-131)'),
  ('pos.dayend',                    'sales',    'Close the business day of a branch (UC-132)'),
  ('pos.dayend.override',           'sales',    'Post an invoice dated on a closed business day (UC-132)'),
  ('reports.sales',                 'sales',    'Sales register, day book and HSN summary (UC-139)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','customer.view'),('franchise_admin','customer.create'),('franchise_admin','customer.update'),('franchise_admin','customer.category.manage'),
    ('franchise_admin','customer.consent'),('franchise_admin','customer.ledger.view'),('franchise_admin','credit.limit.manage'),('franchise_admin','credit.terms.manage'),
    ('franchise_admin','credit.hold'),('franchise_admin','receipt.create'),('franchise_admin','receipt.allocate'),('franchise_admin','reports.receivables'),
    ('franchise_admin','sales.view'),('franchise_admin','sales.pos.use'),('franchise_admin','sales.payment'),('franchise_admin','sales.credit'),('franchise_admin','sales.credit.override'),
    ('franchise_admin','sales.discount'),('franchise_admin','sales.discount.unlimited'),('franchise_admin','sales.below_cost'),('franchise_admin','sales.price.override'),
    ('franchise_admin','sales.price.override.unlimited'),('franchise_admin','sales.batch.override'),('franchise_admin','sales.wholesale'),('franchise_admin','sales.invoice.print'),
    ('franchise_admin','sales.return'),('franchise_admin','sales.return.refund.unlimited'),('franchise_admin','sales.invoice.cancel'),('franchise_admin','sales.settings.manage'),
    ('franchise_admin','pos.shift'),('franchise_admin','pos.dayend'),('franchise_admin','pos.dayend.override'),('franchise_admin','reports.sales'),
    ('branch_manager','customer.view'),('branch_manager','customer.create'),('branch_manager','customer.update'),('branch_manager','customer.consent'),('branch_manager','customer.ledger.view'),
    ('branch_manager','credit.limit.manage'),('branch_manager','credit.hold'),('branch_manager','receipt.create'),('branch_manager','reports.receivables'),
    ('branch_manager','sales.view'),('branch_manager','sales.pos.use'),('branch_manager','sales.payment'),('branch_manager','sales.credit'),('branch_manager','sales.credit.override'),
    ('branch_manager','sales.discount'),('branch_manager','sales.price.override'),('branch_manager','sales.batch.override'),('branch_manager','sales.wholesale'),
    ('branch_manager','sales.invoice.print'),('branch_manager','sales.return'),('branch_manager','sales.invoice.cancel'),('branch_manager','pos.shift'),('branch_manager','pos.dayend'),
    ('branch_manager','reports.sales'),
    ('cashier','customer.view'),('cashier','customer.create'),('cashier','sales.view'),('cashier','sales.pos.use'),('cashier','sales.payment'),('cashier','sales.credit'),
    ('cashier','sales.discount'),('cashier','sales.price.override'),('cashier','sales.invoice.print'),('cashier','sales.return'),('cashier','pos.shift'),('cashier','receipt.create'),
    ('accountant','customer.view'),('accountant','customer.ledger.view'),('accountant','credit.limit.manage'),('accountant','credit.terms.manage'),('accountant','receipt.create'),
    ('accountant','receipt.allocate'),('accountant','reports.receivables'),('accountant','sales.view'),('accountant','sales.invoice.print'),('accountant','reports.sales'),
    ('field_officer','customer.view'),('field_officer','customer.create'),
    ('auditor','customer.view'),('auditor','customer.ledger.view'),('auditor','sales.view'),('auditor','reports.sales'),('auditor','reports.receivables')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
