-- 0080 M08 customers issues list: interaction corrections (task 11), KYC access-log UPDATE action (task 12), delete of draft purchase plans (task 6).
-- A logged call or visit is a record of something that happened and stays append-only. A wrong entry is corrected by adding a correction row (EDIT: the corrected text; VOID: the
-- entry was made in error) with the reason and who did it; the timeline shows the latest correction over the original and the original is never rewritten.
CREATE TABLE customer.interaction_correction (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  customer_id    uuid NOT NULL,
  interaction_id uuid NOT NULL,
  action         text NOT NULL CHECK (action IN ('EDIT','VOID')),
  notes          text CHECK (notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND 2000),
  crop_issue     text CHECK (crop_issue IS NULL OR length(crop_issue) <= 500),
  advice         text CHECK (advice IS NULL OR length(advice) <= 1000),
  reason         text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, interaction_id) REFERENCES customer.interaction (tenant_id, id),
  CONSTRAINT correction_edit_has_text CHECK (action <> 'EDIT' OR notes IS NOT NULL)
);
CREATE INDEX interaction_correction_lookup ON customer.interaction_correction (tenant_id, interaction_id, created_at DESC);
SELECT shared.apply_tenant_rls('customer.interaction_correction');
GRANT SELECT, INSERT, UPDATE ON customer.interaction_correction TO agro_app;   -- UPDATE only so an erasure request can blank the personal text; no DELETE

-- KYC documents can now have their type / number / expiry corrected; the access log records it as UPDATE.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'customer.kyc_access_log'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%UPLOAD%'
  LOOP
    EXECUTE format('ALTER TABLE customer.kyc_access_log DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE customer.kyc_access_log ADD CONSTRAINT kyc_access_log_action_check CHECK (action IN ('LIST','VIEW','DOWNLOAD','UPLOAD','DENIED','REMOVE','UPDATE'));

-- A draft seasonal purchase plan is non-binding and can be deleted (a confirmed one is closed instead); the app role needs the right to do it.
GRANT DELETE ON customer.purchase_plan, customer.purchase_plan_line TO agro_app;
