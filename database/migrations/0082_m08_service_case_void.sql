-- 0082 M08 customers issues list: a service case can be deleted from the screen. Like a logged call or visit, advice given to a farmer is a record, so "delete" marks the case
-- as made in error (with the reason and the time) and keeps it on record; it is then read-only and its follow-up task is cancelled.
ALTER TABLE customer.service_case
  ADD COLUMN voided_at  timestamptz,
  ADD COLUMN void_reason text CHECK (void_reason IS NULL OR length(btrim(void_reason)) BETWEEN 3 AND 300),
  ADD CONSTRAINT service_case_void_has_reason CHECK ((voided_at IS NULL) = (void_reason IS NULL));
