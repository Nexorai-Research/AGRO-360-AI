-- 0002 Organisation & catalogue (M03, M04). Composite keys (tenant_id, id) and composite FKs: a row can never reference another tenant's parent.
CREATE TABLE org.branch (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  code       text NOT NULL,
  name       text NOT NULL,
  timezone   text NOT NULL DEFAULT 'Asia/Kolkata',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
CREATE TABLE org.warehouse (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  branch_id  uuid NOT NULL,
  code       text NOT NULL,
  name       text NOT NULL,
  kind       text NOT NULL DEFAULT 'SELLABLE' CHECK (kind IN ('SELLABLE','QUARANTINE','VENDOR_RETURN','IN_TRANSIT','DAMAGED')),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
-- Document numbering (ADR-A9): allocation = UPDATE ... RETURNING inside the commit transaction; the row lock gives gapless numbers.
CREATE TABLE org.document_series (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  branch_id  uuid NOT NULL,
  doc_type   text NOT NULL,
  fy         text NOT NULL,
  prefix     text NOT NULL,
  next_no    bigint NOT NULL DEFAULT 1 CHECK (next_no >= 1),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id, doc_type, fy),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);

CREATE TABLE catalogue.uom (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  code       text NOT NULL,
  name       text NOT NULL,
  "precision" smallint NOT NULL DEFAULT 3 CHECK ("precision" BETWEEN 0 AND 6),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
CREATE TABLE catalogue.sku (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  code            text NOT NULL,
  name            text NOT NULL,
  base_uom_id     uuid NOT NULL,
  batch_tracked   boolean NOT NULL DEFAULT false,
  expiry_tracked  boolean NOT NULL DEFAULT false,
  active          boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, base_uom_id) REFERENCES catalogue.uom (tenant_id, id)
);

SELECT shared.apply_tenant_rls('org.branch');
SELECT shared.apply_tenant_rls('org.warehouse');
SELECT shared.apply_tenant_rls('org.document_series');
SELECT shared.apply_tenant_rls('catalogue.uom');
SELECT shared.apply_tenant_rls('catalogue.sku');
GRANT SELECT, INSERT, UPDATE ON org.branch, org.warehouse, org.document_series, catalogue.uom, catalogue.sku TO agro_app;
