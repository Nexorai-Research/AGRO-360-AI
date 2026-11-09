-- 0028 M11 Compliance & Tax, slice A: GST return data (UC-201..204), reverse charge (UC-205), TDS / TCS (UC-206).
-- Design record: docs/adr/0014-m11-compliance-tax.md. Everything here is DATA a qualified person configures; no rate, threshold or section is pre-filled (D3102 AC-01).
-- Return data is computed from the sales and purchase registers (never retyped) and frozen in a snapshot when it is used for filing.
CREATE SCHEMA IF NOT EXISTS compliance;
GRANT USAGE ON SCHEMA compliance TO agro_app;

-- ---- settings (one row per franchise) --------------------------------------------------------------------------------------------------------
CREATE TABLE compliance.setting (
  tenant_id        uuid PRIMARY KEY REFERENCES platform.tenant(id),
  hsn_digits       smallint NOT NULL DEFAULT 6 CHECK (hsn_digits IN (4, 6, 8)),             -- UC-203: digit level of the HSN summary
  itc_tolerance    numeric(19,4) NOT NULL DEFAULT 1 CHECK (itc_tolerance >= 0),             -- UC-204: amount difference still counted as a match
  rcm_enabled      boolean NOT NULL DEFAULT true,
  tds_enabled      boolean NOT NULL DEFAULT false,
  b2c_large_limit  numeric(19,4) NOT NULL DEFAULT 250000 CHECK (b2c_large_limit >= 0),      -- inter-state B2C invoice value above which it is listed one by one (configurable, not law)
  uqc_overrides    jsonb NOT NULL DEFAULT '{}',                                              -- unit code -> UQC, over the built-in mapping
  doc_alert_days   integer[] NOT NULL DEFAULT '{60,30,7}',                                   -- UC-328 lead times
  version          integer NOT NULL DEFAULT 1,
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
SELECT shared.apply_tenant_rls('compliance.setting');
GRANT SELECT, INSERT, UPDATE ON compliance.setting TO agro_app;

-- Document counters (self-invoices SI-, and in slice B the case and recall numbers); the row lock of the counter serialises concurrent callers.
CREATE TABLE compliance.counter (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  kind      text NOT NULL,
  last_no   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, kind)
);
SELECT shared.apply_tenant_rls('compliance.counter');
GRANT SELECT, INSERT, UPDATE ON compliance.counter TO agro_app;

-- ---- UC-201 / 202 snapshots: the data used for filing, frozen -----------------------------------------------------------------------------------
CREATE TABLE compliance.gst_snapshot (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  return_type  text NOT NULL CHECK (return_type IN ('GSTR1','GSTR3B')),
  period       text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  version      integer NOT NULL CHECK (version >= 1),
  payload      jsonb NOT NULL,
  checksum     text NOT NULL,
  note         text CHECK (note IS NULL OR length(note) <= 500),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, return_type, period, version)
);
CREATE TRIGGER gst_snapshot_immutable BEFORE UPDATE OR DELETE ON compliance.gst_snapshot FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.gst_snapshot');
GRANT SELECT, INSERT ON compliance.gst_snapshot TO agro_app;

-- ---- UC-204 GSTR-2B import, ITC decisions and blocked-credit configuration ---------------------------------------------------------------------------
CREATE TABLE compliance.gstr2b_import (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  period      text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  file_name   text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  checksum    text NOT NULL,
  line_count  integer NOT NULL CHECK (line_count >= 0),
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, checksum)
);
CREATE TABLE compliance.gstr2b_line (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  import_id     uuid NOT NULL,
  period        text NOT NULL,
  supplier_gstin text NOT NULL CHECK (supplier_gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  invoice_no    text NOT NULL CHECK (length(btrim(invoice_no)) BETWEEN 1 AND 60),
  invoice_norm  text NOT NULL,
  invoice_date  date,
  taxable       numeric(19,4) NOT NULL DEFAULT 0,
  cgst          numeric(19,4) NOT NULL DEFAULT 0,
  sgst          numeric(19,4) NOT NULL DEFAULT 0,
  igst          numeric(19,4) NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, import_id) REFERENCES compliance.gstr2b_import (tenant_id, id),
  UNIQUE (tenant_id, supplier_gstin, invoice_norm, period)
);
CREATE INDEX gstr2b_line_period ON compliance.gstr2b_line (tenant_id, period);
CREATE TRIGGER gstr2b_import_immutable BEFORE UPDATE OR DELETE ON compliance.gstr2b_import FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER gstr2b_line_immutable BEFORE UPDATE OR DELETE ON compliance.gstr2b_line FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.gstr2b_import');
SELECT shared.apply_tenant_rls('compliance.gstr2b_line');
GRANT SELECT, INSERT ON compliance.gstr2b_import, compliance.gstr2b_line TO agro_app;

-- Blocked credit is configuration: a product or a category whose input tax is not claimed, with the reason the franchise's adviser gave (D2708-OD-03).
CREATE TABLE compliance.itc_block (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('SKU','CATEGORY')),
  ref_id      uuid NOT NULL,
  reason      text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
  active      boolean NOT NULL DEFAULT true,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX itc_block_key ON compliance.itc_block (tenant_id, kind, ref_id) WHERE active;
SELECT shared.apply_tenant_rls('compliance.itc_block');
GRANT SELECT, INSERT, UPDATE ON compliance.itc_block TO agro_app;

-- A person's decision on one purchase bill: claim it, or block it with a reason. No row = the configuration decides.
CREATE TABLE compliance.itc_decision (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  bill_id     uuid NOT NULL,
  decision    text NOT NULL CHECK (decision IN ('CLAIM','BLOCK')),
  reason      text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
  decided_by  uuid,
  decided_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bill_id)
);
SELECT shared.apply_tenant_rls('compliance.itc_decision');
GRANT SELECT, INSERT, UPDATE ON compliance.itc_decision TO agro_app;

-- ---- UC-205 reverse charge ---------------------------------------------------------------------------------------------------------------------
-- Applicability is DATA (D3102): a rule names who or what is under reverse charge; nothing is assumed from the law here.
CREATE TABLE compliance.rcm_rule (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  applies_to    text NOT NULL CHECK (applies_to IN ('UNREGISTERED_SUPPLIER','SUPPLIER','CATEGORY')),
  ref_id        uuid,                                   -- the supplier or category (null for UNREGISTERED_SUPPLIER)
  active        boolean NOT NULL DEFAULT true,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT rcm_rule_ref CHECK ((applies_to = 'UNREGISTERED_SUPPLIER') = (ref_id IS NULL))
);
SELECT shared.apply_tenant_rls('compliance.rcm_rule');
GRANT SELECT, INSERT, UPDATE ON compliance.rcm_rule TO agro_app;
CREATE TABLE compliance.rcm_entry (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  bill_id         uuid NOT NULL,
  supplier_id     uuid NOT NULL,
  supplier_name   text NOT NULL,
  branch_id       uuid,
  entry_date      date NOT NULL,
  taxable         numeric(19,4) NOT NULL CHECK (taxable >= 0),
  cgst            numeric(19,4) NOT NULL DEFAULT 0,
  sgst            numeric(19,4) NOT NULL DEFAULT 0,
  igst            numeric(19,4) NOT NULL DEFAULT 0,
  self_invoice_no text NOT NULL,
  rule_id         uuid,
  itc_claimable   boolean NOT NULL DEFAULT true,
  status          text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','POSTED','REVERSED')),
  journal_id      uuid,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bill_id),
  UNIQUE (tenant_id, self_invoice_no)
);
CREATE INDEX rcm_entry_date ON compliance.rcm_entry (tenant_id, entry_date);
SELECT shared.apply_tenant_rls('compliance.rcm_entry');
GRANT SELECT, INSERT, UPDATE ON compliance.rcm_entry TO agro_app;

-- ---- UC-206 TDS / TCS ------------------------------------------------------------------------------------------------------------------------
-- A section is effective-dated and append-only: a change is a new row from a new date. Rates and thresholds are entered by the franchise's adviser.
CREATE TABLE compliance.tds_section (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  code             text NOT NULL CHECK (code ~ '^[A-Z0-9()_-]{1,20}$'),
  kind             text NOT NULL CHECK (kind IN ('TDS','TCS')),
  party_type       text NOT NULL CHECK (party_type IN ('SUPPLIER','CUSTOMER')),
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  rate_pct         numeric(7,4) NOT NULL CHECK (rate_pct >= 0 AND rate_pct <= 100),
  rate_no_pan_pct  numeric(7,4) NOT NULL CHECK (rate_no_pan_pct >= 0 AND rate_no_pan_pct <= 100),
  annual_threshold numeric(19,4) NOT NULL DEFAULT 0 CHECK (annual_threshold >= 0),
  effective_from   date NOT NULL,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code, effective_from),
  CONSTRAINT tds_kind_party CHECK ((kind = 'TDS' AND party_type = 'SUPPLIER') OR (kind = 'TCS' AND party_type IN ('SUPPLIER','CUSTOMER')))
);
CREATE TRIGGER tds_section_immutable BEFORE UPDATE OR DELETE ON compliance.tds_section FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.tds_section');
GRANT SELECT, INSERT ON compliance.tds_section TO agro_app;
-- One row per document counted towards a party's yearly total, in the order they happened; the deduction (possibly zero) is on the row.
CREATE TABLE compliance.tds_entry (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  section_id     uuid NOT NULL,
  party_type     text NOT NULL,
  party_id       uuid NOT NULL,
  party_name     text NOT NULL,
  party_pan      text,
  doc_type       text NOT NULL CHECK (doc_type IN ('PURCHASE_BILL','SALES_INVOICE')),
  doc_id         uuid NOT NULL,
  doc_no         text NOT NULL,
  doc_date       date NOT NULL,
  fy_label       text NOT NULL,
  base_amount    numeric(19,4) NOT NULL CHECK (base_amount >= 0),
  cumulative_before numeric(19,4) NOT NULL CHECK (cumulative_before >= 0),
  deduct_on      numeric(19,4) NOT NULL CHECK (deduct_on >= 0),
  rate_pct       numeric(7,4) NOT NULL,
  pan_missing    boolean NOT NULL DEFAULT false,
  amount         numeric(19,4) NOT NULL CHECK (amount >= 0),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, section_id) REFERENCES compliance.tds_section (tenant_id, id),
  UNIQUE (tenant_id, section_id, doc_type, doc_id)
);
CREATE INDEX tds_entry_party ON compliance.tds_entry (tenant_id, section_id, party_id, fy_label, doc_date);
CREATE TRIGGER tds_entry_immutable BEFORE UPDATE OR DELETE ON compliance.tds_entry FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.tds_entry');
GRANT SELECT, INSERT ON compliance.tds_entry TO agro_app;

-- ======================================================================= permissions ==============================================================================
INSERT INTO identity.permission (code, module, description) VALUES
  ('compliance.gst.view',      'compliance', 'See GSTR-1, GSTR-3B, HSN summary, ITC register and the TDS report (UC-201 to 206)'),
  ('compliance.gst.snapshot',  'compliance', 'Freeze return data into a snapshot and export it (UC-201, 202)'),
  ('compliance.itc.manage',    'compliance', 'Import GSTR-2B, reconcile input credit, set blocked credit and decide a bill (UC-204)'),
  ('compliance.rcm.manage',    'compliance', 'Configure and record reverse charge (UC-205)'),
  ('compliance.tds.manage',    'compliance', 'Configure TDS / TCS sections and record deductions (UC-206)'),
  ('compliance.settings.manage','compliance','Change compliance settings: HSN digit level, match tolerance, alert lead times (UC-203, 204, 328)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','compliance.gst.view'),('franchise_admin','compliance.gst.snapshot'),('franchise_admin','compliance.itc.manage'),('franchise_admin','compliance.rcm.manage'),
    ('franchise_admin','compliance.tds.manage'),('franchise_admin','compliance.settings.manage'),
    ('accountant','compliance.gst.view'),('accountant','compliance.gst.snapshot'),('accountant','compliance.itc.manage'),('accountant','compliance.rcm.manage'),('accountant','compliance.tds.manage'),
    ('auditor','compliance.gst.view')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
