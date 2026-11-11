-- 0054 M03 licence renewal reminders (UC-037): one reminder per licence, per validity end date and per kind (EXPIRING / EXPIRED).
-- Renewing a licence changes valid_to, so the next cycle gets its own reminders. The reminder is an outbox event; delivery is M14.

CREATE TABLE org.licence_reminder (
  tenant_id   uuid NOT NULL,
  licence_id  uuid NOT NULL,
  valid_to    date NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('EXPIRING','EXPIRED')),
  raised_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, licence_id, valid_to, kind),
  FOREIGN KEY (tenant_id, licence_id) REFERENCES org.licence (tenant_id, id)
);
GRANT SELECT, INSERT ON org.licence_reminder TO agro_app;
SELECT shared.apply_tenant_rls('org.licence_reminder');
