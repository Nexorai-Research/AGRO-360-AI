-- 0046 M07: advance receipt against a booking (UC-124), promotional schemes (UC-115). Subsidized sale record (UC-130), cross-sell (UC-140) and the closed-day return block (UC-132) need no table.

-- UC-124: an advance is an ordinary M09 receipt kept on the customer's account; this table ties it to the booking. On conversion it is allocated to the invoice's receivable.
CREATE TABLE sales.order_advance (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  order_id    uuid NOT NULL,
  receipt_id  uuid NOT NULL,
  amount      numeric(19,2) NOT NULL CHECK (amount > 0),
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, receipt_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES sales.sales_document (tenant_id, id)
);
CREATE INDEX order_advance_order ON sales.order_advance (tenant_id, order_id);

-- UC-115: a scheme gives a percent or a rupee amount off a product when the quantity reaches a minimum, within dates. DRAFT -> ACTIVE by a DIFFERENT person -> ENDED.
CREATE TABLE sales.promotion (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  code         text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,30}$'),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  sku_id       uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('PERCENT_OFF','AMOUNT_OFF')),
  value        numeric(19,4) NOT NULL CHECK (value > 0),
  min_qty      numeric(18,6) NOT NULL DEFAULT 1 CHECK (min_qty > 0),
  valid_from   date NOT NULL,
  valid_to     date NOT NULL,
  status       text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ACTIVE','ENDED')),
  created_by   uuid NOT NULL,
  approved_by  uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  CONSTRAINT promo_dates CHECK (valid_to >= valid_from),
  CONSTRAINT promo_pct CHECK (kind <> 'PERCENT_OFF' OR value <= 100),
  CONSTRAINT promo_maker_checker CHECK (approved_by IS NULL OR approved_by <> created_by),
  CONSTRAINT promo_active_approved CHECK (status = 'DRAFT' OR approved_by IS NOT NULL)
);
GRANT SELECT, INSERT, UPDATE ON sales.order_advance, sales.promotion TO agro_app;
SELECT shared.apply_tenant_rls('sales.order_advance');
SELECT shared.apply_tenant_rls('sales.promotion');
