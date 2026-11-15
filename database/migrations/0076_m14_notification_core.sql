-- 0076 M14 notification core (Prompt 11): a real message lifecycle, one append-only row per delivery attempt, and versioned templates.
-- Additive only: existing statuses keep their meaning, no column is removed, no row is rewritten.
--
-- Lifecycle of comms.message.status:
--   QUEUED -> PROCESSING (claimed by one worker) -> SENT | QUEUED (retry, not_before moved out) | FAILED | UNKNOWN
--   QUEUED -> SUPPRESSED | CANCELLED | EXPIRED
--   UNKNOWN = the provider may or may not have received it (a worker died or the call timed out after it was made). It is never retried blindly; an operator resolves it.
--   SENT means "the provider accepted it", never "the person received it"; receipt is delivery_status (PENDING / DELIVERED / UNDELIVERED).

-- ---- 1. message: new states and the columns they need -----------------------------------------------------------------------------------------------------------
ALTER TABLE comms.message DROP CONSTRAINT message_status_check;
ALTER TABLE comms.message ADD CONSTRAINT message_status_check
  CHECK (status IN ('QUEUED','PROCESSING','SENT','FAILED','SUPPRESSED','CANCELLED','EXPIRED','UNKNOWN'));
ALTER TABLE comms.message ADD COLUMN claimed_at          timestamptz;                       -- set while PROCESSING; a claim that stays old is a dead worker
ALTER TABLE comms.message ADD COLUMN expires_at          timestamptz;                       -- a message still unsent at this time becomes EXPIRED instead of going out late
ALTER TABLE comms.message ADD COLUMN failure_class       text CHECK (failure_class IS NULL OR failure_class IN ('PERMANENT','TRANSIENT','UNKNOWN','EXHAUSTED'));
ALTER TABLE comms.message ADD COLUMN template_version_id uuid;                              -- the exact template version the text was rendered from
ALTER TABLE comms.message ADD COLUMN status_changed_at   timestamptz NOT NULL DEFAULT now();
ALTER TABLE comms.message ADD CONSTRAINT message_processing_claim CHECK ((status = 'PROCESSING') = (claimed_at IS NOT NULL));
CREATE INDEX message_stale_claim ON comms.message (tenant_id, claimed_at) WHERE status = 'PROCESSING';

-- ---- 2. one row per delivery attempt (append-only) ---------------------------------------------------------------------------------------------------------------
CREATE TABLE comms.delivery_attempt (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  message_id   uuid NOT NULL,
  attempt_no   integer NOT NULL CHECK (attempt_no >= 1),
  provider     text NOT NULL CHECK (length(provider) BETWEEN 1 AND 40),
  outcome      text NOT NULL CHECK (outcome IN ('ACCEPTED','REJECTED','TRANSIENT_FAILURE','UNKNOWN')),
  error_class  text CHECK (error_class IS NULL OR length(error_class) <= 40),
  error        text CHECK (error IS NULL OR length(error) <= 300),                            -- never the message text or a credential
  provider_ref text CHECK (provider_ref IS NULL OR length(provider_ref) <= 120),
  latency_ms   integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, message_id) REFERENCES comms.message (tenant_id, id)
);
CREATE UNIQUE INDEX delivery_attempt_no ON comms.delivery_attempt (tenant_id, message_id, attempt_no);
CREATE TRIGGER delivery_attempt_immutable BEFORE UPDATE OR DELETE ON comms.delivery_attempt FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('comms.delivery_attempt');
GRANT SELECT, INSERT ON comms.delivery_attempt TO agro_app;

-- ---- 3. templates: a template has versions, a version never changes -------------------------------------------------------------------------------------------------
CREATE TABLE comms.template (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  key            text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9._-]{1,59}$'),
  channel        text NOT NULL CHECK (channel IN ('SMS','WHATSAPP','EMAIL','CALL')),
  purpose        text NOT NULL CHECK (length(purpose) BETWEEN 2 AND 40),                      -- the consent purpose the template is sent under
  status         text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RETIRED')),
  active_version integer CHECK (active_version IS NULL OR active_version >= 1),
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX template_key ON comms.template (tenant_id, key, channel);
SELECT shared.apply_tenant_rls('comms.template');
GRANT SELECT, INSERT, UPDATE ON comms.template TO agro_app;

CREATE TABLE comms.template_version (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  template_id uuid NOT NULL,
  version     integer NOT NULL CHECK (version >= 1),
  bodies      jsonb NOT NULL,                                                                 -- {"en": "...", "hi": "...", "mr": "..."}; en is required, {{name}} marks a variable
  variables   jsonb NOT NULL,                                                                 -- [{"name": "ticketNo", "required": true}]
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES comms.template (tenant_id, id),
  CONSTRAINT template_version_en CHECK (jsonb_typeof(bodies) = 'object' AND bodies ? 'en'),
  CONSTRAINT template_version_vars CHECK (jsonb_typeof(variables) = 'array')
);
CREATE UNIQUE INDEX template_version_no ON comms.template_version (tenant_id, template_id, version);
CREATE TRIGGER template_version_immutable BEFORE UPDATE OR DELETE ON comms.template_version FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('comms.template_version');
GRANT SELECT, INSERT ON comms.template_version TO agro_app;

ALTER TABLE comms.message ADD CONSTRAINT message_template_version_fk FOREIGN KEY (tenant_id, template_version_id) REFERENCES comms.template_version (tenant_id, id);
