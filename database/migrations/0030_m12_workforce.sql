-- 0030 M12 Workforce & Payroll (UC-213..222). Design record: docs/adr/0015-m12-workforce-payroll.md.
-- Statutory deductions (PF, ESI, professional tax, income tax) are NOT built in: they are salary components a qualified person configures (S01-OD-01). Nothing here states a rate.
-- Personal and salary data is restricted: bank and ID numbers are stored encrypted (key outside the database) and only the last four characters are ever returned.
CREATE SCHEMA IF NOT EXISTS hr;
GRANT USAGE ON SCHEMA hr TO agro_app;

CREATE TABLE hr.counter (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  kind      text NOT NULL,
  last_no   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, kind)
);
SELECT shared.apply_tenant_rls('hr.counter');
GRANT SELECT, INSERT, UPDATE ON hr.counter TO agro_app;

-- ---- settings (one row per franchise) ---------------------------------------------------------------------------------------------------------------
CREATE TABLE hr.setting (
  tenant_id            uuid PRIMARY KEY REFERENCES platform.tenant(id),
  net_pay_floor        numeric(19,4) NOT NULL DEFAULT 0 CHECK (net_pay_floor >= 0),     -- advance recovery may not take net pay below this without approval (UC-221)
  unpaid_leave_allowed boolean NOT NULL DEFAULT true,                                    -- UC-215: insufficient balance becomes unpaid leave
  geo_capture_allowed  boolean NOT NULL DEFAULT false,                                   -- S01-OD-03: location is off until the privacy owner decides
  geo_fence_meters     integer CHECK (geo_fence_meters IS NULL OR geo_fence_meters BETWEEN 10 AND 5000),
  geo_consent_text     text CHECK (geo_consent_text IS NULL OR length(geo_consent_text) <= 1000),
  auto_close_time      text NOT NULL DEFAULT '21:00' CHECK (auto_close_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  weekly_off           text[] NOT NULL DEFAULT '{SUN}',
  half_day_minutes     integer NOT NULL DEFAULT 240 CHECK (half_day_minutes BETWEEN 0 AND 1440),   -- worked less than this = half day
  absent_minutes       integer NOT NULL DEFAULT 60 CHECK (absent_minutes BETWEEN 0 AND 1440),
  version              integer NOT NULL DEFAULT 1,
  updated_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
SELECT shared.apply_tenant_rls('hr.setting');
GRANT SELECT, INSERT, UPDATE ON hr.setting TO agro_app;

-- ---- UC-213 employee master -------------------------------------------------------------------------------------------------------------------------
CREATE TABLE hr.employee (
  tenant_id         uuid NOT NULL,
  id                uuid NOT NULL,
  code              text NOT NULL CHECK (code ~ '^EMP-[0-9]{5,}$'),
  branch_id         uuid NOT NULL,
  name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  designation       text CHECK (designation IS NULL OR length(designation) <= 80),
  department        text CHECK (department IS NULL OR length(department) <= 80),
  join_date         date NOT NULL,
  exit_date         date,
  exit_reason       text CHECK (exit_reason IS NULL OR length(exit_reason) <= 300),
  status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ON_LEAVE','EXITED')),
  employment_type   text NOT NULL DEFAULT 'PERMANENT' CHECK (employment_type IN ('PERMANENT','CONTRACT','DAILY_WAGE')),   -- S01-OD-04: stored, not separately processed
  mobile            text CHECK (mobile IS NULL OR mobile ~ '^[6-9][0-9]{9}$'),
  email             text CHECK (email IS NULL OR length(email) <= 150),
  address           text CHECK (address IS NULL OR length(address) <= 400),
  id_proof_type     text CHECK (id_proof_type IS NULL OR id_proof_type IN ('AADHAAR','PAN','VOTER','DRIVING','PASSPORT','OTHER')),
  id_proof_last4    text CHECK (id_proof_last4 IS NULL OR length(id_proof_last4) = 4),
  id_proof_enc      bytea,
  bank_name         text CHECK (bank_name IS NULL OR length(bank_name) <= 100),
  bank_ifsc         text CHECK (bank_ifsc IS NULL OR bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  bank_holder       text CHECK (bank_holder IS NULL OR length(bank_holder) <= 120),
  bank_last4        text CHECK (bank_last4 IS NULL OR length(bank_last4) = 4),
  bank_enc          bytea,
  emergency_name    text CHECK (emergency_name IS NULL OR length(emergency_name) <= 120),
  emergency_mobile  text CHECK (emergency_mobile IS NULL OR emergency_mobile ~ '^[6-9][0-9]{9}$'),
  user_id           uuid,                                   -- the linked system user (optional); deactivated on exit
  geo_consent       boolean NOT NULL DEFAULT false,         -- the employee's consent to location capture at check-in (S01-OD-03)
  geo_consent_at    timestamptz,
  version           integer NOT NULL DEFAULT 1,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  CONSTRAINT employee_exit_dates CHECK (exit_date IS NULL OR exit_date >= join_date),
  CONSTRAINT employee_exited_has_date CHECK ((status = 'EXITED') = (exit_date IS NOT NULL))
);
CREATE UNIQUE INDEX employee_user_key ON hr.employee (tenant_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX employee_branch ON hr.employee (tenant_id, branch_id, status);
SELECT shared.apply_tenant_rls('hr.employee');
GRANT SELECT, INSERT, UPDATE ON hr.employee TO agro_app;

-- ---- UC-214 attendance ------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE hr.attendance (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  employee_id   uuid NOT NULL,
  att_date      date NOT NULL,
  check_in      timestamptz,
  check_out     timestamptz,
  method        text NOT NULL DEFAULT 'MOBILE' CHECK (method IN ('MOBILE','WEB','MANUAL')),
  device        text CHECK (device IS NULL OR length(device) <= 200),
  in_lat        numeric(9,6) CHECK (in_lat IS NULL OR in_lat BETWEEN -90 AND 90),
  in_lng        numeric(9,6) CHECK (in_lng IS NULL OR in_lng BETWEEN -180 AND 180),
  out_lat       numeric(9,6) CHECK (out_lat IS NULL OR out_lat BETWEEN -90 AND 90),
  out_lng       numeric(9,6) CHECK (out_lng IS NULL OR out_lng BETWEEN -180 AND 180),
  status        text NOT NULL DEFAULT 'PRESENT' CHECK (status IN ('PRESENT','ABSENT','HALF_DAY','LEAVE')),
  worked_minutes integer CHECK (worked_minutes IS NULL OR worked_minutes >= 0),
  auto_closed   boolean NOT NULL DEFAULT false,
  flag          text CHECK (flag IS NULL OR length(flag) <= 200),
  outside_fence boolean NOT NULL DEFAULT false,
  corrected_by  uuid,
  correction_reason text CHECK (correction_reason IS NULL OR length(correction_reason) <= 300),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, employee_id, att_date),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES hr.employee (tenant_id, id),
  CONSTRAINT attendance_out_after_in CHECK (check_out IS NULL OR check_in IS NULL OR check_out >= check_in)
);
CREATE INDEX attendance_date ON hr.attendance (tenant_id, att_date);
SELECT shared.apply_tenant_rls('hr.attendance');
GRANT SELECT, INSERT, UPDATE, DELETE ON hr.attendance TO agro_app;

-- ---- UC-215 leave -------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE hr.leave_type (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  code          text NOT NULL CHECK (code ~ '^[A-Z0-9_]{2,20}$'),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  yearly_quota  numeric(6,2) NOT NULL DEFAULT 0 CHECK (yearly_quota >= 0 AND yearly_quota <= 366),
  paid          boolean NOT NULL DEFAULT true,
  carry_forward boolean NOT NULL DEFAULT false,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT shared.apply_tenant_rls('hr.leave_type');
GRANT SELECT, INSERT, UPDATE ON hr.leave_type TO agro_app;
CREATE TABLE hr.leave_balance (
  tenant_id     uuid NOT NULL,
  employee_id   uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  year          integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  quota         numeric(6,2) NOT NULL DEFAULT 0,
  used          numeric(6,2) NOT NULL DEFAULT 0 CHECK (used >= 0),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, employee_id, leave_type_id, year),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES hr.employee (tenant_id, id),
  FOREIGN KEY (tenant_id, leave_type_id) REFERENCES hr.leave_type (tenant_id, id)
);
SELECT shared.apply_tenant_rls('hr.leave_balance');
GRANT SELECT, INSERT, UPDATE ON hr.leave_balance TO agro_app;
CREATE TABLE hr.leave_request (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  request_no    text NOT NULL,
  employee_id   uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  from_date     date NOT NULL,
  to_date       date NOT NULL,
  half_day      boolean NOT NULL DEFAULT false,
  days          numeric(6,2) NOT NULL CHECK (days > 0),
  reason        text CHECK (reason IS NULL OR length(reason) <= 500),
  status        text NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','CANCELLED')),
  unpaid_days   numeric(6,2) NOT NULL DEFAULT 0 CHECK (unpaid_days >= 0),   -- the part not covered by the balance (counted by payroll)
  requested_by  uuid,
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 300),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, request_no),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES hr.employee (tenant_id, id),
  FOREIGN KEY (tenant_id, leave_type_id) REFERENCES hr.leave_type (tenant_id, id),
  CONSTRAINT leave_dates CHECK (to_date >= from_date),
  CONSTRAINT leave_maker_checker CHECK (decided_by IS NULL OR requested_by IS NULL OR decided_by <> requested_by),
  CONSTRAINT leave_unpaid_within CHECK (unpaid_days <= days)
);
CREATE INDEX leave_request_emp ON hr.leave_request (tenant_id, employee_id, from_date, to_date) WHERE status IN ('SUBMITTED','APPROVED');
SELECT shared.apply_tenant_rls('hr.leave_request');
GRANT SELECT, INSERT, UPDATE ON hr.leave_request TO agro_app;

-- ---- UC-216 salary structure -----------------------------------------------------------------------------------------------------------------------
-- A component is a named earning or deduction. `statutory` only labels it (PF, ESI ...): no rate is built in. Values may be a fixed amount, a percent of another component, or a formula
-- in the restricted expression language (numbers, component codes, + - * / and brackets, MIN, MAX, ROUND); it is parsed, never executed as code.
CREATE TABLE hr.salary_component (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  code        text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,19}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  kind        text NOT NULL CHECK (kind IN ('EARNING','DEDUCTION')),
  statutory   boolean NOT NULL DEFAULT false,
  prorate     boolean NOT NULL DEFAULT true,           -- earnings scale with paid days
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT shared.apply_tenant_rls('hr.salary_component');
GRANT SELECT, INSERT, UPDATE ON hr.salary_component TO agro_app;
CREATE TABLE hr.salary_structure (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  active      boolean NOT NULL DEFAULT true,
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);
SELECT shared.apply_tenant_rls('hr.salary_structure');
GRANT SELECT, INSERT, UPDATE ON hr.salary_structure TO agro_app;
CREATE TABLE hr.salary_structure_line (
  tenant_id    uuid NOT NULL,
  structure_id uuid NOT NULL,
  component_id uuid NOT NULL,
  calc_type    text NOT NULL CHECK (calc_type IN ('FIXED','PERCENT','FORMULA')),
  value        text NOT NULL CHECK (length(btrim(value)) BETWEEN 1 AND 300),
  sort_order   integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, structure_id, component_id),
  FOREIGN KEY (tenant_id, structure_id) REFERENCES hr.salary_structure (tenant_id, id),
  FOREIGN KEY (tenant_id, component_id) REFERENCES hr.salary_component (tenant_id, id)
);
SELECT shared.apply_tenant_rls('hr.salary_structure_line');
GRANT SELECT, INSERT, UPDATE, DELETE ON hr.salary_structure_line TO agro_app;
-- What an employee is paid, from a date. APPEND-ONLY: a revision is a new row from a later date, and the resolved lines are copied in, so a past payroll run never changes.
CREATE TABLE hr.employee_salary (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  employee_id    uuid NOT NULL,
  structure_id   uuid,
  effective_from date NOT NULL,
  lines          jsonb NOT NULL,                  -- [{code, name, kind, calcType, value, prorate, sort}]
  monthly_basis  numeric(19,4),                   -- the amount formulas call BASIC if the structure has no BASIC line (optional)
  reason         text CHECK (reason IS NULL OR length(reason) <= 300),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, employee_id, effective_from),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES hr.employee (tenant_id, id)
);
CREATE TRIGGER employee_salary_immutable BEFORE UPDATE OR DELETE ON hr.employee_salary FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('hr.employee_salary');
GRANT SELECT, INSERT ON hr.employee_salary TO agro_app;

-- ---- UC-221 advances and recovery ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE hr.employee_advance (
  tenant_id          uuid NOT NULL,
  id                 uuid NOT NULL,
  advance_no         text NOT NULL,
  employee_id        uuid NOT NULL,
  amount             numeric(19,4) NOT NULL CHECK (amount > 0),
  issued_on          date NOT NULL,
  installments       integer NOT NULL DEFAULT 1 CHECK (installments BETWEEN 1 AND 60),
  installment_amount numeric(19,4) NOT NULL CHECK (installment_amount > 0),
  start_period       text NOT NULL CHECK (start_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),   -- first month the payroll deducts
  recovered          numeric(19,4) NOT NULL DEFAULT 0 CHECK (recovered >= 0),
  status             text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','OPEN','RECOVERING','CLOSED','CANCELLED')),
  reason             text CHECK (reason IS NULL OR length(reason) <= 300),
  paid_via           text CHECK (paid_via IS NULL OR length(paid_via) <= 40),
  journal_id         uuid,
  requested_by       uuid,
  approved_by        uuid,
  approved_at        timestamptz,
  version            integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, advance_no),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES hr.employee (tenant_id, id),
  CONSTRAINT advance_recovered_within CHECK (recovered <= amount),
  CONSTRAINT advance_maker_checker CHECK (approved_by IS NULL OR requested_by IS NULL OR approved_by <> requested_by)
);
CREATE INDEX advance_open ON hr.employee_advance (tenant_id, employee_id) WHERE status IN ('OPEN','RECOVERING');
SELECT shared.apply_tenant_rls('hr.employee_advance');
GRANT SELECT, INSERT, UPDATE ON hr.employee_advance TO agro_app;

-- ---- UC-217 payroll runs and payslips --------------------------------------------------------------------------------------------------------------
CREATE TABLE hr.payroll_run (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL,
  run_no               text NOT NULL,
  period               text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  branch_id            uuid,                         -- null = every branch the preparer may see
  status               text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','CALCULATED','APPROVED','PAID','REVERSED')),
  employee_count       integer NOT NULL DEFAULT 0,
  gross_total          numeric(19,4) NOT NULL DEFAULT 0,
  deduction_total      numeric(19,4) NOT NULL DEFAULT 0,
  net_total            numeric(19,4) NOT NULL DEFAULT 0,
  advance_total        numeric(19,4) NOT NULL DEFAULT 0,
  incentive_total      numeric(19,4) NOT NULL DEFAULT 0,
  exceptions           jsonb NOT NULL DEFAULT '[]',
  reopen_count         integer NOT NULL DEFAULT 0,
  reopen_reason        text CHECK (reopen_reason IS NULL OR length(reopen_reason) <= 300),
  prepared_by          uuid,
  calculated_at        timestamptz,
  approved_by          uuid,
  approved_at          timestamptz,
  journal_id           uuid,
  reversal_journal_id  uuid,
  reverse_reason       text CHECK (reverse_reason IS NULL OR length(reverse_reason) <= 300),
  reversed_by          uuid,
  version              integer NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, run_no),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id),
  CONSTRAINT payroll_maker_checker CHECK (approved_by IS NULL OR prepared_by IS NULL OR approved_by <> prepared_by),
  CONSTRAINT payroll_approved_has_journal CHECK (status NOT IN ('APPROVED','PAID') OR (journal_id IS NOT NULL AND approved_by IS NOT NULL))
);
-- one live run per period and scope
CREATE UNIQUE INDEX payroll_run_scope_key ON hr.payroll_run (tenant_id, period, coalesce(branch_id, '00000000-0000-0000-0000-000000000000')) WHERE status <> 'REVERSED';
SELECT shared.apply_tenant_rls('hr.payroll_run');
GRANT SELECT, INSERT, UPDATE ON hr.payroll_run TO agro_app;

CREATE TABLE hr.payslip (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  run_id           uuid NOT NULL,
  employee_id      uuid NOT NULL,
  branch_id        uuid NOT NULL,
  slip_no          text NOT NULL,
  period           text NOT NULL,
  working_days     numeric(6,2) NOT NULL,
  paid_days        numeric(6,2) NOT NULL,
  unpaid_days      numeric(6,2) NOT NULL DEFAULT 0,
  earnings         jsonb NOT NULL DEFAULT '[]',      -- [{code, name, amount}]
  deductions       jsonb NOT NULL DEFAULT '[]',
  incentive        numeric(19,4) NOT NULL DEFAULT 0,
  advance_recovery numeric(19,4) NOT NULL DEFAULT 0,
  adjustment       numeric(19,4) NOT NULL DEFAULT 0,  -- a reviewer's signed correction, with a reason
  adjustment_reason text CHECK (adjustment_reason IS NULL OR length(adjustment_reason) <= 300),
  gross            numeric(19,4) NOT NULL,
  total_deductions numeric(19,4) NOT NULL,
  net              numeric(19,4) NOT NULL,
  warnings         jsonb NOT NULL DEFAULT '[]',
  status           text NOT NULL DEFAULT 'GENERATED' CHECK (status IN ('GENERATED','PUBLISHED')),
  published_at     timestamptz,
  paid_amount      numeric(19,4) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, run_id, employee_id),
  UNIQUE (tenant_id, slip_no),
  FOREIGN KEY (tenant_id, run_id) REFERENCES hr.payroll_run (tenant_id, id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES hr.employee (tenant_id, id),
  CONSTRAINT payslip_paid_within CHECK (paid_amount <= greatest(net, 0))
);
CREATE INDEX payslip_employee ON hr.payslip (tenant_id, employee_id, period);
SELECT shared.apply_tenant_rls('hr.payslip');
GRANT SELECT, INSERT, UPDATE, DELETE ON hr.payslip TO agro_app;

-- An approved run and its payslips are frozen: after approval only the status, the payment fields and the reversal fields may move (UC-217: "Approved run immutable").
CREATE FUNCTION hr.payroll_run_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('APPROVED','PAID','REVERSED') THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: an approved payroll run cannot be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('APPROVED','PAID') AND
     (to_jsonb(NEW) - 'status' - 'reversal_journal_id' - 'reverse_reason' - 'reversed_by' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'reversal_journal_id' - 'reverse_reason' - 'reversed_by' - 'version') THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: payroll run % is approved and cannot be changed (reverse it instead)', OLD.run_no;
  END IF;
  IF OLD.status = 'REVERSED' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: payroll run % is reversed', OLD.run_no; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payroll_run_guard BEFORE UPDATE OR DELETE ON hr.payroll_run FOR EACH ROW EXECUTE FUNCTION hr.payroll_run_guard();
CREATE FUNCTION hr.payslip_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM hr.payroll_run WHERE tenant_id = OLD.tenant_id AND id = OLD.run_id;
  IF st IN ('APPROVED','PAID','REVERSED') THEN
    IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: the payslips of an approved run cannot be deleted'; END IF;
    IF (to_jsonb(NEW) - 'status' - 'published_at' - 'paid_amount') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'published_at' - 'paid_amount') THEN
      RAISE EXCEPTION 'IMMUTABLE_RECORD: payslip % belongs to an approved run and cannot be changed', OLD.slip_no;
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER payslip_guard BEFORE UPDATE OR DELETE ON hr.payslip FOR EACH ROW EXECUTE FUNCTION hr.payslip_guard();

-- Who opened which payslip (S01 section 7).
CREATE TABLE hr.payslip_access (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  payslip_id uuid NOT NULL,
  user_id    uuid,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, payslip_id) REFERENCES hr.payslip (tenant_id, id)
);
CREATE TRIGGER payslip_access_immutable BEFORE UPDATE OR DELETE ON hr.payslip_access FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('hr.payslip_access');
GRANT SELECT, INSERT ON hr.payslip_access TO agro_app;

-- ---- UC-218 salary payments (partial payments are rows; the slip tracks the total) ------------------------------------------------------------
CREATE TABLE hr.salary_payment (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  payslip_id  uuid NOT NULL,
  amount      numeric(19,4) NOT NULL CHECK (amount > 0),
  mode        text NOT NULL CHECK (length(btrim(mode)) BETWEEN 2 AND 40),     -- an M03 payment mode code, or BANK_FILE
  reference   text CHECK (reference IS NULL OR length(reference) <= 100),
  paid_on     date NOT NULL,
  journal_id  uuid,
  paid_by     uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, payslip_id) REFERENCES hr.payslip (tenant_id, id)
);
CREATE TRIGGER salary_payment_immutable BEFORE UPDATE OR DELETE ON hr.salary_payment FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('hr.salary_payment');
GRANT SELECT, INSERT ON hr.salary_payment TO agro_app;

CREATE TABLE hr.advance_recovery (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  advance_id  uuid NOT NULL,
  payslip_id  uuid,
  amount      numeric(19,4) NOT NULL CHECK (amount > 0),
  kind        text NOT NULL CHECK (kind IN ('PAYROLL','EARLY','MANUAL','REVERSAL')),
  recovered_on date NOT NULL,
  note        text CHECK (note IS NULL OR length(note) <= 300),
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, advance_id) REFERENCES hr.employee_advance (tenant_id, id)
);
CREATE INDEX advance_recovery_adv ON hr.advance_recovery (tenant_id, advance_id, recovered_on);
CREATE TRIGGER advance_recovery_immutable BEFORE UPDATE OR DELETE ON hr.advance_recovery FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('hr.advance_recovery');
GRANT SELECT, INSERT ON hr.advance_recovery TO agro_app;

-- ---- UC-219 incentives -------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE hr.incentive_rule (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  code           text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,30}$'),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  basis          text NOT NULL CHECK (basis IN ('SALES','COLLECTION')),
  category_id    uuid,                                   -- sales of this product category only (null = all)
  rate_pct       numeric(7,4) CHECK (rate_pct IS NULL OR (rate_pct >= 0 AND rate_pct <= 100)),
  slabs          jsonb NOT NULL DEFAULT '[]',            -- [{from, to, ratePct}] on the period total, used when rate_pct is null
  applies_to     text NOT NULL DEFAULT 'ALL' CHECK (applies_to IN ('ALL','SALES_STAFF','FIELD_OFFICER')),
  effective_from date NOT NULL,
  effective_to   date,
  status         text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RETIRED')),
  version        integer NOT NULL DEFAULT 1,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  CONSTRAINT incentive_rate_or_slabs CHECK (rate_pct IS NOT NULL OR jsonb_array_length(slabs) > 0),
  CONSTRAINT incentive_dates CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
SELECT shared.apply_tenant_rls('hr.incentive_rule');
GRANT SELECT, INSERT, UPDATE ON hr.incentive_rule TO agro_app;
CREATE TABLE hr.incentive_calc (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  period         text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  employee_id    uuid NOT NULL,
  rule_id        uuid NOT NULL,
  base_amount    numeric(19,4) NOT NULL DEFAULT 0,
  returns_amount numeric(19,4) NOT NULL DEFAULT 0,     -- returns reduce the base in the period they occur
  net_base       numeric(19,4) NOT NULL DEFAULT 0,
  rate_pct       numeric(7,4) NOT NULL DEFAULT 0,
  amount         numeric(19,4) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  detail         jsonb NOT NULL DEFAULT '[]',          -- the invoices / receipts behind the figure (traceable to documents)
  status         text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','IN_PAYROLL','CANCELLED')),
  calculated_by  uuid,
  approved_by    uuid,
  approved_at    timestamptz,
  payroll_run_id uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, period, employee_id, rule_id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES hr.employee (tenant_id, id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES hr.incentive_rule (tenant_id, id),
  CONSTRAINT incentive_maker_checker CHECK (approved_by IS NULL OR calculated_by IS NULL OR approved_by <> calculated_by)
);
SELECT shared.apply_tenant_rls('hr.incentive_calc');
GRANT SELECT, INSERT, UPDATE ON hr.incentive_calc TO agro_app;

-- ---- UC-220 field staff: beat plans and visits ----------------------------------------------------------------------------------------------------
CREATE TABLE hr.beat_plan (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  employee_id uuid NOT NULL,
  plan_date   date NOT NULL,
  village     text CHECK (village IS NULL OR length(village) <= 100),
  customer_id uuid,
  purpose     text CHECK (purpose IS NULL OR length(purpose) <= 200),
  status      text NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','VISITED','MISSED','CANCELLED')),
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES hr.employee (tenant_id, id),
  CONSTRAINT beat_target CHECK (village IS NOT NULL OR customer_id IS NOT NULL)
);
CREATE INDEX beat_plan_day ON hr.beat_plan (tenant_id, employee_id, plan_date);
SELECT shared.apply_tenant_rls('hr.beat_plan');
GRANT SELECT, INSERT, UPDATE ON hr.beat_plan TO agro_app;
CREATE TABLE hr.field_visit (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  employee_id  uuid NOT NULL,
  beat_plan_id uuid,
  customer_id  uuid,
  village      text CHECK (village IS NULL OR length(village) <= 100),
  visited_at   timestamptz NOT NULL,
  lat          numeric(9,6) CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
  lng          numeric(9,6) CHECK (lng IS NULL OR lng BETWEEN -180 AND 180),
  outcome      text NOT NULL CHECK (outcome IN ('COMPLETED','NOT_AVAILABLE','FOLLOW_UP','ORDER','COMPLAINT')),
  notes        text CHECK (notes IS NULL OR length(notes) <= 1000),
  offline_ref  text CHECK (offline_ref IS NULL OR length(offline_ref) <= 80),    -- a visit made offline syncs once
  interaction_id uuid,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES hr.employee (tenant_id, id)
);
CREATE UNIQUE INDEX field_visit_offline ON hr.field_visit (tenant_id, employee_id, offline_ref) WHERE offline_ref IS NOT NULL;
CREATE INDEX field_visit_day ON hr.field_visit (tenant_id, employee_id, visited_at);
CREATE TRIGGER field_visit_immutable BEFORE UPDATE OR DELETE ON hr.field_visit FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('hr.field_visit');
GRANT SELECT, INSERT ON hr.field_visit TO agro_app;

-- ======================================================================= permissions ==============================================================================
INSERT INTO identity.permission (code, module, description) VALUES
  ('hr.employee.manage',   'hr', 'Register, edit and exit employees (UC-213)'),
  ('hr.attendance.manage', 'hr', 'Correct attendance, mark manual attendance and export the register (UC-214)'),
  ('hr.attendance.view',   'hr', 'See the attendance of the branches you manage (UC-214)'),
  ('hr.attendance.self',   'hr', 'Check in and out and see your own attendance (UC-214)'),
  ('hr.leave.approve',     'hr', 'Approve or reject leave requested by someone else; define leave types (UC-215)'),
  ('hr.leave.self',        'hr', 'Apply for leave and see your own balance (UC-215)'),
  ('hr.salary.manage',     'hr', 'Define salary components and structures and assign salary to employees (UC-216)'),
  ('hr.salary.view',       'hr', 'See salary figures and bank details (restricted personal data)'),
  ('hr.payroll.prepare',   'hr', 'Prepare, calculate and review a payroll run (UC-217)'),
  ('hr.payroll.approve',   'hr', 'Approve or reverse a payroll run prepared by someone else (UC-217)'),
  ('hr.payroll.pay',       'hr', 'Record salary payments and publish payslips (UC-218)'),
  ('hr.incentive.manage',  'hr', 'Define incentive rules, calculate and approve incentives (UC-219)'),
  ('hr.field.manage',      'hr', 'Plan beats and see field visits of the staff you manage (UC-220)'),
  ('hr.field.self',        'hr', 'Plan and record your own field visits (UC-220)'),
  ('hr.advance.manage',    'hr', 'Record employee advances and recoveries (UC-221)'),
  ('hr.performance.view',  'hr', 'See the staff performance report (UC-222)'),
  ('hr.payslip.self',      'hr', 'See your own payslips (UC-218)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','hr.employee.manage'),('franchise_admin','hr.attendance.manage'),('franchise_admin','hr.attendance.view'),('franchise_admin','hr.attendance.self'),
    ('franchise_admin','hr.leave.approve'),('franchise_admin','hr.leave.self'),('franchise_admin','hr.salary.manage'),('franchise_admin','hr.salary.view'),
    ('franchise_admin','hr.payroll.prepare'),('franchise_admin','hr.payroll.approve'),('franchise_admin','hr.payroll.pay'),('franchise_admin','hr.incentive.manage'),
    ('franchise_admin','hr.field.manage'),('franchise_admin','hr.field.self'),('franchise_admin','hr.advance.manage'),('franchise_admin','hr.performance.view'),('franchise_admin','hr.payslip.self'),
    ('hr_manager','hr.employee.manage'),('hr_manager','hr.attendance.manage'),('hr_manager','hr.attendance.view'),('hr_manager','hr.attendance.self'),('hr_manager','hr.leave.approve'),
    ('hr_manager','hr.leave.self'),('hr_manager','hr.salary.manage'),('hr_manager','hr.salary.view'),('hr_manager','hr.payroll.prepare'),('hr_manager','hr.incentive.manage'),
    ('hr_manager','hr.field.manage'),('hr_manager','hr.advance.manage'),('hr_manager','hr.performance.view'),('hr_manager','hr.payslip.self'),
    ('branch_manager','hr.attendance.view'),('branch_manager','hr.attendance.self'),('branch_manager','hr.leave.approve'),('branch_manager','hr.leave.self'),
    ('branch_manager','hr.field.manage'),('branch_manager','hr.performance.view'),('branch_manager','hr.payslip.self'),
    ('accountant','hr.attendance.self'),('accountant','hr.leave.self'),('accountant','hr.payroll.pay'),('accountant','hr.advance.manage'),('accountant','hr.payslip.self'),
    ('field_officer','hr.attendance.self'),('field_officer','hr.leave.self'),('field_officer','hr.field.self'),('field_officer','hr.payslip.self'),
    ('cashier','hr.attendance.self'),('cashier','hr.leave.self'),('cashier','hr.payslip.self'),
    ('inventory_keeper','hr.attendance.self'),('inventory_keeper','hr.leave.self'),('inventory_keeper','hr.payslip.self'),
    ('purchase_officer','hr.attendance.self'),('purchase_officer','hr.leave.self'),('purchase_officer','hr.payslip.self')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
