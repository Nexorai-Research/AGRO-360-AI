-- 0060 M15 remaining partial use cases (UC-263, UC-269): the three drafts the AI may still not make, each in the module that owns it. Additive.
--   1. M06 purchase-return DRAFT: a purchase return posts stock and books in one step (0016), so the draft is a separate, editable-until-decided document. Nothing moves until a person POSTS it;
--      posting runs the normal createReturn (stock, debit note, journal), so every rule of a real return still applies at that moment.
--   2. M14 message DRAFT: a message text with the audience (customer ids only) for a person to review. QUEUEING it goes through enqueueMessage, which checks consent, quiet hours and the weekly cap.
--   3. The AI recommendation kinds and approval-policy actions are widened for the three new actions (procurement.return.draft, finance.voucher.draft, comms.message.draft).
-- M10 vouchers already have a DRAFT state, so the accounting draft needs no table.

-- ---- 1. purchase-return draft (M06) ------------------------------------------------------------------------------------------------------------------------
CREATE TABLE procurement.purchase_return_draft (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  supplier_id    uuid NOT NULL,
  bill_id        uuid NOT NULL,
  branch_id      uuid NOT NULL,
  return_date    date NOT NULL,
  reason         text NOT NULL CHECK (reason IN ('DEFECTIVE','EXPIRED','NEAR_EXPIRY_AGREEMENT','WRONG_ITEM','EXCESS','RECALL','PRICE_DISPUTE')),
  note           text CHECK (note IS NULL OR length(note) <= 1000),
  source         text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL','AI')),
  source_ref     text CHECK (source_ref IS NULL OR length(source_ref) <= 80),   -- the AI recommendation the draft came from
  status         text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','POSTED','DISCARDED')),
  return_id      uuid,                                                           -- the posted return, once POSTED
  decision_note  text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid,
  decided_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES procurement.purchase_bill (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, return_id) REFERENCES procurement.purchase_return (tenant_id, id),
  CONSTRAINT return_draft_decided CHECK ((status = 'DRAFT') = (decided_by IS NULL)),
  CONSTRAINT return_draft_posted CHECK ((status = 'POSTED') = (return_id IS NOT NULL)),
  CONSTRAINT return_draft_discard_reason CHECK (status <> 'DISCARDED' OR decision_note IS NOT NULL)
);
CREATE TABLE procurement.purchase_return_draft_line (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  draft_id      uuid NOT NULL,
  bill_line_id  uuid NOT NULL,
  qty           numeric(18,6) NOT NULL CHECK (qty > 0),
  warehouse_id  uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, draft_id, bill_line_id),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES procurement.purchase_return_draft (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_line_id) REFERENCES procurement.purchase_bill_line (tenant_id, id)
);
CREATE INDEX return_draft_bill ON procurement.purchase_return_draft (tenant_id, bill_id, status);
-- A draft is decided once. After that nothing on it changes, and only the decision columns may change while it is a draft (what is to be returned is fixed when the draft is made).
CREATE FUNCTION procurement.return_draft_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE: a purchase return draft is never deleted; discard it'; END IF;
  IF OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'IMMUTABLE: a % purchase return draft cannot change', lower(OLD.status); END IF;
  IF (NEW.id, NEW.supplier_id, NEW.bill_id, NEW.branch_id, NEW.return_date, NEW.reason, NEW.note, NEW.source, NEW.source_ref, NEW.created_by)
     IS DISTINCT FROM (OLD.id, OLD.supplier_id, OLD.bill_id, OLD.branch_id, OLD.return_date, OLD.reason, OLD.note, OLD.source, OLD.source_ref, OLD.created_by) THEN
    RAISE EXCEPTION 'IMMUTABLE: only the decision of a purchase return draft can change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_return_draft_guard BEFORE UPDATE OR DELETE ON procurement.purchase_return_draft FOR EACH ROW EXECUTE FUNCTION procurement.return_draft_guard();
CREATE TRIGGER purchase_return_draft_line_immutable BEFORE UPDATE OR DELETE ON procurement.purchase_return_draft_line FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('procurement.purchase_return_draft');
SELECT shared.apply_tenant_rls('procurement.purchase_return_draft_line');
GRANT SELECT, INSERT, UPDATE ON procurement.purchase_return_draft TO agro_app;
GRANT SELECT, INSERT ON procurement.purchase_return_draft_line TO agro_app;

-- ---- 2. message draft (M14) --------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE comms.message_draft (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 3 AND 80),
  channel        text NOT NULL CHECK (channel IN ('SMS','WHATSAPP','EMAIL','CALL')),
  purpose        text NOT NULL CHECK (length(purpose) BETWEEN 2 AND 40),         -- the consent purpose the message is sent under
  body           text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 600),
  audience       jsonb NOT NULL,                                                  -- [customerId] ids only; names are read through the customer permission
  audience_size  integer NOT NULL CHECK (audience_size BETWEEN 1 AND 500),
  source         text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL','AI')),
  source_ref     text CHECK (source_ref IS NULL OR length(source_ref) <= 80),
  status         text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','QUEUED','DISCARDED')),
  result         jsonb,                                                           -- on QUEUED: how many were queued and how many suppressed (counts only)
  decision_note  text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid,
  decided_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT message_draft_decided CHECK ((status = 'DRAFT') = (decided_by IS NULL)),
  CONSTRAINT message_draft_discard_reason CHECK (status <> 'DISCARDED' OR decision_note IS NOT NULL),
  CONSTRAINT message_draft_two_people CHECK (status <> 'QUEUED' OR decided_by <> created_by)   -- a different person releases a message to the outbox
);
CREATE FUNCTION comms.message_draft_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE: a message draft is never deleted; discard it'; END IF;
  IF OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'IMMUTABLE: a % message draft cannot change', lower(OLD.status); END IF;
  IF (NEW.id, NEW.name, NEW.channel, NEW.purpose, NEW.body, NEW.audience, NEW.source, NEW.source_ref, NEW.created_by)
     IS DISTINCT FROM (OLD.id, OLD.name, OLD.channel, OLD.purpose, OLD.body, OLD.audience, OLD.source, OLD.source_ref, OLD.created_by) THEN
    RAISE EXCEPTION 'IMMUTABLE: only the decision of a message draft can change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER message_draft_guard BEFORE UPDATE OR DELETE ON comms.message_draft FOR EACH ROW EXECUTE FUNCTION comms.message_draft_guard();
SELECT shared.apply_tenant_rls('comms.message_draft');
GRANT SELECT, INSERT, UPDATE ON comms.message_draft TO agro_app;

-- ---- 3. the AI registry is widened (looked up by what the checks say, as 0056 did) ---------------------------------------------------------------------------
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'ai.recommendation'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%inventory.transfer%' LOOP
    EXECUTE format('ALTER TABLE ai.recommendation DROP CONSTRAINT %I', c);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'ai.approval_policy'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%inventory.transfer.draft%' LOOP
    EXECUTE format('ALTER TABLE ai.approval_policy DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE ai.recommendation ADD CONSTRAINT recommendation_kind_check
  CHECK (kind IN ('inventory.reorder','pricing.revision','expiry.discount','inventory.transfer','procurement.return','finance.voucher','comms.message'));
ALTER TABLE ai.approval_policy ADD CONSTRAINT approval_policy_action_check
  CHECK (action IN ('procurement.requisition.draft','catalogue.price_revision.draft','catalogue.discount.draft','inventory.transfer.draft',
                    'procurement.return.draft','finance.voucher.draft','comms.message.draft'));
