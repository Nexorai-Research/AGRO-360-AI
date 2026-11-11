-- 0044 M04: product bundles (UC-290), data-driven attribute sets (UC-318/319/320), substitution constraints (UC-334), branch-specific price (UC-058).

CREATE TABLE catalogue.bundle_item (
  tenant_id     uuid NOT NULL,
  bundle_sku_id uuid NOT NULL,
  component_sku_id uuid NOT NULL,
  qty           numeric(18,6) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (tenant_id, bundle_sku_id, component_sku_id),
  FOREIGN KEY (tenant_id, bundle_sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, component_sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT bundle_not_self CHECK (bundle_sku_id <> component_sku_id)
);

CREATE TABLE catalogue.attribute_def (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  regulated_type text NOT NULL CHECK (regulated_type IN ('FERTILIZER','PESTICIDE','SEED')),
  code           text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  label          text NOT NULL CHECK (length(btrim(label)) BETWEEN 2 AND 80),
  kind           text NOT NULL CHECK (kind IN ('TEXT','NUMBER','CHOICE')),
  options        text[],
  required       boolean NOT NULL DEFAULT false,
  status         text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, regulated_type, code),
  CONSTRAINT choice_has_options CHECK ((kind = 'CHOICE') = (options IS NOT NULL AND cardinality(options) >= 2))
);
CREATE TABLE catalogue.attribute_value (
  tenant_id uuid NOT NULL,
  sku_id    uuid NOT NULL,
  def_id    uuid NOT NULL,
  value     text NOT NULL CHECK (length(value) BETWEEN 1 AND 200),
  updated_by uuid,
  PRIMARY KEY (tenant_id, sku_id, def_id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, def_id) REFERENCES catalogue.attribute_def (tenant_id, id)
);

CREATE TABLE catalogue.substitute (
  tenant_id     uuid NOT NULL,
  sku_id        uuid NOT NULL,
  substitute_id uuid NOT NULL,
  max_price_diff_pct numeric(6,2) CHECK (max_price_diff_pct IS NULL OR max_price_diff_pct BETWEEN 0 AND 500),
  note          text CHECK (note IS NULL OR length(note) <= 300),
  created_by    uuid,
  PRIMARY KEY (tenant_id, sku_id, substitute_id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, substitute_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT substitute_not_self CHECK (sku_id <> substitute_id)
);

CREATE TABLE catalogue.branch_price (
  tenant_id      uuid NOT NULL,
  sku_id         uuid NOT NULL,
  branch_id      uuid NOT NULL,
  effective_from date NOT NULL,
  price          numeric(19,4) NOT NULL CHECK (price >= 0),
  created_by     uuid,
  PRIMARY KEY (tenant_id, sku_id, branch_id, effective_from),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalogue.bundle_item, catalogue.substitute, catalogue.branch_price TO agro_app;
GRANT SELECT, INSERT, UPDATE ON catalogue.attribute_def TO agro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON catalogue.attribute_value TO agro_app;
SELECT shared.apply_tenant_rls('catalogue.bundle_item');
SELECT shared.apply_tenant_rls('catalogue.attribute_def');
SELECT shared.apply_tenant_rls('catalogue.attribute_value');
SELECT shared.apply_tenant_rls('catalogue.substitute');
SELECT shared.apply_tenant_rls('catalogue.branch_price');
