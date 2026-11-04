-- 0018 M03 platform configuration: per-franchise field configuration, menu configuration and the document library.
-- Same rules as earlier migrations: tenant_id on every row, composite keys, RLS forced, no cross-module foreign keys. Documents are never deleted (deactivate/restore);
-- every version of a file is kept, and the same content (SHA-256) can only be stored once per franchise.

-- ---- field configuration (what a franchise shows / requires / calls a form field) ---------------------------------------------------------
-- The set of fields that CAN be configured is the registry in code (modules/org/src/domain/platform-config.ts); this table holds only a franchise's overrides.
CREATE TABLE org.field_config (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  screen     text NOT NULL CHECK (screen ~ '^[a-z][a-z0-9_.]{1,60}$'),
  field      text NOT NULL CHECK (field ~ '^[A-Za-z][A-Za-z0-9_]{0,60}$'),
  visible    boolean,
  required   boolean,
  labels     jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order integer CHECK (sort_order IS NULL OR sort_order BETWEEN 0 AND 999),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, screen, field)
);

-- ---- menu configuration: the name and order of a menu entry. There is deliberately no "hidden" column: access decides what a user sees. ------
CREATE TABLE org.menu_config (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  menu_key   text NOT NULL CHECK (menu_key ~ '^[a-z][a-z0-9-]{0,40}$'),
  labels     jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order integer CHECK (sort_order IS NULL OR sort_order BETWEEN 0 AND 999),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, menu_key)
);

-- ---- document library -------------------------------------------------------------------------------------------------------------------
CREATE TABLE org.document (
  tenant_id       uuid NOT NULL REFERENCES platform.tenant(id),
  id              uuid NOT NULL,
  title           text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  category        text NOT NULL DEFAULT 'GENERAL' CHECK (category IN ('GENERAL','LICENCE','CERTIFICATE','CONTRACT','INVOICE','COMPLIANCE','OTHER')),
  expires_on      date,
  notes           text CHECK (notes IS NULL OR length(notes) <= 1000),
  active          boolean NOT NULL DEFAULT true,
  current_version integer NOT NULL DEFAULT 1,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX document_list ON org.document (tenant_id, updated_at DESC, id DESC);

CREATE TABLE org.document_version (
  tenant_id    uuid NOT NULL,
  document_id  uuid NOT NULL,
  version      integer NOT NULL CHECK (version >= 1),
  filename     text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  content_type text NOT NULL,
  size_bytes   integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 4194304),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content      bytea NOT NULL,
  uploaded_by  uuid,
  uploaded_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, document_id, version),
  FOREIGN KEY (tenant_id, document_id) REFERENCES org.document (tenant_id, id)
);
-- Same content twice in one franchise is refused, whichever document or version it would land in.
CREATE UNIQUE INDEX document_version_sha_key ON org.document_version (tenant_id, sha256);
CREATE TRIGGER document_version_immutable BEFORE UPDATE OR DELETE ON org.document_version FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER document_no_delete BEFORE DELETE ON org.document FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

SELECT shared.apply_tenant_rls('org.field_config');
SELECT shared.apply_tenant_rls('org.menu_config');
SELECT shared.apply_tenant_rls('org.document');
SELECT shared.apply_tenant_rls('org.document_version');
GRANT SELECT, INSERT, UPDATE, DELETE ON org.field_config, org.menu_config TO agro_app;
GRANT SELECT, INSERT, UPDATE ON org.document TO agro_app;
GRANT SELECT, INSERT ON org.document_version TO agro_app;

-- ---- permissions ----------------------------------------------------------------------------------------------------------------------------
-- Field and menu configuration are edited with the existing org.settings.manage; everyone who is signed in may READ them (identity.session.view) so forms and menus render.
INSERT INTO identity.permission (code, module, description) VALUES
  ('org.document.view',   'org', 'View and download documents in the document library'),
  ('org.document.manage', 'org', 'Upload, replace, deactivate and restore library documents');

INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM identity.role r
  JOIN (VALUES
    ('franchise_admin','org.document.view'),('franchise_admin','org.document.manage'),
    ('branch_manager','org.document.view'),('accountant','org.document.view'),('auditor','org.document.view')
  ) AS p(system_key, code) ON p.system_key = r.system_key
 WHERE r.is_system
ON CONFLICT DO NOTHING;
