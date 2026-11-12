-- 0059 M15 package B: report assistant (UC-250, 379, 380), strategy and weekly insights (UC-268).
-- Additive. Nothing here is ever read by another module and nothing changes another module's data.

-- ---- the scheduled-job allow-list is widened (UC-268 weekly delivery) -----------------------------------------------------------------------------------
-- ai.job_run.job allowed exactly four names. The check is found by what it says (not by its generated name) and replaced by a name FORMAT; the list of jobs that may run stays in code
-- (JOBS in modules/ai/src/application/jobs.ts), so the next job needs no migration. Done by lookup so that another package that widened the list before us is not undone.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'ai.job_run'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%DAILY_SCAN%'
  LOOP
    EXECUTE format('ALTER TABLE ai.job_run DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE ai.job_run ADD CONSTRAINT job_run_job_format CHECK (job ~ '^[A-Z][A-Z_]{2,39}$');

-- ---- saved filter sets (UC-380): per person, structure only (ids and a relative or absolute period), never the question text and never a customer name ----------
CREATE TABLE ai.report_filter_set (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  user_id    uuid NOT NULL,
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  filters    jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, user_id, name)
);
SELECT shared.apply_tenant_rls('ai.report_filter_set');
GRANT SELECT, INSERT, UPDATE, DELETE ON ai.report_filter_set TO agro_app; -- UPDATE for saving a set under an existing name

-- ---- report drafts with versioned edits (UC-379) ---------------------------------------------------------------------------------------------------------
-- Why not the M03 document store: org.document keeps uploaded files (base64 content, category, retention); a draft is short text with the figures it was made from and a version per edit.
-- A draft is the author's own: it is read only by the person who made it. Each version is append-only; the head row only moves its current_version forward.
CREATE TABLE ai.report_draft (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  owner_id        uuid NOT NULL,
  report          text NOT NULL,
  title           text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  params          jsonb NOT NULL DEFAULT '{}',
  current_version integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX report_draft_owner_idx ON ai.report_draft (tenant_id, owner_id, updated_at DESC);
SELECT shared.apply_tenant_rls('ai.report_draft');
GRANT SELECT, INSERT, UPDATE ON ai.report_draft TO agro_app;

CREATE TABLE ai.report_draft_version (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  draft_id      uuid NOT NULL,
  version       integer NOT NULL CHECK (version >= 1),
  paragraphs    jsonb NOT NULL,
  figures       jsonb NOT NULL DEFAULT '{}',
  source        text NOT NULL CHECK (source IN ('TEMPLATE','MODEL','EDIT')),
  model_version text,
  edited_by     uuid,
  note          text CHECK (note IS NULL OR length(note) <= 300),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, draft_id, version),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES ai.report_draft (tenant_id, id)
);
SELECT shared.apply_tenant_rls('ai.report_draft_version');
GRANT SELECT, INSERT ON ai.report_draft_version TO agro_app;
CREATE TRIGGER report_draft_version_immutable BEFORE UPDATE OR DELETE ON ai.report_draft_version FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- strategy drafts: monthly strategy and quarterly roadmap (UC-268) -----------------------------------------------------------------------------------
-- The system writes a DRAFT by documented rules (method_version); the owner edits (notes, dropped actions) and approves or rejects. Approval is bound to the hash of the exact content that was reviewed.
CREATE TABLE ai.strategy_draft (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('MONTHLY','QUARTERLY')),
  branch_id      uuid NOT NULL,
  period_label   text NOT NULL CHECK (length(period_label) BETWEEN 4 AND 40),
  as_of          date NOT NULL,
  method_version text NOT NULL,
  content        jsonb NOT NULL,
  owner_edits    jsonb NOT NULL DEFAULT '{}',
  payload_hash   text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  status         text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','REJECTED')),
  version        integer NOT NULL DEFAULT 1,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid,
  decided_at     timestamptz,
  decision_note  text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, kind, branch_id, period_label)
);
SELECT shared.apply_tenant_rls('ai.strategy_draft');
GRANT SELECT, INSERT, UPDATE ON ai.strategy_draft TO agro_app;
