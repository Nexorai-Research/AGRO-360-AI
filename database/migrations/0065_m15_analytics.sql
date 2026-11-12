-- 0065 M15 UC-G12 / UC-G14. Additive. Crop requirement factors are the franchise's own table (no default rows: with none, the shortage map says "no factors set" and invents nothing);
-- saved expansion simulations reuse ai.scenario with a new kind.

-- How much of a product a crop needs per acre in a window of its growth, counted in days after sowing. Entered by the franchise admin.
CREATE TABLE ai.crop_requirement (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  crop           text NOT NULL CHECK (length(btrim(crop)) BETWEEN 2 AND 60),
  crop_key       text NOT NULL,                                                    -- lower(btrim(crop)), matched against customer.crop.name
  sku_id         uuid NOT NULL,
  stage          text NOT NULL CHECK (length(btrim(stage)) BETWEEN 2 AND 60),      -- e.g. basal, tillering
  from_das       integer NOT NULL CHECK (from_das BETWEEN 0 AND 730),              -- days after sowing the window opens
  to_das         integer NOT NULL CHECK (to_das BETWEEN 0 AND 730),
  units_per_acre numeric(12,4) NOT NULL CHECK (units_per_acre > 0 AND units_per_acre < 100000),
  note           text CHECK (note IS NULL OR length(note) <= 200),
  version        integer NOT NULL DEFAULT 1,
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT crop_requirement_window CHECK (to_das >= from_das)
);
CREATE UNIQUE INDEX crop_requirement_unique ON ai.crop_requirement (tenant_id, crop_key, sku_id, lower(btrim(stage)));
SELECT shared.apply_tenant_rls('ai.crop_requirement');
GRANT SELECT, INSERT, UPDATE, DELETE ON ai.crop_requirement TO agro_app;

-- Saved expansion simulations are scenarios of a new kind.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'ai.scenario'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%BUDGET%' LOOP
    EXECUTE format('ALTER TABLE ai.scenario DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE ai.scenario ADD CONSTRAINT scenario_kind_check CHECK (kind IN ('PRODUCT','BUDGET','EXPANSION'));
