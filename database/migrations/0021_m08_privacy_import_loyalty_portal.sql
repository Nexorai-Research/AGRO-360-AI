-- 0021 M08 Customer, Farmer & Crop Planning, slice 3 (+ the slice of M14 Communications it needs):
--   consent purposes with wording versions and communication preferences (UC-346, UC-347), the message outbox that enforces them (M14), greetings and the local event calendar (UC-155, UC-G01),
--   bulk customer import with opening dues (UC-153), duplicate merge with undo (UC-154), rule-based segments (UC-156, UC-350), anonymisation (UC-160), loyalty tiers (UC-345),
--   category defaults (UC-144) and the customer self-service portal (UC-159).
-- Same rules as earlier migrations: tenant_id on every row, composite keys, RLS forced, histories append-only.

-- ---- customer: birth date (opt-in greetings), merge and anonymisation state, category default credit term -----------------------------------------------------------------
ALTER TABLE customer.customer ADD COLUMN birth_date date, ADD COLUMN merged_into uuid, ADD COLUMN anonymized_at timestamptz;
ALTER TABLE customer.customer DROP CONSTRAINT customer_status_check;
ALTER TABLE customer.customer ADD CONSTRAINT customer_status_check CHECK (status IN ('ACTIVE','INACTIVE','MERGED','ANONYMIZED'));
ALTER TABLE customer.customer ADD CONSTRAINT customer_merged_into_fk FOREIGN KEY (tenant_id, merged_into) REFERENCES customer.customer (tenant_id, id);
ALTER TABLE customer.customer ADD CONSTRAINT customer_merged_state CHECK ((status = 'MERGED') = (merged_into IS NOT NULL));
CREATE INDEX customer_merged_into ON customer.customer (tenant_id, merged_into) WHERE merged_into IS NOT NULL;
-- a merged record is not a customer any more: its mobile may be used again
DROP INDEX customer.customer_mobile_unique;
CREATE UNIQUE INDEX customer_mobile_unique ON customer.customer (tenant_id, mobile) WHERE mobile IS NOT NULL AND NOT shared_mobile AND status NOT IN ('MERGED','ANONYMIZED');
ALTER TABLE customer.category ADD COLUMN default_term_id uuid;   -- a credit term of M09 (validated by the API, no foreign key across modules)

-- ---- UC-346 consent purposes and wording versions ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE customer.consent_purpose (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  code        text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,30}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  description text CHECK (description IS NULL OR length(description) <= 300),
  required_for_service boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  PRIMARY KEY (tenant_id, code)
);
CREATE TABLE customer.consent_wording (
  tenant_id    uuid NOT NULL,
  purpose      text NOT NULL,
  version      integer NOT NULL CHECK (version >= 1),
  language     text NOT NULL CHECK (language IN ('en','hi','mr')),
  wording      text NOT NULL CHECK (length(btrim(wording)) BETWEEN 5 AND 1000),
  effective_from date NOT NULL DEFAULT current_date,
  created_by   uuid,
  PRIMARY KEY (tenant_id, purpose, version, language),
  FOREIGN KEY (tenant_id, purpose) REFERENCES customer.consent_purpose (tenant_id, code)
);
CREATE TRIGGER consent_wording_immutable BEFORE UPDATE OR DELETE ON customer.consent_wording FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
ALTER TABLE customer.consent DROP CONSTRAINT consent_purpose_check;
ALTER TABLE customer.consent ADD COLUMN wording_version integer, ADD COLUMN evidence text CHECK (evidence IS NULL OR length(evidence) <= 300);
ALTER TABLE customer.consent DROP CONSTRAINT IF EXISTS consent_source_check;
ALTER TABLE customer.consent ADD CONSTRAINT consent_source_check CHECK (source IN ('STAFF','OPT_OUT_KEYWORD','OPT_OUT_LINK','IMPORT','PORTAL','CUSTOMER_PREFERENCE'));

-- The default purposes and a first wording. The wording is a DRAFT: Legal and Privacy have to approve it (UC-346-OD-01).
CREATE FUNCTION customer.seed_consent(t uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO customer.consent_purpose (tenant_id, code, name, description, required_for_service) VALUES
    (t, 'TRANSACTIONAL', 'Service messages', 'Bills, receipts, dues and order updates', true),
    (t, 'PROMOTIONAL', 'Offers and greetings', 'Offers, new products, festival and birthday greetings', false),
    (t, 'DATA_ADVISORY', 'Advisory and analytics', 'Using purchase and crop data to give advice and plan stock', false)
  ON CONFLICT DO NOTHING;
  INSERT INTO customer.consent_wording (tenant_id, purpose, version, language, wording) VALUES
    (t, 'TRANSACTIONAL', 1, 'en', 'DRAFT - we may send you bills, receipts, due reminders and order updates about your purchases.'),
    (t, 'PROMOTIONAL', 1, 'en', 'DRAFT - we may send you offers, new product information and greetings. You can stop these at any time.'),
    (t, 'DATA_ADVISORY', 1, 'en', 'DRAFT - we may use your purchase and crop details to give you advice and to plan the stock we keep for you.')
  ON CONFLICT DO NOTHING;
$$;
GRANT EXECUTE ON FUNCTION customer.seed_consent(uuid) TO agro_app;
SELECT customer.seed_consent(id) FROM platform.tenant;
ALTER TABLE customer.consent ADD CONSTRAINT consent_purpose_fk FOREIGN KEY (tenant_id, purpose) REFERENCES customer.consent_purpose (tenant_id, code);

-- ---- UC-347 communication preferences -----------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE customer.communication_preference (
  tenant_id         uuid NOT NULL,
  customer_id       uuid NOT NULL,
  preferred_channel text CHECK (preferred_channel IS NULL OR preferred_channel IN ('SMS','WHATSAPP','EMAIL','CALL')),
  quiet_start       time,
  quiet_end         time,
  max_per_week      integer CHECK (max_per_week IS NULL OR max_per_week BETWEEN 0 AND 100),
  version           integer NOT NULL DEFAULT 1,
  updated_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, customer_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  CONSTRAINT quiet_pair CHECK ((quiet_start IS NULL) = (quiet_end IS NULL))
);

-- ---- UC-155 greetings and UC-G01 local agricultural event calendar -------------------------------------------------------------------------------------------------------
CREATE TABLE customer.agri_event (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  title        text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 120),
  kind         text NOT NULL CHECK (kind IN ('FESTIVAL','MARKET','MELA','FIELD_DAY','SOWING_WINDOW','OTHER')),
  start_date   date NOT NULL,
  end_date     date NOT NULL,
  village_id   uuid,
  territory_id uuid,
  notes        text CHECK (notes IS NULL OR length(notes) <= 500),
  source       text NOT NULL DEFAULT 'ENTERED_BY_STAFF' CHECK (length(source) BETWEEN 2 AND 120),
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CANCELLED')),
  version      integer NOT NULL DEFAULT 1,
  created_by   uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, village_id) REFERENCES customer.village (tenant_id, id),
  FOREIGN KEY (tenant_id, territory_id) REFERENCES customer.territory (tenant_id, id),
  CONSTRAINT event_dates CHECK (end_date >= start_date)
);
CREATE INDEX agri_event_dates ON customer.agri_event (tenant_id, start_date, end_date);
CREATE TABLE customer.greeting_rule (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  occasion    text NOT NULL CHECK (occasion IN ('BIRTHDAY','EVENT','DATE')),
  event_kind  text CHECK (event_kind IS NULL OR event_kind IN ('FESTIVAL','MARKET','MELA','FIELD_DAY','SOWING_WINDOW','OTHER')),
  month       smallint CHECK (month IS NULL OR month BETWEEN 1 AND 12),
  day         smallint CHECK (day IS NULL OR day BETWEEN 1 AND 31),
  channel     text NOT NULL CHECK (channel IN ('SMS','WHATSAPP','EMAIL')),
  template_en text NOT NULL CHECK (length(btrim(template_en)) BETWEEN 3 AND 480),
  template_hi text CHECK (template_hi IS NULL OR length(template_hi) <= 480),
  template_mr text CHECK (template_mr IS NULL OR length(template_mr) <= 480),
  active      boolean NOT NULL DEFAULT true,
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT greeting_shape CHECK ((occasion = 'DATE' AND month IS NOT NULL AND day IS NOT NULL) OR (occasion = 'EVENT' AND event_kind IS NOT NULL) OR occasion = 'BIRTHDAY')
);

-- ---- M14 Communications slice: the outbox that applies consent and preferences before anything is sent ------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS comms;
GRANT USAGE ON SCHEMA comms TO agro_app;
CREATE TABLE comms.message (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  customer_id   uuid NOT NULL,
  channel       text NOT NULL CHECK (channel IN ('SMS','WHATSAPP','EMAIL','CALL')),
  purpose       text NOT NULL,
  template_key  text NOT NULL CHECK (length(template_key) BETWEEN 1 AND 60),
  language      text NOT NULL CHECK (language IN ('en','hi','mr')),
  recipient     text,
  body          text NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  status        text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENT','FAILED','SUPPRESSED')),
  suppress_reason text CHECK (suppress_reason IS NULL OR length(suppress_reason) <= 120),
  error         text CHECK (error IS NULL OR length(error) <= 300),
  attempts      integer NOT NULL DEFAULT 0,
  source_type   text,
  source_id     uuid,
  dedupe_key    text,
  not_before    timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  provider_ref  text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE UNIQUE INDEX message_dedupe ON comms.message (tenant_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX message_queue ON comms.message (tenant_id, status, not_before) WHERE status = 'QUEUED';
CREATE INDEX message_customer ON comms.message (tenant_id, customer_id, created_at DESC);

-- ---- UC-153 bulk customer import -------------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE customer.import_job (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  status       text NOT NULL DEFAULT 'VALIDATED' CHECK (status IN ('VALIDATED','COMMITTED')),
  mode         text CHECK (mode IN ('ALL_OR_NOTHING','ROW_WISE')),
  filename     text CHECK (filename IS NULL OR length(filename) <= 200),
  branch_id    uuid,
  as_on_date   date,
  total_rows   integer NOT NULL CHECK (total_rows BETWEEN 0 AND 5000),
  valid_rows   integer NOT NULL DEFAULT 0,
  duplicate_rows integer NOT NULL DEFAULT 0,
  error_rows   integer NOT NULL DEFAULT 0,
  opening_total numeric(19,4) NOT NULL DEFAULT 0,
  result       jsonb,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE customer.import_row (
  tenant_id uuid NOT NULL,
  job_id    uuid NOT NULL,
  row_no    integer NOT NULL CHECK (row_no >= 1),
  data      jsonb NOT NULL,
  errors    jsonb NOT NULL DEFAULT '[]'::jsonb,
  outcome   text NOT NULL CHECK (outcome IN ('CREATE','DUPLICATE','ERROR','CREATED','SKIPPED','FAILED')),
  customer_id uuid,
  PRIMARY KEY (tenant_id, job_id, row_no),
  FOREIGN KEY (tenant_id, job_id) REFERENCES customer.import_job (tenant_id, id)
);

-- ---- UC-154 duplicate merge, reversible for 7 days ----------------------------------------------------------------------------------------------------------------------
CREATE TABLE customer.merge_log (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  survivor_id  uuid NOT NULL,
  merged_id    uuid NOT NULL,
  reason       text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  field_choices jsonb NOT NULL DEFAULT '{}'::jsonb,
  snapshot     jsonb NOT NULL,
  moved        jsonb NOT NULL DEFAULT '{}'::jsonb,
  ledger       jsonb,
  status       text NOT NULL DEFAULT 'MERGED' CHECK (status IN ('MERGED','UNDONE')),
  merged_by    uuid,
  merged_at    timestamptz NOT NULL DEFAULT now(),
  undone_by    uuid,
  undone_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, survivor_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, merged_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX merge_log_survivor ON customer.merge_log (tenant_id, survivor_id);

-- ---- UC-156 / UC-350 segments (definitions only: membership is always computed from the rules) --------------------------------------------------------------------------
CREATE TABLE customer.segment (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  name_key    text NOT NULL,
  rules       jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name_key)
);

-- ---- UC-160 anonymisation requests ------------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE customer.privacy_request (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  customer_id  uuid NOT NULL,
  customer_code text NOT NULL,
  reason       text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  summary      jsonb NOT NULL,
  requested_by uuid,
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE TRIGGER privacy_request_immutable BEFORE UPDATE OR DELETE ON customer.privacy_request FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-345 loyalty tiers -------------------------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE customer.loyalty_tier (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 40),
  name_key     text NOT NULL,
  tier_rank    integer NOT NULL CHECK (tier_rank BETWEEN 1 AND 20),
  min_spend    numeric(19,4) NOT NULL DEFAULT 0 CHECK (min_spend >= 0),
  min_invoices integer NOT NULL DEFAULT 0 CHECK (min_invoices >= 0),
  discount_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  benefits     text CHECK (benefits IS NULL OR length(benefits) <= 300),
  grace_days   integer NOT NULL DEFAULT 30 CHECK (grace_days BETWEEN 0 AND 365),
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  version      integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name_key),
  UNIQUE (tenant_id, tier_rank)
);
CREATE TABLE customer.loyalty_account (
  tenant_id   uuid NOT NULL,
  customer_id uuid NOT NULL,
  tier_id     uuid,
  points      bigint NOT NULL DEFAULT 0,
  below_since date,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  last_spend  numeric(19,4) NOT NULL DEFAULT 0,
  last_invoices integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, customer_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, tier_id) REFERENCES customer.loyalty_tier (tenant_id, id)
);
-- The points ledger is append-only (UC-345): a correction is a new row.
CREATE TABLE customer.loyalty_ledger (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  customer_id uuid NOT NULL,
  points      integer NOT NULL CHECK (points <> 0),
  reason      text NOT NULL CHECK (length(btrim(reason)) BETWEEN 2 AND 200),
  ref         text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX loyalty_ledger_customer ON customer.loyalty_ledger (tenant_id, customer_id, created_at DESC);
CREATE TRIGGER loyalty_ledger_immutable BEFORE UPDATE OR DELETE ON customer.loyalty_ledger FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TABLE customer.loyalty_tier_history (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  customer_id uuid NOT NULL,
  from_tier_id uuid,
  to_tier_id  uuid,
  reason      text NOT NULL CHECK (length(reason) <= 300),
  spend       numeric(19,4) NOT NULL DEFAULT 0,
  invoices    integer NOT NULL DEFAULT 0,
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX loyalty_history_customer ON customer.loyalty_tier_history (tenant_id, customer_id, at DESC);
CREATE TRIGGER loyalty_history_immutable BEFORE UPDATE OR DELETE ON customer.loyalty_tier_history FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-159 customer self-service portal ------------------------------------------------------------------------------------------------------------------------------------------
-- One-time codes and sessions are stored as hashes only. A session belongs to ONE customer of ONE franchise.
CREATE TABLE customer.portal_otp (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  customer_id uuid NOT NULL,
  code_hash   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX portal_otp_customer ON customer.portal_otp (tenant_id, customer_id, created_at DESC);
CREATE TABLE customer.portal_session (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  customer_id uuid NOT NULL,
  token_hash  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);

-- ---- permissions that this slice adds ----------------------------------------------------------------------------------------------------------------------------------------------------
INSERT INTO identity.permission (code, module, description) VALUES
  ('customer.portal.manage', 'customer', 'Enable the self-service portal for a customer and read its sign-in log (UC-159)');
INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, 'customer.portal.manage' FROM identity.role r WHERE r.is_system AND r.system_key = 'franchise_admin' ON CONFLICT DO NOTHING;

SELECT shared.apply_tenant_rls('customer.consent_purpose');
SELECT shared.apply_tenant_rls('customer.consent_wording');
SELECT shared.apply_tenant_rls('customer.communication_preference');
SELECT shared.apply_tenant_rls('customer.agri_event');
SELECT shared.apply_tenant_rls('customer.greeting_rule');
SELECT shared.apply_tenant_rls('comms.message');
SELECT shared.apply_tenant_rls('customer.import_job');
SELECT shared.apply_tenant_rls('customer.import_row');
SELECT shared.apply_tenant_rls('customer.merge_log');
SELECT shared.apply_tenant_rls('customer.segment');
SELECT shared.apply_tenant_rls('customer.privacy_request');
SELECT shared.apply_tenant_rls('customer.loyalty_tier');
SELECT shared.apply_tenant_rls('customer.loyalty_account');
SELECT shared.apply_tenant_rls('customer.loyalty_ledger');
SELECT shared.apply_tenant_rls('customer.loyalty_tier_history');
SELECT shared.apply_tenant_rls('customer.portal_otp');
SELECT shared.apply_tenant_rls('customer.portal_session');
GRANT SELECT, INSERT, UPDATE ON customer.consent_purpose, customer.communication_preference, customer.agri_event, customer.greeting_rule, comms.message, customer.import_job, customer.import_row,
  customer.merge_log, customer.segment, customer.loyalty_tier, customer.loyalty_account, customer.portal_otp, customer.portal_session TO agro_app;
GRANT SELECT, INSERT ON customer.consent_wording, customer.privacy_request, customer.loyalty_ledger, customer.loyalty_tier_history TO agro_app;
GRANT UPDATE (merged_into, status, anonymized_at) ON customer.customer TO agro_app;

-- Interactions are history, but an erasure request (UC-160) has to be able to blank the personal text in them. The application sets this flag for the length of that one transaction.
DROP TRIGGER interaction_immutable ON customer.interaction;
CREATE FUNCTION customer.interaction_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND current_setting('customer.anonymizing', true) = 'on' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_RECORD: % on %.% is not allowed', TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME;
END $$;
CREATE TRIGGER interaction_guard BEFORE UPDATE OR DELETE ON customer.interaction FOR EACH ROW EXECUTE FUNCTION customer.interaction_guard();
GRANT UPDATE ON customer.interaction TO agro_app;
ALTER TABLE customer.interaction DROP CONSTRAINT interaction_geo_visit_only;
ALTER TABLE customer.interaction ALTER COLUMN notes DROP NOT NULL, DROP CONSTRAINT IF EXISTS interaction_notes_check;
ALTER TABLE customer.interaction ADD CONSTRAINT interaction_geo_visit_only CHECK ((geo_lat IS NULL AND geo_lng IS NULL) OR kind = 'VISIT');
