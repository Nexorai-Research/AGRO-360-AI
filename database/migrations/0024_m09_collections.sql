-- 0024 M09 Credit & Collections, the rest of the module that was not blocked by another module or an owner decision:
--   UC-165 take back an allocation (unallocate / re-allocate), UC-163 overdue interest runs, UC-168 collection reminders, UC-169 follow-up tasks, UC-170 promise-to-pay,
--   UC-171 cheque register (PDC, deposit, clear, bounce), UC-172 automatic hold rules + hold history, UC-173 bad-debt write-off, UC-174 guarantors, UC-175 settlement discount,
--   UC-166 statement links, UC-161 role limit for credit limits (the M02 limit key).
-- Everything that moves money stays append-only: an allocation is taken back by a NEGATIVE entry, never by editing or deleting a row.

-- ======================================================================= open items and their entries ==========================================================
ALTER TABLE credit.receivable DROP CONSTRAINT receivable_doc_type_check;
-- INTEREST = a posted interest debit note (UC-163); CHARGE = a cheque bounce charge (UC-171). Both are open items like an invoice, settled by receipts.
ALTER TABLE credit.receivable ADD CONSTRAINT receivable_doc_type_check CHECK (doc_type IN ('INVOICE','OPENING','INTEREST','CHARGE'));

ALTER TABLE credit.receivable_entry DROP CONSTRAINT receivable_entry_kind_check;
ALTER TABLE credit.receivable_entry DROP CONSTRAINT receivable_entry_amount_check;
-- UNALLOCATE takes a receipt's allocation back (negative); WRITE_OFF (UC-173) and SETTLEMENT (UC-175) close what is still owed (positive).
ALTER TABLE credit.receivable_entry ADD CONSTRAINT receivable_entry_kind_check CHECK (kind IN ('RECEIPT','CREDIT_NOTE','CANCEL','UNALLOCATE','WRITE_OFF','SETTLEMENT'));
ALTER TABLE credit.receivable_entry ADD CONSTRAINT receivable_entry_amount_check CHECK ((kind = 'UNALLOCATE' AND amount < 0) OR (kind <> 'UNALLOCATE' AND amount > 0));

CREATE OR REPLACE FUNCTION credit.entry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE amt numeric; used numeric; given numeric;
BEGIN
  IF NEW.kind = 'UNALLOCATE' THEN
    -- a receipt can take back no more than it put on this item
    SELECT coalesce(sum(amount), 0) INTO given FROM credit.receivable_entry
     WHERE tenant_id = NEW.tenant_id AND receivable_id = NEW.receivable_id AND ref_id = NEW.ref_id AND kind IN ('RECEIPT','UNALLOCATE');
    IF given + NEW.amount < 0 THEN
      RAISE EXCEPTION 'UNALLOCATE_EXCEEDS_ALLOCATION: receipt % has % allocated to receivable % and cannot take back % ', NEW.ref_id, given, NEW.receivable_id, -NEW.amount;
    END IF;
    RETURN NEW;
  END IF;
  SELECT amount INTO amt FROM credit.receivable WHERE tenant_id = NEW.tenant_id AND id = NEW.receivable_id;
  SELECT coalesce(sum(amount), 0) INTO used FROM credit.receivable_entry WHERE tenant_id = NEW.tenant_id AND receivable_id = NEW.receivable_id;
  IF used + NEW.amount > amt THEN
    RAISE EXCEPTION 'ALLOCATION_EXCEEDS_BALANCE: receivable % is % and % is already settled; cannot settle % more', NEW.receivable_id, amt, used, NEW.amount;
  END IF;
  RETURN NEW;
END $$;

-- ======================================================================= settings (interest, automatic hold, settlement limit) =================================
-- One row per franchise; no row means every feature is OFF. The rates, thresholds and limits are the franchise's own decisions (D2803-OD-01, M07-OD-07), never hard-coded.
CREATE TABLE credit.setting (
  tenant_id            uuid PRIMARY KEY REFERENCES platform.tenant(id),
  interest_enabled     boolean NOT NULL DEFAULT false,
  interest_rate_pa     numeric(7,4) NOT NULL DEFAULT 0 CHECK (interest_rate_pa >= 0 AND interest_rate_pa <= 100),
  interest_grace_days  integer NOT NULL DEFAULT 0 CHECK (interest_grace_days BETWEEN 0 AND 365),
  interest_first       boolean NOT NULL DEFAULT false,           -- UC-165: interest and charge notes are paid before invoices
  auto_hold_enabled    boolean NOT NULL DEFAULT false,
  hold_overdue_days    integer CHECK (hold_overdue_days IS NULL OR hold_overdue_days BETWEEN 1 AND 3650),
  hold_overdue_amount  numeric(19,4) CHECK (hold_overdue_amount IS NULL OR hold_overdue_amount > 0),
  hold_on_bounce       boolean NOT NULL DEFAULT false,           -- UC-171: a bounced cheque puts the customer on credit hold
  bounce_charge        numeric(19,4) NOT NULL DEFAULT 0 CHECK (bounce_charge >= 0),
  settlement_limit     numeric(19,4) CHECK (settlement_limit IS NULL OR settlement_limit >= 0),   -- UC-175: a discount above this needs credit.settlement.unlimited
  version              integer NOT NULL DEFAULT 1,
  updated_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT interest_needs_rate CHECK (NOT interest_enabled OR interest_rate_pa > 0),
  CONSTRAINT auto_hold_needs_rule CHECK (NOT auto_hold_enabled OR hold_overdue_days IS NOT NULL OR hold_overdue_amount IS NOT NULL)
);

-- numbers of documents that have no M03 series (interest run, write-off, settlement): one counter row per kind, taken with a row lock
CREATE TABLE credit.counter (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  kind      text NOT NULL CHECK (kind IN ('INTEREST_RUN','WRITE_OFF','SETTLEMENT')),
  last_no   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, kind)
);

-- ======================================================================= UC-172 hold history ====================================================================
CREATE TABLE credit.hold_history (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  customer_id uuid NOT NULL,
  action      text NOT NULL CHECK (action IN ('HOLD','RELEASE')),
  source      text NOT NULL CHECK (source IN ('MANUAL','AUTO','CHEQUE_BOUNCE','WRITE_OFF','OVERRIDE')),   -- OVERRIDE = released by an approver while the automatic rule was still breached
  reason      text CHECK (reason IS NULL OR length(reason) <= 500),
  actor_id    uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX hold_history_customer ON credit.hold_history (tenant_id, customer_id, created_at);
CREATE TRIGGER hold_history_immutable BEFORE UPDATE OR DELETE ON credit.hold_history FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
INSERT INTO credit.hold_history (tenant_id, id, customer_id, action, source, reason, actor_id, created_at)
SELECT tenant_id, gen_random_uuid(), customer_id, 'HOLD', 'MANUAL', hold_reason, hold_by, coalesce(hold_at, updated_at) FROM credit.account WHERE hold;

-- ======================================================================= UC-171 cheques ========================================================================
-- A cheque receipt keeps the receipt (immutable) and gets a register row whose status moves RECEIVED -> DEPOSITED -> CLEARED | BOUNCED. A bounce voids the receipt.
CREATE TABLE credit.cheque (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  receipt_id    uuid NOT NULL,
  customer_id   uuid NOT NULL,
  branch_id     uuid NOT NULL,
  cheque_no     text NOT NULL,
  bank          text NOT NULL,
  cheque_date   date NOT NULL,                                  -- later than the receipt date = post-dated (PDC)
  amount        numeric(19,4) NOT NULL CHECK (amount > 0),
  status        text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED','DEPOSITED','CLEARED','BOUNCED')),
  deposited_on  date,
  cleared_on    date,
  bounced_on    date,
  bounce_reason text CHECK (bounce_reason IS NULL OR length(bounce_reason) <= 500),
  bounce_charge numeric(19,4) NOT NULL DEFAULT 0 CHECK (bounce_charge >= 0),
  version       integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, receipt_id),
  CONSTRAINT bounce_has_reason CHECK (status <> 'BOUNCED' OR (bounce_reason IS NOT NULL AND length(btrim(bounce_reason)) > 0)),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES credit.receipt (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE INDEX cheque_status ON credit.cheque (tenant_id, status, cheque_date);
CREATE TABLE credit.cheque_event (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  cheque_id  uuid NOT NULL,
  event      text NOT NULL CHECK (event IN ('RECEIVED','DEPOSITED','CLEARED','BOUNCED')),
  event_date date NOT NULL,
  reason     text,
  actor_id   uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, cheque_id) REFERENCES credit.cheque (tenant_id, id)
);
CREATE TRIGGER cheque_event_immutable BEFORE UPDATE OR DELETE ON credit.cheque_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
-- A bounced cheque cancels its receipt: it no longer counts as money received or as an advance on account. The receipt row itself is never edited.
CREATE TABLE credit.receipt_void (
  tenant_id  uuid NOT NULL,
  receipt_id uuid NOT NULL,
  reason     text NOT NULL CHECK (length(btrim(reason)) > 0),
  voided_by  uuid,
  voided_at  timestamptz NOT NULL DEFAULT now(),
  void_date  date NOT NULL,
  PRIMARY KEY (tenant_id, receipt_id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES credit.receipt (tenant_id, id)
);
CREATE TRIGGER receipt_void_immutable BEFORE UPDATE OR DELETE ON credit.receipt_void FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
-- cheque receipts that exist already enter the register as received
INSERT INTO credit.cheque (tenant_id, id, receipt_id, customer_id, branch_id, cheque_no, bank, cheque_date, amount)
SELECT tenant_id, gen_random_uuid(), id, customer_id, branch_id, cheque_no, cheque_bank, cheque_date, amount FROM credit.receipt WHERE mode_code = 'CHEQUE';
INSERT INTO credit.cheque_event (tenant_id, id, cheque_id, event, event_date, actor_id)
SELECT c.tenant_id, gen_random_uuid(), c.id, 'RECEIVED', r.receipt_date, r.created_by FROM credit.cheque c JOIN credit.receipt r ON r.tenant_id = c.tenant_id AND r.id = c.receipt_id;

-- ======================================================================= UC-170 promise to pay / UC-169 follow-up tasks =========================================
CREATE TABLE credit.payment_promise (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  customer_id     uuid NOT NULL,
  promised_amount numeric(19,4) NOT NULL CHECK (promised_amount > 0),
  promise_date    date NOT NULL,
  made_on         date NOT NULL,                                -- the day it was recorded: receipts from this day count towards it
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','KEPT','PARTIAL','BROKEN','CANCELLED')),
  received_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (received_amount >= 0),
  note            text CHECK (note IS NULL OR length(note) <= 500),
  task_id         uuid,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  evaluated_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT promise_after_made CHECK (promise_date > made_on),                       -- UC-170 validation: the date is in the future
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX promise_customer ON credit.payment_promise (tenant_id, customer_id, promise_date);
CREATE INDEX promise_open ON credit.payment_promise (tenant_id, status, promise_date);

CREATE TABLE credit.collection_task (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  customer_id      uuid NOT NULL,
  branch_id        uuid NOT NULL,
  assigned_to      uuid,                                        -- the field officer of the customer's village; NULL = the branch manager's list
  task_date        date NOT NULL,
  overdue_amount   numeric(19,4) NOT NULL CHECK (overdue_amount >= 0),
  oldest_days      integer NOT NULL DEFAULT 0 CHECK (oldest_days >= 0),
  status           text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','DONE')),
  outcome          text CHECK (outcome IS NULL OR outcome IN ('PAID','PROMISE','NOT_REACHABLE','DISPUTE')),
  note             text CHECK (note IS NULL OR length(note) <= 500),
  promise_id       uuid,
  closed_by        uuid,                                        -- NULL with outcome PAID = closed by the system because nothing is overdue any more
  closed_at        timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT outcome_to_close CHECK (status = 'OPEN' OR outcome IS NOT NULL),       -- UC-169 validation: an outcome is required to close a task
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, promise_id) REFERENCES credit.payment_promise (tenant_id, id)
);
CREATE UNIQUE INDEX collection_task_one_open ON credit.collection_task (tenant_id, customer_id) WHERE status = 'OPEN';
CREATE INDEX collection_task_list ON credit.collection_task (tenant_id, status, assigned_to, task_date);

-- ======================================================================= UC-168 reminders ======================================================================
CREATE TABLE credit.reminder_rule (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 60),
  offset_days integer NOT NULL CHECK (offset_days BETWEEN -30 AND 365),   -- negative = before the due date, 0 = on it, positive = after it
  channel     text NOT NULL CHECK (channel IN ('SMS','WHATSAPP')),
  body_en     text NOT NULL CHECK (length(btrim(body_en)) BETWEEN 5 AND 500),
  body_hi     text CHECK (body_hi IS NULL OR length(body_hi) <= 500),
  body_mr     text CHECK (body_mr IS NULL OR length(body_mr) <= 500),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
-- one row per (rule, open item): a reminder is made once even if the job runs twice; the delivery itself is the M14 message
CREATE TABLE credit.reminder_log (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  rule_id       uuid NOT NULL,
  receivable_id uuid NOT NULL,
  customer_id   uuid NOT NULL,
  run_date      date NOT NULL,
  status        text NOT NULL CHECK (status IN ('QUEUED','SUPPRESSED')),
  reason        text,
  message_id    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, rule_id, receivable_id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES credit.reminder_rule (tenant_id, id),
  FOREIGN KEY (tenant_id, receivable_id) REFERENCES credit.receivable (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE TRIGGER reminder_log_immutable BEFORE UPDATE OR DELETE ON credit.reminder_log FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ======================================================================= UC-163 interest runs ===================================================================
CREATE TABLE credit.interest_run (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  number        text NOT NULL,
  period_from   date NOT NULL,
  period_to     date NOT NULL,
  rate_pa       numeric(7,4) NOT NULL CHECK (rate_pa > 0 AND rate_pa <= 100),
  grace_days    integer NOT NULL CHECK (grace_days >= 0),
  status        text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','POSTED','CANCELLED')),
  total         numeric(19,4) NOT NULL DEFAULT 0 CHECK (total >= 0),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  posted_by     uuid,
  posted_at     timestamptz,
  cancel_reason text,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  CONSTRAINT interest_period CHECK (period_to >= period_from),
  CONSTRAINT interest_posted_by CHECK (status <> 'POSTED' OR (posted_by IS NOT NULL AND posted_at IS NOT NULL))     -- UC-163: never posted without a person approving it
);
-- a period is charged once: a second live run for the same period end is refused (cancel the draft first)
CREATE UNIQUE INDEX interest_run_period ON credit.interest_run (tenant_id, period_to) WHERE status <> 'CANCELLED';
CREATE TABLE credit.interest_line (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  run_id        uuid NOT NULL,
  customer_id   uuid NOT NULL,
  branch_id     uuid NOT NULL,
  amount        numeric(19,4) NOT NULL CHECK (amount > 0),
  detail        jsonb NOT NULL,                                 -- per open item: document, due date, days charged, amount: every figure traces to a document
  status        text NOT NULL DEFAULT 'INCLUDED' CHECK (status IN ('INCLUDED','WAIVED')),
  waive_reason  text,
  waived_by     uuid,
  receivable_id uuid,
  debit_note_no text,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, run_id, customer_id, branch_id),
  CONSTRAINT waive_has_reason CHECK (status <> 'WAIVED' OR (waive_reason IS NOT NULL AND length(btrim(waive_reason)) > 0)),
  FOREIGN KEY (tenant_id, run_id) REFERENCES credit.interest_run (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);

-- ======================================================================= UC-173 write-off ======================================================================
CREATE TABLE credit.write_off (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  number        text NOT NULL,
  customer_id   uuid NOT NULL,
  branch_id     uuid NOT NULL,
  amount        numeric(19,4) NOT NULL CHECK (amount > 0),
  reason        text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  evidence      text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 10 AND 2000),   -- what was tried to collect it, and the documents
  status        text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  proposed_by   uuid NOT NULL,
  proposed_at   timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  recovered     numeric(19,4) NOT NULL DEFAULT 0 CHECK (recovered >= 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  CONSTRAINT writeoff_two_person CHECK (decided_by IS NULL OR decided_by <> proposed_by),      -- UC-173: the two-person rule, in the database too
  CONSTRAINT writeoff_decided CHECK (status = 'PROPOSED' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CONSTRAINT writeoff_recovery_cap CHECK (recovered <= amount),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE INDEX write_off_customer ON credit.write_off (tenant_id, customer_id, status);
CREATE TABLE credit.write_off_item (
  tenant_id     uuid NOT NULL,
  write_off_id  uuid NOT NULL,
  receivable_id uuid NOT NULL,
  amount        numeric(19,4) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (tenant_id, write_off_id, receivable_id),
  FOREIGN KEY (tenant_id, write_off_id) REFERENCES credit.write_off (tenant_id, id),
  FOREIGN KEY (tenant_id, receivable_id) REFERENCES credit.receivable (tenant_id, id)
);
CREATE TRIGGER write_off_item_immutable BEFORE UPDATE OR DELETE ON credit.write_off_item FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TABLE credit.write_off_recovery (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  write_off_id  uuid NOT NULL,
  amount        numeric(19,4) NOT NULL CHECK (amount > 0),
  recovery_date date NOT NULL,
  mode_code     text NOT NULL,
  reference     text CHECK (reference IS NULL OR length(reference) <= 100),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, write_off_id) REFERENCES credit.write_off (tenant_id, id)
);
CREATE TRIGGER write_off_recovery_immutable BEFORE UPDATE OR DELETE ON credit.write_off_recovery FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ======================================================================= UC-175 settlement discount =============================================================
CREATE TABLE credit.settlement (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  number        text NOT NULL,
  customer_id   uuid NOT NULL,
  branch_id     uuid NOT NULL,
  discount      numeric(19,4) NOT NULL CHECK (discount > 0),
  reason        text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  status        text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  proposed_by   uuid NOT NULL,
  proposed_at   timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  CONSTRAINT settlement_two_person CHECK (decided_by IS NULL OR decided_by <> proposed_by),   -- UC-175: approval is mandatory and by someone else
  CONSTRAINT settlement_decided CHECK (status = 'PENDING' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE TABLE credit.settlement_item (
  tenant_id     uuid NOT NULL,
  settlement_id uuid NOT NULL,
  receivable_id uuid NOT NULL,
  amount        numeric(19,4) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (tenant_id, settlement_id, receivable_id),
  FOREIGN KEY (tenant_id, settlement_id) REFERENCES credit.settlement (tenant_id, id),
  FOREIGN KEY (tenant_id, receivable_id) REFERENCES credit.receivable (tenant_id, id)
);
CREATE TRIGGER settlement_item_immutable BEFORE UPDATE OR DELETE ON credit.settlement_item FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ======================================================================= UC-174 guarantors ======================================================================
CREATE TABLE credit.guarantor (
  tenant_id             uuid NOT NULL,
  id                    uuid NOT NULL,
  customer_id           uuid NOT NULL,
  guarantor_customer_id uuid,                                   -- an existing customer, or NULL for a person who is not one
  name                  text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  mobile                text NOT NULL CHECK (mobile ~ '^[0-9]{10}$'),            -- UC-174 validation: mobile required
  relationship          text NOT NULL CHECK (length(btrim(relationship)) BETWEEN 2 AND 60),
  document_ref          text CHECK (document_ref IS NULL OR length(document_ref) <= 200),
  limit_covered         numeric(19,4) CHECK (limit_covered IS NULL OR limit_covered >= 0),
  status                text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REMOVED')),
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  removed_at            timestamptz,
  removed_by            uuid,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT guarantor_not_self CHECK (guarantor_customer_id IS NULL OR guarantor_customer_id <> customer_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, guarantor_customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX guarantor_customer ON credit.guarantor (tenant_id, customer_id, status);

-- ======================================================================= UC-166 statement links =================================================================
-- like the invoice share link: only a hash is stored, the link opens one customer statement for a period and expires
CREATE TABLE credit.statement_link (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  token_hash  text NOT NULL,
  customer_id uuid NOT NULL,
  date_from   date,
  date_to     date,
  language    text NOT NULL CHECK (language IN ('en','hi','mr')),
  expires_at  timestamptz NOT NULL,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (token_hash),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);

-- ======================================================================= UC-161 role limit for credit limits (M02) =============================================
ALTER TABLE identity.role_limit DROP CONSTRAINT role_limit_limit_key_check;
ALTER TABLE identity.role_limit ADD CONSTRAINT role_limit_limit_key_check
  CHECK (limit_key IN ('line_discount_pct','bill_discount_pct','price_override_pct','credit_override_amount','po_value_without_approval','stock_adjustment_value','cash_refund_amount','credit_limit_amount'));

-- ======================================================================= RLS and grants ========================================================================
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['credit.setting','credit.counter','credit.hold_history','credit.cheque','credit.cheque_event','credit.receipt_void','credit.payment_promise','credit.collection_task',
                           'credit.reminder_rule','credit.reminder_log','credit.interest_run','credit.interest_line','credit.write_off','credit.write_off_item','credit.write_off_recovery',
                           'credit.settlement','credit.settlement_item','credit.guarantor','credit.statement_link']
  LOOP
    PERFORM shared.apply_tenant_rls(t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON credit.setting, credit.counter, credit.cheque, credit.payment_promise, credit.collection_task, credit.reminder_rule, credit.interest_run,
  credit.interest_line, credit.write_off, credit.settlement, credit.guarantor TO agro_app;
GRANT SELECT, INSERT ON credit.hold_history, credit.cheque_event, credit.receipt_void, credit.reminder_log, credit.write_off_item, credit.write_off_recovery, credit.settlement_item,
  credit.statement_link TO agro_app;

-- ======================================================================= chart-of-accounts codes (D2708) for franchises that exist already =====================
INSERT INTO finance.account (tenant_id, id, code, name, type, is_control)
SELECT t.tenant_id, gen_random_uuid(), v.code, v.name, v.type, false
  FROM (SELECT DISTINCT tenant_id FROM finance.account WHERE code = '1100') t
 CROSS JOIN (VALUES
    ('4040', 'Settlement discount allowed (contra)', 'INCOME'),
    ('4900', 'Other income',                      'INCOME'),
    ('4910', 'Interest on overdue dues',              'INCOME'),
    ('4920', 'Bad debts recovered',                   'INCOME'),
    ('5050', 'Bad debts written off',                 'EXPENSE')
 ) AS v(code, name, type)
ON CONFLICT (tenant_id, code) DO NOTHING;

-- ======================================================================= permissions ===========================================================================
INSERT INTO identity.permission (code, module, description) VALUES
  ('credit.settings.manage',      'credit', 'Configure overdue interest, automatic credit hold rules, bounce charge and the settlement limit (UC-163, UC-171, UC-172, UC-175)'),
  ('credit.reminders',            'credit', 'Configure collection reminder rules and see their delivery log (UC-168)'),
  ('credit.interest',             'credit', 'Run overdue interest, review the lines, waive and post them (UC-163)'),
  ('credit.followup',             'credit', 'Work the collection follow-up task list and record outcomes (UC-169)'),
  ('credit.followup.assign',      'credit', 'See every collection task, generate the list and reassign tasks (UC-169)'),
  ('credit.promise',              'credit', 'Record and cancel promises to pay (UC-170)'),
  ('receipt.cheque',              'credit', 'Deposit, clear and bounce customer cheques (UC-171)'),
  ('credit.hold.override',        'credit', 'Release a credit hold while the automatic hold rule is still breached (UC-172)'),
  ('credit.writeoff',             'credit', 'Propose a bad-debt write-off and record a recovery (UC-173)'),
  ('credit.writeoff.approve',     'credit', 'Approve or reject a bad-debt write-off proposed by someone else (UC-173)'),
  ('credit.guarantor',            'credit', 'Record guarantors of a customer (UC-174)'),
  ('credit.settlement',           'credit', 'Propose and approve settlement discounts within the franchise limit (UC-175)'),
  ('credit.settlement.unlimited', 'credit', 'Approve a settlement discount above the franchise limit (UC-175)'),
  ('credit.limit.unlimited',      'credit', 'Set a customer credit limit above your own role limit (UC-161)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','credit.settings.manage'),('franchise_admin','credit.reminders'),('franchise_admin','credit.interest'),('franchise_admin','credit.followup'),
    ('franchise_admin','credit.followup.assign'),('franchise_admin','credit.promise'),('franchise_admin','receipt.cheque'),('franchise_admin','credit.hold.override'),
    ('franchise_admin','credit.writeoff'),('franchise_admin','credit.writeoff.approve'),('franchise_admin','credit.guarantor'),('franchise_admin','credit.settlement'),
    ('franchise_admin','credit.settlement.unlimited'),('franchise_admin','credit.limit.unlimited'),
    ('branch_manager','credit.followup'),('branch_manager','credit.followup.assign'),('branch_manager','credit.promise'),('branch_manager','receipt.cheque'),
    ('branch_manager','credit.guarantor'),('branch_manager','credit.settlement'),
    ('accountant','credit.interest'),('accountant','credit.followup'),('accountant','credit.promise'),('accountant','receipt.cheque'),('accountant','credit.writeoff'),
    ('cashier','credit.promise'),
    ('field_officer','credit.followup'),('field_officer','credit.promise')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
