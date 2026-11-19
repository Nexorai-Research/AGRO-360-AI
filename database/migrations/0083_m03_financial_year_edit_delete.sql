-- M03 UC-040: change the dates of, or remove, a financial year that nothing has been booked in yet.
-- Until now a year was fixed the moment it was created and could never be removed. A year added by mistake (wrong start, a year created too far ahead) then stayed
-- for ever. The change is deliberately narrow and still enforced by the database, not only by the application:
--   * only the application path (editFinancialYear / deleteFinancialYear) can do it: it names the year in the transaction-local setting app.fy_edit;
--   * only an OPEN year, with no locked month, no document number issued from its series, no budget and no year-end close;
--   * an edited year may not overlap another year (and the application keeps the years free of gaps).
-- A locked year, or a year with anything booked in it, stays immutable exactly as before.

CREATE FUNCTION org.fy_assert_unused(p_tenant uuid, p_id uuid, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM org.accounting_period p WHERE p.tenant_id = p_tenant AND p.fy_id = p_id AND p.status = 'LOCKED') THEN
    RAISE EXCEPTION 'FY_IN_USE: a month of financial year % is locked', p_label;
  END IF;
  IF EXISTS (SELECT 1 FROM org.document_series s WHERE s.tenant_id = p_tenant AND s.fy = p_label AND s.next_no > 1) THEN
    RAISE EXCEPTION 'FY_IN_USE: document numbers have been issued in financial year %', p_label;
  END IF;
  IF EXISTS (SELECT 1 FROM finance.budget b WHERE b.tenant_id = p_tenant AND b.fy_label = p_label) THEN
    RAISE EXCEPTION 'FY_IN_USE: a budget exists for financial year %', p_label;
  END IF;
  IF EXISTS (SELECT 1 FROM finance.year_end_close c WHERE c.tenant_id = p_tenant AND c.fy_id = p_id) THEN
    RAISE EXCEPTION 'FY_IN_USE: financial year % has been closed', p_label;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION org.fy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  editing boolean := false;
BEGIN
  IF TG_OP <> 'INSERT' THEN editing := coalesce(current_setting('app.fy_edit', true) = OLD.id::text, false); END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'OPEN' AND editing THEN
      PERFORM org.fy_assert_unused(OLD.tenant_id, OLD.id, OLD.label);
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_RECORD: financial years are never deleted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('org.fy:' || NEW.tenant_id::text, 0));
    IF EXISTS (SELECT 1 FROM org.financial_year f WHERE f.tenant_id = NEW.tenant_id AND f.start_date <= NEW.end_date AND f.end_date >= NEW.start_date) THEN
      RAISE EXCEPTION 'FY_OVERLAP: financial year % overlaps an existing year', NEW.label;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'LOCKED' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: a locked financial year cannot change'; END IF;
  IF NEW.start_date <> OLD.start_date OR NEW.end_date <> OLD.end_date OR NEW.label <> OLD.label THEN
    IF NOT (NEW.status = 'OPEN' AND editing) THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: financial year dates are fixed once created'; END IF;
    PERFORM org.fy_assert_unused(OLD.tenant_id, OLD.id, OLD.label);
    PERFORM pg_advisory_xact_lock(hashtextextended('org.fy:' || NEW.tenant_id::text, 0));
    IF EXISTS (SELECT 1 FROM org.financial_year f WHERE f.tenant_id = NEW.tenant_id AND f.id <> OLD.id AND f.start_date <= NEW.end_date AND f.end_date >= NEW.start_date) THEN
      RAISE EXCEPTION 'FY_OVERLAP: financial year % overlaps an existing year', NEW.label;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Months of an OPEN year can be removed (and re-created) only on the same controlled path; a locked month still cannot.
CREATE OR REPLACE FUNCTION org.period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'OPEN' AND current_setting('app.fy_edit', true) = OLD.fy_id::text THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'IMMUTABLE_RECORD: accounting periods are never deleted';
  END IF;
  IF OLD.status = 'LOCKED' THEN
    IF NEW.status = 'OPEN' AND current_setting('app.period_unlock', true) = OLD.id::text
       AND NEW.start_date = OLD.start_date AND NEW.end_date = OLD.end_date AND NEW.fy_id = OLD.fy_id AND NEW.label = OLD.label THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_RECORD: a locked period cannot change';
  END IF;
  IF NEW.start_date <> OLD.start_date OR NEW.end_date <> OLD.end_date OR NEW.fy_id <> OLD.fy_id THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: period dates are fixed'; END IF;
  RETURN NEW;
END $$;

-- The number series of a year that never issued a number can be removed with the year (the guard refuses a series that issued any number).
CREATE FUNCTION org.series_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.next_no = 1 AND current_setting('app.fy_edit_label', true) = OLD.fy THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'IMMUTABLE_RECORD: % on %.% is not allowed', TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME;
END $$;
DROP TRIGGER series_no_delete ON org.document_series;
CREATE TRIGGER series_guard BEFORE DELETE ON org.document_series FOR EACH ROW EXECUTE FUNCTION org.series_guard();

GRANT DELETE ON org.financial_year, org.accounting_period, org.document_series TO agro_app;
