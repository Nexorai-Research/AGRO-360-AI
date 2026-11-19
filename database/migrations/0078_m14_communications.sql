-- 0078 M14 Communications & Notifications, slice 2 (UC-241..248): templates with approval, channel settings, notification centre, alert rules, opt-out list, campaigns, delivery-log columns.
-- Builds on the outbox of 0021 and the notification core of 0076 (message lifecycle, comms.template, comms.delivery_attempt); this file is additive and must run after both. ADR: not yet written (0017 is taken by M13).
-- Provider credentials are stored encrypted (key outside the database) and only the last four characters are ever returned.
-- Every table has tenant_id, forced row-level security and composite keys, like the rest of the system.

-- ---- delivery log: the outbox becomes the delivery log (UC-248) -------------------------------------------------------------------------------------------------------------
-- The status set is the union of 0076's lifecycle (PROCESSING, CANCELLED, EXPIRED, UNKNOWN) and this slice's provider receipts (DELIVERED, READ, BLOCKED); 0076's message_processing_claim stays valid.
ALTER TABLE comms.message DROP CONSTRAINT message_status_check;
ALTER TABLE comms.message
  ADD CONSTRAINT message_status_check CHECK (status IN ('QUEUED','PROCESSING','SENT','DELIVERED','READ','FAILED','SUPPRESSED','BLOCKED','CANCELLED','EXPIRED','UNKNOWN')),
  ADD COLUMN IF NOT EXISTS template_id   uuid,
  ADD COLUMN IF NOT EXISTS campaign_id   uuid,
  ADD COLUMN IF NOT EXISTS provider      text CHECK (provider IS NULL OR length(provider) <= 40),
  ADD COLUMN IF NOT EXISTS cost          numeric(12,4) CHECK (cost IS NULL OR cost >= 0),
  ADD COLUMN IF NOT EXISTS delivered_at  timestamptz,
  ADD COLUMN IF NOT EXISTS read_at       timestamptz,
  ADD COLUMN IF NOT EXISTS failed_at     timestamptz;
CREATE INDEX IF NOT EXISTS message_provider_ref ON comms.message (tenant_id, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS message_campaign ON comms.message (tenant_id, campaign_id) WHERE campaign_id IS NOT NULL;

-- ---- UC-241 message templates: one row per version, a new version needs approval again, the old approved one keeps being used until then -----------------------------------
CREATE TABLE comms.message_template (
  tenant_id            uuid NOT NULL REFERENCES platform.tenant(id),
  id                   uuid NOT NULL,
  event_key            text NOT NULL CHECK (event_key ~ '^[A-Z][A-Z0-9_]{2,39}$'),
  channel              text NOT NULL CHECK (channel IN ('SMS','WHATSAPP','EMAIL','IN_APP')),
  language             text NOT NULL CHECK (language IN ('en','hi','mr')),
  version              integer NOT NULL CHECK (version >= 1),
  subject              text CHECK (subject IS NULL OR length(btrim(subject)) BETWEEN 1 AND 150),
  body                 text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  status               text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','RETIRED')),
  provider_template_id text CHECK (provider_template_id IS NULL OR length(provider_template_id) <= 120),
  provider_status      text NOT NULL DEFAULT 'NOT_REQUIRED' CHECK (provider_status IN ('NOT_REQUIRED','PENDING','APPROVED','REJECTED')),
  provider_note        text CHECK (provider_note IS NULL OR length(provider_note) <= 300),
  created_by           uuid,
  approved_by          uuid,
  approved_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, event_key, channel, language, version),
  CONSTRAINT email_has_subject CHECK (channel <> 'EMAIL' OR subject IS NOT NULL),
  CONSTRAINT approval_pair CHECK ((status = 'APPROVED') = (approved_at IS NOT NULL) OR status = 'RETIRED')
);
CREATE INDEX message_template_lookup ON comms.message_template (tenant_id, event_key, channel, language, status);
SELECT shared.apply_tenant_rls('comms.message_template');
GRANT SELECT, INSERT, UPDATE ON comms.message_template TO agro_app;

-- ---- UC-242/243/244 channel configuration per franchise (credentials encrypted) -------------------------------------------------------------------------------------------
CREATE TABLE comms.channel_config (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  channel         text NOT NULL CHECK (channel IN ('SMS','WHATSAPP','EMAIL')),
  provider        text NOT NULL CHECK (length(btrim(provider)) BETWEEN 2 AND 40),
  enabled         boolean NOT NULL DEFAULT false,
  sender_id       text CHECK (sender_id IS NULL OR length(sender_id) <= 40),
  entity_id       text CHECK (entity_id IS NULL OR length(entity_id) <= 40),
  from_address    text CHECK (from_address IS NULL OR length(from_address) <= 150),
  settings        jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_enc      bytea,
  secret_last4    text CHECK (secret_last4 IS NULL OR length(secret_last4) = 4),
  webhook_enc     bytea,
  cost_per_message numeric(12,4) NOT NULL DEFAULT 0 CHECK (cost_per_message >= 0),
  version         integer NOT NULL DEFAULT 1,
  updated_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, channel)
);
SELECT shared.apply_tenant_rls('comms.channel_config');
GRANT SELECT, INSERT, UPDATE ON comms.channel_config TO agro_app;

-- ---- UC-245 in-app notification centre: a user sees only their own -------------------------------------------------------------------------------------------------------
CREATE TABLE comms.notification (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  user_id     uuid NOT NULL,
  category    text NOT NULL CHECK (category IN ('ALERT','APPROVAL','REMINDER','SYSTEM')),
  event_key   text,
  title       text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 150),
  body        text CHECK (body IS NULL OR length(body) <= 1000),
  link        text CHECK (link IS NULL OR (link ~ '^/[A-Za-z0-9/_.?=&#%-]*$' AND length(link) <= 300)),
  severity    text NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO','WARNING','CRITICAL')),
  dedupe_key  text,
  read_at     timestamptz,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX notification_dedupe ON comms.notification (tenant_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX notification_inbox ON comms.notification (tenant_id, user_id, created_at DESC) WHERE archived_at IS NULL;
CREATE INDEX notification_unread ON comms.notification (tenant_id, user_id) WHERE read_at IS NULL AND archived_at IS NULL;
SELECT shared.apply_tenant_rls('comms.notification');
GRANT SELECT, INSERT, UPDATE ON comms.notification TO agro_app;

-- ---- UC-246 configurable event alerts: who gets which event on which channel ---------------------------------------------------------------------------------------------
CREATE TABLE comms.notification_rule (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  event_key   text NOT NULL CHECK (event_key ~ '^[A-Z][A-Z0-9_]{2,39}$'),
  audience    text NOT NULL CHECK (audience ~ '^(role|user):[A-Za-z0-9_-]{2,60}$'),
  channel     text NOT NULL CHECK (channel IN ('IN_APP','SMS','WHATSAPP','EMAIL')),
  digest      boolean NOT NULL DEFAULT false,
  threshold   numeric(19,4) CHECK (threshold IS NULL OR threshold >= 0),
  enabled     boolean NOT NULL DEFAULT true,
  is_default  boolean NOT NULL DEFAULT false,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, event_key, audience, channel)
);
SELECT shared.apply_tenant_rls('comms.notification_rule');
GRANT SELECT, INSERT, UPDATE, DELETE ON comms.notification_rule TO agro_app;

-- ---- UC-248 opt-out list per channel (an address that must not be contacted, whatever the consent says) ------------------------------------------------------------------------
CREATE TABLE comms.opt_out (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  channel    text NOT NULL CHECK (channel IN ('SMS','WHATSAPP','EMAIL')),
  address    text NOT NULL CHECK (length(btrim(address)) BETWEEN 3 AND 150),
  reason     text NOT NULL CHECK (reason IN ('KEYWORD','LINK','HARD_BOUNCE','MANUAL')),
  note       text CHECK (note IS NULL OR length(note) <= 300),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX opt_out_active ON comms.opt_out (tenant_id, channel, lower(address)) WHERE removed_at IS NULL;
SELECT shared.apply_tenant_rls('comms.opt_out');
GRANT SELECT, INSERT, UPDATE ON comms.opt_out TO agro_app;

-- ---- UC-247 bulk campaigns -----------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE comms.campaign (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  purpose         text NOT NULL CHECK (length(purpose) BETWEEN 1 AND 40),
  channel         text NOT NULL CHECK (channel IN ('SMS','WHATSAPP','EMAIL')),
  template_id     uuid NOT NULL,
  segment_id      uuid,
  status          text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PENDING_APPROVAL','APPROVED','SENDING','SENT','CANCELLED')),
  scheduled_for   timestamptz,
  eligible        integer NOT NULL DEFAULT 0 CHECK (eligible >= 0),
  excluded        jsonb NOT NULL DEFAULT '{}'::jsonb,
  estimated_cost  numeric(19,4) NOT NULL DEFAULT 0 CHECK (estimated_cost >= 0),
  batch_size      integer NOT NULL DEFAULT 200 CHECK (batch_size BETWEEN 1 AND 2000),
  variables       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by      uuid,
  approved_by     uuid,
  approved_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  version         integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES comms.message_template (tenant_id, id)
);
CREATE TABLE comms.campaign_recipient (
  tenant_id   uuid NOT NULL,
  campaign_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  outcome     text NOT NULL DEFAULT 'PENDING' CHECK (outcome IN ('PENDING','QUEUED','SUPPRESSED')),
  reason      text CHECK (reason IS NULL OR length(reason) <= 120),
  message_id  uuid,
  PRIMARY KEY (tenant_id, campaign_id, customer_id),
  FOREIGN KEY (tenant_id, campaign_id) REFERENCES comms.campaign (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE INDEX campaign_recipient_pending ON comms.campaign_recipient (tenant_id, campaign_id) WHERE outcome = 'PENDING';
SELECT shared.apply_tenant_rls('comms.campaign');
SELECT shared.apply_tenant_rls('comms.campaign_recipient');
GRANT SELECT, INSERT, UPDATE ON comms.campaign, comms.campaign_recipient TO agro_app;

-- ======================================================================= permissions ================================================================================
INSERT INTO identity.permission (code, module, description) VALUES
  ('comms.template.manage', 'comms', 'Create, edit, approve and retire message templates (UC-241)'),
  ('comms.channel.manage',  'comms', 'Configure SMS, WhatsApp and e-mail providers and see their status (UC-242..244)'),
  ('comms.rules.manage',    'comms', 'Choose who gets which alert on which channel (UC-246)'),
  ('comms.campaign.manage', 'comms', 'Build, preview and send bulk campaigns to consented customers (UC-247)'),
  ('comms.campaign.approve','comms', 'Approve campaigns above the configured size, prepared by someone else (UC-247)'),
  ('comms.log.view',        'comms', 'See the delivery log and the opt-out list; resend failed messages (UC-248)'),
  ('comms.notification.self','comms','See and clear your own in-app notifications (UC-245)');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','comms.template.manage'),('franchise_admin','comms.channel.manage'),('franchise_admin','comms.rules.manage'),('franchise_admin','comms.campaign.manage'),
    ('franchise_admin','comms.campaign.approve'),('franchise_admin','comms.log.view'),('franchise_admin','comms.notification.self'),
    ('branch_manager','comms.log.view'),('branch_manager','comms.notification.self'),
    ('hr_manager','comms.notification.self'),('accountant','comms.notification.self'),('field_officer','comms.notification.self'),
    ('cashier','comms.notification.self'),('inventory_keeper','comms.notification.self'),('purchase_officer','comms.notification.self')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
