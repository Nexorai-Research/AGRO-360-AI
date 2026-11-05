-- 0019 M08 Customer, Farmer & Crop Planning, slice 1: permissions for the whole module, village + territory master and field-officer assignment (UC-157, UC-158),
-- farms and plots (UC-142, UC-337, UC-338), crop master, crop plans / cycles with stage history (UC-143, UC-339), seasonal purchase plans (UC-341), and the crop-linked credit
-- term of M09 (UC-162) that needed a crop plan. Same rules as earlier migrations: tenant_id on every row, composite keys, RLS forced, history tables append-only.

-- ---- permissions (the whole module; later slices use them) ---------------------------------------------------------------------------------------
-- V1 codes follow UC-141..160. V2 use cases that extend a V1 use case (UC-337/338 -> UC-142, UC-339 -> UC-143, UC-344 -> UC-150/151, UC-346 -> UC-147, UC-348 -> UC-152,
-- UC-350 -> UC-156) are implemented once under the V1 code (ADR-A12); V2-only use cases keep their own codes (crm.*, agri.*).
INSERT INTO identity.permission (code, module, description) VALUES
  ('customer.farm',              'customer', 'Maintain farms, plots and land details of a customer (UC-142, UC-337, UC-338)'),
  ('customer.crop',              'customer', 'Maintain crop plans and crop cycles of a customer (UC-143, UC-339)'),
  ('customer.kyc',               'customer', 'Upload KYC documents of a customer (UC-146)'),
  ('customer.kyc.view',          'customer', 'View and download KYC documents; every view is logged (UC-146)'),
  ('customer.interaction',       'customer', 'Log calls, visits and advice, and their follow-up tasks (UC-149)'),
  ('customer.complaint',         'customer', 'Record customer complaints and feedback (UC-150, UC-344)'),
  ('customer.complaint.resolve', 'customer', 'Work and resolve complaints (UC-151, UC-344)'),
  ('customer.group',             'customer', 'Manage farmer groups, FPOs and cooperative accounts (UC-152, UC-348)'),
  ('customer.import',            'customer', 'Bulk import customers with opening dues (UC-153)'),
  ('customer.merge',             'customer', 'Review duplicates, merge and undo a merge (UC-154)'),
  ('customer.segment',           'customer', 'Build and view rule-based customer segments and cohorts (UC-156, UC-350)'),
  ('customer.privacy',           'customer', 'Process data erasure and anonymisation requests (UC-160)'),
  ('territory.manage',           'customer', 'Maintain villages and territories (UC-157)'),
  ('territory.assign',           'customer', 'Assign field officers to territories (UC-158)'),
  ('crm.household.manage',       'customer', 'Maintain farmer households and contact relationships (UC-336)'),
  ('crm.plan.manage',            'customer', 'Maintain seasonal purchase plans (UC-341)'),
  ('crm.service.manage',         'customer', 'Log agronomist advice and service cases (UC-342)'),
  ('crm.booking.manage',         'customer', 'Manage expert consultation bookings and their service types (UC-343)'),
  ('crm.loyalty.manage',         'customer', 'Define loyalty tiers and review tier migration (UC-345)'),
  ('agri.application.record',    'customer', 'Record crop input applications (UC-340)'),
  ('privacy.consent.manage',     'customer', 'Maintain consent purposes and wording versions (UC-346)'),
  ('crm.preferences.manage',     'customer', 'Maintain customer communication preferences (UC-347)'),
  ('crm.greeting.manage',        'customer', 'Configure occasion greetings (UC-155)'),
  ('crm.calendar.manage',        'customer', 'Maintain the local agricultural event calendar (UC-G01)'),
  ('agri.reference.manage',      'customer', 'Review and maintain crop, variety and stage reference data (D3001)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','customer.farm'),('franchise_admin','customer.crop'),('franchise_admin','customer.kyc'),('franchise_admin','customer.kyc.view'),
    ('franchise_admin','customer.interaction'),('franchise_admin','customer.complaint'),('franchise_admin','customer.complaint.resolve'),('franchise_admin','customer.group'),
    ('franchise_admin','customer.import'),('franchise_admin','customer.merge'),('franchise_admin','customer.segment'),('franchise_admin','customer.privacy'),
    ('franchise_admin','territory.manage'),('franchise_admin','territory.assign'),('franchise_admin','crm.household.manage'),('franchise_admin','crm.plan.manage'),
    ('franchise_admin','crm.service.manage'),('franchise_admin','crm.booking.manage'),('franchise_admin','crm.loyalty.manage'),('franchise_admin','agri.application.record'),
    ('franchise_admin','privacy.consent.manage'),('franchise_admin','crm.preferences.manage'),('franchise_admin','crm.greeting.manage'),('franchise_admin','crm.calendar.manage'),('franchise_admin','agri.reference.manage'),
    ('branch_manager','customer.farm'),('branch_manager','customer.crop'),('branch_manager','customer.kyc'),('branch_manager','customer.kyc.view'),
    ('branch_manager','customer.interaction'),('branch_manager','customer.complaint'),('branch_manager','customer.complaint.resolve'),('branch_manager','customer.group'),
    ('branch_manager','customer.merge'),('branch_manager','customer.segment'),('branch_manager','territory.assign'),('branch_manager','crm.household.manage'),
    ('branch_manager','crm.plan.manage'),('branch_manager','crm.service.manage'),('branch_manager','crm.booking.manage'),('branch_manager','agri.application.record'),
    ('branch_manager','crm.preferences.manage'),
    ('cashier','customer.farm'),('cashier','customer.crop'),('cashier','customer.interaction'),('cashier','customer.complaint'),('cashier','crm.preferences.manage'),
    ('field_officer','customer.farm'),('field_officer','customer.crop'),('field_officer','customer.interaction'),('field_officer','customer.consent'),
    ('field_officer','crm.household.manage'),('field_officer','crm.plan.manage'),('field_officer','crm.service.manage'),('field_officer','agri.application.record'),
    ('field_officer','crm.preferences.manage')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;

-- ---- UC-157 village master and territories -----------------------------------------------------------------------------------------------------
CREATE TABLE customer.village (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  state_code text NOT NULL CHECK (state_code ~ '^[0-9]{2}$'),
  district   text NOT NULL CHECK (length(btrim(district)) BETWEEN 2 AND 80),
  taluka     text NOT NULL CHECK (length(btrim(taluka)) BETWEEN 2 AND 80),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  pin        text CHECK (pin IS NULL OR pin ~ '^[0-9]{6}$'),
  status     text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  version    integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
-- No duplicate village in the same taluka (UC-157 validation), whatever the spelling case.
CREATE UNIQUE INDEX village_unique ON customer.village (tenant_id, state_code, lower(btrim(district)), lower(btrim(taluka)), lower(btrim(name)));
CREATE INDEX village_name ON customer.village (tenant_id, lower(name));

CREATE TABLE customer.territory (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  name_key   text NOT NULL,
  status     text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  version    integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name_key)
);
-- A village belongs to at most one territory, so "customers of an officer" is unambiguous.
CREATE TABLE customer.territory_village (
  tenant_id    uuid NOT NULL,
  territory_id uuid NOT NULL,
  village_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, village_id),
  FOREIGN KEY (tenant_id, territory_id) REFERENCES customer.territory (tenant_id, id),
  FOREIGN KEY (tenant_id, village_id) REFERENCES customer.village (tenant_id, id)
);
-- UC-158: reassignment keeps history. An open row has no assigned_to.
CREATE TABLE customer.territory_assignment (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  territory_id  uuid NOT NULL,
  user_id       uuid NOT NULL,
  assigned_from timestamptz NOT NULL DEFAULT now(),
  assigned_to   timestamptz,
  assigned_by   uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, territory_id) REFERENCES customer.territory (tenant_id, id)
);
CREATE UNIQUE INDEX territory_assignment_open ON customer.territory_assignment (tenant_id, territory_id, user_id) WHERE assigned_to IS NULL;
CREATE INDEX territory_assignment_user ON customer.territory_assignment (tenant_id, user_id) WHERE assigned_to IS NULL;

-- Customers can point at the village master (UC-157 acceptance: the customer form uses this master); the free-text fields stay as the printed address.
ALTER TABLE customer.customer ADD COLUMN village_id uuid;
ALTER TABLE customer.customer ADD CONSTRAINT customer_village_fk FOREIGN KEY (tenant_id, village_id) REFERENCES customer.village (tenant_id, id);
CREATE INDEX customer_village_id ON customer.customer (tenant_id, village_id) WHERE village_id IS NOT NULL;

-- ---- UC-142 / UC-337 / UC-338 farms and plots ---------------------------------------------------------------------------------------------------
CREATE TABLE customer.farm (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  customer_id uuid NOT NULL,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  ownership   text NOT NULL DEFAULT 'OWNED' CHECK (ownership IN ('OWNED','LEASED','SHARED')),
  area_acres  numeric(14,4) CHECK (area_acres IS NULL OR area_acres > 0),
  village_id  uuid,
  status      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, village_id) REFERENCES customer.village (tenant_id, id)
);
CREATE INDEX farm_customer ON customer.farm (tenant_id, customer_id);

-- Area is stored in acres (base unit, UC-142) together with the value and unit that were typed. The survey number is stored MASKED only; geo is rounded to 2 decimals
-- (about 1 km, "village centroid by default") and only kept when the farmer's consent was recorded (D3001 rule 3).
CREATE TABLE customer.plot (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL,
  customer_id       uuid NOT NULL,
  farm_id           uuid NOT NULL,
  name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  area_value        numeric(14,4) NOT NULL CHECK (area_value > 0),
  area_unit         text NOT NULL CHECK (area_unit IN ('ACRE','HECTARE','GUNTHA')),
  area_acres        numeric(14,4) NOT NULL CHECK (area_acres > 0),
  soil_type         text CHECK (soil_type IS NULL OR soil_type IN ('ALLUVIAL','BLACK','RED','LATERITE','SANDY','LOAMY','CLAY','OTHER')),
  irrigation_source text CHECK (irrigation_source IS NULL OR irrigation_source IN ('RAINFED','WELL','BOREWELL','CANAL','DRIP','SPRINKLER','RIVER_TANK','OTHER')),
  survey_no_masked  text CHECK (survey_no_masked IS NULL OR length(survey_no_masked) <= 40),
  ownership         text NOT NULL DEFAULT 'OWNED' CHECK (ownership IN ('OWNED','LEASED')),
  geo_lat           numeric(5,2) CHECK (geo_lat IS NULL OR geo_lat BETWEEN -90 AND 90),
  geo_lng           numeric(6,2) CHECK (geo_lng IS NULL OR geo_lng BETWEEN -180 AND 180),
  geo_consent       boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  version           integer NOT NULL DEFAULT 1,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, farm_id) REFERENCES customer.farm (tenant_id, id),
  CONSTRAINT plot_geo_needs_consent CHECK ((geo_lat IS NULL AND geo_lng IS NULL) OR geo_consent),
  CONSTRAINT plot_geo_pair CHECK ((geo_lat IS NULL) = (geo_lng IS NULL))
);
CREATE INDEX plot_customer ON customer.plot (tenant_id, customer_id);
CREATE INDEX plot_farm ON customer.plot (tenant_id, farm_id);

-- ---- crop master (D3001): crops, varieties and stage definitions --------------------------------------------------------------------------------
-- Reference data has a source and a review state; entries that nobody has reviewed are marked so (D3001 rule 5). Franchises can add crops locally (UC-143 alternative).
CREATE TABLE customer.crop (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 60),
  name_key      text NOT NULL,
  duration_days integer NOT NULL CHECK (duration_days BETWEEN 1 AND 730),
  seasons       text[] NOT NULL DEFAULT '{}' CHECK (seasons <@ ARRAY['KHARIF','RABI','ZAID','PERENNIAL']),
  is_local      boolean NOT NULL DEFAULT false,
  source        text NOT NULL CHECK (length(btrim(source)) BETWEEN 2 AND 200),
  reviewed_at   date,
  reviewed_by   uuid,
  status        text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  version       integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name_key)
);
CREATE TABLE customer.crop_variety (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  crop_id       uuid NOT NULL,
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  name_key      text NOT NULL,
  duration_days integer CHECK (duration_days IS NULL OR duration_days BETWEEN 1 AND 730),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, crop_id, name_key),
  FOREIGN KEY (tenant_id, crop_id) REFERENCES customer.crop (tenant_id, id)
);
-- Stage names come from the crop master, not free text (D3001 rule 2): a stage starts `from_day` days after sowing.
CREATE TABLE customer.crop_stage (
  tenant_id uuid NOT NULL,
  crop_id   uuid NOT NULL,
  seq       smallint NOT NULL CHECK (seq BETWEEN 1 AND 20),
  name      text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 40),
  from_day  integer NOT NULL CHECK (from_day >= 0),
  PRIMARY KEY (tenant_id, crop_id, seq),
  FOREIGN KEY (tenant_id, crop_id) REFERENCES customer.crop (tenant_id, id)
);

-- ---- UC-143 / UC-339 crop plan = crop cycle of one plot (or of the farmer when no plot is named) ---------------------------------------------------
CREATE TABLE customer.crop_plan (
  tenant_id             uuid NOT NULL REFERENCES platform.tenant(id),
  id                    uuid NOT NULL,
  customer_id           uuid NOT NULL,
  season                text NOT NULL CHECK (season IN ('KHARIF','RABI','ZAID','PERENNIAL')),
  season_year           integer NOT NULL CHECK (season_year BETWEEN 2000 AND 2100),
  crop_id               uuid NOT NULL,
  variety_id            uuid,
  plot_id               uuid,
  area_acres            numeric(14,4) NOT NULL CHECK (area_acres > 0),
  sowing_date           date NOT NULL,
  expected_harvest_date date NOT NULL,
  actual_harvest_date   date,
  yield_qty             numeric(14,3) CHECK (yield_qty IS NULL OR yield_qty >= 0),
  yield_unit            text CHECK (yield_unit IS NULL OR length(yield_unit) <= 20),
  status                text NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','SOWN','GROWING','HARVESTED','ABANDONED')),
  intercrop             boolean NOT NULL DEFAULT false,
  notes                 text CHECK (notes IS NULL OR length(notes) <= 500),
  version               integer NOT NULL DEFAULT 1,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, crop_id) REFERENCES customer.crop (tenant_id, id),
  FOREIGN KEY (tenant_id, variety_id) REFERENCES customer.crop_variety (tenant_id, id),
  FOREIGN KEY (tenant_id, plot_id) REFERENCES customer.plot (tenant_id, id),
  CONSTRAINT crop_plan_dates CHECK (expected_harvest_date >= sowing_date),
  CONSTRAINT crop_plan_harvest_has_date CHECK (status <> 'HARVESTED' OR actual_harvest_date IS NOT NULL)
);
CREATE INDEX crop_plan_customer ON customer.crop_plan (tenant_id, customer_id, season_year DESC);
CREATE INDEX crop_plan_plot ON customer.crop_plan (tenant_id, plot_id) WHERE plot_id IS NOT NULL;
CREATE INDEX crop_plan_harvest ON customer.crop_plan (tenant_id, customer_id, expected_harvest_date) WHERE status IN ('PLANNED','SOWN','GROWING');

-- History of status moves and observed stages. Append-only: a correction is a new row (D3001 rule 2).
CREATE TABLE customer.crop_plan_log (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  plan_id     uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('STATUS','STAGE','NOTE')),
  from_status text,
  to_status   text,
  stage       text,
  observed_on date NOT NULL,
  note        text CHECK (note IS NULL OR length(note) <= 500),
  recorded_by uuid,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES customer.crop_plan (tenant_id, id)
);
CREATE INDEX crop_plan_log_plan ON customer.crop_plan_log (tenant_id, plan_id, recorded_at);
CREATE TRIGGER crop_plan_log_immutable BEFORE UPDATE OR DELETE ON customer.crop_plan_log FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-341 seasonal purchase plan: non-binding, fed into reminders and demand estimates -------------------------------------------------------------
CREATE TABLE customer.purchase_plan (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  customer_id  uuid NOT NULL,
  season       text NOT NULL CHECK (season IN ('KHARIF','RABI','ZAID','PERENNIAL')),
  season_year  integer NOT NULL CHECK (season_year BETWEEN 2000 AND 2100),
  status       text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','CONFIRMED','CLOSED')),
  notes        text CHECK (notes IS NULL OR length(notes) <= 500),
  version      integer NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX purchase_plan_customer ON customer.purchase_plan (tenant_id, customer_id, season_year DESC);
CREATE TABLE customer.purchase_plan_line (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  plan_id     uuid NOT NULL,
  sku_id      uuid,
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 120),
  qty         numeric(14,3) NOT NULL CHECK (qty > 0),
  needed_by   date,
  confirmed   boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES customer.purchase_plan (tenant_id, id)
);
CREATE INDEX purchase_plan_line_plan ON customer.purchase_plan_line (tenant_id, plan_id);

-- ---- M09 UC-162 crop-linked credit term: due = expected harvest of the customer's current crop + N days -------------------------------------------
ALTER TABLE credit.term DROP CONSTRAINT term_kind_check;
ALTER TABLE credit.term DROP CONSTRAINT term_shape;
ALTER TABLE credit.term
  ADD CONSTRAINT term_kind_check CHECK (kind IN ('NET_DAYS','FIXED_DATE','CROP_HARVEST')),
  ADD CONSTRAINT term_shape CHECK ((kind = 'NET_DAYS' AND days IS NOT NULL AND fixed_month IS NULL AND fixed_day IS NULL)
                                OR (kind = 'FIXED_DATE' AND fixed_month IS NOT NULL AND fixed_day IS NOT NULL AND days IS NULL)
                                OR (kind = 'CROP_HARVEST' AND days IS NOT NULL AND fixed_month IS NULL AND fixed_day IS NULL));
-- `days` of a CROP_HARVEST term is the grace after harvest. When the customer has no crop plan the term falls back to the franchise default days (credit.default_days).


-- Starter crop master. The durations are rounded, generally cited figures and the four stage names are generic; NOTHING here has been reviewed by an agronomist, so every
-- row is stored with reviewed_at NULL and a source that says so (D3001 rule 5, open decision D3001-OD-01). A franchise reviews, corrects or replaces them.
CREATE FUNCTION customer.seed_starter_crops(t uuid) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  c record;
  cid uuid;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('Cotton', 170, ARRAY['KHARIF']), ('Soybean', 100, ARRAY['KHARIF']), ('Maize', 110, ARRAY['KHARIF','RABI']), ('Paddy (Rice)', 120, ARRAY['KHARIF']),
    ('Tur (Pigeon pea)', 160, ARRAY['KHARIF']), ('Wheat', 120, ARRAY['RABI']), ('Gram (Chickpea)', 105, ARRAY['RABI']), ('Jowar (Sorghum)', 110, ARRAY['KHARIF','RABI']),
    ('Onion', 120, ARRAY['KHARIF','RABI']), ('Tomato', 110, ARRAY['KHARIF','RABI','ZAID']), ('Groundnut', 110, ARRAY['KHARIF','ZAID']),
    ('Sugarcane', 365, ARRAY['PERENNIAL']), ('Banana', 365, ARRAY['PERENNIAL'])
  ) AS x(name, days, seasons) LOOP
    INSERT INTO customer.crop (tenant_id, id, name, name_key, duration_days, seasons, source)
    VALUES (t, gen_random_uuid(), c.name, lower(btrim(c.name)), c.days, c.seasons, 'AGRO 360 starter list: approximate duration, not reviewed by an agronomist')
    ON CONFLICT (tenant_id, name_key) DO NOTHING;
    SELECT id INTO cid FROM customer.crop WHERE tenant_id = t AND name_key = lower(btrim(c.name));
    IF NOT EXISTS (SELECT 1 FROM customer.crop_stage WHERE tenant_id = t AND crop_id = cid) THEN
      INSERT INTO customer.crop_stage (tenant_id, crop_id, seq, name, from_day) VALUES
        (t, cid, 1, 'Germination and establishment', 0),
        (t, cid, 2, 'Vegetative growth', (c.days * 25 / 100)),
        (t, cid, 3, 'Flowering and fruiting', (c.days * 55 / 100)),
        (t, cid, 4, 'Maturity and harvest', (c.days * 85 / 100));
    END IF;
  END LOOP;
END $fn$;
GRANT EXECUTE ON FUNCTION customer.seed_starter_crops(uuid) TO agro_app;

SELECT shared.apply_tenant_rls('customer.village');
SELECT shared.apply_tenant_rls('customer.territory');
SELECT shared.apply_tenant_rls('customer.territory_village');
SELECT shared.apply_tenant_rls('customer.territory_assignment');
SELECT shared.apply_tenant_rls('customer.farm');
SELECT shared.apply_tenant_rls('customer.plot');
SELECT shared.apply_tenant_rls('customer.crop');
SELECT shared.apply_tenant_rls('customer.crop_variety');
SELECT shared.apply_tenant_rls('customer.crop_stage');
SELECT shared.apply_tenant_rls('customer.crop_plan');
SELECT shared.apply_tenant_rls('customer.crop_plan_log');
SELECT shared.apply_tenant_rls('customer.purchase_plan');
SELECT shared.apply_tenant_rls('customer.purchase_plan_line');
GRANT SELECT, INSERT, UPDATE ON customer.village, customer.territory, customer.territory_assignment, customer.farm, customer.plot, customer.crop, customer.crop_variety,
  customer.crop_plan, customer.purchase_plan TO agro_app;
GRANT SELECT, INSERT, DELETE ON customer.territory_village, customer.crop_stage TO agro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON customer.purchase_plan_line TO agro_app;
GRANT SELECT, INSERT ON customer.crop_plan_log TO agro_app;

-- Backfill: every existing franchise gets the starter list (the migration runs as the table owner, so row security does not hide the other tenants).
SELECT customer.seed_starter_crops(id) FROM platform.tenant;
