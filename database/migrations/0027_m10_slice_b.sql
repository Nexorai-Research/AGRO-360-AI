-- 0027 M10 Accounting & Finance, slice B: expenses with approval (UC-185, 367), petty cash (UC-198), bank statements and reconciliation (UC-187, 358, 359), budgets (UC-366),
-- the exception queue (UC-368), year-end closing (UC-196), accounting export (UC-200, 369) and inter-branch transactions (UC-363, 370). Journals stay immutable: everything here
-- posts through the same posting engine; these tables hold the documents and their lifecycle.

-- ======================================================================= settings and numbering ==================================================================
ALTER TABLE finance.setting
  ADD COLUMN expense_basis           text NOT NULL DEFAULT 'CASH' CHECK (expense_basis IN ('CASH','ACCRUAL')),   -- D2905-OD-01: when an expense reaches the books
  ADD COLUMN expense_approval_amount numeric(19,4) CHECK (expense_approval_amount IS NULL OR expense_approval_amount > 0);
ALTER TABLE finance.counter DROP CONSTRAINT counter_kind_check;
ALTER TABLE finance.counter ADD CONSTRAINT counter_kind_check CHECK (kind IN ('JOURNAL','PAYMENT','RECEIPT','CONTRA','OPENING','EXPENSE','INTERCOMPANY','EXCEPTION'));

-- ======================================================================= expenses ================================================================================
CREATE TABLE finance.expense (
  tenant_id           uuid NOT NULL REFERENCES platform.tenant(id),
  id                  uuid NOT NULL,
  expense_no          text NOT NULL,
  expense_date        date NOT NULL,
  branch_id           uuid,
  account_id          uuid NOT NULL,                 -- the expense category (a ledger account)
  payee               text NOT NULL CHECK (length(btrim(payee)) BETWEEN 2 AND 100),
  amount              numeric(19,4) NOT NULL CHECK (amount > 0),     -- before tax
  tax_amount          numeric(19,4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  input_tax_eligible  boolean NOT NULL DEFAULT false,               -- eligible tax goes to 1300, otherwise it is part of the expense
  document_no         text CHECK (document_no IS NULL OR length(document_no) <= 60),
  attachment_ref      text CHECK (attachment_ref IS NULL OR length(attachment_ref) <= 300),
  cost_centre_id      uuid,
  notes               text CHECK (notes IS NULL OR length(notes) <= 500),
  status              text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','PAID','REJECTED','REVERSED')),
  dup_key             text NOT NULL,                 -- payee + amount + date + document number, for duplicate detection
  payment_account_id  uuid,
  paid_on             date,
  template_id         uuid,
  accrual_journal_id  uuid,
  payment_journal_id  uuid,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  submitted_by        uuid,
  submitted_at        timestamptz,
  approved_by         uuid,
  approved_at         timestamptz,
  rejected_by         uuid,
  decision_note       text,
  paid_by             uuid,
  reversed_by         uuid,
  reversed_at         timestamptz,
  reverse_reason      text,
  version             integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, expense_no),
  FOREIGN KEY (tenant_id, account_id) REFERENCES finance.account (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_account_id) REFERENCES finance.account (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_centre_id) REFERENCES finance.cost_centre (tenant_id, id),
  CONSTRAINT expense_checker_is_other CHECK (approved_by IS NULL OR created_by IS NULL OR approved_by <> created_by),
  CONSTRAINT expense_rejecter_is_other CHECK (rejected_by IS NULL OR created_by IS NULL OR rejected_by <> created_by),
  CONSTRAINT expense_paid_has_journal CHECK (status <> 'PAID' OR payment_journal_id IS NOT NULL)
);
CREATE INDEX expense_dup ON finance.expense (tenant_id, dup_key);
CREATE INDEX expense_by_status ON finance.expense (tenant_id, status, expense_date);

-- recurring expense templates (rent, internet): one draft per template per month, never twice
CREATE TABLE finance.expense_template (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  account_id      uuid NOT NULL,
  payee           text NOT NULL CHECK (length(btrim(payee)) BETWEEN 2 AND 100),
  amount          numeric(19,4) NOT NULL CHECK (amount > 0),
  tax_amount      numeric(19,4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  input_tax_eligible boolean NOT NULL DEFAULT false,
  branch_id       uuid,
  cost_centre_id  uuid,
  day_of_month    integer NOT NULL CHECK (day_of_month BETWEEN 1 AND 28),
  next_date       date NOT NULL,
  active          boolean NOT NULL DEFAULT true,
  version         integer NOT NULL DEFAULT 1,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES finance.account (tenant_id, id)
);
CREATE UNIQUE INDEX expense_one_per_template_month ON finance.expense (tenant_id, template_id, expense_date) WHERE template_id IS NOT NULL;

-- ======================================================================= petty cash ==============================================================================
CREATE TABLE finance.petty_cash_fund (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  branch_id     uuid NOT NULL,
  account_id    uuid NOT NULL,                       -- its own CASH ledger, so the cash book and every voucher work on it
  float_amount  numeric(19,4) NOT NULL CHECK (float_amount > 0),
  custodian     text NOT NULL CHECK (length(btrim(custodian)) BETWEEN 2 AND 80),
  active        boolean NOT NULL DEFAULT true,
  version       integer NOT NULL DEFAULT 1,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id),
  UNIQUE (tenant_id, account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES finance.account (tenant_id, id)
);
CREATE TABLE finance.petty_cash_count (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  fund_id         uuid NOT NULL,
  counted_on      date NOT NULL,
  counted_amount  numeric(19,4) NOT NULL CHECK (counted_amount >= 0),
  book_amount     numeric(19,4) NOT NULL,
  difference      numeric(19,4) NOT NULL,            -- counted - book: negative = shortage
  status          text NOT NULL CHECK (status IN ('MATCHED','PENDING_APPROVAL','POSTED','REJECTED')),
  note            text,
  counted_by      uuid,
  approved_by     uuid,
  journal_id      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, fund_id) REFERENCES finance.petty_cash_fund (tenant_id, id),
  CONSTRAINT petty_count_checker_is_other CHECK (approved_by IS NULL OR counted_by IS NULL OR approved_by <> counted_by)
);

-- ======================================================================= bank statements and reconciliation ======================================================
CREATE TABLE finance.bank_statement (
  tenant_id        uuid NOT NULL REFERENCES platform.tenant(id),
  id               uuid NOT NULL,
  bank_account_id  uuid NOT NULL,
  file_name        text NOT NULL CHECK (length(file_name) <= 200),
  checksum         text NOT NULL,                    -- the same file can never be imported twice
  period_from      date,
  period_to        date,
  closing_balance  numeric(19,4),
  line_count       integer NOT NULL,
  imported_by      uuid,
  imported_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bank_account_id, checksum),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES finance.bank_account (tenant_id, id)
);
CREATE TABLE finance.bank_statement_line (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL,
  statement_id         uuid NOT NULL,
  bank_account_id      uuid NOT NULL,
  line_no              integer NOT NULL,
  txn_date             date NOT NULL,
  narration            text NOT NULL DEFAULT '',
  reference            text,
  withdrawal           numeric(19,4) NOT NULL DEFAULT 0 CHECK (withdrawal >= 0),   -- money out of the bank
  deposit              numeric(19,4) NOT NULL DEFAULT 0 CHECK (deposit >= 0),      -- money in
  balance              numeric(19,4),
  line_hash            text NOT NULL,
  status               text NOT NULL DEFAULT 'UNMATCHED' CHECK (status IN ('UNMATCHED','SUGGESTED','MATCHED','RECONCILED')),
  match_journal_line_id uuid,
  suggested_journal_line_id uuid,
  confidence           numeric(5,2),
  matched_by           uuid,
  matched_at           timestamptz,
  rule                 text,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bank_account_id, line_hash),    -- a line already imported through another file is skipped
  CHECK ((withdrawal > 0 AND deposit = 0) OR (deposit > 0 AND withdrawal = 0)),
  FOREIGN KEY (tenant_id, statement_id) REFERENCES finance.bank_statement (tenant_id, id)
);
CREATE UNIQUE INDEX bank_line_one_match ON finance.bank_statement_line (tenant_id, match_journal_line_id) WHERE match_journal_line_id IS NOT NULL;
CREATE TABLE finance.bank_reconciliation (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL,
  bank_account_id   uuid NOT NULL,
  as_on             date NOT NULL,
  statement_balance numeric(19,4) NOT NULL,
  book_balance      numeric(19,4) NOT NULL,
  unmatched_bank    integer NOT NULL,
  unmatched_book    integer NOT NULL,
  signed_by         uuid,
  signed_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bank_account_id, as_on),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES finance.bank_account (tenant_id, id)
);

-- ======================================================================= budgets ==================================================================================
CREATE TABLE finance.budget (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  fy_label     text NOT NULL CHECK (fy_label ~ '^[0-9]{4}-[0-9]{2}$'),
  version      integer NOT NULL DEFAULT 1,
  status       text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PENDING_APPROVAL','APPROVED','SUPERSEDED')),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  submitted_by uuid,
  approved_by  uuid,
  approved_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, fy_label, version),
  CONSTRAINT budget_checker_is_other CHECK (approved_by IS NULL OR created_by IS NULL OR approved_by <> created_by)
);
CREATE UNIQUE INDEX budget_one_approved ON finance.budget (tenant_id, fy_label) WHERE status = 'APPROVED';
CREATE TABLE finance.budget_line (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  budget_id       uuid NOT NULL,
  account_id      uuid NOT NULL,
  branch_id       uuid,
  cost_centre_id  uuid,
  month           date NOT NULL CHECK (extract(day FROM month) = 1),
  amount          numeric(19,4) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, budget_id) REFERENCES finance.budget (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES finance.account (tenant_id, id)
);
CREATE UNIQUE INDEX budget_line_unique ON finance.budget_line (tenant_id, budget_id, account_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce(cost_centre_id, '00000000-0000-0000-0000-000000000000'::uuid), month);
-- an approved budget is frozen: a change is a new version
CREATE FUNCTION finance.budget_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; bid uuid; tid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN bid := OLD.budget_id; tid := OLD.tenant_id; ELSE bid := NEW.budget_id; tid := NEW.tenant_id; END IF;
  SELECT status INTO st FROM finance.budget WHERE tenant_id = tid AND id = bid;
  IF st IS NOT NULL AND st <> 'DRAFT' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: the lines of a % budget cannot change; make a new version', st; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER budget_line_guard BEFORE INSERT OR UPDATE OR DELETE ON finance.budget_line FOR EACH ROW EXECUTE FUNCTION finance.budget_line_guard();

-- ======================================================================= exception queue ==========================================================================
CREATE TABLE finance.exception_item (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  exception_no    text NOT NULL,
  code            text NOT NULL CHECK (code ~ '^EX-[0-9]{2}$'),                 -- D2713 section 3 catalogue
  severity        text NOT NULL CHECK (severity IN ('S1','S2','S3')),
  title           text NOT NULL,
  detail          jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key      text NOT NULL,
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
  raised_at       timestamptz NOT NULL DEFAULT now(),
  acknowledged_by uuid,
  resolved_by     uuid,
  resolved_at     timestamptz,
  resolution      text,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, exception_no),
  CONSTRAINT exception_resolved_has_note CHECK (status <> 'RESOLVED' OR length(btrim(coalesce(resolution, ''))) >= 5)
);
CREATE UNIQUE INDEX exception_one_open ON finance.exception_item (tenant_id, dedupe_key) WHERE status <> 'RESOLVED';

-- ======================================================================= year-end closing =========================================================================
CREATE TABLE finance.year_end_close (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  fy_id       uuid NOT NULL,
  fy_label    text NOT NULL,
  closed_on   date NOT NULL,
  net_profit  numeric(19,4) NOT NULL,
  journal_id  uuid,
  next_fy_label text,
  closed_by   uuid,
  closed_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, fy_id)                           -- idempotent: a year is closed once
);

-- ======================================================================= accounting export ========================================================================
CREATE TABLE finance.export_mapping (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  account_id     uuid NOT NULL,
  external_code  text NOT NULL CHECK (length(btrim(external_code)) BETWEEN 1 AND 60),
  external_name  text CHECK (external_name IS NULL OR length(external_name) <= 100),
  PRIMARY KEY (tenant_id, account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES finance.account (tenant_id, id)
);
CREATE TABLE finance.export_log (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  format      text NOT NULL CHECK (format IN ('GENERIC','TALLY')),
  from_date   date NOT NULL,
  to_date     date NOT NULL,
  checksum    text NOT NULL,
  row_count   integer NOT NULL,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, format, from_date, to_date, checksum)   -- replaying the same export finds the first one
);

-- ======================================================================= inter-branch transactions ===============================================================
CREATE TABLE finance.intercompany (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  txn_no       text NOT NULL,
  txn_date     date NOT NULL,
  from_branch  uuid NOT NULL,
  to_branch    uuid NOT NULL,
  amount       numeric(19,4) NOT NULL CHECK (amount > 0),
  description  text NOT NULL CHECK (length(btrim(description)) BETWEEN 3 AND 300),
  journal_id   uuid NOT NULL,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, txn_no),
  CHECK (from_branch <> to_branch),
  FOREIGN KEY (tenant_id, journal_id) REFERENCES finance.journal (tenant_id, id)
);

-- ======================================================================= RLS and grants ==========================================================================
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['finance.expense','finance.expense_template','finance.petty_cash_fund','finance.petty_cash_count','finance.bank_statement','finance.bank_statement_line',
                           'finance.bank_reconciliation','finance.budget','finance.budget_line','finance.exception_item','finance.year_end_close','finance.export_mapping','finance.export_log',
                           'finance.intercompany']
  LOOP
    PERFORM shared.apply_tenant_rls(t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON finance.expense, finance.expense_template, finance.petty_cash_fund, finance.petty_cash_count, finance.bank_statement_line, finance.budget,
  finance.exception_item, finance.export_mapping, finance.bank_reconciliation TO agro_app;
GRANT SELECT, INSERT ON finance.bank_statement, finance.year_end_close, finance.export_log, finance.intercompany TO agro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON finance.budget_line TO agro_app;
GRANT DELETE ON finance.export_mapping, finance.bank_reconciliation TO agro_app;

-- ======================================================================= permissions ==============================================================================
INSERT INTO identity.permission (code, module, description) VALUES
  ('finance.expense.create',    'finance', 'Record, edit and submit branch expenses and recurring templates (UC-185)'),
  ('finance.expense.approve',   'finance', 'Approve or reject an expense submitted by someone else (UC-367)'),
  ('finance.expense.pay',       'finance', 'Pay an approved expense and post it to the books (UC-185)'),
  ('finance.pettycash.manage',  'finance', 'Run the petty cash fund of a branch: expenses, replenishment and counts (UC-198)'),
  ('finance.bankrec.manage',    'finance', 'Import bank statements, match, create entries for bank charges and sign a reconciliation (UC-187, 358, 359)'),
  ('finance.budget.manage',     'finance', 'Prepare and submit budgets (UC-366)'),
  ('finance.budget.approve',    'finance', 'Approve a budget prepared by someone else (UC-366)'),
  ('finance.yearend.close',     'finance', 'Close the financial year (UC-196)'),
  ('finance.export.run',        'finance', 'Map accounts to external codes and export to the accountant (UC-200, 369)'),
  ('finance.exception.manage',  'finance', 'Work the financial exception queue (UC-368)'),
  ('finance.intercompany.manage','finance', 'Record transactions between branches (UC-363, 370)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','finance.expense.create'),('franchise_admin','finance.expense.approve'),('franchise_admin','finance.expense.pay'),('franchise_admin','finance.pettycash.manage'),
    ('franchise_admin','finance.bankrec.manage'),('franchise_admin','finance.budget.manage'),('franchise_admin','finance.budget.approve'),('franchise_admin','finance.yearend.close'),
    ('franchise_admin','finance.export.run'),('franchise_admin','finance.exception.manage'),('franchise_admin','finance.intercompany.manage'),
    ('accountant','finance.expense.create'),('accountant','finance.expense.pay'),('accountant','finance.pettycash.manage'),('accountant','finance.bankrec.manage'),
    ('accountant','finance.budget.manage'),('accountant','finance.export.run'),('accountant','finance.exception.manage'),('accountant','finance.intercompany.manage'),
    ('branch_manager','finance.expense.create'),('branch_manager','finance.pettycash.manage')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
