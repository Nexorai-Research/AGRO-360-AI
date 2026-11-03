-- 0013 M04 Product Catalogue & Pricing: categories, brands/manufacturers, units and conversions, products (SKUs) with history, effective-dated prices and tax mapping, barcodes,
-- composition, regulated flags, product groups, price lists and bulk import. Same rules as earlier migrations: tenant_id on every row, composite keys and composite foreign
-- keys, RLS forced. M04 sits above M03 and below inventory/sales: stock facts (movements, stock on hand) are NOT read here - they arrive through ports (INV-08).
-- Identity of a SKU is immutable, history is append-only, money and quantities are exact decimals, prices and tax mappings are effective-dated and never overwritten.

-- ---- units of measure (UC-051) ---------------------------------------------------------------------------------------------------------
ALTER TABLE catalogue.uom
  ADD COLUMN active boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT uom_code_format CHECK (code ~ '^[A-Z0-9_]{1,12}$'),
  ADD CONSTRAINT uom_name_len CHECK (length(btrim(name)) BETWEEN 1 AND 40);
CREATE UNIQUE INDEX uom_code_ci_key ON catalogue.uom (tenant_id, lower(code));

-- ---- UC-046 category hierarchy (max 4 levels; merged, never deleted while products exist) -------------------------------------------------
CREATE TABLE catalogue.category (
  tenant_id        uuid NOT NULL REFERENCES platform.tenant(id),
  id               uuid NOT NULL,
  parent_id        uuid,
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  level            smallint NOT NULL CHECK (level BETWEEN 1 AND 4),
  sort_order       integer NOT NULL DEFAULT 0,
  default_hsn      text CHECK (default_hsn IS NULL OR default_hsn ~ '^[0-9]{4}([0-9]{2}([0-9]{2})?)?$'),
  default_tax_code text CHECK (default_tax_code IS NULL OR default_tax_code ~ '^[A-Z0-9_]{2,20}$'),
  batch_required   boolean NOT NULL DEFAULT false,
  expiry_required  boolean NOT NULL DEFAULT false,
  regulated_type   text NOT NULL DEFAULT 'NONE' CHECK (regulated_type IN ('NONE','FERTILIZER','PESTICIDE','SEED')),
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','MERGED')),
  merged_into_id   uuid,
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES catalogue.category (tenant_id, id),
  FOREIGN KEY (tenant_id, merged_into_id) REFERENCES catalogue.category (tenant_id, id),
  CONSTRAINT category_merged_target CHECK ((status = 'MERGED') = (merged_into_id IS NOT NULL)),
  -- an expiring product is always a tracked one: expiry dates live on batches
  CONSTRAINT category_expiry_needs_batch CHECK (NOT expiry_required OR batch_required)
);
-- "Name unique among siblings" (case-insensitive), among the live categories.
CREATE UNIQUE INDEX category_sibling_name_key ON catalogue.category (tenant_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name)) WHERE status = 'ACTIVE';
CREATE INDEX category_parent ON catalogue.category (tenant_id, parent_id, sort_order);
-- The level of a category is always its parent's level + 1. Checked at COMMIT so a subtree can be moved in several statements; a cycle can never satisfy it.
CREATE FUNCTION catalogue.category_tree_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE plevel smallint;
BEGIN
  IF NEW.parent_id IS NULL THEN
    IF NEW.level <> 1 THEN RAISE EXCEPTION 'CATEGORY_TREE_INVALID: a top-level category is level 1'; END IF;
  ELSE
    SELECT level INTO plevel FROM catalogue.category WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id;
    IF plevel IS NULL THEN RAISE EXCEPTION 'CATEGORY_TREE_INVALID: parent category not found'; END IF;
    IF NEW.level <> plevel + 1 THEN RAISE EXCEPTION 'CATEGORY_TREE_INVALID: category levels must follow the tree (at most 4 levels, no cycles)'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER category_tree_check AFTER INSERT OR UPDATE OF parent_id, level ON catalogue.category DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION catalogue.category_tree_check();

-- ---- UC-050 brands and manufacturers -----------------------------------------------------------------------------------------------------
CREATE TABLE catalogue.manufacturer (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  registration_no text CHECK (registration_no IS NULL OR length(registration_no) <= 60),
  contact_name    text CHECK (contact_name IS NULL OR length(contact_name) <= 100),
  phone           text CHECK (phone IS NULL OR phone ~ '^[0-9+() -]{6,20}$'),
  email           text CHECK (email IS NULL OR email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  address         text CHECK (address IS NULL OR length(address) <= 500),
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX manufacturer_name_ci ON catalogue.manufacturer (tenant_id, lower(name));
CREATE TABLE catalogue.brand (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL,
  name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  manufacturer_id   uuid,
  marketing_company text CHECK (marketing_company IS NULL OR length(marketing_company) <= 120),
  contact_name      text CHECK (contact_name IS NULL OR length(contact_name) <= 100),
  phone             text CHECK (phone IS NULL OR phone ~ '^[0-9+() -]{6,20}$'),
  registration_no   text CHECK (registration_no IS NULL OR length(registration_no) <= 60),
  status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  version           integer NOT NULL DEFAULT 1,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, manufacturer_id) REFERENCES catalogue.manufacturer (tenant_id, id)
);
CREATE INDEX brand_name_ci ON catalogue.brand (tenant_id, lower(name));

-- ---- UC-052 product groups (the same product in several pack sizes) ---------------------------------------------------------------------
CREATE TABLE catalogue.product_group (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  local_name      text CHECK (local_name IS NULL OR length(local_name) <= 160),
  category_id     uuid,
  brand_id        uuid,
  manufacturer_id uuid,
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  version         integer NOT NULL DEFAULT 1,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES catalogue.category (tenant_id, id),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES catalogue.brand (tenant_id, id),
  FOREIGN KEY (tenant_id, manufacturer_id) REFERENCES catalogue.manufacturer (tenant_id, id)
);
CREATE UNIQUE INDEX product_group_name_ci ON catalogue.product_group (tenant_id, lower(name));

-- ---- UC-047/048/049/052/054/055/056/063 the product (SKU) -------------------------------------------------------------------------------
-- `catalogue.sku` already exists (inventory, sales and finance reference it); it stays THE product row: one SKU = one sellable/stockable pack (D2901 rule 1).
-- The old boolean `active` becomes a column derived from the new lifecycle status, so existing readers keep working.
ALTER TABLE catalogue.sku DROP COLUMN active;
ALTER TABLE catalogue.sku
  ADD COLUMN status                    text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE','ARCHIVED')),
  ADD COLUMN local_name                text CHECK (local_name IS NULL OR length(local_name) <= 160),
  ADD COLUMN category_id               uuid,
  ADD COLUMN brand_id                  uuid,
  ADD COLUMN manufacturer_id           uuid,
  ADD COLUMN group_id                  uuid,
  ADD COLUMN pack_size                 numeric(18,4) CHECK (pack_size IS NULL OR pack_size > 0),
  ADD COLUMN pack_uom_id               uuid,
  ADD COLUMN reorder_level             numeric(18,6) CHECK (reorder_level IS NULL OR reorder_level >= 0),
  ADD COLUMN shelf_life_months         smallint CHECK (shelf_life_months IS NULL OR shelf_life_months BETWEEN 1 AND 240),
  ADD COLUMN sellable                  boolean NOT NULL DEFAULT true,
  ADD COLUMN purchasable               boolean NOT NULL DEFAULT true,
  ADD COLUMN mrp_controlled            boolean NOT NULL DEFAULT true,
  ADD COLUMN regulated_type            text NOT NULL DEFAULT 'NONE' CHECK (regulated_type IN ('NONE','FERTILIZER','PESTICIDE','SEED')),
  ADD COLUMN requires_recommendation   boolean NOT NULL DEFAULT false,
  ADD COLUMN requires_farmer_id        boolean NOT NULL DEFAULT false,
  ADD COLUMN max_qty_per_customer_day  numeric(18,4) CHECK (max_qty_per_customer_day IS NULL OR max_qty_per_customer_day > 0),
  ADD COLUMN sale_blocked              boolean NOT NULL DEFAULT false,
  ADD COLUMN banned                    boolean NOT NULL DEFAULT false,
  ADD COLUMN grade                     text CHECK (grade IS NULL OR length(grade) <= 60),
  ADD COLUMN npk_n                     numeric(5,2) CHECK (npk_n IS NULL OR npk_n BETWEEN 0 AND 100),
  ADD COLUMN npk_p                     numeric(5,2) CHECK (npk_p IS NULL OR npk_p BETWEEN 0 AND 100),
  ADD COLUMN npk_k                     numeric(5,2) CHECK (npk_k IS NULL OR npk_k BETWEEN 0 AND 100),
  ADD COLUMN crop                      text CHECK (crop IS NULL OR length(crop) <= 80),
  ADD COLUMN variety                   text CHECK (variety IS NULL OR length(variety) <= 80),
  ADD COLUMN version                   integer NOT NULL DEFAULT 1,
  ADD COLUMN created_by                uuid,
  ADD COLUMN created_at                timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at                timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN active                    boolean GENERATED ALWAYS AS (status = 'ACTIVE') STORED,
  ADD CONSTRAINT sku_category_fk     FOREIGN KEY (tenant_id, category_id)     REFERENCES catalogue.category (tenant_id, id),
  ADD CONSTRAINT sku_brand_fk        FOREIGN KEY (tenant_id, brand_id)        REFERENCES catalogue.brand (tenant_id, id),
  ADD CONSTRAINT sku_manufacturer_fk FOREIGN KEY (tenant_id, manufacturer_id) REFERENCES catalogue.manufacturer (tenant_id, id),
  ADD CONSTRAINT sku_group_fk        FOREIGN KEY (tenant_id, group_id)        REFERENCES catalogue.product_group (tenant_id, id),
  ADD CONSTRAINT sku_pack_uom_fk     FOREIGN KEY (tenant_id, pack_uom_id)     REFERENCES catalogue.uom (tenant_id, id),
  ADD CONSTRAINT sku_expiry_needs_batch CHECK (NOT expiry_tracked OR batch_tracked),
  ADD CONSTRAINT sku_pack_pair CHECK ((pack_size IS NULL) = (pack_uom_id IS NULL)),
  ADD CONSTRAINT sku_name_len CHECK (length(btrim(name)) BETWEEN 1 AND 160);
-- Codes written by the application are upper-case and unique ignoring case; rows that pre-date M04 are not rewritten.
CREATE UNIQUE INDEX sku_code_ci_key ON catalogue.sku (tenant_id, lower(code));
-- Variants of one group never repeat the same pack (pack size + unit unique per group).
CREATE UNIQUE INDEX sku_group_pack_key ON catalogue.sku (tenant_id, group_id, pack_size, pack_uom_id) WHERE group_id IS NOT NULL AND status <> 'ARCHIVED';
CREATE INDEX sku_category ON catalogue.sku (tenant_id, category_id);
CREATE INDEX sku_brand ON catalogue.sku (tenant_id, brand_id);
CREATE INDEX sku_status ON catalogue.sku (tenant_id, status);
CREATE INDEX sku_name_ci ON catalogue.sku (tenant_id, lower(name));
-- "SKU identity immutable": the code never changes and a SKU is never deleted (archive instead); codes are therefore never reused (D2901 rule 1, 7).
CREATE FUNCTION catalogue.sku_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: a SKU is archived, never deleted'; END IF;
  IF NEW.code IS DISTINCT FROM OLD.code THEN RAISE EXCEPTION 'IMMUTABLE_IDENTIFIER: the SKU code never changes'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sku_guard BEFORE UPDATE OR DELETE ON catalogue.sku FOR EACH ROW EXECUTE FUNCTION catalogue.sku_guard();

-- Automatic SKU codes (UC-047 "creates SKU code automatically if blank") and internal barcodes: counters locked by the UPDATE ... RETURNING that allocates.
CREATE TABLE catalogue.counter (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  name      text NOT NULL CHECK (name IN ('SKU_CODE','BARCODE')),
  next_no   bigint NOT NULL DEFAULT 1 CHECK (next_no >= 1),
  PRIMARY KEY (tenant_id, name)
);

-- ---- UC-048 field-level history -----------------------------------------------------------------------------------------------------------
CREATE TABLE catalogue.sku_history (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  sku_id     uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by uuid,
  action     text NOT NULL CHECK (action IN ('CREATE','UPDATE','ACTIVATE','DEACTIVATE','ARCHIVE','PRICE','TAX','UNIT','COMPOSITION','BARCODE','COMPLIANCE')),
  field      text NOT NULL,
  old_value  text,
  new_value  text,
  sensitive  boolean NOT NULL DEFAULT false,   -- cost fields: masked for readers without inventory.value.view
  reason     text CHECK (reason IS NULL OR length(reason) <= 500),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);
CREATE INDEX sku_history_sku ON catalogue.sku_history (tenant_id, sku_id, changed_at DESC);
CREATE TRIGGER sku_history_immutable BEFORE UPDATE OR DELETE ON catalogue.sku_history FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-048/057 effective-dated prices (append-only; the latest row effective on a date is the price on that date) ---------------------------------
CREATE TABLE catalogue.sku_price (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  sku_id         uuid NOT NULL,
  effective_from date NOT NULL,
  mrp            numeric(19,4) CHECK (mrp IS NULL OR mrp >= 0),
  selling_price  numeric(19,4) NOT NULL CHECK (selling_price >= 0),
  purchase_price numeric(19,4) CHECK (purchase_price IS NULL OR purchase_price >= 0),   -- cost: permission-gated in every read
  reason         text CHECK (reason IS NULL OR length(reason) <= 500),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id)
);
CREATE INDEX sku_price_lookup ON catalogue.sku_price (tenant_id, sku_id, effective_from DESC, created_at DESC);
CREATE FUNCTION catalogue.sku_price_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE controlled boolean;
BEGIN
  SELECT mrp_controlled INTO controlled FROM catalogue.sku WHERE tenant_id = NEW.tenant_id AND id = NEW.sku_id;
  IF controlled AND NEW.mrp IS NOT NULL AND NEW.selling_price > NEW.mrp THEN
    RAISE EXCEPTION 'PRICE_ABOVE_MRP: the selling price % is above the MRP % of an MRP-controlled item', NEW.selling_price, NEW.mrp;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sku_price_guard BEFORE INSERT ON catalogue.sku_price FOR EACH ROW EXECUTE FUNCTION catalogue.sku_price_guard();
CREATE TRIGGER sku_price_immutable BEFORE UPDATE OR DELETE ON catalogue.sku_price FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-053 effective-dated HSN / tax mapping per SKU -------------------------------------------------------------------------------------------
-- hsn_code resolves through M03's HSN map (longest prefix, by document date); tax_code is an optional explicit tax category (e.g. EXEMPT, NIL or a GST slab code)
-- that wins over the HSN map. No rate is stored here: rates live in org.tax_rate and are looked up by document date.
CREATE TABLE catalogue.sku_tax (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  sku_id         uuid NOT NULL,
  effective_from date NOT NULL,
  hsn_code       text CHECK (hsn_code IS NULL OR hsn_code ~ '^[0-9]{4}([0-9]{2}([0-9]{2})?)?$'),
  tax_code       text CHECK (tax_code IS NULL OR tax_code ~ '^[A-Z0-9_]{2,20}$'),
  hsn_confirmed  boolean NOT NULL DEFAULT false,    -- the HSN was not in the franchise HSN library and the user confirmed it explicitly
  reason         text CHECK (reason IS NULL OR length(reason) <= 500),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT sku_tax_something CHECK (hsn_code IS NOT NULL OR tax_code IS NOT NULL)
);
CREATE INDEX sku_tax_lookup ON catalogue.sku_tax (tenant_id, sku_id, effective_from DESC, created_at DESC);
CREATE TRIGGER sku_tax_immutable BEFORE UPDATE OR DELETE ON catalogue.sku_tax FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-051 alternate units with versioned conversion factors ------------------------------------------------------------------------------------
-- factor = how many BASE units one of this unit holds (1 Bag = 50 Kg => 50). Every unit is defined directly against the base unit, so there can be no conversion cycle.
-- A change closes the current version and opens a new one; closed versions are never edited, so history is never rewritten.
CREATE TABLE catalogue.sku_uom (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  sku_id     uuid NOT NULL,
  uom_id     uuid NOT NULL,
  factor     numeric(18,4) NOT NULL CHECK (factor > 0),
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_to   timestamptz,
  created_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, uom_id) REFERENCES catalogue.uom (tenant_id, id)
);
CREATE UNIQUE INDEX sku_uom_current_key ON catalogue.sku_uom (tenant_id, sku_id, uom_id) WHERE valid_to IS NULL;
CREATE FUNCTION catalogue.sku_uom_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: unit conversions are versioned, never deleted'; END IF;
  IF OLD.valid_to IS NOT NULL OR NEW.valid_to IS NULL OR NEW.factor <> OLD.factor OR NEW.uom_id <> OLD.uom_id OR NEW.sku_id <> OLD.sku_id OR NEW.valid_from <> OLD.valid_from THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: a conversion version can only be closed, never edited';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sku_uom_guard BEFORE UPDATE OR DELETE ON catalogue.sku_uom FOR EACH ROW EXECUTE FUNCTION catalogue.sku_uom_guard();

-- ---- UC-059 barcodes ------------------------------------------------------------------------------------------------------------------------
CREATE TABLE catalogue.sku_barcode (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  sku_id     uuid NOT NULL,
  barcode    text NOT NULL CHECK (barcode ~ '^[0-9A-Za-z._-]{4,48}$'),
  kind       text NOT NULL CHECK (kind IN ('EAN13','UPC','INTERNAL','OTHER')),
  is_primary boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  UNIQUE (tenant_id, barcode),                                         -- "barcode unique per franchise"
  CONSTRAINT barcode_ean13_digits CHECK (kind <> 'EAN13' OR barcode ~ '^[0-9]{13}$')
);
CREATE UNIQUE INDEX sku_barcode_primary_key ON catalogue.sku_barcode (tenant_id, sku_id) WHERE is_primary;
CREATE INDEX sku_barcode_sku ON catalogue.sku_barcode (tenant_id, sku_id);

-- ---- UC-054 composition --------------------------------------------------------------------------------------------------------------------
-- The ingredient master is franchise-owned for now; the banned list belongs to Compliance (M11, UC-211) and replaces `banned` when that module exists (M04-OD-07).
CREATE TABLE catalogue.ingredient (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  banned     boolean NOT NULL DEFAULT false,
  ban_reason text CHECK (ban_reason IS NULL OR length(ban_reason) <= 500),
  version    integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT ingredient_ban_reason CHECK (NOT banned OR ban_reason IS NOT NULL)
);
CREATE UNIQUE INDEX ingredient_name_ci ON catalogue.ingredient (tenant_id, lower(name));
CREATE TABLE catalogue.sku_composition (
  tenant_id     uuid NOT NULL,
  sku_id        uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  percentage    numeric(7,4) NOT NULL CHECK (percentage >= 0 AND percentage <= 100),
  formulation   text CHECK (formulation IS NULL OR formulation IN ('EC','WP','SC','SL','WG','DP','GR','FS','OTHER')),
  PRIMARY KEY (tenant_id, sku_id, ingredient_id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, ingredient_id) REFERENCES catalogue.ingredient (tenant_id, id)
);
CREATE INDEX sku_composition_ingredient ON catalogue.sku_composition (tenant_id, ingredient_id);

-- ---- UC-057 price lists --------------------------------------------------------------------------------------------------------------------
-- A list is DRAFT while edited, PUBLISHED when in force (then immutable: lines can never change), ENDED once closed. A change to a published list is a new REVISION of
-- the same code; publishing it closes the previous revision the day before it starts. Which list wins for a customer is decided by the application and documented (ADR 0006).
CREATE TABLE catalogue.price_list (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  code           text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,30}$'),
  revision       integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  kind           text NOT NULL CHECK (kind IN ('RETAIL','WHOLESALE','DEALER','SPECIAL')),
  status         text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','ENDED')),
  effective_from date,
  effective_to   date,
  notes          text CHECK (notes IS NULL OR length(notes) <= 500),
  version        integer NOT NULL DEFAULT 1,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_by   uuid,
  published_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code, revision),
  CONSTRAINT price_list_dates CHECK (effective_to IS NULL OR (effective_from IS NOT NULL AND effective_to >= effective_from)),
  CONSTRAINT price_list_published_dates CHECK (status = 'DRAFT' OR effective_from IS NOT NULL)
);
CREATE TABLE catalogue.price_list_item (
  tenant_id  uuid NOT NULL,
  list_id    uuid NOT NULL,
  sku_id     uuid NOT NULL,
  price      numeric(19,4) CHECK (price IS NULL OR price >= 0),
  adjust_pct numeric(7,4) CHECK (adjust_pct IS NULL OR (adjust_pct > -100 AND adjust_pct <= 1000)),   -- + markup / - discount on the default selling price
  PRIMARY KEY (tenant_id, list_id, sku_id),
  FOREIGN KEY (tenant_id, list_id) REFERENCES catalogue.price_list (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT price_item_one_of CHECK ((price IS NULL) <> (adjust_pct IS NULL))
);
-- Who a list applies to. The customer master (M08) does not exist yet, so `ref_id` carries NO foreign key; it is validated through the CustomerDirectory port when M08 lands.
CREATE TABLE catalogue.price_list_assignment (
  tenant_id uuid NOT NULL,
  list_id   uuid NOT NULL,
  scope     text NOT NULL CHECK (scope IN ('CUSTOMER','CUSTOMER_CATEGORY')),
  ref_id    uuid NOT NULL,
  PRIMARY KEY (tenant_id, list_id, scope, ref_id),
  FOREIGN KEY (tenant_id, list_id) REFERENCES catalogue.price_list (tenant_id, id)
);
CREATE INDEX price_list_assignment_ref ON catalogue.price_list_assignment (tenant_id, scope, ref_id);
CREATE FUNCTION catalogue.price_list_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: only a draft price list can be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'DRAFT' THEN RETURN NEW; END IF;
  -- once published: only closing is possible (effective_to, status ENDED); everything that defines the prices stays fixed
  IF NEW.code <> OLD.code OR NEW.revision <> OLD.revision OR NEW.kind <> OLD.kind OR NEW.name <> OLD.name OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
     OR NEW.status = 'DRAFT' OR OLD.status = 'ENDED' THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: a published price list cannot be edited; publish a new revision';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER price_list_guard BEFORE UPDATE OR DELETE ON catalogue.price_list FOR EACH ROW EXECUTE FUNCTION catalogue.price_list_guard();
CREATE FUNCTION catalogue.price_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; t uuid; l uuid;
BEGIN
  t := coalesce(NEW.tenant_id, OLD.tenant_id);
  l := coalesce(NEW.list_id, OLD.list_id);
  SELECT status INTO st FROM catalogue.price_list WHERE tenant_id = t AND id = l;
  IF st IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: the lines of a published price list never change'; END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER price_item_guard BEFORE INSERT OR UPDATE OR DELETE ON catalogue.price_list_item FOR EACH ROW EXECUTE FUNCTION catalogue.price_item_guard();

-- ---- UC-061 bulk import ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE catalogue.import_job (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  status       text NOT NULL DEFAULT 'VALIDATED' CHECK (status IN ('VALIDATED','COMMITTED')),
  mode         text CHECK (mode IN ('ALL_OR_NOTHING','ROW_WISE')),
  filename     text CHECK (filename IS NULL OR length(filename) <= 200),
  total_rows   integer NOT NULL CHECK (total_rows BETWEEN 0 AND 10000),
  valid_rows   integer NOT NULL DEFAULT 0,
  error_rows   integer NOT NULL DEFAULT 0,
  result       jsonb,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE catalogue.import_job_row (
  tenant_id uuid NOT NULL,
  job_id    uuid NOT NULL,
  row_no    integer NOT NULL CHECK (row_no >= 1),
  data      jsonb NOT NULL,
  errors    jsonb NOT NULL DEFAULT '[]'::jsonb,
  outcome   text NOT NULL CHECK (outcome IN ('CREATE','UPDATE','UNCHANGED','ERROR','CREATED','UPDATED','SKIPPED','FAILED')),
  PRIMARY KEY (tenant_id, job_id, row_no),
  FOREIGN KEY (tenant_id, job_id) REFERENCES catalogue.import_job (tenant_id, id)
);

SELECT shared.apply_tenant_rls('catalogue.category');
SELECT shared.apply_tenant_rls('catalogue.manufacturer');
SELECT shared.apply_tenant_rls('catalogue.brand');
SELECT shared.apply_tenant_rls('catalogue.product_group');
SELECT shared.apply_tenant_rls('catalogue.counter');
SELECT shared.apply_tenant_rls('catalogue.sku_history');
SELECT shared.apply_tenant_rls('catalogue.sku_price');
SELECT shared.apply_tenant_rls('catalogue.sku_tax');
SELECT shared.apply_tenant_rls('catalogue.sku_uom');
SELECT shared.apply_tenant_rls('catalogue.sku_barcode');
SELECT shared.apply_tenant_rls('catalogue.ingredient');
SELECT shared.apply_tenant_rls('catalogue.sku_composition');
SELECT shared.apply_tenant_rls('catalogue.price_list');
SELECT shared.apply_tenant_rls('catalogue.price_list_item');
SELECT shared.apply_tenant_rls('catalogue.price_list_assignment');
SELECT shared.apply_tenant_rls('catalogue.import_job');
SELECT shared.apply_tenant_rls('catalogue.import_job_row');
GRANT SELECT, INSERT, UPDATE ON catalogue.manufacturer, catalogue.brand, catalogue.product_group, catalogue.counter, catalogue.ingredient, catalogue.import_job TO agro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON catalogue.category, catalogue.price_list, catalogue.price_list_item TO agro_app;
GRANT SELECT, INSERT, UPDATE ON catalogue.sku_uom TO agro_app;
GRANT SELECT, INSERT, DELETE ON catalogue.sku_barcode, catalogue.sku_composition, catalogue.price_list_assignment TO agro_app;
GRANT SELECT, INSERT ON catalogue.sku_history, catalogue.sku_price, catalogue.sku_tax, catalogue.import_job_row TO agro_app;
GRANT UPDATE ON catalogue.import_job_row TO agro_app;

-- ---- permissions (catalogue) + grants to the system roles of existing franchises ----------------------------------------------------------------------
INSERT INTO identity.permission (code, module, description) VALUES
  ('product.view',            'catalogue', 'View products, categories, brands, units and price lists'),
  ('product.create',          'catalogue', 'Create products and variants (UC-047, UC-052)'),
  ('product.update',          'catalogue', 'Edit products, composition and tracking settings (UC-048, UC-054..056)'),
  ('product.deactivate',      'catalogue', 'Deactivate, archive and reactivate products (UC-049)'),
  ('product.category.manage', 'catalogue', 'Maintain the category tree (UC-046)'),
  ('product.brand.manage',    'catalogue', 'Maintain brands and manufacturers (UC-050)'),
  ('product.uom.manage',      'catalogue', 'Maintain units of measure and conversions (UC-051)'),
  ('product.tax.manage',      'catalogue', 'Map HSN and tax category, including bulk updates (UC-053)'),
  ('product.barcode',         'catalogue', 'Generate barcodes and print labels (UC-059)'),
  ('product.import',          'catalogue', 'Bulk import products (UC-061)'),
  ('product.export',          'catalogue', 'Bulk export products (UC-062)'),
  ('product.regulated',       'catalogue', 'Set regulated and restricted product flags and the banned-ingredient list (UC-063)'),
  ('pricing.manage',          'catalogue', 'Maintain price lists and scheduled prices (UC-057)'),
  ('inventory.value.view',    'inventory', 'See cost prices and stock value (cost fields are hidden without it)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','product.view'),('franchise_admin','product.create'),('franchise_admin','product.update'),('franchise_admin','product.deactivate'),
    ('franchise_admin','product.category.manage'),('franchise_admin','product.brand.manage'),('franchise_admin','product.uom.manage'),('franchise_admin','product.tax.manage'),
    ('franchise_admin','product.barcode'),('franchise_admin','product.import'),('franchise_admin','product.export'),('franchise_admin','product.regulated'),
    ('franchise_admin','pricing.manage'),('franchise_admin','inventory.value.view'),
    ('inventory_keeper','product.view'),('inventory_keeper','product.create'),('inventory_keeper','product.update'),('inventory_keeper','product.category.manage'),
    ('inventory_keeper','product.brand.manage'),('inventory_keeper','product.uom.manage'),('inventory_keeper','product.barcode'),('inventory_keeper','product.import'),
    ('inventory_keeper','product.export'),
    ('accountant','product.view'),('accountant','product.tax.manage'),('accountant','inventory.value.view'),
    ('branch_manager','product.view'),('cashier','product.view'),('purchase_officer','product.view'),('hr_manager','product.view'),('field_officer','product.view'),
    ('auditor','product.view')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
