-- 0066 M15 UC-G13 staff training assistant and UC-G16 camera-assisted shelf stock estimation. Additive.
-- Training material is the franchise's OWN curated text (SOPs, product handling, safety). An answer quotes it with its source and version; nothing is generated. A completion is an append-only log.
-- A shelf check is a SUGGESTION: the estimate from a photo next to the system stock. It never changes stock; the photo itself is not kept, only its hash and size (audit), retention 8 years.

CREATE TABLE ai.training_item (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  title       text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 150),
  category    text NOT NULL DEFAULT 'SOP' CHECK (category IN ('SOP','PRODUCT','SAFETY','BILLING','COMPLIANCE','OTHER')),
  source      text NOT NULL CHECK (length(btrim(source)) BETWEEN 2 AND 200),      -- where the text comes from, e.g. "Franchise SOP 4.2" or "Label of Product X"
  version     integer NOT NULL DEFAULT 1,                                          -- raised on every change of the text
  body        text NOT NULL CHECK (length(btrim(body)) BETWEEN 20 AND 20000),
  status      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RETIRED')),
  created_by  uuid NOT NULL,
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX training_item_active ON ai.training_item (tenant_id, status, title);
SELECT shared.apply_tenant_rls('ai.training_item');
GRANT SELECT, INSERT, UPDATE ON ai.training_item TO agro_app;

-- Who finished which quiz of which version, with the score. Insert-only.
CREATE TABLE ai.training_completion (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  item_id      uuid NOT NULL,
  item_version integer NOT NULL,
  user_id      uuid NOT NULL,
  score        integer NOT NULL CHECK (score >= 0),
  total        integer NOT NULL CHECK (total > 0 AND score <= total),
  passed       boolean NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES ai.training_item (tenant_id, id)
);
CREATE INDEX training_completion_user ON ai.training_completion (tenant_id, user_id, completed_at DESC);
SELECT shared.apply_tenant_rls('ai.training_completion');
GRANT SELECT, INSERT ON ai.training_completion TO agro_app;
CREATE TRIGGER training_completion_no_update BEFORE UPDATE OR DELETE ON ai.training_completion FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- A shelf check: what the photo seemed to show and how it compared with the system stock of the warehouse at that time.
CREATE TABLE ai.shelf_check (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  branch_id    uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  image_sha256 text NOT NULL CHECK (image_sha256 ~ '^[0-9a-f]{64}$'),
  image_bytes  integer NOT NULL CHECK (image_bytes > 0),
  rows         jsonb NOT NULL,                                                      -- the comparison rows as shown to the person
  model        text NOT NULL,
  count_id     uuid,                                                                -- the stock count draft a person opened from it, if any
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE INDEX shelf_check_recent ON ai.shelf_check (tenant_id, created_at DESC);
SELECT shared.apply_tenant_rls('ai.shelf_check');
GRANT SELECT, INSERT, UPDATE ON ai.shelf_check TO agro_app;
