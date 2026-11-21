-- M12: an employee made by mistake (no attendance, leave, salary, payslip or other history - checked by the application) and a DRAFT payroll run can be deleted.
-- The payroll_run_guard trigger already refuses to delete an approved, paid or reversed run, so a financial record stays whatever the application does.
-- Additive only. Rollback = REVOKE DELETE ON hr.employee, hr.payroll_run FROM agro_app.
GRANT DELETE ON hr.employee TO agro_app;
GRANT DELETE ON hr.payroll_run TO agro_app;
