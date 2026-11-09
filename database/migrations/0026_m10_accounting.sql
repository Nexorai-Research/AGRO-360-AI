-- 0026 M10 Accounting & Finance (UC-176..199 core): account groups and protected system accounts, cost centres, vouchers (manual journal, payment, receipt, contra, opening balances) with
-- maker-checker, bank accounts, finance settings, one-way reversal links, and a controlled period unlock.
-- Journals stay immutable (0004): a correction is always a NEW journal that points at the original with reverses_id.

-- ======================================================================= account groups (UC-176) ================================================================
-- The report sections (P&L, balance sheet) come from the group an account belongs to. A group added by the franchise sits under a system group and inherits its section.
CREATE TABLE finance.account_group (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  code       text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  type       text NOT NULL CHECK (type IN ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
  parent_id  uuid,
  section    text NOT NULL CHECK (section IN ('CASH_BANK','RECEIVABLES','INVENTORY','OTHER_ASSETS','PAYABLES','OTHER_LIABILITIES','EQUITY','SALES','OTHER_INCOME','COST_OF_SALES','OPERATING_EXPENSES')),
  sort       integer NOT NULL DEFAULT 0,
  is_system  boolean NOT NULL DEFAULT false,
  active     boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES finance.account_group (tenant_id, id),
  CONSTRAINT group_user_has_parent CHECK (is_system OR parent_id IS NOT NULL)
);

ALTER TABLE finance.account
  ADD COLUMN group_id    uuid,
  ADD COLUMN is_system   boolean NOT NULL DEFAULT false,         -- used by auto-postings: never re-typed, re-coded or deactivated
  ADD COLUMN cash_bank   text CHECK (cash_bank IN ('CASH','BANK')),   -- contra vouchers and the cash / bank books use only these
  ADD COLUMN description text,
  ADD COLUMN version     integer NOT NULL DEFAULT 1;
ALTER TABLE finance.account ADD CONSTRAINT account_group_fk FOREIGN KEY (tenant_id, group_id) REFERENCES finance.account_group (tenant_id, id);

CREATE FUNCTION finance.account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.is_system AND (NEW.code <> OLD.code OR NEW.type <> OLD.type OR NEW.is_control <> OLD.is_control OR NEW.is_system <> OLD.is_system
                        OR (OLD.cash_bank IS NOT NULL AND NEW.cash_bank IS DISTINCT FROM OLD.cash_bank) OR (OLD.active AND NOT NEW.active)) THEN
    RAISE EXCEPTION 'SYSTEM_ACCOUNT_PROTECTED: account % is used by automatic postings and cannot be re-coded, re-typed or deactivated', OLD.code;
  END IF;
  IF (NEW.code <> OLD.code OR NEW.type <> OLD.type) AND EXISTS (SELECT 1 FROM finance.journal_line jl WHERE jl.tenant_id = OLD.tenant_id AND jl.account_id = OLD.id) THEN
    RAISE EXCEPTION 'ACCOUNT_IN_USE: account % already has postings; its code and type cannot change', OLD.code;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER account_guard BEFORE UPDATE ON finance.account FOR EACH ROW EXECUTE FUNCTION finance.account_guard();

-- ======================================================================= cost centres (UC-194) =================================================================
-- Every journal line already carries its branch (the branch is the automatic cost centre). These are the EXTRA ones: a vehicle, a field team.
CREATE TABLE finance.cost_centre (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  code       text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  active     boolean NOT NULL DEFAULT true,
  version    integer NOT NULL DEFAULT 1,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);

ALTER TABLE finance.journal      ADD COLUMN narration text;
ALTER TABLE finance.journal_line ADD COLUMN cost_centre_id uuid, ADD COLUMN narration text;
ALTER TABLE finance.journal_line ADD CONSTRAINT journal_line_cost_centre_fk FOREIGN KEY (tenant_id, cost_centre_id) REFERENCES finance.cost_centre (tenant_id, id);
-- "cannot reverse twice" (UC-197) is a database rule: one reversal per journal
CREATE UNIQUE INDEX journal_reversed_once ON finance.journal (tenant_id, reverses_id) WHERE reverses_id IS NOT NULL;
CREATE INDEX journal_line_cost_centre ON finance.journal_line (tenant_id, cost_centre_id) WHERE cost_centre_id IS NOT NULL;
CREATE INDEX journal_by_date ON finance.journal (tenant_id, journal_date);
CREATE INDEX journal_line_branch ON finance.journal_line (tenant_id, branch_id);

-- ======================================================================= settings and numbering =================================================================
-- One row per franchise. Every limit is the franchise's own decision (D2708-OD, D2905-OD-02): no row means "no limit".
CREATE TABLE finance.setting (
  tenant_id                uuid PRIMARY KEY REFERENCES platform.tenant(id),
  journal_approval_amount  numeric(19,4) CHECK (journal_approval_amount IS NULL OR journal_approval_amount > 0),   -- a voucher above this needs a different approver
  cash_payment_limit       numeric(19,4) CHECK (cash_payment_limit IS NULL OR cash_payment_limit > 0),             -- a cash payment above this carries a warning
  require_cost_centre      boolean NOT NULL DEFAULT false,                                                         -- manual income / expense lines need a branch or cost centre
  attachment_required_above numeric(19,4) CHECK (attachment_required_above IS NULL OR attachment_required_above > 0),
  version                  integer NOT NULL DEFAULT 1,
  updated_by               uuid,
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE finance.counter (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  kind      text NOT NULL CHECK (kind IN ('JOURNAL','PAYMENT','RECEIPT','CONTRA','OPENING')),
  last_no   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, kind)
);

-- ======================================================================= vouchers (UC-182, 183, 184, 177, 197) ====================================================
CREATE TABLE finance.voucher (
  tenant_id          uuid NOT NULL REFERENCES platform.tenant(id),
  id                 uuid NOT NULL,
  voucher_no         text NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('JOURNAL','PAYMENT','RECEIPT','CONTRA','OPENING')),
  status             text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PENDING_APPROVAL','POSTED','REVERSED','REJECTED','CANCELLED')),
  voucher_date       date NOT NULL,
  branch_id          uuid,
  narration          text NOT NULL CHECK (length(btrim(narration)) BETWEEN 3 AND 500),
  total              numeric(19,4) NOT NULL DEFAULT 0 CHECK (total >= 0),
  attachment_ref     text CHECK (attachment_ref IS NULL OR length(attachment_ref) <= 300),
  source_type        text,                              -- a cash deposit from a POS shift names the shift here (UC-184)
  source_id          uuid,
  journal_id         uuid,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  submitted_by       uuid,
  submitted_at       timestamptz,
  approved_by        uuid,
  approved_at        timestamptz,
  rejected_by        uuid,
  rejected_at        timestamptz,
  decision_note      text,
  posted_by          uuid,
  posted_at          timestamptz,
  reversal_journal_id uuid,
  reversed_by        uuid,
  reversed_at        timestamptz,
  reverse_reason     text,
  version            integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, voucher_no),
  FOREIGN KEY (tenant_id, journal_id) REFERENCES finance.journal (tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_journal_id) REFERENCES finance.journal (tenant_id, id),
  CONSTRAINT voucher_source_pair CHECK ((source_type IS NULL) = (source_id IS NULL)),
  CONSTRAINT voucher_posted_has_journal CHECK (status NOT IN ('POSTED','REVERSED') OR journal_id IS NOT NULL),
  CONSTRAINT voucher_checker_is_other CHECK (approved_by IS NULL OR created_by IS NULL OR approved_by <> created_by),
  CONSTRAINT voucher_rejecter_is_other CHECK (rejected_by IS NULL OR created_by IS NULL OR rejected_by <> created_by),
  CONSTRAINT voucher_reversed_has_reason CHECK (status <> 'REVERSED' OR (reversal_journal_id IS NOT NULL AND length(btrim(coalesce(reverse_reason, ''))) >= 5))
);
-- only one opening-balance voucher can be live at a time (UC-177); to change it, reverse it first
CREATE UNIQUE INDEX voucher_one_opening ON finance.voucher (tenant_id) WHERE kind = 'OPENING' AND status = 'POSTED';
CREATE INDEX voucher_by_status ON finance.voucher (tenant_id, status, voucher_date);
CREATE INDEX voucher_by_source ON finance.voucher (tenant_id, source_type, source_id) WHERE source_type IS NOT NULL;

CREATE TABLE finance.voucher_line (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  voucher_id     uuid NOT NULL,
  line_no        integer NOT NULL CHECK (line_no > 0),
  account_id     uuid NOT NULL,
  debit          numeric(19,4) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit         numeric(19,4) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  branch_id      uuid,
  cost_centre_id uuid,
  narration      text CHECK (narration IS NULL OR length(narration) <= 300),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, voucher_id, line_no),
  CONSTRAINT voucher_line_one_side CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)),
  FOREIGN KEY (tenant_id, voucher_id) REFERENCES finance.voucher (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES finance.account (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_centre_id) REFERENCES finance.cost_centre (tenant_id, id)
);

-- A voucher is editable only as a DRAFT. After posting only the reversal columns move (POSTED -> REVERSED); everything else is fixed.
CREATE FUNCTION finance.voucher_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: only a draft voucher can be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('DRAFT','PENDING_APPROVAL') THEN RETURN NEW; END IF;
  IF OLD.status = 'POSTED' AND NEW.status = 'REVERSED'
     AND NEW.kind = OLD.kind AND NEW.voucher_no = OLD.voucher_no AND NEW.voucher_date = OLD.voucher_date AND NEW.total = OLD.total
     AND NEW.journal_id IS NOT DISTINCT FROM OLD.journal_id AND NEW.narration = OLD.narration THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_RECORD: a % voucher cannot change', OLD.status;
END $$;
CREATE TRIGGER voucher_guard BEFORE UPDATE OR DELETE ON finance.voucher FOR EACH ROW EXECUTE FUNCTION finance.voucher_guard();

CREATE FUNCTION finance.voucher_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; vid uuid; tid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN vid := OLD.voucher_id; tid := OLD.tenant_id; ELSE vid := NEW.voucher_id; tid := NEW.tenant_id; END IF;
  SELECT status INTO st FROM finance.voucher WHERE tenant_id = tid AND id = vid;
  IF st IS NOT NULL AND st NOT IN ('DRAFT') THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: the lines of a % voucher cannot change', st; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER voucher_line_guard BEFORE INSERT OR UPDATE OR DELETE ON finance.voucher_line FOR EACH ROW EXECUTE FUNCTION finance.voucher_line_guard();

-- ======================================================================= bank accounts (UC-186) ===================================================================
-- The account number is stored encrypted (AES-256-GCM, key outside the database); only the last four characters and a hash (to stop duplicates) are readable.
CREATE TABLE finance.bank_account (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL,
  account_id        uuid NOT NULL,                     -- the ledger (finance.account, type ASSET, cash_bank BANK) every posting to this bank uses
  bank_name         text NOT NULL CHECK (length(btrim(bank_name)) BETWEEN 2 AND 80),
  branch_name       text CHECK (branch_name IS NULL OR length(branch_name) <= 80),
  ifsc              text NOT NULL CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  holder_name       text NOT NULL CHECK (length(btrim(holder_name)) BETWEEN 2 AND 100),
  account_no_enc    bytea NOT NULL,
  account_no_last4  text NOT NULL CHECK (account_no_last4 ~ '^[0-9A-Z]{2,4}$'),
  account_no_hash   text NOT NULL,
  upi_vpa           text CHECK (upi_vpa IS NULL OR upi_vpa ~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9]{2,32}$'),
  branch_id         uuid,
  active            boolean NOT NULL DEFAULT true,
  version           integer NOT NULL DEFAULT 1,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, account_id),
  UNIQUE (tenant_id, account_no_hash),
  FOREIGN KEY (tenant_id, account_id) REFERENCES finance.account (tenant_id, id)
);

-- ======================================================================= UC-195 period unlock =====================================================================
-- M03 made a locked period immutable on purpose. The ONLY way back to OPEN is the controlled path of the M03 function unlockPeriod: it names the period in a transaction-local
-- setting (app.period_unlock) and the change must touch nothing but the lock columns. A direct UPDATE (as in the M03 test "no unlock path") is still refused.
CREATE OR REPLACE FUNCTION org.period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: accounting periods are never deleted'; END IF;
  IF OLD.status = 'LOCKED' THEN
    IF NEW.status = 'OPEN' AND current_setting('app.period_unlock', true) = OLD.id::text
       AND NEW.start_date = OLD.start_date AND NEW.end_date = OLD.end_date AND NEW.fy_id = OLD.fy_id AND NEW.label = OLD.label THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_RECORD: a locked period cannot change';
  END IF;
  IF NEW.start_date <> OLD.start_date OR NEW.end_date <> OLD.end_date OR NEW.fy_id <> OLD.fy_id THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: period dates are fixed'; END IF;
  RETURN NEW;
END $$;

-- ======================================================================= RLS and grants ===========================================================================
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['finance.account_group','finance.cost_centre','finance.setting','finance.counter','finance.voucher','finance.voucher_line','finance.bank_account']
  LOOP
    PERFORM shared.apply_tenant_rls(t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON finance.account_group, finance.cost_centre, finance.setting, finance.counter, finance.voucher, finance.bank_account TO agro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON finance.voucher_line TO agro_app;
GRANT DELETE ON finance.voucher TO agro_app;                -- a DRAFT only: the guard trigger refuses anything else

-- ======================================================================= permissions ===============================================================================
INSERT INTO identity.permission (code, module, description) VALUES
  ('finance.account.view',      'finance', 'See the chart of accounts, cost centres, bank accounts (masked), vouchers and periods (UC-176, 186, 194, 195)'),
  ('finance.account.manage',    'finance', 'Add and edit accounts, account groups and cost centres (UC-176, UC-194)'),
  ('finance.opening.manage',    'finance', 'Enter and reverse the opening balances at go-live (UC-177)'),
  ('finance.voucher.create',    'finance', 'Create, edit and post journal, payment, receipt and contra vouchers (UC-182, 183, 184)'),
  ('finance.voucher.approve',   'finance', 'Approve or reject a voucher above the franchise approval amount (UC-182)'),
  ('finance.voucher.restricted','finance', 'Post a voucher to a control account (receivables, payables, inventory) (UC-182)'),
  ('finance.voucher.reverse',   'finance', 'Reverse a posted voucher with a reason (UC-197)'),
  ('finance.bank.manage',       'finance', 'Add and edit the franchise bank accounts (UC-186)'),
  ('finance.period.lock',       'finance', 'Lock an accounting period (UC-195)'),
  ('finance.period.reopen',     'finance', 'Unlock the latest locked accounting period with a reason (UC-195)'),
  ('finance.settings.manage',   'finance', 'Set the voucher approval amount, cash payment limit and cost-centre rule (UC-182, 183, 194)'),
  ('reports.financial',         'finance', 'Cash book, bank book, day book, trial balance, profit and loss, balance sheet and general ledger (UC-188..193, 199)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','finance.account.view'),('franchise_admin','finance.account.manage'),('franchise_admin','finance.opening.manage'),('franchise_admin','finance.voucher.create'),
    ('franchise_admin','finance.voucher.approve'),('franchise_admin','finance.voucher.restricted'),('franchise_admin','finance.voucher.reverse'),('franchise_admin','finance.bank.manage'),
    ('franchise_admin','finance.period.lock'),('franchise_admin','finance.period.reopen'),('franchise_admin','finance.settings.manage'),('franchise_admin','reports.financial'),
    ('accountant','finance.account.view'),('accountant','finance.account.manage'),('accountant','finance.opening.manage'),('accountant','finance.voucher.create'),
    ('accountant','finance.voucher.reverse'),('accountant','finance.bank.manage'),('accountant','finance.period.lock'),('accountant','reports.financial'),
    ('branch_manager','finance.account.view'),('branch_manager','finance.voucher.create'),('branch_manager','reports.financial'),
    ('auditor','finance.account.view'),('auditor','reports.financial')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
