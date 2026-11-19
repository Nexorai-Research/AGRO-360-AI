-- 0079 M09 promise to pay: instalments and a reminder before the due date (customers issues list, task 9).
-- A promise can be one lump sum (as before) or a schedule of instalments; every instalment is its own row so each one is kept / partly kept / broken on its own date.
-- remind_days_before asks for one SMS / WhatsApp reminder that many days before the date; reminded_at makes the daily job send it once.
ALTER TABLE credit.payment_promise
  ADD COLUMN schedule_id       uuid,
  ADD COLUMN installment_no    integer CHECK (installment_no IS NULL OR installment_no >= 1),
  ADD COLUMN installment_of    integer CHECK (installment_of IS NULL OR installment_of BETWEEN 2 AND 12),
  ADD COLUMN remind_days_before integer CHECK (remind_days_before IS NULL OR remind_days_before BETWEEN 0 AND 30),
  ADD COLUMN reminded_at       timestamptz;
CREATE INDEX promise_reminder_due ON credit.payment_promise (tenant_id, promise_date) WHERE status = 'PENDING' AND remind_days_before IS NOT NULL AND reminded_at IS NULL;
