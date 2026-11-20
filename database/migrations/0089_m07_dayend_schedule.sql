-- 0089 M07 owner issues (Operations / Sales and billing): automatic day-end. A branch can have a closing time, a reminder that starts some minutes before it, and a choice between
-- "close the day by itself" and "only remind". A manager can postpone it. A closed day now says whether it was closed by a person or automatically.
ALTER TABLE sales.day_end
  ADD COLUMN source text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL', 'AUTO'));

CREATE TABLE sales.dayend_schedule (
  tenant_id        uuid NOT NULL,
  branch_id        uuid NOT NULL,
  enabled          boolean NOT NULL DEFAULT false,
  close_time       time NOT NULL DEFAULT '21:00',
  reminder_minutes integer NOT NULL DEFAULT 15 CHECK (reminder_minutes BETWEEN 0 AND 240),
  auto_close       boolean NOT NULL DEFAULT true,
  postponed_until  timestamptz,
  last_checked_on  date,
  last_result      text CHECK (last_result IS NULL OR length(last_result) <= 300),
  configured_by    uuid NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, branch_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
SELECT shared.apply_tenant_rls('sales.dayend_schedule');
GRANT SELECT, INSERT, UPDATE ON sales.dayend_schedule TO agro_app;
