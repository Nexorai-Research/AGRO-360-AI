-- 0097 Observability: what a franchise administrator decided about a trouble spot (an API route or a screen that errors, warns or is slow).
-- The spot itself is computed from platform.app_event (append-only, never edited); this table only remembers the administrator's own view of it: still open, acknowledged
-- (someone is looking), resolved (fixed), or dismissed (hidden from the list, restorable). One row per franchise, surface and route; saving again replaces it.
CREATE TABLE platform.issue_state (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  surface    text NOT NULL CHECK (surface IN ('WEB','API','WORKER','MOBILE')),
  route      text NOT NULL CHECK (length(route) BETWEEN 1 AND 200),
  status     text NOT NULL CHECK (status IN ('ACKNOWLEDGED','RESOLVED','DISMISSED')),
  note       text CHECK (note IS NULL OR length(note) <= 500),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, surface, route)
);
SELECT shared.apply_tenant_rls('platform.issue_state');
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.issue_state TO agro_app;
