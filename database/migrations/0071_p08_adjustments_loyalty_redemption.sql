-- 0071 Prompt 08 (owner-approved C3): UC-356 customer credit / debit adjustments (M09) and UC-135 loyalty points redemption (M07 + M08).
-- Additive only: no column is dropped or retyped, nothing existing is rewritten. Rollback = drop the new table / columns (no data exists before first use).

-- ======================================================================= UC-356 adjustments =====================================================================
-- A CREDIT adjustment lowers what a customer owes (settles named open items with an ADJUSTMENT entry); a DEBIT adjustment raises it (a new CHARGE open item). Both post a balanced journal.
ALTER TABLE credit.receivable_entry DROP CONSTRAINT receivable_entry_kind_check;
ALTER TABLE credit.receivable_entry ADD CONSTRAINT receivable_entry_kind_check CHECK (kind IN ('RECEIPT','CREDIT_NOTE','CANCEL','UNALLOCATE','WRITE_OFF','SETTLEMENT','ADJUSTMENT'));
ALTER TABLE credit.counter DROP CONSTRAINT counter_kind_check;
ALTER TABLE credit.counter ADD CONSTRAINT counter_kind_check CHECK (kind IN ('INTEREST_RUN','WRITE_OFF','SETTLEMENT','ADJUSTMENT'));

CREATE TABLE credit.adjustment (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  number          text NOT NULL,
  customer_id     uuid NOT NULL,
  branch_id       uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('CREDIT','DEBIT')),
  amount          numeric(19,4) NOT NULL CHECK (amount > 0),
  account_code    text NOT NULL,                                   -- the income / expense account on the other side of the receivable
  reason          text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  adjustment_date date NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 100),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, idempotency_key),                              -- a retried request cannot post twice
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE INDEX adjustment_customer ON credit.adjustment (tenant_id, customer_id, adjustment_date);
CREATE TABLE credit.adjustment_item (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  adjustment_id uuid NOT NULL,
  receivable_id uuid NOT NULL,
  amount        numeric(19,4) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, adjustment_id) REFERENCES credit.adjustment (tenant_id, id),
  FOREIGN KEY (tenant_id, receivable_id) REFERENCES credit.receivable (tenant_id, id)
);
CREATE TRIGGER adjustment_immutable BEFORE UPDATE OR DELETE ON credit.adjustment FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER adjustment_item_immutable BEFORE UPDATE OR DELETE ON credit.adjustment_item FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('credit.adjustment');
SELECT shared.apply_tenant_rls('credit.adjustment_item');
GRANT SELECT, INSERT ON credit.adjustment, credit.adjustment_item TO agro_app;
GRANT SELECT, INSERT, UPDATE ON credit.counter TO agro_app;

-- ======================================================================= UC-135 redemption ======================================================================
-- The invoice remembers what was paid with points (a snapshot: later changes of the point value never touch it).
ALTER TABLE sales.invoice ADD COLUMN loyalty_points integer NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0);
ALTER TABLE sales.invoice ADD COLUMN loyalty_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (loyalty_amount >= 0);
ALTER TABLE sales.invoice ADD CONSTRAINT invoice_loyalty_pair CHECK ((loyalty_points = 0) = (loyalty_amount = 0));
-- A return of such an invoice gives back the points that paid for the returned share (never cash for them).
ALTER TABLE sales.sales_return ADD COLUMN loyalty_points integer NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0);
ALTER TABLE sales.sales_return ADD COLUMN loyalty_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (loyalty_amount >= 0);

-- ======================================================================= permission ===========================================================================
-- Making a customer credit / debit adjustment is a controlled act (reason mandatory, audited): only the franchise admin holds it by default; the accountant role is not given it (maker of journals, not of customer dues).
INSERT INTO identity.permission (code, module, description) VALUES
  ('credit.adjustment', 'credit', 'Make a credit or debit adjustment on a customer account (UC-356)')
ON CONFLICT (code) DO NOTHING;
INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, 'credit.adjustment' FROM identity.role r WHERE r.is_system AND r.system_key = 'franchise_admin'
ON CONFLICT DO NOTHING;
