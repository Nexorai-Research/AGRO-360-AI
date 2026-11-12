-- 0061 M15 UC-257 weather alerts. Additive. Weather is OUTSIDE data: a forecast is stored exactly as the provider gave it, with its source and the time it was fetched, and is never edited,
-- estimated or filled in. An alert is computed from a stored forecast by a rule; with no forecast there is no alert.

-- Where the forecast is taken for: one location per branch (latitude and longitude set by the franchise admin; the provider is asked for exactly this point).
CREATE TABLE ai.weather_location (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  branch_id  uuid NOT NULL,
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  latitude   numeric(8,5) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude  numeric(8,5) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  active     boolean NOT NULL DEFAULT true,
  version    integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
SELECT shared.apply_tenant_rls('ai.weather_location');
GRANT SELECT, INSERT, UPDATE ON ai.weather_location TO agro_app;

-- Franchise overrides of the alert rules. No row = the default of the rule (modules/ai/src/domain/weather.ts: IMD-style thresholds). A rule can be switched off or its threshold changed.
CREATE TABLE ai.weather_rule (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  code       text NOT NULL CHECK (code IN ('RAIN_24H','HEAT','COLD','WIND_SPRAY')),
  enabled    boolean NOT NULL DEFAULT true,
  threshold  numeric(10,2) NOT NULL CHECK (threshold > 0 AND threshold < 10000),
  version    integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, code)
);
SELECT shared.apply_tenant_rls('ai.weather_rule');
GRANT SELECT, INSERT, UPDATE ON ai.weather_rule TO agro_app;

-- The forecasts as received. Insert-only; old ones are removed by the job after 30 days (DELETE is granted for that only).
CREATE TABLE ai.weather_snapshot (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  location_id  uuid NOT NULL,
  source       text NOT NULL CHECK (length(source) BETWEEN 2 AND 60),      -- the provider, e.g. open-meteo
  fetched_at   timestamptz NOT NULL DEFAULT now(),
  hourly       jsonb NOT NULL,                                              -- [{time, precipMm, tempC, windKmh}] as received, invalid hours already left out
  hours        integer NOT NULL CHECK (hours BETWEEN 1 AND 400),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES ai.weather_location (tenant_id, id)
);
CREATE INDEX weather_snapshot_latest ON ai.weather_snapshot (tenant_id, location_id, fetched_at DESC);
SELECT shared.apply_tenant_rls('ai.weather_snapshot');
GRANT SELECT, INSERT, DELETE ON ai.weather_snapshot TO agro_app;
CREATE TRIGGER weather_snapshot_no_update BEFORE UPDATE ON ai.weather_snapshot FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- A weather alert is an inbox notice of its own kind.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'ai.notification'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%CASE_OVERDUE%' LOOP
    EXECUTE format('ALTER TABLE ai.notification DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE ai.notification ADD CONSTRAINT notification_kind_check CHECK (kind IN ('DIGEST','CASE_OVERDUE','CASH_FLOW','DRIFT','WEEKLY','WEATHER'));
