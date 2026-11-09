-- 0029 M11 Compliance & Tax, slice B: agri-input compliance (UC-207..212 and the V2 use cases UC-316, 317, 323..333, 335).
-- Design record: docs/adr/0014-m11-compliance-tax.md. The rules (which products need which registration, which ingredients are restricted, what the thresholds are) are DATA entered and approved by
-- qualified people (D3103); nothing here states a law. Decisions are stored with the rule id and version so every one can be reproduced.

-- ---- UC-211 restricted ingredients --------------------------------------------------------------------------------------------------------------
-- GLOBAL entries are the regulator's list as entered by someone holding compliance.restricted.global; LOCAL ones are the franchise's own additions. A withdrawn entry stays for the history.
CREATE TABLE compliance.restricted_ingredient (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  name_norm       text NOT NULL,
  scope           text NOT NULL CHECK (scope IN ('GLOBAL','LOCAL')),
  restriction     text NOT NULL DEFAULT 'BANNED' CHECK (restriction IN ('BANNED','RESTRICTED')),
  reference       text NOT NULL CHECK (length(btrim(reference)) BETWEEN 2 AND 300),
  reason          text CHECK (reason IS NULL OR length(reason) <= 500),
  effective_from  date NOT NULL,
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','WITHDRAWN')),
  withdrawn_at    timestamptz,
  withdrawn_by    uuid,
  withdraw_reason text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name_norm, scope, effective_from)
);
CREATE FUNCTION compliance.restricted_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: DELETE on compliance.restricted_ingredient is not allowed'; END IF;
  IF (to_jsonb(NEW) - 'status' - 'withdrawn_at' - 'withdrawn_by' - 'withdraw_reason') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'withdrawn_at' - 'withdrawn_by' - 'withdraw_reason') THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: a restriction is withdrawn, never edited (add a new entry from a new date)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER restricted_guard BEFORE UPDATE OR DELETE ON compliance.restricted_ingredient FOR EACH ROW EXECUTE FUNCTION compliance.restricted_guard();
SELECT shared.apply_tenant_rls('compliance.restricted_ingredient');
GRANT SELECT, INSERT, UPDATE ON compliance.restricted_ingredient TO agro_app;

-- ---- UC-316 product registration, UC-317 dealer authorisation -------------------------------------------------------------------------------------------
CREATE TABLE compliance.product_registration (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  sku_id           uuid NOT NULL,
  reg_number       text NOT NULL CHECK (length(btrim(reg_number)) BETWEEN 3 AND 60 AND reg_number ~ '^[A-Za-z0-9 ./()_-]+$'),
  issuing_authority text CHECK (issuing_authority IS NULL OR length(issuing_authority) <= 200),
  valid_from       date NOT NULL,
  valid_to         date NOT NULL,
  document_ref     text CHECK (document_ref IS NULL OR length(document_ref) <= 200),
  suspended        boolean NOT NULL DEFAULT false,
  suspended_reason text CHECK (suspended_reason IS NULL OR length(suspended_reason) <= 300),
  version          integer NOT NULL DEFAULT 1,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT reg_dates CHECK (valid_to >= valid_from),
  CONSTRAINT reg_suspend_reason CHECK (NOT suspended OR suspended_reason IS NOT NULL),
  UNIQUE (tenant_id, sku_id, reg_number)
);
SELECT shared.apply_tenant_rls('compliance.product_registration');
GRANT SELECT, INSERT, UPDATE ON compliance.product_registration TO agro_app;

CREATE TABLE compliance.dealer_authorisation (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  manufacturer_id uuid,
  brand_id        uuid,
  scope_note      text CHECK (scope_note IS NULL OR length(scope_note) <= 300),   -- product class / territory the letter covers
  territory       text CHECK (territory IS NULL OR length(territory) <= 120),
  valid_from      date NOT NULL,
  valid_to        date NOT NULL,
  document_ref    text NOT NULL CHECK (length(btrim(document_ref)) BETWEEN 1 AND 200),
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
  version         integer NOT NULL DEFAULT 1,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT auth_dates CHECK (valid_to >= valid_from),
  CONSTRAINT auth_target CHECK (manufacturer_id IS NOT NULL OR brand_id IS NOT NULL)
);
SELECT shared.apply_tenant_rls('compliance.dealer_authorisation');
GRANT SELECT, INSERT, UPDATE ON compliance.dealer_authorisation TO agro_app;

-- ---- UC-212 / 328 document vault, alerts and renewal tasks ---------------------------------------------------------------------------------------------
-- File storage is an open decision (M03-OD-03), so a document holds a REFERENCE (scan id, shelf, URL), not the file.
CREATE TABLE compliance.document (
  tenant_id         uuid NOT NULL,
  id                uuid NOT NULL,
  doc_type          text NOT NULL CHECK (doc_type IN ('LICENCE','REGISTRATION','AUTHORISATION','SDS','CERTIFICATE','REGISTER','RETURN','INSPECTION','OTHER')),
  title             text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 200),
  doc_number        text CHECK (doc_number IS NULL OR length(doc_number) <= 80),
  branch_id         uuid,
  issuing_authority text CHECK (issuing_authority IS NULL OR length(issuing_authority) <= 200),
  valid_from        date,
  valid_to          date,
  file_ref          text CHECK (file_ref IS NULL OR length(file_ref) <= 300),
  notes             text CHECK (notes IS NULL OR length(notes) <= 1000),
  legal_hold        boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  version           integer NOT NULL DEFAULT 1,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT doc_dates CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from)
);
CREATE INDEX document_expiry ON compliance.document (tenant_id, valid_to) WHERE status = 'ACTIVE' AND valid_to IS NOT NULL;
SELECT shared.apply_tenant_rls('compliance.document');
GRANT SELECT, INSERT, UPDATE ON compliance.document TO agro_app;
CREATE TABLE compliance.document_access (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  document_id uuid NOT NULL,
  user_id     uuid,
  action      text NOT NULL CHECK (action IN ('VIEW','DOWNLOAD','EXPORT')),
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES compliance.document (tenant_id, id)
);
CREATE TRIGGER document_access_immutable BEFORE UPDATE OR DELETE ON compliance.document_access FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.document_access');
GRANT SELECT, INSERT ON compliance.document_access TO agro_app;
-- One alert per document and lead time; the daily job creates them, a person acknowledges.
CREATE TABLE compliance.alert (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  source_type     text NOT NULL CHECK (source_type IN ('LICENCE','REGISTRATION','AUTHORISATION','DOCUMENT','SEED_LOT')),
  source_id       uuid NOT NULL,
  lead_days       integer NOT NULL CHECK (lead_days >= 0),
  due_date        date NOT NULL,
  title           text NOT NULL,
  raised_at       timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, source_type, source_id, lead_days, due_date)
);
SELECT shared.apply_tenant_rls('compliance.alert');
GRANT SELECT, INSERT, UPDATE ON compliance.alert TO agro_app;
CREATE TABLE compliance.renewal_task (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  source_type  text NOT NULL CHECK (source_type IN ('LICENCE','REGISTRATION','AUTHORISATION','DOCUMENT')),
  source_id    uuid NOT NULL,
  title        text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 200),
  owner_id     uuid,
  due_date     date NOT NULL,
  status       text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','DONE','CANCELLED')),
  done_at      timestamptz,
  done_note    text CHECK (done_note IS NULL OR length(done_note) <= 300),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT shared.apply_tenant_rls('compliance.renewal_task');
GRANT SELECT, INSERT, UPDATE ON compliance.renewal_task TO agro_app;

-- ---- UC-329 rules (versioned, effective-dated, maker-checker) and UC-330 evaluation records -----------------------------------------------------------
CREATE TABLE compliance.rule (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  code          text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,40}$'),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  subject       text NOT NULL CHECK (subject IN ('SALE','PURCHASE','ORDER')),
  jurisdiction  text NOT NULL CHECK (length(btrim(jurisdiction)) BETWEEN 2 AND 60),
  legal_source  text NOT NULL CHECK (length(btrim(legal_source)) BETWEEN 2 AND 300),   -- the D3101 register entry (LR-...) that backs the rule
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT shared.apply_tenant_rls('compliance.rule');
GRANT SELECT, INSERT ON compliance.rule TO agro_app;
CREATE TABLE compliance.rule_version (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  rule_id        uuid NOT NULL,
  version        integer NOT NULL CHECK (version >= 1),
  condition      jsonb NOT NULL,
  outcome        text NOT NULL CHECK (outcome IN ('ALLOW','BLOCK','REQUIRE_APPROVAL','REQUIRE_DOCUMENT')),
  message        text NOT NULL CHECK (length(btrim(message)) BETWEEN 2 AND 300),
  overridable    boolean NOT NULL DEFAULT false,                -- an outcome that is not overridable stays a block whatever the role
  effective_from date NOT NULL,
  effective_to   date,
  status         text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','RETIRED')),
  test_cases     jsonb NOT NULL DEFAULT '[]',
  tested_ok      boolean NOT NULL DEFAULT false,
  tested_at      timestamptz,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  submitted_by   uuid,
  approved_by    uuid,
  approved_at    timestamptz,
  retired_by     uuid,
  retired_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES compliance.rule (tenant_id, id),
  UNIQUE (tenant_id, rule_id, version),
  CONSTRAINT rule_dates CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CONSTRAINT rule_maker_checker CHECK (approved_by IS NULL OR approved_by <> created_by)
);
-- Rules are never edited in place: once a version leaves DRAFT, only its status chain and effective_to may move.
CREATE FUNCTION compliance.rule_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: DELETE on compliance.rule_version is not allowed'; END IF;
  IF OLD.status <> 'DRAFT' AND (NEW.condition IS DISTINCT FROM OLD.condition OR NEW.outcome <> OLD.outcome OR NEW.message <> OLD.message OR NEW.overridable <> OLD.overridable
       OR NEW.effective_from <> OLD.effective_from OR NEW.version <> OLD.version OR NEW.rule_id <> OLD.rule_id) THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: rule version % is no longer a draft; create a new version', OLD.version;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rule_version_guard BEFORE UPDATE OR DELETE ON compliance.rule_version FOR EACH ROW EXECUTE FUNCTION compliance.rule_version_guard();
SELECT shared.apply_tenant_rls('compliance.rule_version');
GRANT SELECT, INSERT, UPDATE ON compliance.rule_version TO agro_app;

CREATE TABLE compliance.evaluation_record (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  subject       text NOT NULL CHECK (subject IN ('SALE','PURCHASE','ORDER','CHECK')),
  doc_type      text,
  doc_id        uuid,
  branch_id     uuid,
  sku_id        uuid,
  customer_id   uuid,
  qty           numeric(18,6),
  on_date       date NOT NULL,
  outcome       text NOT NULL CHECK (outcome IN ('ALLOW','BLOCK','REQUIRE_APPROVAL','REQUIRE_DOCUMENT')),
  decisions     jsonb NOT NULL,                            -- [{source, ruleId, ruleCode, version, outcome, message, legalSource}]
  overridden_by uuid,
  override_reason text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX evaluation_date ON compliance.evaluation_record (tenant_id, on_date, outcome);
CREATE INDEX evaluation_sku ON compliance.evaluation_record (tenant_id, sku_id, on_date);
-- an evaluation is immutable; the only change allowed is to attach the document it was made for, once
CREATE FUNCTION compliance.evaluation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: DELETE on compliance.evaluation_record is not allowed'; END IF;
  IF OLD.doc_id IS NOT NULL OR (to_jsonb(NEW) - 'doc_id' - 'doc_type') IS DISTINCT FROM (to_jsonb(OLD) - 'doc_id' - 'doc_type') THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: an evaluation record cannot be changed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER evaluation_guard BEFORE UPDATE OR DELETE ON compliance.evaluation_record FOR EACH ROW EXECUTE FUNCTION compliance.evaluation_guard();
SELECT shared.apply_tenant_rls('compliance.evaluation_record');
GRANT SELECT, INSERT, UPDATE ON compliance.evaluation_record TO agro_app;

-- ---- UC-210 seed lots ---------------------------------------------------------------------------------------------------------------------------
CREATE TABLE compliance.seed_lot (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  batch_id        uuid NOT NULL,
  variety         text NOT NULL CHECK (length(btrim(variety)) BETWEEN 1 AND 100),
  producer        text CHECK (producer IS NULL OR length(producer) <= 150),
  lot_no          text CHECK (lot_no IS NULL OR length(lot_no) <= 60),
  germination_pct numeric(5,2) NOT NULL CHECK (germination_pct >= 0 AND germination_pct <= 100),
  test_date       date NOT NULL,
  valid_to        date NOT NULL,
  version         integer NOT NULL DEFAULT 1,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES inventory.batch (tenant_id, id),
  UNIQUE (tenant_id, batch_id),
  CONSTRAINT seed_dates CHECK (valid_to >= test_date)
);
SELECT shared.apply_tenant_rls('compliance.seed_lot');
GRANT SELECT, INSERT, UPDATE ON compliance.seed_lot TO agro_app;

-- ---- UC-323 recalls ----------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE compliance.recall_case (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  case_no       text NOT NULL,
  title         text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 200),
  source        text NOT NULL CHECK (source IN ('MANUFACTURER','REGULATOR','INTERNAL')),
  notice_ref    text CHECK (notice_ref IS NULL OR length(notice_ref) <= 200),
  reason        text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
  severity      text NOT NULL DEFAULT 'MEDIUM' CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','CLOSED')),
  opened_by     uuid,
  opened_at     timestamptz NOT NULL DEFAULT now(),
  closed_by     uuid,
  closed_at     timestamptz,
  close_note    text CHECK (close_note IS NULL OR length(close_note) <= 1000),
  unresolved_accepted boolean NOT NULL DEFAULT false,
  version       integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, case_no),
  CONSTRAINT recall_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL))
);
SELECT shared.apply_tenant_rls('compliance.recall_case');
GRANT SELECT, INSERT, UPDATE ON compliance.recall_case TO agro_app;
CREATE TABLE compliance.recall_scope (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  recall_id  uuid NOT NULL,
  sku_id     uuid NOT NULL,
  batch_id   uuid,                                -- null = every batch of the product
  active     boolean NOT NULL DEFAULT true,
  added_by   uuid,
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, recall_id) REFERENCES compliance.recall_case (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);
CREATE UNIQUE INDEX recall_scope_key ON compliance.recall_scope (tenant_id, recall_id, sku_id, coalesce(batch_id, '00000000-0000-0000-0000-000000000000')) WHERE active;
SELECT shared.apply_tenant_rls('compliance.recall_scope');
GRANT SELECT, INSERT, UPDATE ON compliance.recall_scope TO agro_app;
CREATE TABLE compliance.recall_action (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  recall_id   uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('SCOPE','QUARANTINE','NOTIFY','RETURN','CLAIM','NOTE','CLOSE')),
  batch_id    uuid,
  customer_id uuid,
  qty         numeric(18,6),
  channel     text CHECK (channel IS NULL OR length(channel) <= 40),
  note        text CHECK (note IS NULL OR length(note) <= 1000),
  actor_id    uuid,
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, recall_id) REFERENCES compliance.recall_case (tenant_id, id)
);
CREATE INDEX recall_action_recall ON compliance.recall_action (tenant_id, recall_id, at);
CREATE TRIGGER recall_action_immutable BEFORE UPDATE OR DELETE ON compliance.recall_action FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.recall_action');
GRANT SELECT, INSERT ON compliance.recall_action TO agro_app;

-- ---- UC-325 complaint and incident cases, UC-333 safety incidents -----------------------------------------------------------------------------------
CREATE TABLE compliance.product_case (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  case_no      text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('COMPLAINT','INCIDENT')),
  sku_id       uuid,
  batch_id     uuid,
  customer_id  uuid,
  supplier_id  uuid,
  description  text NOT NULL CHECK (length(btrim(description)) BETWEEN 3 AND 2000),
  severity     text NOT NULL DEFAULT 'LOW' CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  status       text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','TRIAGED','ESCALATED','CLOSED')),
  decision     text CHECK (decision IS NULL OR decision IN ('REPLACE','REFUND','RECALL','NO_ACTION')),
  outcome      text CHECK (outcome IS NULL OR length(outcome) <= 1000),
  recall_id    uuid,
  evidence_ref text CHECK (evidence_ref IS NULL OR length(evidence_ref) <= 300),
  opened_by    uuid,
  opened_at    timestamptz NOT NULL DEFAULT now(),
  closed_at    timestamptz,
  version      integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, case_no),
  FOREIGN KEY (tenant_id, recall_id) REFERENCES compliance.recall_case (tenant_id, id)
);
CREATE INDEX product_case_batch ON compliance.product_case (tenant_id, batch_id) WHERE batch_id IS NOT NULL;
SELECT shared.apply_tenant_rls('compliance.product_case');
GRANT SELECT, INSERT, UPDATE ON compliance.product_case TO agro_app;
CREATE TABLE compliance.case_event (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  case_id    uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('OPENED','TRIAGE','ESCALATE','SUPPLIER_CONTACT','CUSTOMER_CONTACT','DECISION','NOTE','CLOSED','ALERT')),
  note       text CHECK (note IS NULL OR length(note) <= 1000),
  actor_id   uuid,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES compliance.product_case (tenant_id, id)
);
CREATE TRIGGER case_event_immutable BEFORE UPDATE OR DELETE ON compliance.case_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.case_event');
GRANT SELECT, INSERT ON compliance.case_event TO agro_app;

CREATE TABLE compliance.safety_incident (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  incident_no     text NOT NULL,
  incident_type   text NOT NULL CHECK (incident_type IN ('EXPOSURE','POISONING','SPILL','FIRE','CROP_DAMAGE','ANIMAL_HARM','STORAGE','OTHER')),
  severity        text NOT NULL CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  sku_id          uuid,
  batch_id        uuid,
  location        text CHECK (location IS NULL OR length(location) <= 200),
  occurred_on     date NOT NULL,
  people_affected integer NOT NULL DEFAULT 0 CHECK (people_affected BETWEEN 0 AND 100000),   -- a count only: no names, no health details
  summary         text NOT NULL CHECK (length(btrim(summary)) BETWEEN 3 AND 1000),
  first_response  text CHECK (first_response IS NULL OR length(first_response) <= 1000),
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','REPORTED','FOLLOW_UP','CLOSED')),
  external_report_required boolean NOT NULL DEFAULT false,
  external_report_ref text CHECK (external_report_ref IS NULL OR length(external_report_ref) <= 200),
  recall_considered boolean NOT NULL DEFAULT false,
  reported_by     uuid,
  reported_at     timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz,
  version         integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, incident_no)
);
SELECT shared.apply_tenant_rls('compliance.safety_incident');
GRANT SELECT, INSERT, UPDATE ON compliance.safety_incident TO agro_app;
CREATE TABLE compliance.incident_followup (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  incident_id uuid NOT NULL,
  note        text NOT NULL CHECK (length(btrim(note)) BETWEEN 2 AND 500),
  owner_id    uuid,
  due_date    date,
  done        boolean NOT NULL DEFAULT false,
  done_at     timestamptz,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, incident_id) REFERENCES compliance.safety_incident (tenant_id, id)
);
SELECT shared.apply_tenant_rls('compliance.incident_followup');
GRANT SELECT, INSERT, UPDATE ON compliance.incident_followup TO agro_app;

-- ---- UC-326 samples -----------------------------------------------------------------------------------------------------------------------------
CREATE TABLE compliance.sample (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  sample_no      text NOT NULL,
  sku_id         uuid NOT NULL,
  batch_id       uuid NOT NULL,
  warehouse_id   uuid NOT NULL,
  qty            numeric(18,6) NOT NULL CHECK (qty > 0),
  purpose        text NOT NULL CHECK (purpose IN ('INTERNAL','AUTHORITY')),
  authority      text CHECK (authority IS NULL OR length(authority) <= 200),
  taken_by       text NOT NULL CHECK (length(btrim(taken_by)) BETWEEN 2 AND 120),
  taken_on       date NOT NULL,
  status         text NOT NULL DEFAULT 'TAKEN' CHECK (status IN ('TAKEN','IN_CUSTODY','RESULT_RECORDED','CLOSED')),
  adjustment_id  uuid,
  case_id        uuid,
  recall_id      uuid,
  closed_at      timestamptz,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  version        integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sample_no),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES inventory.batch (tenant_id, id)
);
SELECT shared.apply_tenant_rls('compliance.sample');
GRANT SELECT, INSERT, UPDATE ON compliance.sample TO agro_app;
CREATE TABLE compliance.sample_event (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  sample_id  uuid NOT NULL,
  from_party text NOT NULL CHECK (length(btrim(from_party)) BETWEEN 1 AND 120),
  to_party   text NOT NULL CHECK (length(btrim(to_party)) BETWEEN 1 AND 120),
  note       text CHECK (note IS NULL OR length(note) <= 500),
  actor_id   uuid,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sample_id) REFERENCES compliance.sample (tenant_id, id)
);
CREATE TRIGGER sample_event_immutable BEFORE UPDATE OR DELETE ON compliance.sample_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.sample_event');
GRANT SELECT, INSERT ON compliance.sample_event TO agro_app;
CREATE TABLE compliance.sample_result (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  sample_id    uuid NOT NULL,
  outcome      text NOT NULL CHECK (outcome IN ('PASS','FAIL','INCONCLUSIVE')),
  lab          text CHECK (lab IS NULL OR length(lab) <= 200),
  report_ref   text CHECK (report_ref IS NULL OR length(report_ref) <= 200),
  detail       text CHECK (detail IS NULL OR length(detail) <= 1000),
  batch_action text CHECK (batch_action IS NULL OR batch_action IN ('NONE','QUARANTINE')),
  recorded_by  uuid,
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sample_id) REFERENCES compliance.sample (tenant_id, id)
);
CREATE TRIGGER sample_result_immutable BEFORE UPDATE OR DELETE ON compliance.sample_result FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.sample_result');
GRANT SELECT, INSERT ON compliance.sample_result TO agro_app;

-- ---- UC-327 contamination and quarantine handling (extends M05 UC-078, which owns the batch status) -------------------------------------------------
CREATE TABLE compliance.quarantine_case (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  case_no       text NOT NULL,
  sku_id        uuid NOT NULL,
  batch_id      uuid NOT NULL,
  reason_code   text NOT NULL CHECK (reason_code IN ('CONTAMINATION','SUSPECT','RECALL','AUTHENTICITY','SAMPLE_FAIL','RESTRICTED_INGREDIENT','OTHER')),
  reason        text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  status        text NOT NULL DEFAULT 'QUARANTINED' CHECK (status IN ('QUARANTINED','RELEASED','RETURNED','DESTROYED')),
  source_type   text,
  source_id     uuid,
  requested_by  uuid,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  disposal_method text CHECK (disposal_method IS NULL OR length(disposal_method) <= 200),
  witness       text CHECK (witness IS NULL OR length(witness) <= 120),
  evidence_ref  text CHECK (evidence_ref IS NULL OR length(evidence_ref) <= 300),
  writeoff_id   uuid,
  version       integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, case_no),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES inventory.batch (tenant_id, id),
  CONSTRAINT quarantine_release_checker CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE UNIQUE INDEX quarantine_one_open ON compliance.quarantine_case (tenant_id, batch_id) WHERE status = 'QUARANTINED';
SELECT shared.apply_tenant_rls('compliance.quarantine_case');
GRANT SELECT, INSERT, UPDATE ON compliance.quarantine_case TO agro_app;

-- ---- UC-332 authenticity ---------------------------------------------------------------------------------------------------------------------------
CREATE TABLE compliance.authenticity_check (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  sku_id       uuid NOT NULL,
  batch_id     uuid,
  code_text    text NOT NULL CHECK (length(btrim(code_text)) BETWEEN 2 AND 200),
  context      text NOT NULL CHECK (context IN ('RECEIPT','SALE','STOCK','OTHER')),
  method       text NOT NULL DEFAULT 'MANUAL' CHECK (method IN ('MANUAL','SERVICE')),
  outcome      text NOT NULL CHECK (outcome IN ('VERIFIED','FAILED','UNVERIFIABLE')),
  evidence_ref text CHECK (evidence_ref IS NULL OR length(evidence_ref) <= 300),
  note         text CHECK (note IS NULL OR length(note) <= 500),
  quarantine_id uuid,
  checked_by   uuid,
  checked_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);
CREATE TRIGGER authenticity_immutable BEFORE UPDATE OR DELETE ON compliance.authenticity_check FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.authenticity_check');
GRANT SELECT, INSERT ON compliance.authenticity_check TO agro_app;

-- ---- UC-331 regulator report templates ---------------------------------------------------------------------------------------------------------------
CREATE TABLE compliance.report_template (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  code          text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,40}$'),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  jurisdiction  text NOT NULL CHECK (length(btrim(jurisdiction)) BETWEEN 2 AND 60),
  legal_ref     text NOT NULL CHECK (length(btrim(legal_ref)) BETWEEN 2 AND 300),
  source_key    text NOT NULL CHECK (source_key IN ('pesticide_register','fertilizer_register','seed_register','licence_status','restricted_impact','evaluation_log','recall_summary','hsn_summary')),
  period_kind   text NOT NULL DEFAULT 'MONTH' CHECK (period_kind IN ('MONTH','QUARTER','YEAR','ANY')),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT shared.apply_tenant_rls('compliance.report_template');
GRANT SELECT, INSERT ON compliance.report_template TO agro_app;
CREATE TABLE compliance.report_template_version (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  template_id  uuid NOT NULL,
  version      integer NOT NULL CHECK (version >= 1),
  columns      jsonb NOT NULL,                       -- [{key, label}] chosen from the source's columns
  layout       jsonb NOT NULL DEFAULT '{}',          -- {title, headerLines[], footer, landscape}
  status       text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','RETIRED')),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  approved_by  uuid,
  approved_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES compliance.report_template (tenant_id, id),
  UNIQUE (tenant_id, template_id, version),
  CONSTRAINT template_maker_checker CHECK (approved_by IS NULL OR approved_by <> created_by)
);
CREATE FUNCTION compliance.template_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: DELETE on compliance.report_template_version is not allowed'; END IF;
  IF OLD.status <> 'DRAFT' AND (NEW.columns IS DISTINCT FROM OLD.columns OR NEW.layout IS DISTINCT FROM OLD.layout OR NEW.version <> OLD.version) THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: template version % is approved; create a new version', OLD.version;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER template_version_guard BEFORE UPDATE OR DELETE ON compliance.report_template_version FOR EACH ROW EXECUTE FUNCTION compliance.template_version_guard();
SELECT shared.apply_tenant_rls('compliance.report_template_version');
GRANT SELECT, INSERT, UPDATE ON compliance.report_template_version TO agro_app;
CREATE TABLE compliance.report_run (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  version_id   uuid NOT NULL,
  period_from  date NOT NULL,
  period_to    date NOT NULL,
  rows         jsonb NOT NULL,
  columns      jsonb NOT NULL,
  checksum     text NOT NULL,
  generated_by uuid,
  generated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, version_id) REFERENCES compliance.report_template_version (tenant_id, id)
);
CREATE TRIGGER report_run_immutable BEFORE UPDATE OR DELETE ON compliance.report_run FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.report_run');
GRANT SELECT, INSERT ON compliance.report_run TO agro_app;

-- ---- UC-212 / 335 evidence packs ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE compliance.evidence_pack (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  pack_no      text NOT NULL,
  scope        jsonb NOT NULL,
  files        jsonb NOT NULL,                       -- {fileName: text} the pack was built from, frozen
  manifest     jsonb NOT NULL,                       -- [{name, bytes, sha256}]
  checksum     text NOT NULL,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, pack_no)
);
CREATE TRIGGER evidence_pack_immutable BEFORE UPDATE OR DELETE ON compliance.evidence_pack FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('compliance.evidence_pack');
GRANT SELECT, INSERT ON compliance.evidence_pack TO agro_app;

-- ======================================================================= permissions ==============================================================================
INSERT INTO identity.permission (code, module, description) VALUES
  ('compliance.restricted.manage',  'compliance', 'Add and withdraw franchise (local) restricted ingredients and see the impact report (UC-211)'),
  ('compliance.restricted.global',  'compliance', 'Add and withdraw entries of the global restricted-ingredient list (UC-211)'),
  ('compliance.registration.manage','compliance', 'Record product registrations and suspend or restore them (UC-316)'),
  ('compliance.authorisation.manage','compliance','Record manufacturer and dealer authorisation evidence (UC-317)'),
  ('compliance.docs.manage',        'compliance', 'Keep the document register: documents, alert lead times and renewal tasks (UC-212, 328)'),
  ('compliance.vault.view',         'compliance', 'Read the compliance document vault; every read is logged (UC-212)'),
  ('compliance.rules.manage',       'compliance', 'Draft, test and submit compliance rules (UC-329)'),
  ('compliance.rules.approve',      'compliance', 'Approve, activate and retire rules drafted by someone else (UC-329)'),
  ('compliance.evaluation.view',    'compliance', 'See the stored compliance decisions and the overrides (UC-207, 330)'),
  ('compliance.override',           'compliance', 'Override an overridable compliance block at the counter, with a reason (UC-207, 330)'),
  ('compliance.recall.manage',      'compliance', 'Open, scope, quarantine, notify and close recalls (UC-323)'),
  ('compliance.trace.view',         'compliance', 'Trace a batch from supplier receipt to customer sale (UC-324)'),
  ('compliance.trace.pii',          'compliance', 'See customer names and phone numbers in a trace or recall (UC-324)'),
  ('compliance.case.manage',        'compliance', 'Log and work product complaints and incidents (UC-325)'),
  ('compliance.sample.manage',      'compliance', 'Take samples, keep the chain of custody and record results (UC-326)'),
  ('compliance.quarantine.manage',  'compliance', 'Quarantine stock, return or destroy it (UC-327)'),
  ('compliance.quarantine.approve', 'compliance', 'Approve the release of quarantined stock requested by someone else (UC-327)'),
  ('compliance.authenticity.manage','compliance', 'Record authenticity and provenance checks (UC-332)'),
  ('compliance.incident.report',    'compliance', 'Log agricultural safety incidents (UC-333)'),
  ('compliance.incident.view',      'compliance', 'Read safety incidents; access is restricted (UC-333)'),
  ('compliance.registers.view',     'compliance', 'See the pesticide, fertilizer and seed registers (UC-208, 209, 210)'),
  ('compliance.seed.manage',        'compliance', 'Maintain seed lot test and validity details (UC-210)'),
  ('compliance.reports.manage',     'compliance', 'Manage regulator report templates and generate runs (UC-331)'),
  ('compliance.reports.approve',    'compliance', 'Approve a regulator report template version drafted by someone else (UC-331)'),
  ('compliance.evidence.export',    'compliance', 'Assemble and download inspection evidence packs (UC-212, 335)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','compliance.restricted.manage'),('franchise_admin','compliance.restricted.global'),('franchise_admin','compliance.registration.manage'),
    ('franchise_admin','compliance.authorisation.manage'),('franchise_admin','compliance.docs.manage'),('franchise_admin','compliance.vault.view'),
    ('franchise_admin','compliance.rules.manage'),('franchise_admin','compliance.rules.approve'),('franchise_admin','compliance.evaluation.view'),('franchise_admin','compliance.override'),
    ('franchise_admin','compliance.recall.manage'),('franchise_admin','compliance.trace.view'),('franchise_admin','compliance.trace.pii'),('franchise_admin','compliance.case.manage'),
    ('franchise_admin','compliance.sample.manage'),('franchise_admin','compliance.quarantine.manage'),('franchise_admin','compliance.quarantine.approve'),
    ('franchise_admin','compliance.authenticity.manage'),('franchise_admin','compliance.incident.report'),('franchise_admin','compliance.incident.view'),
    ('franchise_admin','compliance.registers.view'),('franchise_admin','compliance.seed.manage'),('franchise_admin','compliance.reports.manage'),('franchise_admin','compliance.reports.approve'),
    ('franchise_admin','compliance.evidence.export'),
    ('branch_manager','compliance.override'),('branch_manager','compliance.recall.manage'),('branch_manager','compliance.trace.view'),('branch_manager','compliance.trace.pii'),
    ('branch_manager','compliance.case.manage'),('branch_manager','compliance.registers.view'),('branch_manager','compliance.incident.report'),('branch_manager','compliance.evaluation.view'),
    ('branch_manager','compliance.seed.manage'),
    ('inventory_keeper','compliance.registration.manage'),('inventory_keeper','compliance.sample.manage'),('inventory_keeper','compliance.quarantine.manage'),
    ('inventory_keeper','compliance.authenticity.manage'),('inventory_keeper','compliance.trace.view'),('inventory_keeper','compliance.registers.view'),('inventory_keeper','compliance.seed.manage'),
    ('purchase_officer','compliance.authorisation.manage'),('purchase_officer','compliance.authenticity.manage'),
    ('accountant','compliance.registers.view'),('accountant','compliance.docs.manage'),('accountant','compliance.vault.view'),('accountant','compliance.reports.manage'),
    ('accountant','compliance.evidence.export'),('accountant','compliance.evaluation.view'),
    ('auditor','compliance.registers.view'),('auditor','compliance.vault.view'),('auditor','compliance.trace.view'),('auditor','compliance.evaluation.view'),
    ('auditor','compliance.evidence.export'),('auditor','compliance.incident.view')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
