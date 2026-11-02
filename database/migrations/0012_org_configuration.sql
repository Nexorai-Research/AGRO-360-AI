-- 0012 M03 Organisation & Configuration: company profile, licences, branches, warehouses/bins, financial years + periods, tax, numbering, print, payment modes, policies.
-- Same rules as earlier migrations: tenant_id on every row, composite keys, RLS forced. Cross-module references (user, ledger account) carry NO foreign key: M03 sits above M01/M02
-- and below M10, so those are validated through ports (INV-08). Configuration that changes meaning over time is effective-dated and append-only.

-- ---- UC-038 branches ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE org.branch
  ADD COLUMN address         text CHECK (address IS NULL OR length(address) <= 500),
  ADD COLUMN state_code      text CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$'),
  ADD COLUMN gstin           text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  ADD COLUMN phone           text CHECK (phone IS NULL OR phone ~ '^[0-9+() -]{6,20}$'),
  ADD COLUMN manager_user_id uuid,
  ADD COLUMN opening_date    date,
  ADD COLUMN is_head_office  boolean NOT NULL DEFAULT false,
  ADD COLUMN status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  ADD COLUMN version         integer NOT NULL DEFAULT 1,
  ADD COLUMN updated_at      timestamptz NOT NULL DEFAULT now();
-- Per-franchise branch ordinal: short, stable and unique, used inside document-number prefixes (GST numbers are at most 16 characters, so branch codes cannot be used).
ALTER TABLE org.branch ADD COLUMN seq integer;
UPDATE org.branch b SET seq = x.n FROM (SELECT tenant_id, id, row_number() OVER (PARTITION BY tenant_id ORDER BY created_at, id) AS n FROM org.branch) x WHERE x.tenant_id = b.tenant_id AND x.id = b.id;
ALTER TABLE org.branch ALTER COLUMN seq SET NOT NULL, ADD CONSTRAINT branch_seq_positive CHECK (seq BETWEEN 1 AND 999);
CREATE UNIQUE INDEX branch_seq_key ON org.branch (tenant_id, seq);
-- Rows inserted without a seq (older code paths, seeds) get the next free ordinal; a per-franchise advisory lock keeps concurrent inserts distinct.
CREATE FUNCTION org.branch_seq_default() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.seq IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('org.branch:' || NEW.tenant_id::text, 0));
    SELECT coalesce(max(seq), 0) + 1 INTO NEW.seq FROM org.branch WHERE tenant_id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER branch_seq_default BEFORE INSERT ON org.branch FOR EACH ROW EXECUTE FUNCTION org.branch_seq_default();
CREATE UNIQUE INDEX branch_code_ci_key ON org.branch (tenant_id, lower(code));
CREATE UNIQUE INDEX branch_one_head_office ON org.branch (tenant_id) WHERE is_head_office;
-- Branches are never deleted (UC-038): stock and documents reference them.
CREATE TRIGGER branch_no_delete BEFORE DELETE ON org.branch FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-039 warehouses and bins ----------------------------------------------------------------------------------------------------------
ALTER TABLE org.warehouse DROP CONSTRAINT warehouse_kind_check;
ALTER TABLE org.warehouse
  ADD CONSTRAINT warehouse_kind_check CHECK (kind IN ('SELLABLE','STORE_SHELF','GODOWN','QUARANTINE','VENDOR_RETURN','IN_TRANSIT','DAMAGED')),
  ADD COLUMN status     text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  ADD COLUMN version    integer NOT NULL DEFAULT 1,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  -- "Quarantine warehouse stock is never sellable": sellability is a property of the kind, computed by the database so no caller can override it.
  ADD COLUMN sellable   boolean GENERATED ALWAYS AS (kind IN ('SELLABLE','STORE_SHELF','GODOWN')) STORED;
CREATE UNIQUE INDEX warehouse_code_ci_key ON org.warehouse (tenant_id, lower(code));
CREATE TRIGGER warehouse_no_delete BEFORE DELETE ON org.warehouse FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

CREATE TABLE org.bin (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  label        text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 40),
  rack         text CHECK (rack IS NULL OR length(rack) <= 40),
  shelf        text CHECK (shelf IS NULL OR length(shelf) <= 40),
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id)
);
CREATE UNIQUE INDEX bin_label_key ON org.bin (tenant_id, warehouse_id, lower(label));

-- ---- UC-036 company profile (one row per franchise) + append-only history so "GSTIN change applies to new documents only" ----------------
CREATE TABLE org.franchise_profile (
  tenant_id              uuid PRIMARY KEY REFERENCES platform.tenant(id),
  legal_name             text NOT NULL CHECK (length(btrim(legal_name)) BETWEEN 2 AND 200),
  trade_name             text CHECK (trade_name IS NULL OR length(trade_name) BETWEEN 2 AND 200),
  gstin                  text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  pan                    text CHECK (pan IS NULL OR pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  state_code             text CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$'),
  address                text CHECK (address IS NULL OR length(address) <= 500),
  contact_phone          text CHECK (contact_phone IS NULL OR contact_phone ~ '^[0-9+() -]{6,20}$'),
  contact_email          text CHECK (contact_email IS NULL OR contact_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  logo_ref               text,                        -- storage decision pending (M02-OD-14 / M03-OD-03): reference only, never inline image data
  bank_name              text CHECK (bank_name IS NULL OR length(bank_name) <= 100),
  bank_account_holder    text CHECK (bank_account_holder IS NULL OR length(bank_account_holder) <= 100),
  bank_account_number    text CHECK (bank_account_number IS NULL OR bank_account_number ~ '^[0-9]{6,20}$'),
  bank_ifsc              text CHECK (bank_ifsc IS NULL OR bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  signatory_name         text CHECK (signatory_name IS NULL OR length(signatory_name) <= 100),
  signatory_designation  text CHECK (signatory_designation IS NULL OR length(signatory_designation) <= 100),
  version                integer NOT NULL DEFAULT 1,
  updated_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE org.franchise_profile_history (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  version        integer NOT NULL,
  effective_from timestamptz NOT NULL DEFAULT now(),
  snapshot       jsonb NOT NULL,
  changed_by     uuid,
  PRIMARY KEY (tenant_id, version)
);
CREATE TRIGGER franchise_profile_history_immutable BEFORE UPDATE OR DELETE ON org.franchise_profile_history FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-037 licences ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE org.licence (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL,
  branch_id         uuid NOT NULL,
  licence_type      text NOT NULL CHECK (licence_type IN ('FERTILIZER','PESTICIDE','SEED')),
  number            text NOT NULL CHECK (length(btrim(number)) BETWEEN 2 AND 60),
  issuing_authority text NOT NULL CHECK (length(btrim(issuing_authority)) BETWEEN 2 AND 200),
  valid_from        date NOT NULL,
  valid_to          date NOT NULL,
  scan_ref          text,                             -- storage decision pending (M03-OD-03)
  status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
  version           integer NOT NULL DEFAULT 1,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT licence_valid_range CHECK (valid_to > valid_from),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE UNIQUE INDEX licence_number_key ON org.licence (tenant_id, branch_id, licence_type, lower(number));
CREATE TABLE org.licence_category (
  tenant_id     uuid NOT NULL,
  licence_id    uuid NOT NULL,
  category_code text NOT NULL CHECK (category_code ~ '^[A-Z0-9_]{2,40}$'),
  PRIMARY KEY (tenant_id, licence_id, category_code),
  FOREIGN KEY (tenant_id, licence_id) REFERENCES org.licence (tenant_id, id)
);
CREATE TRIGGER licence_no_delete BEFORE DELETE ON org.licence FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-040 financial years and accounting periods ----------------------------------------------------------------------------------------
CREATE TABLE org.financial_year (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  label       text NOT NULL CHECK (label ~ '^[0-9]{4}-[0-9]{2}$'),
  start_date  date NOT NULL,
  end_date    date NOT NULL,
  status      text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','LOCKED')),
  locked_at   timestamptz,
  locked_by   uuid,
  lock_reason text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, label),
  CONSTRAINT fy_range CHECK (end_date > start_date AND end_date - start_date <= 400),
  CONSTRAINT fy_locked_shape CHECK ((status = 'OPEN' AND locked_at IS NULL) OR (status = 'LOCKED' AND locked_at IS NOT NULL AND length(btrim(coalesce(lock_reason,''))) >= 10))
);
CREATE TABLE org.accounting_period (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  fy_id       uuid NOT NULL,
  label       text NOT NULL CHECK (label ~ '^[0-9]{4}-[0-9]{2}$'),
  start_date  date NOT NULL,
  end_date    date NOT NULL,
  status      text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','LOCKED')),
  locked_at   timestamptz,
  locked_by   uuid,
  lock_reason text,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, start_date),
  CONSTRAINT period_range CHECK (end_date >= start_date),
  CONSTRAINT period_locked_shape CHECK ((status = 'OPEN' AND locked_at IS NULL) OR (status = 'LOCKED' AND locked_at IS NOT NULL AND length(btrim(coalesce(lock_reason,''))) >= 10)),
  FOREIGN KEY (tenant_id, fy_id) REFERENCES org.financial_year (tenant_id, id)
);
CREATE INDEX accounting_period_date ON org.accounting_period (tenant_id, start_date, end_date);

-- Overlapping years are rejected by the database, not only by the application. A per-franchise advisory lock makes the check race-free without needing the btree_gist extension.
CREATE FUNCTION org.fy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: financial years are never deleted'; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('org.fy:' || NEW.tenant_id::text, 0));
    IF EXISTS (SELECT 1 FROM org.financial_year f WHERE f.tenant_id = NEW.tenant_id AND f.start_date <= NEW.end_date AND f.end_date >= NEW.start_date) THEN
      RAISE EXCEPTION 'FY_OVERLAP: financial year % overlaps an existing year', NEW.label;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'LOCKED' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: a locked financial year cannot change'; END IF;
  IF NEW.start_date <> OLD.start_date OR NEW.end_date <> OLD.end_date OR NEW.label <> OLD.label THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: financial year dates are fixed once created'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fy_guard BEFORE INSERT OR UPDATE OR DELETE ON org.financial_year FOR EACH ROW EXECUTE FUNCTION org.fy_guard();
CREATE FUNCTION org.period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: accounting periods are never deleted'; END IF;
  IF OLD.status = 'LOCKED' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: a locked period cannot change'; END IF;
  IF NEW.start_date <> OLD.start_date OR NEW.end_date <> OLD.end_date OR NEW.fy_id <> OLD.fy_id THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: period dates are fixed'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER period_guard BEFORE UPDATE OR DELETE ON org.accounting_period FOR EACH ROW EXECUTE FUNCTION org.period_guard();

-- ---- UC-041 tax: effective-dated, append-only rates; HSN mapping; settings ----------------------------------------------------------------
CREATE TABLE org.tax_rate (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  code           text NOT NULL CHECK (code ~ '^[A-Z0-9_]{2,20}$'),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  kind           text NOT NULL CHECK (kind IN ('GST','EXEMPT','NIL','NON_GST')),
  rate_pct       numeric(5,2) NOT NULL CHECK (rate_pct >= 0 AND rate_pct <= 100),
  effective_from date NOT NULL,
  reason         text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code, effective_from),
  CONSTRAINT tax_zero_kinds CHECK (kind = 'GST' OR rate_pct = 0)
);
CREATE INDEX tax_rate_lookup ON org.tax_rate (tenant_id, code, effective_from DESC);
CREATE TRIGGER tax_rate_immutable BEFORE UPDATE OR DELETE ON org.tax_rate FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TABLE org.hsn_tax_map (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  hsn_code       text NOT NULL CHECK (hsn_code ~ '^[0-9]{4}([0-9]{2}([0-9]{2})?)?$'),
  tax_code       text NOT NULL CHECK (tax_code ~ '^[A-Z0-9_]{2,20}$'),
  effective_from date NOT NULL,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, hsn_code, effective_from)
);
CREATE TRIGGER hsn_tax_map_immutable BEFORE UPDATE OR DELETE ON org.hsn_tax_map FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TABLE org.tax_setting (
  tenant_id          uuid PRIMARY KEY REFERENCES platform.tenant(id),
  composition_scheme boolean NOT NULL DEFAULT false,
  rounding           text NOT NULL DEFAULT 'PAISA' CHECK (rounding IN ('PAISA','RUPEE')),
  version            integer NOT NULL DEFAULT 1,
  updated_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- ---- UC-042 document number series -------------------------------------------------------------------------------------------------------
ALTER TABLE org.document_series
  ADD COLUMN padding    smallint NOT NULL DEFAULT 6 CHECK (padding BETWEEN 1 AND 10),
  ADD COLUMN version    integer NOT NULL DEFAULT 1,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT series_doc_type CHECK (doc_type IN ('TAX_INVOICE','BILL_OF_SUPPLY','CREDIT_NOTE','PURCHASE_ORDER','GRN','PURCHASE_BILL','DEBIT_NOTE','RECEIPT','PAYMENT',
    'JOURNAL','TRANSFER','ADJUSTMENT','QUOTATION','SALES_ORDER','CHALLAN')),
  ADD CONSTRAINT series_prefix_chars CHECK (prefix ~ '^[A-Za-z0-9/-]{1,14}$'),
  -- GST invoice-type numbers are at most 16 characters (UC-042): prefix + zero-padded counter must fit.
  ADD CONSTRAINT series_gst_length CHECK (doc_type NOT IN ('TAX_INVOICE','BILL_OF_SUPPLY','CREDIT_NOTE','DEBIT_NOTE') OR length(prefix) + padding <= 16);
-- Two branches can never share a prefix for the same document type and year, so numbers are unique across the franchise (GST invoice numbers are unique per FY).
CREATE UNIQUE INDEX series_prefix_key ON org.document_series (tenant_id, doc_type, fy, prefix);
CREATE TRIGGER series_no_delete BEFORE DELETE ON org.document_series FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-043 print templates --------------------------------------------------------------------------------------------------------------
CREATE TABLE org.print_template (
  tenant_id          uuid NOT NULL REFERENCES platform.tenant(id),
  doc_type           text NOT NULL CHECK (doc_type IN ('TAX_INVOICE','BILL_OF_SUPPLY','CREDIT_NOTE','PURCHASE_ORDER','GRN','PURCHASE_BILL','DEBIT_NOTE','RECEIPT','PAYMENT',
    'TRANSFER','ADJUSTMENT','QUOTATION','SALES_ORDER','CHALLAN')),
  paper              text NOT NULL DEFAULT 'A4' CHECK (paper IN ('A4','A5','THERMAL_3IN','THERMAL_2IN')),
  show_logo          boolean NOT NULL DEFAULT true,
  show_licence_numbers boolean NOT NULL DEFAULT true,
  show_batch         boolean NOT NULL DEFAULT true,
  show_expiry        boolean NOT NULL DEFAULT true,
  show_hsn           boolean NOT NULL DEFAULT true,
  show_terms         boolean NOT NULL DEFAULT true,
  show_upi_qr        boolean NOT NULL DEFAULT false,
  terms              text CHECK (terms IS NULL OR length(terms) <= 2000),
  footer             text CHECK (footer IS NULL OR length(footer) <= 500),
  version            integer NOT NULL DEFAULT 1,
  updated_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, doc_type)
);

-- ---- UC-044 payment modes ----------------------------------------------------------------------------------------------------------------
CREATE TABLE org.payment_mode (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  code              text NOT NULL CHECK (code IN ('CASH','UPI','CARD','BANK_TRANSFER','CHEQUE','CREDIT','WALLET')),
  enabled           boolean NOT NULL DEFAULT false,
  ledger_account_id uuid,                              -- finance.account (M10, above M03): validated through the LedgerDirectory port
  upi_vpa           text CHECK (upi_vpa IS NULL OR upi_vpa ~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9]{1,31}$'),
  version           integer NOT NULL DEFAULT 1,
  updated_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, code),
  CONSTRAINT payment_enabled_needs_ledger CHECK (NOT enabled OR ledger_account_id IS NOT NULL),
  CONSTRAINT payment_vpa_only_upi CHECK (code = 'UPI' OR upi_vpa IS NULL)
);

-- ---- UC-045 business policies ------------------------------------------------------------------------------------------------------------
-- Only values that differ from the typed default are stored; the application owns the schema (types, ranges, defaults).
CREATE TABLE org.franchise_setting (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_.]{2,60}$'),
  value      jsonb NOT NULL,
  version    integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);
-- Costing method may change only at a financial-year start, so changes are scheduled for a FY start date and never rewritten.
CREATE TABLE org.costing_method_change (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  effective_from date NOT NULL,
  method         text NOT NULL CHECK (method IN ('WEIGHTED_AVERAGE','FIFO')),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, effective_from)
);

SELECT shared.apply_tenant_rls('org.bin');
SELECT shared.apply_tenant_rls('org.franchise_profile');
SELECT shared.apply_tenant_rls('org.franchise_profile_history');
SELECT shared.apply_tenant_rls('org.licence');
SELECT shared.apply_tenant_rls('org.licence_category');
SELECT shared.apply_tenant_rls('org.financial_year');
SELECT shared.apply_tenant_rls('org.accounting_period');
SELECT shared.apply_tenant_rls('org.tax_rate');
SELECT shared.apply_tenant_rls('org.hsn_tax_map');
SELECT shared.apply_tenant_rls('org.tax_setting');
SELECT shared.apply_tenant_rls('org.print_template');
SELECT shared.apply_tenant_rls('org.payment_mode');
SELECT shared.apply_tenant_rls('org.franchise_setting');
SELECT shared.apply_tenant_rls('org.costing_method_change');
GRANT SELECT, INSERT, UPDATE ON org.bin, org.franchise_profile, org.licence, org.financial_year, org.accounting_period, org.tax_setting, org.print_template, org.payment_mode, org.franchise_setting TO agro_app;
GRANT SELECT, INSERT, DELETE ON org.licence_category TO agro_app;
GRANT SELECT, INSERT ON org.franchise_profile_history, org.tax_rate, org.hsn_tax_map TO agro_app;
GRANT SELECT, INSERT, UPDATE ON org.costing_method_change TO agro_app;

-- ---- permissions (catalogue) + grants to the system roles of existing franchises --------------------------------------------------------
INSERT INTO identity.permission (code, module, description) VALUES
  ('org.config.view',          'org', 'View organisation configuration (branches, warehouses, series, tax, payment modes, policies)'),
  ('org.company.manage',       'org', 'Edit the franchise company profile (spec: settings.company)'),
  ('org.licence.manage',       'org', 'Maintain the agro licence register (spec: settings.licence)'),
  ('org.licence.override',     'org', 'Override an expired-licence sale block with a recorded reason, if the franchise policy allows (UC-037)'),
  ('org.branch.manage',        'org', 'Create, edit and deactivate branches (spec: branch.manage)'),
  ('org.warehouse.manage',     'org', 'Create, edit and deactivate warehouses and bins (spec: warehouse.manage)'),
  ('org.financial_year.manage','org', 'Create and lock financial years and accounting periods (spec: accounts.fy.manage)'),
  ('org.tax.manage',           'org', 'Maintain tax rates, HSN mapping and tax settings (spec: settings.tax)'),
  ('org.numbering.manage',     'org', 'Configure document number series (spec: settings.numbering)'),
  ('org.print.manage',         'org', 'Configure print templates (spec: settings.print)'),
  ('org.payment_mode.manage',  'org', 'Configure payment modes and ledger mapping (spec: settings.payment)'),
  ('org.settings.manage',      'org', 'Edit general business policies (spec: settings.general)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','org.config.view'),('franchise_admin','org.company.manage'),('franchise_admin','org.licence.manage'),('franchise_admin','org.licence.override'),
    ('franchise_admin','org.branch.manage'),('franchise_admin','org.warehouse.manage'),('franchise_admin','org.financial_year.manage'),('franchise_admin','org.tax.manage'),
    ('franchise_admin','org.numbering.manage'),('franchise_admin','org.print.manage'),('franchise_admin','org.payment_mode.manage'),('franchise_admin','org.settings.manage'),
    ('branch_manager','org.config.view'),('branch_manager','org.licence.manage'),('branch_manager','org.warehouse.manage'),
    ('accountant','org.config.view'),('accountant','org.financial_year.manage'),('accountant','org.tax.manage'),('accountant','org.payment_mode.manage'),
    ('cashier','org.config.view'),('inventory_keeper','org.config.view'),('purchase_officer','org.config.view'),('hr_manager','org.config.view'),
    ('field_officer','org.config.view'),('auditor','org.config.view')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
