-- 0011 M02 completion: preferences (UC-033), franchise security policy (UC-025/026), devices (UC-398/399), security events + incidents (UC-403/404).
-- Same rules as 0010: tenant_id, composite keys, RLS forced. Secrets are never stored: device keys only as SHA-256 hashes.

CREATE TABLE identity.user_preference (
  tenant_id   uuid NOT NULL,
  user_id     uuid NOT NULL,
  language    text NOT NULL DEFAULT 'en' CHECK (language IN ('en','hi','mr')),   -- English, Hindi, Marathi (UC-033); unsupported falls back to 'en' in the API
  date_format text NOT NULL DEFAULT 'DD/MM/YYYY' CHECK (date_format IN ('DD/MM/YYYY','MM/DD/YYYY','YYYY-MM-DD')),
  theme       text NOT NULL DEFAULT 'light' CHECK (theme IN ('light','dark')),
  printer     text CHECK (printer IS NULL OR length(printer) <= 100),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES identity.user_account (tenant_id, id)
);

-- One row per franchise. Floors (8 characters, history 3) are the source minimums and cannot be lowered by a franchise (M02-OD-05 proposed: franchise may only strengthen).
-- The IdP enforces password rules; this table is the franchise's declared policy, read by the IdP adapter and shown in the UI.
CREATE TABLE identity.security_policy (
  tenant_id           uuid PRIMARY KEY REFERENCES platform.tenant(id),
  min_length          integer NOT NULL DEFAULT 8 CHECK (min_length BETWEEN 8 AND 64),
  require_letters_numbers boolean NOT NULL DEFAULT true CHECK (require_letters_numbers),
  history_count       integer NOT NULL DEFAULT 3 CHECK (history_count BETWEEN 3 AND 24),
  mfa_required_roles  text[] NOT NULL DEFAULT ARRAY['franchise_admin','accountant'] CHECK (mfa_required_roles <@ ARRAY['franchise_admin','branch_manager','accountant','inventory_keeper','purchase_officer','hr_manager','field_officer','auditor','cashier']),
  version             integer NOT NULL DEFAULT 1,
  updated_by          uuid,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE identity.device (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  user_id        uuid NOT NULL,
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  platform       text NOT NULL CHECK (platform IN ('WEB','ANDROID','IOS','POS_TERMINAL','DESKTOP')),
  key_hash       text NOT NULL CHECK (length(key_hash) = 64),
  status         text NOT NULL DEFAULT 'REGISTERED' CHECK (status IN ('REGISTERED','REVOKED')),
  registered_at  timestamptz NOT NULL DEFAULT now(),
  last_seen_at   timestamptz,
  revoked_at     timestamptz,
  revoked_by     uuid,
  revoke_reason  text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES identity.user_account (tenant_id, id),
  CONSTRAINT device_revoked_shape CHECK ((status = 'REGISTERED' AND revoked_at IS NULL) OR (status = 'REVOKED' AND revoked_at IS NOT NULL AND length(btrim(coalesce(revoke_reason,''))) >= 5))
);
CREATE UNIQUE INDEX device_key_key ON identity.device (tenant_id, key_hash);
CREATE INDEX device_user ON identity.device (tenant_id, user_id);
-- REVOKED is final (UC-398): a revoked device is never revived, a new registration is required.
CREATE FUNCTION identity.device_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'REVOKED' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: a revoked device cannot change'; END IF;
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.key_hash <> OLD.key_hash THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: device identity cannot change'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER device_guard BEFORE UPDATE ON identity.device FOR EACH ROW EXECUTE FUNCTION identity.device_guard();
CREATE TRIGGER device_no_delete BEFORE DELETE ON identity.device FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- Device-level permission allow-list (UC-399). No rows = the device inherits the user's permissions; rows = the device may use ONLY those (never more than the user holds).
CREATE TABLE identity.device_permission (
  tenant_id       uuid NOT NULL,
  device_id       uuid NOT NULL,
  permission_code text NOT NULL REFERENCES identity.permission(code),
  PRIMARY KEY (tenant_id, device_id, permission_code),
  FOREIGN KEY (tenant_id, device_id) REFERENCES identity.device (tenant_id, id)
);

-- Security events (UC-404): append-only signals from the IdP / API. `ip` is stored but only ever displayed masked.
CREATE TABLE identity.security_event (
  tenant_id uuid NOT NULL REFERENCES platform.tenant(id),
  id        uuid NOT NULL,
  type      text NOT NULL CHECK (type IN ('LOGIN_SUCCESS','LOGIN_FAILED','ACCOUNT_LOCKED','TOKEN_REUSE','PASSWORD_RESET','MFA_CHANGED','PERMISSION_DENIED','DEVICE_REVOKED')),
  user_id   uuid,
  ip        text CHECK (ip IS NULL OR length(ip) <= 64),
  detail    jsonb,
  at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX security_event_scan ON identity.security_event (tenant_id, type, user_id, at DESC);
CREATE TRIGGER security_event_immutable BEFORE UPDATE OR DELETE ON identity.security_event FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- Incident workflow (UC-403): OPEN -> INVESTIGATING -> RESOLVED -> CLOSED (RESOLVED may reopen). Notes are append-only.
CREATE TABLE identity.security_incident (
  tenant_id   uuid NOT NULL REFERENCES platform.tenant(id),
  id          uuid NOT NULL,
  title       text NOT NULL CHECK (length(btrim(title)) BETWEEN 5 AND 200),
  severity    text NOT NULL CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  status      text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','INVESTIGATING','RESOLVED','CLOSED')),
  source      text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL','ANOMALY_RULE')),
  rule        text,
  subject_user_id uuid,
  assignee_id uuid,
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  closed_at   timestamptz,
  PRIMARY KEY (tenant_id, id)
);
-- An automated rule opens at most one incident per subject while one is still open (no alert storms).
CREATE UNIQUE INDEX incident_rule_open_key ON identity.security_incident (tenant_id, rule, subject_user_id) WHERE source = 'ANOMALY_RULE' AND status IN ('OPEN','INVESTIGATING');
CREATE FUNCTION identity.incident_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN
     (('OPEN','INVESTIGATING'), ('OPEN','RESOLVED'), ('INVESTIGATING','RESOLVED'), ('RESOLVED','INVESTIGATING'), ('RESOLVED','CLOSED'), ('INVESTIGATING','OPEN')) THEN
    RAISE EXCEPTION 'INVALID_TRANSITION: incident status % -> % is not allowed', OLD.status, NEW.status;
  END IF;
  IF OLD.status = 'CLOSED' THEN RAISE EXCEPTION 'IMMUTABLE_RECORD: a closed incident cannot change'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER incident_guard BEFORE UPDATE ON identity.security_incident FOR EACH ROW EXECUTE FUNCTION identity.incident_guard();
CREATE TABLE identity.incident_note (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL,
  incident_id uuid NOT NULL,
  author_id   uuid,
  note        text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 2000),
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, incident_id) REFERENCES identity.security_incident (tenant_id, id)
);
CREATE TRIGGER incident_note_immutable BEFORE UPDATE OR DELETE ON identity.incident_note FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

SELECT shared.apply_tenant_rls('identity.user_preference');
SELECT shared.apply_tenant_rls('identity.security_policy');
SELECT shared.apply_tenant_rls('identity.device');
SELECT shared.apply_tenant_rls('identity.device_permission');
SELECT shared.apply_tenant_rls('identity.security_event');
SELECT shared.apply_tenant_rls('identity.security_incident');
SELECT shared.apply_tenant_rls('identity.incident_note');
GRANT SELECT, INSERT, UPDATE ON identity.user_preference, identity.security_policy, identity.security_incident TO agro_app;
GRANT SELECT, INSERT, UPDATE ON identity.device TO agro_app;
GRANT SELECT, INSERT, DELETE ON identity.device_permission TO agro_app;
GRANT SELECT, INSERT ON identity.security_event, identity.incident_note TO agro_app;
