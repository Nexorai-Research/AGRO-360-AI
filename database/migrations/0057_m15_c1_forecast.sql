-- 0057 M15 package C1: demand forecasting extras (UC-251, 252), data-quality snapshots (UC-381), shadow models and the applied forecast method (UC-387), campaign drafts (UC-260) and the
-- plan-level AI quota (UC-270). Additive only. Nothing here changes another module's data; the AI only drafts and a person decides (D3301).

-- ---- UC-252 festival and event calendar: entered by the owner, never invented. An uplift is used by the seasonal plan ONLY when a row exists and is active. ----
CREATE TABLE ai.event_calendar (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  start_date  date NOT NULL,
  end_date    date NOT NULL,
  uplift_pct  numeric(6,2) NOT NULL CHECK (uplift_pct BETWEEN -90 AND 500),   -- entered by the owner: extra demand (or less, negative) during the event days
  branch_id   uuid,                                                           -- null = every branch
  sku_id      uuid,                                                           -- null = every product
  note        text CHECK (note IS NULL OR length(note) <= 300),
  active      boolean NOT NULL DEFAULT true,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT event_dates CHECK (end_date >= start_date AND end_date - start_date <= 120)
);
CREATE INDEX event_calendar_dates ON ai.event_calendar (tenant_id, start_date, end_date) WHERE active;
SELECT shared.apply_tenant_rls('ai.event_calendar');
GRANT SELECT, INSERT, UPDATE ON ai.event_calendar TO agro_app;

-- ---- UC-387 the method the forecast uses for one product at one branch. No row = the baseline. A row exists ONLY for an APPROVED promotion of the same product and branch (trigger below). ----
CREATE TABLE ai.forecast_method (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  sku_id       uuid NOT NULL,
  branch_id    uuid NOT NULL,
  method_id    text NOT NULL CHECK (method_id ~ '^[a-z0-9_]{2,30}$' AND method_id <> 'baseline'),
  promotion_id uuid NOT NULL,
  set_by       uuid NOT NULL,
  set_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, sku_id, branch_id),
  FOREIGN KEY (tenant_id, promotion_id) REFERENCES ai.model_promotion (tenant_id, id)
);
SELECT shared.apply_tenant_rls('ai.forecast_method');
GRANT SELECT, INSERT, UPDATE, DELETE ON ai.forecast_method TO agro_app;
CREATE FUNCTION ai.forecast_method_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record;
BEGIN
  SELECT pr.status, pr.method_id, c.subject_ref, c.branch_id INTO p
    FROM ai.model_promotion pr JOIN ai.model_comparison c ON c.tenant_id = pr.tenant_id AND c.id = pr.comparison_id
   WHERE pr.tenant_id = NEW.tenant_id AND pr.id = NEW.promotion_id;
  IF p IS NULL OR p.status <> 'APPROVED' THEN RAISE EXCEPTION 'PROMOTION_NOT_APPROVED: a forecast method can only be applied after an approved promotion'; END IF;
  IF p.method_id <> NEW.method_id OR p.subject_ref <> NEW.sku_id::text OR p.branch_id <> NEW.branch_id THEN
    RAISE EXCEPTION 'PROMOTION_MISMATCH: the approved promotion is for another method, product or branch';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER forecast_method_guard BEFORE INSERT OR UPDATE ON ai.forecast_method FOR EACH ROW EXECUTE FUNCTION ai.forecast_method_guard();

-- ---- UC-387 shadow forecasts: the challenger's forecast stored next to the champion's for the SAME coming week, scored when the week is over. Never shown as the forecast. ----
CREATE TABLE ai.shadow_forecast (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  id                uuid NOT NULL,
  sku_id            uuid NOT NULL,
  branch_id         uuid NOT NULL,
  made_on           date NOT NULL,
  target_from       date NOT NULL,
  target_to         date NOT NULL,
  champion_method   text NOT NULL,
  champion_value    numeric(18,4) NOT NULL CHECK (champion_value >= 0),
  challenger_method text NOT NULL,
  challenger_value  numeric(18,4) NOT NULL CHECK (challenger_value >= 0),
  actual            numeric(18,4),                   -- null = the week is not over, or the actual could not be read
  scored_on         date,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sku_id, branch_id, challenger_method, target_from),
  CONSTRAINT shadow_window CHECK (target_to = target_from + 6 AND target_from > made_on),
  CONSTRAINT shadow_scored CHECK ((actual IS NULL) = (scored_on IS NULL))
);
CREATE INDEX shadow_forecast_open ON ai.shadow_forecast (tenant_id, branch_id, target_to) WHERE actual IS NULL;
SELECT shared.apply_tenant_rls('ai.shadow_forecast');
GRANT SELECT, INSERT, UPDATE ON ai.shadow_forecast TO agro_app;
-- once scored, a row is evidence: only an open row may be updated, and only to add the actual
CREATE FUNCTION ai.shadow_forecast_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.actual IS NOT NULL THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: a scored shadow forecast cannot be changed'; END IF;
  IF NEW.champion_value <> OLD.champion_value OR NEW.challenger_value <> OLD.challenger_value OR NEW.target_from <> OLD.target_from OR NEW.sku_id <> OLD.sku_id THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: only the actual can be added to a shadow forecast';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shadow_forecast_guard BEFORE UPDATE ON ai.shadow_forecast FOR EACH ROW EXECUTE FUNCTION ai.shadow_forecast_guard();
CREATE TRIGGER shadow_forecast_nodelete BEFORE DELETE ON ai.shadow_forecast FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-381 daily data-quality snapshots per source (and per branch for stock history). Insert-only trend. ----
CREATE TABLE ai.quality_snapshot (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  taken_on   date NOT NULL,
  source     text NOT NULL CHECK (source IN ('STOCK_HISTORY','CUSTOMERS','PRICES','SUPPLIERS')),
  branch_id  uuid,                                    -- stock history is per branch; the other sources belong to the whole franchise
  score      integer NOT NULL CHECK (score BETWEEN 0 AND 100),
  band       text NOT NULL CHECK (band IN ('GOOD','FAIR','POOR')),
  checked    integer NOT NULL CHECK (checked >= 0),   -- how many records were looked at
  detail     jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX quality_snapshot_day ON ai.quality_snapshot (tenant_id, source, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), taken_on);
SELECT shared.apply_tenant_rls('ai.quality_snapshot');
GRANT SELECT, INSERT, UPDATE ON ai.quality_snapshot TO agro_app;

-- ---- UC-260 campaign drafts: a list of churn-risk customers WITH promotional consent for one channel, for a person to review. Nothing is sent; sending stays in M14. ----
CREATE TABLE ai.campaign_draft (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 3 AND 80),
  channel       text NOT NULL CHECK (channel IN ('SMS','WHATSAPP','EMAIL','CALL')),
  status        text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','DISCARDED')),
  criteria      jsonb NOT NULL,
  audience      jsonb NOT NULL,                       -- [{customerId, state, daysSincePurchase}] ids only; names are read through the customer permission
  audience_size integer NOT NULL CHECK (audience_size >= 0),
  excluded      jsonb NOT NULL,                       -- how many were left out and why (no consent, withdrawn), counts only
  approved_ids  jsonb,                                -- the audience after the consent was checked AGAIN at approval
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  note          text CHECK (note IS NULL OR length(note) <= 500),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT draft_two_people CHECK (decided_by IS NULL OR decided_by <> created_by),
  CONSTRAINT draft_decided CHECK ((status = 'DRAFT') = (decided_by IS NULL))
);
SELECT shared.apply_tenant_rls('ai.campaign_draft');
GRANT SELECT, INSERT, UPDATE ON ai.campaign_draft TO agro_app;

-- ---- UC-270 the quota the plan allows (limit.ai_quota_units from M01), synced by the API layer; the effective quota is the lower of this and the franchise's own setting. ----
CREATE TABLE ai.plan_quota (
  tenant_id uuid PRIMARY KEY REFERENCES platform.tenant(id),
  quota     integer CHECK (quota IS NULL OR quota >= 0),   -- null = the plan sets no AI limit
  synced_at timestamptz NOT NULL DEFAULT now()
);
SELECT shared.apply_tenant_rls('ai.plan_quota');
GRANT SELECT, INSERT, UPDATE ON ai.plan_quota TO agro_app;

-- ---- scheduled jobs: append this package's job names to whatever the CHECK allows now (another package adds its own, so read the list instead of rewriting it) ----
DO $$
DECLARE c record; allowed text[]; wanted text[] := ARRAY['QUALITY_SNAPSHOT','SHADOW_FORECAST']; n text;
BEGIN
  FOR c IN SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'ai.job_run'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%DAILY_SCAN%' LOOP
    SELECT array_agg(m[1]) INTO allowed FROM regexp_matches(c.def, '''([A-Z_]+)''', 'g') AS m;
    FOREACH n IN ARRAY wanted LOOP
      IF NOT (n = ANY(allowed)) THEN allowed := allowed || n; END IF;
    END LOOP;
    EXECUTE format('ALTER TABLE ai.job_run DROP CONSTRAINT %I', c.conname);
    EXECUTE format('ALTER TABLE ai.job_run ADD CONSTRAINT %I CHECK (job IN (%s))', c.conname, (SELECT string_agg(quote_literal(x), ',') FROM unnest(allowed) x));
  END LOOP;
END $$;
