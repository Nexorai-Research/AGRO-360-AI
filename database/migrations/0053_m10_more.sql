-- 0053 M10 posting rules (UC-178): which account an automatic posting uses, effective-dated and append-only (a change is a new row, history is never edited).
CREATE TABLE finance.posting_rule (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  rule_key        text NOT NULL CHECK (rule_key ~ '^[A-Z][A-Z0-9_]{2,59}$'),
  account_code    text NOT NULL CHECK (account_code ~ '^[0-9]{3,10}$'),
  effective_from  date NOT NULL,
  note            text CHECK (note IS NULL OR length(note) <= 300),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, rule_key, effective_from)
);
CREATE TRIGGER posting_rule_immutable BEFORE UPDATE OR DELETE ON finance.posting_rule FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
GRANT SELECT, INSERT ON finance.posting_rule TO agro_app;
SELECT shared.apply_tenant_rls('finance.posting_rule');
