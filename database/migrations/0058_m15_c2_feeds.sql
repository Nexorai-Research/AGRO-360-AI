-- M15 package C2: credit score history (UC-258), price anomaly scan job (UC-376), saved procurement scenarios (UC-378).
-- Additive only. The two new scheduled jobs are added to the allowed list of ai.job_run.job by reading the list that is in force NOW and appending to it, so a job name another
-- migration added is kept.

DO $$
DECLARE
  def  text;
  cname text;
  names text[];
  n    text;
BEGIN
  SELECT c.conname, pg_get_constraintdef(c.oid) INTO cname, def
    FROM pg_constraint c
   WHERE c.conrelid = 'ai.job_run'::regclass AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%DAILY_SCAN%';
  IF cname IS NULL THEN
    RAISE EXCEPTION 'ai.job_run job check not found';
  END IF;
  SELECT array_agg(DISTINCT m[1]) INTO names FROM regexp_matches(def, '''([A-Z_]+)''', 'g') AS m;
  FOREACH n IN ARRAY ARRAY['CREDIT_SNAPSHOT', 'PRICE_SCAN'] LOOP
    IF NOT (n = ANY(names)) THEN
      names := names || n;
    END IF;
  END LOOP;
  EXECUTE format('ALTER TABLE ai.job_run DROP CONSTRAINT %I', cname);
  EXECUTE format(
    'ALTER TABLE ai.job_run ADD CONSTRAINT %I CHECK (job IN (%s))',
    cname,
    (SELECT string_agg(quote_literal(x), ',' ORDER BY x) FROM unnest(names) AS x)
  );
END
$$;

-- UC-258 score history: one row per customer per day, written by the scheduled pass. Append-only: a past score is never rewritten.
CREATE TABLE ai.credit_score_snapshot (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  customer_id  uuid NOT NULL,
  snapshot_on  date NOT NULL,
  score        integer NOT NULL CHECK (score BETWEEN 0 AND 100),
  band         text NOT NULL CHECK (band IN ('LOW','MEDIUM','HIGH')),
  factors      jsonb NOT NULL DEFAULT '[]',
  outstanding  numeric(19,4) NOT NULL DEFAULT 0,
  model_version text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, customer_id, snapshot_on),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE TRIGGER credit_score_snapshot_immutable BEFORE UPDATE OR DELETE ON ai.credit_score_snapshot FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('ai.credit_score_snapshot');
GRANT SELECT, INSERT ON ai.credit_score_snapshot TO agro_app;

-- UC-378 saved scenarios: the question (inputs), the fingerprint of the result and the result as it was, per person. A scenario writes nothing to another module.
CREATE TABLE ai.scenario (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  kind         text NOT NULL CHECK (kind IN ('PRODUCT','BUDGET')),
  inputs       jsonb NOT NULL,
  fingerprint  text NOT NULL,
  result       jsonb NOT NULL,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX scenario_owner ON ai.scenario (tenant_id, created_by, created_at DESC);
SELECT shared.apply_tenant_rls('ai.scenario');
GRANT SELECT, INSERT, DELETE ON ai.scenario TO agro_app;
