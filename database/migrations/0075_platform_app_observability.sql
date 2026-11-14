-- 0075 Application observability: one append-only row per thing that happened to a person using the application, from any of its four surfaces
-- (WEB screens, API calls, WORKER background jobs, MOBILE devices). It is what lets an operator see how each franchise and each user really uses the product:
-- usage, slowness, errors, warnings and the path a user took. user_id / user_name are copied in when the event is written (the name a person had then),
-- so the history stays readable if the user is later renamed or deactivated. Detail never carries request bodies, tokens or personal data.
-- Retention: rows older than 90 days are removed by the purge in the API process (platform scope only); nothing else may delete or change a row.
CREATE TABLE platform.app_event (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  surface        text NOT NULL CHECK (surface IN ('WEB','API','WORKER','MOBILE')),
  event_type     text NOT NULL CHECK (event_type IN ('PAGE_VIEW','REQUEST','ACTION','ERROR','WARNING','SLOW')),
  severity       text NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO','WARN','ERROR')),
  user_id        uuid,
  user_name      text CHECK (user_name IS NULL OR length(user_name) <= 120),
  session_key    text CHECK (session_key IS NULL OR length(session_key) <= 64),
  route          text CHECK (route IS NULL OR length(route) <= 200),
  method         text CHECK (method IS NULL OR length(method) <= 10),
  status_code    integer CHECK (status_code IS NULL OR status_code BETWEEN 100 AND 599),
  duration_ms    integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  message        text CHECK (message IS NULL OR length(message) <= 300),
  correlation_id text CHECK (correlation_id IS NULL OR length(correlation_id) <= 64),
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX app_event_tenant_time ON platform.app_event (tenant_id, occurred_at DESC);
CREATE INDEX app_event_user_time ON platform.app_event (tenant_id, user_id, occurred_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX app_event_time ON platform.app_event (occurred_at);
CREATE INDEX app_event_issue ON platform.app_event (tenant_id, occurred_at DESC) WHERE severity <> 'INFO';
CREATE TRIGGER app_event_no_update BEFORE UPDATE ON platform.app_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('platform.app_event');
SELECT platform.apply_platform_access('platform.app_event');
-- Tenant-side code writes its own events (RLS pins every row to the current franchise) and reads them back; the platform operator reads across franchises and runs the 90-day purge.
GRANT SELECT, INSERT ON platform.app_event TO agro_app;
GRANT SELECT, DELETE ON platform.app_event TO agro_platform;
