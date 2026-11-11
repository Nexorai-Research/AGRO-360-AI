-- 0045 M01 remaining use cases: announcements (UC-017), support access (UC-014), white-label branding (UC-424), full data export (UC-019), terminate with export (UC-009).

-- ---- UC-017 announcements: written by platform staff, read by franchises (targeted or all), acknowledged per user.
CREATE TABLE platform.announcement (
  id             uuid PRIMARY KEY,
  title          text NOT NULL CHECK (length(title) BETWEEN 3 AND 150),
  body           text NOT NULL CHECK (length(body) BETWEEN 3 AND 4000),
  severity       text NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO','WARNING','CRITICAL')),
  starts_at      timestamptz NOT NULL DEFAULT now(),
  ends_at        timestamptz,
  target_tenants uuid[],
  status         text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','WITHDRAWN')),
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_by   uuid,
  published_at   timestamptz,
  CONSTRAINT announcement_window CHECK (ends_at IS NULL OR ends_at > starts_at)
);
SELECT platform.apply_platform_access('platform.announcement');
CREATE POLICY app_read ON platform.announcement FOR SELECT TO agro_app
  USING (status = 'PUBLISHED' AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now()) AND (target_tenants IS NULL OR shared.current_tenant() = ANY (target_tenants)));
GRANT SELECT, INSERT ON platform.announcement TO agro_platform;
GRANT UPDATE (title, body, severity, starts_at, ends_at, target_tenants, status, published_by, published_at) ON platform.announcement TO agro_platform;
GRANT SELECT ON platform.announcement TO agro_app;

CREATE TABLE platform.announcement_ack (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  announcement_id uuid NOT NULL REFERENCES platform.announcement(id),
  user_id         uuid NOT NULL,
  at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, announcement_id, user_id)
);
SELECT shared.apply_tenant_rls('platform.announcement_ack');
SELECT platform.apply_platform_access('platform.announcement_ack');
GRANT SELECT, INSERT ON platform.announcement_ack TO agro_app;
GRANT SELECT ON platform.announcement_ack TO agro_platform;

-- ---- UC-424 branding: set by platform staff, read by the franchise.
CREATE TABLE platform.franchise_branding (
  tenant_id     uuid PRIMARY KEY REFERENCES platform.tenant(id),
  display_name  text CHECK (display_name IS NULL OR length(display_name) BETWEEN 2 AND 80),
  tagline       text CHECK (tagline IS NULL OR length(tagline) <= 120),
  primary_color text CHECK (primary_color IS NULL OR primary_color ~ '^#[0-9A-Fa-f]{6}$'),
  logo_url      text CHECK (logo_url IS NULL OR (logo_url ~ '^https://' AND length(logo_url) <= 500)),
  support_email text CHECK (support_email IS NULL OR support_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  support_phone text CHECK (support_phone IS NULL OR support_phone ~ '^[0-9+ -]{6,20}$'),
  updated_by    uuid NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       integer NOT NULL DEFAULT 1
);
SELECT shared.apply_tenant_rls('platform.franchise_branding');
SELECT platform.apply_platform_access('platform.franchise_branding');
GRANT SELECT, INSERT, UPDATE ON platform.franchise_branding TO agro_platform;
GRANT SELECT ON platform.franchise_branding TO agro_app;

-- ---- UC-014 support access: a platform operator asks, the franchise admin approves for a bounded time (24 h at most), either side can end it.
CREATE TABLE platform.support_access (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  requested_by uuid NOT NULL,
  reason       text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  status       text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','APPROVED','DENIED','REVOKED')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by   uuid,
  decided_at   timestamptz,
  expires_at   timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 300),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT support_approved_bounded CHECK (status <> 'APPROVED' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL AND expires_at > decided_at AND expires_at <= decided_at + interval '24 hours'))
);
SELECT shared.apply_tenant_rls('platform.support_access');
SELECT platform.apply_platform_access('platform.support_access');
GRANT SELECT, INSERT ON platform.support_access TO agro_platform;
GRANT UPDATE (status, decision_note) ON platform.support_access TO agro_platform;
GRANT SELECT, UPDATE (status, decided_by, decided_at, expires_at, decision_note) ON platform.support_access TO agro_app;

-- ---- UC-019 / UC-009 data export record: what was exported, by whom, and a checksum of the content. Append-only.
CREATE TABLE platform.data_export (
  tenant_id    uuid NOT NULL REFERENCES platform.tenant(id),
  id           uuid NOT NULL,
  purpose      text NOT NULL CHECK (purpose IN ('ON_REQUEST','TERMINATION')),
  requested_by uuid,
  table_count  integer NOT NULL,
  row_count    bigint NOT NULL,
  sha256       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE TRIGGER data_export_immutable BEFORE UPDATE OR DELETE ON platform.data_export FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
SELECT shared.apply_tenant_rls('platform.data_export');
SELECT platform.apply_platform_access('platform.data_export');
GRANT SELECT, INSERT ON platform.data_export TO agro_app;
GRANT SELECT ON platform.data_export TO agro_platform;
