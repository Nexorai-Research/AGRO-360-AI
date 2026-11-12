-- 0064 M15 UC-254/255/256 crop doctor, product recommendation for a problem, crop advisory. Additive.
-- Agronomy is an expert-reviewed domain: everything the AI shows comes from a curated knowledge entry that carries its source, its version and a named reviewer who is not its author. The AI never
-- writes agronomy content. Production starts EMPTY; the entries are entered by the franchise's agronomists (or the platform) and approved by a second person.

CREATE TABLE ai.agro_knowledge (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('PEST','DISEASE','DEFICIENCY','WEED','SOWING','NUTRIENT','IRRIGATION')),
  crop         text NOT NULL CHECK (length(btrim(crop)) BETWEEN 2 AND 80),
  crop_norm    text NOT NULL,
  name_en      text NOT NULL CHECK (length(btrim(name_en)) BETWEEN 2 AND 120),
  name_hi      text CHECK (name_hi IS NULL OR length(name_hi) <= 120),
  name_mr      text CHECK (name_mr IS NULL OR length(name_mr) <= 120),
  stage        text CHECK (stage IS NULL OR length(stage) <= 60),
  season       text CHECK (season IS NULL OR season IN ('KHARIF','RABI','ZAID')),
  symptoms     jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(symptoms) = 'array' AND jsonb_array_length(symptoms) <= 30),
  summary      text CHECK (summary IS NULL OR length(summary) <= 2000),            -- sowing window / nutrient schedule / irrigation text, as the source states it
  cultural     text CHECK (cultural IS NULL OR length(cultural) <= 2000),
  biological   text CHECK (biological IS NULL OR length(biological) <= 2000),
  chemical     text CHECK (chemical IS NULL OR length(chemical) <= 2000),
  ingredients  jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(ingredients) = 'array' AND jsonb_array_length(ingredients) <= 20),   -- recommended active ingredients (names only)
  dose_text    text CHECK (dose_text IS NULL OR length(dose_text) <= 1000),        -- a dose or mixing instruction ONLY when the source states it; shown with the source
  source       text NOT NULL CHECK (source IN ('ICAR','SAU','KVK','CIBRC_LABEL')),
  source_ref   text NOT NULL CHECK (length(btrim(source_ref)) BETWEEN 3 AND 300),
  version      integer NOT NULL DEFAULT 1,
  status       text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','RETIRED')),
  author       uuid NOT NULL,
  reviewer     uuid,
  reviewed_at  timestamptz,
  review_note  text CHECK (review_note IS NULL OR length(review_note) <= 500),
  sample       boolean NOT NULL DEFAULT false,                                      -- true only for demo and test fixtures
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT agro_reviewer_not_author CHECK (reviewer IS NULL OR reviewer <> author),
  CONSTRAINT agro_approved_has_reviewer CHECK (status NOT IN ('APPROVED','RETIRED') OR (reviewer IS NOT NULL AND reviewed_at IS NOT NULL)),
  CONSTRAINT agro_problem_has_content CHECK (kind NOT IN ('PEST','DISEASE','DEFICIENCY','WEED') OR jsonb_array_length(symptoms) > 0),
  CONSTRAINT agro_practice_has_summary CHECK (kind IN ('PEST','DISEASE','DEFICIENCY','WEED') OR summary IS NOT NULL)
);
CREATE INDEX agro_knowledge_lookup ON ai.agro_knowledge (tenant_id, status, crop_norm, kind);
SELECT shared.apply_tenant_rls('ai.agro_knowledge');
GRANT SELECT, INSERT, UPDATE ON ai.agro_knowledge TO agro_app;

-- An approved entry never changes: what was shown to a farmer can always be reproduced. It can only be retired. A change is a new entry.
CREATE FUNCTION ai.agro_knowledge_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('APPROVED','RETIRED') THEN
    IF NOT (OLD.status = 'APPROVED' AND NEW.status = 'RETIRED'
            AND (to_jsonb(NEW) - 'status' - 'review_note' - 'updated_at') = (to_jsonb(OLD) - 'status' - 'review_note' - 'updated_at')) THEN
      RAISE EXCEPTION 'IMMUTABLE_RECORD: an approved knowledge entry is retired, never edited (make a new entry)';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER agro_knowledge_guard BEFORE UPDATE ON ai.agro_knowledge FOR EACH ROW EXECUTE FUNCTION ai.agro_knowledge_guard();

-- A question asked of the crop doctor (UC-254). The photo itself is not kept: only its hash, size and type, so the case can show that a photo was sent and which one (retention of the image
-- itself is a decision for the owner). Candidates are the knowledge entries that matched, each with its confidence.
CREATE TABLE ai.agro_case (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  branch_id       uuid,
  asked_by        uuid NOT NULL,
  crop            text NOT NULL CHECK (length(btrim(crop)) BETWEEN 2 AND 80),
  stage           text CHECK (stage IS NULL OR length(stage) <= 60),
  symptoms_text   text CHECK (symptoms_text IS NULL OR length(symptoms_text) <= 1000),
  via             text NOT NULL CHECK (via IN ('PHOTO','TEXT')),
  photo_sha256    text CHECK (photo_sha256 IS NULL OR photo_sha256 ~ '^[0-9a-f]{64}$'),
  photo_bytes     integer CHECK (photo_bytes IS NULL OR photo_bytes > 0),
  photo_type      text CHECK (photo_type IS NULL OR photo_type IN ('image/jpeg','image/png','image/webp')),
  outcome         text NOT NULL CHECK (outcome IN ('MATCHED','NOT_SURE','NO_KNOWLEDGE','POOR_IMAGE','NOT_CROP')),
  candidates      jsonb NOT NULL DEFAULT '[]',      -- [{knowledgeId, version, name, confidence}] best first; only approved entries
  top_confidence  numeric(4,3),
  escalation      text NOT NULL DEFAULT 'NONE' CHECK (escalation IN ('NONE','REQUESTED','ANSWERED')),
  escalated_at    timestamptz,
  escalated_note  text CHECK (escalated_note IS NULL OR length(escalated_note) <= 500),
  expert_answer   text CHECK (expert_answer IS NULL OR length(expert_answer) <= 2000),
  answered_by     uuid,
  answered_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT agro_case_answer CHECK ((escalation = 'ANSWERED') = (expert_answer IS NOT NULL AND answered_by IS NOT NULL AND answered_at IS NOT NULL)),
  CONSTRAINT agro_case_photo CHECK ((via = 'PHOTO') = (photo_sha256 IS NOT NULL)),
  CONSTRAINT agro_case_escalated CHECK (escalation = 'NONE' OR escalated_at IS NOT NULL)
);
CREATE INDEX agro_case_queue ON ai.agro_case (tenant_id, escalation, created_at DESC);
SELECT shared.apply_tenant_rls('ai.agro_case');
GRANT SELECT, INSERT, UPDATE ON ai.agro_case TO agro_app;

-- What was shown to whom: one row per display of an approved entry (diagnosis candidate, product list, advisory). Insert-only.
CREATE TABLE ai.agro_shown (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  case_id       uuid,
  knowledge_id  uuid NOT NULL,
  version       integer NOT NULL,
  surface       text NOT NULL CHECK (surface IN ('DIAGNOSIS','PRODUCTS','ADVISORY')),
  shown_to      uuid NOT NULL,
  shown_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, knowledge_id) REFERENCES ai.agro_knowledge (tenant_id, id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES ai.agro_case (tenant_id, id)
);
CREATE INDEX agro_shown_entry ON ai.agro_shown (tenant_id, knowledge_id, shown_at DESC);
SELECT shared.apply_tenant_rls('ai.agro_shown');
GRANT SELECT, INSERT ON ai.agro_shown TO agro_app;
CREATE TRIGGER agro_shown_immutable BEFORE UPDATE OR DELETE ON ai.agro_shown FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
