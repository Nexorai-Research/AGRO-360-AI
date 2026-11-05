-- 0020 M08 Customer, Farmer & Crop Planning, slice 2: interactions and follow-up tasks (UC-149), complaints with SLA and workflow (UC-150, UC-151, UC-344), KYC documents with an access log
-- (UC-146), farmer groups (UC-152, UC-348), households and contacts (UC-336), crop input applications (UC-340), service cases (UC-342) and expert bookings (UC-343).
-- Same rules as earlier migrations: tenant_id on every row, composite keys, RLS forced, history and logs append-only, personal files never leave the database unencrypted
-- (KYC content is encrypted by the application before it is stored).


-- ---- attachments (photos of interactions, complaints and service cases; at most 5 each, 1 MB each) ---------------------------------------------------------------
CREATE TABLE customer.attachment (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  owner_type   text NOT NULL CHECK (owner_type IN ('INTERACTION','COMPLAINT','SERVICE_CASE')),
  owner_id     uuid NOT NULL,
  filename     text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png')),
  size_bytes   integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 1048576),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content      bytea NOT NULL,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX attachment_owner ON customer.attachment (tenant_id, owner_type, owner_id);
CREATE TRIGGER attachment_immutable BEFORE UPDATE ON customer.attachment FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-149 interactions and follow-up tasks ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE customer.interaction (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  customer_id     uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('CALL','VISIT','SHOP_VISIT')),
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  notes           text NOT NULL CHECK (length(btrim(notes)) BETWEEN 1 AND 2000),
  crop_issue      text CHECK (crop_issue IS NULL OR length(crop_issue) <= 500),
  advice          text CHECK (advice IS NULL OR length(advice) <= 1000),
  geo_lat         numeric(5,2) CHECK (geo_lat IS NULL OR geo_lat BETWEEN -90 AND 90),
  geo_lng         numeric(6,2) CHECK (geo_lng IS NULL OR geo_lng BETWEEN -180 AND 180),
  follow_up_on    date,
  officer_user_id uuid,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  CONSTRAINT interaction_geo_visit_only CHECK ((geo_lat IS NULL AND geo_lng IS NULL) OR (kind = 'VISIT' AND geo_lat IS NOT NULL AND geo_lng IS NOT NULL))
);
CREATE INDEX interaction_customer ON customer.interaction (tenant_id, customer_id, occurred_at DESC);
CREATE TRIGGER interaction_immutable BEFORE UPDATE OR DELETE ON customer.interaction FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

CREATE TABLE customer.follow_up_task (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  customer_id   uuid NOT NULL,
  source_type   text NOT NULL CHECK (source_type IN ('INTERACTION','SERVICE_CASE','COMPLAINT','BOOKING')),
  source_id     uuid NOT NULL,
  title         text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  due_on        date NOT NULL,
  assignee_user_id uuid,
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','DONE','CANCELLED')),
  done_at       timestamptz,
  done_note     text CHECK (done_note IS NULL OR length(done_note) <= 500),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  version       integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX follow_up_open ON customer.follow_up_task (tenant_id, assignee_user_id, due_on) WHERE status = 'OPEN';
CREATE INDEX follow_up_customer ON customer.follow_up_task (tenant_id, customer_id);

-- ---- UC-150 / UC-151 / UC-344 complaints ------------------------------------------------------------------------------------------------------------------------
-- Resolution targets by severity (UC-344-OD-01 is still open: these are PROPOSED defaults, editable per franchise).
CREATE TABLE customer.sla_policy (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  severity  text NOT NULL CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  hours     integer NOT NULL CHECK (hours BETWEEN 1 AND 2160),
  PRIMARY KEY (tenant_id, severity)
);
CREATE TABLE customer.complaint (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  ticket_no       text NOT NULL CHECK (ticket_no ~ '^CMP-[0-9]{5,}$'),
  customer_id     uuid NOT NULL,
  category        text NOT NULL CHECK (category IN ('PRODUCT_QUALITY','GERMINATION','EFFICACY','SERVICE','DELIVERY','PRICING','OTHER')),
  severity        text NOT NULL DEFAULT 'MEDIUM' CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  description     text NOT NULL CHECK (length(btrim(description)) BETWEEN 3 AND 2000),
  sku_id          uuid,
  batch_id        uuid,
  batch_no        text CHECK (batch_no IS NULL OR length(batch_no) <= 60),
  invoice_id      uuid,
  invoice_number  text CHECK (invoice_number IS NULL OR length(invoice_number) <= 40),
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','ESCALATED_SUPPLIER','RESOLVED','CLOSED')),
  assignee_user_id uuid,
  sla_due_at      timestamptz NOT NULL,
  sla_breached_at timestamptz,
  escalated_to_owner boolean NOT NULL DEFAULT false,
  resolution_type text CHECK (resolution_type IS NULL OR resolution_type IN ('REPLACEMENT','CREDIT_NOTE','ADVICE','REFUND','OTHER')),
  resolution_text text CHECK (resolution_text IS NULL OR length(resolution_text) <= 2000),
  resolved_at     timestamptz,
  closed_at       timestamptz,
  rating          smallint CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  reopened_count  integer NOT NULL DEFAULT 0,
  supplier_claim_ref text CHECK (supplier_claim_ref IS NULL OR length(supplier_claim_ref) <= 80),
  version         integer NOT NULL DEFAULT 1,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, ticket_no),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  CONSTRAINT complaint_resolved_needs_text CHECK (status NOT IN ('RESOLVED','CLOSED') OR (resolution_text IS NOT NULL AND length(btrim(resolution_text)) > 0))
);
CREATE INDEX complaint_customer ON customer.complaint (tenant_id, customer_id, created_at DESC);
CREATE INDEX complaint_open ON customer.complaint (tenant_id, sla_due_at) WHERE status IN ('OPEN','IN_PROGRESS','ESCALATED_SUPPLIER');
CREATE INDEX complaint_batch ON customer.complaint (tenant_id, batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX complaint_batch_no ON customer.complaint (tenant_id, lower(batch_no)) WHERE batch_no IS NOT NULL;

CREATE TABLE customer.complaint_event (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  complaint_id uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('CREATED','COMMENT','STATUS','ASSIGN','ESCALATE','SLA_BREACH','CLAIM','RATING','REOPEN')),
  from_status  text,
  to_status    text,
  text         text CHECK (text IS NULL OR length(text) <= 2000),
  actor_id     uuid,
  at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, complaint_id) REFERENCES customer.complaint (tenant_id, id)
);
CREATE INDEX complaint_event_complaint ON customer.complaint_event (tenant_id, complaint_id, at);
CREATE TRIGGER complaint_event_immutable BEFORE UPDATE OR DELETE ON customer.complaint_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

CREATE FUNCTION customer.seed_sla(t uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO customer.sla_policy (tenant_id, severity, hours) VALUES (t,'LOW',120),(t,'MEDIUM',72),(t,'HIGH',48),(t,'CRITICAL',24) ON CONFLICT DO NOTHING;
$$;
GRANT EXECUTE ON FUNCTION customer.seed_sla(uuid) TO agro_app;

-- ---- UC-146 KYC documents ------------------------------------------------------------------------------------------------------------------------------------------
-- The identifier is stored masked only; the file is stored encrypted (AES-256-GCM, done by the application with a key that is not in the database).
CREATE TABLE customer.kyc_document (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  customer_id   uuid NOT NULL,
  doc_type      text NOT NULL CHECK (doc_type IN ('AADHAAR','PAN','VOTER_ID','DRIVING_LICENCE','PASSPORT','LAND_RECORD','BANK_PASSBOOK','OTHER')),
  number_masked text CHECK (number_masked IS NULL OR length(number_masked) <= 40),
  expires_on    date,
  filename      text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  content_type  text NOT NULL CHECK (content_type IN ('application/pdf','image/jpeg','image/png')),
  size_bytes    integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 2097152),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_enc   bytea NOT NULL,
  status        text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REMOVED')),
  uploaded_by   uuid,
  uploaded_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX kyc_customer ON customer.kyc_document (tenant_id, customer_id);
CREATE TABLE customer.kyc_access_log (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  customer_id uuid NOT NULL,
  document_id uuid,
  actor_id    uuid,
  action      text NOT NULL CHECK (action IN ('LIST','VIEW','DOWNLOAD','UPLOAD','DENIED','REMOVE')),
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX kyc_log_customer ON customer.kyc_access_log (tenant_id, customer_id, at DESC);
CREATE TRIGGER kyc_log_immutable BEFORE UPDATE OR DELETE ON customer.kyc_access_log FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- ---- UC-152 / UC-348 farmer groups, FPOs and cooperatives -------------------------------------------------------------------------------------------------------
CREATE TABLE customer.customer_group (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  code        text NOT NULL CHECK (code ~ '^GRP-[0-9]{4,}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  name_key    text NOT NULL,
  kind        text NOT NULL DEFAULT 'FARMER_GROUP' CHECK (kind IN ('FARMER_GROUP','FPO','SHG','COOPERATIVE','OTHER')),
  leader_customer_id uuid,
  account_customer_id uuid,
  exposure_limit numeric(19,4) CHECK (exposure_limit IS NULL OR exposure_limit >= 0),
  notes       text CHECK (notes IS NULL OR length(notes) <= 500),
  status      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISSOLVED')),
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, leader_customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, account_customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE UNIQUE INDEX group_name_active ON customer.customer_group (tenant_id, name_key) WHERE status = 'ACTIVE';
CREATE TABLE customer.customer_group_member (
  tenant_id   uuid NOT NULL,
  group_id    uuid NOT NULL,
  customer_id uuid NOT NULL,
  role        text NOT NULL DEFAULT 'MEMBER' CHECK (role IN ('MEMBER','LEADER','TREASURER','SECRETARY')),
  joined_on   date NOT NULL DEFAULT current_date,
  left_on     date,
  PRIMARY KEY (tenant_id, group_id, customer_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES customer.customer_group (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX group_member_customer ON customer.customer_group_member (tenant_id, customer_id) WHERE left_on IS NULL;

-- ---- UC-336 households and contacts ------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE customer.household (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  decision_maker_customer_id uuid,
  payer_customer_id uuid,
  notes       text CHECK (notes IS NULL OR length(notes) <= 500),
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, decision_maker_customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, payer_customer_id) REFERENCES customer.customer (tenant_id, id)
);
-- A person belongs to one household (members stay separate customers).
CREATE TABLE customer.household_member (
  tenant_id    uuid NOT NULL,
  household_id uuid NOT NULL,
  customer_id  uuid NOT NULL,
  relationship text NOT NULL DEFAULT 'OTHER' CHECK (relationship IN ('SELF','SPOUSE','PARENT','CHILD','SIBLING','RELATIVE','OTHER')),
  PRIMARY KEY (tenant_id, household_id, customer_id),
  UNIQUE (tenant_id, customer_id),
  FOREIGN KEY (tenant_id, household_id) REFERENCES customer.household (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE TABLE customer.contact (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  customer_id uuid NOT NULL,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  phone       text NOT NULL CHECK (phone ~ '^[0-9]{10}$'),
  relation    text CHECK (relation IS NULL OR length(relation) <= 40),
  is_primary  boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REMOVED')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE UNIQUE INDEX contact_phone ON customer.contact (tenant_id, customer_id, phone) WHERE status = 'ACTIVE';

-- ---- UC-340 crop input application history -------------------------------------------------------------------------------------------------------------------------
CREATE TABLE customer.application_record (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  customer_id  uuid NOT NULL,
  plot_id      uuid,
  crop_plan_id uuid,
  sku_id       uuid,
  product_name text NOT NULL CHECK (length(btrim(product_name)) BETWEEN 1 AND 160),
  batch_no     text CHECK (batch_no IS NULL OR length(batch_no) <= 60),
  invoice_id   uuid,
  invoice_number text CHECK (invoice_number IS NULL OR length(invoice_number) <= 40),
  qty          numeric(14,3) NOT NULL CHECK (qty > 0),
  unit         text NOT NULL CHECK (length(btrim(unit)) BETWEEN 1 AND 20),
  area_acres   numeric(14,4) CHECK (area_acres IS NULL OR area_acres > 0),
  applied_on   date NOT NULL,
  method       text CHECK (method IS NULL OR length(method) <= 60),
  applicator   text CHECK (applicator IS NULL OR length(applicator) <= 80),
  source       text NOT NULL DEFAULT 'REPORTED' CHECK (source IN ('REPORTED','STAFF_OBSERVED')),
  regulated    boolean NOT NULL DEFAULT false,
  regulated_check text CHECK (regulated_check IS NULL OR length(regulated_check) <= 300),
  verified_at  timestamptz,
  verified_by  uuid,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, plot_id) REFERENCES customer.plot (tenant_id, id),
  FOREIGN KEY (tenant_id, crop_plan_id) REFERENCES customer.crop_plan (tenant_id, id)
);
CREATE INDEX application_customer ON customer.application_record (tenant_id, customer_id, applied_on DESC);
CREATE INDEX application_batch ON customer.application_record (tenant_id, lower(batch_no)) WHERE batch_no IS NOT NULL;
-- Immutable once verified (UC-340): the database refuses to change or remove a verified record.
CREATE FUNCTION customer.application_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.verified_at IS NOT NULL THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: a verified application record cannot be changed';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER application_guard BEFORE UPDATE OR DELETE ON customer.application_record FOR EACH ROW EXECUTE FUNCTION customer.application_guard();

-- ---- UC-342 service cases ------------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE customer.service_case (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL,
  case_no       text NOT NULL CHECK (case_no ~ '^SVC-[0-9]{5,}$'),
  customer_id   uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('QUERY','VISIT','ADVICE')),
  query_text    text NOT NULL CHECK (length(btrim(query_text)) BETWEEN 1 AND 2000),
  advice_text   text CHECK (advice_text IS NULL OR length(advice_text) <= 2000),
  advice_source text CHECK (advice_source IS NULL OR advice_source IN ('APPROVED_SOURCE','EXPERT_PROVIDED')),
  advice_reference text CHECK (advice_reference IS NULL OR length(advice_reference) <= 200),
  outcome       text CHECK (outcome IS NULL OR length(outcome) <= 500),
  crop_plan_id  uuid,
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','FOLLOW_UP','CLOSED')),
  follow_up_on  date,
  agronomist_user_id uuid,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, case_no),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, crop_plan_id) REFERENCES customer.crop_plan (tenant_id, id),
  -- advice must name where it comes from: an approved source (with its reference) or an expert (UC-342 rule)
  CONSTRAINT service_advice_has_source CHECK (advice_text IS NULL OR (advice_source IS NOT NULL AND advice_reference IS NOT NULL))
);
CREATE INDEX service_case_customer ON customer.service_case (tenant_id, customer_id, created_at DESC);

-- ---- UC-343 expert consultation booking -------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE customer.service_type (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  name_key     text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('CONSULTATION','DEMONSTRATION','SAMPLING')),
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 15 AND 480),
  fee          numeric(19,4) NOT NULL DEFAULT 0 CHECK (fee >= 0),
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  version      integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name_key)
);
CREATE TABLE customer.expert_slot (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  expert_user_id uuid NOT NULL,
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CANCELLED')),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT slot_order CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '8 hours')
);
CREATE INDEX slot_expert ON customer.expert_slot (tenant_id, expert_user_id, starts_at);
CREATE TABLE customer.booking (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  booking_no   text NOT NULL CHECK (booking_no ~ '^BKG-[0-9]{5,}$'),
  slot_id      uuid NOT NULL,
  customer_id  uuid NOT NULL,
  service_type_id uuid NOT NULL,
  status       text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','CONFIRMED','CANCELLED','COMPLETED','NO_SHOW')),
  notes        text CHECK (notes IS NULL OR length(notes) <= 500),
  outcome      text CHECK (outcome IS NULL OR length(outcome) <= 1000),
  fee          numeric(19,4) NOT NULL DEFAULT 0,
  late_cancel  boolean NOT NULL DEFAULT false,
  cancel_reason text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 300),
  reminder_at  timestamptz,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, booking_no),
  FOREIGN KEY (tenant_id, slot_id) REFERENCES customer.expert_slot (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id),
  FOREIGN KEY (tenant_id, service_type_id) REFERENCES customer.service_type (tenant_id, id)
);
-- A slot holds at most one live booking: the database refuses a second one (UC-343: no double booking).
CREATE UNIQUE INDEX booking_slot_live ON customer.booking (tenant_id, slot_id) WHERE status IN ('REQUESTED','CONFIRMED');
CREATE INDEX booking_customer ON customer.booking (tenant_id, customer_id);

SELECT customer.seed_sla(id) FROM platform.tenant;

SELECT shared.apply_tenant_rls('customer.attachment');
SELECT shared.apply_tenant_rls('customer.interaction');
SELECT shared.apply_tenant_rls('customer.follow_up_task');
SELECT shared.apply_tenant_rls('customer.sla_policy');
SELECT shared.apply_tenant_rls('customer.complaint');
SELECT shared.apply_tenant_rls('customer.complaint_event');
SELECT shared.apply_tenant_rls('customer.kyc_document');
SELECT shared.apply_tenant_rls('customer.kyc_access_log');
SELECT shared.apply_tenant_rls('customer.customer_group');
SELECT shared.apply_tenant_rls('customer.customer_group_member');
SELECT shared.apply_tenant_rls('customer.household');
SELECT shared.apply_tenant_rls('customer.household_member');
SELECT shared.apply_tenant_rls('customer.contact');
SELECT shared.apply_tenant_rls('customer.application_record');
SELECT shared.apply_tenant_rls('customer.service_case');
SELECT shared.apply_tenant_rls('customer.service_type');
SELECT shared.apply_tenant_rls('customer.expert_slot');
SELECT shared.apply_tenant_rls('customer.booking');
GRANT SELECT, INSERT ON customer.attachment, customer.interaction, customer.complaint_event, customer.kyc_access_log TO agro_app;
GRANT DELETE ON customer.attachment TO agro_app;
GRANT SELECT, INSERT, UPDATE ON customer.follow_up_task, customer.sla_policy, customer.complaint, customer.kyc_document, customer.customer_group, customer.household,
  customer.contact, customer.application_record, customer.service_case, customer.service_type, customer.expert_slot, customer.booking TO agro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON customer.customer_group_member, customer.household_member TO agro_app;
GRANT DELETE ON customer.application_record TO agro_app;
