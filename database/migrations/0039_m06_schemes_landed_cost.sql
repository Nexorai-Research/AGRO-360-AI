-- 0039 M06 company schemes and claims (UC-106) and landed cost allocation (UC-107 / UC-305).
-- A scheme is a supplier's offer for a product over a period: buy a minimum quantity, get free quantity (once, or for every full multiple). What the franchise is entitled to is computed
-- from posted receipts; what was received free is the free quantity on those receipts; a shortfall can be claimed from the supplier and followed to settlement.
-- A landed cost adds freight / loading / other charges to the cost of a received GRN: allocated to the lines by VALUE, QTY or a supplied WEIGHT, then applied by a DIFFERENT person.
-- Costing is weighted average only: the part still in stock is capitalised into the batch cost (stock ledger pair that nets to zero quantity), the part already sold goes to cost of goods sold.

CREATE TABLE procurement.supplier_scheme (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  code         text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  supplier_id  uuid NOT NULL,
  sku_id       uuid NOT NULL,
  valid_from   date NOT NULL,
  valid_to     date NOT NULL,
  repeating    boolean NOT NULL DEFAULT false,   -- free quantity for every full multiple of the slab, not once
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT scheme_period CHECK (valid_to >= valid_from)
);
CREATE TABLE procurement.scheme_slab (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  scheme_id   uuid NOT NULL,
  min_qty     numeric(18,6) NOT NULL CHECK (min_qty > 0),
  free_qty    numeric(18,6) NOT NULL CHECK (free_qty > 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, scheme_id, min_qty),
  FOREIGN KEY (tenant_id, scheme_id) REFERENCES procurement.supplier_scheme (tenant_id, id)
);
CREATE TABLE procurement.scheme_claim (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  number         text NOT NULL,
  scheme_id      uuid NOT NULL,
  supplier_id    uuid NOT NULL,
  sku_id         uuid NOT NULL,
  claim_qty      numeric(18,6) NOT NULL CHECK (claim_qty > 0),
  unit_value     numeric(19,6) NOT NULL DEFAULT 0 CHECK (unit_value >= 0),   -- the latest purchase cost, to put a figure on the claim
  status         text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','SETTLED','REJECTED')),
  note           text CHECK (note IS NULL OR length(note) <= 500),
  raised_by      uuid NOT NULL,
  raised_at      timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid,
  decided_at     timestamptz,
  decision_note  text,
  settled_qty    numeric(18,6) CHECK (settled_qty IS NULL OR settled_qty >= 0),
  version        integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, scheme_id) REFERENCES procurement.supplier_scheme (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES procurement.supplier (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT claim_decision_note CHECK (status = 'OPEN' OR (decision_note IS NOT NULL AND length(decision_note) >= 3)),
  CONSTRAINT claim_settled_qty CHECK ((status = 'SETTLED') = (settled_qty IS NOT NULL))
);
CREATE INDEX scheme_claim_scheme ON procurement.scheme_claim (tenant_id, scheme_id, status);

CREATE TABLE procurement.landed_cost (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  number        text NOT NULL,
  grn_id        uuid NOT NULL,
  branch_id     uuid NOT NULL,
  method        text NOT NULL CHECK (method IN ('VALUE','QTY','WEIGHT')),
  status        text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPLIED','CANCELLED')),
  total         numeric(19,4) NOT NULL CHECK (total > 0),
  capitalised   numeric(19,4),
  expensed      numeric(19,4),
  journal_id    uuid,
  note          text CHECK (note IS NULL OR length(note) <= 500),
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  applied_by    uuid,
  applied_at    timestamptz,
  version       integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, grn_id) REFERENCES procurement.grn (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  CONSTRAINT landed_cost_maker_checker CHECK (applied_by IS NULL OR applied_by <> created_by),
  CONSTRAINT landed_cost_applied CHECK ((status = 'APPLIED') = (applied_by IS NOT NULL))
);
CREATE INDEX landed_cost_grn ON procurement.landed_cost (tenant_id, grn_id);
CREATE TABLE procurement.landed_cost_charge (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  landed_cost_id   uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('FREIGHT','LOADING','UNLOADING','INSURANCE','CUSTOMS','OTHER')),
  amount           numeric(19,4) NOT NULL CHECK (amount > 0),
  note             text CHECK (note IS NULL OR length(note) <= 200),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, landed_cost_id) REFERENCES procurement.landed_cost (tenant_id, id)
);
CREATE TABLE procurement.landed_cost_line (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  landed_cost_id   uuid NOT NULL,
  grn_line_id      uuid NOT NULL,
  weight           numeric(18,6) CHECK (weight IS NULL OR weight > 0),
  allocated        numeric(19,4) NOT NULL CHECK (allocated >= 0),
  capitalised      numeric(19,4),
  expensed         numeric(19,4),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, landed_cost_id, grn_line_id),
  FOREIGN KEY (tenant_id, landed_cost_id) REFERENCES procurement.landed_cost (tenant_id, id),
  FOREIGN KEY (tenant_id, grn_line_id) REFERENCES procurement.grn_line (tenant_id, id)
);

GRANT SELECT, INSERT, UPDATE ON procurement.supplier_scheme, procurement.scheme_claim, procurement.landed_cost, procurement.landed_cost_line TO agro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON procurement.scheme_slab, procurement.landed_cost_charge TO agro_app;
SELECT shared.apply_tenant_rls('procurement.supplier_scheme');
SELECT shared.apply_tenant_rls('procurement.scheme_slab');
SELECT shared.apply_tenant_rls('procurement.scheme_claim');
SELECT shared.apply_tenant_rls('procurement.landed_cost');
SELECT shared.apply_tenant_rls('procurement.landed_cost_charge');
SELECT shared.apply_tenant_rls('procurement.landed_cost_line');
