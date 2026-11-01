-- 0004 Finance (M10). D2708, ADR-A4 (synchronous posting). INV-03: journals balance and are immutable; INV-09: locked periods reject postings.
CREATE TABLE finance.account (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  code        text NOT NULL,
  name        text NOT NULL,
  type        text NOT NULL CHECK (type IN ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
  is_control  boolean NOT NULL DEFAULT false,
  active      boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
CREATE TABLE finance.fiscal_period (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  start_date  date NOT NULL,
  end_date    date NOT NULL,
  status      text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','LOCKED')),
  PRIMARY KEY (tenant_id, id),
  CHECK (end_date >= start_date)
);
CREATE TABLE finance.journal (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL,
  journal_date         date NOT NULL,
  period_id            uuid NOT NULL,
  status               text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','REVERSED')),
  source_type          text NOT NULL,
  source_id            uuid NOT NULL,
  purpose              text NOT NULL,
  reverses_id          uuid,
  posting_rule_version int NOT NULL DEFAULT 1,
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, source_type, source_id, purpose),     -- one journal per source+purpose: no double posting
  FOREIGN KEY (tenant_id, period_id) REFERENCES finance.fiscal_period (tenant_id, id)
);
CREATE TABLE finance.journal_line (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  journal_id  uuid NOT NULL,
  account_id  uuid NOT NULL,
  debit       numeric(19,4) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit      numeric(19,4) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  branch_id   uuid,
  party_type  text,
  party_id    uuid,
  PRIMARY KEY (tenant_id, id),
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)),
  FOREIGN KEY (tenant_id, journal_id) REFERENCES finance.journal (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES finance.account (tenant_id, id)
);
CREATE INDEX journal_line_account ON finance.journal_line (tenant_id, account_id);
CREATE INDEX journal_line_journal ON finance.journal_line (tenant_id, journal_id);

-- INV-09: period must exist, be OPEN, and contain the journal date.
CREATE FUNCTION finance.assert_period_open() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p finance.fiscal_period%ROWTYPE;
BEGIN
  SELECT * INTO p FROM finance.fiscal_period WHERE tenant_id = NEW.tenant_id AND id = NEW.period_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_PERIOD: period % not found', NEW.period_id; END IF;
  IF p.status <> 'OPEN' THEN RAISE EXCEPTION 'PERIOD_LOCKED: period % is locked', NEW.period_id; END IF;
  IF NEW.journal_date < p.start_date OR NEW.journal_date > p.end_date THEN
    RAISE EXCEPTION 'PERIOD_MISMATCH: date % outside period %..%', NEW.journal_date, p.start_date, p.end_date;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_period_open BEFORE INSERT ON finance.journal FOR EACH ROW EXECUTE FUNCTION finance.assert_period_open();

-- INV-03: Σ debit = Σ credit and at least two lines, checked at COMMIT (deferred) for the journal and each line.
CREATE FUNCTION finance.assert_journal_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE jid uuid; d numeric; c numeric; n int;
BEGIN
  IF TG_TABLE_NAME = 'journal' THEN jid := NEW.id; ELSE jid := NEW.journal_id; END IF;
  SELECT coalesce(sum(debit),0), coalesce(sum(credit),0), count(*) INTO d, c, n
    FROM finance.journal_line WHERE tenant_id = NEW.tenant_id AND journal_id = jid;
  IF n < 2 THEN RAISE EXCEPTION 'JOURNAL_TOO_FEW_LINES: journal % has % line(s)', jid, n; END IF;
  IF d <> c THEN RAISE EXCEPTION 'JOURNAL_UNBALANCED: journal % debit % credit %', jid, d, c; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_balanced AFTER INSERT ON finance.journal
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance.assert_journal_balanced();
CREATE CONSTRAINT TRIGGER journal_line_balanced AFTER INSERT ON finance.journal_line
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance.assert_journal_balanced();

CREATE TRIGGER journal_immutable BEFORE UPDATE OR DELETE ON finance.journal FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER journal_line_immutable BEFORE UPDATE OR DELETE ON finance.journal_line FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

SELECT shared.apply_tenant_rls('finance.account');
SELECT shared.apply_tenant_rls('finance.fiscal_period');
SELECT shared.apply_tenant_rls('finance.journal');
SELECT shared.apply_tenant_rls('finance.journal_line');
GRANT SELECT, INSERT, UPDATE ON finance.account, finance.fiscal_period TO agro_app;
GRANT SELECT, INSERT ON finance.journal, finance.journal_line TO agro_app;
