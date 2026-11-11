-- 0037 M04: subsidized product flag (UC-064), crop-product mapping (UC-065), price tiers with quantity breaks (UC-289), label and instruction versions (UC-322).

-- ---- UC-064 subsidized fertilizer: the price is the fixed MRP, never overridden, and the sale needs a farmer reference -------------------------------
ALTER TABLE catalogue.sku
  ADD COLUMN is_subsidized  boolean NOT NULL DEFAULT false,
  ADD COLUMN subsidy_note   text CHECK (subsidy_note IS NULL OR length(subsidy_note) <= 300),
  ADD CONSTRAINT subsidized_needs_farmer CHECK (NOT is_subsidized OR requires_farmer_id),
  ADD CONSTRAINT subsidized_has_note_only_when_set CHECK (is_subsidized OR subsidy_note IS NULL);

-- ---- UC-065 crop-product map: which crop, pest / disease / deficiency and stage a product is for, and its label dose per acre -------------------------
CREATE TABLE catalogue.sku_crop_map (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  sku_id        uuid NOT NULL,
  crop          text NOT NULL CHECK (length(btrim(crop)) BETWEEN 2 AND 60),
  target        text NOT NULL CHECK (length(btrim(target)) BETWEEN 2 AND 80),   -- pest, disease or deficiency
  target_kind   text NOT NULL CHECK (target_kind IN ('PEST','DISEASE','DEFICIENCY','WEED','OTHER')),
  crop_stage    text CHECK (crop_stage IS NULL OR length(btrim(crop_stage)) BETWEEN 2 AND 60),
  dose_qty      numeric(12,4) NOT NULL CHECK (dose_qty > 0),                     -- per acre
  dose_unit     text NOT NULL CHECK (length(btrim(dose_unit)) BETWEEN 1 AND 20),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);
CREATE UNIQUE INDEX sku_crop_map_unique ON catalogue.sku_crop_map (tenant_id, sku_id, lower(crop), lower(target), coalesce(lower(crop_stage), ''));
CREATE INDEX sku_crop_map_crop ON catalogue.sku_crop_map (tenant_id, lower(crop), lower(target));

-- ---- UC-289 price tiers: customer categories belong to a tier (effective-dated); a tier has quantity breaks per product ---------------------------------
CREATE TABLE catalogue.price_tier (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  code       text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,19}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 60),
  status     text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
-- the customer category id belongs to M08 and is held as an opaque id, like price list assignments
CREATE TABLE catalogue.price_tier_category (
  tenant_id      uuid NOT NULL,
  category_id    uuid NOT NULL,
  effective_from date NOT NULL,
  tier_id        uuid NOT NULL,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, category_id, effective_from),
  FOREIGN KEY (tenant_id, tier_id) REFERENCES catalogue.price_tier (tenant_id, id)
);
CREATE TABLE catalogue.price_break (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  tier_id        uuid,                                    -- NULL = every customer
  sku_id         uuid NOT NULL,
  min_qty        numeric(18,6) NOT NULL CHECK (min_qty > 0),    -- base-unit quantity
  price          numeric(19,4) CHECK (price IS NULL OR price >= 0),
  adjust_pct     numeric(7,4) CHECK (adjust_pct IS NULL OR adjust_pct BETWEEN -100 AND 1000),
  effective_from date NOT NULL,
  effective_to   date,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, tier_id) REFERENCES catalogue.price_tier (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT break_price_xor_adjust CHECK ((price IS NULL) <> (adjust_pct IS NULL)),
  CONSTRAINT break_dates CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE UNIQUE INDEX price_break_unique ON catalogue.price_break (tenant_id, coalesce(tier_id, '00000000-0000-0000-0000-000000000000'), sku_id, min_qty, effective_from);

-- ---- UC-322 label and instruction versions: immutable per version, one current, a change is reviewed by someone else ------------------------------------
CREATE TABLE catalogue.label_version (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  sku_id        uuid NOT NULL,
  version_no    integer NOT NULL CHECK (version_no >= 1),
  manufacturer_version text CHECK (manufacturer_version IS NULL OR length(manufacturer_version) <= 60),
  label_text    text NOT NULL CHECK (length(btrim(label_text)) BETWEEN 3 AND 8000),
  instructions  text CHECK (instructions IS NULL OR length(instructions) <= 8000),
  registration_ref text CHECK (registration_ref IS NULL OR length(registration_ref) <= 100),
  status        text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','IN_REVIEW','APPROVED','REJECTED','SUPERSEDED')),
  is_current    boolean NOT NULL DEFAULT false,
  submitted_by  uuid,
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sku_id, version_no),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT label_maker_checker CHECK (decided_by IS NULL OR decided_by <> submitted_by),
  CONSTRAINT label_current_is_approved CHECK (NOT is_current OR status = 'APPROVED'),
  CONSTRAINT label_rejected_has_note CHECK (status <> 'REJECTED' OR (decision_note IS NOT NULL AND length(decision_note) >= 3))
);
CREATE UNIQUE INDEX label_one_current ON catalogue.label_version (tenant_id, sku_id) WHERE is_current;
-- the content of a version never changes once it leaves DRAFT (UC-322 "immutable per version"); only status / current / decision fields move
CREATE FUNCTION catalogue.label_content_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'DRAFT' AND (NEW.label_text, NEW.instructions, NEW.manufacturer_version, NEW.registration_ref, NEW.sku_id, NEW.version_no)
       IS DISTINCT FROM (OLD.label_text, OLD.instructions, OLD.manufacturer_version, OLD.registration_ref, OLD.sku_id, OLD.version_no) THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: label version % cannot be edited once submitted; make a new version', OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER label_content_guard BEFORE UPDATE ON catalogue.label_version FOR EACH ROW EXECUTE FUNCTION catalogue.label_content_guard();

GRANT SELECT, INSERT, UPDATE, DELETE ON catalogue.sku_crop_map TO agro_app;
GRANT SELECT, INSERT, UPDATE ON catalogue.price_tier, catalogue.label_version TO agro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON catalogue.price_tier_category, catalogue.price_break TO agro_app;
SELECT shared.apply_tenant_rls('catalogue.sku_crop_map');
SELECT shared.apply_tenant_rls('catalogue.price_tier');
SELECT shared.apply_tenant_rls('catalogue.price_tier_category');
SELECT shared.apply_tenant_rls('catalogue.price_break');
SELECT shared.apply_tenant_rls('catalogue.label_version');
