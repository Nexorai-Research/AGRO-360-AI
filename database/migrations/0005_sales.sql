-- 0005 Sales (M07): invoice + lines for the R0 golden path. D2706. Finalised invoices are immutable except cancellation fields (INV-04).
CREATE TABLE sales.invoice (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  branch_id        uuid NOT NULL,
  number           text NOT NULL,
  doc_type         text NOT NULL DEFAULT 'TAX_INVOICE' CHECK (doc_type IN ('TAX_INVOICE','BILL_OF_SUPPLY')),
  status           text NOT NULL DEFAULT 'FINALIZED' CHECK (status IN ('FINALIZED','CANCELLED')),
  invoice_date     date NOT NULL,
  subtotal         numeric(19,4) NOT NULL CHECK (subtotal >= 0),
  tax_total        numeric(19,4) NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  total            numeric(19,4) NOT NULL CHECK (total >= 0),
  tender_mode      text NOT NULL CHECK (tender_mode IN ('CASH','UPI_MANUAL','CARD_SLIP','CREDIT')),
  idempotency_key  text NOT NULL,
  finalized_at     timestamptz NOT NULL DEFAULT now(),
  finalized_by     uuid,
  cancelled_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id, number),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
CREATE TABLE sales.invoice_line (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  invoice_id    uuid NOT NULL,
  line_no       int  NOT NULL,
  sku_id        uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  batch_id      uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  qty_base      numeric(18,6) NOT NULL CHECK (qty_base > 0),
  unit_price    numeric(19,4) NOT NULL CHECK (unit_price >= 0),
  unit_cost     numeric(19,6) NOT NULL DEFAULT 0,
  line_total    numeric(19,4) NOT NULL CHECK (line_total >= 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, invoice_id, line_no),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES sales.invoice (tenant_id, id),
  FOREIGN KEY (tenant_id, sku_id) REFERENCES catalogue.sku (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES org.warehouse (tenant_id, id)
);

CREATE FUNCTION sales.invoice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: DELETE on sales.invoice is not allowed'; END IF;
  IF (to_jsonb(NEW) - 'status' - 'cancelled_at') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'cancelled_at') THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: finalised invoice % cannot be edited (use return/credit note/cancellation)', OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_guard BEFORE UPDATE OR DELETE ON sales.invoice FOR EACH ROW EXECUTE FUNCTION sales.invoice_guard();
CREATE TRIGGER invoice_line_immutable BEFORE UPDATE OR DELETE ON sales.invoice_line FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

SELECT shared.apply_tenant_rls('sales.invoice');
SELECT shared.apply_tenant_rls('sales.invoice_line');
GRANT SELECT, INSERT, UPDATE ON sales.invoice TO agro_app;
GRANT SELECT, INSERT ON sales.invoice_line TO agro_app;
