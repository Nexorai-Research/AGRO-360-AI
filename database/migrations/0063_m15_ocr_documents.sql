-- 0063 M15 UC-266 supplier-invoice OCR, UC-G09 product-label scan, UC-G10 document classification. Additive. What a vision model read is a SUGGESTION held here with per-field confidence and the
-- validation result; a person reviews and confirms before a draft bill, a catalogue draft payload or a filed document exists elsewhere. The original file is kept (8 years) through the document
-- library of M03 (org.document); until it is filed there (classification waits for the person's confirmation) the bytes sit in `content`.
CREATE TABLE ai.ocr_document (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('PURCHASE_BILL','LABEL','CLASSIFY')),
  status          text NOT NULL DEFAULT 'REVIEW' CHECK (status IN ('REVIEW','CONFIRMED','REJECTED')),
  branch_id       uuid NOT NULL,
  filename        text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  media_type      text NOT NULL,
  size_bytes      integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 4194304),
  sha256          text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content         bytea,                                        -- kept only until the file is filed in the document library
  org_document_id uuid,                                         -- the document library entry (org.document) holding the original
  retain_until    date NOT NULL,                                -- 8 years from upload
  provider        text NOT NULL CHECK (length(provider) BETWEEN 2 AND 60),   -- the vision service, or 'keyword' for the filename fallback
  extracted       jsonb NOT NULL,                               -- {fields, lines} each field {value, confidence}; edits by a person have confidence 1
  validation      jsonb NOT NULL,                               -- {issues, lowConfidence, ok}
  suggestion      jsonb,                                        -- classification: {category, confidence, reason, matched}
  result          jsonb,                                        -- what the confirmation made: the draft bill id, the filed category, the product draft payload
  version         integer NOT NULL DEFAULT 1,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid,
  decided_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, kind, sha256),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE INDEX ocr_document_list ON ai.ocr_document (tenant_id, kind, status, created_at DESC);
SELECT shared.apply_tenant_rls('ai.ocr_document');
GRANT SELECT, INSERT, UPDATE ON ai.ocr_document TO agro_app;
