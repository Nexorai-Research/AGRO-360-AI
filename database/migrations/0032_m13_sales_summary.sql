-- 0032 M13 sales projection (D2906 section 2: reports read projections, rebuilt from the source, tenant scoped, disposable). Design record: docs/adr/0017-m13-reports-slice-2.md.
-- The plain views of 0031 scan every invoice line of the period; on 1,000,000 lines the owner dashboard took 21 s. These two tables hold the per-day totals of CLOSED days (before today);
-- today is always read live. They are rebuilt by reporting.refresh_sales_day(from, to) - the report code calls it for the days that are missing or whose source changed (a bill finalized or
-- cancelled after the last refresh, a return booked after it) - so the projection can never disagree with the ledger for long, and dropping the rows is harmless.

-- the change detectors read these columns on every report
CREATE INDEX invoice_finalized_at ON sales.invoice (tenant_id, finalized_at);
CREATE INDEX invoice_cancelled_at ON sales.invoice (tenant_id, cancelled_at) WHERE cancelled_at IS NOT NULL;
CREATE INDEX sales_return_created_at ON sales.sales_return (tenant_id, created_at);

CREATE TABLE reporting.sales_day (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  day           date NOT NULL,
  branch_id     uuid NOT NULL,
  sku_id        uuid NOT NULL,
  quantity      numeric(19,4) NOT NULL,
  value         numeric(19,4) NOT NULL,   -- net sales: sales less returns
  discount      numeric(19,4) NOT NULL,
  cost          numeric(19,4) NOT NULL,
  margin        numeric(19,4) NOT NULL,
  sales_value   numeric(19,4) NOT NULL,   -- sales only
  returns_value numeric(19,4) NOT NULL,   -- returns only, as a positive number
  bill_count    integer NOT NULL,         -- distinct bills holding this product (additive over days and branches)
  PRIMARY KEY (tenant_id, day, branch_id, sku_id)
);
SELECT shared.apply_tenant_rls('reporting.sales_day');

CREATE TABLE reporting.sales_day_customer (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  day         date NOT NULL,
  branch_id   uuid NOT NULL,
  customer_id uuid NOT NULL,              -- 00000000-0000-0000-0000-000000000000 = walk-in (no customer)
  bills       integer NOT NULL,
  value       numeric(19,4) NOT NULL,
  PRIMARY KEY (tenant_id, day, branch_id, customer_id)
);
SELECT shared.apply_tenant_rls('reporting.sales_day_customer');

CREATE TABLE reporting.summary_state (
  tenant_id         uuid PRIMARY KEY REFERENCES platform.tenant(id),
  refreshed_through date,                  -- the last closed day that is in the tables
  refreshed_at      timestamptz           -- when they were last brought up to date (minus a safety margin, see the report code)
);
SELECT shared.apply_tenant_rls('reporting.summary_state');

GRANT SELECT, INSERT, UPDATE, DELETE ON reporting.sales_day, reporting.sales_day_customer TO agro_app;
GRANT SELECT, INSERT, UPDATE ON reporting.summary_state TO agro_app;

-- Rebuilds the days p_from..p_to of the calling franchise from the live view. Runs as the caller, so row-level security keeps it to one franchise.
CREATE FUNCTION reporting.refresh_sales_day(p_from date, p_to date) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM reporting.sales_day WHERE day BETWEEN p_from AND p_to;
  DELETE FROM reporting.sales_day_customer WHERE day BETWEEN p_from AND p_to;
  INSERT INTO reporting.sales_day (tenant_id, day, branch_id, sku_id, quantity, value, discount, cost, margin, sales_value, returns_value, bill_count)
  SELECT shared.current_tenant(), "date", branch_id, sku_id, sum(quantity), sum(value), sum(discount), sum(cost), sum(margin),
         coalesce(sum(value) FILTER (WHERE kind = 'SALE'), 0), coalesce(-sum(value) FILTER (WHERE kind = 'RETURN'), 0), count(DISTINCT doc_id) FILTER (WHERE kind = 'SALE')
    FROM reporting.ds_sales_lines WHERE "date" BETWEEN p_from AND p_to GROUP BY "date", branch_id, sku_id;
  INSERT INTO reporting.sales_day_customer (tenant_id, day, branch_id, customer_id, bills, value)
  SELECT shared.current_tenant(), "date", branch_id, coalesce(customer_id, '00000000-0000-0000-0000-000000000000'::uuid),
         count(DISTINCT doc_id) FILTER (WHERE kind = 'SALE'), sum(value)
    FROM reporting.ds_sales_lines WHERE "date" BETWEEN p_from AND p_to GROUP BY "date", branch_id, coalesce(customer_id, '00000000-0000-0000-0000-000000000000'::uuid);
END $$;
GRANT EXECUTE ON FUNCTION reporting.refresh_sales_day(date, date) TO agro_app;
